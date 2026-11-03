/**
 * veil-canvas-layer.js — canvas layer for the sub-point veil masks (day, moonlight, brighten).
 *
 * map.js supplies ready-to-draw bands in lat/lng through getBands(span): { solid, color, alpha },
 * { holes: [[[lat,lng],…], …], color, alpha }, or null (skipped). Bands paint in array order.
 * span = { west, east } is the longitude range the canvas covers, so geometry outside it can be
 * skipped.
 * Holes MUST be night-cap rings around the anti-body point (7 world-wrap copies); each band fills
 * the canvas rectangle minus its rings with fill-rule evenodd.
 */

const VeilCanvasLayer =
  typeof L !== 'undefined'
    ? L.Layer.extend({
        options: {
          getBands: null,
          paneName: 'twilight-mask',
          // The veil washes the whole day side, so a blank screen edge is the most visible gap.
          // A lower number repaints first when several layers are queued.
          refreshPriority: 10,
          // Oversize fraction per side, so a mid-drag pan exposes no blank edge before the redraw.
          padding: 0.5,
          // Cap on the backing-store DPR; null = no cap. A soft alpha veil loses no detail at 1.
          maxDpr: null,
          // CSS blur radius in px for a soft edge, applied only below blurMaxZoom; 0 = off.
          blur: 0,
          blurMaxZoom: null,
        },

        initialize: function (options) {
          L.setOptions(this, options);
          this._rafHandle = null;
          this._canvas = null;
          this._ctx = null;
          this._w = 0;
          this._h = 0;
          this._padX = 0;
          this._padY = 0;
          this._dpr = 1;
          this._blurOn = false;
          this._drawZoom = null;
          this._drawTLLatLng = null;
        },

        onAdd: function (map) {
          this._map = map;
          const canvas = L.DomUtil.create('canvas', 'leaflet-zoom-animated veil-canvas');
          canvas.style.pointerEvents = 'none';
          canvas.style.position = 'absolute';
          canvas.style.top = '0';
          canvas.style.left = '0';
          this._canvas = canvas;

          const pane = map.getPane(this.options.paneName) || map.getPane('overlayPane');
          pane.appendChild(canvas);

          map.on(
            {
              viewreset: this._reset,
              zoom: this._onZoom,
              zoomend: this._onZoomEnd,
              moveend: this._reset,
              resize: this._reset,
              zoomanim: this._animateZoom,
            },
            this
          );

          // A pan can outrun the painted area; repaint mid-gesture, not only on moveend.
          this._panTracker = CanvasRefresh.trackPan(this, this.options.refreshPriority);
          this._viewKey = null;
          this._reset();
        },

        onRemove: function (map) {
          if (this._panTracker) {
            this._panTracker();
            this._panTracker = null;
          }
          if (this._canvas && this._canvas.parentNode) {
            this._canvas.parentNode.removeChild(this._canvas);
          }
          map.off(
            {
              viewreset: this._reset,
              zoom: this._onZoom,
              zoomend: this._onZoomEnd,
              moveend: this._reset,
              resize: this._reset,
              zoomanim: this._animateZoom,
            },
            this
          );
          this._canvas = null;
          this._ctx = null;
          if (this._rafHandle) {
            cancelAnimationFrame(this._rafHandle);
            this._rafHandle = null;
          }
        },

        // Scale the frozen bitmap during the zoom tween, anchored on the canvas's top-left.
        _animateZoom: function (ev) {
          const m = this._map;
          if (!m || !this._canvas) return;
          const scale = m.getZoomScale(ev.zoom, m.getZoom());
          const canvasTLLatLng = m.containerPointToLatLng([-this._padX, -this._padY]);
          const offset = m._latLngToNewLayerPoint(canvasTLLatLng, ev.zoom, ev.center);
          L.DomUtil.setTransform(this._canvas, offset, scale);
          this._viewKey = null;
        },

        // flyTo fires `zoom` without `zoomanim`; re-rasterize when zoom drifts ≥0.5.
        _onZoom: function () {
          const m = this._map;
          if (!m || !this._canvas || this._drawTLLatLng == null) return;
          const z = m.getZoom();
          if (Math.abs(z - this._drawZoom) >= 0.5) {
            this._reset();
            return;
          }
          const scale = m.getZoomScale(z, this._drawZoom);
          const offset = m._latLngToNewLayerPoint(this._drawTLLatLng, z, m.getCenter());
          L.DomUtil.setTransform(this._canvas, offset, scale);
          this._viewKey = null;
        },

        _onZoomEnd: function () {
          this._reset();
        },

        // Blur applies only below blurMaxZoom; re-evaluated on every _reset.
        _applyBlur: function () {
          if (!this._canvas || !this._map) return;
          const b = this.options.blur || 0;
          const maxZ = this.options.blurMaxZoom;
          const on = b > 0 && (maxZ == null || this._map.getZoom() < maxZ);
          this._blurOn = on;
          this._canvas.style.filter = on ? 'blur(' + b + 'px)' : '';
        },

        // Fit the canvas to the viewport plus padding, then repaint synchronously.
        _reset: function () {
          if (!this._map || !this._canvas) return;
          this._applyBlur();
          const size = this._map.getSize();

          // CanvasBudget owns resolution and oversize for all canvas layers.
          const budget = CanvasBudget.resolve(this.options);

          // A zoom ends with several events at one view; the first paints it, the rest skip.
          const viewKey = CanvasRefresh.viewKey(this._map, budget);
          if (viewKey === this._viewKey) return;
          this._viewKey = viewKey;
          const padding = budget.padding;
          const padX = Math.round(size.x * padding);
          const padY = Math.round(size.y * padding);
          const tl = this._map.containerPointToLayerPoint([-padX, -padY]);
          L.DomUtil.setPosition(this._canvas, tl);
          this._canvas.style.transformOrigin = '0 0';

          const dpr = budget.dpr;
          const w = size.x + padX * 2;
          const h = size.y + padY * 2;
          if (this._canvas.width !== w * dpr || this._canvas.height !== h * dpr) {
            this._canvas.width = w * dpr;
            this._canvas.height = h * dpr;
            this._canvas.style.width = w + 'px';
            this._canvas.style.height = h + 'px';
          }
          this._w = w;
          this._h = h;
          this._padX = padX;
          this._padY = padY;
          this._dpr = dpr;
          this._ctx = this._canvas.getContext('2d');
          this._drawZoom = this._map.getZoom();
          this._drawTLLatLng = this._map.containerPointToLatLng([-padX, -padY]);

          if (this._rafHandle != null) {
            cancelAnimationFrame(this._rafHandle);
            this._rafHandle = null;
          }
          this._doRedraw();
        },

        // Coalesces any number of calls into one repaint on the next frame.
        redraw: function () {
          if (this._rafHandle != null) return;
          this._rafHandle = requestAnimationFrame(() => {
            this._rafHandle = null;
            this._doRedraw();
          });
        },

        _doRedraw: function () {
          const ctx = this._ctx;
          const map = this._map;
          if (!ctx || !map) return;

          const dpr = this._dpr;
          const w = this._w;
          const h = this._h;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);
          ctx.globalCompositeOperation = 'source-over';

          const getBands = this.options.getBands;
          if (!getBands) return;

          // Paths below are placed from the current view, so the canvas spans these container x.
          const bands = getBands({
            west: map.containerPointToLatLng([-this._padX, 0]).lng,
            east: map.containerPointToLatLng([w - this._padX, 0]).lng,
          });
          if (!bands || !bands.length) {
            ctx.globalAlpha = 1;
            return;
          }

          const padX = this._padX;
          const padY = this._padY;

          // project() stays unrounded so a sweeping terminator does not shimmer on pixels.
          const origin = map.getPixelOrigin();

          for (let b = 0; b < bands.length; b++) {
            const band = bands[b];
            if (!band) continue;
            ctx.globalAlpha = band.alpha;
            ctx.fillStyle = band.color;
            if (band.solid) {
              ctx.fillRect(0, 0, w, h);
              continue;
            }
            const holes = band.holes;
            if (!holes || !holes.length) continue;
            ctx.beginPath();
            ctx.rect(0, 0, w, h);
            for (let r = 0; r < holes.length; r++) {
              const ring = holes[r];
              for (let i = 0; i < ring.length; i++) {
                const lp = map.project(ring[i]).subtract(origin);
                const p = map.layerPointToContainerPoint(lp);
                const x = p.x + padX;
                const y = p.y + padY;
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
              }
              ctx.closePath();
            }

            // Fill rule MUST stay evenodd: the veil covers all but the night-cap rings.
            ctx.fill('evenodd');
          }
          ctx.globalAlpha = 1;
        },
      })
    : null;
