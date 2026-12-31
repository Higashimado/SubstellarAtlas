/**
 * astro.js — Sun, Moon and planet event times and altitudes from Astronomy Engine.
 *
 * Observer-side altitudes are apparent (refraction 'normal'), and rise/set use the −0.833°
 * apparent-limb horizon, matching js/observer.js.
 */

// Sgr A* coordinates (J2000): RA = 17h45m40s, Dec = -29.0078°
const SGR_A_RA = 17 + 45 / 60 + 40 / 3600; // hours, J2000
const SGR_A_DEC = -29.0078; // degrees, J2000

// Observer's local-mean-time midnight (longitude-based, not the app timezone).
// MUST equal observerMidnightMs in js/observer.js.
function _observerMidnight(lat, lng, date) {
  const lngOffsetMs = (lng / 15) * 3600000;
  const localMs = date.getTime() + lngOffsetMs;
  return new Date(Math.floor(localMs / 86400000) * 86400000 - lngOffsetMs);
}

// Rise/set with the apparent upper limb on the horizon (Sun centre ≈ −0.833°).
// direction: +1 rise, −1 set. Returns a Date or null (polar).
function _searchRiseSet(body, observer, direction, dateStart, limitDays = 1) {
  try {
    // A negative limitDays searches backward in time.
    const r = Astronomy.SearchRiseSet(body, observer, direction, dateStart, limitDays);
    return r && r.date ? r.date : null;
  } catch (_) {
    return null;
  }
}

// Sun crossing a fixed apparent altitude (twilight −6/−12/−18). Returns a Date
// or null (never reached: polar day/night).
function _searchSunAltitude(observer, direction, dateStart, altDeg) {
  try {
    const r = Astronomy.SearchAltitude(Astronomy.Body.Sun, observer, direction, dateStart, 1, altDeg);
    return r && r.date ? r.date : null;
  } catch (_) {
    return null;
  }
}

// Apparent (refraction-corrected) az/alt in degrees of an Astronomy.Body.
// Returns { az, alt } or null.
function bodyHorizontal(body, date, lat, lng) {
  try {
    const obs = new Astronomy.Observer(lat, lng, 0);
    const equ = Astronomy.Equator(body, date, obs, true, true);
    const hor = Astronomy.Horizon(date, obs, equ.ra, equ.dec, 'normal');
    return { az: hor.azimuth, alt: hor.altitude };
  } catch (_) {
    return null;
  }
}

// 8-point compass abbreviation for an azimuth, built from the localized cardinal letters.
function azCompass(az) {
  const _t = typeof I18n !== 'undefined' ? I18n.t.bind(I18n) : (k) => k;
  const N = _t('rays.cardinal.n'),
    E = _t('rays.cardinal.e'),
    S = _t('rays.cardinal.s'),
    W = _t('rays.cardinal.w');
  const pts = [N, N + E, E, S + E, S, S + W, W, N + W];
  return pts[Math.round((((az % 360) + 360) % 360) / 45) % 8];
}

// Next interval at or after `date` with the Sun's altitude in [loAlt, hiAlt], not yet ended
// (golden hour [−4°, +6°], blue hour [−6°, −4°]). Returns {start, end} Dates, or null
// when the Sun never enters the band within horizonDays.
function _nextSolarBand(observer, date, loAlt, hiAlt, horizonDays = 2) {
  const Sun = Astronomy.Body.Sun;
  try {
    // Rising through hiAlt ends a morning window; setting through loAlt ends an evening one.
    const exitAscHi = Astronomy.SearchAltitude(Sun, observer, +1, date, horizonDays, hiAlt);
    const exitDescLo = Astronomy.SearchAltitude(Sun, observer, -1, date, horizonDays, loAlt);
    let end = null,
      morning = false;
    if (exitAscHi && exitDescLo) {
      morning = exitAscHi.date.getTime() <= exitDescLo.date.getTime();
      end = morning ? exitAscHi.date : exitDescLo.date;
    } else if (exitAscHi) {
      end = exitAscHi.date;
      morning = true;
    } else if (exitDescLo) {
      end = exitDescLo.date;
      morning = false;
    }
    if (!end) return null;

    // Search backward from `end` (negative limitDays) so an in-progress window keeps a past start.
    const entry = morning
      ? Astronomy.SearchAltitude(Sun, observer, +1, end, -horizonDays, loAlt)
      : Astronomy.SearchAltitude(Sun, observer, -1, end, -horizonDays, hiAlt);
    if (!entry || !entry.date) return null;
    return { start: entry.date, end };
  } catch (_) {
    return null;
  }
}

