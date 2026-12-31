/**
 * eclipse-shadow-fill.js — engraved hatching over the live solar-eclipse penumbra and umbra.
 * Each canvas pixel is mapped back onto the fundamental plane and shaded by its local magnitude,
 * so the fill follows the exact magnitude field with no polygon building: limb clipping, the
 * antimeridian and polar shadows need no special cases.
 *
 * Public API (EclipseShadowFill):
 *   init(map)        create the pane and canvas
 *   setBessel(b)     draw for this instant's Besselian elements; null clears
 *   setEnabled(on)   show or hide the fill without dropping the elements
 */

const EclipseShadowFill = (function () {
  const F2 = 0.99664719 * 0.99664719; // squared flattening factor, as in BesselRT
  const DEG = Math.PI / 180;
  const PAD = 0.2; // canvas overhang per side, as a fraction of the viewport

  // Hatching per 0.2-magnitude band, matching the iso-magnitude contours; deep bands cross-hatch.
  // period is the line period along x+y in CSS px (line spacing × √2), kept whole so the pattern
  // is a lookup on integer pixel sums. The sixth row is the umbra.
  const PATTERNS = [
    { period: 20, cross: false, base: 0.05, amp: 0.42, ink: 'ink' },
    { period: 14, cross: false, base: 0.05, amp: 0.42, ink: 'ink' },
    { period: 11, cross: false, base: 0.05, amp: 0.42, ink: 'ink' },
    { period: 14, cross: true, base: 0.05, amp: 0.42, ink: 'ink' },
    { period: 11, cross: true, base: 0.05, amp: 0.42, ink: 'ink' },
    { period: 6, cross: true, base: 0.25, amp: 0.6, ink: 'gold' },
  ];
  const UMBRA = 5;

  // Little-endian RGBA packed into one Uint32 store, alpha OR'd in per pixel.
  const RGB = {
    ink: (181 << 16) | (207 << 8) | 216, // parchment, the hue of the iso-magnitude contours
    gold: (92 << 16) | (170 << 8) | 214, // umbra, echoing the umbral-limit stroke
  };

  let _map = null;
  let _canvas = null;
  let _img = null; // reused ImageData while the canvas size holds
  let _b = null;
  let _enabled = true;
  let _topLeft = null; // canvas origin, anchors the zoom transform

  // Per-pattern alpha lookup over one period in device px: a line through index 0 with a box
  // filter one CSS px wide, measured perpendicular to the 45° line.
  // The hatch keeps its pixel spacing, so it covers ever more of the view on the way in. Its ink
  // thins from zoom 3 to 6; the umbra stays the strongest mark.
  function hatchStrength(pat, zoom) {
    const t = Math.min(Math.max((zoom - 3) / 3, 0), 1);
    return 1 - t * (1 - (pat.ink === 'gold' ? 0.7 : 0.36));
  }

  function alphaLut(pat, dpr, strength) {
    const P = Math.max(3, Math.round(pat.period * dpr));
    const lut = new Uint8Array(P);
    for (let s = 0; s < P; s++) {
      const dist = Math.min(s, P - s) / Math.SQRT2;
      const cov = Math.max(0, Math.min(1, dpr / 2 + 0.5 - dist));
      lut[s] = Math.round((pat.base + pat.amp * cov) * strength * 255);
    }
    return lut;
  }

  const mod = (v, P) => ((v % P) + P) % P;

  // ---- Rendering ----

  function redraw() {
    if (!_map || !_canvas) return;
    const size = _map.getSize();
    const padX = Math.round(size.x * PAD),
      padY = Math.round(size.y * PAD);
    const W = size.x + 2 * padX,
      H = size.y + 2 * padY;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.round(W * dpr),
      ch = Math.round(H * dpr);
    if (_canvas.width !== cw || _canvas.height !== ch) {
      _canvas.width = cw;
      _canvas.height = ch;
      _img = null;
    }
    _canvas.style.width = W + 'px';
    _canvas.style.height = H + 'px';
    const topLeft = _map.containerPointToLayerPoint([-padX, -padY]);
    _topLeft = _map.layerPointToLatLng(topLeft);
    L.DomUtil.setTransform(_canvas, topLeft, 1);
    const ctx = _canvas.getContext('2d');
    ctx.clearRect(0, 0, cw, ch);
    if (!_b || !_enabled) return;

    const b = _b;
    const scale = _map.options.crs.scale(_map.getZoom());
    const origin = _map.getPixelBounds().min; // global pixel of the container's top-left
    const x0 = origin.x - padX,
      y0 = origin.y - padY;

    // Patterns are anchored to global device pixels so the hatching stays fixed to the ground
    // while the map pans.
    const ox = Math.round(x0 * dpr),
      oy = Math.round(y0 * dpr);
    const sinD = Math.sin(b.d_rad),
      cosD = Math.cos(b.d_rad);

    const zoom = _map.getZoom();
    const luts = PATTERNS.map((p) => alphaLut(p, dpr, hatchStrength(p, zoom)));
    const periods = luts.map((l) => l.length);
    const rgbs = PATTERNS.map((p) => RGB[p.ink]);

    // Mercator separates: longitude depends only on the column, latitude only on the row.
    const colSinH = new Float64Array(cw),
      colCosH = new Float64Array(cw);
    const colMod = periods.map(() => new Int32Array(cw));
    for (let i = 0; i < cw; i++) {
      const lng = ((x0 + (i + 0.5) / dpr) / scale) * 360 - 180;
      const h = b.mu_rad + lng * DEG;
      colSinH[i] = Math.sin(h);
      colCosH[i] = Math.cos(h);
      for (let p = 0; p < periods.length; p++) colMod[p][i] = mod(ox + i, periods[p]);
    }

    if (!_img) _img = ctx.createImageData(cw, ch);
    const px = new Uint32Array(_img.data.buffer);
    px.fill(0);
    const rowMod = new Int32Array(periods.length);
    for (let j = 0; j < ch; j++) {
      const gy = y0 + (j + 0.5) / dpr;
      const lat = 2 * Math.atan(Math.exp(Math.PI * (1 - (2 * gy) / scale))) - Math.PI / 2;
      if (Math.abs(lat) > 85.06 * DEG) continue;
      for (let p = 0; p < periods.length; p++) rowMod[p] = mod(oy + j, periods[p]);

      // Exact inverse of BesselRT.fundamentalToGeoSphere (geocentric latitude on the unit sphere),
      // so the fill edges land on the contours and the rise/set terminator.
      const phi = Math.atan(F2 * Math.tan(lat));
      const rs = Math.sin(phi),
        rc = Math.cos(phi);
      const etaA = rs * cosD,
        etaB = rc * sinD,
        zA = rs * sinD,
        zB = rc * cosD;
      const row = j * cw;
      for (let i = 0; i < cw; i++) {
        const cH = colCosH[i];
        const zeta = zA + zB * cH;
        if (zeta < 0) continue; // Sun below the horizon
        const du = b.x - rc * colSinH[i],
          dv = b.y - (etaA - etaB * cH);
        const m = Math.sqrt(du * du + dv * dv);
        const L1p = b.l1 - zeta * b.tan_f1;
        if (m > L1p) continue; // outside the penumbra
        const L2p = b.l2 - zeta * b.tan_f2;
        let p;
        if (m < Math.abs(L2p)) p = UMBRA;
        else {
          p = Math.floor((5 * (L1p - m)) / (L1p + L2p)); // magnitude band, 0.2 wide
          if (p > 4) p = 4;
        }
        const P = periods[p],
          lut = luts[p],
          c = colMod[p][i],
          r = rowMod[p];
        let s = c + r;
        if (s >= P) s -= P;
        let a = lut[s];
        if (PATTERNS[p].cross) {
          let d = c - r;
          if (d < 0) d += P;
          if (lut[d] > a) a = lut[d];
        }
        px[row + i] = ((a << 24) | rgbs[p]) >>> 0;
      }
    }
    ctx.putImageData(_img, 0, 0);
  }

  function setBessel(b) {
    _b = b || null;
    redraw();
  }

  function setEnabled(on) {
    if (_enabled === !!on) return;
    _enabled = !!on;
    redraw();
  }

  // Scale the last bitmap along with the zoom animation, as L.ImageOverlay does; moveend redraws.
  function onZoomAnim(e) {
    if (!_topLeft) return;
    const s = _map.getZoomScale(e.zoom, _map.getZoom());
    L.DomUtil.setTransform(_canvas, _map._latLngToNewLayerPoint(_topLeft, e.zoom, e.center), s);
  }

  function init(map) {
    _map = map;
    if (!map.getPane('eclipse-shadow-fill')) {
      map.createPane('eclipse-shadow-fill');
      map.getPane('eclipse-shadow-fill').style.zIndex = 628; // just under eclipse-curves(629)
      map.getPane('eclipse-shadow-fill').style.pointerEvents = 'none';
    }
    _canvas = L.DomUtil.create('canvas', 'leaflet-zoom-animated', map.getPane('eclipse-shadow-fill'));
    _canvas.style.position = 'absolute';
    if (map.options.zoomAnimation && L.Browser.any3d) map.on('zoomanim', onZoomAnim);
    map.on('moveend resize', redraw);
  }

  return { init, setBessel, setEnabled };
})();
