/**
 * dso-canvas-layer.js — Canvas layer drawing DSO symbols on the Leaflet map.
 *
 * Symbol radius, axis ratio, rotation and fill MUST come from DsoRender.drawOpts, the same
 * function sky.js uses for the DSO labels' edge gap, so symbol and label never drift apart.
 * The name labels are DOM elements owned by sky.js. Color and shape math live in dso-render.js.
 */

const DsoCanvasLayer =
  typeof L !== 'undefined'
    ? L.Layer.extend({
        options: {
          iterEntries: null,
          getContext: null,
          onClick: null,
          onContextMenu: null,
          paneName: 'dso-canvas',
          // With null the layer repaints only once the view settles, never mid-pan.
          refreshPriority: null,
          padding: 0.5,
        },

        initialize: function (options) {
          L.setOptions(this, options);
          this._lastDraw = []; // [{entry, x, y, r}] for hit testing
          this._rafHandle = null;
          this._canvas = null;
          this._ctx = null;
          this._w = 0;
          this._h = 0;
          this._padX = 0;
          this._padY = 0;
          this._dpr = 1;
          this._drawZoom = null; // map zoom at last full redraw
          this._drawTLLatLng = null; // latlng under the canvas top-left when last drawn

          this._hoverEntry = null;
          this._hoverRaf = null;
        },

        onAdd: function (map) {
          this._map = map;
          const canvas = L.DomUtil.create('canvas', 'leaflet-zoom-animated dso-canvas-el');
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
              click: this._onMapClick,
              contextmenu: this._onMapContextMenu,
              mousemove: this._onMapMouseMove,
              mouseout: this._onMapMouseOut,
            },
            this
          );

          // A pan can outrun the painted area; waiting for moveend leaves the layer blank
          // for the rest of the gesture.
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
          if (this._hoverRaf != null) {
            cancelAnimationFrame(this._hoverRaf);
            this._hoverRaf = null;
          }
          this._map.getContainer().style.cursor = '';
          map.off(
            {
              viewreset: this._reset,
              zoom: this._onZoom,
              zoomend: this._onZoomEnd,
              moveend: this._reset,
              resize: this._reset,
              zoomanim: this._animateZoom,
              click: this._onMapClick,
              contextmenu: this._onMapContextMenu,
              mousemove: this._onMapMouseMove,
              mouseout: this._onMapMouseOut,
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

        // Moves the canvas with the basemap during the zoom tween; the redraw follows it.
        _animateZoom: function (ev) {
          const m = this._map;
          if (!m) return;
          const scale = m.getZoomScale(ev.zoom, m.getZoom());
          const canvasTLLatLng = m.containerPointToLatLng([-this._padX, -this._padY]);
          const offset = m._latLngToNewLayerPoint(canvasTLLatLng, ev.zoom, ev.center);
          L.DomUtil.setTransform(this._canvas, offset, scale);
          this._viewKey = null;
        },

        _onZoom: function () {
          // flyTo fires `zoom` every frame without `zoomanim`. Glyph radii scale with angular
          // size, so re-rasterize once the zoom drifts 0.5 levels from the drawn zoom.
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

        _reset: function () {
          if (!this._map || !this._canvas) return;
          const size = this._map.getSize();

          // CanvasBudget owns resolution and oversize, so the GPU working set of all canvas
          // layers is budgeted in one place.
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

          // Sync the owner's live zoom to the paint zoom; mid-flyTo, zoomend has not fired yet.
          if (this.options.onBeforeRedraw) this.options.onBeforeRedraw(this._drawZoom);
          if (this._rafHandle != null) {
            cancelAnimationFrame(this._rafHandle);
            this._rafHandle = null;
          }
          this._doRedraw();
        },

        // Coalesces any number of calls per animation frame into one redraw.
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
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, this._w, this._h);

          const C = this.options.getContext ? this.options.getContext() : null;
          if (!C) return;
          const { gmst, frame, zoom } = C;
          if (!frame || !Number.isFinite(gmst) || !Number.isFinite(zoom)) return;

          const w = this._w;
          const h = this._h;
          const padX = this._padX;
          const padY = this._padY;

          const lastDraw = (this._lastDraw = []);

          const iterFn = this.options.iterEntries;
          if (!iterFn) return;

          const wraps = this._visibleWraps();
          const origin = map.getPixelOrigin();

          // Dark outline keeps pale glyphs readable over bright tiles; set once for all glyphs.
          ctx.shadowColor = 'rgba(0,0,0,0.9)';
          ctx.shadowBlur = 2;
          ctx.lineWidth = 1.3;

          iterFn((d) => {
            const opts = DsoRender.drawOpts(map, d, zoom);
            const col = DsoRender.color(d.type);
            GeoUtils.entryOfDate(d, d.ra * 15, d.dec, frame);
            const lon0 = ((((d._raD - gmst) % 360) + 540) % 360) - 180;
            const lat0 = d._decD;
            const margin = opts.r + 8;

            for (let k = 0; k < wraps.length; k++) {
              const dLon = wraps[k];

              // Unrounded projection: avoids sub-pixel shimmer during time playback.
              const lp = map.project([lat0, lon0 + dLon]).subtract(origin);
              const p = map.layerPointToContainerPoint(lp);
              const cx = p.x + padX;
              const cy = p.y + padY;
              if (cx < -margin || cx > w + margin || cy < -margin || cy > h + margin) continue;

              this._drawGlyph(ctx, d.type, cx, cy, opts, col);

              // Only the in-viewport wrap copy is clickable.
              if (p.x >= 0 && p.x <= w - padX * 2 && p.y >= 0 && p.y <= h - padY * 2) {
                lastDraw.push({ entry: d, x: p.x, y: p.y, r: Math.max(opts.r, 7) });
              }
            }
          });
          ctx.shadowBlur = 0;
        },

        // Draws one glyph at (cx, cy); opts is a DsoRender.drawOpts() result.
        _drawGlyph: function (ctx, type, cx, cy, opts, col) {
          const r = opts.r;
          ctx.strokeStyle = col;
          ctx.fillStyle = col;

          if (DsoRender.isGalaxy(type)) {
            const ry = Math.max(0.15 * r, r * opts.ar);
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate((opts.rotDeg * Math.PI) / 180);
            ctx.beginPath();
            ctx.ellipse(0, 0, r, ry, 0, 0, Math.PI * 2);
            if (opts.fillOpacity > 0) {
              ctx.globalAlpha = opts.fillOpacity;
              ctx.fill();
            }
            ctx.globalAlpha = 1;
            ctx.stroke();
            ctx.restore();
            return;
          }

          if (DsoRender.isDashedCircle(type)) {
            // Dash period scales with the radius; a fixed one reads hair-fine on a large circle.
            const ds = r / 5.5;
            ctx.setLineDash([2.8 * ds, 1.8 * ds]);
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            if (opts.fillOpacity > 0) {
              ctx.globalAlpha = opts.fillOpacity;
              ctx.fill();
            }
            ctx.globalAlpha = 1;
            ctx.stroke();
            ctx.setLineDash([]);
            return;
          }

          if (type === 'GCl') {
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            if (opts.fillOpacity > 0) {
              ctx.globalAlpha = opts.fillOpacity;
              ctx.fill();
            }
            ctx.globalAlpha = 1;
            ctx.stroke();
            const prevLw = ctx.lineWidth;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(cx, cy - r);
            ctx.lineTo(cx, cy + r);
            ctx.moveTo(cx - r, cy);
            ctx.lineTo(cx + r, cy);
            ctx.stroke();
            ctx.lineWidth = prevLw;
            return;
          }

          if (type === 'PN') {
            const spokeOuter = r + 3.5;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            if (opts.fillOpacity > 0) {
              ctx.globalAlpha = opts.fillOpacity;
              ctx.fill();
            }
            ctx.globalAlpha = 1;
            ctx.stroke();
            const prevCap = ctx.lineCap;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(cx, cy - spokeOuter);
            ctx.lineTo(cx, cy - r);
            ctx.moveTo(cx, cy + r);
            ctx.lineTo(cx, cy + spokeOuter);
            ctx.moveTo(cx - spokeOuter, cy);
            ctx.lineTo(cx - r, cy);
            ctx.moveTo(cx + r, cy);
            ctx.lineTo(cx + spokeOuter, cy);
            ctx.stroke();
            ctx.lineCap = prevCap;
            return;
          }

          if (DsoRender.isSquare(type)) {
            ctx.beginPath();
            ctx.rect(cx - r, cy - r, r * 2, r * 2);
            if (opts.fillOpacity > 0) {
              ctx.globalAlpha = opts.fillOpacity;
              ctx.fill();
            }
            ctx.globalAlpha = 1;
            ctx.stroke();
            return;
          }

          // Fallback, Nova and Other: diamond.
          ctx.beginPath();
          ctx.moveTo(cx, cy - r);
          ctx.lineTo(cx + r, cy);
          ctx.lineTo(cx, cy + r);
          ctx.lineTo(cx - r, cy);
          ctx.closePath();
          if (opts.fillOpacity > 0) {
            ctx.globalAlpha = opts.fillOpacity;
            ctx.fill();
          }
          ctx.globalAlpha = 1;
          ctx.stroke();
        },

        // World-copy longitude offsets (degrees) whose ±180° span overlaps the viewport.
        _visibleWraps: function () {
          const b = this._map.getBounds();
          const west = b.getWest();
          const east = b.getEast();

          const ALL = [-720, -360, 0, 360, 720];
          const out = [];
          for (let i = 0; i < ALL.length; i++) {
            const off = ALL[i];
            if (off + 180 >= west && off - 180 <= east) out.push(off);
          }
          return out.length ? out : [0];
        },

        // Nearest drawn entry within tol px of a container point; ties go to the lowest mag.
        hitTest: function (point, tol) {
          tol = tol || 12;
          const tol2 = tol * tol;
          let best = null;
          let bestMag = Infinity;
          for (const item of this._lastDraw) {
            const dx = item.x - point.x;
            const dy = item.y - point.y;
            const d2 = dx * dx + dy * dy;
            const maxR2 = Math.max(tol2, (item.r + tol) * (item.r + tol));
            if (d2 > maxR2) continue;
            if (item.entry.mag < bestMag) {
              best = item.entry;
              bestMag = item.entry.mag;
            }
          }
          return best;
        },

        _onMapClick: function (ev) {
          if (!this.options.onClick) return;
          if (this.options.priorityHitTest && this.options.priorityHitTest(ev.containerPoint)) return;
          const target = this.hitTest(ev.containerPoint, 12);
          if (target) {
            window._skyClickConsumed = true;
            this.options.onClick(target, ev);
          }
        },

        _onMapContextMenu: function (ev) {
          if (!this.options.onContextMenu) return;
          if (this.options.priorityHitTest && this.options.priorityHitTest(ev.containerPoint)) return;
          const target = this.hitTest(ev.containerPoint, 12);
          if (target) {
            window._skyClickConsumed = true;
            if (ev.originalEvent) ev.originalEvent.preventDefault();
            this.options.onContextMenu(target, ev);
          }
        },

        // The canvas has pointerEvents none, so map mousemove still fires; hitTest runs per frame.
        _onMapMouseMove: function (ev) {
          if (this._hoverRaf != null) return;
          const cp = ev.containerPoint;
          this._hoverRaf = requestAnimationFrame(() => {
            this._hoverRaf = null;
            if (!this._map) return;
            const e = this.hitTest(cp, 10);
            if (e === this._hoverEntry) return;
            this._hoverEntry = e;
            this._map.getContainer().style.cursor = e ? 'pointer' : '';
          });
        },

        _onMapMouseOut: function () {
          if (!this._map) return;
          this._hoverEntry = null;
          if (this._hoverRaf != null) {
            cancelAnimationFrame(this._hoverRaf);
            this._hoverRaf = null;
          }
          this._map.getContainer().style.cursor = '';
        },
      })
    : null;
