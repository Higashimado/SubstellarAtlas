/** ecliptic.js — brass ecliptic ruler traced on the map through its sub-stellar points.
 *
 * Twin rails at β = ±RAIL_HALF_DEG; ticks tiered by zoom (z≤3 solstices and equinoxes, z=4 the
 * eight seasonal markers, z≥5 all 24 solar terms plus 1° micro-ticks). Hovering a tick label
 * shows when the Sun next reaches that longitude, and clicking jumps there.
 *
 * Globals: L, GeoUtils, HitWidths; optional: I18n, TimeState, Astronomy, CelestialSearch.
 */

const Ecliptic = (() => {
  const RAD = Math.PI / 180;
  const DEG = 180 / Math.PI;
  const OBLIQUITY_DEG = 23.4393;
  const SAMPLES = 721; // 0.5° step, 0..360 inclusive
  const STEP_DEG = 360 / (SAMPLES - 1);

  const RAIL_HALF_DEG = 0.4; // rails; half-widths are degrees of β
  const MINOR_HALF_DEG = 0.9; // 15° ticks
  const MAJOR_HALF_DEG = 2.0; // 45° ticks (eight seasonal markers)
  const MICRO_HALF_DEG = 0.35; // 1° micro-ticks (just inside the rails)

  // Pixels a tick label shifts along the tangent, so its gap to the tick holds at every zoom.
  const TICK_LABEL_PX_OFFSET = 8;

  // Ecliptic-name labels sit 22.5° from each seasonal marker and 7.5° from each solar-term tick.
  const ECLIPTIC_LABEL_LAMBDAS = [22.5, 112.5, 202.5, 292.5];

  const COLOR_BRASS = '#c9a86a';
  const COLOR_CASING = '#181d23';
  const HALO = '#181d23';
  const HALO_DAY = (window.C && C.casingDay) || '#484848';
  const COLOR_BRASS_DAY = '#d4a840';

  function _S(opts) {
    return Object.assign(
      {
        pane: 'ecliptic',
        smoothFactor: 0,
        noClip: true,
        interactive: false,
      },
      opts
    );
  }
  const RAIL_CASING = _S({ color: COLOR_CASING, weight: 2.8, opacity: 1.0 });
  const RAIL_BRASS = _S({ color: COLOR_BRASS, weight: 1.0, opacity: 0.9 });
  const TICK_MINOR_CASING = _S({ color: COLOR_CASING, weight: 1.8, opacity: 1.0 });
  const TICK_MINOR_BRASS = _S({ color: COLOR_BRASS, weight: 0.7, opacity: 0.9 });
  const TICK_MAJOR_CASING = _S({ color: COLOR_CASING, weight: 2.4, opacity: 1.0 });
  const TICK_MAJOR_BRASS = _S({ color: COLOR_BRASS, weight: 1.1, opacity: 0.9 });
  const MICRO_TICK = _S({ color: COLOR_BRASS, weight: 0.4, opacity: 0.55 });
  const MICRO_HIT = {
    pane: 'ecliptic-hit',
    color: '#000',
    opacity: 0,
    weight: HitWidths.MIN,
    interactive: true,
    bubblingMouseEvents: true,
    noClip: true,
    smoothFactor: 0,
  };

  let _map = null;
  let _group = null;
  let _lastKey = '';

  // Labels are rebuilt each pass; the strokes reuse their SVG paths through pools, since playback
  // re-runs _rebuild on every tick.
  let _labelGroup = null;
  let _linePool = null;
  let _hitPool = null;
  const _reveal = GeoUtils.createRevealTracker();

  // Rail tables projected at _projT; a pan reuses them and only re-picks the copy offsets.
  let _projT = NaN;
  let _topPts0 = null;
  let _botPts0 = null;
  let _centerPts0 = null;

  // Context read by the pooled micro-tick hover bands, refreshed by every rebuild.
  let _hitDate = null;

  // Transient hover read-outs (micro-tick longitude labels) live in their own
  // group so they can be cleared independently of the memoized _group rebuild.
  let _hoverGroup = null;

  // ---- Solar-Term Time ----

  function _fmtFullTime(date) {
    if (!date || isNaN(date.getTime()) || typeof TimeState === 'undefined') return '';
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: TimeState.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const g = (t) => parts.find((p) => p.type === t).value;
    return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`;
  }

  // Next time after the app time that the Sun reaches longitude λ. Keep the search window narrow:
  // a year-wide one straddles the ±180° wrap and misses the crossing. It opens 5 days before the
  // mean-rate estimate; the Sun's uneven speed moves the arrival by up to 2 days.
  function _nextTermDate(lambda) {
    if (typeof Astronomy === 'undefined' || !Astronomy.SearchSunLongitude || !Astronomy.SunPosition) {
      return null;
    }
    const start = typeof TimeState !== 'undefined' ? TimeState.current : new Date();
    const target = ((lambda % 360) + 360) % 360;
    let ahead = (target - Astronomy.SunPosition(start).elon) % 360;
    if (ahead < 0) ahead += 360;
    const DAY_MS = 86400000;
    const estStart = new Date(start.getTime() + (ahead / (360 / 365.2422) - 5) * DAY_MS);
    const t = Astronomy.SearchSunLongitude(target, estStart, 11);
    return t ? t.date : null;
  }

  // ---- Ecliptic to Equatorial ----

  const _eps = OBLIQUITY_DEG * RAD;
  const _sinE = Math.sin(_eps);
  const _cosE = Math.cos(_eps);

  function _radecAt(lamDeg, betaDeg) {
    const lam = lamDeg * RAD,
      bet = betaDeg * RAD;
    const sinL = Math.sin(lam),
      cosL = Math.cos(lam);
    const sinB = Math.sin(bet),
      cosB = Math.cos(bet),
      tanB = sinB / cosB;
    const dec = Math.asin(sinB * _cosE + cosB * _sinE * sinL) * DEG;
    let ra = Math.atan2(sinL * _cosE - tanB * _sinE, cosL) * DEG;
    if (ra < 0) ra += 360;
    return [ra, dec];
  }

  function _buildRaDecTable(betaDeg) {
    const out = new Array(SAMPLES);
    for (let i = 0; i < SAMPLES; i++) {
      out[i] = _radecAt((i * 360) / (SAMPLES - 1), betaDeg);
    }
    return out;
  }
  const _railTop = _buildRaDecTable(+RAIL_HALF_DEG);
  const _railBot = _buildRaDecTable(-RAIL_HALF_DEG);
  const _railCenter = _buildRaDecTable(0);

  function _projectTable(table, date) {
    return GeoUtils.projectSubStellarTable(table, date);
  }

  function _unwrap(pts) {
    return GeoUtils.unwrapLngContinuity(pts);
  }

  function _visibleOffsets(base) {
    return GeoUtils.visibleWrapOffsets(base, _map);
  }

  // ---- Zoom-Tiered Tick Set ----

  function _tickSetForZoom(z) {
    if (z <= 3) {
      return [0, 90, 180, 270].map((lam) => ({ lambda: lam, isMajor: true, termIdx: lam / 15 }));
    }
    if (z === 4) {
      const out = [];
      for (let lam = 0; lam < 360; lam += 45) {
        out.push({ lambda: lam, isMajor: true, termIdx: lam / 15 });
      }
      return out;
    }
    const out = [];
    for (let k = 0; k < 24; k++) {
      const lam = k * 15;
      out.push({ lambda: lam, isMajor: lam % 45 === 0, termIdx: k });
    }
    return out;
  }

  function _showSolarTermNames(z) {
    // Zoom gate only; which locales show a term name is decided in the tick-label loop.
    return z >= 4;
  }

  function _showDegreeLabels(z) {
    return z >= 4; // all locales
  }

  function _showMicroTicks(z) {
    return z >= 5;
  }

  // Hover bands start one zoom level after the micro-ticks, where neighbouring 1° ticks separate.
  function _showMicroHit(z) {
    return z >= 6;
  }

  // Tangent angle in degrees (screen frame, y up) of the β=0 curve at λ. Clamp the index at the
  // ends, never wrap it modulo SAMPLES: the table's ends lie 360° of longitude apart.
  function _tangentAtLambda(centerPts0, lamDeg) {
    const idxRaw = Math.round(lamDeg / STEP_DEG);
    const idx = Math.max(0, Math.min(SAMPLES - 1, idxRaw));
    const lo = Math.max(0, idx - 2);
    const hi = Math.min(SAMPLES - 1, idx + 2);
    const dx = centerPts0[hi][1] - centerPts0[lo][1];
    const dy = centerPts0[hi][0] - centerPts0[lo][0];
    let angle = Math.atan2(-dy, dx) * DEG;
    if (angle > 90) angle -= 180;
    if (angle < -90) angle += 180;
    return angle;
  }

  function _adaptAt(lat, lng, date) {
    if (window._dayMaskVisible && typeof GeoUtils !== 'undefined' && GeoUtils.sunAltAtPoint) {
      const t = GeoUtils.dayStrength(GeoUtils.sunAltAtPoint(lat, lng, date));
      return { halo: GeoUtils.lerpHex(HALO, HALO_DAY, t), text: GeoUtils.lerpHex(COLOR_BRASS, COLOR_BRASS_DAY, t) };
    }
    return { halo: HALO, text: COLOR_BRASS };
  }

  // ---- Marker Builders ----

  function _placeEclipticLabel(lat, lng, angleDeg, text, date) {
    const a = _adaptAt(lat, lng, date);
    const font = 'font-family:var(--font-serif);font-size:15px;letter-spacing:0.05em;';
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
      pane: 'ecliptic-labels',
      icon: L.divIcon({ className: 'ecliptic-label', html: html, iconSize: [80, 22], iconAnchor: [40, 11] }),
      interactive: false,
      keyboard: false,
    });
  }

  function _placeTickLabel(lat, lng, angleDeg, text, date) {
    const a = _adaptAt(lat, lng, date);

    // --font-inscription carries both the degree figures and CJK solar-term names.
    const font = 'font-family:var(--font-inscription);font-size:12px;letter-spacing:0.05em;';
    const halo = 'text-shadow:0 0 6px ' + a.halo + ',0 0 3px ' + a.halo + ',0 0 1.5px ' + a.halo + ';';
    const html =
      '<span style="color:' +
      a.text +
      ';' +
      halo +
      font +
      'transform:rotate(' +
      angleDeg.toFixed(1) +
      'deg) translateX(' +
      TICK_LABEL_PX_OFFSET +
      'px);">' +
      text +
      '</span>';
    return L.marker([lat, lng], {
      pane: 'ecliptic-labels',
      icon: L.divIcon({ className: 'ecliptic-tick-label', html: html, iconSize: [0, 0], iconAnchor: [0, 0] }),
      interactive: false,
      keyboard: false,
    });
  }

  // ---- Tick-Label Interactivity ----

  // The icon div is 0×0 and the text overflows it, so the span is the hit target. Only the span
  // turns pointer events back on; the pane stays none so bodies and the map keep click priority.
  function _wireTermLabel(marker, lambda) {
    // getElement() is null until the marker is on the map, and update() may run before addTo().
    const el = marker.getElement();
    if (!el) {
      marker.once('add', () => _wireTermLabel(marker, lambda));
      return;
    }
    const span = el.querySelector('span');
    if (!span) return;
    span.style.pointerEvents = 'auto';
    span.style.cursor = 'pointer';

    // The date goes in a sibling span: growing the label span would move its transform-origin.
    let dateSpan = null;
    span.addEventListener('mouseenter', () => {
      const d = _nextTermDate(lambda);
      if (!d) return;
      if (!dateSpan) {
        dateSpan = document.createElement('span');

        // Copy the label's style, then drop one line in the label's rotated frame.
        dateSpan.style.cssText = span.style.cssText;
        dateSpan.style.pointerEvents = 'none';
        dateSpan.style.cursor = 'default';
        dateSpan.style.transform = span.style.transform + ' translateY(18px)';
        el.appendChild(dateSpan);
      }
      dateSpan.textContent = _fmtFullTime(d);
      dateSpan.style.display = '';
    });
    span.addEventListener('mouseleave', () => {
      if (dateSpan) dateSpan.style.display = 'none';
    });
    span.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const d = _nextTermDate(lambda);
      if (!d || typeof TimeState === 'undefined') return;

      // No range clamp here: jumpTo clamps to the supported time range itself.
      TimeState.jumpTo(d);
      if (typeof CelestialSearch !== 'undefined' && CelestialSearch.select) {
        CelestialSearch.select({ kind: 'sun', refKey: 'sun' }, _map);
      }
    });
  }

  function _showMicroLabel(lam, centerPts0, off, date) {
    _hoverGroup.clearLayers();
    const here = centerPts0[Math.max(0, Math.min(SAMPLES - 1, Math.round(lam / STEP_DEG)))];
    const angle = _tangentAtLambda(centerPts0, lam);
    _placeTickLabel(here[0], here[1] + off, angle, lam + '°', date).addTo(_hoverGroup);
  }

  function _rebuild(date) {
    const _z = _map ? _map.getZoom() : 0;
    const _tier = _z <= 3 ? 0 : _z <= 4 ? 1 : 2;

    // Views under 90° wide draw ticks and labels only within the viewport ± one width, keyed on
    // whole-degree bounds: ticks sit on whole λ, so the key changes exactly when one can enter or
    // leave. The rails are never culled.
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
      _topPts0 = _unwrap(_projectTable(_railTop, date));
      _botPts0 = _unwrap(_projectTable(_railBot, date));
      _centerPts0 = _unwrap(_projectTable(_railCenter, date));
    }
    const topPts0 = _topPts0;
    const botPts0 = _botPts0;
    const centerPts0 = _centerPts0;

    // The copy offsets enter the key themselves: they follow the curve's own seam longitude, which
    // drifts with sidereal time, so a pan inside one ±180° wrap can still need a different copy.
    const offsets = _visibleOffsets(topPts0);

    // The memo key MUST carry the day-veil flag (_adaptAt reads it) and the dictionary version
    // (labels are I18n lookups): either can change while the time and view stay put.
    const _dict = typeof I18n !== 'undefined' ? I18n.dictVersion() : 0;
    const _key =
      _tier +
      '|' +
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
    if (_key === _lastKey) return;
    _lastKey = _key;

    _labelGroup.clearLayers();
    _linePool.begin();
    _hitPool.begin();
    if (_hoverGroup) _hoverGroup.clearLayers();
    _hitDate = date;
    _reveal.begin();
    _drawAll(date, topPts0, botPts0, centerPts0, offsets, _cull, _spanW, _spanE);
    _linePool.end();
    _hitPool.end();

    let lo = Infinity,
      hi = -Infinity;
    for (const p of topPts0) {
      if (p[1] < lo) lo = p[1];
      if (p[1] > hi) hi = p[1];
    }
    if (offsets.length) _reveal.end(lo + Math.min(...offsets), hi + Math.max(...offsets));
    else _reveal.end(Infinity, -Infinity);
  }

  function _drawAll(date, topPts0, botPts0, centerPts0, offsets, _cull, _spanW, _spanE) {
    if (offsets.length === 0) return;

    const _inView = (lng) => !_cull || (lng >= _spanW && lng <= _spanE);

    // One sidereal-time evaluation per rebuild: the tick loops below project hundreds of points.
    const gmst = Astronomy.SiderealTime(date) * 15;
    const _subPoint = (ra, dec) => ({ lat: dec, lng: GeoUtils.normLng(ra - gmst) });

    // Both casings go down before either brass stroke, so no casing covers the other rail's brass.
    const topRuns = GeoUtils.dayStrengthRuns(topPts0, date);
    const botRuns = GeoUtils.dayStrengthRuns(botPts0, date);
    const _railSeg = (run, off) => (off === 0 ? run.pts : run.pts.map((p) => [p[0], p[1] + off]));
    for (const off of offsets) {
      for (const rail of [topRuns, botRuns])
        for (const run of rail) {
          const style = Object.assign({}, RAIL_CASING, { color: GeoUtils.lerpHex(COLOR_CASING, HALO_DAY, run.t) });
          for (const pc of _reveal.split(_railSeg(run, off))) _reveal.piece(_linePool.line(pc.pts, style), pc);
        }
      for (const rail of [topRuns, botRuns])
        for (const run of rail) {
          const style = Object.assign({}, RAIL_BRASS, { color: GeoUtils.lerpHex(COLOR_BRASS, COLOR_BRASS_DAY, run.t) });
          for (const pc of _reveal.split(_railSeg(run, off))) _reveal.piece(_linePool.line(pc.pts, style), pc);
        }
    }

    const z = _map.getZoom();
    const ticks = _tickSetForZoom(z);
    const showTerms = _showSolarTermNames(z);
    const showDegs = _showDegreeLabels(z);

    for (const t of ticks) {
      const casing = t.isMajor ? TICK_MAJOR_CASING : TICK_MINOR_CASING;
      const brass = t.isMajor ? TICK_MAJOR_BRASS : TICK_MINOR_BRASS;
      const half = t.isMajor ? MAJOR_HALF_DEG : MINOR_HALF_DEG;
      const [raT, decT] = _radecAt(t.lambda, +half);
      const [raB, decB] = _radecAt(t.lambda, -half);
      const spT = _subPoint(raT, decT);
      const spB = _subPoint(raB, decB);

      // Unwrap the endpoints against the rail centre, never on their own: subStellarPoint's
      // (−180, 180] range can place a tick in a world copy the offsets never draw.
      const idx = Math.max(0, Math.min(SAMPLES - 1, Math.round(t.lambda / STEP_DEG)));
      const refLng = centerPts0[idx][1];
      let lngT = spT.lng,
        lngB = spB.lng;
      while (lngT - refLng > 180) lngT -= 360;
      while (lngT - refLng < -180) lngT += 360;
      while (lngB - lngT > 180) lngB -= 360;
      while (lngB - lngT < -180) lngB += 360;

      // Short tick → colour the whole segment by its midpoint day strength.
      const tickT = GeoUtils.dayStrengthAtMid(
        [
          [spT.lat, lngT],
          [spB.lat, lngB],
        ],
        date
      );
      const tickCs = Object.assign({}, casing, { color: GeoUtils.lerpHex(COLOR_CASING, HALO_DAY, tickT) });
      const tickBr = Object.assign({}, brass, { color: GeoUtils.lerpHex(COLOR_BRASS, COLOR_BRASS_DAY, tickT) });
      for (const off of offsets) {
        if (!_inView((lngT + lngB) / 2 + off)) continue;
        const pts = [
          [spT.lat, lngT + off],
          [spB.lat, lngB + off],
        ];
        _reveal.mark('t' + t.lambda + ':' + off, _linePool.line(pts, tickCs));
        _reveal.mark('t' + t.lambda + ':' + off, _linePool.line(pts, tickBr));
      }

      // «45°», prefixed with the term name (立夏 = Start of Summer) where the locale has one.
      if (showDegs) {
        let labelText = t.lambda + '°';

        // Only zh and ja carry all 24 term names; other locales have the four cardinal ones, and
        // I18n.t would fall back to zh-Hans for the rest.
        const isCardinal = t.lambda === 0 || t.lambda === 90 || t.lambda === 180 || t.lambda === 270;
        const hasI18n = typeof I18n !== 'undefined';
        const queryTerm = showTerms && (isCardinal || (hasI18n && I18n.isZhOrJa && I18n.isZhOrJa()));
        if (queryTerm) {
          const termText = I18n.t('solar_term.' + t.termIdx);
          if (termText && termText !== 'solar_term.' + t.termIdx) {
            labelText = termText + ' ' + labelText;
          }
        }

        // The endpoints straddle β=0 symmetrically, so their midpoint is the tick's centre on β=0.
        const tickCenterLat = (spT.lat + spB.lat) / 2;
        const tickCenterLng = (lngT + lngB) / 2;
        const angle = _tangentAtLambda(centerPts0, t.lambda);
        for (const off of offsets) {
          if (!_inView(tickCenterLng + off)) continue;
          const mk = _placeTickLabel(tickCenterLat, tickCenterLng + off, angle, labelText, date).addTo(_labelGroup);
          _wireTermLabel(mk, t.lambda);

          // The text joins the key: a zoom that adds the term name fades the longer label in.
          _reveal.mark('d' + t.lambda + ':' + off + ':' + labelText, mk);
        }
      }
    }

    if (_showMicroTicks(z)) {
      for (let lam = 0; lam < 360; lam++) {
        if (lam % 15 === 0) continue; // drawn as a solar-term tick

        // Cull before projecting: the rail centre's longitude at this λ lies within a degree of the
        // tick, inside the span's ≥1° padding.
        if (_cull) {
          const _cl = centerPts0[Math.max(0, Math.min(SAMPLES - 1, Math.round(lam / STEP_DEG)))][1];
          let _any = false;
          for (const off of offsets) {
            if (_inView(_cl + off)) {
              _any = true;
              break;
            }
          }
          if (!_any) continue;
        }
        const [raT, decT] = _radecAt(lam, +MICRO_HALF_DEG);
        const [raB, decB] = _radecAt(lam, -MICRO_HALF_DEG);
        const spT = _subPoint(raT, decT);
        const spB = _subPoint(raB, decB);

        // Same unwrap-against-centerPts0 as the major tick loop.
        const idx = Math.max(0, Math.min(SAMPLES - 1, Math.round(lam / STEP_DEG)));
        const refLng = centerPts0[idx][1];
        let lngT = spT.lng,
          lngB = spB.lng;
        while (lngT - refLng > 180) lngT -= 360;
        while (lngT - refLng < -180) lngT += 360;
        while (lngB - lngT > 180) lngB -= 360;
        while (lngB - lngT < -180) lngB += 360;
        const microT = GeoUtils.dayStrengthAtMid(
          [
            [spT.lat, lngT],
            [spB.lat, lngB],
          ],
          date
        );
        const microStyle = Object.assign({}, MICRO_TICK, {
          color: GeoUtils.lerpHex(COLOR_BRASS, COLOR_BRASS_DAY, microT),
        });
        const wireHit = _showMicroHit(z);
        for (const off of offsets) {
          if (!_inView((lngT + lngB) / 2 + off)) continue;
          const pts = [
            [spT.lat, lngT + off],
            [spB.lat, lngB + off],
          ];
          _reveal.mark('m' + lam + ':' + off, _linePool.line(pts, microStyle));

          // Invisible hover band on the low 'ecliptic-hit' pane, so bodies and stars win any shared
          // point; bubblingMouseEvents passes clicks through to the map. A pooled band carries its
          // λ and copy offset for the shared hover handler.
          if (wireHit) {
            const hit = _hitPool.line(pts, MICRO_HIT);
            hit.eclLam = lam;
            hit.eclOff = off;
          }
        }
      }
    }

    const labelText = typeof I18n !== 'undefined' ? I18n.t('ecliptic.label') : '黄道';
    for (const lam of ECLIPTIC_LABEL_LAMBDAS) {
      const idx = Math.round(lam / STEP_DEG);
      const here = centerPts0[Math.max(0, Math.min(SAMPLES - 1, idx))];
      const angle = _tangentAtLambda(centerPts0, lam);
      for (const off of offsets) {
        if (!_inView(here[1] + off)) continue;
        _reveal.mark(
          'n' + lam + ':' + off,
          _placeEclipticLabel(here[0], here[1] + off, angle, labelText, date).addTo(_labelGroup)
        );
      }
    }
  }

  // ---- Public API ----

  function init(map) {
    if (_map) return;
    _map = map;
    if (!map.getPane('ecliptic')) {
      map.createPane('ecliptic');
      map.getPane('ecliptic').style.zIndex = '618';
      map.getPane('ecliptic').style.pointerEvents = 'none';
    }
    if (!map.getPane('ecliptic-labels')) {
      map.createPane('ecliptic-labels');
      map.getPane('ecliptic-labels').style.zIndex = '623';
      map.getPane('ecliptic-labels').style.pointerEvents = 'none';
    }

    // Micro-tick hover bands sit below the star and body panes, which keep hover priority.
    if (!map.getPane('ecliptic-hit')) {
      map.createPane('ecliptic-hit');
      map.getPane('ecliptic-hit').style.zIndex = '190';
      map.getPane('ecliptic-hit').style.pointerEvents = 'none';
    }
    _group = L.layerGroup();
    _labelGroup = L.layerGroup().addTo(_group);
    _linePool = GeoUtils.createPolylinePool(_group);
    _hitPool = GeoUtils.createPolylinePool(_group, (hit) => {
      hit
        .on('mouseover', () => _showMicroLabel(hit.eclLam, _centerPts0, hit.eclOff, _hitDate))
        .on('mouseout', () => _hoverGroup.clearLayers());
    });
    _hoverGroup = L.layerGroup().addTo(map);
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
    if (_hoverGroup) _hoverGroup.clearLayers();
  }

  function isOn() {
    return !!(_map && _group && _map.hasLayer(_group));
  }

  return { init, update, addTo, removeFrom, isOn };
})();