// Moon's illuminated fraction (0..1). Returns 0 on failure.
function moonIlluminationFraction(date) {
  try {
    return Astronomy.Illumination(Astronomy.Body.Moon, date).phase_fraction;
  } catch (_) {
    return 0;
  }
}

// The Moon's phase at an instant, from the true instants of the principal phases. Within 12 h of
// one, `key` is that phase and `quarter` its index (0 new … 3 last); between two, `key` is the
// intermediate phase. `days` counts from the last principal phase, `age` from the last new moon.
let _quarters = null; // { from, to, list: [{ q, ms }] } around the instant last asked

function moonPhaseAt(date) {
  const ms = date.getTime();
  const DAY = 86400000;
  if (!_quarters || ms < _quarters.from || ms > _quarters.to) {
    const list = [];
    let mq = Astronomy.SearchMoonQuarter(new Date(ms - 38 * DAY));
    while (mq.time.date.getTime() < ms + 10 * DAY) {
      list.push({ q: mq.quarter, ms: mq.time.date.getTime() });
      mq = Astronomy.NextMoonQuarter(mq);
    }
    _quarters = { from: ms - DAY, to: ms + DAY, list };
  }
  const list = _quarters.list;
  let i = 0;
  while (i + 1 < list.length && list[i + 1].ms <= ms) i++;
  const prev = list[i];
  const near = list[i + 1] && list[i + 1].ms - ms < ms - prev.ms ? list[i + 1] : prev;
  const lastNew = list.filter((e) => e.q === 0 && e.ms <= ms).pop();
  const age = (ms - lastNew.ms) / DAY;
  const names = ['new', 'first_quarter', 'full', 'last_quarter'];
  if (Math.abs(ms - near.ms) <= DAY / 2) return { key: names[near.q], quarter: near.q, days: 0, age };
  const between = ['waxing_crescent', 'waxing_gibbous', 'waning_gibbous', 'waning_crescent'];
  return { key: between[prev.q], quarter: prev.q, days: Math.round((ms - prev.ms) / DAY), age };
}

// Upper transit (meridian crossing, hour angle 0) of any body. Returns
// { time, alt } (alt = apparent altitude at transit, deg) or null.
function getBodyTransit(body, lat, lng, date) {
  if (typeof Astronomy === 'undefined' || !Astronomy.SearchHourAngle) return null;
  try {
    const observer = new Astronomy.Observer(lat, lng, 0);
    const t = Astronomy.MakeTime(date);
    const evt = Astronomy.SearchHourAngle(body, observer, 0, t, +1);
    if (!evt || !evt.time) return null;
    return { time: evt.time.date, alt: evt.hor ? evt.hor.altitude : NaN };
  } catch (_) {
    return null;
  }
}

// The Moon's upper-transit time only.
function getMoonTransit(lat, lng, date) {
  const tr = getBodyTransit(Astronomy.Body.Moon, lat, lng, date);
  return tr ? tr.time : null;
}

// Apparent (refraction 'normal') altitude in degrees of a body for a built observer.
function getBodyAltNow(body, observer, date) {
  try {
    const t = Astronomy.MakeTime(date);
    const equ = Astronomy.Equator(body, t, observer, true, true);
    return Astronomy.Horizon(t, observer, equ.ra, equ.dec, 'normal').altitude;
  } catch (_) {
    return NaN;
  }
}

// Same as getBodyAltNow, with the caller supplying the AstroTime so one MakeTime serves all bodies.
function _bodyAltAt(body, observer, astroTime) {
  try {
    const equ = Astronomy.Equator(body, astroTime, observer, true, true);
    return Astronomy.Horizon(astroTime, observer, equ.ra, equ.dec, 'normal').altitude;
  } catch (_) {
    return NaN;
  }
}

