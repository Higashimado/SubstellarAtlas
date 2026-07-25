/**
 * dso-render.js — Shared DSO (deep-sky object) sizing, color, and shape math.
 * Pure functions, no DOM. Single source of truth for glyph radius/orientation
 * so the canvas-drawn symbol (dso-canvas-layer.js) and the DOM label's
 * edge-tracking gap (sky.js) always agree on the same on-screen radius —
 * two independent radius computations previously drifted and left labels
 * anchored to a stale center-offset while the symbol scaled up.
 * Consumed by sky.js, dso-canvas-layer.js.
 */
const DsoRender = (() => {
  // ---- Tuneable constants ----

  // Fixed-glyph semi-axis (px) used once an object is scaled toward its true
  // angular size (see drawOpts). Objects whose true angular radius in pixels
  // exceeds this threshold are rendered at their true apparent size.
  const GLYPH_R = 6;

  // Maximum fill-opacity applied when a DSO reaches full angular size.
  const MAX_FILL = 0.2;

  // Objects with major axis smaller than this (arcmin) can never reach GLYPH_R
  // at any map zoom, so dynamic scaling is skipped for them.
  const SCALE_MIN_ARCMIN = 2;

  // Pixel gap between a DSO glyph/disc edge and its name label.
  const LABEL_GAP = 3;

  // ---- Type classification ----

  function isGalaxy(type) {
    return type === 'G' || type === 'GGroup' || type === 'GPair' || type === 'GTripl';
  }

  function isDashedCircle(type) {
    return type === 'OCl' || type === 'Cl+N' || type === '*Ass';
  }

  function isSquare(type) {
    return type === 'Neb' || type === 'HII' || type === 'SNR' || type === 'RfN';
  }

  // ---- Color ----

  // DSO color by type. GCl must be checked before the generic isGalaxy guard.
  function color(type) {
    if (type === 'GCl') return '#FFAA55';
    if (isDashedCircle(type)) return '#80C0FF';
    if (type === 'PN') return '#80FFCC';
    if (isGalaxy(type)) return '#FFD080';
    return '#AABBDD'; // Neb, HII, SNR, RfN, Other
  }

  // Base glyph radius (px) for an object that hasn't crossed SCALE_MIN_ARCMIN's
  // true-size threshold — a per-type default chosen for visual balance (PN's
  // circle+spokes reads busy above r=3; the plain circle/square shapes carry
  // more radius before crowding).
  function baseR(type) {
    if (type === 'PN') return 3;
    if (isSquare(type)) return 5;
    if (isDashedCircle(type) || type === 'GCl') return 5.5;
    if (isGalaxy(type)) return GLYPH_R;
    return 5; // Nova/Other fallback (diamond)
  }

  // ---- Angular size ----

  // Major half-axis pixel radius for a DSO at a given Leaflet zoom, using the
  // latitude (Dec) projection scale of the Web Mercator CRS.
  function angularPxR(map, d, zoom) {
    if (!d.size || !map) return 0;
    const halfDeg = d.size / 120; // arcmin → deg, halved
    const pt0 = map.project([d.dec, 0], zoom);
    const pt1 = map.project([d.dec + halfDeg, 0], zoom);
    return Math.abs(pt1.y - pt0.y);
  }

  // ---- Shape / draw opts ----

  // Fully-resolved draw geometry for a DSO at the given zoom: axis ratio,
  // rotation, fill opacity, and radius. The single call both the canvas
  // symbol and the DOM label's gap read, so they can never disagree.
  function drawOpts(map, d, zoom) {
    const galaxy = isGalaxy(d.type);
    const sizedEntry = d.size != null && d.size > SCALE_MIN_ARCMIN;
    let r, fillOpacity;
    if (sizedEntry) {
      const pxR = angularPxR(map, d, zoom);
      r = Math.max(GLYPH_R, pxR);
      // Fill ramps from 0 (glyph size) to MAX_FILL (one glyph-radius beyond threshold).
      fillOpacity = MAX_FILL * Math.min(1, Math.max(0, (pxR - GLYPH_R) / GLYPH_R));
    } else {
      r = galaxy ? GLYPH_R : baseR(d.type);
      fillOpacity = 0;
    }
    if (galaxy) {
      const ar = d.minAx != null && d.size ? Math.max(0.15, Math.min(1, d.minAx / d.size)) : 0.5;
      // PosAng (N→E) → rotation: rotDeg = PA − 90. SVG and canvas share the
      // same Y-down clockwise-positive rotation convention, so no sign flip.
      const rotDeg = d.pa != null ? d.pa - 90 : 0;
      return { ar, rotDeg, fillOpacity, r, sizedEntry };
    }
    return { ar: 1, rotDeg: 0, fillOpacity, r, sizedEntry };
  }

  return {
    GLYPH_R,
    MAX_FILL,
    SCALE_MIN_ARCMIN,
    LABEL_GAP,
    isGalaxy,
    isDashedCircle,
    isSquare,
    color,
    baseR,
    angularPxR,
    drawOpts,
  };
})();
