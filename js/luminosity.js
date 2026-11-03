/**
 * luminosity.js — magnitude-to-size and glow model (lnB) for stars, Sun, Moon and planets.
 * Pure functions, no DOM. Consumed by sky.js, map.js, planets.js.
 */

const Lum = (() => {
  // ---- Tunable Constants ----

  const M_FAINT = 6.5;

  const A_CORE = 0.36;
  const R_CORE_MIN = 1.0;
  const R_CORE_MAX = 5;

  const A_GLOW = 1.0;
  const LNB_GLOW_ON = 3.0; // ~mag 3.2
  const R_GLOW_MAX = 22;

  const A_GLARE = 2.5;
  const LNB_GLARE_ON = 5.0; // ~mag -0.5
  const R_GLARE_MAX = 60;

  // Four-ray diffraction cross for the brightest stars only; onset sits above the glare onset.
  const LNB_SPIKE_ON = 5.5; // ~mag -0.2
  const A_SPIKE = 8.0; // ray length per lnB above onset (px, ×zoomScale)
  const R_SPIKE_MAX = 60;

  // Geometric zoom scale 1.15^(z − Z_REF); Z_REF is the map's minZoom.
  const Z_REF = 2;
  const ZOOM_BASE = 1.15;
  const ZOOM_K = 0.1; // unused by zoomScale
  const ZOOM_MAX = 5.0;

  // Zoom range over which the Sun and Moon disks fade in.
  const Z_DISK_ON = 5;
  const Z_DISK_FULL = 7;

  // Eye adaptation, in the lnB domain.
  const ADAPT_MAG_PENALTY_MAX = 2.0;
  const LNB_FAINT = Math.log(Math.pow(10, -0.4 * (4.5 - M_FAINT))); // ~mag 4.5
  const LNB_BRIGHT = Math.log(Math.pow(10, -0.4 * (-1 - M_FAINT))); // ~mag -1

  // Defaults for params.cmKM, cmPM and zoomDesat, which coreColor reads first.
  const CM_K_M = 0.7;
  const CM_P_M = 0.07;
  const CM_ZOOM_DESAT = 0.5;

  // ---- Helpers ----

  function clamp(lo, hi, x) {
    return x < lo ? lo : x > hi ? hi : x;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp(0, 1, (x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  }

  // ---- Core Pipeline ----

  // Flux relative to the M_FAINT limit (Pogson): 10^(-0.4·(mag − M_FAINT)).
  function overB(mag) {
    return Math.pow(10, -0.4 * (mag - M_FAINT));
  }

  function lnB(mag) {
    return Math.log(overB(mag));
  }

  function coreRadius(ln) {
    return clamp(R_CORE_MIN, R_CORE_MAX, A_CORE * ln);
  }

  // Sub-pixel-aware core sizing (Stellarium RCMag). Returns { r, alphaK }: below R_CORE_MIN
  // the radius stays at the floor and alphaK < 1 scales alpha by the lost-area ratio.
  function coreRadiusEx(ln, zS) {
    if (zS === undefined) zS = 1;

    // Clamp at 0: for mag > 6.5, A_CORE·ln is negative and squaring it would brighten dim stars.
    const ideal = Math.max(0, A_CORE * ln) * zS;
    const max = R_CORE_MAX * zS;
    if (ideal >= max) return { r: max, alphaK: 1 };
    if (ideal >= R_CORE_MIN) return { r: ideal, alphaK: 1 };

    // Alpha follows the area ratio, floored. Dust stars (mag > 6.5) have ideal 0, so their
    // alphaK is exactly floor·dustGain.
    const floor = typeof params !== 'undefined' && params.subPxAlphaFloor !== undefined ? params.subPxAlphaFloor : 0.04;
    const gain = typeof params !== 'undefined' && params.dustGain !== undefined ? params.dustGain : 1.0;
    const ratio = ideal / R_CORE_MIN;
    return { r: R_CORE_MIN, alphaK: Math.min(1, Math.max(floor, ratio * ratio) * gain) };
  }

  function glowRadius(ln, zS) {
    if (zS === undefined) zS = 1;

    // The bloom threshold drops with zoom so dim stars also bloom when zoomed in.
    const boost = typeof params !== 'undefined' && params.glowZoomBoost !== undefined ? params.glowZoomBoost : 2.0;
    const threshold = LNB_GLOW_ON - boost * (zS - 1);
    return clamp(0, R_GLOW_MAX, A_GLOW * Math.max(0, ln - threshold));
  }

  function glareRadius(ln) {
    return clamp(0, R_GLARE_MAX, A_GLARE * Math.max(0, ln - LNB_GLARE_ON));
  }

  // Half-length of a diffraction-spike ray; 0 for all but the brightest stars.
  // Reads params.spikeOn, spikeLenK and spikeMax on each call.
  function spikeRadius(ln) {
    const on = typeof params !== 'undefined' && params.spikeOn !== undefined ? params.spikeOn : LNB_SPIKE_ON;
    const k = typeof params !== 'undefined' && params.spikeLenK !== undefined ? params.spikeLenK : A_SPIKE;
    const max = typeof params !== 'undefined' && params.spikeMax !== undefined ? params.spikeMax : R_SPIKE_MAX;
    return clamp(0, max, k * Math.max(0, ln - on));
  }

  function spriteRadii(mag, zS) {
    const ln = lnB(mag);
    const core = coreRadius(ln) * zS;
    const gr = glowRadius(ln, zS); // zoom-aware threshold
    const glow = gr > 0 ? (coreRadius(ln) + gr) * zS : 0;
    const glare = glareRadius(ln) * zS;
    return { lnB: ln, core, glow, glare };
  }

  function coreOpacity(ln, adaptFactor) {
    if (adaptFactor === undefined) adaptFactor = 1;

    // The 0.15 floor keeps the dim-end ramp continuous with coreRadiusEx's alphaK.
    return clamp(0.15, 1.0, 0.66 + 0.05 * ln) * adaptFactor;
  }

  function zoomScale(zoom) {
    return clamp(1.0, ZOOM_MAX, Math.pow(ZOOM_BASE, zoom - Z_REF));
  }

  // ---- Eye Adaptation ----

  function adaptationFactor(ln, A) {
    return 1 - A * (1 - smoothstep(LNB_FAINT, LNB_BRIGHT, ln));
  }

  function adaptedMagCutoff(baseCutoff, A) {
    return baseCutoff - A * ADAPT_MAG_PENALTY_MAX;
  }

  // ---- Disk Transition ----

  function diskAlpha(zoom, diskOn, diskFull) {
    if (diskOn === undefined) diskOn = Z_DISK_ON;
    if (diskFull === undefined) diskFull = Z_DISK_FULL;
    return smoothstep(diskOn, diskFull, zoom);
  }

  // Fades the disk in as it approaches the glow's size. Keyed to the disk/glow ratio so all
  // bodies cross over at the same proportion; absolute px when there is no glow.
  function diskGlowReveal(fpPx, glowR) {
    if (!(glowR > 0)) return smoothstep(6, 40, fpPx);
    return smoothstep(0.1 * glowR, 0.6 * glowR, fpPx / 2);
  }

  // Web Mercator pixels per km along the equator at zoom 0 (256 px world).
  const PX_PER_KM_Z0 = 256 / 40075.017;
  function footprintPx(zoom, diamKm, lat) {
    if (lat === undefined) lat = 0;
    const cosLat = Math.max(0.01, Math.cos((lat * Math.PI) / 180));
    return (PX_PER_KM_Z0 * diamKm * Math.pow(2, zoom)) / cosLat;
  }

  // ---- OKLab Color Mixing ----

  const _cl01 = (x) => Math.max(0, Math.min(1, x));
  const _lin2srgb = (c) => ((c = _cl01(c)), c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

  function oklabToHex(L, a, b) {
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.291485548 * b;
    const l = l_ * l_ * l_,
      m = m_ * m_ * m_,
      s = s_ * s_ * s_;
    const R = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const G = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const B = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    const h = (x) =>
      Math.round(_lin2srgb(x) * 255)
        .toString(16)
        .padStart(2, '0');
    return '#' + h(R) + h(G) + h(B);
  }

  function _parseColor(str) {
    str = str.trim();
    if (str.startsWith('rgb')) {
      const m = str.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
      if (m) return [+m[1] / 255, +m[2] / 255, +m[3] / 255];
    }
    const n = parseInt(str.replace('#', ''), 16);
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
  }

  function _srgb2lin(s) {
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }

  function _rgbToOklab(colorStr) {
    const [sr, sg, sb] = _parseColor(colorStr);
    const R = _srgb2lin(sr),
      G = _srgb2lin(sg),
      B = _srgb2lin(sb);
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  }

  function mixColorOklab(color1, color2, t) {
    const [L1, a1, b1] = _rgbToOklab(color1);
    const [L2, a2, b2] = _rgbToOklab(color2);
    return oklabToHex(L1 + (L2 - L1) * t, a1 + (a2 - a1) * t, b1 + (b2 - b1) * t);
  }

  // ---- Body Colors ----

  // Halo is the Stellarium ssystem_major.ini `color`; the white core emerges from per-channel
  // clipping in coreColor. disk is a saturated fallback for bodies without an SVG asset.
  const BODY_COLORS = {
    Sun: { core: '#fffaf7', halo: '#fffaf7', disk: '#fffaf7' },
    Mercury: { core: '#fff6e9', halo: '#fff6e9', disk: '#c8baa6' },
    Venus: { core: '#fff5df', halo: '#fff5df', disk: '#e8dcc1' },
    Mars: { core: '#ffc481', halo: '#ffc481', disk: '#c97a3a' },
    Jupiter: { core: '#fffaee', halo: '#fffaee', disk: '#e0c89a' },
    Saturn: { core: '#fff3da', halo: '#fff3da', disk: '#d8c08a' },
    Uranus: { core: '#d5f4ff', halo: '#d5f4ff', disk: '#a8c8dc' },
    Neptune: { core: '#b7e8ff', halo: '#b7e8ff', disk: '#8aa8c4' },
    Moon: { core: '#fffcf7', halo: '#fffcf7', disk: null },

    // Galilean moons: companion dots only.
    Io: { core: '#ffe198', halo: '#ffe198', disk: null },
    Europa: { core: '#fff7e2', halo: '#fff7e2', disk: null },
    Ganymede: { core: '#fff5de', halo: '#fff5de', disk: null },
    Callisto: { core: '#fffae5', halo: '#fffae5', disk: null },
  };

  // ---- Body Core Color ----

  // Scales RGB so channels clip to white as brightness rises; params.* override the CM_* defaults.
  function coreColor(baseTintHex, mag, zS) {
    const [r, g, b] = _parseColor(baseTintHex);
    const B = overB(mag);
    const maxCh = Math.max(r, g, b, 0.001);
    const cmKM = typeof params !== 'undefined' && params.cmKM !== undefined ? params.cmKM : CM_K_M;
    const cmPM = typeof params !== 'undefined' && params.cmPM !== undefined ? params.cmPM : CM_P_M;
    const zDesat = typeof params !== 'undefined' && params.zoomDesat !== undefined ? params.zoomDesat : CM_ZOOM_DESAT;
    const M = Math.max(1 / maxCh, (cmKM * Math.pow(B, cmPM)) / Math.pow(Math.max(zS, 0.01), zDesat));
    const h = (x) => {
      const v = Math.min(255, Math.round(255 * x * M));
      return Math.max(0, v).toString(16).padStart(2, '0');
    };
    return '#' + h(r) + h(g) + h(b);
  }

  // bodyMag sets the clip strength. The default −5 saturates the core to white (bright planets,
  // Sun, Moon); pass a dimmer value (Uranus ≈ +5.7) to keep the hue.
  function colorForBody(bodyName, zS, bodyMag) {
    const c = BODY_COLORS[bodyName];
    if (!c) return { core: '#ffffff', halo: '#ffffff', disk: null };
    const m = bodyMag === undefined ? -5 : bodyMag;
    const core = coreColor(c.core, m, zS);
    return { core, halo: c.halo, disk: c.disk };
  }

  // ---- Radial Gradient CSS ----

  function _rgba(hex, alpha) {
    const [r, g, b] = _parseColor(hex);
    return (
      'rgba(' +
      Math.round(r * 255) +
      ',' +
      Math.round(g * 255) +
      ',' +
      Math.round(b * 255) +
      ',' +
      alpha.toFixed(3) +
      ')'
    );
  }

  function glowGradientCSS(coreCol, tint, coreR, glowR) {
    if (glowR <= 0) return '';

    // Solid core to 35%, a shoulder, then a thin tinted halo; a monotonic ramp would blur them.
    const cF = Math.round((100 * coreR) / Math.max(glowR, 0.001));
    const stop1 = Math.min(cF, 35); // end of solid white core
    const stop2 = Math.min(Math.max(cF + 15, 50), 55); // transition shoulder
    return (
      'radial-gradient(circle,' +
      _rgba(coreCol, 1.0) +
      ' 0%,' +
      _rgba(coreCol, 0.95) +
      ' ' +
      stop1 +
      '%,' +
      _rgba(coreCol, 0.55) +
      ' ' +
      stop2 +
      '%,' +
      _rgba(tint, 0.18) +
      ' 78%,' +
      _rgba(tint, 0.0) +
      ' 100%)'
    );
  }

  function glareGradientCSS(tint, glareR) {
    if (glareR <= 0) return null;
    return (
      'radial-gradient(circle,' +
      _rgba(tint, 0.035) +
      ' 0%,' +
      _rgba(tint, 0.012) +
      ' 45%,' +
      _rgba(tint, 0.0) +
      ' 100%)'
    );
  }

  // Lerps a hex color toward white in sRGB channel space; factor 0 is unchanged, 1 is '#ffffff'.
  function desaturateForDay(hex, factor) {
    const [r, g, b] = _parseColor(hex);
    const f = Math.max(0, Math.min(1, factor));
    const lr = r + (1 - r) * f;
    const lg = g + (1 - g) * f;
    const lb = b + (1 - b) * f;
    const h = (x) =>
      Math.max(0, Math.min(255, Math.round(255 * x)))
        .toString(16)
        .padStart(2, '0');
    return '#' + h(lr) + h(lg) + h(lb);
  }

  // ---- Runtime-Tunable Knobs ----
  // Editable from devtools, e.g. Lum.params.chromaScale = 0.5; Sky.update(TimeState.current);
  // not persisted.
  const params = {
    chromaScale: 0.7, // OKLab a/b multiplier for star core tints
    glowChromaScale: 1.0, // OKLab a/b multiplier for glow tints
    glowZoomBoost: 2.0, // LNB_GLOW_ON drop per unit zS above 1

    // Doc-only: coreOpacity hard-codes this clamp, which only bites past mag ≈ 17.6.
    coreFloor: 0.15,
    // Minimum alphaK of sub-pixel stars; every star fainter than mag 6.5 pins here.
    subPxAlphaFloor: 0.1,
    dustGain: 1.0, // sub-pixel alphaK multiplier, capped at 1 afterwards
    magEdge: 0.75, // mag width of the soft star cutoff

    // zoomDesat > 0 keeps spectral color when zooming in, 0 is zoom-independent, < 0 grows the
    // white core.
    zoomDesat: 0.5,
    cmKM: 0.7, // brightness coefficient for the white-core clip
    cmPM: 0.07, // brightness power for the white-core clip

    glareAlphaPeak: 0.06, // peak alpha of the glare halo

    // spikeAlpha 0 disables spikes; spike8 adds the 45° diagonal rays.
    spikeAlpha: 0.5,
    spike8: false,
    // Peak opacity of the starlight underlight before daylight and zoom factors; 0 hides it.
    starlightAlpha: 0.06,
    // Minimum disk size in px, so the body stays a phased disk at low zoom.
    sunMinDiskPx: 32,
    moonMinDiskPx: 32,
  };

  // ---- Public API ----

  return {
    // Constants
    Z_DISK_ON,
    Z_DISK_FULL,
    R_CORE_MAX,
    R_GLOW_MAX,
    R_GLARE_MAX,
    LNB_GLOW_ON,
    LNB_GLARE_ON,

    // Tunables
    params,

    // Functions
    clamp,
    smoothstep,
    overB,
    lnB,
    coreRadius,
    coreRadiusEx,
    glowRadius,
    glareRadius,
    spikeRadius,
    spriteRadii,
    coreOpacity,
    zoomScale,
    adaptationFactor,
    adaptedMagCutoff,
    diskAlpha,
    diskGlowReveal,
    footprintPx,
    coreColor,
    colorForBody,
    desaturateForDay,
    mixColorOklab,
    oklabToHex,
    _parseColor,
    _rgba,
    glowGradientCSS,
    glareGradientCSS,
  };
})();