const _ALMANAC_FLOOR_DEG = 0; // minimum altitude to count as "observable"
const _ALMANAC_DARK_DEG = -6; // sun must be below civil dusk for planets
const _OUTER_QUAD_DEG = 90; // outer planet "well placed" = elongation ≥ 90°
const _INNER_GE_FRAC = 0.7; // inner planet "well placed" fraction of max elongation

// Longest span on the observer's solar day with the planet above the horizon and the Sun below
// civil dusk. Grid: [{ ms, astroTime, sunAlt }], solar noon to next solar noon in 15-min steps.
// Returns { window:{start,end}|null, peakAlt, reason }.
function _planetObserveWindow(body, observer, grid) {
  const alt = grid.map((g) => _bodyAltAt(body, observer, g.astroTime));

  // Anchor BOTH searches at the grid's noon start: the dark interval is this evening's dusk
  // through the NEXT morning's dawn. Anchoring at midnight resolves dawn to the same morning.
  const searchAnchor = new Date(grid[0].ms);
  const dusk = _searchSunAltitude(observer, -1, searchAnchor, _ALMANAC_DARK_DEG);
  const dawn = _searchSunAltitude(observer, +1, searchAnchor, _ALMANAC_DARK_DEG);
  const duskMs = dusk ? dusk.getTime() : null;
  const dawnMs = dawn ? dawn.getTime() : null;

  // No dark sky today (polar summer / midnight sun).
  const hasDark = duskMs !== null || dawnMs !== null || grid.some((g) => g.sunAlt < _ALMANAC_DARK_DEG);
  if (!hasDark) {
    const everUp = alt.some((a) => a > _ALMANAC_FLOOR_DEG);
    return { window: null, peakAlt: NaN, reason: everUp ? 'no_dark' : 'below_horizon' };
  }

  // Without a crossing (polar night) the whole grid is dark.
  const darkStartMs = duskMs !== null ? duskMs : grid[0].ms;
  const darkEndMs = dawnMs !== null ? dawnMs : grid[grid.length - 1].ms;

  // Refines a grid bracket to 1 min. rising=true: first minute in [msA, msB] above the floor;
  // rising=false: last such minute.
  function findCrossing(msA, msB, rising) {
    let result = rising ? msB : msA;
    for (let ms = msA; ms <= msB; ms += 60000) {
      const a = _bodyAltAt(body, observer, Astronomy.MakeTime(new Date(ms)));
      if (rising && a > _ALMANAC_FLOOR_DEG) {
        result = ms;
        break;
      }
      if (!rising && a > _ALMANAC_FLOOR_DEG) result = ms;
    }
    return result;
  }

  const rises = [],
    sets = [];
  for (let i = 1; i < grid.length; i++) {
    const wasUp = alt[i - 1] > _ALMANAC_FLOOR_DEG;
    const isUp = alt[i] > _ALMANAC_FLOOR_DEG;
    if (!wasUp && isUp) rises.push(findCrossing(grid[i - 1].ms, grid[i].ms, true));
    if (wasUp && !isUp) sets.push(findCrossing(grid[i - 1].ms, grid[i].ms, false));
  }

  // Boundary anchors for a body already up at grid start or still up at its end.
  if (alt[0] > _ALMANAC_FLOOR_DEG) rises.unshift(grid[0].ms);
  if (alt[grid.length - 1] > _ALMANAC_FLOOR_DEG) sets.push(grid[grid.length - 1].ms);

  const intervals = [];
  for (let i = 0; i < Math.min(rises.length, sets.length); i++) {
    if (rises[i] < sets[i]) intervals.push({ rMs: rises[i], sMs: sets[i] });
  }

  let bestWindow = null,
    bestLen = 0;
  for (const iv of intervals) {
    const winStart = Math.max(iv.rMs, darkStartMs);
    const winEnd = Math.min(iv.sMs, darkEndMs);
    if (winEnd > winStart && winEnd - winStart > bestLen) {
      bestLen = winEnd - winStart;
      bestWindow = { start: new Date(winStart), end: new Date(winEnd) };
    }
  }

  if (!bestWindow) {
    const everUp = alt.some((a) => a > _ALMANAC_FLOOR_DEG);
    const reason = !everUp ? 'below_horizon' : 'daylight_only';
    return { window: null, peakAlt: NaN, reason };
  }

  let peakAlt = -Infinity;
  for (let ms = bestWindow.start.getTime(); ms <= bestWindow.end.getTime(); ms += 60000) {
    const a = _bodyAltAt(body, observer, Astronomy.MakeTime(new Date(ms)));
    if (a > peakAlt) peakAlt = a;
  }

  return { window: bestWindow, peakAlt, reason: null };
}

