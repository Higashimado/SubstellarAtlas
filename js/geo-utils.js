/**
 * geo-utils.js — Shared geographic computation utilities.
 *
 * Longitude is east-positive; the map's world-wrap range is −200°…+520°. Unwrap longitudes
 * against the previous point, never per point on its own.
 */

const GeoUtils = (() => {
  const DEG = Math.PI / 180;

  // ` data-gloss="…"` attribute for a term label (shared themed glossary tooltip).
  function _glossAttr(slug) {
    return typeof I18n !== 'undefined' ? I18n.glossAttr(slug) : '';
  }

  // Splits at null-lng sentinels (leave a renderer gap), antimeridian jumps (|ΔLng| > 180°) and
  // polar wraps (both ends within 15° of a pole, ΔLng > 60°).
  function splitAtAntimeridian(pts) {
    const out = [];
    let cur = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p == null || p[1] == null || !isFinite(p[1])) {
        if (cur.length >= 2) out.push(cur);
        cur = [];
        continue;
      }
      if (cur.length > 0) {
        const prev = cur[cur.length - 1];
        const dLng = Math.abs(p[1] - prev[1]);
        const polarBoth = Math.abs(p[0]) > 75 && Math.abs(prev[0]) > 75;
        if (dLng > 180 || (polarBoth && dLng > 60)) {
          if (cur.length >= 2) out.push(cur);
          cur = [];
        }
      }
      cur.push(p);
    }
    if (cur.length >= 2) out.push(cur);
    return out;
  }

  // Normalises longitude to [-180, 180).
  function normLng(lng) {
    return (((lng % 360) + 540) % 360) - 180;
  }

  // Offsets k·360 for which [minLon, maxLon] intersects the world-wrap range −200…+520.
  function wrapOffsets(minLon, maxLon) {
    const offsets = [];
    for (let k = -1; k <= 2; k++) {
      const lo = k * 360 + minLon;
      const hi = k * 360 + maxLon;
      if (hi >= -200 && lo <= 520) offsets.push(k * 360);
    }
    return offsets;
  }

  // Great-circle distance in km (haversine, R = 6371 km).
  function haversine(lat1, lng1, lat2, lng2) {
    const dLat = (lat2 - lat1) * DEG;
    const dLng = (lng2 - lng1) * DEG;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.sqrt(a));
  }

  // Point distKm along a bearing from (lat, lng) on a sphere; returns [lat, lng].
  function destination(lat, lng, bearingDeg, distKm) {
    const R = 6371;
    const d = distKm / R;
    const br = bearingDeg * DEG;
    const lat1 = lat * DEG,
      lng1 = lng * DEG;
    const sinLat1 = Math.sin(lat1),
      cosLat1 = Math.cos(lat1);
    const sinD = Math.sin(d),
      cosD = Math.cos(d);
    const lat2 = Math.asin(sinLat1 * cosD + cosLat1 * sinD * Math.cos(br));
    const lng2 = lng1 + Math.atan2(Math.sin(br) * sinD * cosLat1, cosD - sinLat1 * Math.sin(lat2));
    return [lat2 / DEG, normLng(lng2 / DEG)];
  }

  // ---- Equator of Date ----

  // Catalogs hold J2000 directions, while Astronomy.SiderealTime is apparent sidereal time of
  // date: every J2000 direction MUST pass through ofDate() before the two are combined.
  const FRAME_DAYS = 30;
  const J2000_MS = Date.UTC(2000, 0, 1, 12);
  let _frame = null;

  // Rotation from J2000 to the true equator of date, constant over each 30-day bin (error < 3″)
  // so that per-star results can be cached by `id`. raShift: mean RA offset, degrees.
  // tilt: angle between the two poles, degrees.
  function skyFrame(date) {
    const id = Math.round((date.getTime() - J2000_MS) / (FRAME_DAYS * 86400000));
    if (_frame && _frame.id === id) return _frame;
    const t = Astronomy.MakeTime(new Date(J2000_MS + id * FRAME_DAYS * 86400000));
    const m = Astronomy.Rotation_EQJ_EQD(t).rot;
    const raShift = Math.atan2(m[0][1] - m[1][0], m[0][0] + m[1][1]) / DEG;
    const tilt = Math.acos(Math.min(1, m[2][2])) / DEG;
    _frame = { id, m, raShift, tilt };
    return _frame;
  }

  // J2000 direction in degrees → [ra, dec] of `frame` in degrees, ra in [0, 360).
  function ofDate(raDeg, decDeg, frame) {
    const cosDec = Math.cos(decDeg * DEG);
    const x = cosDec * Math.cos(raDeg * DEG);
    const y = cosDec * Math.sin(raDeg * DEG);
    const z = Math.sin(decDeg * DEG);
    const m = frame.m;
    const ra = Math.atan2(m[0][1] * x + m[1][1] * y + m[2][1] * z, m[0][0] * x + m[1][0] * y + m[2][0] * z) / DEG;
    const sinDec = m[0][2] * x + m[1][2] * y + m[2][2] * z;
    return [ra < 0 ? ra + 360 : ra, Math.asin(Math.max(-1, Math.min(1, sinDec))) / DEG];
  }

  // ofDate() for a catalog entry, cached on the entry as _raD and _decD until the frame changes.
  function entryOfDate(entry, raDeg, decDeg, frame) {
    if (entry._frameId !== frame.id) {
      const p = ofDate(raDeg, decDeg, frame);
      entry._raD = p[0];
      entry._decD = p[1];
      entry._frameId = frame.id;
    }
    return entry;
  }

  // Ground point {lat, lng} under a J2000 direction.
  function subStellarPoint(raDeg, decDeg, date) {
    if (typeof Astronomy === 'undefined') return null;
    const [ra, dec] = ofDate(raDeg, decDeg, skyFrame(date));
    return { lat: dec, lng: normLng(ra - Astronomy.SiderealTime(date) * 15) };
  }

  // Altitude and azimuth for the current observer; raDeg and decDeg are J2000.
  function skyObservation(raDeg, decDeg, date, body) {
    const obs = window.currentObserverLatLng;
    if (!obs || typeof Astronomy === 'undefined') return null;
    try {
      const time = Astronomy.MakeTime(date);
      const observer = new Astronomy.Observer(obs.lat, obs.lng, 0);

      // With a body: topocentric apparent altitude (parallax, aberration, refraction) so the card
      // matches the compass ray. Without: a fixed direction at infinity (stars, DSOs, moons).
      let ra, dec;
      if (body != null) {
        const equ = Astronomy.Equator(body, time, observer, true, true);
        ra = equ.ra;
        dec = equ.dec;
      } else {
        const p = ofDate(raDeg, decDeg, skyFrame(date));
        ra = p[0] / 15;
        dec = p[1];
      }
      const hor = Astronomy.Horizon(time, observer, ra, dec, 'normal');
      return { alt: hor.altitude, az: hor.azimuth, observer: obs };
    } catch (e) {
      return null;
    }
  }

  // Degrees → "d° mm′ ss″", unsigned. Rounding the total carries into minutes and degrees.
  function fmtDMS(deg) {
    const total = Math.round(Math.abs(deg) * 3600);
    const d = Math.floor(total / 3600);
    const m = Math.floor(total / 60) % 60;
    return d + '° ' + String(m).padStart(2, '0') + '′ ' + String(total % 60).padStart(2, '0') + '″';
  }

  // Right ascension degrees → "05h 03m 04s"; rounding carries into minutes and hours.
  function fmtRA(deg) {
    let h = deg / 15;
    h = ((h % 24) + 24) % 24;
    let hh = Math.floor(h);
    const mFull = (h - hh) * 60;
    let mm = Math.floor(mFull);
    let ss = Math.round((mFull - mm) * 60);
    if (ss === 60) {
      ss = 0;
      mm += 1;
    }
    if (mm === 60) {
      mm = 0;
      hh = (hh + 1) % 24;
    }
    return String(hh).padStart(2, '0') + 'h ' + String(mm).padStart(2, '0') + 'm ' + String(ss).padStart(2, '0') + 's';
  }

  // Declination: degrees → "±d° mm′ ss″".
  function fmtDec(deg) {
    return (deg < 0 ? '-' : '+') + fmtDMS(deg);
  }

  function compassDir(az) {
    const dirs = ['n', 'nne', 'ne', 'ene', 'e', 'ese', 'se', 'sse', 's', 'ssw', 'sw', 'wsw', 'w', 'wnw', 'nw', 'nnw'];
    const dir = dirs[Math.round((((az % 360) + 360) % 360) / 22.5) % 16];
    return typeof I18n !== 'undefined' ? I18n.t('compass.' + dir) : dir.toUpperCase();
  }

  function buildSkyInfoHTML(raDeg, decDeg, date, _t, body) {
    if (!_t)
      _t = function (k) {
        return k;
      };
    date = date || (typeof TimeState !== 'undefined' ? TimeState.current : new Date());
    let html = '';

    // raDeg/decDeg are J2000. A body gets the exact rotation, so the card matches its marker.
    let sub = null;
    if (body != null) {
      try {
        const t = Astronomy.MakeTime(date);
        const v = Astronomy.RotateVector(Astronomy.Rotation_EQJ_EQD(t), Astronomy.GeoVector(body, t, true));
        const lng = Math.atan2(v.y, v.x) / DEG - Astronomy.SiderealTime(t) * 15;
        sub = { lat: Math.asin(v.z / Math.hypot(v.x, v.y, v.z)) / DEG, lng: normLng(lng) };
      } catch (_) {}
    }
    if (!sub) sub = subStellarPoint(raDeg, decDeg, date);
    if (sub) {
      const ns = sub.lat >= 0 ? 'N' : 'S';
      const ew = sub.lng >= 0 ? 'E' : 'W';
      html +=
        '<div class="info-block">' +
        '<div class="info-block-title"' +
        _glossAttr('substellar_point') +
        '>' +
        _t('star.substellar_point') +
        '</div>' +
        '<div class="info-row"><span class="label"' +
        _glossAttr('latitude') +
        '>' +
        _t('star.latitude') +
        '</span><span class="value">' +
        fmtDMS(sub.lat) +
        ' ' +
        ns +
        '</span></div>' +
        '<div class="info-row"><span class="label"' +
        _glossAttr('longitude') +
        '>' +
        _t('star.longitude') +
        '</span><span class="value">' +
        fmtDMS(sub.lng) +
        ' ' +
        ew +
        '</span></div>' +
        '</div>';
    }

    const obs = skyObservation(raDeg, decDeg, date, body);
    if (obs) {
      let riseSetLine = '';
      let circumpolar = false;
      try {
        const aTime = Astronomy.MakeTime(date);
        const observer = new Astronomy.Observer(obs.observer.lat, obs.observer.lng, 0);

        // Rise/set from the real body when given: a fixed star at the Moon's current RA/Dec would
        // mistime it. Stars/DSOs use DefineStar, which takes J2000 coordinates.
        let rise, set;
        if (body != null) {
          rise = Astronomy.SearchRiseSet(body, observer, +1, aTime, 1);
          set = Astronomy.SearchRiseSet(body, observer, -1, aTime, 1);
        } else {
          Astronomy.DefineStar(Astronomy.Body.Star2, raDeg / 15, decDeg, 1000);
          rise = Astronomy.SearchRiseSet(Astronomy.Body.Star2, observer, +1, aTime, 1);
          set = Astronomy.SearchRiseSet(Astronomy.Body.Star2, observer, -1, aTime, 1);
        }
        if (!rise && !set) {
          circumpolar = true;
        } else if (rise && set) {
          const tz = typeof TimeState !== 'undefined' ? TimeState.timezone : 'UTC';
          const fmtT = function (d) {
            const parts = Intl.DateTimeFormat('en', {
              timeZone: tz,
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            }).formatToParts(d);
            return (
              parts.find(function (p) {
                return p.type === 'hour';
              }).value +
              ':' +
              parts.find(function (p) {
                return p.type === 'minute';
              }).value
            );
          };
          const riseStr = fmtT(rise.date);
          const setStr = fmtT(set.date);
          const suffix = setStr <= riseStr ? ' (' + _t('star.next_day') + ')' : '';
          riseSetLine =
            '<div class="info-row"><span class="label"' +
            _glossAttr('visible_period') +
            '>' +
            _t('star.visible_period') +
            '</span><span class="value">' +
            riseStr +
            '–' +
            setStr +
            suffix +
            '</span></div>';
        }
      } catch (_) {}
      const visTag = circumpolar
        ? obs.alt > 0
          ? _t('star.always_visible')
          : _t('star.always_invisible')
        : obs.alt > 0
          ? _t('star.visible_now')
          : _t('star.not_visible_now');
      html +=
        '<div class="info-block">' +
        '<div class="info-block-title">' +
        (function () {
          var lat = obs.observer.lat;
          var lng = normLng(obs.observer.lng);
          return (
            _t('star.from_observer') +
            ' (' +
            Math.abs(lat).toFixed(2) +
            '°' +
            (lat >= 0 ? 'N' : 'S') +
            ', ' +
            Math.abs(lng).toFixed(2) +
            '°' +
            (lng >= 0 ? 'E' : 'W') +
            ')'
          );
        })() +
        '</div>' +
        '<div class="info-row"><span class="label"' +
        _glossAttr('altitude') +
        '>' +
        _t('star.altitude') +
        '</span><span class="value">' +
        obs.alt.toFixed(1) +
        '° (' +
        visTag +
        ')</span></div>' +
        '<div class="info-row"><span class="label"' +
        _glossAttr('azimuth') +
        '>' +
        _t('star.azimuth') +
        '</span><span class="value">' +
        obs.az.toFixed(1) +
        '° (' +
        compassDir(obs.az) +
        ')</span></div>' +
        riseSetLine +
        '</div>';
    }

    return html;
  }

  // Attribution footer for info cards. `sources` is [{ name, url }] joined by ' · '; falsy
  // entries are skipped.
  function cardCredits(sources) {
    const parts = (sources || []).filter(Boolean).map(function (s) {
      return s.url ? '<a href="' + s.url + '" target="_blank" rel="noopener">' + s.name + '</a>' : s.name;
    });
    if (!parts.length) return '';
    const label = typeof I18n !== 'undefined' ? I18n.t('credits.card') : 'Source: ';
    return '<div class="card-credits">' + label + parts.join(' · ') + '</div>';
  }

  function sunAltAtPoint(lat, lng, date) {
    if (typeof window.getSubsolarLatLng !== 'function') return 0;
    const ss = window.getSubsolarLatLng(date);
    const sinAlt =
      Math.sin(lat * DEG) * Math.sin(ss.lat * DEG) +
      Math.cos(lat * DEG) * Math.cos(ss.lat * DEG) * Math.cos((lng - ss.lng) * DEG);
    return Math.asin(Math.max(-1, Math.min(1, sinAlt))) / DEG;
  }

  function dayStrength(altDeg) {
    const t = Math.max(0, Math.min(1, (altDeg + 18) / 18));
    return t * t * (3 - 2 * t);
  }

  function lerpHex(c0, c1, t) {
    const p = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
    const a = p(c0),
      b = p(c1);
    const r = Math.round(a[0] + (b[0] - a[0]) * t);
    const g = Math.round(a[1] + (b[1] - a[1]) * t);
    const bl = Math.round(a[2] + (b[2] - a[2]) * t);
    return '#' + ((1 << 24) | (r << 16) | (g << 8) | bl).toString(16).slice(1);
  }

  // Splits an unwrapped polyline into runs of near-constant dayStrength: [{ pts, t }], t 0 (night)
  // to 1 (day). Adjacent runs share a boundary vertex. Day mask hidden or no date: one run, t=0.
  // The altitude formula is inlined: per-point sunAltAtPoint would repeat the subsolar lookup.
  function dayStrengthRuns(pts, date, bucket) {
    bucket = bucket || 0.15;
    if (!pts || pts.length < 2 || !window._dayMaskVisible || !date || typeof window.getSubsolarLatLng !== 'function') {
      return [{ pts: pts || [], t: 0 }];
    }
    const ss = window.getSubsolarLatLng(date);
    const sinSs = Math.sin(ss.lat * DEG),
      cosSs = Math.cos(ss.lat * DEG);
    const ssLng = ss.lng * DEG;
    const strengthAt = (lat, lng) => {
      const sinAlt = Math.sin(lat * DEG) * sinSs + Math.cos(lat * DEG) * cosSs * Math.cos(lng * DEG - ssLng);
      const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt))) / DEG;
      return dayStrength(alt);
    };
    const bIdx = (p) => Math.round(strengthAt(p[0], p[1]) / bucket);
    const mkRun = (seg) => {
      const m = seg[Math.floor(seg.length / 2)];
      return { pts: seg, t: strengthAt(m[0], m[1]) };
    };
    const runs = [];
    let curIdx = bIdx(pts[0]);
    let start = 0;
    for (let i = 1; i < pts.length; i++) {
      const idx = bIdx(pts[i]);
      if (idx !== curIdx) {
        runs.push(mkRun(pts.slice(start, i + 1)));
        start = i;
        curIdx = idx;
      }
    }
    runs.push(mkRun(pts.slice(start)));
    return runs;
  }

  // dayStrength at a short segment's midpoint; 0 when the day mask is hidden.
  function dayStrengthAtMid(pts, date) {
    if (!pts || !pts.length || !window._dayMaskVisible || !date || typeof window.getSubsolarLatLng !== 'function')
      return 0;
    const m = pts[Math.floor(pts.length / 2)];
    return dayStrength(sunAltAtPoint(m[0], m[1], date));
  }

  // Wrap offsets from [-720, -360, 0, 360, 720] whose lng range, widened by padDeg (default 0),
  // intersects the viewport. MUST equal visibleWrapsFromBounds in map.js.
  function visibleWrapsFromBounds(m, padDeg) {
    if (!m || typeof m.getBounds !== 'function') return [0];
    const pad = padDeg || 0;
    const b = m.getBounds();
    const west = b.getWest() - pad,
      east = b.getEast() + pad;
    const ALL = [-720, -360, 0, 360, 720];
    const out = [];
    for (let i = 0; i < ALL.length; i++) {
      const off = ALL[i];
      if (off + 180 >= west && off - 180 <= east) out.push(off);
    }
    return out.length ? out : [0];
  }

  // Screen pixels the view centre may drift before viewportRebuildKey changes.
  const REBUILD_BUCKET_PX = 256;

  // Rebuild key for viewport-culled overlays. Wraps alone change only across 360° copies, so a
  // 256px viewport bucket is added when the viewport spans less than 360°; full-globe views
  // stay viewport-agnostic.
  function viewportRebuildKey(m) {
    const wraps = visibleWrapsFromBounds(m).join(',');
    if (!m || typeof m.getBounds !== 'function') return wraps;
    const b = m.getBounds();
    if (b.getEast() - b.getWest() >= 360) return wraps;
    const ctr = m.project(m.getCenter());
    return (
      wraps +
      '|' +
      m.getZoom() +
      ':' +
      Math.round(ctr.x / REBUILD_BUCKET_PX) +
      ':' +
      Math.round(ctr.y / REBUILD_BUCKET_PX)
    );
  }

  // Degrees of longitude in one rebuild bucket at the current zoom. A layer gated by
  // viewportRebuildKey MUST cull with at least this much slack per side, or a pan that stays
  // inside one bucket exposes a strip the last rebuild skipped.
  function rebuildSlackDeg(m) {
    if (!m || typeof m.getZoom !== 'function') return 0;
    return (REBUILD_BUCKET_PX * 360) / (256 * Math.pow(2, m.getZoom()));
  }

  // ---- Great-Circle Overlay Helpers ----
  // Projects an of-date [[ra,dec],…] table to [[lat,lng],…] ground points at `date`. Sidereal time
  // is evaluated once: per-row subStellarPoint calls would repeat it hundreds of times per tick.
  function projectSubStellarTable(table, date) {
    const gmst = Astronomy.SiderealTime(date) * 15;
    const pts = new Array(table.length);
    for (let i = 0; i < table.length; i++) {
      pts[i] = [table[i][1], normLng(table[i][0] - gmst)];
    }
    return pts;
  }

  // Each point takes the ±360 representative of its longitude nearest its predecessor, so a
  // curve crossing the antimeridian stays continuous.
  function unwrapLngContinuity(pts) {
    const out = new Array(pts.length);
    out[0] = pts[0];
    let prev = pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      let lng = pts[i][1];
      while (lng - prev > 180) lng -= 360;
      while (lng - prev < -180) lng += 360;
      out[i] = [pts[i][0], lng];
      prev = lng;
    }
    return out;
  }

  // World-copy offsets (multiples of 360°) at which `base` overlaps the viewport widened by one
  // viewport width per side, clamped to MAP_LNG_WEST/EAST (−200…+520). The slack draws the next
  // copy ahead of a drag and exceeds the 256px bucket of viewportRebuildKey. `map` may be null.
  function visibleWrapOffsets(base, map) {
    let W = typeof MAP_LNG_WEST !== 'undefined' ? MAP_LNG_WEST : -200;
    let E = typeof MAP_LNG_EAST !== 'undefined' ? MAP_LNG_EAST : 520;
    if (map) {
      const b = map.getBounds();
      const span = b.getEast() - b.getWest();
      W = Math.max(W, b.getWest() - span);
      E = Math.min(E, b.getEast() + span);
    }
    let lo = Infinity,
      hi = -Infinity;
    for (let i = 0; i < base.length; i++) {
      const x = base[i][1];
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    const out = [];
    for (let w = -2; w <= 2; w++) {
      const off = w * 360;
      if (hi + off < W - 1 || lo + off > E + 1) continue;
      out.push(off);
    }
    return out.length ? out : [0];
  }

  // ---- Polyline Pool ----

  // Reuses the polylines of `group` slot by slot in draw order across rebuilds. Every polyline in
  // one pool MUST share pane and interactivity, which setStyle cannot change. onCreate(polyline)
  // runs once per new slot.
  function createPolylinePool(group, onCreate) {
    const pool = [];
    let used = 0;
    return {
      begin() {
        used = 0;
      },
      line(latlngs, style) {
        let pl = pool[used];
        if (pl) {
          pl.setLatLngs(latlngs);
          const o = pl.options;
          if (o.color !== style.color || o.weight !== style.weight || o.opacity !== style.opacity) pl.setStyle(style);
        } else {
          pl = L.polyline(latlngs, style).addTo(group);
          pool.push(pl);
          if (onCreate) onCreate(pl);
        }
        used++;
        return pl;
      },

      // Drops the slots this rebuild did not use.
      end() {
        while (pool.length > used) group.removeLayer(pool.pop());
      },
    };
  }

  // ---- Settle Reveal ----

  // A zoom or pan settle rebuilds sky overlays wholesale, so the part a culled build had not drawn
  // appears in one frame. While settling() runs, newly drawn pieces fade in instead; time steps and
  // toggles rebuild outside it and stay instant.
  let _settleDepth = 0;
  let _pendingReveal = [];

  // Paths fading in, keyed to their box: { box, g, observer, closed }.
  const _boxed = new Map();
  const REVEAL_BOX_MAX_MS = 1000;

  function settling(fn) {
    _settleDepth++;
    try {
      return fn();
    } finally {
      if (--_settleDepth === 0) _flushReveals();
    }
  }

  function isSettling() {
    return _settleDepth > 0;
  }

  // One-shot CSS fade-in; the class comes off at animationend, so a later re-insertion does not
  // replay it.
  function _fadeEl(el) {
    if (el.classList.contains('sky-reveal')) return;
    el.classList.add('sky-reveal');
    el.addEventListener('animationend', () => el.classList.remove('sky-reveal'), { once: true });
  }

  // Fades a layer's element in; during a settle it is queued until the settle ends.
  function revealLayer(layer) {
    const el = layer && layer.getElement && layer.getElement();
    if (!el) return;
    if (_settleDepth > 0) _pendingReveal.push(el);
    else _fadeEl(el);
  }

  // HTML labels fade one by one. SVG paths cannot: any opacity change inside an <svg> repaints all
  // of it every frame. A settle's new paths move into a twin <svg> in a box div beside their own,
  // and the box fades as one layer.
  function _flushReveals() {
    if (_reducedMotion()) {
      _pendingReveal = [];
      return;
    }
    const bySvg = new Map();
    for (const el of _pendingReveal) {
      if (!el.isConnected) continue;
      const svg = el instanceof SVGElement ? el.ownerSVGElement : null;
      if (!svg) {
        _fadeEl(el);
        continue;
      }
      if (!bySvg.has(svg)) bySvg.set(svg, []);
      bySvg.get(svg).push(el);
    }
    _pendingReveal = [];
    for (const [svg, paths] of bySvg) _boxPaths(svg, paths);
  }

  function _reducedMotion() {
    return typeof LayerFade !== 'undefined' && LayerFade.reducedMotion();
  }

  function _boxPaths(svg, paths) {
    const home = svg.firstChild;
    if (!home) return;
    const twin = svg.cloneNode(false);
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    twin.appendChild(g);
    const box = document.createElement('div');
    box.className = 'sky-reveal-box sky-reveal';
    box.appendChild(twin);
    svg.parentNode.insertBefore(box, svg.nextSibling);

    // The renderer moves and resizes its <svg> on each view change, the zoom animation included;
    // mirroring each changed attribute keeps the twin's coordinate frame identical.
    const observer = new MutationObserver((records) => {
      for (const { attributeName: name } of records) {
        const value = svg.getAttribute(name);
        if (value === null) twin.removeAttribute(name);
        else twin.setAttribute(name, value);
      }
    });
    observer.observe(svg, { attributes: true });

    // A placeholder holds each path's place, so the paths return in their original paint order.
    const rec = { box, g, observer };
    const frag = document.createDocumentFragment();
    for (const p of paths) {
      if (_boxed.has(p)) continue;
      p._revealHold = document.createComment('');
      p.replaceWith(p._revealHold);
      frag.appendChild(p);
      _boxed.set(p, rec);
    }
    g.appendChild(frag);

    // The timer covers a page whose animations never end, e.g. one in a hidden tab.
    box.addEventListener('animationend', () => _closeBox(rec), { once: true });
    setTimeout(() => _closeBox(rec), REVEAL_BOX_MAX_MS);
  }

  // Returns one path to its placeholder; a path the renderer removed meanwhile drops it.
  function _unbox(p) {
    const rec = _boxed.get(p);
    if (!rec) return;
    _boxed.delete(p);
    const hold = p._revealHold;
    p._revealHold = null;
    if (p.parentNode === rec.g) hold.replaceWith(p);
    else hold.remove();
  }

  function _closeBox(rec) {
    if (rec.closed) return;
    rec.closed = true;
    rec.observer.disconnect();
    for (const p of [...rec.g.childNodes]) _unbox(p);
    for (const [p, r] of _boxed) if (r === rec) _unbox(p);
    rec.box.remove();
  }

  // Cuts a polyline at longitudes W and E, interpolating a vertex on each crossing so the pieces
  // abut without overlap. Returns [{ pts, inside }] in draw order.
  function _splitAtSpan(pts, W, E) {
    const P = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const cuts = [];
      for (const x of [W, E]) {
        if ((a[1] - x) * (b[1] - x) < 0) cuts.push((x - a[1]) / (b[1] - a[1]));
      }
      cuts.sort((p, q) => p - q);
      for (const t of cuts) P.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      P.push(b);
    }

    // Classify by segment midpoint, which a vertex sitting exactly on W or E cannot mislead.
    const out = [];
    let cur = [P[0]];
    let curIn = null;
    for (let i = 1; i < P.length; i++) {
      const mid = (P[i - 1][1] + P[i][1]) / 2;
      const inside = mid >= W && mid <= E;
      if (curIn === null) curIn = inside;
      else if (inside !== curIn) {
        out.push({ pts: cur, inside: curIn });
        cur = [P[i - 1]];
        curIn = inside;
      }
      cur.push(P[i]);
    }
    out.push({ pts: cur, inside: curIn !== false });
    return out;
  }

  // Per-layer memory of the previous build. Ticks and labels are matched by identity key; rails and
  // curves by the longitude window [west, east] the previous build drew them across.
  function createRevealTracker() {
    let prevKeys = null;
    let keys = new Set();
    let prevSpan = null;

    // A pooled path may come back holding an old piece while its last fade still runs; end its fade
    // so it shows at once.
    function settle(layer, fresh) {
      if (fresh && _settleDepth > 0) {
        revealLayer(layer);
        return;
      }

      // Runs for every piece of every time-step rebuild, so it writes nothing that is not set:
      // classList.remove rewrites the class attribute even when the token is absent.
      const el = layer && layer.getElement && layer.getElement();
      if (!el) return;
      if (el.classList.contains('sky-reveal')) el.classList.remove('sky-reveal');
      if (_boxed.size) _unbox(el);
    }

    return {
      begin() {
        keys = new Set();
      },

      // Records a keyed piece; on a settle it fades in when the previous build lacked the key.
      mark(key, layer) {
        keys.add(key);
        settle(layer, prevKeys !== null && !prevKeys.has(key));
        return layer;
      },

      // Pieces of a rail polyline; outside the previous window they fade in on a settle. Outside a
      // settle the polyline comes back whole.
      split(pts) {
        if (_settleDepth === 0 || !prevSpan || pts.length < 2) return [{ pts, inside: true }];
        return _splitAtSpan(pts, prevSpan[0], prevSpan[1]);
      },

      // Draws a piece returned by split().
      piece(layer, piece) {
        settle(layer, !piece.inside);
        return layer;
      },

      // west and east bound what this build drew its rails across.
      end(west, east) {
        prevKeys = keys;
        prevSpan = [west, east];
      },
    };
  }

  // ---- Sky Drift ----

  // A star-fixed point sits at longitude RA − GMST, so a time step shifts all star-fixed overlays
  // by one pixel offset; the panes translate by it instead of rebuilding. The panes MUST hold
  // nothing else and MUST NOT carry a clip-path (it would travel with them).
  function createSkyDrift(map, paneNames) {
    let baseGmst = null;
    let baseZoom = null;
    let baseOriginX = 0;
    let dx = 0;

    function apply(px) {
      dx = px;
      const t = px ? 'translate3d(' + px + 'px,0,0)' : '';
      for (const name of paneNames) {
        const pane = map.getPane(name);
        if (!pane) continue;
        pane.style.transform = t;

        // Read by consumers that place elements from layer points, e.g. the label collider.
        pane._driftX = px;
      }
    }

    function reach() {
      return Math.min(REBUILD_BUCKET_PX * 0.75, map.getSize().x * 0.4);
    }

    // Pixel offset of the drawn geometry from the viewport it was culled to.
    function lag() {
      return map.getPixelBounds().min.x - baseOriginX - dx;
    }

    return {
      // Records the GMST and view a full build drew for, and clears the offset.
      reset(gmst) {
        baseGmst = gmst;
        baseZoom = map.getZoom();
        baseOriginX = map.getPixelBounds().min.x;
        if (dx) apply(0);
      },

      // Translates the panes to `gmst`; false when the owner must rebuild instead.
      shift(gmst) {
        if (baseGmst === null || map.getZoom() !== baseZoom) return false;
        const dLng = -(((((gmst - baseGmst) % 360) + 540) % 360) - 180);
        const px = (dLng * 256 * Math.pow(2, baseZoom)) / 360;
        if (Math.abs(map.getPixelBounds().min.x - baseOriginX - px) > reach()) return false;
        apply(px);
        return true;
      },

      // Current offset in px; 0 when the panes show their geometry where it was built.
      offset() {
        return dx;
      },

      // Whether the drifted geometry still spans the viewport after a pan.
      covers() {
        return Math.abs(lag()) <= reach();
      },
    };
  }

  return {
    splitAtAntimeridian,
    normLng,
    wrapOffsets,
    haversine,
    destination,
    skyFrame,
    ofDate,
    entryOfDate,
    subStellarPoint,
    skyObservation,
    fmtDMS,
    fmtRA,
    fmtDec,
    compassDir,
    buildSkyInfoHTML,
    skyObservation,
    cardCredits,
    sunAltAtPoint,
    dayStrength,
    lerpHex,
    dayStrengthRuns,
    dayStrengthAtMid,
    visibleWrapsFromBounds,
    viewportRebuildKey,
    rebuildSlackDeg,
    projectSubStellarTable,
    unwrapLngContinuity,
    visibleWrapOffsets,
    createPolylinePool,
    settling,
    isSettling,
    revealLayer,
    createRevealTracker,
    createSkyDrift,
  };
})();
