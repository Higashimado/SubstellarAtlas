/**
 * eclipse.js — real-time eclipse shadow, local circumstances and the event list.
 *
 * Solar shadow: Besselian footprint shared with the cached contact curves (js/bessel-runtime.js).
 * Lunar visibility: the hemisphere centered on the sub-lunar point (where the Moon is above the
 * horizon), independent of the night side.
 */

const Eclipse = (() => {
  const R_EARTH = 6371; // km, mean radius
  const R_MOON = 1737.4;
  const R_SUN = 695700;
  const AU = 1.495978707e8; // km

  let solarEvents = [];
  let lunarEvents = [];
  let besselPolys = {}; // event date → NASA Besselian polynomial
  let _loaded = false;
  let _callbacks = [];

  // Controller stashed by init(); openEvent drives the map and browse list through it.
  let _pub = null;

  // Viewport snapshot taken once per draw pass; addPolyline skips world-wrap copies outside it.
  // _curveViewport === null disables culling.
  let _map = null;
  let _curveViewport = null; // { west, east } in degrees, margin already applied

  // Zoom ceiling for the real-time shadow's densification: from Z_CAP up, the geometry is
  // identical, so redrawShadow may reuse it.
  const Z_CAP = 9;

  // Zoom a selected eclipse lands on. Fixed, so an event always opens on the same view.
  const SELECT_ZOOM = 3;

  // Longitude span of the current viewport, padded by marginDeg on each side.
  function viewportLngSpan(map, marginDeg) {
    const b = map.getBounds();
    return { west: b.getWest() - marginDeg, east: b.getEast() + marginDeg };
  }

  // Half-viewport margin, so vertices do not pop in at the screen edge between rebuilds.
  function curveMargin(map) {
    const b = map.getBounds();
    return (b.getEast() - b.getWest()) * 0.5;
  }

  // Integer-degree "west,east" key; an unchanged key lets moveend skip the rebuild.
  function curveWrapsKey(map) {
    const b = map.getBounds();
    return Math.round(b.getWest()) + ',' + Math.round(b.getEast());
  }

  function loadData(cb) {
    if (_loaded) {
      cb && cb();
      return;
    }
    _callbacks.push(cb);
    if (_callbacks.length > 1) return;
    Promise.all([
      fetch('data/eclipses/solar.json').then((r) => r.json()),
      fetch('data/eclipses/lunar.json').then((r) => r.json()),
      // Optional: events without a polynomial use the Astronomy Engine path.
      fetch('data/eclipses/bessel-poly.json')
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({})),
    ])
      .then(([s, l, bp]) => {
        solarEvents = s;
        lunarEvents = l;
        besselPolys = bp || {};

        // Parsed once: findActiveSolar/findActiveLunar run on every TimeState tick.
        for (const e of solarEvents) {
          e._p1Ms = Date.parse(e.p1);
          e._p4Ms = Date.parse(e.p4);
        }
        for (const e of lunarEvents) {
          const t = e.times || {};
          e._p1Ms = t.p1 ? Date.parse(t.p1) : NaN;
          e._p4Ms = t.p4 ? Date.parse(t.p4) : NaN;
        }
        _loaded = true;
        _callbacks.forEach((fn) => fn && fn());
        _callbacks = [];
      })
      .catch((err) => {
        // Still answer every waiter with the empty catalogs; a dropped callback leaves its caller
        // pending for the whole session.
        // _loaded stays false, so the next loadData call retries the download.
        console.warn('[Eclipse] data load failed:', err);
        const cbs = _callbacks;
        _callbacks = [];
        cbs.forEach((fn) => fn && fn());
      });
  }

  // ---- Solar Shadow Geometry ----

  // Returns { b (Besselian elements), sub, isTotal }. sub is null when the shadow axis misses
  // Earth (partial eclipses, and the partial phases of total/annular ones).
  function computeSolarShadow(date, event) {
    const poly = event && besselPolys[event.date];
    const b = poly ? BesselRT.evalBessel(poly, date) : BesselRT.coreBesselAE(Astronomy, date);
    const sub = BesselRT.fundamentalToGeo(b.x, b.y, b);
    return { b, sub, isTotal: b.l2 < 0 };
  }

  // Spherical-Earth approximation of the umbra footprint; null when the axis misses Earth.
  function computeSolarShadowSphere(date) {
    const sun = Astronomy.GeoVector(Astronomy.Body.Sun, date, false);
    const moon = Astronomy.GeoMoon(date);
    const M = { x: moon.x * AU, y: moon.y * AU, z: moon.z * AU };
    const S = { x: sun.x * AU, y: sun.y * AU, z: sun.z * AU };

    // Umbra cone axis: ray from the Moon away from the Sun.
    const dx = M.x - S.x,
      dy = M.y - S.y,
      dz = M.z - S.z;
    const dlen = Math.hypot(dx, dy, dz);
    const ax = dx / dlen,
      ay = dy / dlen,
      az = dz / dlen;

    // Earth intersection: |M + λa|² = R_EARTH².
    const b = 2 * (M.x * ax + M.y * ay + M.z * az);
    const c = M.x * M.x + M.y * M.y + M.z * M.z - R_EARTH * R_EARTH;
    const disc = b * b - 4 * c;
    if (disc < 0) return null; // umbra has left Earth — render nothing
    const lam = (-b - Math.sqrt(disc)) / 2;
    if (lam < 0) return null;

    const P = { x: M.x + lam * ax, y: M.y + lam * ay, z: M.z + lam * az };

    // Sub-shadow lat/lng, corrected for Earth's sidereal rotation.
    const gast = Astronomy.SiderealTime(date) * 15;
    const lon0 = (Math.atan2(P.y, P.x) * 180) / Math.PI;
    const lat = (Math.asin(P.z / R_EARTH) * 180) / Math.PI;
    const lng = ((lon0 - gast + 540) % 360) - 180;

    // Cone half-angles (apparent angular radii seen from P).
    const dMP = Math.hypot(M.x - P.x, M.y - P.y, M.z - P.z);
    const dSP = Math.hypot(S.x - P.x, S.y - P.y, S.z - P.z);
    const moonAng = Math.atan(R_MOON / dMP);
    const sunAng = Math.atan(R_SUN / dSP);
    const isTotal = moonAng >= sunAng;

    // Incidence angle between the umbra axis and the surface normal at P.
    const cosI = Math.abs(ax * P.x + ay * P.y + az * P.z) / R_EARTH;
    const tilt = Math.max(cosI, 0.2); // clamp at limb

    const umbraR = (Math.abs(moonAng - sunAng) * dMP) / tilt;
    const penumbraR = ((moonAng + sunAng) * dMP) / tilt;

    return { lat, lng, umbraKm: umbraR, penumbraKm: penumbraR, isTotal };
  }

  function findActiveSolar(date) {
    const ms = date.getTime();
    for (const e of solarEvents) {
      if (ms >= e._p1Ms && ms <= e._p4Ms) return e; // NaN bounds compare false
    }
    return null;
  }

  function findActiveLunar(date) {
    const ms = date.getTime();
    for (const e of lunarEvents) {
      if (ms >= e._p1Ms && ms <= e._p4Ms) return e; // NaN bounds compare false
    }
    return null;
  }

  // Umbral redness for the moonlight veil tint, 0 (no umbral phase) to 1 (deepest red).
  // Total: 1 from U2 to U3, linear ramps over U1..U2 and U3..U4. Partial: triangular ramp
  // peaking at the umbral magnitude. Penumbral-only: 0.
  function lunarRedness(date) {
    // Lazy load: the first call starts the fetch and returns 0.
    if (!_loaded) {
      loadData();
      return 0;
    }
    const e = findActiveLunar(date);
    if (!e) return 0;
    const t = date.getTime();
    const T = e.times || {};
    const u1 = Date.parse(T.u1),
      u4 = Date.parse(T.u4);
    if (isNaN(u1) || isNaN(u4) || t < u1 || t > u4) return 0; // penumbral / outside umbra
    const u2 = Date.parse(T.u2),
      u3 = Date.parse(T.u3);
    if (!isNaN(u2) && !isNaN(u3)) {
      // Total: plateau at full red between U2 and U3, ramp on the partial wings.
      if (t >= u2 && t <= u3) return 1;
      if (t < u2) return (t - u1) / (u2 - u1);
      return (u4 - t) / (u4 - u3);
    }

    const peak = Date.parse(T.peak);
    const frac = t <= peak ? (t - u1) / (peak - u1) : (u4 - t) / (u4 - peak);
    const mag = Math.min(1, e.umbralMag || e.magnitude || 1);
    return Math.max(0, Math.min(1, frac)) * mag;
  }

  // The suffix naming a record's type in the i18n keys. An eclipse whose shadow axis misses the
  // Earth is total or annular all the same, under a name of its own.
  const typeKey = (ev) => (ev.nonCentral ? 'noncentral_' : '') + (ev.kind || '').toLowerCase();

  // Chronological merge of both catalogs, built on first access after data load.
  let _allSorted = null;
  function getAllSorted() {
    if (!_allSorted) {
      _allSorted = [
        ...solarEvents.map((e) => ({ ...e, _kind: 'solar', _peakMs: new Date(e.peak.time).getTime() })),
        ...lunarEvents.map((e) => ({ ...e, _kind: 'lunar', _peakMs: new Date(e.times.peak).getTime() })),
      ].sort((a, b) => a._peakMs - b._peakMs);
    }
    return _allSorted;
  }

  // List controller: a window over the sorted events, with the cursor at the first event at or
  // after `anchorMs` (default: the current TimeState).
  const INITIAL_BEFORE = 10;
  const INITIAL_AFTER = 10;
  const PAGE_SIZE = 20;
  const MAX_WINDOW = 60;

  function makeListController(anchorMs = TimeState.current.getTime()) {
    const all = getAllSorted();

    let cursor = 0;
    let start = 0;
    let end = 0;

    // No upcoming event leaves the cursor past the end.
    function seek(ms) {
      cursor = all.findIndex((e) => e._peakMs >= ms);
      if (cursor === -1) cursor = all.length;
    }

    function recenter() {
      start = Math.max(0, cursor - INITIAL_BEFORE);
      end = Math.min(all.length, cursor + INITIAL_AFTER);
    }

    seek(anchorMs);
    recenter();

    return {
      seek,
      recenter,

      // Whether the window holds the cursor; past the last event counts when that event is loaded.
      cursorLoaded: () => cursor >= start && (cursor < end || end === all.length),
      events: () => all.slice(start, end),
      total: () => all.length,
      cursorInWin: () => cursor - start,
      canLoadEarlier: () => start > 0,
      canLoadLater: () => end < all.length,
      loadEarlier(n = PAGE_SIZE) {
        start = Math.max(0, start - n);
      },
      loadLater(n = PAGE_SIZE) {
        end = Math.min(all.length, end + n);
      },
      windowSize: () => end - start,
      maxWindow: () => MAX_WINDOW,
      trimEarlier(n) {
        const t = Math.min(n, end - start);
        start += t;
        return t;
      },
      trimLater(n) {
        const t = Math.min(n, end - start);
        end -= t;
        return t;
      },
    };
  }

  // ---- Local Circumstances ----
  //
  // Location-specific solar geometry goes through BesselRT.localCircumstances, fed by the same
  // Besselian elements as computeSolarShadow.

  // Besselian elements at an instant: NASA polynomial when available, else Astronomy Engine.
  function _besselAt(event, date) {
    const poly = besselPolys[event.date];
    return poly ? BesselRT.evalBessel(poly, date) : BesselRT.coreBesselAE(Astronomy, date);
  }

  function _lcSolar(event, lat, lng, ms) {
    return BesselRT.localCircumstances(lat, lng, _besselAt(event, new Date(ms)));
  }

  // Apparent (refraction-corrected) solar altitude in degrees. The horizon gate uses this,
  // not the Besselian geometric zeta, so a horizon-clamped contact reads apparent 0°.
  function _sunAppAlt(lat, lng, ms) {
    const h = bodyHorizontal(Astronomy.Body.Sun, new Date(ms), lat, lng);
    return h && isFinite(h.alt) ? h.alt : -90;
  }

  // Disc-overlap tests on the raw Besselian quantities, not lc.phase: localCircumstances
  // returns 'below_horizon' with no class while zeta<0, even if the Sun is apparently up.
  function _inPartial(lc) {
    return lc.magnitude > 0;
  }

  function _inCentral(lc) {
    return lc.m < Math.abs(lc.L2p);
  }

  // Coarse magnitude sweep across [P1,P4]; tracks the maximum while the Sun is up.
  function _scanSolar(event, lat, lng, N) {
    const p1 = event._p1Ms,
      p4 = event._p4Ms;
    let maxEff = -1,
      peakMs = p1,
      anyUp = false;
    for (let i = 0; i <= N; i++) {
      const ms = p1 + ((p4 - p1) * i) / N;
      const lc = _lcSolar(event, lat, lng, ms);
      const up = _sunAppAlt(lat, lng, ms) >= 0;
      if (up) anyUp = true;
      const eff = up && lc.magnitude > 0 ? lc.magnitude : -1;
      if (eff > maxEff) {
        maxEff = eff;
        peakMs = ms;
      }
    }
    return { maxEff, peakMs, anyUp };
  }

  // Ternary-search refinement of the sun-up magnitude maximum near peakMs.
  function _refineSolarPeak(event, lat, lng, peakMs, halfWin) {
    let lo = Math.max(event._p1Ms, peakMs - halfWin);
    let hi = Math.min(event._p4Ms, peakMs + halfWin);
    for (let k = 0; k < 32; k++) {
      const a = lo + (hi - lo) / 3,
        b = hi - (hi - lo) / 3;
      const la = _lcSolar(event, lat, lng, a),
        lb = _lcSolar(event, lat, lng, b);
      const va = _sunAppAlt(lat, lng, a) >= 0 ? la.magnitude : -1;
      const vb = _sunAppAlt(lat, lng, b) >= 0 ? lb.magnitude : -1;
      if (va < vb) lo = a;
      else hi = b;
    }
    const ms = (lo + hi) / 2;
    return { ms, lc: _lcSolar(event, lat, lng, ms) };
  }

  // Classify a solar event at a point: highest phase the observer would witness.
  // Returns { visible, maxPhase: 'none'|'partial'|'annular'|'total', maxMag, peakMs }.
  function classifySolar(event, lat, lng) {
    if (typeof BesselRT === 'undefined' || typeof Astronomy === 'undefined')
      return { visible: false, maxPhase: 'none' };
    if (!isFinite(event._p1Ms) || !isFinite(event._p4Ms) || event._p4Ms <= event._p1Ms)
      return { visible: false, maxPhase: 'none' };
    const N = 24;
    const coarse = _scanSolar(event, lat, lng, N);
    if (coarse.maxEff <= 0) return { visible: false, maxPhase: 'none' };

    // Only a deep coarse peak can be total/annular; other partials skip the refinement.
    if (coarse.maxEff <= 0.8)
      return { visible: true, maxPhase: 'partial', maxMag: coarse.maxEff, peakMs: coarse.peakMs };
    const r = _refineSolarPeak(event, lat, lng, coarse.peakMs, (event._p4Ms - event._p1Ms) / N);

    // Raw geometry, not r.lc.phase: a peak in the refraction band (zeta<0) would read 'partial'.
    const maxPhase = _inCentral(r.lc) ? (r.lc.L2p < 0 ? 'total' : 'annular') : 'partial';
    return { visible: true, maxPhase, maxMag: r.lc.magnitude, peakMs: r.ms };
  }

  // Local contact times: C1/C4 (partial limits), C2/C3 (central limits, null if not central)
  // and the maximum. Contacts are geometric disc tangencies, defined below the horizon too;
  // sunrise/sunset mid-eclipse are separate markers. Times are Dates.
  function solarLocalContacts(event, lat, lng) {
    const base = classifySolar(event, lat, lng);
    if (!base.visible) return { visible: false, maxPhase: 'none' };
    const p1 = event._p1Ms,
      p4 = event._p4Ms,
      N = 48;

    // No horizon gate: refraction never moves a disc tangency.
    const inPartial = (ms) => _inPartial(_lcSolar(event, lat, lng, ms));
    const inCentral = (ms) => _inCentral(_lcSolar(event, lat, lng, ms));
    const bis = (msF, msT, predAt) => {
      let a = msF,
        b = msT;
      for (let k = 0; k < 32; k++) {
        const m = (a + b) / 2;
        if (predAt(m)) b = m;
        else a = m;
      }
      return new Date((a + b) / 2);
    };
    const samples = [];
    for (let i = 0; i <= N; i++) {
      const ms = p1 + ((p4 - p1) * i) / N;
      samples.push({ ms, ecl: inPartial(ms) });
    }
    let c1 = null,
      c4 = null,
      c2 = null,
      c3 = null;
    for (let i = 1; i <= N; i++)
      if (samples[i].ecl && !samples[i - 1].ecl) {
        c1 = bis(samples[i - 1].ms, samples[i].ms, inPartial);
        break;
      }
    for (let i = N; i >= 1; i--)
      if (samples[i - 1].ecl && !samples[i].ecl) {
        c4 = bis(samples[i].ms, samples[i - 1].ms, inPartial);
        break;
      }

    // Partial phase already underway at a window edge (grazing): clamp to it.
    if (!c1 && samples[0].ecl) c1 = new Date(samples[0].ms);
    if (!c4 && samples[N].ecl) c4 = new Date(samples[N].ms);
    if (!c1 || !c4) return { visible: false, maxPhase: 'none' };
    const c1ms = c1.getTime(),
      c4ms = c4.getTime();

    // Magnitude is unimodal across [c1,c4], so ternary-search the maximum. Anchoring c2/c3
    // on it catches a sub-minute totality the coarse grid could step over.
    let lo = c1ms,
      hi = c4ms;
    for (let k = 0; k < 40; k++) {
      const a = lo + (hi - lo) / 3,
        b = hi - (hi - lo) / 3;
      if (_lcSolar(event, lat, lng, a).magnitude < _lcSolar(event, lat, lng, b).magnitude) lo = a;
      else hi = b;
    }
    const peakMs = (lo + hi) / 2;
    const peakLc = _lcSolar(event, lat, lng, peakMs);
    const maxPhase = _inCentral(peakLc) ? (peakLc.L2p < 0 ? 'total' : 'annular') : 'partial';
    if ((maxPhase === 'total' || maxPhase === 'annular') && inCentral(peakMs)) {
      const step = (p4 - p1) / (N * 4); // ~45 s for a typical window
      const edge = (dir) => {
        let last = peakMs;
        for (let i = 1; i <= 96; i++) {
          const t = peakMs + dir * step * i;
          if (t <= c1ms || t >= c4ms) return new Date(Math.max(c1ms, Math.min(c4ms, t)));
          if (!inCentral(t)) return bis(t, last, inCentral);
          last = t;
        }
        return new Date(last);
      };
      c2 = edge(-1);
      c3 = edge(1);
    }

    // Sunrise and sunset inside [c1,c4], by the upper limb as everywhere else on the site.
    const observer = new Astronomy.Observer(lat, lng, 0);
    const riseSet = (dir) => _searchRiseSet(Astronomy.Body.Sun, observer, dir, c1, (c4ms - c1ms) / 86400000);
    const sunrise = riseSet(+1),
      sunset = riseSet(-1);

    return {
      visible: true,
      maxPhase,
      maxMag: peakLc.magnitude,
      maxTime: new Date(peakMs),
      c1,
      c2,
      c3,
      c4,
      sunrise,
      sunset,
    };
  }

  // Contacts depend only on event and location; memoized because the sidebar rebuilds every tick.
  let _slcCache = null;
  function solarLocalContactsCached(event, lat, lng) {
    const key = event.date + ',' + lat.toFixed(2) + ',' + lng.toFixed(2);
    if (_slcCache && _slcCache.key === key) return _slcCache.val;
    const val = solarLocalContacts(event, lat, lng);
    _slcCache = { key, val };
    return val;
  }

  // Moon apparent altitude in degrees.
  function _moonAlt(date, lat, lng) {
    const obs = new Astronomy.Observer(lat, lng, 0);
    const equ = Astronomy.Equator(Astronomy.Body.Moon, date, obs, true, true);
    return Astronomy.Horizon(date, obs, equ.ra, equ.dec, 'normal').altitude;
  }

  // Contacts are simultaneous worldwide; "visible" means the Moon is above the horizon during
  // the relevant phase. Penumbral-only events are never visible.
  function classifyLunar(event, lat, lng) {
    if (typeof Astronomy === 'undefined') return { visible: false, maxPhase: 'none' };
    const t = event.times || {};
    if (isNaN(Date.parse(t.u1)) || isNaN(Date.parse(t.u4))) return { visible: false, maxPhase: 'none' };
    const moonUpIn = (aIso, bIso) => {
      const a = Date.parse(aIso),
        b = Date.parse(bIso);
      if (isNaN(a) || isNaN(b)) return false;
      for (let i = 0; i <= 6; i++) if (_moonAlt(new Date(a + ((b - a) * i) / 6), lat, lng) > 0) return true;
      return false;
    };
    if (event.kind === 'Total' && t.u2 && t.u3 && moonUpIn(t.u2, t.u3)) {
      return { visible: true, maxPhase: 'total', peakMs: Date.parse(t.peak) };
    }
    if (moonUpIn(t.u1, t.u4)) return { visible: true, maxPhase: 'partial', peakMs: Date.parse(t.peak) };
    return { visible: false, maxPhase: 'none' };
  }

  // Next future event visible from (lat,lng) in each of four categories; each slot is
  // { event, time, phase } or null. Scans by peak time with no fixed cap, so rare categories
  // are found anywhere in the catalog.
  function nextVisible(lat, lng, fromDate) {
    if (!_loaded || !solarEvents || !solarEvents.length) return null;
    const all = getAllSorted();
    const fromMs = fromDate.getTime();
    const slots = { solarPartial: null, solarTotal: null, lunarPartial: null, lunarTotal: null };
    let remaining = 4,
      scanned = 0;
    for (let i = 0; i < all.length && remaining > 0 && scanned < all.length; i++) {
      const e = all[i];
      if (e._peakMs <= fromMs) continue;
      if (e._kind === 'solar') {
        if (slots.solarPartial && slots.solarTotal) continue;
        scanned++;
        const c = classifySolar(e, lat, lng);
        if (!c.visible) continue;
        const total = c.maxPhase === 'total' || c.maxPhase === 'annular';
        const slot = total ? 'solarTotal' : 'solarPartial';
        if (!slots[slot]) {
          const pk = _refineSolarPeak(e, lat, lng, c.peakMs, (e._p4Ms - e._p1Ms) / 24);
          slots[slot] = { event: e, time: new Date(pk.ms), phase: c.maxPhase };
          remaining--;
        }
      } else {
        if (slots.lunarPartial && slots.lunarTotal) continue;
        scanned++;
        const c = classifyLunar(e, lat, lng);
        if (!c.visible) continue;
        const slot = c.maxPhase === 'total' ? 'lunarTotal' : 'lunarPartial';
        if (!slots[slot]) {
          slots[slot] = { event: e, time: new Date(c.peakMs), phase: c.maxPhase };
          remaining--;
        }
      }
    }
    return slots;
  }

  // Memoized by rounded location and day: nextVisible costs hundreds of ephemeris evaluations.
  let _nvCache = null;
  function nextVisibleCached(lat, lng, fromDate) {
    const key = lat.toFixed(1) + ',' + lng.toFixed(1) + ',' + Math.floor(fromDate.getTime() / 86400000);
    if (_nvCache && _nvCache.key === key) return _nvCache.slots;
    const slots = nextVisible(lat, lng, fromDate);
    if (slots) _nvCache = { key, slots };
    return slots;
  }

  // The eclipse in progress at `date`, as a getAllSorted record (carries _kind) for openEvent.
  function findActive(date) {
    if (!_loaded || !solarEvents || !solarEvents.length) return null;
    const ms = date.getTime();
    for (const e of getAllSorted()) {
      if (ms >= e._p1Ms && ms <= e._p4Ms) return e; // NaN bounds compare false
    }
    return null;
  }

  const eventId = (e) => e._kind + '-' + e.date;

  // Turns the Eclipses overlay and browser on, recenters the browse list on the event and
  // selects it. opts.resetTime false keeps the time; opts.restore re-creates a shared link's
  // state: time, view and list filters stay as the link set them.
  function openEvent(event, opts) {
    if (!_pub || !_loaded || !event) return;
    const map = _pub.map,
      sel = _pub.selectEvent;
    const peakTime = event._kind === 'solar' ? event.peak && event.peak.time : event.times && event.times.peak;
    const restore = !!(opts && opts.restore);
    const keepTime = restore || !!(opts && opts.resetTime === false);
    if (peakTime && TimeState.resetTo && !keepTime) TimeState.resetTo(new Date(peakTime));

    // Reveal this kind before the list rebuilds, or the solar/lunar filter hides the event's card.
    if (!restore && typeof Sidebar !== 'undefined' && Sidebar.setEclipseListFilter)
      Sidebar.setEclipseListFilter(event._kind);
    const wasOn = map.hasLayer(_pub.soloLayer) || map.hasLayer(_pub.eclipseListLayer);
    if (!map.hasLayer(_pub.soloLayer)) map.addLayer(_pub.soloLayer);
    if (!map.hasLayer(_pub.eclipseListLayer)) map.addLayer(_pub.eclipseListLayer);
    // A shared link has switched the layer on already and may have shut the panel since.
    if (!(restore && wasOn) && typeof Sidebar !== 'undefined' && Sidebar.onLayerToggle) {
      Sidebar.onLayerToggle('eclipse-list', true);
    }

    // Rebuild the list with its cursor on the event, whose card receives the details.
    if ((wasOn || keepTime) && typeof Sidebar !== 'undefined' && Sidebar.showEclipseList) {
      Sidebar.showEclipseList(makeListController(new Date(peakTime).getTime()), sel);
    }
    sel(event, opts);
  }

  // Runs cb once the catalog is loaded, starting the fetch if needed.
  function ready(cb) {
    loadData(cb);
  }

  // ---- Rendering ----

  // Fills a ring as an L.polygon per world copy when it is whole and has no antimeridian jump;
  // otherwise falls back to a stroke-only addPolyline.
  function drawFilledRing(pts, opts, layer) {
    let simple = pts.every((p) => p != null);
    if (simple) {
      for (let i = 1; i < pts.length; i++) {
        if (Math.abs(pts[i][1] - pts[i - 1][1]) > 180) {
          simple = false;
          break;
        }
      }
    }
    if (simple) {
      // smoothFactor 0: Leaflet's default of 1 drops ring vertices.
      const polyOpts = Object.assign({ pane: 'eclipse-curves', interactive: false, smoothFactor: 0 }, opts);
      for (const off of [0, -360, 360]) {
        L.polygon(
          pts.map((p) => [p[0], p[1] + off]),
          polyOpts
        ).addTo(layer);
      }
    } else {
      addPolyline(pts, Object.assign({ fill: false, interactive: false }, opts), layer);
    }
  }

  // Spherical inverse of a fundamental-plane point, matching the field's spherical ζ. It is defined
  // on the whole disc, where the ellipsoid fundamentalToGeo returns null near the limb.
  function fundToGeoSafe(xi, eta, b) {
    const g = BesselRT.fundamentalToGeoSphere(xi, eta, b);
    return [g.lat, g.lng];
  }

  // Projects a (ξ,η) contour chain to [lat, lng], bisecting in (ξ,η) until each Mercator chord is
  // at most maxMercDeg. A midpoint projecting outside its endpoints' span marks a singularity (the
  // contour passing a geographic pole): emit null so splitAtAntimeridian cuts there, not a slash.
  function densifyContour(chain, b, maxMercDeg) {
    const mc = BesselRT.mercatorChordDeg;
    const pj = chain.map((p) => ({ x: p, g: fundToGeoSafe(p[0], p[1], b) }));
    const out = [];
    for (let i = 1; i < pj.length; i++) {
      const A = pj[i - 1],
        B = pj[i];
      if (!A.g) continue;
      out.push(A.g);
      if (!B.g) {
        out.push(null);
        continue;
      }
      if (Math.abs(A.g[1] - B.g[1]) > 180) continue; // antimeridian: splitter handles
      const dAB = mc(A.g[0], A.g[1], B.g[0], B.g[1]);
      if (dAB <= maxMercDeg) continue;
      const mx = [(A.x[0] + B.x[0]) / 2, (A.x[1] + B.x[1]) / 2];
      const mg = fundToGeoSafe(mx[0], mx[1], b);
      if (!mg || mc(A.g[0], A.g[1], mg[0], mg[1]) > dAB * 1.5 || mc(mg[0], mg[1], B.g[0], B.g[1]) > dAB * 1.5) {
        out.push(null); // singularity → break, no slash
        continue;
      }
      (function rec(ax, ag, bx, bg, depth) {
        if (depth > 14) return;
        if (Math.abs(ag[1] - bg[1]) > 180) return;
        const dd = mc(ag[0], ag[1], bg[0], bg[1]);
        if (dd <= maxMercDeg) return;
        const cx = [(ax[0] + bx[0]) / 2, (ax[1] + bx[1]) / 2];
        const cg = fundToGeoSafe(cx[0], cx[1], b);
        if (!cg) return;
        if (mc(ag[0], ag[1], cg[0], cg[1]) > dd * 1.5 || mc(cg[0], cg[1], bg[0], bg[1]) > dd * 1.5) return;
        rec(ax, ag, cx, cg, depth + 1);
        out.push(cg);
        rec(cx, cg, bx, bg, depth + 1);
      })(A.x, A.g, B.x, B.g, 0);
    }
    const last = pj[pj.length - 1];
    if (last && last.g) out.push(last.g);
    return out;
  }

  // Zoom-independent half of the shadow (magnitude field, contour chains), keyed by instant.
  let _fieldCache = { key: '', chainsByMag: null };

  function renderSolarShadow(s, layer, zoom, keyTime) {
    const b = s.b;

    // Azimuth count grows with zoom so the umbra ring stays smooth; redrawn on zoomend.
    const z = zoom || 4;
    const umbraNAz = Math.max(256, Math.min(1024, Math.round(64 * Math.pow(2, z / 2))));

    // Mercator chord bound (degrees) for 4 px at zoom z, shared by every contour densifier because
    // sec φ stretches polar arcs. Frozen above Z_CAP, which is module-scoped so redrawShadow can
    // reuse the geometry across zooms; finer steps would only add collinear vertices.
    const zEff = Math.min(z, Z_CAP);
    const maxMercDeg = (4 * 360) / (256 * Math.pow(2, zEff));

    // Zoom-independent (0.004 ≈ 25 km in ξ,η): densifying only adds collinear points, so the
    // contour would walk with zoom if the field step changed.
    const fieldStep = 0.004;

    // Level mag 0 is the penumbra edge, the rest match the cached magContours. Each level is an
    // interior iso arc (marching squares, clipped at ρ=1) plus a rise/set terminator. The ~30 km
    // umbra is too narrow for the grid and is drawn by umbraLensGeo below.
    const LEVELS = [
      { mag: 0, color: '#cfd6e0', weight: 1.6, opacity: 0.9, dash: null, label: null },
      { mag: 0.2, color: '#a8a39c', weight: 0.8, opacity: 0.7, dash: '3,5', label: '0.20' },
      { mag: 0.4, color: '#bdb7a4', weight: 0.8, opacity: 0.7, dash: '5,4', label: '0.40' },
      { mag: 0.6, color: '#cbc5ac', weight: 0.8, opacity: 0.7, dash: '6,4', label: '0.60' },
      { mag: 0.8, color: '#d4cfb8', weight: 0.8, opacity: 0.7, dash: '8,3', label: '0.80' },
    ];

    // Memoised by keyTime: field and chains depend only on b, so a zoom-only redraw skips the
    // rebuild. Cached chains are read-only downstream.
    let chainsByMag;
    const cacheKey = keyTime != null ? String(keyTime) : '';
    if (cacheKey && _fieldCache.key === cacheKey && _fieldCache.chainsByMag) {
      chainsByMag = _fieldCache.chainsByMag;
    } else {
      const magField = BesselRT.computeMagFieldFundamental(b, { step: fieldStep });
      chainsByMag = {};
      for (const lvl of LEVELS) {
        chainsByMag[String(lvl.mag)] = BesselRT.chainSegments(
          BesselRT.marchingSquares(magField, magField.mag, lvl.mag)
        );
      }
      if (cacheKey) _fieldCache = { key: cacheKey, chainsByMag };
    }

    // Quality-control record exposed as window.__eclipseShadowQC for numeric tests.
    const qc = {};
    for (const lvl of LEVELS) {
      const interiorGeos = []; // interior arcs, for labelling
      let worstTurn = 0,
        worstGap = 0,
        nLines = 0;
      const consider = (geo) => {
        const turn = BesselRT.maxTurnDeg(geo);
        const gap = BesselRT.maxGapKm(geo);
        if (turn > worstTurn) worstTurn = turn;
        if (gap > worstGap) worstGap = gap;
        addPolyline(
          geo,
          {
            color: lvl.color,
            weight: lvl.weight,
            opacity: lvl.opacity,
            dashArray: lvl.dash,
            interactive: false,
          },
          layer
        );
        nLines++;
      };

      // Clip each chain at the exact ρ=1 root; the clip angles let terminatorArcs start from the
      // interior arc's own ends, leaving no seam.
      const interiorClipGeo = []; // geo of interior-arc ends that sit on ρ=1
      const clipThetas = []; // limb angles of those ends → terminator boundaries
      const chains = chainsByMag[String(lvl.mag)];
      for (const ch of chains) {
        if (ch.length < 2) continue;
        for (const sub of BesselRT.clipChainToDisc(ch)) {
          if (sub.length < 2) continue;

          // Record sub-arc ends that lie ON the limb (clip points): their angle
          // bounds the terminator, their geo feeds the seam QC. Closed-loop ends
          // sit mid-disc (ρ<1) and are skipped.
          for (const e of [sub[0], sub[sub.length - 1]]) {
            if (Math.abs(Math.hypot(e[0], e[1]) - 1) < 1e-4) {
              clipThetas.push(Math.atan2(e[1], e[0]));
              const g = BesselRT.fundamentalToGeoSphere(e[0], e[1], b);
              interiorClipGeo.push([g.lat, g.lng]);
            }
          }
          const geo = densifyContour(sub, b, maxMercDeg);
          consider(geo);
          interiorGeos.push(geo);
        }
      }

      // Rise/set terminator arc(s) — analytic on the limb circle, spanning between
      // the interior arc's actual clip angles (zero seam) when there were any.
      const termEndGeo = [];
      for (const arc of BesselRT.terminatorArcs(b, lvl.mag, maxMercDeg, clipThetas.length >= 2 ? clipThetas : null)) {
        if (arc.length >= 2) {
          consider(arc);
          termEndGeo.push(arc[0], arc[arc.length - 1]);
        }
      }

      // Seam continuity QC: every interior clip end must coincide with a terminator
      // end. maxGapKm on a 2-pt poly = the haversine distance between the points.
      let seamKm = 0;
      for (const ic of interiorClipGeo) {
        if (!termEndGeo.length) {
          seamKm = Infinity;
          break;
        }
        let best = Infinity;
        for (const te of termEndGeo) best = Math.min(best, BesselRT.maxGapKm([ic, te]));
        if (best > seamKm) seamKm = best;
      }
      qc[lvl.mag] = {
        maxTurn: +worstTurn.toFixed(1),
        maxGap: +worstGap.toFixed(1),
        seamKm: isFinite(seamKm) ? +seamKm.toFixed(1) : -1,
        lines: nLines,
      };
      if (worstTurn > 45 || worstGap > 200 || !(seamKm <= 10)) {
        console.warn(
          '[eclipse-shadow QC] mag=' +
            lvl.mag +
            ' maxTurn=' +
            worstTurn.toFixed(1) +
            '° maxGap=' +
            worstGap.toFixed(1) +
            'km seamKm=' +
            (isFinite(seamKm) ? seamKm.toFixed(1) : '∞')
        );
      }
      if (lvl.label) {
        // Label the interior iso arc(s). Closed rings (around greatest eclipse) are
        // anchored on the vertical line through the sub-solar point so all rings
        // share the same screen column. Open arcs anchor at their midpoint.
        placeContourLabel(
          interiorGeos,
          lvl.mag.toFixed(2),
          'iso-mag-label data-value',
          layer,
          null,
          s.sub ? s.sub.lng : null
        );
      }
    }
    if (typeof window !== 'undefined') window.__eclipseShadowQC = qc;

    // Umbra (total) / antumbra (annular): thin gold stroke over a faint navy fill. umbraLensGeo
    // parametrises the m=|L2'| circle by angle and closes grazing day-side lenses along the
    // terminator; it returns null only when the shadow misses Earth.
    const umbra = BesselRT.umbraLensGeo(b, umbraNAz, maxMercDeg);
    if (umbra) {
      drawFilledRing(
        umbra,
        {
          color: CURVE_STYLE.umbralLimit.color,
          weight: 1.2,
          fillColor: '#1a2952',
          fillOpacity: 0.35,
          className: 'eclipse-umbra',
        },
        layer
      );
    }
  }

  // Fallback renderer for computeSolarShadowSphere, used when BesselRT or Astronomy is missing.
  function renderSolarShadowSphere(s, layer) {
    // Placeholder iso rings, linear between umbra (mag=1) and penumbra (mag=0).
    const ISO_MAG_LEVELS = [
      { mag: 0.2, dashArray: '3,5', color: '#a8a39c' },
      { mag: 0.5, dashArray: '5,4', color: '#c0bba0' },
      { mag: 0.8, dashArray: '8,3', color: '#d4cfb8' },
    ];

    for (const offset of [0, -360, 360]) {
      const center = [s.lat, s.lng + offset];

      L.circle(center, {
        radius: s.penumbraKm * 1000,
        color: '#94a3b8',
        weight: 1,
        fillColor: '#94a3b8',
        fillOpacity: 0.1,
        dashArray: '4 4',
        interactive: false,
        pane: 'eclipse-curves',
      }).addTo(layer);

      for (const level of ISO_MAG_LEVELS) {
        const radiusKm = s.umbraKm + (s.penumbraKm - s.umbraKm) * (1 - level.mag);
        L.circle(center, {
          radius: radiusKm * 1000,
          color: level.color,
          weight: 0.8,
          fillOpacity: 0,
          dashArray: level.dashArray,
          opacity: 0.7,
          interactive: false,
          pane: 'eclipse-curves',
        }).addTo(layer);
        if (offset === 0) {
          const dLatDeg = (radiusKm + 30) / 111.0; // km → degrees of latitude
          L.marker([s.lat + dLatDeg, s.lng], {
            icon: L.divIcon({
              className: 'iso-mag-label data-value',
              html: level.mag.toFixed(2),
              iconSize: [28, 14],
            }),
            interactive: false,
            keyboard: false,
          }).addTo(layer);
        }
      }

      L.circle(center, {
        radius: s.umbraKm * 1000,
        color: CURVE_STYLE.umbralLimit.color,
        weight: 1.2,
        fillColor: '#1a2952',
        fillOpacity: 0.35,
        className: 'eclipse-umbra',
        interactive: false,
        pane: 'eclipse-curves',
      }).addTo(layer);
    }
  }

  // ---- Contact-Curve Rendering ----
  // The curves are time-independent for an event: the offline curve builder writes them, and they
  // are drawn when the eclipse is selected and cleared when it closes.

  // One row per curve family: the single source of truth for style. Spread a row into addPolyline
  // and add `interactive` at the call site. Colors are literal because Leaflet polyline color does
  // not accept var(--…).
  const CURVE_STYLE = {
    // ---- Solar ----

    centralTotal: { color: '#F7DFC1', weight: 1.5, opacity: 0.85, dashArray: '8 3' }, // total central line
    centralAnnular: { color: '#DEE3EE', weight: 1.5, opacity: 0.95, dashArray: '8 3' }, // annular central line
    umbralLimit: { color: '#B6893E', weight: 2.4, opacity: 0.9 }, // total: umbral N/S limits
    umbralLimitAnn: { color: '#8591AB', weight: 2.4, opacity: 0.9 }, // annular: antumbral N/S limits
    penumbralLimit: { color: '#529E89', weight: 2.1, opacity: 0.85 }, // penumbral N/S limits
    riseSetLoop: { color: '#D96D9D', weight: 2.1, opacity: 0.8, dashArray: '5 3' }, // sunrise/sunset 8-loop
    riseSetMax: { color: '#D96D9D', weight: 2.1, opacity: 0.85 }, // rise/set max-eclipse line
    magContour: { color: '#027585', weight: 1.5, opacity: 0.8, dashArray: '4 3' }, // iso-magnitude contours

    // ---- Lunar Visibility Hemispheres ----

    lunarPenumbral: { color: '#f59e0b', weight: 0.9, opacity: 0.45, dashArray: '3 4' }, // P1/P4
    lunarPartial: { color: '#f59e0b', weight: 1.4, opacity: 0.85 }, // U1/U4
    lunarTotal: { color: '#FCE2C4', weight: 1.8, opacity: 0.95 }, // U2/U3
    lunarPeak: { color: '#22c55e', weight: 2.2, opacity: 1.0 }, // greatest
  };

  // Width (px) of the transparent hit casing laid over each tooltip-bearing curve, since SVG has no
  // click tolerance and the strokes are 1–2.5 px. Equals the shared HitWidths.MIN floor.
  const CURVE_HIT_WEIGHT = HitWidths.MIN;

  // Hover label of a curve: its localized line name, plus the magnitude for iso-mag contours.
  function curveName(key, mag) {
    const name = typeof I18n !== 'undefined' ? I18n.t('eclipse.curve.' + key) : key;
    return mag != null ? name + ' ' + mag.toFixed(2) : name;
  }

  // Set while curves are collected for the globe view, which has no world copies.
  let _singleCopy = false;

  // Draws the curve once per world copy inside the map's −200…+520 longitude range.
  function addPolyline(pts, opts, layer, tooltip) {
    // smoothFactor 0: Leaflet's default of 1 drops ring vertices.
    const polyOpts = Object.assign({ pane: 'eclipse-curves', smoothFactor: 0 }, opts);
    polyOpts.weight *= Display.lineFactor();

    // Unwrap each longitude to the ±360 copy nearest its predecessor, never per point on its own:
    // a per-point wrap leaves a 360° jump that splitAtAntimeridian cuts into a gap.
    const norm = [];
    let prevLng = null;
    for (const p of pts) {
      if (p == null || p[1] == null) {
        norm.push(p);
        prevLng = null;
        continue;
      }
      let lng = GeoUtils.normLng(p[1]);
      if (prevLng !== null) {
        while (lng - prevLng > 180) lng -= 360;
        while (lng - prevLng < -180) lng += 360;
      }
      prevLng = lng;
      norm.push([p[0], lng]);
    }

    // One polyline per 360° shift overlapping the map range, derived from the curve's own extent
    // because the unwrap above can leave longitudes far outside [-180, 180].
    // LNG_WEST and LNG_EAST MUST equal MAP_LNG_WEST and MAP_LNG_EAST in map.js.
    const LNG_WEST = -200,
      LNG_EAST = 520;
    let lo = Infinity,
      hi = -Infinity;
    for (const p of norm) {
      if (p && p[1] != null) {
        if (p[1] < lo) lo = p[1];
        if (p[1] > hi) hi = p[1];
      }
    }
    if (!isFinite(lo)) return;
    const wMin = Math.ceil((LNG_WEST - hi) / 360);
    const wMax = _singleCopy ? wMin : Math.floor((LNG_EAST - lo) / 360);
    for (let w = wMin; w <= wMax; w++) {
      // Skip world copies outside the viewport; _curveViewport is null without a map, so all draw.
      if (_curveViewport) {
        const cLo = lo + w * 360,
          cHi = hi + w * 360;
        if (cHi < _curveViewport.west || cLo > _curveViewport.east) continue;
      }
      const shifted = w === 0 ? norm : norm.map((p) => (p == null || p[1] == null ? p : [p[0], p[1] + w * 360]));
      const segments = GeoUtils.splitAtAntimeridian(shifted);
      for (const seg of segments) {
        if (tooltip) {
          // The strokes are 1–2.5 px and hard to hover: draw the visible line non-interactive and
          // lay a continuous transparent casing over it for the tooltip. interactive:true
          // re-enables the pointer events that the eclipse-curves pane disables.
          const visOpts = Object.assign({}, polyOpts, { interactive: false });
          L.polyline(seg, visOpts).addTo(layer);
          const hitOpts = Object.assign({}, polyOpts, {
            interactive: true,
            opacity: 0,
            weight: CURVE_HIT_WEIGHT,
            dashArray: null,
            lineCap: 'round',
            lineJoin: 'round',
          });
          const hit = L.polyline(seg, hitOpts).addTo(layer);
          hit.bindTooltip(tooltip, { sticky: true, className: 'eclipse-curve-tooltip' });
        } else {
          L.polyline(seg, polyOpts).addTo(layer);
        }
      }
    }
  }

  // Adds one 2-point contour segment with ±360° copies; local segments never span the antimeridian.
  function addContourSegment(lat1, lng1, lat2, lng2, opts, layer) {
    const polyOpts = Object.assign({ pane: 'eclipse-curves' }, opts);
    for (let w = -1; w <= 1; w++) {
      L.polyline(
        [
          [lat1, lng1 + w * 360],
          [lat2, lng2 + w * 360],
        ],
        polyOpts
      ).addTo(layer);
    }
  }

  // Splits a curve at null sentinels (real time gaps in the source data) into segments of at least
  // two [lat, lng] points.
  function splitOnNull(pts) {
    if (!pts || !pts.length) return [];
    const segs = [];
    let cur = [];
    for (const p of pts) {
      if (p == null) {
        if (cur.length >= 2) segs.push(cur);
        cur = [];
      } else {
        cur.push(p);
      }
    }
    if (cur.length >= 2) segs.push(cur);
    return segs;
  }

  // Normalizes {t, lat, lng} objects to [lat, lng] tuples; compact input passes through.
  function asCompact(pts) {
    if (!pts || !pts.length) return [];
    if (Array.isArray(pts[0])) return pts;
    return pts.map((p) => (p == null ? null : [p.lat, p.lng]));
  }

  // Marker with ±360° copies. With a tooltip it goes in eclipse-curves-points, above
  // eclipse-curves, so the greatest-eclipse star is hoverable over the central path.
  function addWrappedMarker(lat, lng, iconHtmlClass, layer, label, tooltip) {
    const hasTooltip = !!tooltip;
    for (let w = -1; w <= 1; w++) {
      const m = L.marker([lat, lng + w * 360], {
        icon: L.divIcon({
          className: iconHtmlClass,
          html: '<span aria-hidden="true">' + (label || '✶') + '</span>',
          iconSize: [16, 16],
          iconAnchor: [8, 8],
        }),
        pane: hasTooltip ? 'eclipse-curves-points' : undefined,
        keyboard: false,
        interactive: hasTooltip,
      }).addTo(layer);
      if (hasTooltip) m.bindTooltip(tooltip, { sticky: true, className: 'eclipse-curve-tooltip' });
    }
  }

  // On-screen tangent (deg) of seg at i, in _map's Mercator pixel space (where the line is drawn).
  // It is zoom-invariant, so it can be baked at render time; a geographic (Δlat,Δlng) angle would
  // desync from the drawn slope.
  function contourTangentDeg(seg, i) {
    if (!_map || typeof _map.project !== 'function') return 0;
    const n = seg.length,
      K = 3;
    const a = seg[Math.max(0, i - K)],
      b = seg[Math.min(n - 1, i + K)];
    if (!a || !b) return 0;
    if (Math.abs(b[1] - a[1]) > 30) return 0; // antimeridian/seam guard → stay horizontal
    const pa = _map.project(L.latLng(a[0], a[1]));
    const pb = _map.project(L.latLng(b[0], b[1]));
    let deg = (Math.atan2(pb.y - pa.y, pb.x - pa.x) * 180) / Math.PI;
    while (deg > 90) deg -= 180; // keep text upright (never upside-down)
    while (deg <= -90) deg += 180;
    return deg;
  }

  // Anchor index for a contour label. A closed ring anchors at its northernmost vertex, so nested
  // rings stack into a 0.80→0.20 ladder; an open arc anchors at its midpoint, since its ends sit on
  // the limb. Closed means an endpoint gap under 15% of the segment's bbox diagonal (scale-free).
  function anchorIndex(seg, refLng) {
    const n = seg.length;
    const a = seg[0],
      z = seg[n - 1];
    let latMin = Infinity,
      latMax = -Infinity,
      lngMin = Infinity,
      lngMax = -Infinity;
    for (const p of seg) {
      if (p[0] < latMin) latMin = p[0];
      if (p[0] > latMax) latMax = p[0];
      if (p[1] < lngMin) lngMin = p[1];
      if (p[1] > lngMax) lngMax = p[1];
    }
    const diag = Math.hypot(latMax - latMin, lngMax - lngMin) || 1;
    const endGap = Math.hypot(z[0] - a[0], z[1] - a[1]);
    const closed = endGap < 0.15 * diag;
    if (!closed) return Math.floor(n / 2); // open arc: midpoint

    // Closed ring: find the northernmost crossing of the vertical lng = refLng so
    // every nested ring's label shares the same screen x-column (strict ladder).
    if (refLng != null) {
      let bestLat = -Infinity,
        bestIdx = -1;
      for (let k = 0; k < n - 1; k++) {
        const p = seg[k],
          q = seg[k + 1];
        const dp = p[1] - refLng,
          dq = q[1] - refLng;
        if (dp * dq <= 0 && dp !== dq) {
          const t = dp / (dp - dq);
          const crossLat = p[0] + t * (q[0] - p[0]);
          if (crossLat > bestLat) {
            bestLat = crossLat;
            bestIdx = t < 0.5 ? k : k + 1;
          }
        }
      }
      if (bestIdx >= 0) return bestIdx;
    }

    // Fallback: global northernmost vertex (refLng absent or outside ring bbox).
    let bi = 0,
      best = -Infinity;
    for (let k = 0; k < n; k++)
      if (seg[k][0] > best) {
        best = seg[k][0];
        bi = k;
      }
    return bi;
  }

  // Labels each segment at least half the longest, rotated to the contour's on-screen tangent at
  // anchorIndex. `color` is applied inline for the cached magContour; omit it to inherit the CSS.
  function placeContourLabel(segs, text, className, layer, color, refLng) {
    if (!segs || !segs.length) return;
    let maxLen = 0;
    for (const seg of segs) if (seg && seg.length > maxLen) maxLen = seg.length;
    if (maxLen < 6) return;
    for (const seg of segs) {
      if (!seg || seg.length < 6 || seg.length < 0.5 * maxLen) continue;
      const i = anchorIndex(seg, refLng);
      const mid = seg[i];
      if (!mid) continue;
      const deg = contourTangentDeg(seg, i);

      // Rotate the inner span, since Leaflet owns the marker div's positioning; the angle is the
      // same for every wrap copy.
      const style =
        'display:inline-block;transform:rotate(' + deg.toFixed(1) + 'deg)' + (color ? ';color:' + color : '');
      const html = '<span style="' + style + '">' + text + '</span>';
      for (let w = -1; w <= 1; w++) {
        L.marker([mid[0] + 0.3, mid[1] + w * 360], {
          icon: L.divIcon({
            className,
            html,
            iconSize: [32, 14],
            iconAnchor: [16, 7],
          }),
          interactive: false,
          keyboard: false,
        }).addTo(layer);
      }
    }
  }

  function splitNorthSouth(seg, centralPath) {
    if (seg.length < 4) return [seg];
    const cp = centralPath;
    const sides = seg.map((pt) => {
      let bestI = 0,
        bestD = Infinity;
      for (let i = 0; i < cp.length; i++) {
        if (!cp[i]) continue;
        const d = (pt[0] - cp[i][0]) ** 2 + (pt[1] - cp[i][1]) ** 2;
        if (d < bestD) {
          bestD = d;
          bestI = i;
        }
      }
      let p = Math.max(0, bestI - 3),
        n = Math.min(cp.length - 1, bestI + 3);
      while (p < bestI && !cp[p]) p++;
      while (n > bestI && !cp[n]) n--;
      if (p === n) return 0;
      const dx = cp[n][1] - cp[p][1],
        dy = cp[n][0] - cp[p][0];
      const px = pt[1] - cp[bestI][1],
        py = pt[0] - cp[bestI][0];
      return dx * py - dy * px;
    });
    const arcs = [];
    let arc = [seg[0]];
    let curSign = Math.sign(sides[0]);
    if (curSign === 0) {
      for (let i = 1; i < sides.length; i++) {
        if (Math.sign(sides[i]) !== 0) {
          curSign = Math.sign(sides[i]);
          break;
        }
      }
    }
    for (let i = 1; i < seg.length; i++) {
      const s = Math.sign(sides[i]);
      if (s !== 0 && curSign !== 0 && s !== curSign) {
        if (arc.length >= 4) arcs.push(arc);
        arc = [];
        curSign = s;
      } else if (s !== 0) {
        curSign = s;
      }
      arc.push(seg[i]);
    }
    if (arc.length >= 3) arcs.push(arc);
    if (arcs.length >= 2 && seg.length > 10) {
      const isClosed =
        Math.abs(seg[0][0] - seg[seg.length - 1][0]) < 0.02 && Math.abs(seg[0][1] - seg[seg.length - 1][1]) < 0.02;
      if (isClosed) {
        const fmi = seg.indexOf(arcs[0][Math.floor(arcs[0].length / 2)]);
        const lmi = seg.indexOf(arcs[arcs.length - 1][Math.floor(arcs[arcs.length - 1].length / 2)]);
        if (fmi >= 0 && lmi >= 0 && Math.sign(sides[fmi]) === Math.sign(sides[lmi])) {
          arcs[arcs.length - 1] = arcs[arcs.length - 1].concat(arcs[0]);
          arcs.shift();
        }
      }
    }
    return arcs.length ? arcs : [seg];
  }

  function splitByHybridBreaks(pts, breaks, firstPhase) {
    if (!breaks || !breaks.length || pts.length < 2) {
      return [{ phase: firstPhase || 'total', pts: pts }];
    }
    const breakIndices = [];
    for (const bp of breaks) {
      let bestIdx = -1,
        bestDist = Infinity;
      for (let i = 0; i < pts.length; i++) {
        if (!pts[i]) continue;
        const dlat = pts[i][0] - bp[0],
          dlng = pts[i][1] - bp[1];
        const d = dlat * dlat + dlng * dlng;
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx > 0 && bestIdx < pts.length - 1) breakIndices.push(bestIdx);
    }
    breakIndices.sort((a, b) => a - b);
    if (!breakIndices.length) return [{ phase: firstPhase, pts: pts }];

    const result = [];
    let phase = firstPhase;
    let start = 0;
    for (const bi of breakIndices) {
      result.push({ phase, pts: pts.slice(start, bi + 1) });
      phase = phase === 'total' ? 'annular' : 'total';
      start = bi;
    }
    result.push({ phase, pts: pts.slice(start) });
    return result;
  }

  function drawSolarContactCurves(event, layer) {
    const cc = event.contactCurves;
    if (!cc) return;
    const isAnnular = event.kind === 'Annular';
    const isHybrid = event.kind === 'Hybrid';

    // 1. Iso-magnitude contours below mag 1.0
    // smoothFactor is left at addPolyline's default of 0: every cached vertex must be drawn.
    if (cc.magContours) {
      const opts = { ...CURVE_STYLE.magContour, interactive: true };
      for (const lvl of cc.magContours) {
        if (lvl.mag >= 1.0) continue;
        const tip = curveName('magContour', lvl.mag);

        // Label each side (N=sideA, S=sideB) separately at its arc midpoint.
        for (const side of [asCompact(lvl.sideA), asCompact(lvl.sideB)]) {
          const segs = splitOnNull(side);
          for (const seg of segs) addPolyline(seg, opts, layer, tip);
          placeContourLabel(segs, lvl.mag.toFixed(2), 'iso-mag-curve-label', layer, CURVE_STYLE.magContour.color);
        }
      }
    }

    // 2. Sunrise/sunset 8-loop
    if (cc.riseSetLoops) {
      const a = asCompact(cc.riseSetLoops.sideA);
      const b = asCompact(cc.riseSetLoops.sideB);
      const aSegs = splitOnNull(a);
      const bSegs = splitOnNull(b);

      const opts = { ...CURVE_STYLE.riseSetLoop, interactive: true };
      const tip = curveName('riseSetLoop');

      // A loop pairs a sideA arc with the sideB arc sharing its cusp endpoints. The sides do not
      // store arcs in matching order, so index pairing would join arcs of different rings; match
      // by exact endpoint coordinates instead (byte-identical, antimeridian-immune).
      const samePt = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
      const bUsed = new Array(bSegs.length).fill(false);
      const matchBSeg = (aSeg) => {
        const a0 = aSeg[0],
          a1 = aSeg[aSeg.length - 1];
        for (let j = 0; j < bSegs.length; j++) {
          if (bUsed[j]) continue;
          const bSeg = bSegs[j],
            b0 = bSeg[0],
            b1 = bSeg[bSeg.length - 1];

          // Same orientation: a0↔b0, a1↔b1 → append reverse(bSeg)
          if (samePt(a0, b0) && samePt(a1, b1)) return { j, seg: bSeg.slice().reverse() };

          // Flipped: a0↔b1, a1↔b0 → bSeg already runs back, append as-is
          if (samePt(a0, b1) && samePt(a1, b0)) return { j, seg: bSeg.slice() };
        }
        return null;
      };
      const usedA = new Array(aSegs.length).fill(false);
      for (let i = 0; i < aSegs.length; i++) {
        const m = matchBSeg(aSegs[i]);
        if (!m) continue; // unmatched → drawn as open arc below
        bUsed[m.j] = true;
        usedA[i] = true;
        const loop = aSegs[i].concat(m.seg);
        if (loop.length > 2) {
          loop.push(aSegs[i][0]);
          addPolyline(loop, opts, layer, tip);
        }
      }

      // Any arcs without an endpoint-matched partner are drawn as open polylines.
      for (let i = 0; i < aSegs.length; i++) if (!usedA[i]) addPolyline(aSegs[i], opts, layer, tip);
      for (let j = 0; j < bSegs.length; j++) if (!bUsed[j]) addPolyline(bSegs[j], opts, layer, tip);
    }

    // 3. Rise-max and set-max eclipse curves
    const riseMax = asCompact(cc.riseMaxEclipse);
    const setMax = asCompact(cc.setMaxEclipse);
    if (riseMax.length || setMax.length) {
      const opts = { ...CURVE_STYLE.riseSetMax, interactive: true };
      for (const seg of splitOnNull(riseMax)) addPolyline(seg, opts, layer, curveName('riseMaxEclipse'));
      for (const seg of splitOnNull(setMax)) addPolyline(seg, opts, layer, curveName('setMaxEclipse'));
    }

    // 4. Penumbral N/S limits
    const nl = asCompact(cc.nLimit);
    if (nl.length > 1) {
      const optsLim = { ...CURVE_STYLE.penumbralLimit, interactive: true };
      for (const seg of splitOnNull(nl)) addPolyline(seg, optsLim, layer, curveName('nLimit'));
    }
    const sl = asCompact(cc.sLimit);
    if (sl.length > 1) {
      const optsLim = { ...CURVE_STYLE.penumbralLimit, interactive: true };
      for (const seg of splitOnNull(sl)) addPolyline(seg, optsLim, layer, curveName('sLimit'));
    }

    // 5. Umbral/antumbral N/S limits, split by phase for Hybrid
    const unl = asCompact(cc.umbralNLimit);
    const usl = asCompact(cc.umbralSLimit);
    if (isHybrid && cc.hybridBreaks) {
      // Fragments are null-separated and out of central-path order, so each one's phase comes from
      // its midpoint's nearest central-path vertex, not from splitting at the break coordinates.
      const cp = asCompact(cc.centralPath);
      const fp = cc.hybridFirstPhase || 'annular';
      const breakIdxOnCp = cc.hybridBreaks
        .map((bp) => {
          let best = 0,
            bestD = Infinity;
          for (let i = 0; i < cp.length; i++) {
            if (!cp[i]) continue;
            const d = (cp[i][0] - bp[0]) ** 2 + (cp[i][1] - bp[1]) ** 2;
            if (d < bestD) {
              bestD = d;
              best = i;
            }
          }
          return best;
        })
        .sort((a, b) => a - b);
      for (const [pts, nOrS] of [
        [unl, 'N'],
        [usl, 'S'],
      ]) {
        if (pts.length < 2) continue;
        for (const rawSeg of splitOnNull(pts)) {
          if (rawSeg.length < 5) continue;
          for (const seg of splitNorthSouth(rawSeg, cp)) {
            const mid = seg[Math.floor(seg.length / 2)];
            let bestCpIdx = 0,
              bestD = Infinity;
            for (let i = 0; i < cp.length; i++) {
              if (!cp[i]) continue;
              const d = (cp[i][0] - mid[0]) ** 2 + (cp[i][1] - mid[1]) ** 2;
              if (d < bestD) {
                bestD = d;
                bestCpIdx = i;
              }
            }
            let crossings = 0;
            for (const bi of breakIdxOnCp) {
              if (bestCpIdx > bi) crossings++;
            }
            let phase = fp;
            for (let j = 0; j < crossings; j++) phase = phase === 'total' ? 'annular' : 'total';
            const style = phase === 'total' ? CURVE_STYLE.umbralLimit : CURVE_STYLE.umbralLimitAnn;
            const k =
              phase === 'total'
                ? nOrS === 'N'
                  ? 'umbralNLimit'
                  : 'umbralSLimit'
                : nOrS === 'N'
                  ? 'antumbralNLimit'
                  : 'antumbralSLimit';
            const o = { ...style, interactive: true };
            addPolyline(seg, o, layer, curveName(k));
          }
        }
      }
    } else {
      const uStyle = isAnnular ? CURVE_STYLE.umbralLimitAnn : CURVE_STYLE.umbralLimit;
      if (unl.length > 1) {
        const optsU = { ...uStyle, interactive: true };
        const uNKey = isAnnular ? 'antumbralNLimit' : 'umbralNLimit';
        for (const seg of splitOnNull(unl)) addPolyline(seg, optsU, layer, curveName(uNKey));
      }
      if (usl.length > 1) {
        const optsU = { ...uStyle, interactive: true };
        const uSKey = isAnnular ? 'antumbralSLimit' : 'umbralSLimit';
        for (const seg of splitOnNull(usl)) addPolyline(seg, optsU, layer, curveName(uSKey));
      }
    }

    // 6. Central path, split by phase for Hybrid
    const cp = asCompact(cc.centralPath);
    if (cp.length > 1) {
      if (isHybrid && cc.hybridBreaks) {
        const fp = cc.hybridFirstPhase || 'annular';
        for (const { phase, pts: seg } of splitByHybridBreaks(cp, cc.hybridBreaks, fp)) {
          const style = phase === 'total' ? CURVE_STYLE.centralTotal : CURVE_STYLE.centralAnnular;
          const k = phase === 'total' ? 'centralTotal' : 'centralAnnular';
          const o = { ...style, interactive: true };
          for (const s of splitOnNull(seg)) addPolyline(s, o, layer, curveName(k));
        }
      } else {
        const cStyle = isAnnular ? CURVE_STYLE.centralAnnular : CURVE_STYLE.centralTotal;
        const cKey = isAnnular ? 'centralAnnular' : 'centralTotal';
        const optsC = { ...cStyle, interactive: true };
        for (const seg of splitOnNull(cp)) addPolyline(seg, optsC, layer, curveName(cKey));
      }
    }

    // 7. Greatest-eclipse marker, in eclipse-curves-points so it sits above the central path and
    // receives mouse events.
    if (event.peak && typeof event.peak.lat === 'number') {
      addWrappedMarker(
        event.peak.lat,
        event.peak.lng,
        'eclipse-greatest-marker',
        layer,
        '✴',
        curveName('greatestEclipse')
      );
    }
  }

  function drawLunarContactCurves(event, layer) {
    const cp = event.contactPoints;
    if (!cp) return;

    // Each contact instant gets a 91.78° visibility hemisphere: P1/P4 dashed and dim, U1/U4 solid,
    // U2/U3 solid and bright, greatest highlighted.
    const STYLE = {
      p1: CURVE_STYLE.lunarPenumbral,
      u1: CURVE_STYLE.lunarPartial,
      u2: CURVE_STYLE.lunarTotal,
      peak: CURVE_STYLE.lunarPeak,
      u3: CURVE_STYLE.lunarTotal,
      u4: CURVE_STYLE.lunarPartial,
      p4: CURVE_STYLE.lunarPenumbral,
    };

    const ORDER = ['p1', 'u1', 'u2', 'peak', 'u3', 'u4', 'p4'];
    for (const k of ORDER) {
      const pt = cp[k];
      if (!pt) continue;

      // Small circle of radius 90−1.78 around the anti-sub-lunar point, from the holed-veil arcs.
      // interactive:true re-enables the pointer events the pane disables, so hover names the edge.
      const name = lunarRangeName(k);
      const arcs = _computeAltitudeContourArcs(-pt.lat, pt.lng + 180, 1.78);
      for (const arc of arcs) {
        if (arc.length >= 2) addPolyline(arc, { ...STYLE[k], interactive: true }, layer, name);
      }
    }
  }

  // Localized name of a lunar contact circle: a geographic visibility boundary, so it uses the
  // eclipse.lunar.range.* keys, not the sidebar's eclipse.lunar.contact.* time labels. ORDER's
  // 'peak' maps to the i18n key 'greatest'.
  function lunarRangeName(k) {
    const key = 'eclipse.lunar.range.' + (k === 'peak' ? 'greatest' : k);
    return typeof I18n !== 'undefined' ? I18n.t(key) : key;
  }

  function drawContactCurves(event, layer) {
    layer.clearLayers();

    // Snapshot the viewport once so every addPolyline below can cull off-screen world copies.
    _curveViewport = _map ? viewportLngSpan(_map, curveMargin(_map)) : null;
    if (event._kind === 'solar') drawSolarContactCurves(event, layer);
    else drawLunarContactCurves(event, layer);
  }

  function init(map) {
    _map = map; // expose for addPolyline's viewport-wrap culling
    if (typeof EclipseShadowFill !== 'undefined') EclipseShadowFill.init(map);

    // Create eclipse panes eagerly so drawSolarContactCurves can always use them.
    if (!map.getPane('eclipse-curves')) {
      map.createPane('eclipse-curves');
      map.getPane('eclipse-curves').style.zIndex = 629; // above twilight-mask(612) + coord grids

      // Click-through: the pane floats above grids and UI, and only the hit casings opt back in.
      map.getPane('eclipse-curves').style.pointerEvents = 'none';
    }
    if (!map.getPane('eclipse-curves-points')) {
      map.createPane('eclipse-curves-points');
      map.getPane('eclipse-curves-points').style.zIndex = 630; // above eclipse-curves(629) so markers are hittable

      // Allow pointer events so greatest-eclipse marker tooltip fires.
      map.getPane('eclipse-curves-points').style.pointerEvents = 'auto';
    }

    const soloLayer = L.layerGroup();
    const eclipseListLayer = L.layerGroup(); // empty hook; sidebar opens on add
    const curvesLayer = L.layerGroup().addTo(map); // contact curves of selected event

    // Selected event, redrawn on moveend/zoomend with viewport-restricted world copies.
    // _lastCurveWrapsKey skips redraws when the drawn wrap set would not change.
    let _selectedEvent = null;
    let _lastCurveWrapsKey = '';

    // With nothing selected, the layer draws the path of the solar eclipse in progress, else of
    // the one nearest in time. A card closed by hand keeps the map clear until the next selection.
    let _autoEvent = null;
    let _dismissed = false;
    let _selectSeq = 0;
    let _selecting = false; // a selection is waiting for its curves
    let _wantedId = null; // a link's selection, waiting for the catalog

    const drawnEvent = () => _selectedEvent || _autoEvent;

    function redrawSelectedCurves(force) {
      const event = drawnEvent();
      if (!event) return;
      const key = curveWrapsKey(map);
      if (!force && key === _lastCurveWrapsKey) return;
      _lastCurveWrapsKey = key;
      drawContactCurves(event, curvesLayer);
    }

    function autoCandidate() {
      if (!_loaded || !map.hasLayer(soloLayer)) return null;
      if (_dismissed || _selectedEvent || _selecting || _wantedId) return null;
      const date = TimeState.current;
      const active = findActiveSolar(date);

      // A lunar eclipse in progress shows as the red veil, with no solar path over it.
      if (!active && findActiveLunar(date)) return null;
      let best = null;
      let bestGap = Infinity;
      for (const e of getAllSorted()) {
        if (e._kind !== 'solar') continue;
        if (active && e.date === active.date) return e;
        const gap = Math.abs(e._peakMs - date.getTime());
        if (gap < bestGap) {
          best = e;
          bestGap = gap;
        }
      }
      return best;
    }

    function refreshAuto() {
      const next = autoCandidate();
      if (next === _autoEvent) return;
      _autoEvent = next;
      if (!_selectedEvent) curvesLayer.clearLayers();
      if (!next) return;
      loadCurvesFor(next).then((cc) => {
        if (cc) next.contactCurves = cc;
        if (_autoEvent !== next || _selectedEvent) return;
        _lastCurveWrapsKey = curveWrapsKey(map);
        drawContactCurves(next, curvesLayer);
      });
    }

    function dismiss() {
      _dismissed = true;
      refreshAuto();
      if (typeof AppState !== 'undefined') AppState.touch();
    }

    // Per-tick group for the real-time solar shadow and the lunar visibility hemisphere.
    let _shadowGroup = null;
    let _lastShadowKey = null; // (instant|zEff|wraps) gate for the zoom-reuse skip

    // Live-shadow display, cycled by the rail button: hatched fill over the contours, contours
    // alone, or no live shadow (the event list and selected contact curves stay either way).
    const SHADOW_MODES = ['fill', 'plain', 'none'];
    let _shadowMode = 'fill';

    function setShadowMode(mode) {
      if (SHADOW_MODES.indexOf(mode) === -1 || mode === _shadowMode) return;
      _shadowMode = mode;
      if (typeof EclipseShadowFill !== 'undefined') EclipseShadowFill.setEnabled(mode === 'fill');
      _lastShadowKey = null;
      if (_loaded && map.hasLayer(soloLayer)) redrawShadow(soloLayer);
    }

    soloLayer.on('add', () => {
      loadData(() => {
        redrawShadow(soloLayer);
        refreshAuto();
      });
    });
    soloLayer.on('remove', () => {
      _selectSeq++;
      _selecting = false;
      _dismissed = false;
      clearSelection();
      soloLayer.clearLayers();
      if (typeof EclipseShadowFill !== 'undefined') EclipseShadowFill.setBessel(null);
      _shadowGroup = null; // dropped by clearLayers; recreate on next add
      _lastShadowKey = null; // force a full rebuild on next add
    });

    eclipseListLayer.on('add', () => {
      loadData(() => {
        if (typeof Sidebar !== 'undefined') {
          Sidebar.showEclipseList(makeListController(), selectEvent);
        }
      });
    });

    function redrawShadow(layer) {
      if (!_shadowGroup) _shadowGroup = L.layerGroup().addTo(layer);

      const date = TimeState.current;
      const solar = findActiveSolar(date);

      // A Bessel solar shadow is a pure function of (instant, zEff): a zoomend changing neither
      // skips the rebuild. curveWrapsKey covers a redraw revealing a new world copy;
      // _lastShadowKey is reset on any non-Bessel path.
      const _zEff = Math.min(map.getZoom(), Z_CAP);
      const _bessel = solar && typeof BesselRT !== 'undefined' && typeof Astronomy !== 'undefined';
      const _gateKey = _bessel ? date.getTime() + '|' + _zEff + '|' + curveWrapsKey(map) : null;
      if (_gateKey && _gateKey === _lastShadowKey && _shadowGroup.getLayers().length) return;

      _shadowGroup.clearLayers();

      // The hatched fill is canvas-drawn outside the group, so it gets the elements (or null)
      // once per redraw.
      const setFill = (b) => {
        if (typeof EclipseShadowFill !== 'undefined') EclipseShadowFill.setBessel(b);
      };
      if (_shadowMode === 'none') {
        setFill(null);
        _lastShadowKey = null;
        return;
      }

      // Snapshot the viewport so addPolyline below can cull off-screen world copies.
      _curveViewport = _map ? viewportLngSpan(_map, curveMargin(_map)) : null;

      if (solar) {
        if (_bessel) {
          const s = computeSolarShadow(date, solar);
          setFill(s ? s.b : null);
          if (s) {
            renderSolarShadow(s, _shadowGroup, map.getZoom(), date.getTime());
            _lastShadowKey = _gateKey;
          } else _lastShadowKey = null;
        } else {
          setFill(null);
          const s = computeSolarShadowSphere(date);
          if (s) renderSolarShadowSphere(s, _shadowGroup);
          _lastShadowKey = null;
        }
        return;
      }
      _lastShadowKey = null;
      setFill(null);

      // Lunar eclipse: dashed great circle where the Moon is above the horizon at this instant,
      // i.e. where the eclipse is visible right now.
      const lunar = findActiveLunar(date);
      if (lunar && typeof Astronomy !== 'undefined' && typeof _computeAltitudeContourArcs === 'function') {
        const eq = Astronomy.Equator(Astronomy.Body.Moon, date, new Astronomy.Observer(0, 0, 0), false, true);
        const gast = Astronomy.SiderealTime(date) * 15;
        const subLat = eq.dec;
        const subLng = ((eq.ra * 15 - gast + 540) % 360) - 180;

        // Small circle of radius 90−1.78 around the anti-sub-lunar point, as in the contact curves.
        const arcs = _computeAltitudeContourArcs(-subLat, subLng + 180, 1.78);
        for (const arc of arcs) {
          if (arc.length >= 2)
            addPolyline(
              arc,
              {
                color: '#94a3b8',
                weight: 1,
                opacity: 0.55,
                dashArray: '4 4',
                interactive: false,
              },
              _shadowGroup
            );
        }
      }
    }

    function clearSelection() {
      curvesLayer.clearLayers();
      _selectedEvent = null;
      _autoEvent = null;
      if (TimeState.unlockRange) TimeState.unlockRange();
      refreshAuto();
    }

    // Solar contact curves live in per-event files (data/eclipses/events/<date>.json), fetched on
    // demand. cache:'no-cache' makes the browser revalidate, so rebuilt files load without a hard
    // refresh.
    function loadCurvesFor(event) {
      if (!event._curves_url) {
        return Promise.resolve(event.contactCurves || null);
      }
      const url = `data/eclipses/${event._curves_url}`;
      return fetch(url, { cache: 'no-cache' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          const cc = data ? data.contactCurves : null;
          if (cc) event.contactCurves = cc;
          return cc;
        })
        .catch(() => null);
    }

    function selectEvent(e, opts) {
      const isSolar = e._kind === 'solar';
      const peakTime = isSolar ? e.peak.time : e.times.peak;
      const p1Iso = isSolar ? e.p1 : e.times && e.times.p1;
      const p4Iso = isSolar ? e.p4 : e.times && e.times.p4;
      const restore = !!(opts && opts.restore);
      const doResetTime = !restore && (!opts || opts.resetTime !== false);
      if (restore) {
        // The slider spans the eclipse only while the time lies inside it, as after a selection.
        const now = TimeState.current;
        const following = TimeState.isFollowing();
        const [p1, p4] = [new Date(p1Iso), new Date(p4Iso)];
        if (now >= p1 && now <= p4) {
          TimeState.lockRange(p1, p4, new Date(peakTime));
          if (following) TimeState.follow();
          else TimeState.setTime(now);
        }
      } else if (doResetTime && p1Iso && p4Iso && TimeState.lockRange) {
        TimeState.lockRange(new Date(p1Iso), new Date(p4Iso), new Date(peakTime));
      } else if (doResetTime) {
        TimeState.resetTo(new Date(peakTime));
      }

      _dismissed = false;
      const seq = ++_selectSeq;
      _selecting = isSolar;

      // For solar events, fetch the per-event curves file before rendering.
      if (isSolar) {
        loadCurvesFor(e).then((cc) => {
          if (cc) e.contactCurves = cc;
          if (seq !== _selectSeq) return;
          _selecting = false;
          _autoEvent = null;
          _selectedEvent = e;
          _lastCurveWrapsKey = curveWrapsKey(map);
          drawContactCurves(e, curvesLayer);
        });
      } else {
        _autoEvent = null;
        _selectedEvent = e;
        _lastCurveWrapsKey = curveWrapsKey(map);
        drawContactCurves(e, curvesLayer);
      }

      if (isSolar) {
        // Selecting flies to the peak unless resetTime is false (an in-progress event watched in
        // place). peak.lng is in [-180,180] but the map centre lives in the −200…+520 span, so
        // shift the peak to the world copy nearest the view to avoid a needless 360° pan.
        if (doResetTime) {
          const peakLat = e.peak.lat;
          let peakLng = e.peak.lng;
          const centerLng = map.getCenter().lng;
          while (peakLng - centerLng > 180) peakLng -= 360;
          while (peakLng - centerLng < -180) peakLng += 360;
          map.flyTo([peakLat, peakLng], SELECT_ZOOM);
        }
        Sidebar.showEclipse(e, clearSelection);
      } else {
        Sidebar.showLunarEclipse(e, clearSelection);
      }
    }

    TimeState.subscribe((date) => {
      if (!_loaded) return;
      if (map.hasLayer(soloLayer)) redrawShadow(soloLayer);
      refreshAuto();
    });

    // Zoom changes the umbra azimuth count and the visible wrap set, so redraw the shadow and force
    // a contact-curve redraw; the moveend that follows then matches the wrap key and skips.
    map.on('zoomend', () => {
      if (_loaded && map.hasLayer(soloLayer) && findActiveSolar(TimeState.current)) {
        redrawShadow(soloLayer);
      }
      if (_loaded) redrawSelectedCurves(true);
    });

    // Pan: re-draw the selected event's contact curves so curves appear in the
    // world-copies that just scrolled into view (and drop those that left).
    // Gated by the wrap-key short-circuit so intra-wrap pans pay 0 cost.
    map.on('moveend', () => {
      if (_loaded) redrawSelectedCurves(false);
    });

    // Line widths are baked in at draw time too.
    Display.subscribe(() => {
      if (_loaded) redrawSelectedCurves(true);
    });

    // Tooltips are baked in at draw time, so a locale change must force a redraw (the wrap key is
    // unchanged by it).
    if (typeof I18n !== 'undefined' && I18n.subscribe) {
      I18n.subscribe(() => {
        if (_loaded) redrawSelectedCurves(true);
      });
    }

    _pub = {
      map,
      soloLayer,
      eclipseListLayer,
      selectEvent,
      clearSelection,
      dismiss,
      selected: drawnEvent,
      shadowMode: () => _shadowMode,
      shadowGroup: () => _shadowGroup,
    };

    // The selected eclipse (ev=solar-2026-08-12); its layer travels in `layers`.
    if (typeof AppState !== 'undefined') {
      AppState.registerParam('ev', {
        get: () => (_selectedEvent ? eventId(_selectedEvent) : _wantedId || (_dismissed ? 'none' : null)),
        set: (id) => {
          if (!map.hasLayer(eclipseListLayer)) return;
          if (id === 'none') {
            dismiss();
            return;
          }
          _wantedId = id;
          ready(() => {
            _wantedId = null;
            const event = map.hasLayer(eclipseListLayer) && getAllSorted().find((e) => eventId(e) === id);
            if (event) openEvent(event, { restore: true });
            else refreshAuto();
          });
        },
      });
    }
    return {
      soloLayer,
      eclipseListLayer,
      selectEvent,
      clearSelection,
      shadowModes: SHADOW_MODES,
      getShadowMode: () => _shadowMode,
      setShadowMode,
    };
  }

  // ---- Globe View Access ----

  function liveShadowOn() {
    return !!(_pub && _loaded && _pub.map.hasLayer(_pub.soloLayer) && _pub.shadowMode() !== 'none');
  }

  // Besselian elements and display mode of the solar shadow on the ground at `date`, or null.
  function liveShadow(date) {
    const event = liveShadowOn() ? findActiveSolar(date) : null;
    return event ? { b: computeSolarShadow(date, event).b, mode: _pub.shadowMode() } : null;
  }

  // Magnitude labels of the live shadow, one per world copy.
  function liveShadowMarkers() {
    const group = _pub && _pub.shadowGroup();
    return group ? group.getLayers().filter((l) => l instanceof L.Marker) : [];
  }

  // Where the Moon is up during a lunar eclipse, as a visibility range; null outside one.
  function liveLunarRange(date) {
    if (!liveShadowOn() || findActiveSolar(date) || !findActiveLunar(date)) return null;
    const eq = Astronomy.Equator(Astronomy.Body.Moon, date, new Astronomy.Observer(0, 0, 0), false, true);
    const lng = eq.ra * 15 - Astronomy.SiderealTime(date) * 15;
    return { lat: eq.dec, lng, alt: -1.78, color: '#94a3b8', fill: 0, weight: 1, opacity: 0.55 };
  }

  // Contact curves of an event as Leaflet layers that are on no map, one world copy of each line.
  function detachedCurves(event) {
    const group = L.layerGroup();
    const viewport = _curveViewport;
    _curveViewport = null;
    _singleCopy = true;
    try {
      if (event._kind === 'solar') drawSolarContactCurves(event, group);
      else drawLunarContactCurves(event, group);
    } finally {
      _singleCopy = false;
      _curveViewport = viewport;
    }
    return group.getLayers();
  }

  return {
    init,
    liveShadow,
    liveShadowMarkers,
    liveLunarRange,
    detachedCurves,
    lunarRedness,
    ready,
    findActive,
    nextVisible: nextVisibleCached,
    classifySolar,
    solarLocalContacts: solarLocalContactsCached,
    classifyLunar,
    openEvent,
    getAllSorted,
    typeKey,

    // Records that the selected eclipse was closed by hand, so no other path takes its place.
    dismiss: () => _pub && _pub.dismiss(),

    // The eclipse whose contact curves are drawn, or null.
    selected: () => (_pub ? _pub.selected() : null),
  };
})();
