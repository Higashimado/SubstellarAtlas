/** great-circle-layer.js — factory for single-curve great-circle overlays.
 *
 * Returns { init(map), update(date), addTo(map), removeFrom(map), isOn() }.
 *
 * cfg: sampleFn(date) → [[ra,dec],…]; colors { line, lineDay, casing, casingDay }; pane,
 * labelPane and their paneZ, labelPaneZ; labelKey (I18n key), labelFallback, labelClass;
 * optional labelCount (default 4), dashArray, weight, opacity.
 */

function createGreatCircleLayer(cfg) {
  const DEG = 180 / Math.PI;
  const LABEL_COUNT = cfg.labelCount || 4;

  let _map = null;
  let _group = null;
  let _lastKey = '';
  const _reveal = GeoUtils.createRevealTracker();

  // Sample table and its projection at _projT; a pan reuses them and only re-picks the offsets.
  let _projT = NaN;
  let _raDecTable = null;
  let _pts0 = null;

  const CASING_STYLE = {
    pane: cfg.pane,
    smoothFactor: 0,
    noClip: true,
    interactive: false,
    color: cfg.colors.casing,
    weight: 3.0,
    opacity: 1.0,
    dashArray: cfg.dashArray || '6 4',
  };
  const LINE_STYLE = {
    pane: cfg.pane,
    smoothFactor: 0,
    noClip: true,
    interactive: false,
    color: cfg.colors.line,
    weight: cfg.weight || 1.1,
    opacity: cfg.opacity || 0.55,
    dashArray: cfg.dashArray || '6 4',
  };

  function _projectTable(table, date) {
    return GeoUtils.projectSubStellarTable(table, date);
  }

  function _unwrap(pts) {
    return GeoUtils.unwrapLngContinuity(pts);
  }

  function _visibleOffsets(base) {
    return GeoUtils.visibleWrapOffsets(base, _map);
  }

  function _tangentAt(pts, idx) {
    const lo = Math.max(0, idx - 3);
    const hi = Math.min(pts.length - 1, idx + 3);
    const dx = pts[hi][1] - pts[lo][1];
    const dy = pts[hi][0] - pts[lo][0];
    let angle = Math.atan2(-dy, dx) * DEG;
    if (angle > 90) angle -= 180;
    if (angle < -90) angle += 180;
    return angle;
  }

  function _adaptAt(lat, lng, date) {
    if (window._dayMaskVisible && date && typeof GeoUtils !== 'undefined' && GeoUtils.sunAltAtPoint) {
      const t = GeoUtils.dayStrength(GeoUtils.sunAltAtPoint(lat, lng, date));
      return {
        halo: GeoUtils.lerpHex(cfg.colors.casing, cfg.colors.casingDay, t),
        text: GeoUtils.lerpHex(cfg.colors.line, cfg.colors.lineDay, t),
      };
    }
    return { halo: cfg.colors.casing, text: cfg.colors.line };
  }

  function _placeLabel(lat, lng, angleDeg, text, date) {
    const a = _adaptAt(lat, lng, date);
    const font = 'font-family:var(--font-serif);font-size:15px;letter-spacing:0.05em;';

    // Soft halo in the adaptive casing colour keeps the text legible on the bright day veil.
    const halo = 'text-shadow:0 0 6px ' + a.halo + ',0 0 3px ' + a.halo + ',0 0 1.5px ' + a.halo + ';';
    const html =
      '<span style="color:' +
      a.text +
      ';' +
      halo +
      font +
      'transform:rotate(' +
      angleDeg.toFixed(1) +
      'deg);">' +
      text +
      '</span>';
    return L.marker([lat, lng], {
      pane: cfg.labelPane,
      icon: L.divIcon({ className: cfg.labelClass || '', html, iconSize: [80, 22], iconAnchor: [40, 11] }),
      interactive: false,
      keyboard: false,
    });
  }

  // Returns the in-span sub-polylines of one run, each with one extra point past the boundary
  // so the stroke reaches the viewport edge. Split per sub-run: the curve may exit and re-enter.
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

  function _rebuild(date) {
    // Viewports narrower than 90° MUST clip the curve to the visible longitude window ± one
    // viewport width (_clipSegToSpan), else noClip draws the full circle as one heavy SVG path.
    // Wrap copies span the map's −200°…+520° range. Gate rebuilds on the integer-degree span.
    const _b = _map ? _map.getBounds() : null;
    const _vw = _b ? _b.getEast() - _b.getWest() : 360;
    const _cull = !!_b && _vw < 90;
    let _spanW = -Infinity,
      _spanE = Infinity,
      _cullKey = '';
    if (_cull) {
      _spanW = Math.floor(_b.getWest() - _vw);
      _spanE = Math.ceil(_b.getEast() + _vw);
      _cullKey = _spanW + ',' + _spanE;
    }

    if (date.getTime() !== _projT) {
      _projT = date.getTime();
      _raDecTable = cfg.sampleFn(date);
      _pts0 = _raDecTable && _raDecTable.length >= 2 ? _unwrap(_projectTable(_raDecTable, date)) : null;
    }
    const raDecTable = _raDecTable;
    const pts0 = _pts0;

    // The copy offsets enter the key themselves: they follow the curve's own seam longitude, so a
    // pan inside one ±180° wrap can still need a different copy.
    const offsets = pts0 ? _visibleOffsets(pts0) : [];

    // The memo key MUST include window._dayMaskVisible (read by _adaptAt) and the dictionary
    // version, since either changes the render while date and view stay the same.
    const _dict = typeof I18n !== 'undefined' ? I18n.dictVersion() : 0;
    const key =
      _cull +
      '|' +
      _cullKey +
      '|' +
      offsets.join(',') +
      '|' +
      date.getTime() +
      '|' +
      (window._dayMaskVisible ? 1 : 0) +
      '|' +
      _dict;
    if (key === _lastKey) return;
    _lastKey = key;

    _group.clearLayers();
    _reveal.begin();
    if (offsets.length === 0) {
      _reveal.end(Infinity, -Infinity);
      return;
    }
    const _inView = (lng) => !_cull || (lng >= _spanW && lng <= _spanE);

    const runs = GeoUtils.dayStrengthRuns(pts0, date);
    for (const off of offsets) {
      for (const run of runs) {
        const seg = off === 0 ? run.pts : run.pts.map((p) => [p[0], p[1] + off]);
        const casingColor = GeoUtils.lerpHex(cfg.colors.casing, cfg.colors.casingDay, run.t);
        const lineColor = GeoUtils.lerpHex(cfg.colors.line, cfg.colors.lineDay, run.t);
        const subs = _cull ? _clipSegToSpan(seg, _spanW, _spanE) : [seg];
        for (const sub of subs) {
          if (sub.length < 2) continue;
          for (const pc of _reveal.split(sub)) {
            if (pc.pts.length < 2) continue;
            _reveal.piece(
              L.polyline(pc.pts, Object.assign({}, CASING_STYLE, { color: casingColor })).addTo(_group),
              pc
            );
            _reveal.piece(L.polyline(pc.pts, Object.assign({}, LINE_STYLE, { color: lineColor })).addTo(_group), pc);
          }
        }
      }
    }

    const n = raDecTable.length;
    const labelText = typeof I18n !== 'undefined' ? I18n.t(cfg.labelKey) : cfg.labelFallback;
    const step = Math.floor((n - 1) / LABEL_COUNT);
    for (let k = 0; k < LABEL_COUNT; k++) {
      const idx = Math.round(step * k + step / 2);
      const pt = pts0[Math.min(idx, pts0.length - 1)];
      const angle = _tangentAt(pts0, Math.min(idx, pts0.length - 1));
      for (const off of offsets) {
        if (!_inView(pt[1] + off)) continue;
        _reveal.mark(k + ':' + off, _placeLabel(pt[0], pt[1] + off, angle, labelText, date).addTo(_group));
      }
    }

    // The curve spans its copies' extent, cut to the cull window.
    let lo = Infinity,
      hi = -Infinity;
    for (const p of pts0) {
      if (p[1] < lo) lo = p[1];
      if (p[1] > hi) hi = p[1];
    }
    _reveal.end(Math.max(_spanW, lo + Math.min(...offsets)), Math.min(_spanE, hi + Math.max(...offsets)));
  }

  function init(map) {
    if (_map) return;
    _map = map;
    if (!map.getPane(cfg.pane)) {
      map.createPane(cfg.pane);
      map.getPane(cfg.pane).style.zIndex = String(cfg.paneZ);
      map.getPane(cfg.pane).style.pointerEvents = 'none';
    }
    if (!map.getPane(cfg.labelPane)) {
      map.createPane(cfg.labelPane);
      map.getPane(cfg.labelPane).style.zIndex = String(cfg.labelPaneZ);
      map.getPane(cfg.labelPane).style.pointerEvents = 'none';
    }
    _group = L.layerGroup();
  }

  function update(date) {
    if (!_group) return;
    _rebuild(date || (typeof TimeState !== 'undefined' ? TimeState.current : new Date()));
  }

  function addTo(map) {
    if (_group && !map.hasLayer(_group)) map.addLayer(_group);
  }

  function removeFrom(map) {
    if (_group && map.hasLayer(_group)) map.removeLayer(_group);
  }

  function isOn() {
    return !!(_map && _group && _map.hasLayer(_group));
  }

  return { init, update, addTo, removeFrom, isOn };
}
