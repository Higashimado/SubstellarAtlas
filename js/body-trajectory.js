/**
 * body-trajectory.js — per-body motion-trajectory overlay (analemma-style sub-point ribbon).
 *
 * Draws where a body's sub-point wanders over a time window: a translucent ribbon with a
 * thin spine, plus clickable date markers that jump the map clock to that instant.
 * Every body samples once per day at the anchor's clock time; continuous sampling would
 * let Earth's rotation smear the sub-point across every longitude.
 *
 * Public API (BodyTrajectory): init, toggle, isOn, closeAll, activeIds, update,
 *   onViewChange, refreshLocale, globeShapes.
 */

const BodyTrajectory = (function () {
  const DAY = 86400000;

  // Spec fields: span = half-window each side of the anchor; step = sample spacing; markEvery = the
  // coarsest (low-zoom) tick spacing. markEvery MUST be a multiple of step so marker
  // instants land on sampled points, including the anchor.
  const SPECS = {
    sun: { mode: 'daily', span: 183 * DAY, step: DAY, markEvery: 30 * DAY },
    moon: { mode: 'daily', span: 5 * DAY, step: DAY, markEvery: DAY },
    mercury: { mode: 'daily', span: 29 * DAY, step: DAY, markEvery: 7 * DAY },
    venus: { mode: 'daily', span: 75 * DAY, step: DAY, markEvery: 14 * DAY },
    mars: { mode: 'daily', span: 91 * DAY, step: DAY, markEvery: 30 * DAY },
    jupiter: { mode: 'daily', span: 91 * DAY, step: DAY, markEvery: 30 * DAY },
    saturn: { mode: 'daily', span: 91 * DAY, step: DAY, markEvery: 30 * DAY },
    uranus: { mode: 'daily', span: 91 * DAY, step: DAY, markEvery: 30 * DAY },
    neptune: { mode: 'daily', span: 91 * DAY, step: DAY, markEvery: 30 * DAY },
    // ±100 days shows the retrograde loop around opposition for main-belt bodies.
    ceres: { mode: 'daily', span: 100 * DAY, step: DAY, markEvery: 30 * DAY },
    pallas: { mode: 'daily', span: 100 * DAY, step: DAY, markEvery: 30 * DAY },
    vesta: { mode: 'daily', span: 100 * DAY, step: DAY, markEvery: 30 * DAY },
  };

  // Ribbon tint per body, matching its marker colour.
  const COLORS = {
    sun: '#fde68a',
    moon: '#94a3b8',
    mercury: '#a8a29e',
    venus: '#f59e0b',
    mars: '#ef4444',
    jupiter: '#f97316',
    saturn: '#eab308',
    uranus: '#9fc9dc',
    neptune: '#6ea0d8',
    // Asteroids share the on-map dot colour.
    ceres: '#d8cfbf',
    pallas: '#d8cfbf',
    vesta: '#d8cfbf',
  };

  // Comets load at runtime, so their ids carry a `comet:` prefix and share one spec and tint.
  // Match the prefix syntactically, never against a roster: `?traj=comet:12p` restores at
  // boot before the comet data has loaded.
  const COMET_SPEC = { mode: 'daily', span: 45 * DAY, step: DAY, markEvery: 15 * DAY };
  const COMET_COLOR = '#67e8f9'; // aqua

  // Whole-day tick spacings; TICK_MIN_PX is the minimum on-screen gap between ticks.
  const TICK_LADDER = [1, 2, 3, 5, 7, 10, 14, 15, 30, 60, 90];
  const TICK_MIN_PX = 80;

  function _isComet(id) {
    return typeof id === 'string' && id.slice(0, 6) === 'comet:';
  }

  function _specFor(id) {
    return SPECS[id] || (_isComet(id) ? COMET_SPEC : null);
  }

  function _colorFor(id) {
    return COLORS[id] || (_isComet(id) ? COMET_COLOR : '#cbd5e1');
  }

  const BAND_PANE = 'body-trajectory';
  const MARK_PANE = 'body-trajectory-markers';

  let _map = null;

  // id → { band, marks: LayerGroup, table: [{t,lat,lng}] (daily, drives marks),
  //        bandTable: [{lat,lng}] (densified, drives the ribbon), anchor: ms, geomKey }
  const _active = new Map();
  let _lastAnchor = null;
  let _pending = false;
  let _pendingDate = null;

  // Every sample keeps the anchor's exact time-of-day; that fixed clock time makes the analemma.
  function _buildTable(id, anchor) {
    const spec = _specFor(id);
    const t0 = anchor.getTime();
    const out = [];
    for (let dt = -spec.span; dt <= spec.span; dt += spec.step) {
      const ms = t0 + dt;
      const d = new Date(ms);
      if (TimeState.clampDate(d).getTime() !== ms) continue; // outside 2000–2099
      const sp = Planets.getSearchLatLng(id, d);
      if (!sp) continue;
      out.push({ t: ms, lat: sp.lat, lng: sp.lng });
    }
    return out;
  }

  // ---- Band Densification ----

  // Only the band gets sub-day points; the marks assume one sample per day. A sample f of a
  // day later is advanced by f·360° of longitude (a full turn, not the sidereal day) to
  // undo Earth's rotation, which rejoins both day nodes exactly.
  const DENSIFY_GAP_DEG = 2.5; // ceiling on chord length between band points
  const DENSIFY_FOLD_DEG = 1.5; // split threshold on the midpoint's deviation from its chord
  const DENSIFY_MIN_FRAC = 1 / 144; // finest sub-day step, as a fraction of a day
  const DENSIFY_MAX_DEPTH = 10; // recursion limit

  function _angGapDeg(a, b) {
    const D2R = Math.PI / 180;
    const dLng = _wrapDiff(b.lng - a.lng) * D2R;
    const la = a.lat * D2R;
    const lb = b.lat * D2R;
    const cosd = Math.sin(la) * Math.sin(lb) + Math.cos(la) * Math.cos(lb) * Math.cos(dLng);
    return Math.acos(Math.max(-1, Math.min(1, cosd))) / D2R;
  }

  // Deflection angle at vertex b: 180° minus the interior angle a–b–c on the sphere.
  // Chord length alone leaves sharp bends between short segments.
  function _foldDeg(a, b, c) {
    const D2R = Math.PI / 180;
    const bearing = (p, q) => {
      const p1 = p.lat * D2R;
      const p2 = q.lat * D2R;
      const dL = _wrapDiff(q.lng - p.lng) * D2R;
      const y = Math.sin(dL) * Math.cos(p2);
      const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dL);
      return Math.atan2(y, x);
    };
    let interior = Math.abs(bearing(b, a) - bearing(b, c)) / D2R;
    if (interior > 180) interior = 360 - interior;
    return 180 - interior;
  }

  function _sampleBand(id, tA, aLng, f) {
    const sp = Planets.getSearchLatLng(id, new Date(tA + f * DAY));
    if (!sp) return null;

    // Undo the f·360° rotation, then fold into aLng's wrap copy.
    const lng = aLng + _wrapDiff(sp.lng + f * 360 - aLng);
    return { lat: sp.lat, lng };
  }

  function _subdivideBand(id, tA, aLng, fLo, pLo, fHi, pHi, out, depth) {
    if (depth >= DENSIFY_MAX_DEPTH || fHi - fLo <= DENSIFY_MIN_FRAC) return;
    const fMid = (fLo + fHi) / 2;
    const pMid = _sampleBand(id, tA, aLng, fMid);
    if (!pMid) return;

    // Stop only once the chord is both short and near-straight.
    if (_angGapDeg(pLo, pHi) <= DENSIFY_GAP_DEG && _foldDeg(pLo, pMid, pHi) <= DENSIFY_FOLD_DEG) return;
    _subdivideBand(id, tA, aLng, fLo, pLo, fMid, pMid, out, depth + 1);
    out.push(pMid);
    _subdivideBand(id, tA, aLng, fMid, pMid, fHi, pHi, out, depth + 1);
  }

  // Comets only; every other body returns the daily base unchanged.
  function _densifyBand(id, base) {
    if (!_isComet(id) || base.length < 2) return base;
    const out = [];
    for (let i = 0; i < base.length - 1; i++) {
      const A = base[i];
      const B = base[i + 1];
      out.push({ lat: A.lat, lng: A.lng });

      // A wider gap is a dropped out-of-range sample; B is taken in A's unwrapped frame.
      if (Math.round((B.t - A.t) / DAY) === 1) {
        const pB = { lat: B.lat, lng: A.lng + _wrapDiff(B.lng - A.lng) };
        _subdivideBand(id, A.t, A.lng, 0, { lat: A.lat, lng: A.lng }, 1, pB, out, 0);
      }
    }
    const last = base[base.length - 1];
    out.push({ lat: last.lat, lng: last.lng });
    return out;
  }

  // ---- Viewport Longitude Culling ----

  // Clips each run to the visible longitude window, keeping one point past each boundary
  // so the stroke still reaches the edge.
  function _clipSegToSpan(seg, spanW, spanE) {
    const out = [];
    let cur = null;
    for (let i = 0; i < seg.length; i++) {
      const lng = seg[i][1];
      if (lng >= spanW && lng <= spanE) {
        if (!cur) {
          cur = [];
          if (i > 0) cur.push(seg[i - 1]);
        }
        cur.push(seg[i]);
      } else if (cur) {
        cur.push(seg[i]);
        out.push(cur);
        cur = null;
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  // Split a continuity-unwrapped table into runs at most 180° wide from their first point.
  // GeoUtils.visibleWrapOffsets assumes a run spans one pass around the globe. Chunks share
  // their boundary point so consecutive runs still join.
  function _chunkBySpan(pts) {
    const chunks = [];
    let start = 0;
    for (let i = 1; i < pts.length; i++) {
      if (Math.abs(pts[i][1] - pts[start][1]) > 180) {
        chunks.push(pts.slice(start, i + 1));
        start = i;
      }
    }
    chunks.push(pts.slice(start));
    return chunks;
  }

  // Longitude window (one viewport width of slack per side) for both markers and band
  // segments; both MUST use it, or a tick and label can float with no ribbon under them.
  function _cullSpan() {
    const b = _map.getBounds();
    const vw = b.getEast() - b.getWest();
    const cull = vw < 90;
    return {
      cull,
      spanW: cull ? Math.floor(b.getWest() - vw) : -Infinity,
      spanE: cull ? Math.ceil(b.getEast() + vw) : Infinity,
    };
  }

  function _renderBand(id, st) {
    st.band.clearLayers();
    const src = st.bandTable || st.table;
    if (!src || src.length < 2) return;
    const color = _colorFor(id);
    const pts = src.map((r) => [r.lat, r.lng]);
    const unw = GeoUtils.unwrapLngContinuity(pts);
    const chunks = _chunkBySpan(unw);
    const { cull, spanW, spanE } = _cullSpan();

    for (const chunk of chunks) {
      if (chunk.length < 2) continue;
      const offsets = GeoUtils.visibleWrapOffsets(chunk, _map);
      for (const off of offsets) {
        const seg = off === 0 ? chunk : chunk.map((p) => [p[0], p[1] + off]);
        const subs = cull ? _clipSegToSpan(seg, spanW, spanE) : [seg];
        for (const sub of subs) {
          if (sub.length < 2) continue;

          // Wide near-transparent wash for a soft glow, then a fine spine.
          L.polyline(sub, {
            pane: BAND_PANE,
            color: color,
            weight: 13,
            opacity: 0.09,
            lineCap: 'round',
            lineJoin: 'round',
            smoothFactor: 0,
            noClip: true,
            interactive: false,
          }).addTo(st.band);
          L.polyline(sub, {
            pane: BAND_PANE,
            color: color,
            weight: 1.2,
            opacity: 0.7,
            lineCap: 'round',
            smoothFactor: 0,
            noClip: true,
            interactive: false,
          }).addTo(st.band);
        }
      }
    }
  }

  // ---- Marker Rendering ----

  // The year is spelled out only when a marker falls outside anchorYear (st.anchor's year).
  function _fmtLabel(id, ms, anchorYear) {
    const loc = typeof I18n !== 'undefined' && I18n.getLocale ? I18n.getLocale() : 'en';
    const tz = typeof TimeState !== 'undefined' ? TimeState.timezone : undefined;
    const showYear = new Date(ms).getFullYear() !== anchorYear;
    const opts =
      _specFor(id).mode === 'cont'
        ? Object.assign(
            { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false },
            showYear ? { year: 'numeric', month: 'short', day: 'numeric' } : {}
          )
        : Object.assign({ timeZone: tz, month: 'short', day: 'numeric' }, showYear ? { year: 'numeric' } : {});
    try {
      return new Intl.DateTimeFormat(loc, opts).format(new Date(ms)).replace(/, /g, ' ');
    } catch (_) {
      return '';
    }
  }

  // Tick and date of one marker, turned angleDeg about the sub-point.
  function _tickHtml(id, ms, anchorYear, angleDeg) {
    return (
      '<span class="btraj-disk-wrap" style="--btc:' +
      _colorFor(id) +
      ';--btang:' +
      angleDeg.toFixed(1) +
      'deg"><span class="btraj-tick"></span><span class="btraj-time">' +
      _fmtLabel(id, ms, anchorYear) +
      '</span></span>'
    );
  }

  function _markerIcon(id, ms, anchorYear, angleDeg) {
    // The wrap is a zero-size point on the sub-point; tick and label rotate together by
    // the on-screen tangent. --btang MUST stay within [-90°,90°] to keep the label upright.
    return L.divIcon({
      className: 'btraj-marker',
      html: _tickHtml(id, ms, anchorYear, angleDeg),
      iconSize: null,
      iconAnchor: [0, 0],
    });
  }

  // Whether the body paints a live marker at its sub-point; if so the anchor tick is
  // suppressed. Asteroid dots and comet symbols can be absent, so their anchor tick stays.
  function _bodyPaintsMarkerNow(id, anchorMs) {
    if (
      (id === 'ceres' || id === 'pallas' || id === 'vesta') &&
      typeof Asteroids !== 'undefined' &&
      Asteroids.isDotVisible
    ) {
      return Asteroids.isDotVisible(id, new Date(anchorMs));
    }

    // A comet paints its symbol only while its layer is on.
    if (_isComet(id)) {
      return typeof Comet !== 'undefined' && Comet.isOn && Comet.isOn();
    }
    return true;
  }

  // Signed longitude delta wrapped to (-180°,180°], so +179°→-179° reads as a 2° step.
  function _wrapDiff(d) {
    return ((((d + 180) % 360) + 360) % 360) - 180;
  }

  // On-screen tangent angle (deg) of the ribbon at sample `i`, folded into [-90°,90°]:
  // the tick is symmetric under a 180° flip and the label stays upright.
  function _markAngle(tbl, i) {
    const r = tbl[i];
    const a = tbl[i - 1] || r;
    const b = tbl[i + 1] || r;
    if (a === b) return 0;
    const la = _map.latLngToLayerPoint([a.lat, r.lng + _wrapDiff(a.lng - r.lng)]);
    const lb = _map.latLngToLayerPoint([b.lat, r.lng + _wrapDiff(b.lng - r.lng)]);
    let ang = (Math.atan2(lb.y - la.y, lb.x - la.x) * 180) / Math.PI;
    if (ang > 90) ang -= 180;
    else if (ang <= -90) ang += 180;
    return ang;
  }

  // Whole-day tick spacing: the finest ladder cadence clearing TICK_MIN_PX, capped at the
  // body's markEvery. Use the median projected daily step, not the near-anchor one: a
  // retrograde stationary point has ~0 px/day there.
  function _markEveryDays(id, tbl) {
    const baseDays = Math.round(_specFor(id).markEvery / DAY);
    if (baseDays <= 1 || tbl.length < 2) return baseDays; // already daily
    const steps = [];
    for (let i = 1; i < tbl.length; i++) {
      const a = tbl[i - 1];
      const b = tbl[i];
      const pa = _map.latLngToLayerPoint([a.lat, a.lng]);
      const pb = _map.latLngToLayerPoint([b.lat, a.lng + _wrapDiff(b.lng - a.lng)]);
      steps.push(Math.hypot(pb.x - pa.x, pb.y - pa.y));
    }
    steps.sort((x, y) => x - y);
    const pxPerDay = steps[steps.length >> 1];
    if (!pxPerDay) return baseDays;
    const desired = TICK_MIN_PX / pxPerDay; // days needed to clear the min gap
    for (const d of TICK_LADDER) {
      if (d >= baseDays) return baseDays;
      if (d >= desired) return d;
    }
    return baseDays;
  }

  // Table rows that carry a tick: every markEveryDays-th day from the anchor (day 0 included unless
  // the body itself marks that spot), the nearest to the anchor first so its label wins.
  function _tickRows(id, st) {
    const tbl = st.table;
    const paintsNow = _bodyPaintsMarkerNow(id, st.anchor);
    const every = _markEveryDays(id, tbl);
    return tbl
      .map((_, i) => i)
      .filter((i) => Math.round((tbl[i].t - st.anchor) / DAY) % every === 0 && !(tbl[i].t === st.anchor && paintsNow))
      .sort((p, q) => Math.abs(tbl[p].t - st.anchor) - Math.abs(tbl[q].t - st.anchor));
  }

  // Jumps the map clock to a marker's instant; setTime clamps out-of-range jumps itself.
  function _jumpTo(ms) {
    if (typeof TimeState !== 'undefined') TimeState.setTime(new Date(ms));
  }

  function _renderMarks(id, st) {
    st.marks.clearLayers();
    if (!st.table) return;
    const offsets = GeoUtils.visibleWrapsFromBounds(_map);
    const anchorYear = new Date(st.anchor).getFullYear();
    const { cull, spanW, spanE } = _cullSpan();
    const lo = cull ? Math.max(MAP_LNG_WEST, spanW) : MAP_LNG_WEST;
    const hi = cull ? Math.min(MAP_LNG_EAST, spanE) : MAP_LNG_EAST;
    const tbl = st.table;

    // Nearest the anchor first: the label collider keeps the first-placed of two overlapping labels.
    for (const i of _tickRows(id, st)) {
      const r = tbl[i];

      // The tangent is wrap-offset invariant; compute it once per sample.
      const angle = _markAngle(tbl, i);
      for (const off of offsets) {
        const wLng = r.lng + off;
        if (wLng < lo || wLng > hi) continue;
        const m = L.marker([r.lat, wLng], {
          pane: MARK_PANE,
          icon: _markerIcon(id, r.t, anchorYear, angle),
          interactive: true,
          keyboard: false,
          bubblingMouseEvents: false,
        });

        m.on('click', (ev) => {
          L.DomEvent.stop(ev);
          _jumpTo(r.t);
        });
        m.addTo(st.marks);
      }
    }
  }

  // ---- Rebuild Orchestration ----

  function _geomKey() {
    const loc = typeof I18n !== 'undefined' && I18n.getLocale ? I18n.getLocale() : '';
    return GeoUtils.viewportRebuildKey(_map) + '|' + loc;
  }

  function _rebuildOne(id, st, date, rebuildTable) {
    if (rebuildTable || !st.table) {
      st.table = _buildTable(id, date);
      st.bandTable = _densifyBand(id, st.table);
      st.anchor = date.getTime();
      st.geomKey = null; // force geometry to follow the fresh table
    }
    const gk = _geomKey();
    if (!rebuildTable && st.geomKey === gk) return; // view + locale unchanged
    st.geomKey = gk;
    _renderBand(id, st);
    _renderMarks(id, st);
  }

  function _rebuildAll(date, rebuildTable) {
    _lastAnchor = date;
    _active.forEach((st, id) => _rebuildOne(id, st, date, rebuildTable));
  }

  // ---- Public API ----

  // Open trajectories as the globe draws them: the ribbon's samples and every tick, uncut by the
  // flat map's view. `next` is a neighbouring sample that gives the direction of the ribbon.
  function globeShapes() {
    return [..._active]
      .filter(([, st]) => st.table)
      .map(([id, st]) => {
        const tbl = st.table;
        const anchorYear = new Date(st.anchor).getFullYear();
        return {
          id,
          color: _colorFor(id),
          band: st.bandTable || tbl,
          ticks: _tickRows(id, st).map((i) => ({
            t: tbl[i].t,
            lat: tbl[i].lat,
            lng: tbl[i].lng,
            next: tbl[i + 1] || tbl[i - 1] || tbl[i],
            html: _tickHtml(id, tbl[i].t, anchorYear, 0),
            onClick: () => _jumpTo(tbl[i].t),
          })),
        };
      });
  }

  function init(map) {
    if (_map) return;
    _map = map;
    if (!map.getPane(BAND_PANE)) {
      map.createPane(BAND_PANE);
      map.getPane(BAND_PANE).style.zIndex = '619'; // above the ecliptic line, below its labels
      map.getPane(BAND_PANE).style.pointerEvents = 'none';
    }
    if (!map.getPane(MARK_PANE)) {
      map.createPane(MARK_PANE);
      map.getPane(MARK_PANE).style.zIndex = '700'; // below all body panes, above eclipse points

      // Pane stays click-through; each marker icon re-enables pointer events via CSS.
      map.getPane(MARK_PANE).style.pointerEvents = 'none';
    }

    // A discrete jump (event card, ecliptic term) clears the overlay; slider scrub, playback
    // and marker clicks go through setTime and leave open trajectories in place.
    if (typeof TimeState !== 'undefined' && TimeState.subscribeJump) {
      TimeState.subscribeJump(closeAll);
    }

    // Persist open trajectories as ?traj=mars,uranus. Register here: init MUST run before
    // AppState.applyFromURL for a restored ?traj to be honoured.
    if (typeof AppState !== 'undefined' && AppState.registerParam) {
      AppState.registerParam('traj', {
        get: () => {
          const a = activeIds();
          return a.length ? a.join(',') : null;
        },
        set: (v) => {
          v.split(',').forEach((id) => {
            if (_specFor(id) && !isOn(id)) toggle(id);
          });
        },
      });
    }
  }

  function closeAll() {
    _active.forEach((st) => {
      _map.removeLayer(st.band);
      _map.removeLayer(st.marks);
    });
    _active.clear();
  }

  // Active trajectory ids in insertion order.
  function activeIds() {
    return [..._active.keys()];
  }

  // Rebuilds immediately, bypassing the playback freeze and debounce of update.
  function toggle(id) {
    if (!_map || !_specFor(id)) return false;
    if (_active.has(id)) {
      const st = _active.get(id);
      _map.removeLayer(st.band);
      _map.removeLayer(st.marks);
      _active.delete(id);
      return false;
    }
    const st = { band: L.layerGroup(), marks: L.layerGroup(), table: null, anchor: 0, geomKey: null };
    _active.set(id, st);
    st.band.addTo(_map);
    st.marks.addTo(_map);

    // Set _lastAnchor on open: a jump-to-event toggles mid-flyTo, and onViewChange
    // MUST be able to re-render at the settled viewport.
    _lastAnchor = TimeState.current;
    _rebuildOne(id, st, _lastAnchor, true);
    return true;
  }

  function isOn(id) {
    return _active.has(id);
  }

  // Time-change hook. Frozen during playback; otherwise debounced so a burst of setTime
  // calls collapses to one rebuild.
  function update(date) {
    if (_active.size === 0) return;
    if (typeof TimeState !== 'undefined' && TimeState.isPlaying && TimeState.isPlaying()) return;
    _pendingDate = date || TimeState.current;
    if (_pending) return;
    _pending = true;
    setTimeout(() => {
      _pending = false;
      _rebuildAll(_pendingDate, true);
    }, 100);
  }

  // Pan/zoom hook: geometry only, reusing the cached sub-point tables.
  function onViewChange() {
    if (_active.size === 0 || !_lastAnchor) return;
    _rebuildAll(_lastAnchor, false);
  }

  // Locale hook: pane HTML keeps the old language until rebuilt; geomKey carries the locale.
  function refreshLocale() {
    if (_active.size === 0) return;
    _rebuildAll(_lastAnchor || TimeState.current, false);
  }

  return { init, toggle, isOn, closeAll, activeIds, update, onViewChange, refreshLocale, globeShapes };
})();