// Greatest elongation (deg) of an inner planet nearest in time to `date`.
// SearchMaxElongation returns only the next one, so the preceding one is searched from date−back.
// Cached per body and UTC day: playback calls this every frame.
const _maxElongCache = new Map();

function _nearestMaxElong(body, date) {
  const day = Math.floor(date.getTime() / 86400000);
  const hit = _maxElongCache.get(body);
  if (hit && hit.day === day) return hit.value;
  const back = body === Astronomy.Body.Mercury ? 90 : 300; // days, > inter-GE gap
  let value = NaN;
  try {
    const next = Astronomy.SearchMaxElongation(body, date);
    const prev = Astronomy.SearchMaxElongation(body, new Date(date.getTime() - back * 86400000));
    const dn = Math.abs(next.time.date - date),
      dp = Math.abs(prev.time.date - date);
    value = (dp <= dn ? prev : next).elongation;
  } catch (_) {
    value = NaN;
  }
  _maxElongCache.set(body, { day, value });
  return value;
}

// Whether the body is well placed now (drives the gold row highlight). Moon: always.
// Outer planets: elongation ≥ 90°. Inner planets: elongation ≥ 0.7× the nearest max elongation.
function _wellPlaced(body, date) {
  if (body === Astronomy.Body.Moon) return true;
  const elong = Astronomy.AngleFromSun(body, date);
  if (body === Astronomy.Body.Mercury || body === Astronomy.Body.Venus) {
    const ge = _nearestMaxElong(body, date);
    return Number.isFinite(ge) && elong >= _INNER_GE_FRAC * ge;
  }
  return elong >= _OUTER_QUAD_DEG;
}

// The Sun-altitude grid and the planet windows cover the observer's whole solar day, so every
// time step inside one night reuses them. Only the latest night is kept.
let _almanacKey = null;
let _almanacGrid = null;
const _planetWindows = new Map();

