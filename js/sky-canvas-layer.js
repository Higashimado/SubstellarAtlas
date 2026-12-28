/**
 * sky-canvas-layer.js — One canvas that draws every catalog star on the Leaflet map.
 * Options: iterEntries(cb) yields entries; getContext() returns { gmst, cutoff, scale,
 * clickMagCutoff }; onClick / onContextMenu(entry, ev). Depends on Leaflet (L), Lum
 * (luminosity.js) and CanvasRefresh / CanvasBudget.
 * Entry shape: { star: {ra, dec, mag}, _lnB, _tint, _glowTint, _glareR, visualR, _adaptAf,
 * _revealT0 }; a nonzero _revealT0 (performance.now() stamp) fades the entry in over revealMs.
 * redraw() coalesces to one repaint per frame; redrawNow() paints at once, for a caller already
 * inside an animation frame. hitTest(point, tol) returns the nearest entry.
 */

const SkyCanvasLayer =
  typeof L !== 'undefined'
    ? L.Layer.extend({
        options: {
          iterEntries: null,
          getContext: null,
          onClick: null,
          onContextMenu: null, // (entry, ev) — right-click on a canvas star
          blendMode: 'lighter', // additive; falls back to 'screen' if too bright
          paneName: 'sky-stars',
          // Set to null to repaint only once the view settles, never mid-pan.
          refreshPriority: null,
          // Canvas oversize per side as a fraction of the viewport; hides blank strips mid-drag.
          padding: 0.5,
          revealMs: 380,
        },

        initialize: function (options) {
          L.setOptions(this, options);
          this._spriteCache = new Map(); // 'glow:<hex>' | 'glare:<hex>' → HTMLCanvasElement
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
          const canvas = L.DomUtil.create('canvas', 'leaflet-zoom-animated sky-stars-canvas');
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

          // Repaints mid-pan when the drag outruns the painted area.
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

        // Leaflet zoom animation hook: transforms the canvas to track the basemap; zoomend redraws.
        _animateZoom: function (ev) {
          const m = this._map;
          if (!m) return;
          const scale = m.getZoomScale(ev.zoom, m.getZoom());

          // Anchor on the canvas's top-left (container (-padX,-padY)), not the viewport NW.
          const canvasTLLatLng = m.containerPointToLatLng([-this._padX, -this._padY]);
          const offset = m._latLngToNewLayerPoint(canvasTLLatLng, ev.zoom, ev.center);
          L.DomUtil.setTransform(this._canvas, offset, scale);
          this._viewKey = null;
        },

        _onZoom: function () {
          // flyTo fires `zoom` every frame and never `zoomanim`. Apply _animateZoom's
          // transform anchored to the view stored by _reset.
          const m = this._map;
          if (!m || !this._canvas || this._drawTLLatLng == null) return;
          const z = m.getZoom();

          // CSS scaling by 2^Δz fits positions but not star sprites, which scale by 1.15^Δz;
          // re-rasterize once the zoom drifts 0.5 level from the last draw.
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

        // Resizes and repositions the canvas over the viewport, then repaints synchronously.
        _reset: function () {
          if (!this._map || !this._canvas) return;
          const size = this._map.getSize();

          // Resolution and oversize come from the policy shared by all canvas layers.
          const budget = CanvasBudget.resolve(this.options);

          // A zoom ends with several events at one view; the first paints it, the rest skip.
          const viewKey = CanvasRefresh.viewKey(this._map, budget);
          if (viewKey === this._viewKey) return;
          this._viewKey = viewKey;
          const padding = budget.padding;
          const padX = Math.round(size.x * padding);
          const padY = Math.round(size.y * padding);

          // Canvas top-left sits at container point (-padX, -padY).
          const tl = this._map.containerPointToLayerPoint([-padX, -padY]);
          L.DomUtil.setPosition(this._canvas, tl);

          // Never clear style.transform here: setPosition above writes it (translate3d).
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

          // Zoom and canvas top-left latlng of this draw; _onZoom transforms relative to them.
          this._drawZoom = this._map.getZoom();
          this._drawTLLatLng = this._map.containerPointToLatLng([-padX, -padY]);

          // Lets the owner sync the sprite scale to this zoom; zoomend has not fired mid-flyTo.
          if (this.options.onBeforeRedraw) this.options.onBeforeRedraw(this._drawZoom);

          // Repaint synchronously, not via redraw(): the moved canvas needs fresh pixels.
          if (this._rafHandle != null) {
            cancelAnimationFrame(this._rafHandle);
            this._rafHandle = null;
          }
          this._doRedraw();
        },

        // Schedules a repaint on the next animation frame; repeated calls coalesce.
        redraw: function () {
          if (this._rafHandle != null) return;
          this._rafHandle = requestAnimationFrame(() => {
            this._rafHandle = null;
            this._doRedraw();
          });
        },

        // Paints in the current frame and drops any pending coalesced repaint.
        redrawNow: function () {
          if (this._rafHandle != null) {
            cancelAnimationFrame(this._rafHandle);
            this._rafHandle = null;
          }
          this._doRedraw();
        },

        _doRedraw: function () {
          const ctx = this._ctx;
          const map = this._map;
          if (!ctx || !map) return;

          const dpr = this._dpr;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, this._w, this._h);
          ctx.globalCompositeOperation = this.options.blendMode || 'lighter';

          const C = this.options.getContext ? this.options.getContext() : null;
          if (!C) return;
          const { gmst, frame, cutoff, scale, clickMagCutoff } = C;
          if (!frame || !Number.isFinite(gmst) || !Number.isFinite(cutoff) || !Number.isFinite(scale)) return;

          // Stars dimmer than clickMagCutoff are drawn but not clickable; defaults to cutoff.
          const _clickMagCutoff = clickMagCutoff != null && Number.isFinite(clickMagCutoff) ? clickMagCutoff : cutoff;

          const w = this._w;
          const h = this._h;
          const padX = this._padX;
          const padY = this._padY;

          const lastDraw = (this._lastDraw = []);

          const iterFn = this.options.iterEntries;
          if (!iterFn) return;

          // Wrap copies covering the map's −200°…+520° longitude range, filtered to the viewport.
          const wraps = this._visibleWraps();

          // Pixel origin changes only on zoom or move, and both call _reset.
          const origin = map.getPixelOrigin();

          // A star fades in over the last `magEdge` magnitudes below the cutoff; core alpha only.
          const magEdge = Lum.params && Lum.params.magEdge !== undefined ? Lum.params.magEdge : 0.75;
          const spikeAlpha = Lum.params && Lum.params.spikeAlpha !== undefined ? Lum.params.spikeAlpha : 0.5;
          const spike8 = !!(Lum.params && Lum.params.spike8);

          // Four axis-aligned rays, plus the two 45° diagonals when spike8 is set.
          const spikeDirs = spike8
            ? [
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1],
                [0.707, 0.707],
                [0.707, -0.707],
                [-0.707, 0.707],
                [-0.707, -0.707],
              ]
            : [
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1],
              ];

          // Entries still fading in keep the layer repainting each frame until they finish.
          const now = performance.now();
          const revealMs = this.options.revealMs;
          let revealing = false;

          iterFn((entry) => {
            const s = entry.star;
            const magFade = 1 - Lum.smoothstep(cutoff - magEdge, cutoff, s.mag);
            if (magFade <= 0) return;
            let revealK = 1;
            if (entry._revealT0) {
              const k = (now - entry._revealT0) / revealMs;
              if (k < 1) {
                revealK = k > 0 ? k * (2 - k) : 0;
                revealing = true;
              } else entry._revealT0 = 0;
            }

            // Scales glare, spikes, glow and core alike, so the whole star fades as one.
            const adaptF = (entry._adaptAf != null ? entry._adaptAf : 1) * revealK;
            if (adaptF < 0.02) return;

            const ln = entry._lnB;

            // coreRadiusEx returns { r, alphaK }: below 1px, r is floored and alphaK fades.
            const cr = Lum.coreRadiusEx(ln, scale);
            const coreR = cr.r;

            const grEff = Lum.glowRadius(ln, scale);
            const glowR = grEff > 0 ? (entry.visualR + grEff) * scale : 0;
            const glareR = (entry._glareR || 0) * scale;

            // 0 for all but the brightest few stars.
            const spikeR = spikeAlpha > 0 ? Lum.spikeRadius(ln) * scale : 0;

            const coreColor = Lum.coreColor(entry._tint, s.mag, scale);

            // Opacity is recomputed every redraw; magFade is the soft cutoff ramp.
            const baseOp = Lum.coreOpacity(ln) * adaptF * cr.alphaK * magFade;

            // Substellar point: where this star is at zenith. lon0 is east-positive degrees.
            GeoUtils.entryOfDate(s, s.ra, s.dec, frame);
            const lon0 = ((((s._raD - gmst) % 360) + 540) % 360) - 180;
            const lat0 = s._decD;

            const margin = Math.max(glowR, glareR, coreR, spikeR) + 8;

            for (let k = 0; k < wraps.length; k++) {
              const dLon = wraps[k];

              // Project unrounded: latLngToContainerPoint() rounds and stars shimmer in playback.
              const lp = map.project([lat0, lon0 + dLon]).subtract(origin);
              const p = map.layerPointToContainerPoint(lp);

              // Canvas pixel = container pixel + (padX, padY).
              const cx = p.x + padX;
              const cy = p.y + padY;
              if (cx < -margin || cx > w + margin || cy < -margin || cy > h + margin) continue;

              if (glareR > 0) {
                const sp = this._getSprite(entry._glowTint || entry._tint, 'glare');
                ctx.globalAlpha = adaptF * 0.6;
                ctx.drawImage(sp, cx - glareR, cy - glareR, glareR * 2, glareR * 2);
              }
              if (spikeR > 1) {
                // Drawn directly: a sprite scaled to spikeR would thin the ~1px rays to nothing.
                ctx.globalAlpha = 1;
                ctx.lineWidth = Math.max(1, scale * 0.6);
                for (let d = 0; d < spikeDirs.length; d++) {
                  const ex = cx + spikeDirs[d][0] * spikeR;
                  const ey = cy + spikeDirs[d][1] * spikeR;
                  const grad = ctx.createLinearGradient(cx, cy, ex, ey);
                  grad.addColorStop(0, Lum._rgba(coreColor, adaptF * spikeAlpha));
                  grad.addColorStop(1, Lum._rgba(coreColor, 0));
                  ctx.strokeStyle = grad;
                  ctx.beginPath();
                  ctx.moveTo(cx, cy);
                  ctx.lineTo(ex, ey);
                  ctx.stroke();
                }
              }
              if (glowR > 0) {
                const sp = this._getSprite(entry._glowTint || entry._tint, 'glow');
                ctx.globalAlpha = adaptF;
                ctx.drawImage(sp, cx - glowR, cy - glowR, glowR * 2, glowR * 2);
              }
              ctx.globalAlpha = baseOp;
              ctx.fillStyle = coreColor;
              ctx.beginPath();
              ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
              ctx.fill();

              // Hit table holds container coordinates, in-viewport wrap copies only.
              // Hit radius: max(coreR, half the glow radius, 6).
              if (p.x >= 0 && p.x <= w - padX * 2 && p.y >= 0 && p.y <= h - padY * 2 && s.mag <= _clickMagCutoff) {
                lastDraw.push({ entry, x: p.x, y: p.y, r: Math.max(coreR, glowR * 0.5, 6) });
              }
            }
          });
          ctx.globalAlpha = 1;
          if (revealing) this.redraw();
        },

        // Longitude offsets whose copy of the sky, spanning [off-180, off+180], meets the viewport.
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

        // Drops cached sprites so the next redraw rebuilds them from the current Lum.params.
        rebuildSpriteCache: function () {
          this._spriteCache.clear();
          this.redraw();
        },

        // Cached 64×64 radial-gradient sprite per tint hex; `kind` is 'glow' or 'glare'.
        _getSprite: function (tintHex, kind) {
          const key = kind + ':' + tintHex;
          let cv = this._spriteCache.get(key);
          if (cv) return cv;
          const size = 64;
          cv = document.createElement('canvas');
          cv.width = cv.height = size;
          const ctx = cv.getContext('2d');
          const cx = size / 2,
            cy = size / 2,
            r = size / 2;
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);

          const n = parseInt(tintHex.replace('#', ''), 16);
          const R = (n >> 16) & 0xff,
            G = (n >> 8) & 0xff,
            B = n & 0xff;
          if (kind === 'glow') {
            // Stop positions MUST equal the CSS glow gradient in luminosity.js.
            grad.addColorStop(0, 'rgba(' + R + ',' + G + ',' + B + ',1)');
            grad.addColorStop(0.35, 'rgba(' + R + ',' + G + ',' + B + ',0.95)');
            grad.addColorStop(0.55, 'rgba(' + R + ',' + G + ',' + B + ',0.55)');
            grad.addColorStop(0.78, 'rgba(' + R + ',' + G + ',' + B + ',0.18)');
            grad.addColorStop(1, 'rgba(' + R + ',' + G + ',' + B + ',0)');
          } else {
            // Wide diffuse halo for the brightest stars. Keep the peak alpha at or below 0.07:
            // Stellarium issue #105 reports oversized halos above that.
            const gp = Lum.params && Lum.params.glareAlphaPeak !== undefined ? Lum.params.glareAlphaPeak : 0.05;
            const gp2 = gp * 0.34; // outer stop alpha
            grad.addColorStop(0, 'rgba(' + R + ',' + G + ',' + B + ',' + gp.toFixed(3) + ')');
            grad.addColorStop(0.45, 'rgba(' + R + ',' + G + ',' + B + ',' + gp2.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(' + R + ',' + G + ',' + B + ',0)');
          }
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, size, size);
          this._spriteCache.set(key, cv);
          return cv;
        },

        // Brightest drawn entry within `tol` px of a container point, or null.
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
            if (item.entry.star.mag < bestMag) {
              best = item.entry;
              bestMag = item.entry.star.mag;
            }
          }
          return best;
        },

        _onMapClick: function (ev) {
          if (!this.options.onClick) return;

          // A foreground layer (e.g. the body canvas) may own this click — yield if so.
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

        // The canvas has pointer-events none; hitTest runs once per frame to set the map cursor.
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

        spriteCacheSize: function () {
          return this._spriteCache.size;
        },
      })
    : null;
