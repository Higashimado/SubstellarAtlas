/**
 * dso-canvas-layer.js — Canvas-based DSO symbol rendering for the Leaflet map.
 *
 * Replaces the per-DSO divIcon marker approach (566 objects × 5 world-wrap
 * copies = 2830 DOM nodes, rebuilt via setIcon on every zoomend) with one
 * canvas element. Mirrors sky-canvas-layer.js's scaffolding (pane, oversize
 * canvas, world-wrap projection, hit-test table, zoom/flyTo tracking); only
 * the draw body and hit-test differ. DSO name LABELS stay DOM (sky.js,
 * sky-labels pane) — text must remain selectable.
 *
 * Public API:
 *   const layer = new DsoCanvasLayer({
 *     iterEntries: (cb) => { ... },          // yield each raw catalog entry
 *     getContext:  () => ({ gmst, zoom }),   // pulled each redraw
 *     onClick:     (dso, ev) => ...,
 *     onContextMenu: (dso, ev) => ...,
 *     priorityHitTest: (point) => bool,      // yield to a foreground layer
 *     onBeforeRedraw: (zoom) => ...,         // live-zoom sync, mirrors sky's
 *   });
 *   layer.addTo(map);
 *   layer.redraw();               // throttled to rAF
 *   layer.hitTest(point, tol);    // returns nearest drawn entry
 *
 * Entry shape consumed: the raw DSO catalog object {id, type, ra, dec, mag,
 * size?, minAx?, pa?, ...} (data/dso/catalog.json). Geometry (radius, axis
 * ratio, rotation, fill) comes from DsoRender.drawOpts — the same function
 * sky.js uses for the label's edge-tracking gap, so symbol and label always
 * agree on the on-screen radius.
 *
 * Depends on DsoRender (dso-render.js) for color/shape/size math.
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
          // null = never repainted mid-pan, only once the view settles. A few dozen small symbols; nothing to see when a screen edge loses them.
          refreshPriority: null,
          // See sky-canvas-layer.js for the padding/drag-tolerance rationale.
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
          this._drawZoom = null; // map zoom at last full redraw (transform base for flyTo tracking)
          this._drawTLLatLng = null; // latlng under the canvas top-left when last drawn
          // Hover state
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

          // A pan can outrun the painted area entirely, and waiting for moveend
          // then leaves the layer blank on screen for the rest of the gesture.
          this._panTracker = CanvasRefresh.trackPan(this, this.options.refreshPriority);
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

        /**
         * Leaflet zoom animation hook — translate the canvas during the zoom
         * tween so it tracks the basemap; we redraw after the animation lands.
         */
        _animateZoom: function (ev) {
          const m = this._map;
          if (!m) return;
          const scale = m.getZoomScale(ev.zoom, m.getZoom());
          const canvasTLLatLng = m.containerPointToLatLng([-this._padX, -this._padY]);
          const offset = m._latLngToNewLayerPoint(canvasTLLatLng, ev.zoom, ev.center);
          L.DomUtil.setTransform(this._canvas, offset, scale);
        },

        _onZoom: function () {
          // flyTo fires `zoom` every frame without `zoomanim` — see
          // sky-canvas-layer.js's _onZoom for the full rationale. DSO glyph
          // radii scale with true angular size (not a gentle 1.15^Δz sprite
          // curve), so any zoom drift changes the target radius; re-rasterize
          // on the same 0.5-level threshold used there for consistency.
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
        },

        _onZoomEnd: function () {
          this._reset();
        },

        /**
         * Resize / reposition canvas to match the current viewport, then redraw.
         * Called on add, moveend (drag finish), zoomend, viewreset, resize.
         */
        _reset: function () {
          if (!this._map || !this._canvas) return;
          const size = this._map.getSize();
          // Resolution and oversize come from one shared policy, so the combined
          // GPU working set of all canvas layers is owned in a single place.
          const budget = CanvasBudget.resolve(this.options);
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
          // Sync the owner's live-zoom field to the zoom we're about to paint at
          // (see sky.js's onBeforeRedraw) — needed for mid-flyTo re-rasterizations,
          // where zoomend (which normally refreshes _currentZoom) hasn't fired yet.
          if (this.options.onBeforeRedraw) this.options.onBeforeRedraw(this._drawZoom);
          if (this._rafHandle != null) {
            cancelAnimationFrame(this._rafHandle);
            this._rafHandle = null;
          }
          this._doRedraw();
        },

        /**
         * Schedule a redraw on the next animation frame. Coalesces N calls per
         * frame into one redraw.
         */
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
          const { gmst, zoom } = C;
          if (!Number.isFinite(gmst) || !Number.isFinite(zoom)) return;

          const w = this._w;
          const h = this._h;
          const padX = this._padX;
          const padY = this._padY;

          const lastDraw = (this._lastDraw = []);

          const iterFn = this.options.iterEntries;
          if (!iterFn) return;

          const wraps = this._visibleWraps();
          const origin = map.getPixelOrigin();

          // Dark outline (mirrors the old SVG's drop-shadow filter) so pale
          // glyphs stay readable over bright basemap tiles; applied once for
          // the whole pass since every glyph uses the same shadow.
          ctx.shadowColor = 'rgba(0,0,0,0.9)';
          ctx.shadowBlur = 2;
          ctx.lineWidth = 1.3;

          iterFn((d) => {
            const opts = DsoRender.drawOpts(map, d, zoom);
            const col = DsoRender.color(d.type);
            const raDeg = d.ra * 15;
            const lon0 = ((((raDeg - gmst) % 360) + 540) % 360) - 180;
            const lat0 = d.dec;
            const margin = opts.r + 8;

            for (let k = 0; k < wraps.length; k++) {
              const dLon = wraps[k];
              // Unrounded projection — see sky-canvas-layer.js for why
              // (avoids sub-pixel shimmer during time playback).
              const lp = map.project([lat0, lon0 + dLon]).subtract(origin);
              const p = map.layerPointToContainerPoint(lp);
              const cx = p.x + padX;
              const cy = p.y + padY;
              if (cx < -margin || cx > w + margin || cy < -margin || cy > h + margin) continue;

              this._drawGlyph(ctx, d.type, cx, cy, opts, col);

              // Only the in-viewport wrap copy is clickable (matches sky-canvas-layer.js).
              if (p.x >= 0 && p.x <= w - padX * 2 && p.y >= 0 && p.y <= h - padY * 2) {
                lastDraw.push({ entry: d, x: p.x, y: p.y, r: Math.max(opts.r, 7) });
              }
            }
          });
          ctx.shadowBlur = 0;
        },

        /**
         * Draw one DSO glyph at (cx, cy). `opts` is a DsoRender.drawOpts() result;
         * `col` is DsoRender.color(type). Mirrors the shapes the old per-type SVG
         * builder drew (_dsoSvgHtml, now retired): dashed circle, circle+cross,
         * oriented ellipse, circle+spokes, square, diamond fallback.
         */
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
            // Scale the dash period with the radius so the disc keeps ~the same
            // dash count at any size — a fixed dasharray reads hair-fine on a
            // large circle.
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

          // Fallback / Nova / Other — diamond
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

        /**
         * Return the COPY_OFFSETS that overlap the current viewport longitude
         * range. See sky-canvas-layer.js's _visibleWraps for the full rationale.
         */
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

        /**
         * Find the nearest drawn entry within `tol` px of the given container
         * point. Ties broken by lowest mag (brightest object wins).
         */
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

        /**
         * Hover tracking. Canvas itself has pointerEvents: none, so the map's
         * mousemove fires normally; we run hitTest each rAF tick and toggle the
         * cursor on the map container.
         */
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
