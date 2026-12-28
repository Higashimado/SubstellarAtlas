/**
 * galactic-equator.js — galactic equator projected on Earth through its sub-stellar points.
 *
 * Great circle 90° from the galactic pole (RA 192.85948°, Dec +27.12825°, J2000), fixed in
 * celestial coordinates. Configuration for createGreatCircleLayer (great-circle-layer.js).
 * Viewports narrower than 90° MUST clip the curve by longitude window; that layer does it.
 */

const GalacticEquator = (() => {
  const RAD = Math.PI / 180;
  const DEG = 180 / Math.PI;
  const SAMPLES = 721;

  const GAL_POLE_RA_DEG = 192.85948;
  const GAL_POLE_DEC_DEG = 27.12825;

  let _raDecTable = null;
  let _tableFrameId = null;

  // Of-date table for the date's sky frame, resampled when the frame changes.
  function _tableAt(date) {
    const frame = GeoUtils.skyFrame(date);
    if (_tableFrameId !== frame.id) {
      _raDecTable = _sampleGreatCircle(GeoUtils.ofDate(GAL_POLE_RA_DEG, GAL_POLE_DEC_DEG, frame));
      _tableFrameId = frame.id;
    }
    return _raDecTable;
  }

  function _sampleGreatCircle([poleRa, poleDec]) {
    const pRa = poleRa * RAD,
      pDec = poleDec * RAD;
    const pz = { x: Math.cos(pDec) * Math.cos(pRa), y: Math.cos(pDec) * Math.sin(pRa), z: Math.sin(pDec) };
    const ref = Math.abs(pz.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const ux = ref.y * pz.z - ref.z * pz.y;
    const uy = ref.z * pz.x - ref.x * pz.z;
    const uz = ref.x * pz.y - ref.y * pz.x;
    const uNorm = Math.sqrt(ux * ux + uy * uy + uz * uz);
    const u = { x: ux / uNorm, y: uy / uNorm, z: uz / uNorm };
    const w = { x: pz.y * u.z - pz.z * u.y, y: pz.z * u.x - pz.x * u.z, z: pz.x * u.y - pz.y * u.x };
    const points = new Array(SAMPLES);
    for (let i = 0; i < SAMPLES; i++) {
      const theta = (i / (SAMPLES - 1)) * 2 * Math.PI;
      const x = Math.cos(theta) * u.x + Math.sin(theta) * w.x;
      const y = Math.cos(theta) * u.y + Math.sin(theta) * w.y;
      const z = Math.cos(theta) * u.z + Math.sin(theta) * w.z;
      const dec = Math.asin(Math.max(-1, Math.min(1, z))) * DEG;
      const ra = (((Math.atan2(y, x) * DEG) % 360) + 360) % 360;
      points[i] = [ra, dec];
    }
    return points;
  }

  return createGreatCircleLayer({
    sampleFn: _tableAt,
    colors: {
      line: '#b09cc4',
      lineDay: '#b898d4',
      casing: '#181d23',
      casingDay: '#484848',
    },
    pane: 'galactic-equator',
    labelPane: 'galactic-equator-labels',
    paneZ: 616,
    labelPaneZ: 621,
    labelKey: 'overlay.galactic_equator',
    labelFallback: '银道', // galactic equator
    labelClass: 'galactic-equator-label',
  });
})();