// Observe window, visual magnitude and in-window peak altitude for each Planets.CONFIGS body.
// The Moon's window is its full [moonrise, moonset] span with no Sun constraint; planets need
// a dark sky. `highlight` requires both a window and _wellPlaced.
function getBodyAlmanac(lat, lng, date) {
  if (typeof Planets === 'undefined' || !Planets.CONFIGS) return [];
  const observer = new Astronomy.Observer(lat, lng, 0);
  const dayStart = _observerMidnight(lat, lng, date);

  // Solar-noon-anchored 15-min grid; the Sun altitude is computed once for all planets.
  const noonMs = dayStart.getTime() + 12 * 3600000;
  const key = lat + ',' + lng + ',' + noonMs;
  if (key !== _almanacKey) {
    const fresh = [];
    for (let i = 0; i <= 96; i++) {
      const ms = noonMs + i * 15 * 60000;
      const astroTime = Astronomy.MakeTime(new Date(ms));
      fresh.push({ ms, astroTime, sunAlt: _bodyAltAt(Astronomy.Body.Sun, observer, astroTime) });
    }
    _almanacKey = key;
    _almanacGrid = fresh;
    _planetWindows.clear();
  }
  const grid = _almanacGrid;

  return Planets.CONFIGS.map((cfg) => {
    let mag = NaN;
    try {
      mag = Astronomy.Illumination(cfg.body, date).mag;
    } catch (_) {}

    let window = null,
      peakAlt = NaN,
      reason = null;
    if (cfg.body === Astronomy.Body.Moon) {
      // The up-interval containing, or next following, `date`. Classify up/down by rise/set
      // event order: the limb rises (−0.833°) before the centre crosses zero.
      const lastRise = _searchRiseSet(cfg.body, observer, +1, date, -1.5);
      const lastSet = _searchRiseSet(cfg.body, observer, -1, date, -1.5);
      const upNow = !!lastRise && (!lastSet || lastRise > lastSet);
      let rise, set;
      if (upNow) {
        rise = lastRise; // already found above
        set = _searchRiseSet(cfg.body, observer, -1, date, +1.5); // next set after now
      } else {
        rise = _searchRiseSet(cfg.body, observer, +1, date, +1.5); // next rise
        set = rise ? _searchRiseSet(cfg.body, observer, -1, rise, +1.5) : null;
      }
      if (rise && set) {
        window = { start: rise, end: set };
        const tr = getBodyTransit(cfg.body, lat, lng, rise); // culmination in this interval
        peakAlt = tr ? tr.alt : NaN;
      } else {
        // No rise+set pair: circumpolar or never rises, told apart by peak altitude on the grid.
        let mx = -Infinity;
        for (const g of grid) {
          const a = _bodyAltAt(cfg.body, observer, g.astroTime);
          if (a > mx) mx = a;
        }
        reason = mx <= 0 ? 'moon_always_down' : 'moon_always_up';
      }
    } else {
      let w = _planetWindows.get(cfg.body);
      if (!w) {
        w = _planetObserveWindow(cfg.body, observer, grid);
        _planetWindows.set(cfg.body, w);
      }
      window = w.window;
      peakAlt = w.peakAlt;
      reason = w.reason || null;
    }

    const diam =
      typeof Planets !== 'undefined' && Planets.bodyAngularDiamArcsec
        ? Planets.bodyAngularDiamArcsec(cfg.body, cfg.id, date)
        : NaN;

    return {
      id: cfg.id,
      name: cfg.name,
      symbol: cfg.symbol,
      window,
      peakAlt,
      mag,
      diam, // arcseconds; Saturn without rings
      reason, // null when a window exists
      hasWindow: !!window,
      highlight: !!window && _wellPlaced(cfg.body, date),
    };
  });
}

function getSunMoonInfo(lat, lng, date) {
  const observer = new Astronomy.Observer(lat, lng, 0);
  const dayStart = _observerMidnight(lat, lng, date);

  const Sun = Astronomy.Body.Sun;
  const Moon = Astronomy.Body.Moon;

  // Phase 0=new, .25=first quarter, .5=full, .75=last quarter.
  let illumFraction = NaN,
    phase01 = NaN;
  try {
    illumFraction = Astronomy.Illumination(Moon, date).phase_fraction;
  } catch (_) {}
  try {
    phase01 = Astronomy.MoonPhase(date) / 360;
  } catch (_) {}

  // Sun altitude at upper and lower culmination, to classify a missing twilight time as
  // polar day / white night or polar night.
  let sunMaxAlt = NaN,
    sunMinAlt = NaN;
  try {
    const up = Astronomy.SearchHourAngle(Sun, observer, 0, Astronomy.MakeTime(dayStart), +1);
    if (up && up.hor) sunMaxAlt = up.hor.altitude;
  } catch (_) {}
  try {
    const lo = Astronomy.SearchHourAngle(Sun, observer, 12, Astronomy.MakeTime(dayStart), +1);
    if (lo && lo.hor) sunMinAlt = lo.hor.altitude;
  } catch (_) {}

  return {
    sunMaxAlt,
    sunMinAlt,
    sunrise: _searchRiseSet(Sun, observer, +1, dayStart),
    sunset: _searchRiseSet(Sun, observer, -1, dayStart),
    civilDawn: _searchSunAltitude(observer, +1, dayStart, -6),
    civilDusk: _searchSunAltitude(observer, -1, dayStart, -6),
    nauticalDawn: _searchSunAltitude(observer, +1, dayStart, -12),
    nauticalDusk: _searchSunAltitude(observer, -1, dayStart, -12),
    astroDawn: _searchSunAltitude(observer, +1, dayStart, -18),
    astroDusk: _searchSunAltitude(observer, -1, dayStart, -18),
    // Searched from `date`, not dayStart, to report the upcoming or active window.
    goldenHour: _nextSolarBand(observer, date, -4, 6),
    blueHour: _nextSolarBand(observer, date, -6, -4),
    moonrise: _searchRiseSet(Moon, observer, +1, dayStart),
    moonset: _searchRiseSet(Moon, observer, -1, dayStart),
    moonTransit: getMoonTransit(lat, lng, date),
    moonPhase: phase01,
    moonIllumination: illumFraction,
  };
}

