/**
 * dso-render.js — Deep-sky object sizing, color, and shape math (pure functions, no DOM).
 *
 * drawOpts is the only source of glyph radius for both the canvas symbol (dso-canvas-layer.js)
 * and the label gap (sky.js); never compute a radius anywhere else.
 */

const DsoRender = (() => {
  // Glyph semi-axis (px); objects whose true angular radius exceeds it are drawn at true size.
  const GLYPH_R = 6;

  // Fill opacity at full angular size.
  const MAX_FILL = 0.2;

  // Objects with a major axis (arcmin) at or below this keep their per-type glyph radius.
  const SCALE_MIN_ARCMIN = 2;

  // Pixel gap between a DSO glyph or disc edge and its name label.
  const LABEL_GAP = 3;

  function isGalaxy(type) {
    return type === 'G' || type === 'GGroup' || type === 'GPair' || type === 'GTripl';
  }

  function isDashedCircle(type) {
    return type === 'OCl' || type === 'Cl+N' || type === '*Ass';
  }

  function isSquare(type) {
    return type === 'Neb' || type === 'HII' || type === 'SNR' || type === 'RfN';
  }

  function color(type) {
    if (type === 'GCl') return '#FFAA55';
    if (isDashedCircle(type)) return '#80C0FF';
    if (type === 'PN') return '#80FFCC';
    if (isGalaxy(type)) return '#FFD080';
    return '#AABBDD'; // Neb, HII, SNR, RfN, Other
  }

  // Per-type glyph radius (px) for objects not scaled to true size.
  function baseR(type) {
    if (type === 'PN') return 3;
    if (isSquare(type)) return 5;
    if (isDashedCircle(type) || type === 'GCl') return 5.5;
    if (isGalaxy(type)) return GLYPH_R;
    return 5; // Nova/Other fallback (diamond)
  }

  // Major half-axis pixel radius at a Leaflet zoom, measured along Dec in Web Mercator.
  function angularPxR(map, d, zoom) {
    if (!d.size || !map) return 0;
    const halfDeg = d.size / 120; // arcmin → deg, halved
    const pt0 = map.project([d.dec, 0], zoom);
    const pt1 = map.project([d.dec + halfDeg, 0], zoom);
    return Math.abs(pt1.y - pt0.y);
  }

  // Draw geometry at a zoom: axis ratio, rotation, fill opacity, radius. A view with its own
  // projection passes the true angular radius on its screen as `trueR`.
  function drawOpts(map, d, zoom, trueR) {
    const galaxy = isGalaxy(d.type);
    const sizedEntry = d.size != null && d.size > SCALE_MIN_ARCMIN;
    let r, fillOpacity;
    if (sizedEntry) {
      const pxR = trueR != null ? trueR : angularPxR(map, d, zoom);
      r = Math.max(GLYPH_R, pxR);

      // Fill ramps from 0 at GLYPH_R to MAX_FILL at 2 × GLYPH_R.
      fillOpacity = MAX_FILL * Math.min(1, Math.max(0, (pxR - GLYPH_R) / GLYPH_R));
    } else {
      r = galaxy ? GLYPH_R : baseR(d.type);
      fillOpacity = 0;
    }
    if (galaxy) {
      const ar = d.minAx != null && d.size ? Math.max(0.15, Math.min(1, d.minAx / d.size)) : 0.5;

      // Position angle (N→E) to rotation: rotDeg = PA − 90, clockwise-positive with Y down.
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
