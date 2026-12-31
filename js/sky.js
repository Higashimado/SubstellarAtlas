/**
 * sky.js — stars, IAU constellations and xingguan drawn at their sub-stellar points.
 *
 * A star sits where it is at zenith, so the whole sky sheet moves west at 15°/h. Modes: off,
 * stars, iau, cn. Data lives under data/sky/ (stars, stick figures, boundaries, name dictionaries).
 *
 * Public API (Sky): init, setMode, cycleMode, cycleOrder, getMode, update, step, onStarClick, setLocale,
 * renderStarPanel.
 * Globals: L, Astronomy, Lum; optional: I18n, TimeState.
 */

const Sky = (() => {
  const _t =
    typeof I18n !== 'undefined'
      ? I18n.t.bind(I18n)
      : function (k) {
          return k;
        };

  // ` data-gloss="…"` attribute for a term label (shared themed glossary tooltip).
  const _glossAttr =
    typeof I18n !== 'undefined'
      ? I18n.glossAttr.bind(I18n)
      : function () {
          return '';
        };

  // ---- State ----

  let _map = null;
  let _mode = 'off';
  let _prevMode = 'off';
  const _loaded = { iau: false, cn: false };
  let _starClickCb = null;
  let _animating = false;
  let _overlaysSuppressed = false;

  // Hide rules set by the layer-conflict system, independent of the setMode animation rules.
  let _conflictIauHideStyle = null;
  let _conflictCnHideStyle = null;

  // Line segments shared by the IAU and CN figures.
  let _iauSegKeys = null; // Set<string>
  let _cnSegKeys = null;
  let _sharedSegKeys = null; // intersection

  const LINE_ANIM_DURATION = 380; // ms

  // Hide rules for the line layers, which stay on the map and are toggled via CSS.
  let _iauLineHideStyle = null;
  let _cnLineHideStyle = null;
  let _cnLabelHideStyle = null; // hides pre-created CN labels until iau→cn Phase 3
  let _cnPreloaded = false; // true when CN preload (lines + labels) is done

  let _stars = []; // tier-0 only: mag ≤ 6 (always loaded, sorted asc by mag)
  let _starById = new Map(); // id -> star (tier-0 + currently-loaded tile stars)
  let _dsos = []; // [{id,type,ra,dec,mag,size,messier,common}, ...]

  // Tile cache for tiers 1 and 2; entry: { tier, key, stars, entries, attached, lastUsed }.
  // `entries` is null until built, then parallel to `stars` with _starMarkers-shaped elements.
  const _tileCache = new Map(); // key = `${tier}:${ra}-${dec}`

  // Shape: { raBins, decBins, raStep, decStep, tiers: { 1: {...}, 2: {...} } }.
  let _tileManifest = null;
  const _tileInFlight = new Map(); // key -> Promise (dedup concurrent fetches)

  // Gaia tier-2 uses a 5° grid (72×36); panning at mid zoom touches many light tiles, so the
  // cache stays large to avoid thrash.
  const TILE_LRU_LIMIT = 384; // max cached tiles across all tiers

  // Flood valves for tier-2 (Gaia dust, ~5.5M stars in 2592 tiles), all applied in
  // refreshViewTiles: Z_GAIA_MIN (no tier-2 below this zoom), MAX_TIER2_TILES_PER_REFRESH
  // (centre-first budget) and MAX_CONCURRENT_FETCH (simultaneous fetches).
  const Z_GAIA_MIN = 5;
  const MAX_TIER2_TILES_PER_REFRESH = 64;
  const MAX_CONCURRENT_FETCH = 6;

  let _linesW = null; // GeoJSON FC
  let _linesC = null;
  let _boundsW = null;
  let _namesW = null;
  let _namesC = null;

  let _starsLayer = null; // L.LayerGroup of CircleMarker
  let _dsoLabelLayer = null; // L.LayerGroup of DSO name-label divIcons only
  let _dsoCanvas = null; // DsoCanvasLayer — draws DSO symbols

  // Synthetic integrated-starlight underlight (StarlightCanvasLayer); the baked texture is
  // tinted once on load.
  let _starlightLayer = null;
  let _starlightTex = null; // tinted offscreen canvas, or null until loaded
  let _starlightMeta = null; // manifest.starlight block
  let _starlightAlpha = 0; // computed each update(): baseAlpha·(1−adaptA)·zoomFade
  const STARLIGHT_TINT = '#fff1dc'; // warm-white multiply tint for the grayscale

  let _iauLines = null;
  let _iauBounds = null;
  let _iauNames = null; // constellation labels (rank ≤ 3)
  let _iauStarLabels = null; // per-star Latin labels (Sirius, Vega, …)

  let _cnLines = null;
  let _cnNames = null; // xingguan labels
  let _cnStarLabels = null; // per-star Chinese labels (天狼星 = Sirius)

  let _starsStarLabels = null; // proper-name labels for stars-only mode (北河三 = Pollux)
  let _currentZoom = null; // updated from map.zoomend; drives label density

  // Star marker metadata, parallel to _stars order.
  const _starMarkers = [];

  // Per-feature Leaflet primitive caches (kept across update() calls)
  const _iauLineCache = new Map(); // featureId -> [Polyline, ...]
  const _cnLineCache = new Map();
  const _iauBoundsCache = new Map(); // featureId -> [Polygon, ...]
  const _iauNameCache = new Map(); // constellation labels
  const _cnNameCache = new Map();
  const _iauStarLabelCache = new Map(); // star index -> [Marker copies]
  const _cnStarLabelCache = new Map();
  const _starsStarLabelCache = new Map();

  // ---- Localized Names ----

  const I18N = { locale: 'zh-Hans', dicts: { iau: {}, cn: {}, stars: {} }, locales: ['zh-Hans'] };

  // Sorted xingguan name prefixes (longest first) for stripping in map labels.
  let _xgPrefixes = [];
  let _xgSuppressed = new Set();

  // Maps localized xingguan meaning → pinyin, built from the cn constellation dict.
  // Used to convert alias display from "2 Northern Pole" → "2 Beiji" in parentheticals.
  let _cnMeaningToPinyin = {};

  async function loadLocale(locale) {
    const target = locale || 'zh-Hans';

    // Falls back to zh-Hans when the locale file is missing.
    async function fetchOrFallback(path, fallbackPath) {
      try {
        const r = await fetch(path);
        if (r.ok) return r.json();
      } catch (_) {}
      return fetch(fallbackPath).then((r) => r.json());
    }

    // IAU constellation names only exist for zh-Hans; other locales fall back.
    // CN constellation labels and star names have per-locale files.
    const [iau, cn, stars] = await Promise.all([
      fetchOrFallback(
        `data/sky/i18n/${target}/constellations.iau.json`,
        'data/sky/i18n/zh-Hans/constellations.iau.json'
      ),
      fetchOrFallback(
        `data/sky/i18n/${target}/constellations.cn.json?v=1`,
        'data/sky/i18n/zh-Hans/constellations.cn.json?v=1'
      ),
      fetchOrFallback(`data/sky/i18n/${target}/stars.json?v=1`, 'data/sky/i18n/zh-Hans/stars.json?v=1'),
    ]);
    I18N.locale = target;
    I18N.dicts = { iau, cn, stars };

    // Xingguan prefixes, longest first, for label stripping: cn dict names plus the pinyin
    // prefixes of star names (non-CJK cn dicts hold meanings like "Wall", star names use "Bi").
    const names = new Set(Object.values(cn).map((v) => _pinyinOf(v)));
    for (const sv of Object.values(stars)) {
      const pv = _pinyinOf(sv);

      // "N Prefix" → extract Prefix
      const m1 = pv.match(/^\d+[A-Za-z]?\s+(.+)$/);
      if (m1) {
        names.add(m1[1]);
        continue;
      }

      // "Added N Prefix" → extract Prefix
      const m2 = pv.match(/^(?:Added|Ajouté|Añadido)\s+\d+\s+(.+)$/);
      if (m2) {
        names.add(m2[1]);
        continue;
      }
    }
    _xgPrefixes = [...names].sort((a, b) => b.length - a.length);

    // Build meaning→pinyin reverse map for alias display ("Northern Pole"→"Beiji").
    // Only populated for locales where cn dict uses "Pinyin|Meaning" format.
    _cnMeaningToPinyin = {};
    for (const v of Object.values(cn)) {
      const bar = v.indexOf('|');
      if (bar >= 0) _cnMeaningToPinyin[v.substring(bar + 1)] = v.substring(0, bar);
    }

    // Xingguan names that also appear verbatim as a star name — the star label
    // already covers these, so the xingguan constellation label is redundant.
    const starNameSet = new Set();
    for (const v of Object.values(stars)) {
      const pv = _pinyinOf(v);
      starNameSet.add(pv);
      const c = pv.indexOf('，');
      if (c >= 0) starNameSet.add(pv.substring(0, c));
    }
    _xgSuppressed = new Set();
    for (const [id, xgName] of Object.entries(cn)) {
      if (starNameSet.has(_pinyinOf(xgName))) _xgSuppressed.add(id);
    }
    if (typeof Globe !== 'undefined') Globe.refresh();
  }

  // Translate IAU 3-letter code → localized name.
  function tConst(code) {
    return (code && I18N.dicts.iau[code]) || code || '';
  }

  // Extract pinyin (before |) or meaning (after |) from "pinyin|meaning" values.
  // Plain values (no pipe) are returned as-is from either accessor.
  function _pinyinOf(val) {
    if (!val) return val;
    const p = val.indexOf('|');
    return p >= 0 ? val.substring(0, p) : val;
  }

  function _meaningOf(val) {
    if (!val) return null;
    const p = val.indexOf('|');
    return p >= 0 ? val.substring(p + 1) : null;
  }

  function tXingguan(id) {
    return _pinyinOf((id && I18N.dicts.cn[id]) || id || '');
  }

  function tXingguanMeaning(id) {
    return _meaningOf(id && I18N.dicts.cn[id]);
  }

  // Bayer abbreviations as HYG writes them → full Greek names.
  const BAYER_FULL = {
    Alp: 'Alpha',
    Bet: 'Beta',
    Gam: 'Gamma',
    Del: 'Delta',
    Eps: 'Epsilon',
    Zet: 'Zeta',
    Eta: 'Eta',
    The: 'Theta',
    Iot: 'Iota',
    Kap: 'Kappa',
    Lam: 'Lambda',
    Mu: 'Mu',
    Nu: 'Nu',
    Xi: 'Xi',
    Omi: 'Omicron',
    Pi: 'Pi',
    Rho: 'Rho',
    Sig: 'Sigma',
    Tau: 'Tau',
    Ups: 'Upsilon',
    Phi: 'Phi',
    Chi: 'Chi',
    Psi: 'Psi',
    Ome: 'Omega',
  };

  // IAU constellation code → Latin genitive.
  const CONST_GEN = {
    And: 'Andromedae',
    Ant: 'Antliae',
    Aps: 'Apodis',
    Aqr: 'Aquarii',
    Aql: 'Aquilae',
    Ara: 'Arae',
    Ari: 'Arietis',
    Aur: 'Aurigae',
    Boo: 'Boötis',
    Cae: 'Caeli',
    Cam: 'Camelopardalis',
    Cnc: 'Cancri',
    CVn: 'Canum Venaticorum',
    CMa: 'Canis Majoris',
    CMi: 'Canis Minoris',
    Cap: 'Capricorni',
    Car: 'Carinae',
    Cas: 'Cassiopeiae',
    Cen: 'Centauri',
    Cep: 'Cephei',
    Cet: 'Ceti',
    Cha: 'Chamaeleontis',
    Cir: 'Circini',
    Col: 'Columbae',
    Com: 'Comae Berenices',
    CrA: 'Coronae Australis',
    CrB: 'Coronae Borealis',
    Crv: 'Corvi',
    Crt: 'Crateris',
    Cru: 'Crucis',
    Cyg: 'Cygni',
    Del: 'Delphini',
    Dor: 'Doradus',
    Dra: 'Draconis',
    Equ: 'Equulei',
    Eri: 'Eridani',
    For: 'Fornacis',
    Gem: 'Geminorum',
    Gru: 'Gruis',
    Her: 'Herculis',
    Hor: 'Horologii',
    Hya: 'Hydrae',
    Hyi: 'Hydri',
    Ind: 'Indi',
    Lac: 'Lacertae',
    Leo: 'Leonis',
    LMi: 'Leonis Minoris',
    Lep: 'Leporis',
    Lib: 'Librae',
    Lup: 'Lupi',
    Lyn: 'Lyncis',
    Lyr: 'Lyrae',
    Men: 'Mensae',
    Mic: 'Microscopii',
    Mon: 'Monocerotis',
    Mus: 'Muscae',
    Nor: 'Normae',
    Oct: 'Octantis',
    Oph: 'Ophiuchi',
    Ori: 'Orionis',
    Pav: 'Pavonis',
    Peg: 'Pegasi',
    Per: 'Persei',
    Phe: 'Phoenicis',
    Pic: 'Pictoris',
    Psc: 'Piscium',
    PsA: 'Piscis Austrini',
    Pup: 'Puppis',
    Pyx: 'Pyxidis',
    Ret: 'Reticuli',
    Sge: 'Sagittae',
    Sgr: 'Sagittarii',
    Sco: 'Scorpii',
    Scl: 'Sculptoris',
    Sct: 'Scuti',
    Ser: 'Serpentis',
    Sex: 'Sextantis',
    Tau: 'Tauri',
    Tel: 'Telescopii',
    Tri: 'Trianguli',
    TrA: 'Trianguli Australis',
    Tuc: 'Tucanae',
    UMa: 'Ursae Majoris',
    UMi: 'Ursae Minoris',
    Vel: 'Velorum',
    Vir: 'Virginis',
    Vol: 'Volantis',
    Vul: 'Vulpeculae',
  };

  // Latin designation: proper name (Sirius), else Bayer-Flamsteed with the Latin genitive, else
  // catalog ID. Never empty.
  function tStarLatin(star) {
    if (!star) return '';
    if (star.proper) return star.proper;
    if (star.bf) {
      const m = star.bf.match(/^\s*(\d*)\s*([A-Z][a-z]{1,3})?\s*(\d*)\s*(\w{2,3})\s*$/);
      if (m) {
        const [, flam, bayer, suffix, code] = m;
        const gen = CONST_GEN[code];
        if (gen) {
          if (bayer && BAYER_FULL[bayer]) {
            const sup = suffix ? suffix.replace(/\d/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d]) : '';
            return `${BAYER_FULL[bayer]}${sup} ${gen}`;
          }
          if (flam) return `${flam} ${gen}`;
        }
      }

      // Lowercase single-letter Bayer (Lacaille): "p Car", "9i  Per"
      const lc = star.bf.match(/^\s*(\d*)\s*([a-z])\d?\s+(\w{2,3})\s*$/);
      if (lc) {
        const gen = CONST_GEN[lc[3]];
        if (gen) return lc[1] ? `${lc[2]} ${gen} (${lc[1]})` : `${lc[2]} ${gen}`;
      }
      const fb = star.bf.match(/^(\S+)\s+(\w{3})\s*$/);
      if (fb) return `${tConst(fb[2])} ${fb[1]}`;
      return star.bf;
    }
    if (star.hip) return `HIP ${star.hip}`;
    if (star.hd) return `HD ${star.hd}`;
    return `★${star.id}`;
  }

  // CJK-formatted designation: "巨蟹座 σ³" (巨蟹座 = Cancer).
  function tStarCJKDesig(star) {
    if (!star || !star.bf) return null;
    const m = star.bf.match(/^\s*(\d*)\s*([A-Z][a-z]{1,3})?\s*(\d*)\s*(\w{2,3})\s*$/);
    if (m) {
      const [, flam, bayer, suffix, code] = m;
      const constName = tConst(code);
      if (!constName || constName === code) return null;
      if (bayer && BAYER_ABBR[bayer]) {
        const sup = suffix ? suffix.replace(/\d/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d]) : '';
        return `${constName} ${BAYER_ABBR[bayer]}${sup}`;
      }
      if (flam) return `${constName} ${flam}`;
      return null;
    }

    // Lowercase single-letter Bayer (Lacaille): "p Car", "9i  Per"
    const lc = star.bf.match(/^\s*(\d*)\s*([a-z])\d?\s+(\w{2,3})\s*$/);
    if (lc) {
      const constName = tConst(lc[3]);
      if (constName && constName !== lc[3]) return `${constName} ${lc[2]}`;
    }
    return null;
  }

  // Bayer abbreviations as HYG's `bf` writes them ("9Alp CMa" = Flamsteed 9, α CMa) → Greek.
  const BAYER_ABBR = {
    Alp: 'α',
    Bet: 'β',
    Gam: 'γ',
    Del: 'δ',
    Eps: 'ε',
    Zet: 'ζ',
    Eta: 'η',
    The: 'θ',
    Iot: 'ι',
    Kap: 'κ',
    Lam: 'λ',
    Mu: 'μ',
    Nu: 'ν',
    Xi: 'ξ',
    Omi: 'ο',
    Pi: 'π',
    Rho: 'ρ',
    Sig: 'σ',
    Tau: 'τ',
    Ups: 'υ',
    Phi: 'φ',
    Chi: 'χ',
    Psi: 'ψ',
    Ome: 'ω',
  };

  const SUPERSCRIPT_DIGITS = { 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };

  // Greek Bayer letter for on-map labels; Flamsteed-only entries ("60 Tau") return the number.
  function tStarBayer(star) {
    if (!star || !star.bf) return null;

    // Pattern A: optional Flamsteed digits + Bayer abbr + optional component digit + IAU code
    // e.g. "Alp Cen", "Alp1Cen", "Alp2Cen"
    const m = star.bf.match(/^\s*\d*\s*([A-Z][a-z]{1,3})(\d?)\s*\w{3}\s*$/);
    if (m && BAYER_ABBR[m[1]]) {
      const sup = m[2] ? SUPERSCRIPT_DIGITS[m[2]] || '' : '';
      return BAYER_ABBR[m[1]] + sup;
    }

    // Pattern B: already a single Greek letter (some HYG entries)
    const g = star.bf.match(/^\s*([α-ω])(\d?)\s*\w{3}\s*$/);
    if (g) {
      const sup = g[2] ? SUPERSCRIPT_DIGITS[g[2]] || '' : '';
      return g[1] + sup;
    }

    // Pattern C: lowercase single-letter Bayer (Lacaille), e.g. "p Car", "9i Per"
    const lc = star.bf.match(/^\s*\d*\s*([a-z])\d?\s+\w{3}\s*$/);
    if (lc) return lc[1];

    // Pattern D: Flamsteed number only, e.g. "27    Tau"
    const fl = star.bf.match(/^\s*(\d+)\s+\w{3}\s*$/);
    if (fl) return fl[1];
    return null;
  }

  // Star name from the locale dict (pinyin half of "pinyin|meaning", or plain zh-Hans).
  // Comma-joined entries keep only the first part.
  function tStarChinese(star) {
    if (!star || !star.hip) return null;
    const raw = I18N.dicts.stars[star.hip] || null;
    if (!raw) return null;
    const val = _pinyinOf(raw);
    const comma = val.indexOf('，');
    return comma >= 0 ? val.substring(0, comma) : val;
  }

  // Meaning half of the star dict entry (after |), or null.
  function tStarMeaning(star) {
    if (!star || !star.hip) return null;
    const raw = I18N.dicts.stars[star.hip] || null;
    if (!raw) return null;
    const m = _meaningOf(raw);
    if (!m) return null;
    const comma = m.indexOf('，');
    return comma >= 0 ? m.substring(0, comma) : m;
  }

  // Alias after "，", or null. Search the raw string before applying _pinyinOf: non-CJK entries
  // read "pinyin|meaning，alias" and _pinyinOf would truncate at "|".
  function tStarXingguanSuffix(star) {
    if (!star || !star.hip) return null;
    const raw = I18N.dicts.stars[star.hip] || null;
    if (!raw) return null;
    const comma = raw.indexOf('，');
    if (comma < 0) return null;
    return (
      raw
        .substring(comma + 1)
        .split('，')
        .map((s) => _pinyinOf(s.trim()))
        .join('，') || null
    );
  }

  // Alias segment from meaning form to pinyin, Latin locales only; CJK aliases (no \d+ prefix)
  // pass through. "2 Northern Pole" → "2 Beiji".
  function _aliasDisplayPinyin(alias) {
    const m =
      alias.match(/^(\d+[A-Za-z]?)\s+(.+)$/) || alias.match(/^((?:Added|Ajouté|Añadido)\s+\d+[A-Za-z]?)\s+(.+)$/);
    if (!m) return alias;
    const py = _cnMeaningToPinyin[m[2]];
    return py ? `${m[1]} ${py}` : alias;
  }

  // Short CN-mode map label: strips the xingguan prefix and keeps the number, "参宿三" → "三"
  // (参宿 = Shen) or "2 Bi" → "2". Names without a number pattern stay whole.
  function tStarCnLabel(star) {
    let full = tStarChinese(star);
    if (!full) return null;
    const comma = full.indexOf('，');
    if (comma >= 0) full = full.substring(0, comma);

    // Pinyin format: "N Prefix" or "NA Prefix" — number(+letter) before prefix
    const numFirst = full.match(/^(\d+[A-Za-z]?)\s+(.+)$/);
    if (numFirst) {
      for (const prefix of _xgPrefixes) {
        if (numFirst[2] === prefix) return numFirst[1];
      }
    }

    // "Added N Prefix" format — strip trailing xingguan name
    const zengMatch = full.match(/^((?:Added|Ajouté|Añadido)\s+\d+)\s+(.+)$/);
    if (zengMatch) {
      for (const prefix of _xgPrefixes) {
        if (zengMatch[2] === prefix) return zengMatch[1];
      }
    }

    // Chinese format: prefix + numeral suffix (optional Latin letter suffix)
    for (const prefix of _xgPrefixes) {
      if (!full.startsWith(prefix)) continue;
      const rest = full.substring(prefix.length);
      if (!rest) break;
      const trimmed = rest.replace(/^\s+/, '');
      if (!trimmed) break;
      if (/^[增一二三四五六七八九十廿卅]+[A-Za-z]?$/.test(trimmed)) return trimmed;
      if (/^(Added\s+)?\d+[A-Za-z]?$/.test(trimmed)) return trimmed;
      break;
    }
    return full;
  }

  function tStar(star) {
    const preferCJK = typeof I18n !== 'undefined' && I18n.isZhOrJa();
    if (preferCJK) return tStarChinese(star) || tStarLatin(star);

    // For non-CJK: prefer proper name, then xingguan English name (from
    // locale-specific stars dict), then Bayer/Flamsteed, then catalog ID.
    if (star && star.proper) return star.proper;
    return tStarChinese(star) || tStarLatin(star) || '';
  }

  // ---- Core Math ----

  function gmstDeg(date) {
    // Astronomy Engine returns Greenwich apparent sidereal time in hours.
    return Astronomy.SiderealTime(date) * 15;
  }

  // GeoUtils.skyFrame every J2000 direction below is projected with.
  let _frame = null;

  // Selects the sky frame for `date` and returns its sidereal time in degrees. MUST run before any
  // starSubPoint() call or RA/Dec cull for that date.
  function setSkyTime(date) {
    _frame = GeoUtils.skyFrame(date);
    return gmstDeg(date);
  }

  function wrap180(x) {
    return ((x + 540) % 360) - 180;
  }

  // Ground point [lat, lng] of a direction on the equator of date.
  function subStellar(raDeg, decDeg, gmst) {
    return [decDeg, wrap180(raDeg - gmst)];
  }

  // Ground point [lat, lng] of a J2000 catalog direction.
  function starSubPoint(raDeg, decDeg, gmst) {
    const p = GeoUtils.ofDate(raDeg, decDeg, _frame);
    return subStellar(p[0], p[1], gmst);
  }

  // Slack in degrees for culling J2000 coordinates against an of-date window whose mean RA shift
  // is already removed. First-order precession, Meeus, Astronomical Algorithms, ch. 21.
  function _frameSlack(latMin, latMax) {
    const lat = Math.min(86, Math.max(Math.abs(latMin), Math.abs(latMax)));
    return { ra: _frame.tilt * Math.tan((lat * Math.PI) / 180), dec: _frame.tilt };
  }

  // Bakes an (RA, Dec) bbox onto each feature so viewport culling is a 4-number comparison.
  // A feature crossing RA 0° (Pisces, 350°..15°) is found by the largest gap in sorted RA and
  // stored with raLo > raHi.
  function _bakeBboxOnFeature(f) {
    if (!f || !f.geometry) return;
    const raVals = [];
    let decLo = +Infinity,
      decHi = -Infinity;
    function walkRing(ring) {
      for (const pt of ring) {
        // Source GeoJSON stores RA in [-180, 180]; the viewport RA range is in [0, 360).
        let ra = pt[0];
        if (ra < 0) ra += 360;
        const dec = pt[1];
        raVals.push(ra);
        if (dec < decLo) decLo = dec;
        if (dec > decHi) decHi = dec;
      }
    }

    const g = f.geometry;
    if (g.type === 'MultiLineString' || g.type === 'Polygon') {
      for (const ring of g.coordinates) walkRing(ring);
    } else if (g.type === 'LineString') {
      walkRing(g.coordinates);
    } else if (g.type === 'MultiPolygon') {
      for (const poly of g.coordinates) for (const ring of poly) walkRing(ring);
    }
    if (!raVals.length) return;
    raVals.sort((a, b) => a - b);
    let maxGap = 0,
      maxGapIdx = -1;
    for (let i = 1; i < raVals.length; i++) {
      const g2 = raVals[i] - raVals[i - 1];
      if (g2 > maxGap) {
        maxGap = g2;
        maxGapIdx = i;
      }
    }
    const wrapGap = raVals[0] + 360 - raVals[raVals.length - 1];
    let raLo, raHi;
    if (wrapGap >= maxGap) {
      raLo = raVals[0];
      raHi = raVals[raVals.length - 1];
    } else {
      // Feature wraps; bbox is [raLo, 360] ∪ [0, raHi] with raLo > raHi.
      raLo = raVals[maxGapIdx];
      raHi = raVals[maxGapIdx - 1];
    }
    f._bbox = { raLo, raHi, decLo, decHi };
  }

  function bakeFeatureBBoxes(fc) {
    if (!fc || !fc.features) return;
    for (const f of fc.features) _bakeBboxOnFeature(f);
  }

  // Slack in degrees around the viewport for every viewport cull in this module; MUST span the
  // 256px rebuild bucket, since update() reruns on moveend only once the view leaves it.
  function _viewSlackDeg() {
    return GeoUtils.rebuildSlackDeg(_map);
  }

  // Viewport J2000 RA/Dec bbox via inverse subStellar (ra = lng + gmst). raLo>raHi means the box
  // wraps RA 0; `all` is set when the longitude span is ≥ 360°.
  function viewportRaDecBox(gmst) {
    if (!_map) return null;
    const b = _map.getBounds();
    const slack = _viewSlackDeg();

    // A bucket spans no more degrees of latitude than of longitude on Mercator, so the longitude
    // slack also covers the vertical drift.
    const tilt = _frameSlack(b.getSouth(), b.getNorth());
    const decLo = b.getSouth() - Math.max(2, slack) - tilt.dec;
    const decHi = b.getNorth() + Math.max(2, slack) + tilt.dec;
    const raPad = slack + tilt.ra;
    const lngSpan = b.getEast() - b.getWest() + 2 * raPad;
    if (lngSpan >= 360) return { raLo: 0, raHi: 360, decLo, decHi, all: true };
    const ra0 = gmst - _frame.raShift;
    const raLo = (((b.getWest() - raPad + ra0) % 360) + 360) % 360;
    const raHi = (((b.getEast() + raPad + ra0) % 360) + 360) % 360;
    return { raLo, raHi, decLo, decHi };
  }

  function _bboxOverlaps(fb, vp) {
    if (!fb || !vp) return true; // safety: no bbox → don't cull
    if (vp.all) return fb.decLo <= vp.decHi && fb.decHi >= vp.decLo;
    if (fb.decLo > vp.decHi || fb.decHi < vp.decLo) return false;
    function segs(box) {
      return box.raLo <= box.raHi
        ? [[box.raLo, box.raHi]]
        : [
            [box.raLo, 360],
            [0, box.raHi],
          ];
    }
    const fs = segs(fb),
      vs = segs(vp);
    for (let i = 0; i < fs.length; i++) {
      for (let j = 0; j < vs.length; j++) {
        if (fs[i][0] <= vs[j][1] && fs[i][1] >= vs[j][0]) return true;
      }
    }
    return false;
  }

  // Great-circle distance in degrees (haversine).
  function gcDeg(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180;
    const dLat = (lat2 - lat1) * r;
    const dLon = (lon2 - lon1) * r;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
    return (2 * Math.asin(Math.min(1, Math.sqrt(a)))) / r;
  }

  // MUST equal MAP_LNG_WEST / MAP_LNG_EAST in js/map.js. Sky features are drawn as copies
  // offset by k*360° across this range.
  const MAP_LNG_WEST = -200;
  const MAP_LNG_EAST = +520;

  // Unwraps a polyline's longitudes so adjacent points differ by at most 180°; the output may
  // leave [-180, +180).
  function unwrapLons(points) {
    if (points.length < 2) return points.map((p) => p.slice());
    const out = [points[0].slice()];
    let prev = out[0][1];
    for (let i = 1; i < points.length; i++) {
      let lon = points[i][1];
      while (lon - prev > 180) lon -= 360;
      while (lon - prev < -180) lon += 360;
      out.push([points[i][0], lon]);
      prev = lon;
    }
    return out;
  }

  // The k*360 longitude offsets covering the visible wrapped range of a geometry spanning
  // [minLon, maxLon] after unwrap. West/east are clamped to the viewport (plus _viewSlackDeg)
  // ∩ MAP_LNG_WEST/EAST so only visible wraps emit polylines.
  function wrapOffsets(minLon, maxLon) {
    let west = MAP_LNG_WEST,
      east = MAP_LNG_EAST;
    if (_map) {
      const b = _map.getBounds();
      const slack = _viewSlackDeg();
      west = Math.max(west, b.getWest() - slack);
      east = Math.min(east, b.getEast() + slack);
    }
    const kMin = Math.floor((west - maxLon) / 360);
    const kMax = Math.ceil((east - minLon) / 360);
    const ks = [];
    for (let k = kMin; k <= kMax; k++) ks.push(k * 360);
    return ks.length ? ks : [0];
  }

  function shiftLatLngs(points, dLon) {
    if (dLon === 0) return points;
    const out = new Array(points.length);
    for (let i = 0; i < points.length; i++) out[i] = [points[i][0], points[i][1] + dLon];
    return out;
  }

  // ---- Star Size and Opacity ----

  function starRadius(mag) {
    return Lum.coreRadius(Lum.lnB(mag));
  }

  function starOpacity(mag, adaptFactor) {
    return Lum.coreOpacity(Lum.lnB(mag), adaptFactor);
  }

  // ---- OKLab Utilities ----

  const _cl01 = (x) => Math.max(0, Math.min(1, x));
  const _lin2srgb = (c) => ((c = _cl01(c)), c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  function _oklabToHex(L, a, b) {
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

  function _oklchToLab(L, C, H) {
    const r = (H * Math.PI) / 180;
    return [L, C * Math.cos(r), C * Math.sin(r)];
  }

  function _interpAnchors(anchors, x, chromaScale) {
    x = Math.max(anchors[0][0], Math.min(anchors[anchors.length - 1][0], x));
    let lo = anchors[0],
      hi = anchors[anchors.length - 1];
    for (let i = 0; i < anchors.length - 1; i++) {
      if (x >= anchors[i][0] && x <= anchors[i + 1][0]) {
        lo = anchors[i];
        hi = anchors[i + 1];
        break;
      }
    }
    const t = hi[0] > lo[0] ? (x - lo[0]) / (hi[0] - lo[0]) : 0;
    const L = lo[1] + (hi[1] - lo[1]) * t;
    const a = (lo[2] + (hi[2] - lo[2]) * t) * chromaScale;
    const b = (lo[3] + (hi[3] - lo[3]) * t) * chromaScale;
    return _oklabToHex(L, a, b);
  }

  // ---- B-V Tint ----

  // Anchors sit at real B-V breakpoints so K→M spans correctly.
  const _BV_ANCHORS = [
    [-0.35, ..._oklchToLab(0.84, 0.13, 256)],
    [-0.15, ..._oklchToLab(0.88, 0.09, 252)],
    [0.0, ..._oklchToLab(0.94, 0.035, 244)],
    [0.3, ..._oklchToLab(0.95, 0.022, 108)],
    [0.58, ..._oklchToLab(0.92, 0.085, 95)],
    [0.81, ..._oklchToLab(0.83, 0.125, 68)],
    [1.4, ..._oklchToLab(0.74, 0.15, 50)],
    [2.0, ..._oklchToLab(0.66, 0.165, 36)],
  ];

  function bvTint(bv, chromaScale) {
    if (chromaScale === undefined) chromaScale = (Lum.params && Lum.params.chromaScale) || 0.7;
    return _interpAnchors(_BV_ANCHORS, bv, chromaScale);
  }

  // Ballesteros (2012) B-V → effective temperature
  function bvToTeff(bv) {
    return 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
  }

  // ---- Spectral Tint ----

  // Fallback for stars without B-V.
  const _SP_BASE = { W: 0, O: 1, B: 2, A: 3, F: 4, G: 5, K: 6, M: 7 };
  const _SP_ANCH = [
    [0, ..._oklchToLab(0.85, 0.085, 278)],
    [1, ..._oklchToLab(0.84, 0.08, 256)],
    [2, ..._oklchToLab(0.88, 0.055, 252)],
    [3, ..._oklchToLab(0.93, 0.022, 246)],
    [4, ..._oklchToLab(0.94, 0.016, 110)],
    [5, ..._oklchToLab(0.91, 0.055, 96)],
    [6, ..._oklchToLab(0.83, 0.085, 70)],
    [7, ..._oklchToLab(0.75, 0.1, 52)],
    [8, ..._oklchToLab(0.68, 0.11, 38)],
  ];

  function spectralTint(type, chromaScale) {
    if (chromaScale === undefined) chromaScale = (Lum.params && Lum.params.chromaScale) || 0.7;
    const mt = /^([WOBAFGKM])\s*(\d)?/i.exec((type || '').trim());
    if (!mt) return '#e7e3da';
    const letter = mt[1].toUpperCase();
    const n = mt[2] !== undefined ? +mt[2] : 5;
    const p = Math.max(0, Math.min(8, (letter === 'M' ? 7 : _SP_BASE[letter]) + n / 10));
    return _interpAnchors(_SP_ANCH, p, chromaScale);
  }

  // ---- Star Tint ----

  function starTint(star, chromaScale) {
    if (chromaScale === undefined) chromaScale = (Lum.params && Lum.params.chromaScale) || 0.7;
    if (Number.isFinite(star.ci)) return bvTint(star.ci, chromaScale);
    if (star.sp) return spectralTint(star.sp, chromaScale);
    return '#e7e3da';
  }

  function starCoreColor(tintHex, mag, zS) {
    if (zS === undefined) zS = 1;
    return Lum.coreColor(tintHex, mag, zS);
  }

  // ---- Data Loading ----

  async function fetchJson(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return r.json();
  }

  const _dsoMarkers = []; // parallel array aligned with _dsos

  async function loadCore() {
    const [stars, namesW, dsos, manifest] = await Promise.all([
      fetchJson('data/sky/stars.json'),
      fetchJson('data/sky/names.west.json'),
      fetchJson('data/dso/catalog.json').catch(() => []),
      fetchJson('data/sky/tiles/manifest.json').catch(() => null),
    ]);
    _stars = stars;
    _tileManifest = manifest;
    _starById.clear();
    for (const s of stars) _starById.set(s.id, s);
    _namesW = namesW;
    _dsos = dsos;
    _starlightMeta = manifest && manifest.starlight ? manifest.starlight : null;
    if (_starlightMeta) _loadStarlightTexture(_starlightMeta.file);
    const initLocale = typeof I18n !== 'undefined' ? I18n.getLocale() : 'zh-Hans';
    await loadLocale(initLocale);
  }

  async function loadIau() {
    if (_loaded.iau) return;
    const [lines, bounds] = await Promise.all([
      fetchJson('data/sky/lines.west.geojson'),
      fetchJson('data/sky/bounds.west.geojson'),
    ]);
    _linesW = lines;
    _boundsW = bounds;
    bakeFeatureBBoxes(_linesW);
    bakeFeatureBBoxes(_boundsW);
    _loaded.iau = true;
  }

  async function loadCn() {
    if (_loaded.cn) return;
    const [lines, names] = await Promise.all([
      fetchJson('data/sky/lines.cn.geojson'),
      fetchJson('data/sky/names.cn.json'),
    ]);
    _linesC = lines;
    _namesC = names;
    bakeFeatureBBoxes(_linesC);
    _loaded.cn = true;
  }

  // Longitude offsets of each star's world-wrap copies; five cover the map's -200°…+520° bounds.
  const STAR_COPY_OFFSETS = [-720, -360, 0, +360, +720];

  // True while body.day-mask-active is set (day veil on); the star magnitude cutoff then drops
  // by 1, since a bright sky washes out the faintest stars first.
  function _isDayMode() {
    return typeof document !== 'undefined' && document.body && document.body.classList.contains('day-mask-active');
  }

  // Zoom-adaptive magnitude cutoff for star dots. Tiers 1 and 2 are viewport-loaded (see
  // refreshViewTiles).
  function magCutoffForStarMarkers(zoom) {
    // Zoom ≤ 5 uses 6.0, the naked-eye limit that tier-0 already covers. Above mag 8 the fill
    // is the Gaia tier-2, revealed in zoom steps up to 13.0.
    let base;
    if (zoom == null || zoom <= 5) base = 6.0;
    else if (zoom <= 6) base = 7.5;
    else if (zoom <= 7) base = 9.0;
    else if (zoom <= 8) base = 10.5;
    else if (zoom <= 9) base = 11.5;
    else if (zoom <= 10) base = 12.0;
    else if (zoom <= 11) base = 12.5;
    else base = 13.0;

    // Day veil cuts the dimmest tier: dim stars wash out first in a bright sky.
    if (_isDayMode()) base -= 1.0;
    return base;
  }

  // The same between whole zooms, for a view that passes through them.
  function magCutoffBetween(zoom) {
    const low = magCutoffForStarMarkers(Math.floor(zoom));
    return low + (magCutoffForStarMarkers(Math.ceil(zoom)) - low) * (zoom - Math.floor(zoom));
  }

  // Click-mag cutoff by zoom: stars dimmer than this are drawn but excluded from
  // the canvas hit table (so "dust" stars at low zoom don't eat pointer events).
  function magCutoffForStarClicks(zoom) {
    if (zoom == null || zoom <= 5) return 4.0;
    if (zoom <= 6) return 5.0;
    if (zoom <= 7) return 7.5;

    // Cap clickable stars at the HYG limit (mag 8). The Gaia tier-2 fill is
    // nameless "dust" with no popup/metadata, so it must never enter the hit
    // table even when drawn at high zoom.
    return Math.min(8.0, magCutoffForStarMarkers(zoom));
  }

  // Prefix length: _starMarkers[0..count) currently have their copies attached
  // to _starsLayer. Since _stars is sorted ascending by magnitude, the
  // mag-≤-cutoff working set is always a prefix — no per-star scanning needed.
  let _attachedCount = 0;

  function applyStarVisibility(cutoff) {
    if (!_starsLayer || _starMarkers.length === 0) return;

    // Binary search for the first star with mag > cutoff.
    let lo = 0,
      hi = _starMarkers.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (_starMarkers[mid].star.mag <= cutoff) lo = mid + 1;
      else hi = mid;
    }
    const newCount = lo;
    if (newCount === _attachedCount) return;

    // No DOM mutation — canvas reads _attachedCount on next redraw.
    _attachedCount = newCount;
    _redrawCanvas();
  }

  // ---- Tile Loading ----

  // RA window covered by viewport (in 0..360 degrees), computed from lng+gmst.
  // Returns one or two [raLo, raHi] segments; two when the window wraps the
  // 360→0 boundary. raLo < raHi always.
  function _viewportRaSegments(lngMin, lngMax, gmst) {
    const span = lngMax - lngMin;
    if (span >= 360) return [[0, 360]];
    let lo = (((lngMin + gmst) % 360) + 360) % 360;
    let hi = lo + span;
    if (hi <= 360) return [[lo, hi]];
    return [
      [lo, 360],
      [0, hi - 360],
    ];
  }

  function tilesIntersecting(bounds, gmst, tier) {
    if (!_tileManifest) return [];

    // Each tier carries its own grid resolution; missing fields fall back to the manifest's
    // top-level grid.
    const g = (_tileManifest.tiers && _tileManifest.tiers[tier]) || _tileManifest;
    const raBins = g.raBins != null ? g.raBins : _tileManifest.raBins;
    const decBins = g.decBins != null ? g.decBins : _tileManifest.decBins;
    const raStep = g.raStep != null ? g.raStep : _tileManifest.raStep;
    const decStep = g.decStep != null ? g.decStep : _tileManifest.decStep;
    const pad = Math.max(5, _viewSlackDeg());
    const tilt = _frameSlack(bounds.getSouth(), bounds.getNorth());
    const latMin = Math.max(-90, bounds.getSouth() - pad - tilt.dec);
    const latMax = Math.min(90, bounds.getNorth() + pad + tilt.dec);
    const lngMin = bounds.getWest() - pad - tilt.ra;
    const lngMax = bounds.getEast() + pad + tilt.ra;

    let decLo = Math.floor((latMin + 90) / decStep);
    let decHi = Math.floor((latMax + 90) / decStep);
    if (decLo < 0) decLo = 0;
    if (decHi >= decBins) decHi = decBins - 1;

    const segs = _viewportRaSegments(lngMin, lngMax, gmst - _frame.raShift);
    const raIdxSet = new Set();
    for (const [a, b] of segs) {
      let lo = Math.floor(a / raStep);
      let hi = Math.floor((b - 1e-9) / raStep);
      if (lo < 0) lo = 0;
      if (hi >= raBins) hi = raBins - 1;
      for (let i = lo; i <= hi; i++) raIdxSet.add(i);
    }

    const out = [];
    for (const ra of raIdxSet) {
      for (let dec = decLo; dec <= decHi; dec++) out.push([ra, dec]);
    }
    return out;
  }

  function _tileKey(tier, ra, dec) {
    return `${tier}:${ra}-${dec}`;
  }

  // Decodes a Gaia binary tile: 8-byte header, then 11-byte little-endian records (Float32 ra,
  // Float32 dec, Int16 mag*scale, Int8 ci*scale; ci −128 = unknown). Records carry no id or
  // name because this dust is non-interactive.
  function decodeStarBin(buf, tierInfo) {
    const recSize = tierInfo.recSize || 11;
    const headerSize = tierInfo.headerSize || 8;
    const magScale = tierInfo.magScale || 1000;
    const ciScale = tierInfo.ciScale || 40;
    const dv = new DataView(buf);
    const n = Math.floor((buf.byteLength - headerSize) / recSize);
    const stars = new Array(n);
    for (let i = 0; i < n; i++) {
      const o = headerSize + i * recSize;
      const ciRaw = dv.getInt8(o + 10);
      stars[i] = {
        ra: dv.getFloat32(o, true),
        dec: dv.getFloat32(o + 4, true),
        mag: dv.getInt16(o + 8, true) / magScale,
        ci: ciRaw === -128 ? null : ciRaw / ciScale,
      };
    }
    return stars;
  }

  async function _fetchTile(tier, ra, dec) {
    const key = _tileKey(tier, ra, dec);
    if (_tileInFlight.has(key)) return _tileInFlight.get(key);
    const tierInfo = _tileManifest.tiers[tier];
    const tileKey2 = `${ra}-${dec}`;
    if (!tierInfo || !tierInfo.tiles[tileKey2]) return null; // empty/missing tile
    const dir = tierInfo.dir || `m${tier}`;
    const isBin = tierInfo.format === 'bin';
    const url = `data/sky/tiles/${dir}/${tileKey2}.${isBin ? 'bin' : 'json'}`;
    const load = isBin
      ? fetch(url).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
          return r.arrayBuffer().then((b) => decodeStarBin(b, tierInfo));
        })
      : fetchJson(url);
    const p = load
      .then((stars) => {
        const entry = {
          tier,
          key,
          stars,
          entries: null, // marker entries built lazily
          attached: false,
          lastUsed: performance.now(),
        };
        _tileCache.set(key, entry);

        // Binary dust stars have no id and are non-clickable, so keep them out
        // of the _starById index (which would otherwise bloat by millions).
        if (!isBin) for (const s of stars) _starById.set(s.id, s);
        if (typeof Globe !== 'undefined') Globe.refresh();
        return entry;
      })
      .catch((err) => {
        console.warn('tile fetch failed', key, err);
        return null;
      })
      .finally(() => {
        _tileInFlight.delete(key);
      });
    _tileInFlight.set(key, p);
    return p;
  }

  // Partial build: tile.entries is sparse and parallel to tile.stars, null where the star is
  // above the cutoff; filled lazily as the cutoff grows.
  // reveal fades the newly attached stars in; only a settle's tiles do, so time steps stay instant.
  function _attachTileEntry(tileEntry, cutoff, reveal = false) {
    if (!tileEntry.entries) {
      tileEntry.entries = new Array(tileEntry.stars.length).fill(null);
    }
    const justAttached = [];
    const revealT0 = reveal ? performance.now() : 0;

    // The walk continues past the cutoff to detach entries attached under a more permissive one.
    for (let i = 0; i < tileEntry.stars.length; i++) {
      const s = tileEntry.stars[i];
      let e = tileEntry.entries[i];
      if (s.mag > cutoff) {
        if (e && e._attached) {
          for (const m of e.copies) _starsLayer.removeLayer(m);
          if (e.glowMarkers) for (const m of e.glowMarkers) _starsLayer.removeLayer(m);
          if (e.glareMarkers) for (const m of e.glareMarkers) _starsLayer.removeLayer(m);
          e._attached = false;
        }
        continue;
      }
      if (!e) {
        e = buildStarEntry(s);
        tileEntry.entries[i] = e;
      }
      if (e._attached) continue;
      if (e.glareMarkers) for (const m of e.glareMarkers) _starsLayer.addLayer(m);
      if (e.glowMarkers) for (const m of e.glowMarkers) _starsLayer.addLayer(m);
      for (const m of e.copies) _starsLayer.addLayer(m);
      e._attached = true;

      // Tiles land asynchronously after the zoom settles; the canvas fades each new star in from
      // this stamp.
      e._revealT0 = revealT0;
      justAttached.push(e);
    }
    tileEntry.attached = true;
    tileEntry.lastUsed = performance.now();
    if (justAttached.length) _redrawCanvas();
  }

  function _detachTileEntry(tileEntry) {
    if (!tileEntry.attached || !tileEntry.entries) {
      tileEntry.attached = false;
      return;
    }
    for (const e of tileEntry.entries) {
      if (!e || !e._attached) continue; // entries are sparse
      e._attached = false;
    }
    tileEntry.attached = false;
    _redrawCanvas();
  }

  function _evictLRU() {
    if (_tileCache.size <= TILE_LRU_LIMIT) return;
    const arr = [..._tileCache.values()].filter((e) => !e.attached);
    arr.sort((a, b) => a.lastUsed - b.lastUsed);
    let toDrop = _tileCache.size - TILE_LRU_LIMIT;
    for (const e of arr) {
      if (toDrop <= 0) break;

      if (e.entries) {
        for (const ent of e.entries) {
          if (!ent) continue; // entries are sparse
          for (const m of ent.copies) m.off();
          if (ent.glowMarkers) ent.glowMarkers.length = 0;
          if (ent.glareMarkers) ent.glareMarkers.length = 0;
        }
      }

      for (const s of e.stars) {
        if (_starById.get(s.id) === s) _starById.delete(s.id);
      }
      _tileCache.delete(e.key);
      toDrop--;
    }
  }

  // Tier required to satisfy given mag cutoff: 0 if cutoff<=6, 1 if <=8, else 2.
  function _maxTierForCutoff(cutoff) {
    if (cutoff <= 6) return 0;
    if (cutoff <= 8) return 1;
    return 2;
  }

  // Tile keys and cutoff of the latest refresh. A download attaches against these when it lands,
  // never against the refresh that started it: a later refresh skips keys already in flight.
  let _tileWant = null;
  let _tileWantCutoff = 0;

  // Keys a settle's refresh asked for; each fades in when it lands, even after a time step.
  const _tileRevealKeys = new Set();

  // Keeps the `cap` tiles nearest the viewport centre by grid distance (RA wrap-aware); used to
  // budget tier-2 dust per refresh.
  function _nearestTiles(tiles, tier, bounds, gmst, cap) {
    const g = (_tileManifest.tiers && _tileManifest.tiers[tier]) || _tileManifest;
    const raStep = g.raStep != null ? g.raStep : _tileManifest.raStep;
    const decStep = g.decStep != null ? g.decStep : _tileManifest.decStep;
    const raBins = g.raBins != null ? g.raBins : _tileManifest.raBins;
    const c = bounds.getCenter();
    const cRa = ((((c.lng + gmst) % 360) + 360) % 360) / raStep;
    const cDec = (Math.max(-90, Math.min(90, c.lat)) + 90) / decStep;
    const dist2 = ([ra, dec]) => {
      let dr = Math.abs(ra + 0.5 - cRa);
      dr = Math.min(dr, raBins - dr); // RA wraps 0↔360
      const dd = dec + 0.5 - cDec;
      return dr * dr + dd * dd;
    };
    return tiles
      .slice()
      .sort((a, b) => dist2(a) - dist2(b))
      .slice(0, cap);
  }

  // Fetch `jobs` ([tier,ra,dec] triples) with at most MAX_CONCURRENT_FETCH in flight, handing
  // each tile to onTile as it lands so the first tiles show without waiting for the slowest.
  function _fetchTilesPooled(jobs, onTile) {
    let next = 0;
    const worker = () => {
      if (next >= jobs.length) return Promise.resolve();
      const [t, r, d] = jobs[next++];
      return _fetchTile(t, r, d).then((e) => {
        onTile(e);
        return worker();
      });
    };
    const n = Math.min(MAX_CONCURRENT_FETCH, jobs.length);
    const workers = [];
    for (let i = 0; i < n; i++) workers.push(worker());
    return Promise.all(workers);
  }

  // Loads and attaches the viewport's (tier, tile) cells down to the cutoff; detaches the rest.
  // attachCutoff > cutoff keeps dimmer stars attached while a zoom-out fade paints them.
  // reveal marks a settle's refresh, whose tiles fade in.
  function refreshViewTiles(cutoff, gmst, attachCutoff = cutoff, reveal = false) {
    if (!_map || !_starsLayer || !_tileManifest) return;
    const holding = attachCutoff > cutoff;
    const maxTier = _maxTierForCutoff(cutoff);
    const zoom = _currentZoom != null ? _currentZoom : _map.getZoom();

    // Which tiles do we need right now? Each tier has its own grid, so the ra/dec
    // index sets differ between tiers — compute them per tier.
    const need = new Set();
    const bounds = _map.getBounds();
    for (let tier = 1; tier <= maxTier; tier++) {
      // Flood valve 1: no tier-2 below Z_GAIA_MIN; the starlight layer stands in as dust there.
      if (tier === 2 && zoom < Z_GAIA_MIN) continue;
      let tiles = tilesIntersecting(bounds, gmst, tier);

      // Flood valve 2: cap tier-2 tiles per refresh, centre-first.
      if (tier === 2 && tiles.length > MAX_TIER2_TILES_PER_REFRESH) {
        tiles = _nearestTiles(tiles, tier, bounds, gmst, MAX_TIER2_TILES_PER_REFRESH);
      }
      for (const [ra, dec] of tiles) need.add(_tileKey(tier, ra, dec));
    }
    _tileWant = need;
    _tileWantCutoff = attachCutoff;

    if (!holding) {
      for (const entry of _tileCache.values()) {
        if (entry.tier > maxTier || !need.has(entry.key)) {
          if (entry.attached) _detachTileEntry(entry);
        }
      }
    }

    // Attach + fetch tiles we need. For cached tiles, attach immediately.
    const toFetch = [];
    for (const key of need) {
      const cached = _tileCache.get(key);
      if (cached) {
        _attachTileEntry(cached, attachCutoff, reveal);
      } else {
        if (reveal) _tileRevealKeys.add(key);
        if (_tileInFlight.has(key)) continue;
        const [tierStr, raDec] = key.split(':');
        const [ra, dec] = raDec.split('-').map(Number);
        toFetch.push([Number(tierStr), ra, dec]);
      }
    }

    if (toFetch.length) {
      // Flood valve 3: pooled fetch caps concurrent network requests. A landed tile attaches if
      // the latest refresh still wants it (_attachTileEntry requests the canvas redraw).
      _fetchTilesPooled(toFetch, (entry) => {
        if (!entry) return;
        const fade = _tileRevealKeys.delete(entry.key);
        if (_tileWant && _tileWant.has(entry.key)) _attachTileEntry(entry, _tileWantCutoff, fade);
      }).then(_evictLRU);
    }

    _evictLRU();
  }

  // Coalesce rapid update() calls into one refresh per animation frame — without
  // this, repeated zoom/move/time events each trigger a full refreshViewTiles.
  let _refreshHandle = null;
  let _pendingRefresh = null;
  function scheduleRefreshViewTiles(cutoff, gmst, attachCutoff, reveal = false) {
    reveal = reveal || !!(_pendingRefresh && _pendingRefresh.reveal);
    _pendingRefresh = { cutoff, gmst, attachCutoff, reveal };
    if (_refreshHandle != null) return;
    _refreshHandle = requestAnimationFrame(() => {
      _refreshHandle = null;
      const p = _pendingRefresh;
      _pendingRefresh = null;
      if (p) refreshViewTiles(p.cutoff, p.gmst, p.attachCutoff, p.reveal);
    });
  }

  // Iterate every currently-attached tile marker entry (callback receives the
  // entry, identical shape to _starMarkers items).
  function forEachAttachedTileEntry(cb) {
    for (const tile of _tileCache.values()) {
      if (!tile.attached || !tile.entries) continue;
      for (const e of tile.entries) if (e && e._attached) cb(e); // sparse
    }
  }

  // ---- Zoom Reveal ----

  // True only while a zoomend or moveend handler runs. Sky elements that enter the map then fade
  // in; time steps keep instant updates, and mode switches run their own line and label fades.
  function _revealArmed() {
    return GeoUtils.isSettling();
  }

  // Painted star cutoff and starlight alpha ease toward these after a zoom settle.
  let _cutoffTarget = 6;
  let _starlightTarget = 0;
  let _reveal = null; // { c0, c1, a0, t0, raf, held } while easing

  // Smaller moves come from eye adaptation as time advances, and snap.
  const REVEAL_MIN_DMAG = 0.25;

  // The z4 gate opens on an empty sky-labels-drift pane (DSO labels gate at z5), so it fades the
  // pane as one layer; labels the same settle adds there skip their own fade meanwhile.
  const LABEL_PANE = 'sky-labels-drift';
  let _labelPaneFade = null; // timer of the pane fade in flight

  function _revealLayer(layer) {
    if (!_revealArmed()) return;
    if (_labelPaneFade != null && layer.options && layer.options.pane === LABEL_PANE) return;
    GeoUtils.revealLayer(layer);
  }

  // A timer, not the fade's promise, ends the window: a fade cut short never resolves.
  function _fadeInLabelPane() {
    if (_labelPaneFade != null || typeof LayerFade === 'undefined') return;
    LayerFade.fadePane(_map.getPane(LABEL_PANE), true, LINE_ANIM_DURATION);
    _labelPaneFade = setTimeout(() => {
      _labelPaneFade = null;
    }, LINE_ANIM_DURATION);
  }

  // Adds a zoom-gated layer; on a settle it fades in, the z4 labels and the DSO canvas through
  // their panes, everything else element by element.
  function _addGated(layer, viaLabelPane = false) {
    _map.addLayer(layer);
    if (!_revealArmed()) return;
    if (viaLabelPane) _fadeInLabelPane();
    else if (typeof layer.eachLayer === 'function') layer.eachLayer(_revealLayer);
    else if (layer === _dsoCanvas && typeof LayerFade !== 'undefined')
      LayerFade.fadePane(_map.getPane('dso-canvas'), true, LINE_ANIM_DURATION);
  }

  // Eases the canvas cutoff toward _cutoffTarget, so the stars a zoom step admits brighten through
  // the canvas's soft magnitude edge and the ones it drops dim out. Targets are read live each
  // frame, so a time step mid-ease is still honoured.
  function _startReveal() {
    if (_reveal) cancelAnimationFrame(_reveal.raf);
    const r = (_reveal = {
      c0: _lastCutoff,
      c1: _cutoffTarget,
      a0: _starlightAlpha,
      t0: 0,
      raf: 0,
    });

    // The clock starts on the first frame: the settle's own rebuild runs before it, and timing from
    // the call would spend part of the ease while nothing paints.
    const tick = (now) => {
      if (!r.t0) r.t0 = now;
      const k = Math.min(1, Math.max(0, (now - r.t0) / LINE_ANIM_DURATION));
      const e = k * (2 - k); // ease-out
      _lastCutoff = r.c0 + (_cutoffTarget - r.c0) * e;

      // Paint in this frame: a coalesced redraw would land a frame behind the value.
      if (_starsLayer && typeof _starsLayer.redrawNow === 'function') _starsLayer.redrawNow();
      else _redrawCanvas();

      // Starlight alpha moves only across the z4.5–7 dust crossfade; elsewhere the band redraw
      // would repeat an identical frame.
      const alpha = r.a0 + (_starlightTarget - r.a0) * e;
      if (alpha !== _starlightAlpha) {
        _starlightAlpha = alpha;
        if (_starlightLayer && typeof _starlightLayer.redraw === 'function') _starlightLayer.redraw();
      }
      if (k < 1) {
        r.raf = requestAnimationFrame(tick);
        return;
      }
      _reveal = null;

      // A falling cutoff kept the dimmer stars attached to paint their fade; release them now. A
      // rising one attached nothing extra, and a release would repeat the full tile walk.
      if (_mode === 'off' || !r.held) return;
      applyStarVisibility(_cutoffTarget);
      scheduleRefreshViewTiles(_cutoffTarget, _lastGmst);
    };
    r.raf = requestAnimationFrame(tick);
  }

  // A gate that a settle closes fades its layers out before removing them: a class on the map
  // container takes every matching element to opacity 0, including any the same update adds, and
  // the removal runs once the fade ends. Reopening the gate mid-fade cancels it.
  const _gateTimers = { z4: null, z5: null };

  // True while the gate's layers stay on the map to finish fading out.
  function _holdForFadeOut(gate, layers) {
    if (_gateTimers[gate] != null) return true;
    if (!_revealArmed() || prefersReducedMotion()) return false;
    if (!layers.some((l) => l && _map.hasLayer(l))) return false;
    const box = _map.getContainer();
    box.classList.add('sky-gate-out-' + gate);
    _gateTimers[gate] = setTimeout(() => {
      _gateTimers[gate] = null;
      box.classList.remove('sky-gate-out-' + gate);
      applyZoomVisibility();
    }, LINE_ANIM_DURATION);
    return true;
  }

  function _cancelFadeOut(gate) {
    if (_gateTimers[gate] == null) return;
    clearTimeout(_gateTimers[gate]);
    _gateTimers[gate] = null;
    _map.getContainer().classList.remove('sky-gate-out-' + gate);
  }

  // Hide secondary elements at low zoom to keep the sky skeleton clean.
  function applyZoomVisibility() {
    const z = _currentZoom;
    if (z >= 4) _cancelFadeOut('z4');
    if (z >= 5) _cancelFadeOut('z5');
    const hold4 =
      z < 4 &&
      _holdForFadeOut('z4', [_iauBounds, _iauNames, _iauStarLabels, _cnNames, _cnStarLabels, _starsStarLabels]);
    const hold5 = z < 5 && _holdForFadeOut('z5', [_dsoLabelLayer, _dsoCanvas]);

    // Boundaries: hide at z < 4
    if (_iauBounds) {
      if (z < 4 && !hold4 && _map.hasLayer(_iauBounds)) _map.removeLayer(_iauBounds);
      else if (z >= 4 && _mode === 'iau' && !_map.hasLayer(_iauBounds) && !_overlaysSuppressed) _addGated(_iauBounds);
    }

    // Constellation name labels + star labels: hide at z < 4. They run before the DSO labels, so
    // a jump that opens both gates fades their shared pane once.
    for (const [lg, mode] of [
      [_iauNames, 'iau'],
      [_iauStarLabels, 'iau'],
      [_cnNames, 'cn'],
      [_cnStarLabels, 'cn'],
      [_starsStarLabels, 'stars'],
    ]) {
      if (!lg) continue;
      if (z < 4 && !hold4 && _map.hasLayer(lg)) _map.removeLayer(lg);
      else if (z >= 4 && _mode === mode && !_map.hasLayer(lg) && !_overlaysSuppressed) _addGated(lg, true);
    }

    // DSO: hide at z < 5 (both the label layer and the symbol canvas)
    if (_dsoLabelLayer) {
      if (z < 5 && !hold5 && _map.hasLayer(_dsoLabelLayer)) _map.removeLayer(_dsoLabelLayer);
      else if (z >= 5 && _mode !== 'off' && !_map.hasLayer(_dsoLabelLayer)) _addGated(_dsoLabelLayer);
    }
    if (_dsoCanvas) {
      if (z < 5 && !hold5 && _map.hasLayer(_dsoCanvas)) _map.removeLayer(_dsoCanvas);
      else if (z >= 5 && _mode !== 'off' && !_map.hasLayer(_dsoCanvas)) _addGated(_dsoCanvas);
    }
  }

  // ---- Star Rendering ----

  // One pre-rasterized 64×64 glow sprite per tint hex, shared by every <img> with that tint.
  const PSF_SPRITE_SIZE = 64;
  const _glowSpriteCache = new Map(); // tintHex → dataURL

  function _getGlowSpriteURL(glowTint) {
    let url = _glowSpriteCache.get(glowTint);
    if (url) return url;
    const c = document.createElement('canvas');
    c.width = c.height = PSF_SPRITE_SIZE;
    const ctx = c.getContext('2d');
    const cx = PSF_SPRITE_SIZE / 2,
      cy = cx,
      r = cx;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);

    // Tint-only sprite, alpha-driven; the core dot beneath it (clipped to white by
    // Lum.coreColor) provides the white centre.
    const [r0, g0, b0] = Lum._parseColor(glowTint);
    const R = Math.round(r0 * 255),
      G = Math.round(g0 * 255),
      B = Math.round(b0 * 255);
    grad.addColorStop(0, 'rgba(' + R + ',' + G + ',' + B + ',1)');
    grad.addColorStop(0.35, 'rgba(' + R + ',' + G + ',' + B + ',0.95)');
    grad.addColorStop(0.55, 'rgba(' + R + ',' + G + ',' + B + ',0.55)');
    grad.addColorStop(0.78, 'rgba(' + R + ',' + G + ',' + B + ',0.18)');
    grad.addColorStop(1, 'rgba(' + R + ',' + G + ',' + B + ',0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, PSF_SPRITE_SIZE, PSF_SPRITE_SIZE);
    url = c.toDataURL();
    _glowSpriteCache.set(glowTint, url);
    return url;
  }

  // coreCol and coreR are unused: the sprite is tint-only.
  function _makeGlowIcon(coreCol, tint, coreR, glowR, alpha) {
    const url = _getGlowSpriteURL(tint);
    const sz = Math.ceil(glowR * 2);
    return L.divIcon({
      className: 'star-glow',
      html:
        '<img src="' +
        url +
        '" width="' +
        sz +
        '" height="' +
        sz +
        '" style="display:block;opacity:' +
        alpha.toFixed(3) +
        '">',
      iconSize: [sz, sz],
      iconAnchor: [sz / 2, sz / 2],
    });
  }

  function _makeGlareIcon(tint, glareR) {
    const css = Lum.glareGradientCSS(tint, glareR);
    if (!css) return null;
    const sz = Math.ceil(glareR * 2);
    return L.divIcon({
      className: 'star-glare',
      html: '<div style="width:' + sz + 'px;height:' + sz + 'px;border-radius:50%;background:' + css + '"></div>',
      iconSize: [sz, sz],
      iconAnchor: [sz / 2, sz / 2],
    });
  }

  // One star's data entry; the canvas layer reads these fields on every redraw (no marker DOM).
  // Opacity is not cached: the layer calls Lum.coreOpacity live so coreFloor changes apply at once.
  function buildStarEntry(s) {
    const ln = Lum.lnB(s.mag);
    const visualR = Lum.coreRadius(ln);
    const tint = starTint(s);
    const glowTint = starTint(s, (Lum.params && Lum.params.glowChromaScale) || 1.0);
    const glrR = Lum.glareRadius(ln);

    // copies, glowMarkers and glareMarkers stay empty: entries carry no marker DOM.
    return {
      star: s,
      visualR,
      copies: [],
      glowMarkers: null,
      glareMarkers: null,
      _lnB: ln,
      _glareR: glrR,
      _tint: tint,
      _glowTint: glowTint,
      _adaptAf: 1,
    };
  }

  // Load the baked starlight PNG and pre-tint it warm-white into an offscreen
  // canvas. multiply keeps luminance 0 at 0, so black stays transparent under
  // the layer's additive blend. Fire-and-forget; the layer redraws once ready.
  function _loadStarlightTexture(file) {
    if (typeof document === 'undefined' || typeof Image === 'undefined') return;
    const img = new Image();
    img.onload = () => {
      const off = document.createElement('canvas');
      off.width = img.width;
      off.height = img.height;
      const octx = off.getContext('2d');
      octx.drawImage(img, 0, 0);
      octx.globalCompositeOperation = 'multiply';
      octx.fillStyle = STARLIGHT_TINT;
      octx.fillRect(0, 0, img.width, img.height);
      octx.globalCompositeOperation = 'source-over';
      _starlightTex = off;
      if (_starlightLayer && typeof _starlightLayer.redraw === 'function') _starlightLayer.redraw();
      if (typeof Globe !== 'undefined') Globe.refresh();
    };
    img.src = 'data/sky/' + file;
  }

  function _createStarlightLayer() {
    if (typeof StarlightCanvasLayer !== 'function' && typeof StarlightCanvasLayer !== 'object') return null;
    return new StarlightCanvasLayer({
      paneName: 'starlight',
      getTexture: () => _starlightTex,

      // Diffuse light: the mean RA shift alone stands in for precession.
      getContext: () => ({
        gmst: _frame ? _lastGmst - _frame.raShift : NaN,
        alpha: _mode === 'off' ? 0 : _starlightAlpha,
      }),
    });
  }

  function buildStars() {
    if (!_starsLayer) {
      _starsLayer = _createStarsCanvas();

      // Lets a star win a click or hover over a DSO outline behind it (read by the DSO
      // canvas's priorityHitTest).
      window.__starCanvasHitTest = (point) =>
        !!(_starsLayer && typeof _starsLayer.hitTest === 'function' && _starsLayer.hitTest(point, 12));
    }
    if (_starMarkers.length > 0 || _stars.length === 0) return;
    for (let i = 0; i < _stars.length; i++) {
      _starMarkers.push(buildStarEntry(_stars[i]));
    }
    if (_starsLayer && typeof _starsLayer.redraw === 'function') _starsLayer.redraw();
  }

  // getContext supplies the live cutoff, scale and gmst on each redraw.
  function _createStarsCanvas() {
    if (typeof SkyCanvasLayer !== 'function' && typeof SkyCanvasLayer !== 'object') {
      // Empty LayerGroup stand-in when the canvas layer script did not load.
      console.warn('SkyCanvasLayer unavailable; falling back to LayerGroup');
      return L.layerGroup();
    }
    return new SkyCanvasLayer({
      paneName: 'sky-stars',
      blendMode: 'lighter',
      iterEntries: (cb) => {
        const n = _attachedCount;
        for (let i = 0; i < n; i++) cb(_starMarkers[i]);
        forEachAttachedTileEntry(cb);
      },
      getContext: () => ({
        gmst: _lastGmst,
        frame: _frame,
        cutoff: _lastCutoff,
        scale: _starScale,
        clickMagCutoff: _lastClickCutoff,
      }),
      // A body (sun, moon, planet) under the click owns it. Querying the body canvas here, not
      // racing the shared _skyClickConsumed flag (handler order is not guaranteed), keeps a star
      // behind the Sun's disc from stealing the click.
      priorityHitTest: (point) => typeof window.__bodyCanvasHitTest === 'function' && window.__bodyCanvasHitTest(point),
      onBeforeRedraw: (zoom) => {
        // Lock sprite scale to the zoom about to be painted, including fractional mid-flyTo
        // zooms (zoomend has not fired). Plain assignment: the layer is already mid-redraw.
        _starScale = Lum.zoomScale(zoom);
      },
      onClick: (entry, ev) => {
        // Click-merge: prefer brighter co-located tier-0 star.
        let best = entry.star;
        for (let j = 0; j < _stars.length; j++) {
          const o = _stars[j];
          if (o === best) continue;
          if (o.mag >= best.mag) break;
          if (Math.abs(o.ra - best.ra) < 0.01 && Math.abs(o.dec - best.dec) < 0.01) {
            best = o;
            break;
          }
        }
        if (_starClickCb) _starClickCb(best);
        showStarPopup(best, ev.latlng);

        // Toggle a great-circle line from the observer to this star's sub-stellar point.
        if (typeof Observer !== 'undefined' && Observer.toggleGreatCircleTo) {
          Observer.toggleGreatCircleTo({
            kind: 'fixed',
            id: 'star:' + best.ra.toFixed(4) + ',' + best.dec.toFixed(4),
            name: best.proper || best.bf || best.name || '',
            star: best, // resolved to the card name (xingguan) at draw time
            raDeg: best.ra,
            dec: best.dec,
          });
        }
      },
      onContextMenu: (entry, ev) => {
        // Same click-merge as onClick.
        let best = entry.star;
        for (let j = 0; j < _stars.length; j++) {
          const o = _stars[j];
          if (o === best) continue;
          if (o.mag >= best.mag) break;
          if (Math.abs(o.ra - best.ra) < 0.01 && Math.abs(o.dec - best.dec) < 0.01) {
            best = o;
            break;
          }
        }

        // Show "Visible range" context menu and activate on click.
        if (window._showBodyContextMenu) {
          window._showBodyContextMenu(ev, () => {
            if (window.activateCelestialVis) window.activateCelestialVis(best.ra, best.dec);
          });
        } else if (window.activateCelestialVis) {
          window.activateCelestialVis(best.ra, best.dec);
        }
      },
    });
  }

  // Live context fields read by the canvas getContext callback.
  let _lastGmst = 0;
  let _lastCutoff = 6;

  // Stars dimmer than this are excluded from the canvas hit table, so they are not clickable.
  let _lastClickCutoff = 3.0;

  function _redrawCanvas() {
    if (_starsLayer && typeof _starsLayer.redraw === 'function') _starsLayer.redraw();
  }

  let _starScale = 1;

  // No-op: the canvas reads scale at redraw time, so entries need no update.
  function _applyScaleToEntry(e, scale) {}

  function applyStarScale(zoom) {
    const scale = Lum.zoomScale(zoom);
    if (scale === _starScale) return;
    _starScale = scale;

    // The canvas reads _starScale on its next redraw.
    _redrawCanvas();
  }

  // ---- Deep-Sky Objects ----

  // Symbol geometry comes from DsoRender, shared with dso-canvas-layer.js so the symbol and the
  // label gap read the same radius. Only labels are built here; _dsoCanvas draws the symbols.

  // iterEntries walks the raw catalog; getContext supplies the live gmst and zoom.
  function _createDsoCanvas() {
    if (typeof DsoCanvasLayer !== 'function' && typeof DsoCanvasLayer !== 'object') {
      console.warn('DsoCanvasLayer unavailable; falling back to LayerGroup');
      return L.layerGroup();
    }
    const layer = new DsoCanvasLayer({
      paneName: 'dso-canvas',
      iterEntries: (cb) => {
        for (let i = 0; i < _dsos.length; i++) cb(_dsos[i]);
      },
      getContext: () => ({ gmst: _lastGmst, frame: _frame, zoom: _dsoLiveZoom }),
      // Yield to a body or star under the pointer: DSOs are diffuse outlines.
      priorityHitTest: (point) =>
        (typeof window.__bodyCanvasHitTest === 'function' && window.__bodyCanvasHitTest(point)) ||
        (typeof window.__starCanvasHitTest === 'function' && window.__starCanvasHitTest(point)),
      onBeforeRedraw: (zoom) => {
        // Lock the zoom about to be painted, including fractional mid-flyTo zooms.
        // Plain assignment: the layer is already mid-redraw.
        _dsoLiveZoom = zoom;
      },
      onClick: (d, ev) => {
        showDSOPopup(d, ev.latlng);
        if (typeof Observer !== 'undefined' && Observer.toggleGreatCircleTo) {
          Observer.toggleGreatCircleTo({
            kind: 'fixed',
            id: 'dso:' + d.id,
            name: d.messier ? 'M' + parseInt(d.messier) : d.id,
            raDeg: d.ra * 15,
            dec: d.dec,
          });
        }
      },
      onContextMenu: (d, ev) => {
        if (window._showBodyContextMenu) {
          window._showBodyContextMenu(ev, () => {
            if (window.activateCelestialVis) window.activateCelestialVis(d.ra * 15, d.dec);
          });
        } else if (window.activateCelestialVis) {
          window.activateCelestialVis(d.ra * 15, d.dec);
        }
      },
    });

    window.__dsoCanvasHitTest = (point) => !!(typeof layer.hitTest === 'function' && layer.hitTest(point, 12));
    return layer;
  }

  // Live zoom read by getContext. _currentZoom refreshes only at zoomend, so this keeps
  // mid-flyTo redraws on the exact fractional zoom being painted.
  let _dsoLiveZoom = null;

  function _redrawDsoCanvas() {
    if (_dsoCanvas && typeof _dsoCanvas.redraw === 'function') _dsoCanvas.redraw();
  }

  function _dsoLabel(d) {
    return d.messier ? 'M' + parseInt(d.messier) : d.id;
  }

  // Builds only the DOM name-label markers; _dsoCanvas draws the symbols.
  function buildDSOs() {
    if (_dsoLabelLayer || !_dsos.length) return;
    _dsoLabelLayer = L.layerGroup();
    for (let i = 0; i < _dsos.length; i++) {
      const d = _dsos[i];
      const label = _dsoLabel(d);

      const lblCopies = STAR_COPY_OFFSETS.map(() => {
        const lblIcon = L.divIcon({
          className: 'dso-label',
          html: label,
          iconSize: null,
          iconAnchor: [-9, 7],
        });
        return L.marker([0, 0], {
          icon: lblIcon,
          pane: 'sky-labels-drift',
          interactive: false,
          keyboard: false,
        });
      });

      for (const m of lblCopies) _dsoLabelLayer.addLayer(m);

      // Tag objects large enough that they might reach true angular size at high zoom —
      // their label gap must track the scaled disc, not the base glyph.
      const sizedEntry = d.size != null && d.size > DsoRender.SCALE_MIN_ARCMIN;
      _dsoMarkers.push({ dso: d, lblCopies, _sizedEntry: sizedEntry });
    }
  }

  // Viewport box padded by 1.5 spans per side; labels outside it are detached. Span-proportional
  // padding covers the full sky at low zoom (no culling) and keeps a fast drag from outrunning
  // the loaded labels (re-culled on moveend). Only labels use it; the symbol canvas culls itself.
  function _dsoCullBox() {
    if (!_map) return null;
    const b = _map.getBounds();
    const latPad = (b.getNorth() - b.getSouth()) * 1.5;
    const lngPad = (b.getEast() - b.getWest()) * 1.5;
    return {
      latMin: b.getSouth() - latPad,
      latMax: b.getNorth() + latPad,
      lngMin: b.getWest() - lngPad,
      lngMax: b.getEast() + lngPad,
    };
  }

  // Magnitude cap for DSO labels by zoom, independent of viewport culling: at low zoom a large
  // sky fraction is visible, so only the brightest get labels.
  function _dsoLabelMagMax(zoom) {
    if (zoom >= 7) return 10;
    if (zoom >= 6) return 8.0;
    return 6.5;
  }

  function updateDSOPositions(gmst) {
    const box = _dsoCullBox();
    const zoom = _currentZoom != null ? _currentZoom : _map.getZoom();
    const lblMagMax = _dsoLabelMagMax(zoom);
    for (let i = 0; i < _dsoMarkers.length; i++) {
      const entry = _dsoMarkers[i];
      const d = entry.dso;
      GeoUtils.entryOfDate(d, d.ra * 15, d.dec, _frame);
      const lat0 = d._decD;
      const lon0 = wrap180(d._raD - gmst);

      // A label is visible if any world-wrap copy falls inside the cull box; box === null means
      // always visible. Detaching the rest removes their DOM nodes from Leaflet's transform loop.
      let visible = !box;
      if (box && lat0 >= box.latMin && lat0 <= box.latMax) {
        for (let k = 0; k < STAR_COPY_OFFSETS.length; k++) {
          const wl = lon0 + STAR_COPY_OFFSETS[k];
          if (wl >= box.lngMin && wl <= box.lngMax) {
            visible = true;
            break;
          }
        }
      }

      if (!visible) {
        if (entry._lblAttached !== false) {
          for (const m of entry.lblCopies) _dsoLabelLayer.removeLayer(m);
          entry._lblAttached = false;
        }
        continue;
      }

      // Labels appear only when the object is bright enough for the current zoom.
      const wantLbl = d.mag == null || d.mag <= lblMagMax;
      if (wantLbl && entry._lblAttached === false) {
        for (const m of entry.lblCopies) _dsoLabelLayer.addLayer(m);
        entry._lblAttached = true;
      } else if (!wantLbl && entry._lblAttached !== false) {
        for (const m of entry.lblCopies) _dsoLabelLayer.removeLayer(m);
        entry._lblAttached = false;
      }

      // Sized entries need the label to clear the scaled disc edge; DsoRender.drawOpts gives the
      // radius the canvas symbol uses. Written as marginLeft (Leaflet's iconAnchor is a negative
      // margin) to avoid setIcon; each update rewrites it, which also repairs a cull reattach.
      const lblGap = entry._sizedEntry ? DsoRender.drawOpts(_map, d, zoom).r + DsoRender.LABEL_GAP : null;

      for (let k = 0; k < STAR_COPY_OFFSETS.length; k++) {
        if (entry._lblAttached !== false) {
          const ll = [lat0, lon0 + STAR_COPY_OFFSETS[k]];
          entry.lblCopies[k].setLatLng(ll);
          if (lblGap !== null) {
            const el = entry.lblCopies[k].getElement();
            if (el) {
              el.style.marginLeft = lblGap + 'px';
              el.style.marginTop = '-7px';
            }
          }
        }
      }
    }
  }

  let _dsoPopup = null;
  let _dsoPopupData = null;
  function showDSOPopup(dso, latlng) {
    _dsoPopupData = { dso, latlng };
    if (_dsoPopup && _map.hasLayer(_dsoPopup)) _map.removeLayer(_dsoPopup);
    const label = dso.messier ? 'M' + parseInt(dso.messier) : dso.id;
    const typeName = _t('dso.type.' + dso.type) !== 'dso.type.' + dso.type ? _t('dso.type.' + dso.type) : dso.type;
    const i18nKey = dso.messier ? 'dso.name.M' + parseInt(dso.messier) : null;
    const commonName = i18nKey && _t(i18nKey) !== i18nKey ? _t(i18nKey) : dso.common ? dso.common.split(',')[0] : null;
    const common = commonName ? '<div class="star-ids">' + commonName + '</div>' : '';

    // Append "(B)" when only the B-band magnitude exists.
    const magVal = dso.mag != null ? dso.mag.toFixed(1) + (dso.mb ? ' (B)' : '') : null;
    const magRow = magVal
      ? '<div class="info-row"><span class="label"' +
        _glossAttr('magnitude') +
        '>' +
        _t('dso.magnitude') +
        '</span><span class="value">' +
        magVal +
        '</span></div>'
      : '';

    // MajAx × MinAx when both exist, else the major axis alone.
    const sizeVal = dso.size
      ? dso.minAx != null
        ? dso.size.toFixed(1) + '′ × ' + dso.minAx.toFixed(1) + '′'
        : dso.size.toFixed(1) + '′'
      : null;
    const sizeRow = sizeVal
      ? '<div class="info-row"><span class="label"' +
        _glossAttr('dso_size') +
        '>' +
        _t('dso.size') +
        '</span><span class="value">' +
        sizeVal +
        '</span></div>'
      : '';

    // Position angle, present only for elongated objects.
    const paRow =
      dso.pa != null
        ? '<div class="info-row"><span class="label"' +
          _glossAttr('dso_pa') +
          '>' +
          _t('dso.pa') +
          '</span><span class="value">' +
          dso.pa +
          '°</span></div>'
        : '';
    const raDeg = dso.ra * 15;
    const date = typeof TimeState !== 'undefined' ? TimeState.current : new Date();
    const skyInfo = GeoUtils.buildSkyInfoHTML(raDeg, dso.dec, date, _t);
    const html =
      '<div class="star-panel">' +
      '<h2 class="star-name">' +
      label +
      ' <span class="star-bf"' +
      _glossAttr('dso_type.' + dso.type) +
      '>(' +
      typeName +
      ')</span></h2>' +
      common +
      '<div class="star-scroll">' +
      '<div class="info-block">' +
      '<div class="info-block-title">' +
      _t('sky.object_data') +
      '</div>' +
      magRow +
      sizeRow +
      paRow +
      '</div>' +
      skyInfo +
      '</div>' +
      GeoUtils.cardCredits([{ name: 'OpenNGC', url: 'https://github.com/mattiaverga/OpenNGC' }]) +
      '</div>';
    _dsoPopup = L.popup({
      className: 'sky-star-popup',
      offset: [0, -6],
      maxWidth: 250,
      closeButton: true,
      autoPan: false,
    })
      .setLatLng(latlng)
      .setContent(html)
      .openOn(_map);
  }

  // Opened by clicking an on-map IAU or xingguan label, or by selecting one in the search box.
  // `kind` is 'iau' | 'constellation' (IAU) or 'cn' | 'xingguan'.
  let _constPopup = null;
  let _constPopupRef = null; // {kind:'iau'|'cn', id, latlng}
  function showConstellationPopup(kind, id, latlng) {
    const isIau = kind === 'iau' || kind === 'constellation';
    const data = isIau ? _namesW && _namesW[id] : _namesC && _namesC[id];
    if (!data || !data.display) return;
    const k = isIau ? 'iau' : 'cn';
    const date = typeof TimeState !== 'undefined' ? TimeState.current : new Date();
    const title = isIau ? tConst(id) : tXingguan(id);
    let titleHtml,
      subHtml = '';
    if (isIau) {
      // "Title (Code)": the IAU code (CMi, And, Cyg) is shown as a faint inline label. When the
      // localized title differs from the Latin name (fr Cygne), the Latin name becomes a sub line.
      titleHtml = title + ' <span class="star-bf">(' + id + ')</span>';
      const norm = (s) => (s || '').replace(/\s+/g, '').toLowerCase();
      if (data.name_la && norm(data.name_la) !== norm(title)) {
        subHtml = '<div class="star-ids">' + data.name_la + '</div>';
      }
    } else {
      titleHtml = title;

      // CJK locales show no sub line. Otherwise the sub is the counterpart of the title: the
      // meaning (PartB of a pinyin-and-meaning dict value) when the title is pinyin, else the
      // standard pinyin from names.cn.json.
      const isCJK = typeof I18n !== 'undefined' && I18n.isZhOrJa();
      if (!isCJK) {
        const raw = I18N.dicts.cn && I18N.dicts.cn[id];
        const partB = _meaningOf(raw);
        const stdPinyin = data.pinyin;
        const sub = partB || stdPinyin;

        // Skip the sub when it only respaces the title ("Xizhong" / "Xi Zhong").
        const norm = (s) => (s || '').replace(/\s+/g, '').toLowerCase();
        if (sub && norm(sub) !== norm(title)) {
          subHtml = '<div class="star-ids">' + sub + '</div>';
        }
      }
    }
    const raDeg = data.display[0];
    const decDeg = data.display[1];
    const skyInfo = GeoUtils.buildSkyInfoHTML(raDeg, decDeg, date, _t);
    const html =
      '<div class="star-panel">' +
      '<h2 class="star-name">' +
      titleHtml +
      '</h2>' +
      subHtml +
      '<div class="star-scroll">' +
      '<div class="info-block">' +
      '<div class="info-block-title">' +
      _t('sky.object_data') +
      '</div>' +
      '<div class="info-row"><span class="label">' +
      _t('star.ra') +
      '</span><span class="value">' +
      GeoUtils.fmtRA(raDeg) +
      '</span></div>' +
      '<div class="info-row"><span class="label">' +
      _t('star.dec') +
      '</span><span class="value">' +
      GeoUtils.fmtDec(decDeg) +
      '</span></div>' +
      '</div>' +
      skyInfo +
      '</div>' +
      (isIau
        ? GeoUtils.cardCredits([{ name: 'd3-celestial', url: 'https://github.com/ofrohn/d3-celestial' }])
        : GeoUtils.cardCredits([{ name: 'Stellarium', url: 'https://stellarium.org/' }])) +
      '</div>';
    if (!_constPopup) {
      _constPopup = L.popup({
        className: 'sky-star-popup',
        maxWidth: 280,
        offset: [0, -6],
        closeButton: true,
        autoPan: false,
      });
      _constPopup.on('remove', () => {
        _constPopupRef = null;
      });
    }
    _constPopup.setLatLng(latlng).setContent(html).openOn(_map);
    _constPopupRef = { kind: k, id, latlng };
  }

  // ---- Shared Segments ----

  // Direction-independent key: endpoints rounded to 0.01° with RA wrapped into [0, 360).
  function segKey(ra1, dec1, ra2, dec2) {
    const a = [((ra1 % 360) + 360) % 360, dec1].map((v) => v.toFixed(2));
    const b = [((ra2 % 360) + 360) % 360, dec2].map((v) => v.toFixed(2));
    const sa = a.join(','),
      sb = b.join(',');
    return sa < sb ? sa + '|' + sb : sb + '|' + sa;
  }

  function buildSegKeySet(fc) {
    const keys = new Set();
    for (const f of fc.features) {
      for (const line of f.geometry.coordinates) {
        for (let i = 0; i + 1 < line.length; i++) {
          keys.add(segKey(line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]));
        }
      }
    }
    return keys;
  }

  function computeSharedSegments() {
    if (!_iauSegKeys || !_cnSegKeys) return;
    _sharedSegKeys = new Set();
    for (const k of _iauSegKeys) {
      if (_cnSegKeys.has(k)) _sharedSegKeys.add(k);
    }
  }

  // ---- Line Animation ----

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  // Injects a CSS rule hiding newly built paths of classBase, so they do not flash before the
  // animation. Returns the <style> element to pass as animateLines' hideStyleEl.
  function injectHideRule(classBase) {
    var style = document.createElement('style');
    style.textContent = '.' + classBase + ', .' + classBase + '-shadow { opacity: 0 !important; }';
    document.head.appendChild(style);
    return style;
  }

  function removeHideRule(el) {
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function hideLines(classBase) {
    if (classBase === 'sky-line-iau') {
      if (!_iauLineHideStyle) _iauLineHideStyle = injectHideRule('sky-line-iau');
    } else {
      if (!_cnLineHideStyle) _cnLineHideStyle = injectHideRule('sky-line-cn');
    }
  }

  function showLines(classBase) {
    if (classBase === 'sky-line-iau') {
      removeHideRule(_iauLineHideStyle);
      _iauLineHideStyle = null;
    } else {
      removeHideRule(_cnLineHideStyle);
      _cnLineHideStyle = null;
    }
  }

  function collectPaths(cache, segKeySet, exclude) {
    const paths = [];
    for (const [, arr] of cache) {
      for (const entry of arr) {
        if (!entry._isShadowPair) continue;
        if (segKeySet) {
          const inSet = segKeySet.has(entry._segKey);
          if (exclude ? inSet : !inSet) continue;
        }
        if (entry.line._path) paths.push(entry.line._path);
        if (entry.shadow._path) paths.push(entry.shadow._path);
      }
    }
    return paths;
  }

  // Waits 20 ms so Leaflet's renderer creates the SVG <path> elements.
  function waitFrame() {
    return new Promise(function (resolve) {
      setTimeout(resolve, 20);
    });
  }

  // Caches getTotalLength() on every SVG path in a line cache as path._cachedLen, so
  // animateLines can skip the call.
  function cachePathLengths(cache) {
    for (const [, arr] of cache) {
      for (const entry of arr) {
        if (!entry._isShadowPair) continue;
        if (entry.line._path) {
          try {
            entry.line._path._cachedLen = entry.line._path.getTotalLength();
          } catch (e) {}
        }
        if (entry.shadow._path) {
          try {
            entry.shadow._path._cachedLen = entry.shadow._path.getTotalLength();
          } catch (e) {}
        }
      }
    }
  }

  function animateLines(paths, open, durationMs, hideStyleEl) {
    if (!paths.length) {
      removeHideRule(hideStyleEl);
      return Promise.resolve();
    }
    durationMs = durationMs || LINE_ANIM_DURATION;

    if (prefersReducedMotion()) {
      removeHideRule(hideStyleEl);
      paths.forEach(function (p) {
        p.style.transition = 'none';
        p.style.strokeDasharray = '';
        p.style.strokeDashoffset = '';
        p.style.opacity = open ? '' : '0';
      });
      return Promise.resolve();
    }

    var items = [];
    paths.forEach(function (path) {
      var len = path._cachedLen || 0;
      if (!len) {
        try {
          len = path.getTotalLength();
        } catch (e) {}
      }
      if (len) items.push({ path: path, len: len });
    });
    if (!items.length) {
      removeHideRule(hideStyleEl);
      return Promise.resolve();
    }

    items.forEach(function (it) {
      it.path.style.opacity = '';
      it.path.style.transition = 'none';
      it.path.style.strokeDasharray = it.len;
      it.path.style.strokeDashoffset = open ? it.len : 0;
    });

    // Dashoffset now hides the paths, so the CSS hide rule can go.
    removeHideRule(hideStyleEl);

    // Force a reflow so the start state commits before the transition begins.
    void items[0].path.ownerSVGElement.getBoundingClientRect();

    var dur = (durationMs / 1000).toFixed(3);
    var doneCount = 0;
    return new Promise(function (resolve) {
      items.forEach(function (it) {
        var path = it.path,
          len = it.len;
        path.style.transition = 'stroke-dashoffset ' + dur + 's ease-out';
        path.style.transitionDelay = '0s';
        path.style.strokeDashoffset = open ? 0 : len;

        function cleanup(ev) {
          if (ev.propertyName !== 'stroke-dashoffset') return;
          path.removeEventListener('transitionend', cleanup);
          path.style.transition = 'none';
          path.style.strokeDasharray = '';
          path.style.strokeDashoffset = '';
          if (!open) path.style.opacity = '0';
          doneCount++;
          if (doneCount >= items.length) resolve();
        }
        path.addEventListener('transitionend', cleanup);
      });
      setTimeout(function () {
        items.forEach(function (it) {
          it.path.style.transition = 'none';
          it.path.style.strokeDasharray = '';
          it.path.style.strokeDashoffset = '';
          if (!open) it.path.style.opacity = '0';
        });
        resolve();
      }, durationMs + 100);
    });
  }

  // Fades every DOM element in the layerGroups (opacity 0→1 when fadeIn, else 1→0).
  // The promise resolves after the transition.
  function fadeLayers(layerGroups, fadeIn, durationMs) {
    var els = [];
    layerGroups.forEach(function (lg) {
      if (!lg) return;
      lg.eachLayer(function (layer) {
        var el = layer.getElement ? layer.getElement() : layer._path || null;
        if (el) els.push(el);
      });
    });
    if (!els.length) return Promise.resolve();
    durationMs = durationMs || LINE_ANIM_DURATION;
    if (prefersReducedMotion()) {
      els.forEach(function (el) {
        el.style.opacity = fadeIn ? '' : '0';
      });
      return Promise.resolve();
    }
    var dur = (durationMs / 1000).toFixed(3);
    els.forEach(function (el) {
      el.style.transition = 'none';
      el.style.opacity = fadeIn ? '0' : '';
    });
    void els[0].getBoundingClientRect();
    els.forEach(function (el) {
      el.style.transition = 'opacity ' + dur + 's ease-out';
      el.style.opacity = fadeIn ? '' : '0';
    });
    return new Promise(function (resolve) {
      setTimeout(resolve, durationMs);
    });
  }

  // ---- Constellation Lines and Labels ----

  // [lonMin, lonMax] over rings of unwrapped [lat, lon] points.
  function lonExtent(rings) {
    let lo = +Infinity,
      hi = -Infinity;
    for (const r of rings) {
      for (let i = 0; i < r.length; i++) {
        const v = r[i][1];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    return [lo, hi];
  }

  // Syncs the MultiLineString features of `fc` into `layerGroup`. `cache` maps feature id to
  // its {shadow, line} pairs. Each segment is unwrapped (no antimeridian split) and copied at
  // k*360° offsets to fill the world-wrap range.
  function updateLineFC(fc, layerGroup, cache, gmst, classBase) {
    // Skip features whose RA/Dec bbox misses the viewport and detach their cached polylines,
    // so they stop paying Leaflet's SVG _update cost.
    const vpBox = viewportRaDecBox(gmst);
    for (const f of fc.features) {
      const id = f.id;
      if (vpBox && f._bbox && !_bboxOverlaps(f._bbox, vpBox)) {
        const arr = cache.get(id);
        if (arr) {
          for (const p of arr) {
            if (p._isShadowPair) {
              layerGroup.removeLayer(p.shadow);
              layerGroup.removeLayer(p.line);
            } else layerGroup.removeLayer(p);
          }
          cache.delete(id);
        }
        continue;
      }
      const segs = []; // { latlngs, key }
      for (const line of f.geometry.coordinates) {
        for (let si = 0; si + 1 < line.length; si++) {
          const pair = [line[si], line[si + 1]];
          const projected = pair.map(([ra, dec]) => starSubPoint(ra, dec, gmst));
          const unwrapped = unwrapLons(projected);
          const [lo, hi] = lonExtent([unwrapped]);
          const key = segKey(pair[0][0], pair[0][1], pair[1][0], pair[1][1]);
          for (const dLon of wrapOffsets(lo, hi)) {
            segs.push({ latlngs: shiftLatLngs(unwrapped, dLon), key });
          }
        }
      }

      // Diff-based pool: reproject overlapping pairs in place and add or remove only the surplus
      // or deficit. A zoom changes the wrap-copy count by ±1, and a full rebuild re-fires
      // layeradd/layerremove for every segment. className is stable per feature: no restyle.
      let arr = cache.get(id);
      if (!arr) {
        arr = [];
        cache.set(id, arr);
      }
      const m = Math.min(arr.length, segs.length);
      for (let i = 0; i < m; i++) {
        arr[i].shadow.setLatLngs(segs[i].latlngs);
        arr[i].line.setLatLngs(segs[i].latlngs);
        arr[i]._segKey = segs[i].key;
      }

      // During time playback only the overlap is reprojected; a transient count blip self-heals
      // on the next settle, so a frame never pays layer add/remove. Otherwise resize the pool.
      if (!_animating) {
        for (let i = arr.length; i < segs.length; i++) {
          const seg = segs[i];

          // Groove pair: a dark casing under the light line, offset by CSS on the *-shadow class.
          const shadow = L.polyline(seg.latlngs, {
            pane: 'sky-lines-drift',
            className: `${classBase}-shadow`,
            color: '#0e1014',
            weight: 1.8,
            opacity: 0.8,
            interactive: false,
            smoothFactor: 1.2,
          });
          const line = L.polyline(seg.latlngs, {
            pane: 'sky-lines-drift',
            className: `${classBase} ${classBase}-${id}`,
            color: '#dad6ca',
            weight: 1.2,
            opacity: 0.85,
            interactive: false,
            smoothFactor: 1.2,
          });
          layerGroup.addLayer(shadow);
          layerGroup.addLayer(line);
          _revealLayer(shadow);
          _revealLayer(line);
          arr.push({ shadow, line, _isShadowPair: true, _segKey: seg.key });
        }
        for (let i = arr.length - 1; i >= segs.length; i--) {
          layerGroup.removeLayer(arr[i].shadow);
          layerGroup.removeLayer(arr[i].line);
          arr.pop();
        }
      }
    }
  }

  function updateBoundsFC(fc, layerGroup, cache, gmst) {
    // Same feature-level viewport cull as updateLineFC.
    const vpBox = viewportRaDecBox(gmst);
    for (const f of fc.features) {
      const id = f.id;
      if (vpBox && f._bbox && !_bboxOverlaps(f._bbox, vpBox)) {
        const arr = cache.get(id);
        if (arr) {
          for (const p of arr) layerGroup.removeLayer(p);
          cache.delete(id);
        }
        continue;
      }

      const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      const outPolys = [];
      for (const poly of polys) {
        // Each poly is [outerRing, ...holes]. Rings are unwrapped independently but share one
        // set of copy offsets, so holes stay at the same longitude offset as the outer ring.
        const transformedRings = poly.map((ring) => unwrapLons(ring.map(([ra, dec]) => starSubPoint(ra, dec, gmst))));
        const [lo, hi] = lonExtent(transformedRings);
        for (const dLon of wrapOffsets(lo, hi)) {
          outPolys.push(transformedRings.map((r) => shiftLatLngs(r, dLon)));
        }
      }

      // Diff-based pool as in updateLineFC. className is stable per feature.
      let arr = cache.get(id);
      if (!arr) {
        arr = [];
        cache.set(id, arr);
      }
      const m = Math.min(arr.length, outPolys.length);
      for (let i = 0; i < m; i++) arr[i].setLatLngs(outPolys[i]);
      for (let i = arr.length; i < outPolys.length; i++) {
        const p = L.polygon(outPolys[i], {
          pane: 'sky-bounds-drift',
          className: `sky-bound lyr-const-bounds sky-bound-${id}`,
          color: '#9aa0b8',
          weight: 1.3,
          opacity: 0.92,
          dashArray: '1.5 3.5',
          lineCap: 'round',
          lineJoin: 'round',
          fill: false,
          interactive: false,
        });
        layerGroup.addLayer(p);
        _revealLayer(p);
        arr.push(p);
      }
      for (let i = arr.length - 1; i >= outPolys.length; i--) {
        layerGroup.removeLayer(arr[i]);
        arr.pop();
      }
    }
  }

  function updateNames(layerGroup, cache, namesObj, gmst, kind) {
    // Sorted by rank so rank-1 labels are placed first and win collisions. Rank 3 is styled
    // dimmer (.sky-label-iau-dim) or smaller (.sky-label-cn-minor) and hidden below zoom 5.
    const ids = Object.keys(namesObj);
    ids.sort((a, b) => (namesObj[a].rank || 1) - (namesObj[b].rank || 1));

    const minSep = _labelMinSepDeg(_currentZoom);
    const minSep2 = minSep * minSep;
    const placed = [];
    const wanted = new Set();

    for (const id of ids) {
      const meta = namesObj[id];
      const display = meta.display;
      if (!display) continue;
      const rank = meta.rank || 1;

      if (rank >= 3 && _currentZoom < 5) {
        const copies = cache.get(id);
        if (copies) {
          for (const m of copies) layerGroup.removeLayer(m);
          cache.delete(id);
        }
        continue;
      }

      const [lat, lon0] = starSubPoint(display[0], display[1], gmst);
      const text = kind === 'iau' ? tConst(id) : tXingguan(id);
      if (kind === 'cn' && _xgSuppressed.has(id)) {
        const copies = cache.get(id);
        if (copies) {
          for (const m of copies) layerGroup.removeLayer(m);
          cache.delete(id);
        }
        continue;
      }

      // Skip only if no wrap copy of the display point lands in the padded viewport. Check every
      // copy: the nearest one alone misses labels that appear through a different wrap copy.
      if (_map) {
        const bb = _map.getBounds();
        const pad = Math.max(5, _viewSlackDeg());
        if (lat < bb.getSouth() - pad || lat > bb.getNorth() + pad) {
          const copies = cache.get(id);
          if (copies) {
            for (const m of copies) layerGroup.removeLayer(m);
            cache.delete(id);
          }
          continue;
        }
        let anyVisible = false;
        const vw = bb.getWest() - pad,
          ve = bb.getEast() + pad;
        for (let kw = -2; kw <= 2; kw++) {
          const wlon = lon0 + kw * 360;
          if (wlon >= vw && wlon <= ve) {
            anyVisible = true;
            break;
          }
        }
        if (!anyVisible) {
          const copies = cache.get(id);
          if (copies) {
            for (const m of copies) layerGroup.removeLayer(m);
            cache.delete(id);
          }
          continue;
        }
      }

      let collides = false;
      for (let p = 0; p < placed.length; p++) {
        const dLat = lat - placed[p].dec;
        let dLon = lon0 - placed[p].lon0;
        if (dLon > 180) dLon -= 360;
        else if (dLon < -180) dLon += 360;
        if (dLat * dLat + dLon * dLon < minSep2) {
          collides = true;
          break;
        }
      }
      if (collides) {
        const copies = cache.get(id);
        if (copies) {
          for (const m of copies) layerGroup.removeLayer(m);
          cache.delete(id);
        }
        continue;
      }
      placed.push({ dec: lat, lon0 });
      wanted.add(id);

      const offsets = wrapOffsets(lon0, lon0);
      const dimIau = kind === 'iau' && rank >= 3;
      const minorCn = kind === 'cn' && rank >= 3;
      const cls = `sky-label sky-label-${kind}${dimIau ? ' sky-label-iau-dim' : ''}${minorCn ? ' sky-label-cn-minor' : ''}`;
      let copies = cache.get(id);

      if (!copies || copies.length !== offsets.length) {
        if (copies) for (const m of copies) layerGroup.removeLayer(m);
        copies = offsets.map((dLon) => {
          const m = L.marker([lat, lon0 + dLon], {
            pane: 'sky-labels-drift',
            icon: L.divIcon({ className: cls, html: `<span>${text}</span>`, iconSize: null }),
            interactive: true,
            keyboard: false,
            bubblingMouseEvents: false,
          });
          m.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            showConstellationPopup(kind, id, (ev && ev.latlng) || m.getLatLng());
          });
          return m;
        });
        for (const m of copies) {
          layerGroup.addLayer(m);
          _revealLayer(m);
        }
        cache.set(id, copies);
      } else {
        for (let i = 0; i < copies.length; i++) {
          copies[i].setLatLng([lat, lon0 + offsets[i]]);
        }
      }
    }
    for (const [id, copies] of cache) {
      if (!wanted.has(id)) {
        for (const m of copies) layerGroup.removeLayer(m);
        cache.delete(id);
      }
    }
    return placed;
  }

  // No-ops: star positions are computed from gmst at canvas draw time, not stored on markers.
  function _positionEntry(entry, gmst) {}

  function updateStarPositions(gmst) {}

  // Magnitude cutoff for star labels by zoom, one magnitude lower in day mode.
  function magCutoffForStarLabels(zoom) {
    let base;
    if (zoom == null || zoom <= 3) base = 2.0;
    else if (zoom <= 5) base = 3.0;
    else if (zoom <= 6) base = 4.5;
    else if (zoom <= 7) base = 5.5;
    else base = 7.0;
    if (_isDayMode()) base -= 1.0;
    return base;
  }

  // Minimum separation in degrees between placed labels.
  function _labelMinSepDeg(zoom) {
    if (zoom == null || zoom <= 3) return 4;
    if (zoom <= 5) return 2;
    if (zoom <= 6) return 1;
    if (zoom <= 8) return 0.3;
    return 0.1;
  }

  // Single-star name labels by kind: 'stars' proper names, 'iau' Bayer designations, 'cn'
  // xingguan names. _stars is sorted brightest first, so a collision suppresses the fainter star.
  function updateStarLabels(layerGroup, cache, gmst, kind, namePlaced) {
    const cutoff = magCutoffForStarLabels(_currentZoom);
    const minSep = _labelMinSepDeg(_currentZoom);
    const minSep2 = minSep * minSep;

    const bounds = _map.getBounds();
    const pad = Math.max(5, _viewSlackDeg());
    const latMin = bounds.getSouth() - pad,
      latMax = bounds.getNorth() + pad;
    const lngMin = bounds.getWest() - pad,
      lngMax = bounds.getEast() + pad;

    // Seed with constellation label positions so star labels yield to them.
    const placed = namePlaced ? namePlaced.slice() : [];
    const wanted = new Set();
    for (let i = 0; i < _stars.length; i++) {
      const s = _stars[i];
      if (s.mag > cutoff) continue;
      GeoUtils.entryOfDate(s, s.ra, s.dec, _frame);
      const lat0 = s._decD;
      const lon0 = wrap180(s._raD - gmst);
      if (lat0 < latMin || lat0 > latMax) continue;

      // Snap lon0 to the world copy nearest the viewport centre before culling, so a star whose
      // ±1 wrap is in view is not dropped because its canonical lon0 sits in another copy.
      if (lngMax - lngMin < 350) {
        const k = Math.round(((lngMin + lngMax) / 2 - lon0) / 360);
        const wlon0 = lon0 + k * 360;
        if (wlon0 < lngMin || wlon0 > lngMax) continue;
      }
      let name;
      if (kind === 'stars') {
        const isCJK = typeof I18n !== 'undefined' && I18n.isZhOrJa();
        if (isCJK) {
          name = tStarChinese(s); // full xingguan name
          if (!name) name = s.proper || null; // fall back to the proper name
        } else {
          if (!s.proper) continue;
          name = s.proper;
        }
      } else {
        name = kind === 'iau' ? tStarBayer(s) : tStarCnLabel(s);
      }
      if (!name) continue;

      let collides = false;
      for (let p = 0; p < placed.length; p++) {
        const dLat = lat0 - placed[p].dec;
        let dLon = lon0 - placed[p].lon0;
        if (dLon > 180) dLon -= 360;
        else if (dLon < -180) dLon += 360;
        if (dLat * dLat + dLon * dLon < minSep2) {
          collides = true;
          break;
        }
      }
      if (collides) continue;
      placed.push({ dec: lat0, lon0 });
      wanted.add(i);
      let dim = false;
      if (kind === 'iau') {
        dim = s.bf && /^\s*\d+\s+\w{3}\s*$/.test(s.bf);
      } else if (kind === 'cn') {
        dim = /^(?:Added|Ajouté|Añadido)\s/.test(name) || /^增/.test(name);
      }
      const cls = `sky-label sky-label-star sky-label-star-${kind}${dim ? ` sky-label-star-${kind}-dim` : ''}`;
      const offsets = wrapOffsets(lon0, lon0);

      // Gap is measured from the glow's outer edge, not the core, so the label clears the bloom
      // as it grows with zoom. spriteRadii uses the same _starScale as the canvas; glow=0 (dim
      // stars) falls back to the core radius.
      const GAP = 4;
      const sr = Lum.spriteRadii(s.mag, _starScale);
      const gapX = Math.max(sr.glow, sr.core) + GAP;
      let copies = cache.get(i);
      if (!copies || copies.length !== offsets.length || (copies._cls && copies._cls !== cls)) {
        if (copies) for (const m of copies) layerGroup.removeLayer(m);
        copies = offsets.map((dLon) =>
          L.marker([lat0, lon0 + dLon], {
            pane: 'sky-labels-drift',
            icon: L.divIcon({
              className: cls,
              html: `<span>${name}</span>`,
              iconSize: null,
              iconAnchor: [-gapX, 7], // 7 ≈ half the text height
            }),
            interactive: false,
            keyboard: false,
          })
        );
        copies._cls = cls;
        for (const m of copies) {
          layerGroup.addLayer(m);
          _revealLayer(m);
        }
        cache.set(i, copies);
      } else {
        for (let k = 0; k < copies.length; k++) {
          copies[k].setLatLng([lat0, lon0 + offsets[k]]);
        }
      }

      // Cached markers keep their creation-time iconAnchor, so the glow-relative offset is
      // rewritten every frame as element margins (Leaflet's iconAnchor is a margin); this
      // avoids setIcon and does not clash with Leaflet's positioning transform.
      for (const m of copies) {
        const el = m.getElement();
        if (el) {
          el.style.marginLeft = gapX + 'px';
          el.style.marginTop = '-7px';
        }
      }
    }

    for (const [i, copies] of cache) {
      if (!wanted.has(i)) {
        for (const m of copies) layerGroup.removeLayer(m);
        cache.delete(i);
      }
    }
  }

  // Smoothed adaptation level A ∈ [0,1]; updated each frame.
  let _adaptA = 0;
  let _lastAdaptTime = 0;

  function updateEyeAdaptation(date) {
    let A_sun = 0,
      A_moon = 0;
    let sunRa, sunDec;
    try {
      const eq = Astronomy.Equator(Astronomy.Body.Sun, date, null, true, true);
      sunRa = eq.ra * 15;
      sunDec = eq.dec;
    } catch (e) {
      /* no sun data */
    }

    const g = gmstDeg(date);
    if (sunRa !== undefined) {
      const [sLat, sLon] = subStellar(sunRa, sunDec, g);

      // The viewport centre's distance to the sub-solar point stands in for daylight.
      if (_map) {
        const c = _map.getCenter();
        const sep = gcDeg(c.lat, c.lng, sLat, sLon);
        A_sun = 1 - Lum.smoothstep(0, 120, sep);
      }
    }

    try {
      const meq = Astronomy.Equator(Astronomy.Body.Moon, date, null, true, true);
      const moonRa = meq.ra * 15,
        moonDec = meq.dec;
      const [mLat, mLon] = subStellar(moonRa, moonDec, g);
      const illum = Astronomy.Illumination(Astronomy.Body.Moon, date);
      const frac = illum.phase_fraction;
      if (_map) {
        const c = _map.getCenter();
        const msep = gcDeg(c.lat, c.lng, mLat, mLon);
        const moonPresence = 1 - Lum.smoothstep(0, 90, msep);
        A_moon = frac * moonPresence;
      }
    } catch (e) {
      /* no moon data */
    }

    const A_raw = Lum.clamp(0, 1, Math.max(A_sun, 0.6 * A_moon));

    // Exponential smoothing, τ = 500 ms.
    const now = Date.now();
    const dt = _lastAdaptTime ? now - _lastAdaptTime : 500;
    _lastAdaptTime = now;
    const alpha = Math.min(1, dt / 500);
    _adaptA += (A_raw - _adaptA) * alpha;

    const A = _adaptA;
    let sunSubLat = null,
      sunSubLon = null;
    if (sunRa !== undefined) {
      const [sLat, sLon] = subStellar(sunRa, sunDec, g);
      sunSubLat = sLat;
      sunSubLon = sLon;
    }

    // Writes only entry._adaptAf, which the canvas redraw reads; no DOM access.
    function applyAdaptToEntry(entry) {
      const s = entry.star;
      GeoUtils.entryOfDate(s, s.ra, s.dec, _frame);
      const lon = wrap180(s._raD - g);
      let starA = A;
      if (sunSubLat !== null) {
        const sep = gcDeg(s._decD, lon, sunSubLat, sunSubLon);
        if (sep < 90) starA = Math.max(A, Lum.smoothstep(90, 0, sep));
      }
      entry._adaptAf = Lum.adaptationFactor(entry._lnB || Lum.lnB(s.mag), starA);
    }

    const n = _attachedCount;
    for (let i = 0; i < n; i++) applyAdaptToEntry(_starMarkers[i]);
    forEachAttachedTileEntry(applyAdaptToEntry);

    return A;
  }

  // ---- Mode Switching ----

  function ensurePanes() {
    const defs = [
      ['starlight', 510], // diffuse Milky-band underlight, below the point stars
      ['sky-bounds', 505],
      ['sky-lines', 505],
      ['sky-stars', 520],
      ['dso-canvas', 521], // DSO symbols (DsoCanvasLayer) — just above the star canvas
      ['sky-labels', 600],
    ];
    for (const [name, z] of defs) {
      if (!_map.getPane(name)) {
        _map.createPane(name);
        _map.getPane(name).style.zIndex = String(z);

        // sky-stars MUST stay 'auto': asteroids.js and comet.js place interactive markers in it.
        // dso-canvas is 'none': the canvas hit-tests through map-level events.
        _map.getPane(name).style.pointerEvents = name === 'sky-stars' ? 'auto' : 'none';
      }
    }

    // Sky's own lines, boundaries and labels live in a child of each pane. A time step translates
    // the child (SKY_DRIFT_PANES) while the parent keeps its twilight clip-path still, and
    // sky-labels also holds asteroid and comet labels, which must not move with the stars.
    for (const parent of ['sky-lines', 'sky-bounds', 'sky-labels']) {
      const name = parent + '-drift';
      if (_map.getPane(name)) continue;
      _map.createPane(name, _map.getPane(parent));

      // 'auto' keeps the labels in the parent's stacking order while no offset applies.
      _map.getPane(name).style.zIndex = 'auto';
    }
    if (!_drift) _drift = GeoUtils.createSkyDrift(_map, SKY_DRIFT_PANES);
    applyLineOpacity();
    applyBoundsOpacity();
  }

  // Fades the whole sky-lines pane at low zoom so the full-sky line web does not crowd the stars.
  function lineOpacityForZoom(z) {
    if (z == null || z >= 6) return 1.0;
    if (z <= 3) return 0.4; // 3 is the map's minZoom
    return 0.4 + ((z - 3) / 3) * 0.6;
  }

  // Zoom-ramped pane opacity eases on a zoom settle and snaps on any other call.
  function _easePaneOpacity(pane, value) {
    pane.style.transition = _revealArmed() && !prefersReducedMotion() ? `opacity ${LINE_ANIM_DURATION}ms ease-out` : '';
    pane.style.opacity = String(value);
  }

  function applyLineOpacity() {
    if (!_map) return;
    const pane = _map.getPane('sky-lines');
    if (!pane) return;

    _easePaneOpacity(pane, lineOpacityForZoom(_currentZoom));
  }

  // Called when the day veil toggles: the day-mode magnitude cutoff changes, so labels rebuild.
  function refreshDayMode() {
    if (!_map || _mode === 'off') return;
    applyStarVisibility(magCutoffForStarMarkers(_currentZoom));
    if (typeof TimeState !== 'undefined' && TimeState.current) {
      update(TimeState.current);
    }
  }

  // Boundaries exist only at z >= 4 (applyZoomVisibility); opacity ramps 0.6 → 1.0 over z=4..6.
  function boundsOpacityForZoom(z) {
    if (z == null || z >= 6) return 1.0;
    if (z <= 4) return 0.6;
    return 0.6 + ((z - 4) / 2) * 0.4;
  }

  function applyBoundsOpacity() {
    if (!_map) return;
    const pane = _map.getPane('sky-bounds');
    if (!pane) return;
    _easePaneOpacity(pane, boundsOpacityForZoom(_currentZoom));
  }

  function ensureSharedLayers() {
    buildStars();
    buildDSOs();
    if (!_dsoCanvas) _dsoCanvas = _createDsoCanvas();
    if (!_starlightLayer) _starlightLayer = _createStarlightLayer();
    if (_starlightLayer && !_map.hasLayer(_starlightLayer)) _map.addLayer(_starlightLayer);
    if (!_map.hasLayer(_starsLayer)) _map.addLayer(_starsLayer);

    // The DSO labels and symbols are left to applyZoomVisibility(), which the caller runs after
    // update(). Added here, every label would show, not yet culled to the view nor held to its
    // zoom, for as long as the constellation data takes to arrive.
    applyStarScale(_currentZoom);
    applyStarVisibility(magCutoffForStarMarkers(_currentZoom));
    if (typeof Meteor !== 'undefined' && !Meteor.isOn()) Meteor.addTo(_map);
  }

  function teardownSharedLayers() {
    if (_starlightLayer && _map.hasLayer(_starlightLayer)) _map.removeLayer(_starlightLayer);
    if (_starsLayer && _map.hasLayer(_starsLayer)) _map.removeLayer(_starsLayer);
    if (_dsoLabelLayer && _map.hasLayer(_dsoLabelLayer)) _map.removeLayer(_dsoLabelLayer);
    if (_dsoCanvas && _map.hasLayer(_dsoCanvas)) _map.removeLayer(_dsoCanvas);
    if (typeof Meteor !== 'undefined' && Meteor.isOn()) Meteor.removeFrom(_map);
  }

  function addIauLayers() {
    if (!_iauLines) _iauLines = L.layerGroup();
    if (!_iauBounds) _iauBounds = L.layerGroup();
    if (!_iauNames) _iauNames = L.layerGroup();
    if (!_iauStarLabels) _iauStarLabels = L.layerGroup();

    // Lines stay on the map; visibility is CSS-driven.
    if (!_map.hasLayer(_iauLines)) _map.addLayer(_iauLines);
    if (_overlaysSuppressed) return;

    // z<4: applyZoomVisibility gates bounds and labels; adding them here would flash.
    if (_currentZoom < 4) return;
    if (!_map.hasLayer(_iauBounds)) _map.addLayer(_iauBounds);
    if (!_map.hasLayer(_iauNames)) _map.addLayer(_iauNames);
    if (!_map.hasLayer(_iauStarLabels)) _map.addLayer(_iauStarLabels);
  }

  function removeIauLayers() {
    hideLines('sky-line-iau');

    if (_iauBounds && _map.hasLayer(_iauBounds)) _map.removeLayer(_iauBounds);
    if (_iauNames && _map.hasLayer(_iauNames)) _map.removeLayer(_iauNames);
    if (_iauStarLabels && _map.hasLayer(_iauStarLabels)) _map.removeLayer(_iauStarLabels);
  }

  // Only for 'off' teardown; other transitions keep the lines on the map, CSS-hidden.
  function destroyIauLines() {
    removeHideRule(_iauLineHideStyle);
    _iauLineHideStyle = null;
    if (_iauLines && _map.hasLayer(_iauLines)) _map.removeLayer(_iauLines);
    _iauLines = null;
    _iauLineCache.clear();
  }

  function addCnLayers() {
    if (!_cnLines) _cnLines = L.layerGroup();
    if (!_cnNames) _cnNames = L.layerGroup();
    if (!_cnStarLabels) _cnStarLabels = L.layerGroup();

    // Lines stay on the map; visibility is CSS-driven.
    if (!_map.hasLayer(_cnLines)) _map.addLayer(_cnLines);
    if (_overlaysSuppressed) return;

    // z<4: applyZoomVisibility gates labels; adding them here would flash.
    if (_currentZoom < 4) return;
    if (!_map.hasLayer(_cnNames)) _map.addLayer(_cnNames);
    if (!_map.hasLayer(_cnStarLabels)) _map.addLayer(_cnStarLabels);
  }

  function removeCnLayers() {
    hideLines('sky-line-cn');

    if (_cnNames && _map.hasLayer(_cnNames)) _map.removeLayer(_cnNames);
    if (_cnStarLabels && _map.hasLayer(_cnStarLabels)) _map.removeLayer(_cnStarLabels);
    removeHideRule(_cnLabelHideStyle);
    _cnLabelHideStyle = null;
    _cnPreloaded = false;
  }

  // Only for 'off' teardown; other transitions keep the lines on the map, CSS-hidden.
  function destroyCnLines() {
    removeHideRule(_cnLineHideStyle);
    _cnLineHideStyle = null;
    removeHideRule(_cnLabelHideStyle);
    _cnLabelHideStyle = null;
    _cnPreloaded = false;
    if (_cnLines && _map.hasLayer(_cnLines)) _map.removeLayer(_cnLines);
    _cnLines = null;
    _cnLineCache.clear();
  }

  async function setMode(mode, opts) {
    // The animated transitions and the direct-jump fallback below both MUST gate z<4 labels.
    var _skipAnim = opts && opts.skipAnim;
    if (mode === _mode) return;
    if (!['off', 'stars', 'iau', 'cn'].includes(mode)) throw new Error(`bad mode: ${mode}`);

    // setView(..., z) changes the zoom synchronously but fires zoomend later; read the live
    // zoom so the z<4 label gate below does not see a stale value.
    if (_map) _currentZoom = _map.getZoom();
    const from = _mode;
    _prevMode = _mode;
    _mode = mode;
    const date = TimeState && TimeState.current ? TimeState.current : new Date();

    if (from === 'off' && mode === 'stars') {
      ensureSharedLayers();

      // Star dots fade at every zoom, including z<4 where labels are gated.
      if (!_skipAnim && window.LayerFade) LayerFade.fadePane(_map.getPane('sky-stars'), true);
      if (!_starsStarLabels) _starsStarLabels = L.layerGroup();
      if (!_overlaysSuppressed) _map.addLayer(_starsStarLabels);
      update(date);
      applyZoomVisibility();
      if (!_skipAnim) fadeLayers([_starsStarLabels], true);

      // Preload IAU data and build its line DOM hidden.
      loadIau().then(function () {
        if (!_iauSegKeys) _iauSegKeys = buildSegKeySet(_linesW);

        if (!_iauLines) _iauLines = L.layerGroup();
        hideLines('sky-line-iau');
        if (!_map.hasLayer(_iauLines)) _map.addLayer(_iauLines);
        var preGmst = setSkyTime(TimeState.current || new Date());
        updateLineFC(_linesW, _iauLines, _iauLineCache, preGmst, 'sky-line-iau');
        cachePathLengths(_iauLineCache);
      });
      return;
    }

    if (from === 'stars' && mode === 'iau') {
      // Load and build before the visible transition so first-switch work cannot stutter the fade.
      await loadIau();
      if (!_iauSegKeys) {
        _iauSegKeys = buildSegKeySet(_linesW);
      }

      // The lines may already be on the map; hide them first to avoid a flash.
      hideLines('sky-line-iau');
      addIauLayers();
      update(date);
      applyZoomVisibility();

      // Not awaited: runs in parallel with the line animation.
      var starsLabelFade =
        !_skipAnim && _starsStarLabels && _map.hasLayer(_starsStarLabels)
          ? fadeLayers([_starsStarLabels], false)
          : Promise.resolve();
      if (!_skipAnim) {
        // Start the fade-in before the await so the layers never show at full opacity first.
        fadeLayers([_iauBounds, _iauNames, _iauStarLabels], true);
        await waitFrame();
        const paths = collectPaths(_iauLineCache);
        _animating = true;

        await animateLines(paths, true, undefined, _iauLineHideStyle);
        _iauLineHideStyle = null; // animateLines already removed the <style> element
        _animating = false;
      } else {
        showLines('sky-line-iau');
      }

      starsLabelFade.then(function () {
        if (_starsStarLabels && _map.hasLayer(_starsStarLabels)) _map.removeLayer(_starsStarLabels);
      });

      // Preload every CN layer, hidden, so the iau → cn switch starts at once.
      loadCn().then(function () {
        if (_mode !== 'iau') return; // already switched away
        if (!_cnSegKeys) _cnSegKeys = buildSegKeySet(_linesC);
        if (!_sharedSegKeys) computeSharedSegments();
        var preGmst = setSkyTime(TimeState.current || new Date());

        if (!_cnLines) _cnLines = L.layerGroup();
        hideLines('sky-line-cn');
        if (!_map.hasLayer(_cnLines)) _map.addLayer(_cnLines);
        updateLineFC(_linesC, _cnLines, _cnLineCache, preGmst, 'sky-line-cn');
        cachePathLengths(_cnLineCache);

        if (!_cnNames) _cnNames = L.layerGroup();
        if (!_cnStarLabels) _cnStarLabels = L.layerGroup();
        if (!_map.hasLayer(_cnNames)) _map.addLayer(_cnNames);
        if (!_map.hasLayer(_cnStarLabels)) _map.addLayer(_cnStarLabels);
        var cnPlaced = updateNames(_cnNames, _cnNameCache, _namesC, preGmst, 'cn');
        updateStarLabels(_cnStarLabels, _cnStarLabelCache, preGmst, 'cn', cnPlaced);

        // One CSS rule hides every CN label without walking the markers.
        if (!_cnLabelHideStyle) {
          var s = document.createElement('style');
          s.textContent = '.sky-label-cn, .sky-label-star-cn { opacity: 0 !important; }';
          document.head.appendChild(s);
          _cnLabelHideStyle = s;
        }
        _cnPreloaded = true;
      });
      return;
    }

    if (from === 'iau' && mode === 'cn') {
      try {
        await loadCn();
        if (!_cnSegKeys) {
          _cnSegKeys = buildSegKeySet(_linesC);
        }
        if (!_sharedSegKeys) computeSharedSegments();
        const shared = _sharedSegKeys;

        const iauOnlyPaths = collectPaths(_iauLineCache, shared, true);

        if (_cnPreloaded && !_skipAnim) {
          // Prime the dash state while the CN paths are still hidden.
          var cnOnlyPaths = collectPaths(_cnLineCache, shared, true);
          cnOnlyPaths.forEach(function (p) {
            var len = p._cachedLen || 0;
            if (!len) {
              try {
                len = p.getTotalLength();
              } catch (e) {}
            }
            if (len) {
              p.style.transition = 'none';
              p.style.strokeDasharray = len;
              p.style.strokeDashoffset = len;
            }
          });

          // Swap the shared segments to the CN copy before animating; they look identical.
          if (shared && shared.size > 0) {
            collectPaths(_cnLineCache, shared).forEach(function (p) {
              p.style.opacity = '';
            });
            collectPaths(_iauLineCache, shared).forEach(function (p) {
              p.style.opacity = '0';
            });
          }
          showLines('sky-line-cn');

          // z<4: gate the CN label layers off the map BEFORE the reveal below, so the fade acts
          // on detached markers. At z>=4 they are already on the map and this is a no-op.
          applyZoomVisibility();
          removeHideRule(_cnLabelHideStyle);
          _cnLabelHideStyle = null;

          _animating = true;
          var iauLabelFade = fadeLayers([_iauBounds, _iauNames, _iauStarLabels], false);
          fadeLayers([_cnNames, _cnStarLabels], true);
          await Promise.all([animateLines(iauOnlyPaths, false), animateLines(cnOnlyPaths, true)]);
          _animating = false;
        } else {
          var iauLabelFade = !_skipAnim
            ? fadeLayers([_iauBounds, _iauNames, _iauStarLabels], false)
            : Promise.resolve();

          if (!_cnLines) _cnLines = L.layerGroup();
          if (!_map.hasLayer(_cnLines)) _map.addLayer(_cnLines);
          hideLines('sky-line-cn');
          var gmst = setSkyTime(date);
          updateLineFC(_linesC, _cnLines, _cnLineCache, gmst, 'sky-line-cn');
          cachePathLengths(_cnLineCache);
          if (!_cnNames) _cnNames = L.layerGroup();
          if (!_cnStarLabels) _cnStarLabels = L.layerGroup();
          if (!_map.hasLayer(_cnNames)) _map.addLayer(_cnNames);
          if (!_map.hasLayer(_cnStarLabels)) _map.addLayer(_cnStarLabels);
          var cnPlaced = updateNames(_cnNames, _cnNameCache, _namesC, gmst, 'cn');
          updateStarLabels(_cnStarLabels, _cnStarLabelCache, gmst, 'cn', cnPlaced);
          applyZoomVisibility();

          var cnOnlyPaths = collectPaths(_cnLineCache, shared, true);
          if (!_skipAnim) {
            // Hidden until they fade in.
            if (!_cnLabelHideStyle) {
              var s = document.createElement('style');
              s.textContent = '.sky-label-cn, .sky-label-star-cn { opacity: 0 !important; }';
              document.head.appendChild(s);
              _cnLabelHideStyle = s;
            }
            await waitFrame();

            cnOnlyPaths.forEach(function (p) {
              var len = p._cachedLen || 0;
              if (!len) {
                try {
                  len = p.getTotalLength();
                } catch (e) {}
              }
              if (len) {
                p.style.transition = 'none';
                p.style.strokeDasharray = len;
                p.style.strokeDashoffset = len;
              }
            });
          }

          if (shared && shared.size > 0) {
            collectPaths(_cnLineCache, shared).forEach(function (p) {
              p.style.opacity = '';
            });
            collectPaths(_iauLineCache, shared).forEach(function (p) {
              p.style.opacity = '0';
            });
          }
          showLines('sky-line-cn');

          if (!_skipAnim) {
            removeHideRule(_cnLabelHideStyle);
            _cnLabelHideStyle = null;

            _animating = true;
            fadeLayers([_cnNames, _cnStarLabels], true);
            await Promise.all([animateLines(iauOnlyPaths, false), animateLines(cnOnlyPaths, true)]);
            _animating = false;
          } else {
            removeHideRule(_cnLabelHideStyle);
            _cnLabelHideStyle = null;
          }
        }

        // Off-screen world copies may skip the animation, so force every CN path visible.
        collectPaths(_cnLineCache).forEach(function (p) {
          p.style.opacity = '';
        });
        _cnPreloaded = false;

        // Preloaded positions may be slightly stale.
        update(date);

        // IAU lines stay on the map (CSS-hidden); only the non-line layers are removed.
        await iauLabelFade;

        // Clear the opacity 0 set on the shared segments.
        collectPaths(_iauLineCache).forEach(function (p) {
          p.style.opacity = '';
        });
        hideLines('sky-line-iau');
        if (_iauBounds && _map.hasLayer(_iauBounds)) _map.removeLayer(_iauBounds);
        if (_iauNames && _map.hasLayer(_iauNames)) _map.removeLayer(_iauNames);
        if (_iauStarLabels && _map.hasLayer(_iauStarLabels)) _map.removeLayer(_iauStarLabels);
        applyZoomVisibility();
      } catch (e) {
        console.error('[sky] iau→cn error:', e);
      }
      return;
    }

    if (from === 'cn' && mode === 'stars') {
      if (!_skipAnim) {
        var cnLabelFade = fadeLayers([_cnNames, _cnStarLabels], false);
        await waitFrame();
        const paths = collectPaths(_cnLineCache);
        _animating = true;
        await animateLines(paths, false);
        _animating = false;
        await cnLabelFade;
      }

      // Lines stay on the map CSS-hidden; reset the inline styles left by the collapse.
      collectPaths(_cnLineCache).forEach(function (p) {
        p.style.transition = '';
        p.style.strokeDasharray = '';
        p.style.strokeDashoffset = '';
        p.style.opacity = '';
      });
      removeCnLayers(); // hides lines via CSS, removes labels
      if (!_starsStarLabels) _starsStarLabels = L.layerGroup();
      if (!_map.hasLayer(_starsStarLabels) && !_overlaysSuppressed) _map.addLayer(_starsStarLabels);
      update(date);
      applyZoomVisibility();
      if (!_skipAnim) fadeLayers([_starsStarLabels], true);
      return;
    }

    if (from === 'stars' && mode === 'off') {
      // Star dots fade out with the labels before teardown.
      if (!_skipAnim && window.LayerFade) {
        await Promise.all([
          _starsStarLabels && _map.hasLayer(_starsStarLabels)
            ? fadeLayers([_starsStarLabels], false)
            : Promise.resolve(),
          LayerFade.fadePane(_map.getPane('sky-stars'), false),
        ]);
      } else if (_starsStarLabels && _map.hasLayer(_starsStarLabels)) {
        await fadeLayers([_starsStarLabels], false);
      }
      if (_starsStarLabels && _map.hasLayer(_starsStarLabels)) _map.removeLayer(_starsStarLabels);

      // Off removes the persistent line DOM entirely.
      destroyIauLines();
      destroyCnLines();
      teardownSharedLayers();

      // The fade-out left the pane at opacity 0; reset it for the next off → stars.
      var _sp = _map.getPane('sky-stars');
      if (_sp) _sp.style.opacity = '';
      return;
    }

    // Direct jumps (e.g. startup setMode('iau')) and non-adjacent transitions end up here.
    if (mode === 'off') {
      if (_starsStarLabels && _map.hasLayer(_starsStarLabels)) _map.removeLayer(_starsStarLabels);
      removeIauLayers();
      removeCnLayers();

      destroyIauLines();
      destroyCnLines();
      teardownSharedLayers();
      return;
    }

    if (from !== 'off' && from !== 'stars') {
      removeIauLayers();
      removeCnLayers();
    }
    if (_starsStarLabels && _map.hasLayer(_starsStarLabels)) _map.removeLayer(_starsStarLabels);
    ensureSharedLayers();
    if (mode === 'iau') {
      await loadIau();
      if (!_iauSegKeys) {
        _iauSegKeys = buildSegKeySet(_linesW);
      }
      if (!_skipAnim) hideLines('sky-line-iau');
      addIauLayers();
    } else if (mode === 'cn') {
      await loadCn();
      if (!_cnSegKeys) {
        _cnSegKeys = buildSegKeySet(_linesC);
      }
      if (!_skipAnim) hideLines('sky-line-cn');
      addCnLayers();
    }
    update(date);
    applyZoomVisibility();
    var fbHideRef = mode === 'iau' ? _iauLineHideStyle : _cnLineHideStyle;
    if (!_skipAnim && fbHideRef) {
      await waitFrame();
      const cache = mode === 'iau' ? _iauLineCache : _cnLineCache;
      const paths = collectPaths(cache);
      _animating = true;
      await animateLines(paths, true, undefined, fbHideRef);
      if (mode === 'iau') _iauLineHideStyle = null;
      else _cnLineHideStyle = null;
      _animating = false;
    } else if (!_skipAnim) {
      showLines(mode === 'iau' ? 'sky-line-iau' : 'sky-line-cn');
    } else {
      showLines(mode === 'iau' ? 'sky-line-iau' : 'sky-line-cn');
    }
  }

  // Chinese pages start the cycle at Xingguan.
  const zhFirst = () => typeof I18n !== 'undefined' && I18n.getLocale().startsWith('zh');

  // The lit modes in the order the button steps through them.
  const cycleOrder = () => (zhFirst() ? ['cn', 'stars', 'iau'] : ['stars', 'iau', 'cn']);

  function cycleMode() {
    let next;
    if (zhFirst()) {
      // off, Xingguan, stars, constellations, off. Constellations reached any other way, as on a
      // first load, lead to Xingguan.
      if (_mode === 'off') next = 'cn';
      else if (_mode === 'cn') next = 'stars';
      else if (_mode === 'stars') next = 'iau';
      else next = _prevMode === 'stars' ? 'off' : 'cn';
    } else if (_mode === 'off') next = 'stars';
    else if (_mode === 'stars' && _prevMode === 'off') next = 'iau';
    else if (_mode === 'stars' && _prevMode === 'cn') next = 'off';
    else if (_mode === 'iau') next = 'cn';
    else if (_mode === 'cn') next = 'stars';
    else next = 'off';
    setMode(next);
    return next;
  }

  // ---- Time Steps ----

  // DOM layers Sky builds at one GMST; a time step translates them (GeoUtils.createSkyDrift).
  // The canvases project at paint time and only repaint.
  const SKY_DRIFT_PANES = ['sky-lines-drift', 'sky-bounds-drift', 'sky-labels-drift'];
  let _drift = null;

  // A drifted view matches the stars to the pixel, but the label collider and the label culling
  // were run for the build; once the time has rested this long, one rebuild makes them exact.
  const DRIFT_SETTLE_MS = 300;
  let _lastDriftAt = 0;
  let _settleTimer = null;

  function _settleDrift() {
    _settleTimer = null;
    const wait = DRIFT_SETTLE_MS - (performance.now() - _lastDriftAt);
    if (wait > 0) {
      _settleTimer = setTimeout(_settleDrift, wait);
      return;
    }
    if (_drift && _drift.offset() !== 0 && typeof TimeState !== 'undefined') update(TimeState.current);
  }

  // Time-change entry. Translates the star-fixed DOM layers while the shift stays within reach of
  // the last build, and rebuilds otherwise; either way the canvases repaint at the new GMST.
  // A translation cannot express precession, so a new sky frame also rebuilds.
  function step(date) {
    if (_mode === 'off' || !_starsLayer) return;
    const builtFrame = _frame;
    const gmst = setSkyTime(date);
    if (_frame !== builtFrame || !_drift || !_drift.shift(gmst)) {
      update(date);
      return;
    }
    _updateLive(date, gmst);
    if (typeof LabelCollider !== 'undefined') LabelCollider.schedule();
    _lastDriftAt = performance.now();
    if (!_settleTimer) _settleTimer = setTimeout(_settleDrift, DRIFT_SETTLE_MS);
  }

  function update(date) {
    if (_mode === 'off' || !_starsLayer) return;
    const gmst = setSkyTime(date);
    updateStarPositions(gmst);
    if (_dsoLabelLayer) updateDSOPositions(gmst);

    if (_mode === 'iau' && _loaded.iau) {
      if (_iauLines) updateLineFC(_linesW, _iauLines, _iauLineCache, gmst, 'sky-line-iau');
      if (_iauBounds) updateBoundsFC(_boundsW, _iauBounds, _iauBoundsCache, gmst);
      const iauPlaced = _iauNames ? updateNames(_iauNames, _iauNameCache, _namesW, gmst, 'iau') : false;
      if (_iauStarLabels) updateStarLabels(_iauStarLabels, _iauStarLabelCache, gmst, 'iau', iauPlaced);
    } else if (_mode === 'cn' && _loaded.cn) {
      if (_cnLines) updateLineFC(_linesC, _cnLines, _cnLineCache, gmst, 'sky-line-cn');
      const cnPlaced = _cnNames ? updateNames(_cnNames, _cnNameCache, _namesC, gmst, 'cn') : false;
      if (_cnStarLabels) updateStarLabels(_cnStarLabels, _cnStarLabelCache, gmst, 'cn', cnPlaced);
    } else if (_mode === 'stars' && _starsStarLabels) {
      updateStarLabels(_starsStarLabels, _starsStarLabelCache, gmst, 'stars', null);
    }
    _updateLive(date, gmst);
    if (_drift) _drift.reset(gmst);
  }

  // The per-step part of update(): eye adaptation, magnitude cutoff, tile window and the canvas
  // repaints, which all follow the time and leave the DOM geometry alone.
  function _updateLive(date, gmst) {
    const A = updateEyeAdaptation(date);

    const baseCutoff = magCutoffForStarMarkers(_currentZoom);
    _cutoffTarget = Lum.adaptedMagCutoff(baseCutoff, A);

    // Synthetic starlight underlight: fade out in daylight (A→1) and as per-star
    // Gaia dust takes over at high zoom (Z_GAIA_MIN crossfade), so the two never
    // double-count. Recomputed here and pulled by the layer via getContext.
    const baseAlpha = (Lum.params && Lum.params.starlightAlpha) || 0.45;
    const zoomFade = 1 - Lum.smoothstep(Z_GAIA_MIN - 0.5, Z_GAIA_MIN + 2, _currentZoom || 0);
    _starlightTarget = baseAlpha * (1 - A) * zoomFade;

    // A zoom settle that moves the cutoff a visible step eases the painted values; otherwise they
    // snap, unless an ease already in flight is carrying them.
    if (
      _revealArmed() &&
      !prefersReducedMotion() &&
      Math.abs(_cutoffTarget - _lastCutoff) >= REVEAL_MIN_DMAG &&
      (!_reveal || _reveal.c1 !== _cutoffTarget)
    )
      _startReveal();
    if (!_reveal) {
      _lastCutoff = _cutoffTarget;
      _starlightAlpha = _starlightTarget;
    }

    // Attach for the higher of painted and target cutoffs, so stars fading out stay drawable.
    const attachCutoff = Math.max(_lastCutoff, _cutoffTarget);
    if (_reveal && attachCutoff > _cutoffTarget) _reveal.held = true;
    applyStarVisibility(attachCutoff);
    scheduleRefreshViewTiles(_cutoffTarget, gmst, attachCutoff, _revealArmed() && !prefersReducedMotion());

    // Publish the live context the canvas redraw reads, then draw one frame.
    _lastGmst = gmst;
    _lastClickCutoff = magCutoffForStarClicks(_currentZoom);
    _redrawCanvas();

    // gmst rotation moves every DSO's substellar longitude — redraw the symbol
    // canvas too (updateDSOPositions above only repositions the DOM labels).
    _redrawDsoCanvas();
    if (_starlightLayer && typeof _starlightLayer.redraw === 'function') _starlightLayer.redraw();
  }

  // ---- Star Detail Panel ----

  function fmtLatLng(lat, lng) {
    const ns = lat >= 0 ? 'N' : 'S';
    const ew = lng >= 0 ? 'E' : 'W';
    return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lng).toFixed(2)}°${ew}`;
  }

  function localObservation(star, date) {
    const obs = window.currentObserverLatLng;
    if (!obs || typeof Astronomy === 'undefined') return null;
    try {
      const time = Astronomy.MakeTime(date);
      const observer = new Astronomy.Observer(obs.lat, obs.lng, 0);

      // Horizon wants RA in hours, on the equator of date.
      const [ra, dec] = GeoUtils.ofDate(star.ra, star.dec, GeoUtils.skyFrame(date));
      const hor = Astronomy.Horizon(time, observer, ra / 15, dec, 'normal');
      return { alt: hor.altitude, az: hor.azimuth, observer: obs };
    } catch (e) {
      return null;
    }
  }

  // ---- Star Popup ----

  let _starPopup = null;
  let _starPopupStar = null;

  function showStarPopup(star, latlng) {
    // Toggle: clicking the same star closes the popup.
    if (_starPopupStar === star && _starPopup && _map.hasLayer(_starPopup)) {
      closeStarPopup();
      return;
    }
    if (!_starPopup) {
      _starPopup = L.popup({
        className: 'sky-star-popup',
        offset: [0, -6],
        maxWidth: 300,
        autoPan: false,
        closeButton: true,
        closeOnClick: true,
      });
      _starPopup.on('remove', () => {
        _starPopupStar = null;
      });
    }
    _starPopup.setLatLng(latlng).setContent(renderStarCardHTML(star)).openOn(_map);
    _starPopupStar = star;
  }

  function closeStarPopup() {
    if (_starPopup && _map.hasLayer(_starPopup)) _map.closePopup(_starPopup);
    _starPopupStar = null;
  }

  function renderStarCardHTML(star, date) {
    return renderStarPanel(star, date);
  }

  // Card title: the Chinese xingguan name (then a CJK designation) under CJK locales or cn mode,
  // else the Latin name. Exported so other modules label a star exactly as its card does.
  function starDisplayName(star) {
    const isCJK = typeof I18n !== 'undefined' && I18n.isZhOrJa();
    return isCJK || _mode === 'cn' ? tStarChinese(star) || tStarCJKDesig(star) || tStarLatin(star) : tStarLatin(star);
  }

  function renderStarPanel(star, date) {
    date = date || (typeof TimeState !== 'undefined' ? TimeState.current : new Date());
    const isCJK = typeof I18n !== 'undefined' && I18n.isZhOrJa();
    const primary = starDisplayName(star);
    const xgSuffix = _mode === 'cn' ? tStarXingguanSuffix(star) : null;
    const showBf = star.bf && (star.proper || tStarChinese(star));

    // One parenthetical merges the Bayer designation and the xingguan aliases (split on the
    // fullwidth comma, each shown as pinyin): "Di (7β UMi · 2 Beiji)".
    const xgDisplay = xgSuffix
      ? xgSuffix
          .split('，')
          .map((a) => _aliasDisplayPinyin(a.trim()))
          .join(' · ')
      : null;
    const _detailParts = [showBf ? star.bf : null, xgDisplay || null].filter(Boolean);
    const subtitle = _detailParts.length ? ` <span class="star-bf">(${_detailParts.join(' · ')})</span>` : '';
    const meaning = _mode === 'cn' ? tStarMeaning(star) : null;

    const ids = [];
    if (star.hip) ids.push(`<span${_glossAttr('catalog.hip')}>HIP ${star.hip}</span>`);
    if (star.hd) ids.push(`<span${_glossAttr('catalog.hd')}>HD ${star.hd}</span>`);
    if (star.hr) ids.push(`<span${_glossAttr('catalog.hr')}>HR ${star.hr}</span>`);

    const { lat: subLat, lng: subLon } = GeoUtils.subStellarPoint(star.ra, star.dec, date);
    const obs = localObservation(star, date);

    const distLine =
      star.d != null
        ? `<div class="info-row"><span class="label"${_glossAttr('distance')}>${_t('star.distance')}</span><span class="value">${(star.d * 3.26156).toFixed(2)} ly</span></div>`
        : '';

    // Absolute magnitude M = m − 5·log10 d + 5, from the same parsec distance; needs a distance.
    const absMagLine =
      star.d != null && Number.isFinite(star.mag)
        ? `<div class="info-row"><span class="label"${_glossAttr('absolute_magnitude')}>${_t('star.absolute_magnitude')}</span><span class="value">${(star.mag - 5 * Math.log10(star.d) + 5).toFixed(2)}</span></div>`
        : '';

    let obsBlock = '';
    if (obs) {
      let riseSetLines = '';
      let circumpolar = false;
      try {
        const aTime = Astronomy.MakeTime(date);
        const observer = new Astronomy.Observer(obs.observer.lat, obs.observer.lng, 0);
        Astronomy.DefineStar(Astronomy.Body.Star1, star.ra / 15, star.dec, star.d != null ? star.d * 3.26156 : 1000);
        const rise = Astronomy.SearchRiseSet(Astronomy.Body.Star1, observer, +1, aTime, 1);
        const set = Astronomy.SearchRiseSet(Astronomy.Body.Star1, observer, -1, aTime, 1);
        if (!rise && !set) {
          circumpolar = true;
        } else if (rise && set) {
          const tz = typeof TimeState !== 'undefined' ? TimeState.timezone : 'UTC';
          const fmtT = (d) => {
            const parts = Intl.DateTimeFormat('en', {
              timeZone: tz,
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            }).formatToParts(d);
            return parts.find((p) => p.type === 'hour').value + ':' + parts.find((p) => p.type === 'minute').value;
          };
          const riseStr = fmtT(rise.date);
          const setStr = fmtT(set.date);
          const suffix = setStr <= riseStr ? ' (' + _t('star.next_day') + ')' : '';
          riseSetLines = `
            <div class="info-row"><span class="label"${_glossAttr('visible_period')}>${_t('star.visible_period')}</span><span class="value">${riseStr}–${setStr}${suffix}</span></div>`;
        }
      } catch (_) {}
      const visTag = circumpolar
        ? obs.alt > 0
          ? _t('star.always_visible')
          : _t('star.always_invisible')
        : obs.alt > 0
          ? _t('star.visible_now')
          : _t('star.not_visible_now');
      obsBlock = `
        <div class="info-block">
          <div class="info-block-title">${_t('star.from_observer')} (${obs.observer.lat.toFixed(2)}°, ${obs.observer.lng.toFixed(2)}°)</div>
          <div class="info-row"><span class="label"${_glossAttr('altitude')}>${_t('star.altitude')}</span><span class="value">${obs.alt.toFixed(1)}° (${visTag})</span></div>
          <div class="info-row"><span class="label"${_glossAttr('azimuth')}>${_t('star.azimuth')}</span><span class="value">${obs.az.toFixed(1)}° (${GeoUtils.compassDir(obs.az)})</span></div>
          ${riseSetLines}
        </div>`;
    }

    const nsLabel = subLat >= 0 ? 'N' : 'S';
    const ewLabel = subLon >= 0 ? 'E' : 'W';

    // HYG always; Stellarium only under zh, where the Chinese star names come from it.
    const credits = GeoUtils.cardCredits([
      { name: 'HYG Database', url: 'https://github.com/astronexus/HYG-Database' },
      typeof I18n !== 'undefined' && I18n.isZh() ? { name: 'Stellarium', url: 'https://stellarium.org/' } : null,
      typeof I18n !== 'undefined' && I18n.isZh()
        ? { name: 'Guanjin0562', url: 'https://github.com/Guanjin0562/stellarium/tree/chinese-skyculture-enhancement' }
        : null,
    ]);

    return `
      <div class="star-panel">
        <h2 class="star-name">${primary}${subtitle}</h2>
        ${meaning ? `<div class="star-meaning">${meaning}</div>` : ''}
        ${ids.length ? `<div class="star-ids">${ids.join(' · ')}</div>` : ''}
        <div class="star-scroll">
        <div class="info-block">
          <div class="info-block-title">${_t('sky.object_data')}</div>
          <div class="info-row"><span class="label"${_glossAttr('ra')}>${_t('star.ra')}</span><span class="value">${GeoUtils.fmtRA(star.ra)}</span></div>
          <div class="info-row"><span class="label"${_glossAttr('dec')}>${_t('star.dec')}</span><span class="value">${GeoUtils.fmtDec(star.dec)}</span></div>
          <div class="info-row"><span class="label"${_glossAttr('magnitude')}>${_t('star.magnitude')}</span><span class="value">${star.mag.toFixed(2)}</span></div>
          ${star.sp ? `<div class="info-row"><span class="label"${_glossAttr('spectral_type')}>${_t('star.spectral_type')}</span><span class="value"${Spectral.tipAttr(star.sp)}>${star.sp}</span></div>` : ''}
          ${Number.isFinite(star.ci) ? `<div class="info-row"><span class="label"${_glossAttr('color_index')}>B−V</span><span class="value">${star.ci.toFixed(3)}  ≈ ${Math.round(bvToTeff(star.ci))} K</span></div>` : ''}
          ${distLine}
          ${absMagLine}
        </div>
        <div class="info-block">
          <div class="info-block-title"${_glossAttr('substellar_point')}>${_t('star.substellar_point')}</div>
          <div class="info-row"><span class="label"${_glossAttr('latitude')}>${_t('star.latitude')}</span><span class="value">${GeoUtils.fmtDMS(subLat)} ${nsLabel}</span></div>
          <div class="info-row"><span class="label"${_glossAttr('longitude')}>${_t('star.longitude')}</span><span class="value">${GeoUtils.fmtDMS(subLon)} ${ewLabel}</span></div>
        </div>
        ${obsBlock}
        </div>
        ${credits}
      </div>`;
  }

  // ---- Initialisation ----

  async function init(map) {
    _map = map;
    _currentZoom = map.getZoom();
    ensurePanes();

    // The view the last update() was built for. zoomend rebuilds and records it, so the moveend
    // that Leaflet fires right after at the same view skips a second identical rebuild.
    let _lastSkyWrapsKey = '';

    // The star-label set depends on the zoom-adaptive magnitude cutoff; zoomend re-runs update().
    // Star visibility is left to update(): it attaches for the painted cutoff while a zoom-out
    // fade is still drawing the dimmer stars.
    map.on('zoomend', () => {
      _currentZoom = map.getZoom();
      GeoUtils.settling(() => {
        applyLineOpacity();
        applyBoundsOpacity();
        if (_mode !== 'off') {
          applyStarScale(_currentZoom);
          applyZoomVisibility();
          if (typeof TimeState !== 'undefined') {
            update(TimeState.current || new Date());
            _lastSkyWrapsKey = GeoUtils.viewportRebuildKey(map);
          }
        }
      });
    });

    // A pane offset is not scaled by the zoom animation, so a drifted view rebuilds before it.
    map.on('zoomstart', () => {
      if (_drift && _drift.offset() !== 0 && typeof TimeState !== 'undefined') update(TimeState.current);
    });
    map.on('moveend', () => {
      if (_mode !== 'off' && typeof TimeState !== 'undefined') {
        const _wk = GeoUtils.viewportRebuildKey(map);

        // A drifted build covers less of the pan than the bucket allows; covers() says when.
        if (_wk === _lastSkyWrapsKey && (!_drift || _drift.offset() === 0 || _drift.covers())) return;
        _lastSkyWrapsKey = _wk;
        GeoUtils.settling(() => update(TimeState.current || new Date()));
      }
    });
    await loadCore();

    // setMode may run before loadCore finishes, while the star data is still empty; build now.
    if (_mode !== 'off' && _starMarkers.length === 0 && _stars.length > 0) {
      buildStars();
      buildDSOs();
      if (!_dsoCanvas) _dsoCanvas = _createDsoCanvas();
      if (!_map.hasLayer(_starsLayer)) _map.addLayer(_starsLayer);

      // Entries are built at zS=1: scale to the current zoom BEFORE applying visibility.
      applyStarScale(_currentZoom);
      applyStarVisibility(magCutoffForStarMarkers(_currentZoom));
      update(TimeState && TimeState.current ? TimeState.current : new Date());
      applyZoomVisibility();
    }

    // Labels created before loadCore finished used an empty dictionary; flush and rebuild them.
    {
      function flushInit(cache, lg) {
        if (!lg) return;
        for (const [, copies] of cache) for (const m of copies) lg.removeLayer(m);
        cache.clear();
      }
      flushInit(_iauNameCache, _iauNames);
      flushInit(_cnNameCache, _cnNames);
      flushInit(_iauStarLabelCache, _iauStarLabels);
      flushInit(_cnStarLabelCache, _cnStarLabels);
      if (_mode !== 'off') {
        update(TimeState && TimeState.current ? TimeState.current : new Date());
      }
    }
    if (typeof I18n !== 'undefined') {
      I18n.subscribe((loc) => {
        loadLocale(loc).then(() => {
          // Flush, never patch textContent: off-screen markers have no element (getElement → null).
          function flushCache(cache, lg) {
            for (const [, copies] of cache) for (const m of copies) lg.removeLayer(m);
            cache.clear();
          }
          if (_iauNames) flushCache(_iauNameCache, _iauNames);
          if (_cnNames) flushCache(_cnNameCache, _cnNames);
          if (_iauStarLabels) flushCache(_iauStarLabelCache, _iauStarLabels);
          if (_cnStarLabels) flushCache(_cnStarLabelCache, _cnStarLabels);

          if (_mode !== 'off') {
            update(typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date());
          }

          if (_starPopupStar && _starPopup && _map && _map.hasLayer(_starPopup)) {
            _starPopup.setContent(renderStarCardHTML(_starPopupStar));
          }

          if (_dsoPopupData && _dsoPopup && _map && _map.hasLayer(_dsoPopup)) {
            showDSOPopup(_dsoPopupData.dso, _dsoPopupData.latlng);
          }

          if (_constPopupRef && _constPopup && _map && _map.hasLayer(_constPopup)) {
            const ref = _constPopupRef;
            _constPopupRef = null; // bypass toggle-close
            showConstellationPopup(ref.kind, ref.id, ref.latlng);
          }
        });
      });
    }

    // The open star popup's altitude, azimuth and rise/set depend on time; renderStarCardHTML
    // defaults to TimeState.current. Content-only: the popup stays anchored at the click point.
    if (typeof TimeState !== 'undefined') {
      TimeState.subscribe(() => {
        if (_starPopupStar && _starPopup && _map && _map.hasLayer(_starPopup)) {
          _starPopup.setContent(renderStarCardHTML(_starPopupStar));
        }
      });
    }

    // Parse IAU and CN data during idle time so the first stars → iau switch does not block on
    // fetch and parse. Data only: the line DOM stays viewport-built.
    _scheduleWarmPreload();
    return true;
  }

  let _warmScheduled = false;
  function _scheduleWarmPreload() {
    if (_warmScheduled) return;
    _warmScheduled = true;
    const run = async () => {
      try {
        await loadIau();
        if (!_iauSegKeys) _iauSegKeys = buildSegKeySet(_linesW);
      } catch (e) {}
      try {
        await loadCn();
        if (!_cnSegKeys) _cnSegKeys = buildSegKeySet(_linesC);
      } catch (e) {}
    };
    if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 4000 });
    else setTimeout(run, 1200);
  }

  // ---- Globe View Access ----

  // Live sky state for the globe view. Directions in the line and border data are J2000 degrees.
  function globeSource() {
    const cn = _mode === 'cn';
    return {
      mode: _starsLayer ? _mode : 'off',
      suppressed: _overlaysSuppressed,
      lines: cn ? _linesC : _linesW,
      bounds: _boundsW,
      cutoff: _lastCutoff,
      cutoffAt: magCutoffBetween,
      clickCutoff: _lastClickCutoff,
      starlight: _starlightTex ? { tex: _starlightTex, alpha: _starlightAlpha } : null,
      eachStar: (cb) => _starsLayer.options.iterEntries(cb),
      onStarClick: (entry, ev) => _starsLayer.options.onClick(entry, ev),
      onStarContextMenu: (entry, ev) => _starsLayer.options.onContextMenu(entry, ev),
    };
  }

  // The deep-sky objects the flat map is showing, with its symbols and actions, or null while that
  // layer is off.
  function globeDSOs() {
    if (!_dsoCanvas || !_map.hasLayer(_dsoCanvas) || !_dsoCanvas._drawGlyph) return null;
    const zoom = _map.getZoom();
    return {
      list: _dsos,
      label: _dsoLabel,
      labelMagMax: _dsoLabelMagMax(zoom),
      drawOpts: (d, trueR) => DsoRender.drawOpts(_map, d, zoom, trueR),
      drawGlyph: (ctx, type, x, y, opts, col) => _dsoCanvas._drawGlyph(ctx, type, x, y, opts, col),
      onClick: (d, ev) => _dsoCanvas.options.onClick(d, ev),
      onContextMenu: (d, ev) => _dsoCanvas.options.onContextMenu(d, ev),
    };
  }

  let _globeLabels = { key: '', dicts: null, list: [] };

  // Names for the globe view at a map zoom, most important first: figure names by rank, then stars
  // by brightness. The caller resolves collisions on screen.
  function globeLabels(zoom) {
    if (_overlaysSuppressed || _mode === 'off') return [];

    // Star names come from this module's own dictionaries, which arrive after the locale changes.
    const dicts = I18N.dicts;
    const key = [_mode, zoom, _isDayMode(), _loaded.iau, _loaded.cn, _stars.length].join('|');
    if (_globeLabels.key === key && _globeLabels.dicts === dicts) return _globeLabels.list;
    const list = [];
    const names = _mode === 'iau' ? _namesW : _mode === 'cn' ? _namesC : null;
    for (const id of Object.keys(names || {})) {
      const meta = names[id];
      const rank = meta.rank || 1;
      if (!meta.display || (rank >= 3 && zoom < 5) || (_mode === 'cn' && _xgSuppressed.has(id))) continue;
      const minor = rank < 3 ? '' : _mode === 'iau' ? ' sky-label-iau-dim' : ' sky-label-cn-minor';
      list.push({
        id: 'n' + id,
        key: id,
        kind: 'name',
        ra: meta.display[0],
        dec: meta.display[1],
        text: _mode === 'iau' ? tConst(id) : tXingguan(id),
        cls: 'sky-label sky-label-' + _mode + minor,
        gap: 0,
        rank,
      });
    }
    list.sort((a, b) => a.rank - b.rank);

    const cutoff = magCutoffForStarLabels(zoom);
    const cjk = typeof I18n !== 'undefined' && I18n.isZhOrJa();
    const scale = Lum.zoomScale(zoom);
    for (const s of _stars) {
      if (s.mag > cutoff) break; // sorted brightest first
      const proper = (cjk && tStarChinese(s)) || s.proper;
      const text = _mode === 'stars' ? proper : _mode === 'iau' ? tStarBayer(s) : tStarCnLabel(s);
      if (!text) continue;
      const r = Lum.spriteRadii(s.mag, scale);
      list.push({
        id: 's' + s.id,
        kind: 'star',
        ra: s.ra,
        dec: s.dec,
        text,
        cls: 'sky-label sky-label-star sky-label-star-' + _mode,
        gap: Math.max(r.glow, r.core) + 4,
      });
    }
    _globeLabels = { key, dicts, list };
    return list;
  }

  return {
    init,
    globeSource,
    globeLabels,
    globeDSOs,
    setMode,
    cycleMode,
    cycleOrder,
    getMode: () => _mode,
    // The parsed tier-0 catalog (data/sky/stars.json), empty until init has loaded it. Shared
    // read-only so other modules skip a second download and parse of the same file.
    getStars: () => _stars,
    // Zoom-adaptive naked-eye magnitude cutoff.
    starMagCutoff: () => magCutoffForStarMarkers(_currentZoom != null ? _currentZoom : _map && _map.getZoom()),
    update,
    // Time-change entry: translates the star-fixed DOM layers, or rebuilds when out of reach.
    step,
    refreshDayMode,
    onStarClick: (cb) => {
      _starClickCb = cb;
    },
    setLocale: async (locale) => {
      await loadLocale(locale);

      function flushCache(cache, lg) {
        for (const [, copies] of cache) for (const m of copies) lg.removeLayer(m);
        cache.clear();
      }
      if (_iauNames) flushCache(_iauNameCache, _iauNames);
      if (_cnNames) flushCache(_cnNameCache, _cnNames);
      if (_iauStarLabels) flushCache(_iauStarLabelCache, _iauStarLabels);
      if (_cnStarLabels) flushCache(_cnStarLabelCache, _cnStarLabels);
      if (_starsStarLabels) flushCache(_starsStarLabelCache, _starsStarLabels);
      if (_mode !== 'off') {
        update(typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date());
      }
    },
    renderStarPanel,
    starDisplayName,
    tStar,
    tConst,
    tXingguan,
    showStarPopup,
    showDSOPopup,
    showConstellationPopup,
    // Recompute every entry's cached _tint/_glowTint, then drop the sprite cache (its keys derive
    // from the tint hexes) and redraw.
    setChromaScale: function (core, glow) {
      if (core !== undefined) Lum.params.chromaScale = core;
      if (glow !== undefined) Lum.params.glowChromaScale = glow;
      const gcs = Lum.params.glowChromaScale !== undefined ? Lum.params.glowChromaScale : 1.0;
      const visit = (e) => {
        if (!e || !e.star) return;
        e._tint = starTint(e.star);
        e._glowTint = starTint(e.star, gcs);
      };
      for (const e of _starMarkers) visit(e);
      forEachAttachedTileEntry(visit);
      if (_starsLayer && typeof _starsLayer.rebuildSpriteCache === 'function') {
        _starsLayer.rebuildSpriteCache();
      } else if (_starsLayer && typeof _starsLayer.redraw === 'function') {
        _starsLayer.redraw();
      }
    },
    // Only the sprite cache depends on this; entry tints are unchanged.
    setGlareAlphaPeak: function (v) {
      Lum.params.glareAlphaPeak = v;
      if (_starsLayer && typeof _starsLayer.rebuildSpriteCache === 'function') {
        _starsLayer.rebuildSpriteCache();
      }
    },

    // Layer-conflict API: hide or restore the constellation overlays without changing _mode.
    suppressOverlays: function () {
      _overlaysSuppressed = true;

      // MUST use rules separate from the animation hide rules: setMode removes those.
      if (!_conflictIauHideStyle) {
        _conflictIauHideStyle = document.createElement('style');
        _conflictIauHideStyle.textContent = '.sky-line-iau, .sky-line-iau-shadow { opacity: 0 !important; }';
        document.head.appendChild(_conflictIauHideStyle);
      }
      if (!_conflictCnHideStyle) {
        _conflictCnHideStyle = document.createElement('style');
        _conflictCnHideStyle.textContent = '.sky-line-cn, .sky-line-cn-shadow { opacity: 0 !important; }';
        document.head.appendChild(_conflictCnHideStyle);
      }

      if (_iauBounds && _map && _map.hasLayer(_iauBounds)) _map.removeLayer(_iauBounds);
      if (_iauNames && _map && _map.hasLayer(_iauNames)) _map.removeLayer(_iauNames);
      if (_iauStarLabels && _map && _map.hasLayer(_iauStarLabels)) _map.removeLayer(_iauStarLabels);
      if (_cnNames && _map && _map.hasLayer(_cnNames)) _map.removeLayer(_cnNames);
      if (_cnStarLabels && _map && _map.hasLayer(_cnStarLabels)) _map.removeLayer(_cnStarLabels);
      if (_starsStarLabels && _map && _map.hasLayer(_starsStarLabels)) _map.removeLayer(_starsStarLabels);
    },

    restoreOverlays: function () {
      _overlaysSuppressed = false;

      if (_conflictIauHideStyle) {
        _conflictIauHideStyle.remove();
        _conflictIauHideStyle = null;
      }
      if (_conflictCnHideStyle) {
        _conflictCnHideStyle.remove();
        _conflictCnHideStyle = null;
      }
      if (!_map || _mode === 'off') return;
      if (_mode === 'iau') {
        if (_iauBounds && !_map.hasLayer(_iauBounds)) _map.addLayer(_iauBounds);
        if (_iauNames && !_map.hasLayer(_iauNames)) _map.addLayer(_iauNames);
        if (_iauStarLabels && !_map.hasLayer(_iauStarLabels)) _map.addLayer(_iauStarLabels);
      } else if (_mode === 'cn') {
        if (_cnNames && !_map.hasLayer(_cnNames)) _map.addLayer(_cnNames);
        if (_cnStarLabels && !_map.hasLayer(_cnStarLabels)) _map.addLayer(_cnStarLabels);
      } else if (_mode === 'stars') {
        if (_starsStarLabels && !_map.hasLayer(_starsStarLabels)) _map.addLayer(_starsStarLabels);
      }
      applyZoomVisibility();
    },
  };
})();