// Optical libration of the Moon (elat/elon in degrees, distance in km), or null.
function getMoonLibration(date) {
  if (typeof Astronomy === 'undefined' || !Astronomy.Libration) return null;
  try {
    const lib = Astronomy.Libration(date);
    return { elat: lib.elat, elon: lib.elon, distKm: lib.dist_km };
  } catch (_) {
    return null;
  }
}

// The curve depends only on the observer and the solar day; only the latest night is kept.
let _galacticCurveKey = null;
let _galacticCurve = null;

// Apparent Sgr A*, Sun and Moon altitudes every 15 min (97 points) from the observer's solar
// noon. Anchor on the observer's noon, never the browser's, so the night stays centred.
function getGalacticCoreCurve(lat, lng, date) {
  const startMs = _observerMidnight(lat, lng, date).getTime() + 12 * 3600000; // solar noon
  const key = lat + ',' + lng + ',' + startMs;
  if (key === _galacticCurveKey) return _galacticCurve;

  const points = [];
  const observer = new Astronomy.Observer(lat, lng, 0);
  const [coreRa, coreDec] = GeoUtils.ofDate(SGR_A_RA * 15, SGR_A_DEC, GeoUtils.skyFrame(date));

  for (let i = 0; i <= 96; i++) {
    const t = new Date(startMs + i * 15 * 60000);

    let altitude = NaN;
    try {
      const astroTime = Astronomy.MakeTime(t);
      const hor = Astronomy.Horizon(astroTime, observer, coreRa / 15, coreDec, 'normal');
      altitude = hor.altitude;
    } catch (e) {
      altitude = NaN;
    }

    let sunAlt = NaN,
      moonAlt = NaN;
    try {
      const astroTime = Astronomy.MakeTime(t);
      const sEqu = Astronomy.Equator(Astronomy.Body.Sun, astroTime, observer, true, true);
      const mEqu = Astronomy.Equator(Astronomy.Body.Moon, astroTime, observer, true, true);
      sunAlt = Astronomy.Horizon(astroTime, observer, sEqu.ra, sEqu.dec, 'normal').altitude;
      moonAlt = Astronomy.Horizon(astroTime, observer, mEqu.ra, mEqu.dec, 'normal').altitude;
    } catch (e) {
      /* leave NaN */
    }

    points.push({ time: t, altitude, sunAlt, moonAlt });
  }

  _galacticCurveKey = key;
  _galacticCurve = points;
  return points;
}

// getGalacticCoreCurve plus the transit and best-viewing window (Sun below −18°, Sgr A*
// above 10°, and the Moon below the horizon or illuminated fraction < 0.3).
function getGalacticCoreSummary(lat, lng, date) {
  const points = getGalacticCoreCurve(lat, lng, date);
  const moonIllum = moonIlluminationFraction(points[0] ? points[0].time : date);

  let transit = null;
  for (const p of points) {
    if (isNaN(p.altitude)) continue;
    if (!transit || p.altitude > transit.alt) transit = { time: p.time, alt: p.altitude };
  }

  let windowStart = null;
  let windowEnd = null;
  for (const p of points) {
    const goodMoon = p.moonAlt < 0 || moonIllum < 0.3;
    if (p.sunAlt < -18 && !isNaN(p.altitude) && p.altitude > 10 && goodMoon) {
      if (!windowStart) windowStart = p.time;
      windowEnd = p.time;
    }
  }

  return {
    points,
    transit,
    bestWindow: windowStart ? { start: windowStart, end: windowEnd } : null,
    moonIllum,
  };
}
