/**
 * sidebar.js — Dual location-info sidebars: the right panel inspects the clicked point
 * (sun/moon/planet almanac, galactic core, eclipses, satellites), the left panel browses the
 * eclipse list and detail.
 */

const Sidebar = (() => {
  const _t =
    typeof I18n !== 'undefined'
      ? I18n.t.bind(I18n)
      : function (k) {
          return k;
        };

  // ` data-gloss="…"` attribute (by slug) for a term label; works on HTML and SVG elements.
  const _glossAttr =
    typeof I18n !== 'undefined'
      ? I18n.glossAttr.bind(I18n)
      : function () {
          return '';
        };

  // Raw glossary text, for row() tips that build the attribute themselves.
  const _gloss =
    typeof I18n !== 'undefined'
      ? I18n.gloss.bind(I18n)
      : function () {
          return '';
        };

  // ` data-gloss="…"` attribute from already-translated text (not a slug).
  function _glossTip(text) {
    if (!text) return '';
    const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    return ' data-gloss="' + esc + '"';
  }

  let _lat = null;
  let _lng = null;

  let _weatherData = null; // last fetched weather payload
  let _weatherInitDate = null;

  // ---- Dual-Sidebar State Machine ----

  // Left browses (eclipse list), right inspects (clicked location, eclipse detail).
  // manualOverride false (set by a manual close) suppresses autoOpen until a manual
  // reopen or the opening layer going off→on.
  const sidebarState = {
    left: { open: false, manualOverride: null },
    right: { open: false, manualOverride: null },
  };

  const elLeft = () => document.getElementById('sidebar-left');
  const elRight = () => document.getElementById('sidebar-right');
  const contentLeft = () => document.getElementById('sidebar-left-content');
  const contentRight = () => document.getElementById('sidebar-right-content');

  // The "visible here" switches of the two event lists, and the place they were last applied to.
  let _eclHere = false;
  let _pevHere = false;
  let _herePlaced = '';
  let _hereTimer = null;
  const elFor = (side) => (side === 'left' ? elLeft() : elRight());

  // Left handle follows the eclipse/planets/moon layers, right follows the observer pin or lock.
  // A handle stays visible while its panel is open so an emptied panel can still be collapsed;
  // the transitionend hook in wireToggles hides it once the panel has retracted.
  function _updateHandleVisibility() {
    const eclipseOn = typeof AppState !== 'undefined' && AppState.isLayerOn && AppState.isLayerOn('eclipse');
    const planetsOn = typeof AppState !== 'undefined' && AppState.isLayerOn && AppState.isLayerOn('planets');

    // The planet-events list rides either the planets or the moon layer.
    const moonOn = typeof AppState !== 'undefined' && AppState.isLayerOn && AppState.isLayerOn('moon');
    const pinOn =
      !!window.currentObserverLatLng || !!(typeof Observer !== 'undefined' && Observer.isLocked && Observer.isLocked());
    const leftEl = elLeft();
    const rightEl = elRight();
    if (leftEl)
      leftEl.dataset.hasContent = eclipseOn || planetsOn || moonOn || sidebarState.left.open ? 'true' : 'false';
    if (rightEl) rightEl.dataset.hasContent = pinOn || sidebarState.right.open ? 'true' : 'false';
    if (typeof Sheet !== 'undefined') Sheet.setClaims(eclipseOn || planetsOn || moonOn, pinOn);
    _syncHere();
  }

  function setSidebar(side, open, source = 'auto') {
    const aside = elFor(side);
    if (!aside) return;
    if (open && typeof Sheet !== 'undefined' && Sheet.declines(side, source)) return;

    aside.dataset.state = open ? 'open' : 'closed';
    const content = document.getElementById('sidebar-' + side + '-content');
    if (content) content.inert = !open;
    const toggle = aside.querySelector('.sidebar-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', String(open));

    sidebarState[side].open = open;

    if (source === 'manual') {
      // User closed → suppress autoOpen; user opened → reset suppression
      sidebarState[side].manualOverride = open ? null : false;
    }

    // Before the exclusivity below, so that the sheet turns to the new page without going down.
    if (typeof Sheet !== 'undefined') Sheet.onSidebar(side, open);

    // Mobile exclusivity: open one closes the other
    if (open && window.matchMedia('(max-width: 768px)').matches) {
      const other = side === 'left' ? 'right' : 'left';
      if (sidebarState[other].open) {
        setSidebar(other, false, 'auto');
      }
    }

    if (typeof AppState !== 'undefined') AppState.touch();

    if (side === 'left' && open) _followClock();

    // The right panel's time-dependent content is cached HTML and its TimeState.subscribe is
    // gated on the panel being open, so re-render on open to avoid stale times.
    // Reuse the authoritative observer location.
    if (side === 'right' && open) {
      const o = typeof window !== 'undefined' ? window.currentObserverLatLng : null;
      const rLat = o ? o.lat : _lat;
      const rLng = o ? o.lng : _lng;
      if (rLat !== null) {
        _lat = rLat;
        _lng = rLng;
        render(rLat, rLng, TimeState.current);
      }
    }
  }

  // Layer → sidebar autoOpen mapping. Both eclipse-list and planet-events share
  // the left panel; the owner arbiter (below) resolves contention by priority.
  const LAYERS = {
    'eclipse-list': { defaultPanel: 'left', autoOpen: true },
    'planet-events': { defaultPanel: 'left', autoOpen: true },
  };

  function onLayerToggle(layerId, isOn) {
    const meta = LAYERS[layerId];
    if (!meta || !meta.defaultPanel) return;
    if (isOn) {
      // Turning a layer on always opens its panel: clear the manualOverride left by closing the
      // panel by hand while another layer was on.
      if (meta.autoOpen) {
        // Its list may still be loading; the panel must not ask for the layer just turned on.
        if (meta.defaultPanel === 'left' && !_leftOwner()) _showWaitingLeft();
        sidebarState[meta.defaultPanel].manualOverride = null;
        setSidebar(meta.defaultPanel, true, 'auto');
      }
    } else {
      // Release this layer's claim, then re-render whatever still owns the panel.
      if (layerId === 'eclipse-list') {
        _eclipseListCtrl = null;
        _eclipseListOnSelect = null;
      } else if (layerId === 'planet-events') {
        _planetListCtrl = null;
        _planetListOnSelect = null;
      }
      if (_leftFront === layerId) _leftFront = null; // released front yields to the survivor
      _renderLeftOwner();

      // Close the drawer only when no claimant remains on this panel.
      if (meta.defaultPanel === 'left' ? _leftOwner() == null : true) {
        sidebarState[meta.defaultPanel].manualOverride = null;
        setSidebar(meta.defaultPanel, false, 'auto');
      }
    }
    _updateHandleVisibility();
  }

  // What each panel says before it has anything to show; data-i18n keeps the words in the current
  // language.
  function _emptyPanel(textKey, buttonsHtml) {
    return (
      `<div class="panel-empty"><p data-i18n="${textKey}">${_t(textKey)}</p>` +
      `<div class="panel-empty-actions">${buttonsHtml}</div></div>`
    );
  }

  function _showEmptyLeft() {
    const content = contentLeft();
    if (!content) return;
    const layerBtn = (id, key) =>
      `<button type="button" class="panel-empty-btn" data-turn-on="${id}" data-i18n="${key}">${_t(key)}</button>`;
    content.innerHTML = _emptyPanel(
      'events.empty',
      layerBtn('eclipse', 'layer.eclipse') + layerBtn('planets', 'layer.planets')
    );
    content.querySelectorAll('[data-turn-on]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const toggle = document.querySelector(`.layer-btn[data-layer="${btn.dataset.turnOn}"]`);
        if (toggle) toggle.click();
      });
    });
  }

  function _showWaitingLeft() {
    const content = contentLeft();
    if (!content) return;
    content.innerHTML = `<div class="panel-empty panel-wait"><p data-i18n="popup.loading">${_t('popup.loading')}</p></div>`;
  }

  function _showEmptyRight() {
    const content = contentRight();
    if (!content) return;
    content.innerHTML = _emptyPanel(
      'place.empty',
      `<button type="button" class="panel-empty-btn" data-i18n="sidebar.locate">${_t('sidebar.locate')}</button>`
    );
    const btn = content.querySelector('.panel-empty-btn');
    btn.addEventListener('click', () => _geoLocate(btn));
  }

  function wireToggles() {
    registerUrlParams();
    _showEmptyLeft();
    _showEmptyRight();
    document.querySelectorAll('.sidebar-toggle').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const aside = e.currentTarget.closest('.sidebar');
        const side = aside.classList.contains('sidebar--left') ? 'left' : 'right';

        // Tap only: an edge-swipe to open would clash with the browser's back/forward edge gesture.
        setSidebar(side, !sidebarState[side].open, 'manual');
      });
    });

    // Re-evaluate handle visibility once a collapse slide ends, so a content-less retracted
    // panel drops its handle.
    ['left', 'right'].forEach((side) => {
      const aside = elFor(side);
      if (!aside) return;
      aside.addEventListener('transitionend', (e) => {
        if (e.propertyName === 'transform' && !sidebarState[side].open) _updateHandleVisibility();
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireToggles);
  } else {
    wireToggles();
  }

  // ---- Formatting Helpers ----

  function toDMS(deg, isLat) {
    // Longitude may arrive in a wrapped world copy (the map spans -200°…520°, e.g. 431°E);
    // fold it back to [-180,180).
    if (!isLat) deg = GeoUtils.normLng(deg);
    const abs = Math.abs(deg);
    let d = Math.floor(abs);
    const mFull = (abs - d) * 60;
    let m = Math.floor(mFull);
    let s = Math.round((mFull - m) * 60);
    if (s === 60) {
      s = 0;
      m += 1;
    }
    if (m === 60) {
      m = 0;
      d += 1;
    }
    const dir = isLat ? (deg >= 0 ? 'N' : 'S') : deg >= 0 ? 'E' : 'W';
    return `${d}°${m}′${s}″${dir}`;
  }

  function fmtTime(date) {
    return TimeState.formatTime(date, false);
  }

  // A labelled info row; `tip` becomes a data-gloss hover card on the label. A closing degree sign
  // hangs past the edge, so the digits end where those of the times above and below end.
  function row(label, value, tip = '', valueClass = 'data-value') {
    const titleAttr = _glossTip(tip);
    const shown = value.replace(/°$/, '<span class="deg-hang">°</span>');
    return (
      `<div class="info-row">` +
      `<span class="label"${titleAttr}>${label}</span>` +
      `<span class="value ${valueClass}">${shown}</span>` +
      `</div>`
    );
  }

  // ` data-time="<ISO>"` for a valid Date, '' otherwise; marks a click-to-jump target.
  function timeAttr(date) {
    return date && !isNaN(date.getTime()) ? ` data-time="${date.toISOString()}"` : '';
  }

  // Clickable-time variant of row(): clicking the value jumps the app clock (TimeState.resetTo)
  // to that instant. Null or invalid dates give a plain value.
  function timeRow(label, date, tip = '') {
    const titleAttr = _glossTip(tip);
    const valid = date && !isNaN(date.getTime());
    const cls = 'value data-value' + (valid ? ' time-jump' : '');
    return (
      `<div class="info-row">` +
      `<span class="label"${titleAttr}>${label}</span>` +
      `<span class="${cls}"${timeAttr(date)}>${fmtTime(date)}</span>` +
      `</div>`
    );
  }

  // A standalone clickable time fragment (for inline use, e.g. window ranges).
  function timeJump(date) {
    const valid = date && !isNaN(date.getTime());
    return `<span class="${valid ? 'time-jump' : ''}"${timeAttr(date)}>${fmtTime(date)}</span>`;
  }

  // A time RANGE as one jump target: a single data-time at the midpoint, no nested data-time.
  // Any invalid endpoint gives plain text.
  function timeRangeJump(start, end) {
    const valid = start && end && !isNaN(start.getTime()) && !isNaN(end.getTime());
    const txt = fmtTime(start) + '–' + fmtTime(end);
    if (!valid) return `<span>${txt}</span>`;
    const mid = new Date((start.getTime() + end.getTime()) / 2);
    return `<span class="time-jump"${timeAttr(mid)}>${txt}</span>`;
  }

  function twilightTable(info) {
    const fmt = (d) => fmtTime(d) || '—'; // em-dash for polar day/night
    const rows = [
      {
        cls: 'tt-sun',
        label: _t('panel.sun.row.sun'),
        tip: _t('panel.sun.sunrise_sunset.tooltip'),
        dep: 0.833,
        dawn: info.sunrise,
        dusk: info.sunset,
      },
      {
        cls: 'tt-civil',
        label: _t('panel.sun.row.civil'),
        tip: _t('panel.sun.civil_twilight.tooltip'),
        dep: 6,
        dawn: info.civilDawn,
        dusk: info.civilDusk,
      },
      {
        cls: 'tt-nautical',
        label: _t('panel.sun.row.nautical'),
        tip: _t('panel.sun.nautical_twilight.tooltip'),
        dep: 12,
        dawn: info.nauticalDawn,
        dusk: info.nauticalDusk,
      },
      {
        cls: 'tt-astro',
        label: _t('panel.sun.row.astro'),
        tip: _t('panel.sun.astro_twilight.tooltip'),
        dep: 18,
        dawn: info.astroDawn,
        dusk: info.astroDusk,
      },
    ];

    // A null time means the sun stayed entirely above −dep (polar day / white night) or entirely
    // below it (polar night), told apart by sunMinAlt.
    const timeCell = (d, dep) => {
      const txt = fmt(d);
      if (txt !== '—') return `<td class="tt-time"${timeAttr(d)}>${txt}</td>`;
      const slug = Number.isFinite(info.sunMinAlt) && info.sunMinAlt > -dep ? 'na_sun_above' : 'na_sun_below';
      return `<td class="tt-time"${_glossAttr(slug)}>—</td>`;
    };
    const tbody = rows
      .map((r) => {
        const tip = _glossTip(r.tip);
        return (
          `<tr class="${r.cls}">` +
          `<td class="tt-label"${tip}>${r.label}</td>` +
          timeCell(r.dawn, r.dep) +
          timeCell(r.dusk, r.dep) +
          `</tr>`
        );
      })
      .join('');
    return (
      `<div class="twilight-card"><table class="twilight-table">` +
      `<thead><tr><th></th>` +
      `<th>${_t('panel.sun.col.dawn')}</th>` +
      `<th>${_t('panel.sun.col.dusk')}</th>` +
      `</tr></thead>` +
      `<tbody>${tbody}</tbody>` +
      `</table></div>`
    );
  }

  // Observe window, visual magnitude and in-window peak altitude per body. r.highlight (has a
  // window AND is well placed by elongation) is independent of the window display: a poorly
  // placed body shows its range without the highlight.
  function bodyAlmanacTable(rows) {
    // '—' reason code from getBodyAlmanac → glossary slug for the tooltip.
    const _REASON_SLUG = {
      no_dark: 'na_no_dark',
      below_horizon: 'na_below_horizon',
      daylight_only: 'na_daylight_only',
      moon_always_up: 'na_moon_always_up',
      moon_always_down: 'na_moon_always_down',
    };

    const tbody = rows
      .map((r) => {
        // '—' = no observable window; r.reason names the cause.
        const naAttr = _glossAttr(_REASON_SLUG[r.reason] || 'na_below_horizon');
        const winTxt = r.window
          ? `<span>${timeRangeJump(r.window.start, r.window.end)}</span>`
          : `<span${naAttr}>—</span>`;
        const magTxt = isNaN(r.mag) ? '—' : _signed(r.mag, 1);
        const altTxt = isNaN(r.peakAlt) ? `<span${naAttr}>—</span>` : Math.round(r.peakAlt) + '°';
        const jumpKind = r.id === 'moon' ? 'moon' : 'planet'; // table holds Moon + 7 planets (no Sun)
        return (
          `<tr${r.highlight ? ' class="body-observable"' : ''}>` +
          `<td class="ba-name ba-jump" data-jump-kind="${jumpKind}" data-jump-id="${r.id}">${r.name}</td>` +
          `<td class="ba-win">${winTxt}</td>` +
          `<td class="ba-mag">${magTxt}</td>` +
          `<td class="ba-alt">${altTxt}</td>` +
          `</tr>`
        );
      })
      .join('');
    return (
      `<table class="body-almanac-table"><thead><tr>` +
      `<th>${_t('panel.bodies.col.body')}</th>` +
      `<th${_glossAttr('window_almanac')}>${_t('panel.bodies.col.window')}</th>` +
      `<th${_glossAttr('magnitude')}>${_t('panel.bodies.col.mag')}</th>` +
      `<th${_glossAttr('peak_altitude')}>${_t('panel.bodies.col.alt')}</th>` +
      `</tr></thead><tbody>${tbody}</tbody></table>`
    );
  }

  // Fixed decimals with a true minus sign, and no minus on a value that rounds to zero.
  function _signed(x, digits) {
    const s = x.toFixed(digits);
    return Number(s) === 0 ? s.replace('-', '') : s.replace('-', '−');
  }

  // ---- Galactic Core Altitude Chart ----

  function buildChart(points) {
    const W = 320,
      H = 158;
    const PAD = { top: 8, right: 10, bottom: 24, left: 34 };
    const chartW = W - PAD.left - PAD.right;
    const chartH = H - PAD.top - PAD.bottom;
    const altMin = -30,
      altMax = 90;
    const totalPoints = points.length; // 97

    function xOf(i) {
      return PAD.left + (i / (totalPoints - 1)) * chartW;
    }

    function yOf(alt) {
      return PAD.top + chartH - ((alt - altMin) / (altMax - altMin)) * chartH;
    }

    const moonIllum = moonIlluminationFraction(points[0].time);
    const parts = [`<svg id="galactic-chart" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`];

    parts.push(
      `<defs><clipPath id="chart-clip">` +
        `<rect x="${PAD.left}" y="${PAD.top}" width="${chartW}" height="${chartH}"/>` +
        `</clipPath></defs>`
    );

    [-30, 0, 30, 60, 90].forEach((alt) => {
      const y = yOf(alt).toFixed(1);
      parts.push(
        `<text x="${PAD.left - 4}" y="${y}" text-anchor="end" dominant-baseline="middle">${_signed(alt, 0)}°</text>`
      );
    });

    // The last label ends at the chart's edge; centred on its tick it would leave the panel.
    const xLabels = [0, 24, 48, 72, 96];
    xLabels.forEach((idx) => {
      const t = points[idx]?.time;
      if (!t) return;
      const last = idx === 96;
      const x = last ? W : xOf(idx).toFixed(1);
      parts.push(
        `<text x="${x}" y="${PAD.top + chartH + 15}" text-anchor="${last ? 'end' : 'middle'}">${TimeState.formatTimeRounded(t, 10)}</text>`
      );
    });

    parts.push(`<g clip-path="url(#chart-clip)">`);

    // One rect per unbroken run: a rect per sample leaves a seam at every joint.
    function band(cls, test) {
      let from = -1,
        found = false;
      for (let i = 0; i < totalPoints; i++) {
        const on = i < totalPoints - 1 && test(points[i]);
        if (on && from < 0) from = i;
        if (!on && from >= 0) {
          const x = xOf(from);
          parts.push(
            `<rect class="${cls}" x="${x.toFixed(1)}" y="${PAD.top}" width="${(xOf(i) - x).toFixed(1)}" height="${chartH}"/>`
          );
          from = -1;
          found = true;
        }
      }
      return found;
    }

    // Best viewing window: sun < −18°, Sgr A* > 10°, moon < 0° OR illum < 0.3
    const hasAstroNight = band('gc-night', (p) => p.sunAlt < -18);
    const hasMoonlight = band('gc-moon', (p) => p.sunAlt < -18 && p.moonAlt > 0);
    const hasWindow = band('gc-window', (p) => p.sunAlt < -18 && p.altitude > 10 && (p.moonAlt < 0 || moonIllum < 0.3));

    xLabels.forEach((idx) => {
      const x = xOf(idx).toFixed(1);
      parts.push(`<line class="gc-grid" x1="${x}" y1="${PAD.top}" x2="${x}" y2="${PAD.top + chartH}"/>`);
    });

    const y0 = yOf(0).toFixed(1);
    parts.push(`<line class="gc-horizon" x1="${PAD.left}" y1="${y0}" x2="${PAD.left + chartW}" y2="${y0}"/>`);

    const validPts = points.filter((p) => !isNaN(p.altitude));
    if (validPts.length > 1) {
      const polyline = validPts
        .map((p) => {
          const i = points.indexOf(p);
          return `${xOf(i).toFixed(1)},${yOf(p.altitude).toFixed(1)}`;
        })
        .join(' ');
      parts.push(`<polyline class="gc-core" points="${polyline}"/>`);
    }

    parts.push(`</g>`);

    // Drawn after the data so the border sits on top.
    parts.push(
      `<rect class="gc-frame" x="${PAD.left}" y="${PAD.top}" width="${chartW}" height="${chartH}"/>`,
      '</svg>'
    );

    // HTML, so long names wrap instead of running into each other; only what is drawn gets a key.
    const key = (cls, slug, gloss) =>
      `<span class="gc-key ${cls}"${gloss ? _glossAttr(gloss) : ''}>${_t('panel.galactic.legend.' + slug)}</span>`;
    const legend =
      `<div class="galactic-legend">` +
      key('gc-core', 'galactic_core', 'galactic_core') +
      (hasAstroNight ? key('gc-night', 'astro_night', 'astro_night') : '') +
      (hasMoonlight ? key('gc-moon', 'moonlight') : '') +
      (hasWindow ? key('gc-window', 'best_window', 'window_galactic') : '') +
      `</div>`;

    let msg = '';
    if (!hasAstroNight) {
      msg = _t('panel.galactic.warning.no_astro_night');
    } else if (!hasWindow) {
      const maxAlt = validPts.length ? Math.max(...validPts.map((p) => p.altitude)) : -99;
      if (maxAlt < 10) {
        msg = _t('panel.galactic.warning.core_too_low', { maxAlt: maxAlt.toFixed(0) });
      } else if (moonIllum >= 0.3) {
        msg = _t('panel.galactic.warning.moon_too_bright', { moonIllum: Math.round(moonIllum * 100) });
      } else {
        msg = _t('panel.galactic.warning.moon_overlap');
      }
    }

    return legend + parts.join('') + (msg ? `<p class="chart-note">${msg}</p>` : '');
  }

  // ---- Collapsible Panel State ----

  const COLLAPSE_KEY = 'substellaratlas.panelCollapsed';
  function _loadCollapse() {
    try {
      return JSON.parse(sessionStorage.getItem(COLLAPSE_KEY) || '{}');
    } catch (_) {
      return {};
    }
  }

  function _saveCollapse(state) {
    try {
      sessionStorage.setItem(COLLAPSE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  function _isCollapsed(panelId) {
    const state = _loadCollapse();

    // An explicit user choice always wins, on any screen.
    if (panelId in state) return state[panelId] === true;

    // Phone default: the stacked right-panel sections overwhelm a small
    // screen, so untouched panels start folded — except the Sun panel, which
    // stays open as the anchor so the sheet never opens to a wall of headers.
    return panelId !== 'sun' && window.matchMedia('(max-width: 768px)').matches;
  }

  // A panel yields to the card on the map that shows the same thing: it folds to its header and a
  // state line, unless the reader has opened it by hand. The fold is never stored.
  function _yields(panelId) {
    return typeof PinPopup !== 'undefined' && PinPopup.viewing() === panelId && _loadCollapse()[panelId] !== false;
  }

  function _foldFor(panel) {
    const id = panel.dataset.panel;
    const yields = _yields(id);
    const collapsed = yields || _isCollapsed(id);
    panel.classList.toggle('panel-yielded', yields);
    panel.classList.toggle('panel-collapsed', collapsed);
    panel.querySelector('.panel-toggle').setAttribute('aria-expanded', String(!collapsed));
  }

  if (typeof PinPopup !== 'undefined')
    PinPopup.onView(() => {
      const panel = contentRight() && contentRight().querySelector('.panel[data-panel="eclipse"]');
      if (panel) _foldFor(panel);
    });

  function section(panelId, headerHtml, bodyHtml, stateHtml = '') {
    const yields = !!stateHtml && _yields(panelId);
    const collapsed = yields || _isCollapsed(panelId);
    return (
      `<div class="sidebar-section panel${collapsed ? ' panel-collapsed' : ''}${yields ? ' panel-yielded' : ''}" data-panel="${panelId}">` +
      `<button class="panel-toggle" type="button" aria-expanded="${!collapsed}">` +
      `<span class="panel-chevron" aria-hidden="true">▾</span>` +
      headerHtml +
      `</button>` +
      (stateHtml ? `<div class="panel-state">${stateHtml}</div>` : '') +
      `<div class="panel-body">${bodyHtml}</div>` +
      `</div>`
    );
  }

  function wirePanelToggles(root) {
    if (!root) return;
    root.querySelectorAll('.panel-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const panel = btn.closest('.panel');
        if (!panel) return;
        const id = panel.dataset.panel;
        const nowCollapsed = !panel.classList.contains('panel-collapsed');
        panel.classList.toggle('panel-collapsed', nowCollapsed);
        panel.classList.remove('panel-yielded');
        btn.setAttribute('aria-expanded', String(!nowCollapsed));
        const state = _loadCollapse();
        state[id] = nowCollapsed;
        _saveCollapse(state);
      });
    });
  }

  function satSection() {
    if (typeof Sat === 'undefined' || !Sat.isOn()) return '';
    const info = Sat.getEpochInfo && Sat.getEpochInfo();
    const fresh = Sat.isFreshForCurrentTime ? Sat.isFreshForCurrentTime() : true;

    let body = '';

    // Today's above-horizon passes; reflection-visible ones fill the Visible column.
    const passes = fresh && Sat.getDayPasses && _lat != null ? Sat.getDayPasses(_lat, _lng, TimeState.current) : [];
    if (fresh && _lat != null) {
      if (passes.length) {
        let rows = '';
        for (const p of passes) {
          const win = timeRangeJump(new Date(p.start), new Date(p.end));
          const visible = p.visStart != null;
          const visWin = visible ? timeRangeJump(new Date(p.visStart), new Date(p.visEnd)) : '';
          rows +=
            '<tr>' +
            `<td class="sp-name sp-jump" data-sat-id="${p.noradId}">${p.label}</td>` +
            `<td class="sp-time">${win}</td>` +
            `<td class="sp-vis">${visWin}</td>` +
            `<td class="sp-el">${Math.round(p.maxEl)}°</td>` +
            `</tr>`;
        }
        body +=
          `<table class="sat-pass-table"><thead><tr>` +
          `<th>${_t('sat.col.name')}</th>` +
          `<th${_glossAttr('sat_pass')}>${_t('sat.col.pass')}</th>` +
          `<th${_glossAttr('window_sat')}>${_t('sat.col.visible')}</th>` +
          `<th${_glossAttr('elevation')}>${_t('sat.col.el')}</th>` +
          `</tr></thead><tbody>${rows}</tbody></table>`;
      } else {
        body += `<div class="sat-no-passes">${_t('sat.no_passes')}</div>`;
      }
    }

    // Outside the trust window, the stale note replaces the TLE epoch time.
    let tail = '';
    if (!fresh) {
      tail = _t('sat.stale');
    } else if (info && info.epochMs != null) {
      const iso = new Date(info.epochMs).toISOString().slice(0, 16).replace('T', ' ');
      tail = _t('sat.updated', { time: iso + ' UTC' });
    }
    const satSrc = '© <a href="https://celestrak.org/" target="_blank" rel="noopener">CelesTrak</a>';
    body += `<div class="aurora-credits">${satSrc}${tail ? ' ' + tail : ''}</div>`;

    return section('sat', `<h3>${_t('panel.sat.title')}</h3>`, body);
  }

  // ---- Geolocation ----

  function showGeoToast(msg) {
    let toast = document.getElementById('geo-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'geo-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.classList.add('visible');
    clearTimeout(showGeoToast._t);
    showGeoToast._t = setTimeout(() => toast.classList.remove('visible'), 3500);
  }

  // Ask the browser for the position, then fly there and place the observer:
  // flyTo → enterLocationMode → show → light-pollution fetch.
  function _geoLocate(btn) {
    if (!navigator.geolocation) {
      showGeoToast(_t('sidebar.locate.unsupported'));
      return;
    }
    btn.classList.add('locating');
    btn.disabled = true;
    const restore = () => {
      btn.classList.remove('locating');
      btn.disabled = false;
    };

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const map = window.appMap;
        if (map) {
          // World-wrap: keep the target on the same world copy as the current view.
          const centerLng = map.getCenter().lng;
          const targetLng = lng + 360 * Math.round((centerLng - lng) / 360);
          const zoom = Math.max(map.getZoom(), 11);
          const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          map.flyTo([lat, targetLng], zoom, { animate: !reduced });
        }
        if (typeof window.enterLocationMode === 'function') window.enterLocationMode(lat, lng);

        // Lock and show the compass immediately: a near-zero flyTo may never fire moveend,
        // so deferring to it could leave the observer unlocked.
        if (typeof Observer !== 'undefined' && Observer.lockAndShowCompass) Observer.lockAndShowCompass();
        Sidebar.show(lat, lng);
        restore();
      },
      (err) => {
        restore();
        let key = 'sidebar.locate.unavailable';
        if (err.code === err.PERMISSION_DENIED) key = 'sidebar.locate.denied';
        else if (err.code === err.TIMEOUT) key = 'sidebar.locate.timeout';
        showGeoToast(_t(key));
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  }

  // Fly to a known point and open the observer compass, as the locate button does.
  function _jumpAndShowCompass(lat, lng) {
    const map = window.appMap;
    if (map) {
      const centerLng = map.getCenter().lng;
      const targetLng = lng + 360 * Math.round((centerLng - lng) / 360);
      const zoom = Math.max(map.getZoom(), 11);
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      map.flyTo([lat, targetLng], zoom, { animate: !reduced });
    }
    if (typeof window.enterLocationMode === 'function') window.enterLocationMode(lat, lng);
    if (typeof Observer !== 'undefined' && Observer.lockAndShowCompass) Observer.lockAndShowCompass();
  }

  // ---- Eclipse Section ----

  // With no eclipse in progress the panel lists the next of each kind visible from here; during
  // one it shows contact and maximum instants with the body's az/el plus a sky-path schematic.

  // Per-render map from a row's data-ecl-open id to its event, read by the click handler.
  let _eclipseFcEvents = {};
  let _eclipseReadyHooked = false;

  function _ensureEclipseData() {
    if (typeof Eclipse === 'undefined' || !Eclipse.ready || _eclipseReadyHooked) return;
    _eclipseReadyHooked = true;
    Eclipse.ready(() => {
      if (sidebarState.right.open && _lat !== null) refreshRight();
    });
  }

  // Azimuth degree "217°" and compass direction "SW" as two cells; empty when az is absent.
  function _azCells(h) {
    if (!h || isNaN(h.az)) return `<td class="ecl-ct-az"></td><td class="ecl-ct-dir"></td>`;
    const az = Math.round(((h.az % 360) + 360) % 360);
    const compass = typeof azCompass === 'function' ? azCompass(h.az) : '';
    return `<td class="ecl-ct-az">${az}°</td>` + `<td class="ecl-ct-dir">${compass}</td>`;
  }

  // Apparent altitude of the Sun's or Moon's centre while its upper limb is on the horizon.
  const LIMB_ALT = -0.27;

  // "+34°" altitude cell; negative values use −. A horizon marker has the centre a quarter degree
  // under the horizon, which reads as an unsigned 0°.
  function _altCell(h, horizon) {
    if (!h || isNaN(h.alt)) return `<td class="ecl-ct-alt"></td>`;
    const a = Math.round(h.alt);
    const altStr = horizon ? '0°' : (a < 0 ? '−' : '+') + Math.abs(a) + '°';
    return `<td class="ecl-ct-alt">${altStr}</td>`;
  }

  // Contact table for an in-progress eclipse. defs entries are [labelKey, Date|null, glossSlug?,
  // opts?]; a null date (e.g. C2/C3 of a partial) is skipped. opts.horizon marks a rise or set
  // row, which stays click-to-jump instead of dimming as below.
  function _eclContactTable(defs, body, lat, lng) {
    const haveAzEl = typeof Astronomy !== 'undefined' && typeof bodyHorizontal === 'function';
    const rows = defs
      .map(([labelKey, date, glossSlug, opts]) => {
        if (!date || isNaN(date.getTime())) return '';
        const horizon = !!(opts && opts.horizon);
        const h = haveAzEl ? bodyHorizontal(body, date, lat, lng) : null;

        // A contact with the body wholly set gets a dim, non-clickable time.
        const below = !horizon && h && isFinite(h.alt) && h.alt < LIMB_ALT;
        const time = TimeState.formatTime(date);
        const timeCell = below
          ? `<td class="ecl-ct-time ecl-ct-below">${time}</td>`
          : `<td class="ecl-ct-time time-jump"${timeAttr(date)}>${time}</td>`;

        const label = _t(labelKey);
        const lm = label.match(/^([A-Z]\d*)\s+(.+)$/);
        const cKey = lm ? lm[1] : '';
        const cDesc = lm ? lm[2] : label;

        // Altitude before azimuth, matching the sky-path diagram's axes.
        return (
          `<tr>` +
          `<td class="ecl-ct-key">${cKey}</td>` +
          `<td class="ecl-ct-desc"${glossSlug ? _glossAttr(glossSlug) : ''}>${cDesc}</td>` +
          _altCell(h, horizon) +
          _azCells(h) +
          timeCell +
          `</tr>`
        );
      })
      .join('');
    return rows ? `<table class="ecl-contacts">${rows}</table>` : '';
  }

  // Corner readout for the lunar schematic: phase durations and γ top-left, the two magnitudes
  // top-right. Overlaid as HTML rather than SVG so the gloss tips work on the labels.
  function _eclSchemStats(ev) {
    if (typeof EclipseGlyph === 'undefined' || !EclipseGlyph.lunarStats) return '';
    const st = EclipseGlyph.lunarStats(ev);
    const kind = (ev.kind || '').toLowerCase();
    const isPenumbral =
      kind === 'penumbral' ||
      (kind !== 'partial' && kind !== 'total' && st.umbralMag != null && isFinite(st.umbralMag) && st.umbralMag < 0);
    const isTotal = kind === 'total' || (st.totalMin != null && isFinite(st.totalMin) && st.totalMin > 0);

    const f3 = (v) => (v == null || !isFinite(v) ? '—' : v.toFixed(3));
    const fmtMin = (m) => (m == null || !isFinite(m) ? '—' : Math.round(m) + 'm');
    const umag =
      !isPenumbral && st.umbralMag != null && isFinite(st.umbralMag) && st.umbralMag >= 0
        ? st.umbralMag.toFixed(3)
        : '—';
    const gam =
      st.gamma == null || !isFinite(st.gamma) ? '—' : (st.gamma < 0 ? '−' : '+') + Math.abs(st.gamma).toFixed(3);
    const item = (slug, k, v) =>
      `<span class="ss-item"${_glossAttr(slug)}><span class="ss-k">${k}</span> <span class="ss-v">${v}</span></span>`;

    let leftHtml = '';
    if (!isPenumbral) {
      leftHtml = isTotal
        ? item('ecl_total', _t('eclipse.diagram.total'), fmtMin(st.totalMin)) +
          item('ecl_par', _t('eclipse.diagram.partial'), fmtMin(st.partialMin))
        : item('ecl_par', _t('eclipse.diagram.partial'), fmtMin(st.partialMin));
    }
    leftHtml += item('ecl_gamma', 'γ', gam);

    let rightHtml = '';
    if (!isPenumbral) rightHtml += item('ecl_umag', _t('eclipse.diagram.umag'), umag);
    rightHtml += item('ecl_pmag', _t('eclipse.diagram.pmag'), f3(st.penumbralMag));

    return (
      `<div class="ecl-schem-stats">` +
      `<div class="ss-tl">${leftHtml}</div>` +
      `<div class="ss-tr">${rightHtml}</div>` +
      `</div>`
    );
  }

  // Solar counterpart of _eclSchemStats. The total or annular duration is c2→c3 and appears only
  // for a central eclipse here; the partial one is c1→c4; the magnitude is the local maximum.
  function _eclSolarSchemStats(lc) {
    if (!lc || !lc.visible) return '';
    const item = (slug, k, v) =>
      `<span class="ss-item"${_glossAttr(slug)}><span class="ss-k">${k}</span> <span class="ss-v">${v}</span></span>`;
    const fmtMin = (ms) => (ms == null || !isFinite(ms) ? '—' : Math.round(ms / 60000) + 'm');
    const central =
      (lc.maxPhase === 'total' || lc.maxPhase === 'annular') && lc.c2 instanceof Date && lc.c3 instanceof Date;

    let leftHtml = '';
    if (central) {
      const label = _t(lc.maxPhase === 'total' ? 'eclipse.diagram.total' : 'eclipse.diagram.annular');
      leftHtml += item('ecl_s_central', label, _fmtDur((lc.c3 - lc.c2) / 1000) || '—');
    }
    if (lc.c1 instanceof Date && lc.c4 instanceof Date)
      leftHtml += item('ecl_s_par', _t('eclipse.diagram.partial'), fmtMin(lc.c4 - lc.c1));

    const mag = lc.maxMag != null && isFinite(lc.maxMag) ? lc.maxMag.toFixed(3) : '—';
    const rightHtml = item('ecl_magnitude', _t('eclipse.diagram.mag'), mag);

    return (
      `<div class="ecl-schem-stats">` +
      `<div class="ss-tl">${leftHtml}</div>` +
      `<div class="ss-tr">${rightHtml}</div>` +
      `</div>`
    );
  }

  // Next-of-each-kind forecast rows, starting 1 s after ev ends so it is not relisted, or at the
  // shown instant without ev; '' until the catalog loads. reg collects each row's event by id.
  function eclipseForecast(lat, lng, ev, reg) {
    if (!Eclipse.nextVisible) return '';
    const endIso = ev ? (ev._kind === 'lunar' ? ev.times && ev.times.p4 : ev.p4) : null;
    const from = endIso ? new Date(new Date(endIso).getTime() + 1000) : TimeState.current;
    const slots = Eclipse.nextVisible(lat, lng, from);
    return slots ? eclipseForecastBody(slots, reg) : '';
  }

  function _eclForecastBelow(lat, lng, ev) {
    const body = eclipseForecast(lat, lng, ev);
    return body ? `<div class="galactic-meta galactic-meta--below">${body}</div>` : '';
  }

  // Calendar date of greatest eclipse in the display timezone. ev.date is the UTC date and the
  // event's id; it can differ by a day from the date that belongs to the local times shown.
  function eclipseLocalDate(ev) {
    const iso = ev._kind === 'solar' ? ev.peak && ev.peak.time : ev.times && ev.times.peak;
    const d = new Date(iso);
    return isNaN(d.getTime()) ? ev.date : TimeState.formatISO(d).slice(0, 10);
  }

  // Clickable event title; data-ecl-nojump makes the click keep the current time.
  function _eclTypeMeta(ev) {
    const kindKey = Eclipse.typeKey(ev);
    const label = _t((ev._kind === 'solar' ? 'eclipse.type.solar.' : 'eclipse.type.lunar.') + kindKey) || ev.kind;
    const id = ev._kind + '-' + ev.date;
    _eclipseFcEvents[id] = ev;
    return `<div class="ecl-meta-line"><span class="ecl-open" data-ecl-open="${id}" data-ecl-nojump>${eclipseLocalDate(ev)} · ${label}</span></div>`;
  }

  // An in-progress eclipse: its title, the local circumstances or a note that it cannot be seen
  // here, and the next eclipses after it.
  function eclipseActive(ev, lat, lng) {
    const local = eclipseLocal(ev, lat, lng);
    return (
      _eclTypeMeta(ev) +
      (local ? local.diagram + local.table : `<div class="ecl-note">${_t('panel.eclipse.not_visible_here')}</div>`) +
      _eclForecastBelow(lat, lng, ev)
    );
  }

  // The schematic and contact table of an eclipse as seen from a point, as { diagram, table };
  // null when it cannot be seen from there.
  function eclipseLocal(ev, lat, lng) {
    return ev._kind === 'solar' ? _eclSolarLocal(ev, lat, lng) : _eclLunarLocal(ev, lat, lng);
  }

  function _eclSolarLocal(ev, lat, lng) {
    const lc = Eclipse.solarLocalContacts ? Eclipse.solarLocalContacts(ev, lat, lng) : null;
    const Sun = Astronomy.Body.Sun;

    // lc.visible is the "observable here" test.
    if (!lc || !lc.visible) return null;

    // lc.sunrise / lc.sunset exist when the Sun crosses the horizon mid-eclipse; the diagram
    // then draws the Sun on the horizon at that instant, where the geometric P1/P4 lie below it.
    const sgloss = {
      P1: _gloss(lc.sunrise ? 'ecl_c_sunrise' : 'ecl_c_p1_solar'),
      G: _gloss('ecl_c_greatest'),
      P4: _gloss(lc.sunset ? 'ecl_c_sunset' : 'ecl_c_p4_solar'),
      sunpath: _gloss('ecl_sunpath'),
    };
    const slabels = {
      P1: lc.sunrise ? _t('eclipse.contact.sunrise') : 'C1',
      P4: lc.sunset ? _t('eclipse.contact.sunset') : 'C4',
    };

    // The diagram replaces a below-horizon exterior contact with its horizon marker; only the
    // table lists the geometric P1/P4.
    const diagContacts = {
      maxPhase: lc.maxPhase,
      maxTime: lc.maxTime,
      c1: lc.sunrise || lc.c1,
      c4: lc.sunset || lc.c4,
      c1AtHorizon: !!lc.sunrise,
      c4AtHorizon: !!lc.sunset,
    };

    const diagram =
      typeof EclipseGlyph !== 'undefined'
        ? EclipseGlyph.renderSchematic(ev, {
            observer: { lat, lng },
            contacts: diagContacts,
            gloss: sgloss,
            labels: slabels,
          })
        : '';

    // The stat readout is a bar above the plot so it cannot cover the left altitude-axis labels.
    const html = diagram
      ? `<div class="ecl-diagram ecl-diagram--solar">${_eclSolarSchemStats(lc)}${diagram}</div>`
      : '';

    // All five geometric contacts plus sunrise/sunset marker rows, sorted by time so a marker
    // lands between the contacts around it.
    const defs = [
      ['eclipse.local.c1', lc.c1, 'ecl_c_p1_solar'],
      ['eclipse.local.c2', lc.c2, 'ecl_c_p2_solar'],
      ['eclipse.contact.greatest', lc.maxTime, 'ecl_c_greatest'],
      ['eclipse.local.c3', lc.c3, 'ecl_c_p3_solar'],
      ['eclipse.local.c4', lc.c4, 'ecl_c_p4_solar'],
    ];
    if (lc.sunrise) defs.push(['eclipse.contact.sunrise', lc.sunrise, 'ecl_c_sunrise', { horizon: true }]);
    if (lc.sunset) defs.push(['eclipse.contact.sunset', lc.sunset, 'ecl_c_sunset', { horizon: true }]);
    defs.sort((a, b) => (a[1] ? a[1].getTime() : Infinity) - (b[1] ? b[1].getTime() : Infinity));
    return { diagram: html, table: _eclContactTable(defs, Sun, lat, lng) };
  }

  // A lunar eclipse shows from here when some of the Moon stands above the apparent horizon at one
  // of the named contacts.
  function _lunarSeen(ev, lat, lng) {
    const t = ev.times || {};
    if (typeof Astronomy === 'undefined' || typeof bodyHorizontal !== 'function') return true;
    return [t.p1, t.u1, t.u2, t.peak, t.u3, t.u4, t.p4].filter(Boolean).some((iso) => {
      const h = bodyHorizontal(Astronomy.Body.Moon, new Date(iso), lat, lng);
      return h && isFinite(h.alt) && h.alt >= LIMB_ALT;
    });
  }

  function _eclLunarLocal(ev, lat, lng) {
    const t = ev.times || {};
    const Moon = Astronomy.Body.Moon;

    if (!_lunarSeen(ev, lat, lng)) return null;

    const gloss = {
      umbra: _gloss('ecl_umbra'),
      penumbra: _gloss('ecl_penumbra'),
      ecliptic: _gloss('ecl_ecliptic'),
      moonpath: _gloss('ecl_moonpath'),
      shadowcenter: _gloss('ecl_shadow_center'),
      contacts: {
        P1: _gloss('ecl_c_p1_lunar'),
        U1: _gloss('ecl_c_u1'),
        U2: _gloss('ecl_c_u2'),
        G: _gloss('ecl_c_greatest'),
        U3: _gloss('ecl_c_u3'),
        U4: _gloss('ecl_c_u4'),
        P4: _gloss('ecl_c_p4_lunar'),
      },
    };

    const diagram = typeof EclipseGlyph !== 'undefined' ? EclipseGlyph.renderSchematic(ev, { gloss }) : '';
    const html = diagram ? `<div class="ecl-diagram">${_eclSchemStats(ev)}${diagram}</div>` : '';
    const defs = [
      ['eclipse.lunar.contact.p1', t.p1, 'ecl_c_p1_lunar'],
      ['eclipse.lunar.contact.u1', t.u1, 'ecl_c_u1'],
      ['eclipse.lunar.contact.u2', t.u2, 'ecl_c_u2'],
      ['eclipse.lunar.contact.greatest', t.peak, 'ecl_c_greatest'],
      ['eclipse.lunar.contact.u3', t.u3, 'ecl_c_u3'],
      ['eclipse.lunar.contact.u4', t.u4, 'ecl_c_u4'],
      ['eclipse.lunar.contact.p4', t.p4, 'ecl_c_p4_lunar'],
    ].map(([k, iso, slug]) => [k, iso ? new Date(iso) : null, slug]);

    // Moonrise/moonset between P1 and P4 are table-only rows: the schematic has no horizon axis.
    for (const m of _lunarHorizonMarkers(t.p1, t.p4, lat, lng)) defs.push(m);
    defs.sort((a, b) => (a[1] ? a[1].getTime() : Infinity) - (b[1] ? b[1].getTime() : Infinity));
    return { diagram: html, table: _eclContactTable(defs, Moon, lat, lng) };
  }

  // Moonrise and moonset inside [p1Iso, p4Iso] as horizon defs, by the upper limb as everywhere
  // else on the site.
  function _lunarHorizonMarkers(p1Iso, p4Iso, lat, lng) {
    const p1ms = Date.parse(p1Iso),
      p4ms = Date.parse(p4Iso);
    if (typeof Astronomy === 'undefined' || !isFinite(p1ms) || !isFinite(p4ms) || p4ms <= p1ms) return [];
    const observer = new Astronomy.Observer(lat, lng, 0);
    return [
      ['eclipse.lunar.contact.moonrise', +1, 'ecl_c_moonrise'],
      ['eclipse.lunar.contact.moonset', -1, 'ecl_c_moonset'],
    ].map(([key, dir, slug]) => {
      const days = (p4ms - p1ms) / 86400000;
      const date = _searchRiseSet(Astronomy.Body.Moon, observer, dir, new Date(p1ms), days);
      return [key, date, slug, { horizon: true }];
    });
  }

  function fmtFcDate(slot) {
    if (!slot || !slot.time || isNaN(slot.time.getTime())) return '—';
    try {
      const parts = new Intl.DateTimeFormat('en', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        timeZone: TimeState.timezone,
      }).formatToParts(slot.time);
      const p = {};
      parts.forEach((x) => {
        p[x.type] = x.value;
      });
      return `${p.year}-${p.month}-${p.day}`;
    } catch (_) {
      return slot.time.toISOString().slice(0, 10);
    }
  }

  function eclipseForecastBody(slots, reg = _eclipseFcEvents) {
    const openRow = (labelKey, slot) => {
      // Two spans carry the full and the abbreviated label.
      const abbr = _t(labelKey + '.abbr');
      const lbl =
        `<span class="label"${_glossTip(_t(labelKey + '.tooltip'))}>` +
        `<span class="ecl-lbl-full">${_t(labelKey)}</span>` +
        `<span class="ecl-lbl-abbr">${abbr}</span>` +
        `</span>`;
      if (!slot)
        return (
          `<div class="info-row">${lbl}` +
          `<span class="value data-value"${I18n.glossAttr('ecl_none_here', { year: TimeState.RANGE_END_YEAR_EXCLUSIVE })}>—</span></div>`
        );
      const id = slot.event._kind + '-' + slot.event.date;
      reg[id] = slot.event;
      return (
        `<div class="info-row">${lbl}` +
        `<span class="value data-value time-jump ecl-open" data-ecl-open="${id}">${fmtFcDate(slot)}</span></div>`
      );
    };
    return (
      openRow('panel.eclipse.next_solar_partial', slots.solarPartial) +
      openRow('panel.eclipse.next_solar_total', slots.solarTotal) +
      '<div class="galactic-meta galactic-meta--below">' +
      openRow('panel.eclipse.next_lunar_partial', slots.lunarPartial) +
      openRow('panel.eclipse.next_lunar_total', slots.lunarTotal) +
      '</div>'
    );
  }

  function buildEclipseSection(lat, lng, date) {
    _eclipseFcEvents = {};
    const active = Eclipse.findActive ? Eclipse.findActive(date) : null;
    const header = `<h3>${_t('panel.eclipse.title')}</h3>`;
    let body;
    let state = '';
    if (active) {
      body = eclipseActive(active, lat, lng);
      const seen = eclipseLocal(active, lat, lng);
      state =
        _eclStateLine(active) + (seen ? '' : `<div class="ecl-note">${_t('panel.eclipse.not_visible_here')}</div>`);
    } else {
      const slots = Eclipse.nextVisible ? Eclipse.nextVisible(lat, lng, date) : null;
      if (!slots) {
        _ensureEclipseData();
        body = `<div class="ecl-note">${_t('panel.eclipse.loading')}</div>`;
      } else {
        body = eclipseForecastBody(slots);
        const next = Object.values(slots)
          .filter(Boolean)
          .sort((a, b) => a.time - b.time)[0];
        if (next) state = _eclStateLine(next.event, _t('panel.eclipse.next_here'), next.phase);
      }
    }

    // While loading there is nothing to say beyond the header.
    return { header, body, state: state || '<div class="ecl-note">—</div>' };
  }

  // One line naming an eclipse, for the section folded away under the map card.
  function _eclStateLine(ev, label, phase) {
    const id = ev._kind + '-' + ev.date;
    _eclipseFcEvents[id] = ev;
    const link = `<span class="ecl-open" data-ecl-open="${id}">${eclipseLocalDate(ev)} · ${_eclName(ev, phase)}</span>`;
    return `<div class="ecl-meta-line">${label ? label.replace(/([^：])$/, '$1 ') : ''}${link}</div>`;
  }

  function _rectsOverlap(a, b) {
    return a.width > 0 && b.width > 0 && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  // Moves each lunar stat column off the Moon discs: top corner by default, else the bottom
  // corner on the same side, else back to the top. Measures laid-out rects, so call it after
  // the panel HTML is set and visible.
  function _placeLunarSchemStats(root) {
    if (!root) return;
    root.querySelectorAll('.ecl-diagram:not(.ecl-diagram--solar)').forEach((diagram) => {
      const discs = diagram.querySelectorAll('.ecl-schematic image');
      if (!discs.length) return;
      const dr = Array.from(discs, (d) => d.getBoundingClientRect());
      const diagR = diagram.getBoundingClientRect();

      // A bottom-corner column must clear the highest P1/P4/U1/U4 label in the bottom 40 % by 4 px.
      let bottomClear = 4;
      diagram.querySelectorAll('.ecl-schematic text').forEach((t) => {
        if (!/^(P1|P4|U1|U4)$/.test(t.textContent.trim())) return;
        const tr = t.getBoundingClientRect();
        if (!tr.width) return;
        const fromBottom = diagR.bottom - tr.top;
        if (fromBottom > 0 && fromBottom < diagR.height * 0.4) bottomClear = Math.max(bottomClear, fromBottom + 4);
      });

      diagram.querySelectorAll('.ecl-schem-stats .ss-tl, .ecl-schem-stats .ss-tr').forEach((col) => {
        col.classList.remove('ss--bottom');
        col.style.bottom = '';
        if (!dr.some((r) => _rectsOverlap(col.getBoundingClientRect(), r))) return; // top corner clear
        col.classList.add('ss--bottom');
        col.style.bottom = bottomClear + 'px';
        if (dr.some((r) => _rectsOverlap(col.getBoundingClientRect(), r))) {
          col.classList.remove('ss--bottom');
          col.style.bottom = '';
        }
      });
    });
  }

  // ---- Local Time ----

  // Coordinates to IANA zone name; fetched on first use.
  const TZ_LOOKUP_URL = 'https://cdn.jsdelivr.net/npm/@photostructure/tz-lookup@11.8.0/tz.js';
  let _tzLookup = null; // promise of the library
  let _tzFailed = false;
  let _localTime = null; // { prev, zone } while the switch is on

  function _loadTzLookup() {
    if (!_tzLookup) {
      _tzLookup = new Promise((resolve, reject) => {
        const el = document.createElement('script');
        el.src = TZ_LOOKUP_URL;
        el.onload = () => resolve(window.tzlookup);
        el.onerror = reject;
        document.head.appendChild(el);
      });
    }
    return _tzLookup;
  }

  // Sets the clock's zone to that of (lat, lng) while the switch is on.
  function _applyLocalTime(lat, lng) {
    if (!_localTime) return;
    _loadTzLookup().then(
      (lookup) => {
        if (!_localTime) return;
        _localTime.zone = lookup(lat, GeoUtils.normLng(lng));
        TimeState.setTimezone(_localTime.zone);
      },
      () => {
        _tzFailed = true;
        _localTime = null;
        refreshRight();
      }
    );
  }

  function _toggleLocalTime() {
    if (_localTime) {
      const prev = _localTime.prev;
      _localTime = null;
      TimeState.setTimezone(prev);
    } else {
      _localTime = { prev: TimeState.timezone, zone: null };
      _applyLocalTime(_lat, _lng);
    }
    refreshRight();
  }

  function _localTimeButton() {
    const slug = _tzFailed ? 'local_time_unavailable' : 'local_time';
    return (
      `<button type="button" class="local-time-switch" role="switch" aria-checked="${!!_localTime}"` +
      `${_tzFailed ? ' aria-disabled="true"' : ''}${_glossAttr(slug)}>${_t('panel.local_time')}</button>`
    );
  }

  // ---- Full Sidebar Render ----

  function render(lat, lng, date) {
    const info = getSunMoonInfo(lat, lng, date);
    const curve = typeof getGalacticCoreCurve === 'function' ? getGalacticCoreCurve(lat, lng, date) : [];
    const galaxy =
      typeof getGalacticCoreSummary === 'function'
        ? getGalacticCoreSummary(lat, lng, date)
        : { points: curve, transit: null, bestWindow: null };
    const curvePts = galaxy.points || curve;

    const galacticMeta =
      (galaxy.transit
        ? timeRow(_t('panel.galactic.transit_time'), galaxy.transit.time, _t('panel.galactic.transit_time.tooltip')) +
          row(
            _t('panel.galactic.transit_altitude'),
            galaxy.transit.alt.toFixed(1) + '°',
            _t('panel.galactic.transit_altitude.tooltip')
          )
        : '') +
      // A window under 1 min (start == end from one 15-min sample) is dropped.
      (galaxy.bestWindow && galaxy.bestWindow.end.getTime() - galaxy.bestWindow.start.getTime() >= 60000
        ? row(
            _t('panel.galactic.best_window'),
            timeRangeJump(galaxy.bestWindow.start, galaxy.bestWindow.end),
            _gloss('window_galactic')
          )
        : '');

    const sunTransit = typeof getBodyTransit === 'function' ? getBodyTransit(Astronomy.Body.Sun, lat, lng, date) : null;
    const sunMeta = sunTransit
      ? timeRow(_t('panel.sun.transit_time'), sunTransit.time, _t('panel.sun.transit_time.tooltip')) +
        row(_t('panel.sun.transit_altitude'), sunTransit.alt.toFixed(1) + '°', _t('panel.sun.transit_altitude.tooltip'))
      : '';

    const placeHtml = typeof Places !== 'undefined' && Places.getPlaceLineHtml ? Places.getPlaceLineHtml() : '';
    const html =
      `<div class="sidebar-section coords-section">
         <div class="coords-text">
           <div id="place-name-line">${placeHtml}</div>
           <div class="coords-line">
             <div class="coords-dms">${toDMS(lat, true)} ${toDMS(lng, false)}</div>
             ${_localTimeButton()}
           </div>
         </div>
       </div>` +
      // Everything below the coords header scrolls; the header stays fixed.
      '<div class="sidebar-scroll">' +
      section(
        'sun',
        `<h3>${_t('panel.sun.title')}</h3>`,
        (sunMeta ? '<div class="galactic-meta">' + sunMeta + '</div>' : '') +
          twilightTable(info) +
          // Golden and blue hour show the next not-yet-ended range, or '—' when the Sun never
          // enters the band. --below puts the divider on top so the block reads as its own group.
          '<div class="galactic-meta galactic-meta--below">' +
          row(
            _t('panel.sun.golden_hour'),
            info.goldenHour
              ? timeRangeJump(info.goldenHour.start, info.goldenHour.end)
              : `<span${_glossAttr(Number.isFinite(info.sunMinAlt) && info.sunMinAlt > 6 ? 'na_sun_above' : 'na_sun_below')}>—</span>`,
            _t('panel.sun.golden_hour.tooltip')
          ) +
          row(
            _t('panel.sun.blue_hour'),
            info.blueHour
              ? timeRangeJump(info.blueHour.start, info.blueHour.end)
              : `<span${_glossAttr(Number.isFinite(info.sunMinAlt) && info.sunMinAlt > -4 ? 'na_sun_above' : 'na_sun_below')}>—</span>`,
            _t('panel.sun.blue_hour.tooltip')
          ) +
          '</div>'
      ) +
      section(
        'moon',
        `<h3>${_t('panel.moon.title')}</h3>`,
        bodyAlmanacTable(typeof getBodyAlmanac === 'function' ? getBodyAlmanac(lat, lng, date) : [])
      ) +
      (typeof Eclipse !== 'undefined'
        ? (() => {
            const e = buildEclipseSection(lat, lng, date);
            return section('eclipse', e.header, e.body, e.state);
          })()
        : '') +
      section(
        'galactic',
        `<h3>${_t('panel.galactic.title')}</h3>`,
        (galacticMeta ? '<div class="galactic-meta">' + galacticMeta + '</div>' : '') + buildChart(curvePts)
      ) +
      satSection() +
      '<div id="eclipse-section"></div>' +
      '</div>';

    contentRight().innerHTML = html;
    wirePanelToggles(contentRight());

    // Needs the disc rects, so it runs after innerHTML is set.
    try {
      _placeLunarSchemStats(contentRight());
    } catch (_) {
      /* no diagram to lay out */
    }

    // Any [data-time] element jumps the app clock to that instant.
    contentRight()
      .querySelectorAll('[data-time]')
      .forEach((el) => {
        el.addEventListener('click', () => {
          const d = new Date(el.dataset.time);
          if (!isNaN(d.getTime())) TimeState.resetTo(d);
        });
      });

    // A [data-ecl-open] row opens that event through Eclipse.openEvent; the [data-time] jump
    // above is separate.
    contentRight()
      .querySelectorAll('[data-ecl-open]')
      .forEach((el) => {
        el.addEventListener('click', () => {
          const ev = _eclipseFcEvents[el.dataset.eclOpen];
          if (ev && typeof Eclipse !== 'undefined' && Eclipse.openEvent)
            Eclipse.openEvent(ev, el.hasAttribute('data-ecl-nojump') ? { resetTime: false } : undefined);
        });
      });

    // A body or satellite name flies to its current sub-point and opens its info card via
    // CelestialSearch.select.
    const _jumpVia = (r) => {
      const map = window.appMap;
      if (!map || typeof CelestialSearch === 'undefined' || !CelestialSearch.select) return;
      CelestialSearch.select(r, map);
    };
    contentRight()
      .querySelectorAll('.ba-jump[data-jump-id]')
      .forEach((el) => {
        el.addEventListener('click', () => _jumpVia({ kind: el.dataset.jumpKind, refKey: el.dataset.jumpId }));
      });
    contentRight()
      .querySelectorAll('.sp-jump[data-sat-id]')
      .forEach((el) => {
        el.addEventListener('click', () => _jumpVia({ kind: 'satellite', refKey: parseInt(el.dataset.satId, 10) }));
      });

    // Place name and coordinates each fly back to this render's point and open the compass.
    const placeNameLine = contentRight().querySelector('.coords-section #place-name-line');
    if (placeNameLine) placeNameLine.addEventListener('click', () => _jumpAndShowCompass(lat, lng));
    const localSwitch = contentRight().querySelector('.local-time-switch');
    if (localSwitch) localSwitch.addEventListener('click', () => _tzFailed || _toggleLocalTime());
    const coordsDms = contentRight().querySelector('.coords-section .coords-dms');
    if (coordsDms) coordsDms.addEventListener('click', () => _jumpAndShowCompass(lat, lng));

    // TODO: the WEATHER panel is hidden; restoring it needs its '<div id="weather-section">' slot
    // in the html above and a Weather.fetchAstro call here.
  }

  // Playback and slider drags change the time far faster than a panel rebuild. The panel follows
  // at most every RIGHT_REFRESH_MS; a trailing pass paints the instant the time stops at.
  const RIGHT_REFRESH_MS = 250;
  let _rightPaintedAt = 0;
  let _rightTimer = null;
  let _rightMinute = 0;

  function _refreshRightForTime() {
    // window.currentObserverLatLng is authoritative; _lat/_lng may be stale after the observer
    // moves. Fall back to them when no observer is placed (e.g. a search-only selection).
    const o = typeof window !== 'undefined' ? window.currentObserverLatLng : null;
    const rLat = o ? o.lat : _lat;
    const rLng = o ? o.lng : _lng;
    if (rLat === null || !sidebarState.right.open) return;
    _lat = rLat;
    _lng = rLng;
    _rightPaintedAt = performance.now();
    _rightMinute = Math.floor(TimeState.current.getTime() / 60000);
    _renderRightInPlace(rLat, rLng, TimeState.current);
  }

  TimeState.subscribe((date) => {
    // A followed clock changes nothing on this panel within a minute, and a rebuild would drop
    // the reader's text selection.
    const stale = !TimeState.isFollowing() || Math.floor(date.getTime() / 60000) !== _rightMinute;
    if (stale && !_rightTimer) {
      const wait = RIGHT_REFRESH_MS - (performance.now() - _rightPaintedAt);
      if (wait <= 0) {
        _refreshRightForTime();
      } else {
        _rightTimer = setTimeout(() => {
          _rightTimer = null;
          _refreshRightForTime();
        }, wait);
      }
    }

    if (_weatherData && _weatherData.points.length) {
      var idx = _closestWeatherIdx(_weatherData.points, date);
      var barW = 280 / _weatherData.points.length;
      var hl = document.getElementById('weather-hl');
      if (hl) hl.setAttribute('x', (idx * barW).toFixed(1));
    }
  });

  // While the panel is closed, setSidebar re-renders on open; this covers the open panel.

  // ---- Weather Section ----

  function _weatherProgressBar(label, pct, gradient, slug) {
    var p = Math.round(Math.max(0, Math.min(100, pct)));
    return (
      '<div style="margin-bottom:8px">' +
      '<div style="display:flex;justify-content:space-between;margin-bottom:3px">' +
      '<span style="font-size:var(--fs-caption);color:var(--fg-muted,#9aa0aa)"' +
      (slug ? _glossAttr(slug) : '') +
      '>' +
      label +
      '</span>' +
      '<span style="font-size:var(--fs-caption);color:var(--fg-primary,#e7e3da)">' +
      p +
      '%</span>' +
      '</div>' +
      '<div style="height:8px;border-radius:4px;background:#334155;overflow:hidden">' +
      '<div style="height:100%;width:' +
      p +
      '%;background:' +
      gradient +
      ';border-radius:4px"></div>' +
      '</div>' +
      '</div>'
    );
  }

  function _closestWeatherIdx(points, date) {
    if (!points || !points.length) return 0;
    var best = 0,
      bestDist = Infinity;
    for (var i = 0; i < points.length; i++) {
      var dist = Math.abs(new Date(points[i].time).getTime() - date.getTime());
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  }

  function showWeather(data) {
    var container = document.getElementById('weather-section');
    if (!container) return;

    if (data && data.error) {
      container.innerHTML = section(
        'weather',
        `<h3>${_t('panel.weather.title')}</h3>`,
        '<p class="chart-note">⚠︎ ' + _t('panel.weather.error.network') + '：' + data.error + '</p>'
      );
      wirePanelToggles(container);
      return;
    }

    if (!data || !data.points || !data.points.length) {
      container.innerHTML = section(
        'weather',
        `<h3>${_t('panel.weather.title')}</h3>`,
        '<p class="chart-note">⚠︎ ' + _t('panel.weather.error.no_data') + '</p>'
      );
      wirePanelToggles(container);
      return;
    }

    _weatherData = data;
    _weatherInitDate = new Date(data.init);

    var points = data.points;
    var idx = _closestWeatherIdx(points, TimeState.current);
    var pt = points[idx];

    var cloudPct = pt.cloudPct;
    var seeingPct = Math.round(((8 - pt.seeingRaw) / 7) * 100); // 1=best→100%
    var transPct = Math.round(((pt.transparency - 1) / 7) * 100); // 8=best→100%

    var bars =
      _weatherProgressBar(
        _t('panel.weather.cloud_coverage'),
        cloudPct,
        'linear-gradient(90deg,#bfdbfe,#1d4ed8)',
        'cloud_cover'
      ) +
      _weatherProgressBar(_t('panel.weather.seeing'), seeingPct, 'linear-gradient(90deg,#fca5a5,#22c55e)', 'seeing') +
      _weatherProgressBar(
        _t('panel.weather.transparency'),
        transPct,
        'linear-gradient(90deg,#fca5a5,#22c55e)',
        'transparency'
      );

    var svgW = 280,
      svgH = 60;
    var barW = svgW / points.length;
    var barsSvg = points
      .map(function (p, i) {
        var h = (p.cloudPct / 100) * svgH;
        var L = 100 - p.cloudPct / 2;
        return (
          '<rect x="' +
          (i * barW).toFixed(1) +
          '" y="' +
          (svgH - h).toFixed(1) +
          '" width="' +
          barW.toFixed(1) +
          '" height="' +
          h.toFixed(1) +
          '" fill="hsl(220,80%,' +
          L +
          '%)"/>'
        );
      })
      .join('');

    var hlX = (idx * barW).toFixed(1);
    var note = data.fromFallback ? '<p class="chart-note">⚠︎ ' + _t('panel.weather.note.fallback') + '</p>' : '';

    container.innerHTML = section(
      'weather',
      `<h3>${_t('panel.weather.title')}</h3>`,
      bars +
        '<svg id="weather-chart" viewBox="0 0 ' +
        svgW +
        ' ' +
        svgH +
        '" ' +
        'style="display:block;width:100%;margin-top:6px;border-radius:4px;overflow:hidden">' +
        '<rect width="' +
        svgW +
        '" height="' +
        svgH +
        '" fill="#0f172a"/>' +
        barsSvg +
        '<rect id="weather-hl" x="' +
        hlX +
        '" y="0" width="' +
        barW.toFixed(1) +
        '" height="' +
        svgH +
        '" fill="none" stroke="#f59e0b" stroke-width="2"/>' +
        '</svg>' +
        note
    );
    wirePanelToggles(container);
  }

  // ---- Panel Refresh ----

  // Rebuild the right panel and carry .sidebar-scroll's scrollTop across, since the rebuild
  // replaces that element. Callers rebuilding an already-open panel use this so none of them
  // jumps the reader back to the top.
  function _renderRightInPlace(lat, lng, date) {
    const prev = contentRight().querySelector('.sidebar-scroll');
    const top = prev ? prev.scrollTop : 0;
    render(lat, lng, date);
    const next = contentRight().querySelector('.sidebar-scroll');
    if (next && top > 0) next.scrollTop = top;
  }

  // Re-render entry for async data and layer-state changes; no-op without a location or with
  // the panel closed.
  function refreshRight() {
    if (_lat === null || !sidebarState.right.open) return;
    _renderRightInPlace(_lat, _lng, TimeState.current);
  }

  // ---- Event Cards ----

  // The kind of eclipse with its body named, as the pin card's title writes it, less the date and
  // the Japanese particle that joins the two. `phase` names what one place sees of it instead.
  function _eclName(ev, phase) {
    const key = 'popup.eclipse.title.' + ev._kind + '.' + (phase || Eclipse.typeKey(ev));
    return _t(key, { date: '' }).replace(/^\s*の?\s*/, '');
  }

  // Ground point of greatest eclipse: the shadow axis for a solar eclipse, the sub-lunar point
  // for a lunar one, computed when the catalogue lacks it.
  function _eclGreatestPoint(e) {
    if (e._kind === 'solar') return e.peak && { lat: e.peak.lat, lng: e.peak.lng };
    if (e.subLunar && typeof e.subLunar.lat === 'number') return e.subLunar;
    try {
      const t = new Date(e.times.peak);
      const v = Astronomy.GeoVector(Astronomy.Body.Moon, Astronomy.MakeTime(t), true);
      const dist = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
      const dec = (Math.asin(v.z / dist) * 180) / Math.PI;
      const ra = (Math.atan2(v.y, v.x) * 180) / Math.PI;

      // GMST in degrees; it grows without bound with the Julian date, so the difference is
      // wrapped to [-180, 180].
      const jd = t.getTime() / 86400000 + 2440587.5;
      const gst = 280.46061837 + 360.98564736629 * (jd - 2451545.0);
      let lng = (((ra - gst) % 360) + 360) % 360;
      if (lng > 180) lng -= 360;
      return { lat: dec, lng };
    } catch (_) {
      return null;
    }
  }

  function _eclCoordLine(e) {
    const p = _eclGreatestPoint(e);
    if (!p) return '';
    const lat = `${Math.abs(p.lat).toFixed(1)}° ${p.lat >= 0 ? 'N' : 'S'}`;
    const lng = `${Math.abs(p.lng).toFixed(1)}° ${p.lng >= 0 ? 'E' : 'W'}`;
    return `${_t('eclipse.curve.greatestEclipse')} ${lat} ${lng}`;
  }

  // A drag that selects text in a card's header ends in a click, which must not fold the card.
  function _selectingIn(card) {
    const sel = window.getSelection();
    return !!sel && !sel.isCollapsed && card.contains(sel.anchorNode);
  }

  // The headers act as buttons: Enter and Space open them, up and down move between the cards.
  function _wireCardKeys(listEl) {
    listEl.onkeydown = (ev) => {
      if (!ev.target.classList.contains('ec-header')) return;
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        if (!ev.repeat) ev.target.click();
      } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
        ev.preventDefault();
        const heads = Array.from(listEl.querySelectorAll('.ec-header')).filter((h) => h.offsetParent);
        const next = heads[heads.indexOf(ev.target) + (ev.key === 'ArrowDown' ? 1 : -1)];
        if (next) next.focus();
      }
    };
  }

  // Rebuilding a list drops the keyboard focus; this hands it back to the same event's header.
  function _keepCardFocus(listEl, rebuild) {
    const at = document.activeElement;
    const key = at && listEl.contains(at) && at.classList.contains('ec-header') ? at.parentElement.dataset.key : null;
    rebuild();
    if (!key) return;
    const head = listEl.querySelector(`[data-key="${CSS.escape(key)}"] .ec-header`);
    if (head) head.focus({ preventScroll: true });
  }

  // ---- Paging At The Ends ----

  const PAGE_REST = 400; // ms between two loads

  // Gives a list page(later), which loads one page at that end and reports whether it did. The card
  // at the top of the view stays where it is, also when the far end is trimmed.
  function _wirePaging(listEl, controller, { earlierBtn, laterBtn, renderCards, trimEarlier, trimLater }) {
    let resting = false;

    listEl.page = (later) => {
      if (resting || !(later ? controller.canLoadLater() : controller.canLoadEarlier())) return false;
      resting = true;
      const edge = listEl.getBoundingClientRect().top;
      const held = Array.from(listEl.children).find((c) => c.offsetHeight && c.getBoundingClientRect().bottom > edge);
      const heldTop = held ? held.getBoundingClientRect().top : 0;

      const before = controller.windowSize();
      if (later) controller.loadLater();
      else controller.loadEarlier();
      const added = controller.windowSize() - before;
      const trimmed = later ? trimEarlier() : (trimLater(), 0);
      const from = later ? before - trimmed : 0;
      renderCards({
        scrollTo: { type: 'restore', scrollTop: listEl.scrollTop },
        newRange: { from, to: from + added },
      });
      const shift = later ? -trimmed : added;
      const node = held && listEl.querySelector(`[data-idx="${+held.dataset.idx + shift}"]`);
      if (node) listEl.scrollTop += node.getBoundingClientRect().top - heldTop;

      const btn = later ? laterBtn : earlierBtn;
      btn.classList.add('eclipse-load-flash');
      setTimeout(() => {
        btn.classList.remove('eclipse-load-flash');
        resting = false;
      }, PAGE_REST);
      return true;
    };

    // The wheel still fires at an end, where nothing scrolls any more. A property, so that wiring
    // the same list again replaces it.
    listEl.onwheel = (e) => {
      const atTop = listEl.scrollTop <= 1;
      const atBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight <= 1;
      if (((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)) && listEl.page(e.deltaY > 0)) e.preventDefault();
    };
  }

  // A finger pages a list by scrolling it near an end, or by pulling on once it stands there, where
  // no scroll event fires. Only a touch counts: the lists also scroll themselves to the current event.
  const PAGE_EDGE = 60; // px
  const PULL = 10; // px
  let _touchedAt = -Infinity;
  let _pull = null; // {list, top, y, lastY}
  const _lastScroll = new WeakMap(); // list → {top, height}

  function _wireTouchPaging() {
    const passive = { capture: true, passive: true };
    document.addEventListener(
      'touchstart',
      (ev) => {
        const list = ev.target.closest && ev.target.closest('.eclipse-list');
        _pull = null;
        if (!list || !list.page) return;
        _touchedAt = performance.now();
        const y = ev.touches[0].clientY;
        if (ev.touches.length === 1) _pull = { list, top: list.scrollTop, y, lastY: y };
      },
      passive
    );
    document.addEventListener('touchmove', (ev) => _pull && (_pull.lastY = ev.touches[0].clientY), passive);
    for (const type of ['touchend', 'touchcancel']) {
      document.addEventListener(
        type,
        () => {
          const p = _pull;
          _pull = null;
          if (!p) return;
          _touchedAt = performance.now();

          // A drag that moved the phone sheet, or the list itself, is no pull.
          if (document.documentElement.classList.contains('sheet-drag') || p.list.scrollTop !== p.top) return;
          const later = p.lastY < p.y;
          const left = later ? p.list.scrollHeight - p.list.clientHeight - p.list.scrollTop : p.list.scrollTop;
          if (Math.abs(p.lastY - p.y) >= PULL && left <= 1) p.list.page(later);
        },
        passive
      );
    }
    document.addEventListener(
      'scroll',
      (ev) => {
        const list = ev.target;
        if (!list.page) return;
        const was = _lastScroll.get(list) || { top: 0, height: 0 };
        _lastScroll.set(list, { top: list.scrollTop, height: list.clientHeight });

        // The phone sheet changing height shifts the list as well.
        if (list.clientHeight !== was.height || (typeof Sheet !== 'undefined' && Sheet.isDown())) return;
        if (performance.now() - _touchedAt > 2000) return;
        const later = list.scrollTop >= was.top;
        const left = later ? list.scrollHeight - list.clientHeight - list.scrollTop : list.scrollTop;
        if (left <= PAGE_EDGE) list.page(later);
      },
      passive
    );
  }
  _wireTouchPaging();

  // ---- Visible From The Place ----

  const HERE_DARK_ALT = -6; // Sun altitude that ends civil twilight
  const HERE_STEP_MS = 20 * 60000;

  function _herePlace() {
    const p = window.currentObserverLatLng;
    return p ? `${p.lat.toFixed(3)},${p.lng.toFixed(3)}` : '';
  }

  // Follows the observer: a dragged pin settles first, then the armed lists are narrowed anew.
  function _syncHere() {
    if (_herePlace() === _herePlaced) return;
    _herePlaced = _herePlace();
    clearTimeout(_hereTimer);
    _hereTimer = setTimeout(() => {
      document.querySelectorAll('.list-here-btn').forEach((b) => (b.hidden = !_herePlaced));
      if (_tracked && _tracked.listEl.isConnected) _tracked.applyHere();
    }, 300);
  }

  const hereBtnHtml = (on, tipKey) =>
    `<button class="list-here-btn" aria-pressed="${on}"${_herePlace() ? '' : ' hidden'}${tipKey ? _glossTip(_t(tipKey)) : ''}>${_t('list.filter.here')}</button>`;

  // Which eclipses can be seen from the place, by the tests of the right panel's eclipse section.
  // The catalog is walked once per place, in slices; `map` is the last complete walk.
  let _eclSeen = { place: '', map: null };
  let _eclScan = '';
  let _eclScanDone = null;

  const _eclKey = (e) => e._kind + '-' + e.date;
  const _eclHereActive = () => _eclHere && !!_herePlace() && !!_eclSeen.map;
  const _eclUnseen = (e) => _eclHereActive() && !_eclSeen.map.get(_eclKey(e));

  function _scanEclipses(done) {
    const place = _herePlace();
    if (!place) return;
    if (place === _eclSeen.place) return done();

    // A list rebuilt while the walk runs takes over the report at its end.
    _eclScanDone = done;
    if (place === _eclScan) return;
    _eclScan = place;
    const { lat, lng } = window.currentObserverLatLng;
    const events = Eclipse.getAllSorted();
    const map = new Map();
    let i = 0;
    const slice = () => {
      if (_eclScan !== place) return;
      const t0 = performance.now();
      while (i < events.length && performance.now() - t0 < 15) {
        const e = events[i++];
        const seen = e._kind === 'solar' ? Eclipse.classifySolar(e, lat, lng).visible : _lunarSeen(e, lat, lng);
        map.set(_eclKey(e), seen);
      }
      if (i < events.length) return void setTimeout(slice, 0);
      _eclSeen = { place, map };
      _eclScan = '';
      _eclScanDone();
    };
    setTimeout(slice, 0);
  }

  // Altitude in degrees of a catalog body as a function of time, apparent for the observer;
  // null while its data is still loading.
  function _altitudeFn(id, ms, lat, lng) {
    const body = Astronomy.Body[id.charAt(0).toUpperCase() + id.slice(1)];
    if (body) return (t) => bodyHorizontal(body, new Date(t), lat, lng).alt;

    // A comet or asteroid barely moves against the stars in one night, so its sub-point at the
    // event is carried round with the sky.
    const sp = Planets.getSearchLatLng(id, new Date(ms));
    if (!sp) return id.startsWith('comet:') ? () => -90 : null;
    const rad = Math.PI / 180;
    return (t) => {
      const hourAngle = (lng - sp.lng + (360.98564736629 * (t - ms)) / DAY_MS) * rad;
      const sinAlt =
        Math.sin(lat * rad) * Math.sin(sp.lat * rad) +
        Math.cos(lat * rad) * Math.cos(sp.lat * rad) * Math.cos(hourAngle);
      const alt = Math.asin(sinAlt) / rad;
      return alt + Astronomy.Refraction('normal', alt);
    };
  }

  // Whether a planetary event can be watched from the place: every body taking part stands above
  // the horizon at one same moment of the observer's night around the event, with the Sun below
  // civil twilight. A star in an appulse sits beside its planet and needs no test of its own.
  function _pevSeenTest(lat, lng) {
    const seen = new Map();
    const nights = new Map();
    const lagMs = (lng / 360) * DAY_MS;

    function darkTimes(night) {
      let times = nights.get(night);
      if (times) return times;
      times = [];
      const noon = (night + 0.5) * DAY_MS - lagMs;
      for (let t = noon; t <= noon + DAY_MS; t += HERE_STEP_MS)
        if (bodyHorizontal(Astronomy.Body.Sun, new Date(t), lat, lng).alt < HERE_DARK_ALT) times.push(t);
      nights.set(night, times);
      return times;
    }

    return (e) => {
      let hit = seen.get(e);
      if (hit !== undefined) return hit;
      const times = darkTimes(Math.floor((e._timeMs + lagMs) / DAY_MS - 0.5));
      const alts = e.bodies.filter((b) => !b.startsWith('star:')).map((b) => _altitudeFn(b, e._timeMs, lat, lng));
      if (alts.includes(null)) return null;
      hit = times.some((t) => alts.every((alt) => alt(t) > 0));
      seen.set(e, hit);
      return hit;
    };
  }

  let _pevTest = { place: '', fn: null };

  function _pevSlowFilter() {
    const place = _herePlace();
    if (!_pevHere || !place) return null;
    if (_pevTest.place !== place) {
      const { lat, lng } = window.currentObserverLatLng;
      _pevTest = { place, fn: _pevSeenTest(lat, lng) };
    }
    return _pevTest.fn;
  }

  // ---- Eclipse List and Detail ----

  let _expandedCard = null;
  let _expandedOnBack = null;

  // runOnBack invokes the expanded card's onBack (e.g. clearSelection). Pass false when only
  // collapsing the old card to render a new event's detail: otherwise the previous
  // selection's clearSelection wipes the fresh curves and unlocks the time range.
  function collapseExpandedCard(runOnBack = true) {
    if (!_expandedCard) return;
    const detail = _expandedCard.querySelector('.ec-detail');
    if (detail) {
      detail.hidden = true;
      detail.innerHTML = '';
    }
    _expandedCard.removeAttribute('data-active');
    _expandedCard.removeAttribute('data-expanded');
    _expandedCard.querySelector('.ec-header').setAttribute('aria-expanded', 'false');
    if (runOnBack && _expandedOnBack) _expandedOnBack();
    _expandedCard = null;
    _expandedOnBack = null;
    _eclipseDetailEvent = null;
    _eclipseDetailOnBack = null;
    _eclipseDetailType = null;
  }

  // A time in the expanded card. Against a reference day the date is written only where it
  // differs from it; without one the full date and time are.
  const _fmtCardTime = (iso, dayRef) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    const full = TimeState.formatISO(d);
    if (!dayRef) return full;
    if (full.slice(0, 10) === dayRef) return full.slice(11);
    const day = new Intl.DateTimeFormat(I18n.getLocale(), {
      month: 'short',
      day: 'numeric',
      timeZone: TimeState.timezone,
    }).format(d);
    return `<span class="et-day">${day}</span> ${full.slice(11)}`;
  };

  const _fmtDur = (sec) => {
    if (sec == null || isNaN(sec)) return null;
    const s = Math.round(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    if (m >= 60) return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';

    // Under a minute: drop the "0m" and the seconds zero-pad ("54s", not "0m 54s").
    if (m === 0) return r + 's';
    return m + 'm ' + (r < 10 ? '0' : '') + r + 's';
  };

  function _renderInlineDetail(card, { descLine, coordLine, metaLine, times, durLine, dayRef }, onBack) {
    _expandedCard = card;
    _expandedOnBack = onBack;
    card.setAttribute('data-expanded', 'true');
    card.querySelector('.ec-header').setAttribute('aria-expanded', 'true');
    const detail = card.querySelector('.ec-detail');
    if (!detail) return;
    detail.innerHTML =
      (descLine ? `<div class="ec-desc-line">${descLine}</div>` : '') +
      (coordLine ? `<div class="ec-meta-line">${coordLine}</div>` : '') +
      (metaLine ? `<div class="ec-meta-line">${metaLine}</div>` : '') +
      (times.length
        ? `<table class="ec-detail-times">` +
          times
            .map((r) => {
              const desc = r.key ? r.label.replace(new RegExp(`^${r.key}\\s*`), '') : r.label;
              // A time with no contact name or description takes the whole row.
              const names =
                r.key || desc
                  ? `<td class="et-key">${r.key || ''}</td><td class="et-desc"${r.slug ? _glossAttr(r.slug) : ''}>${desc}</td>`
                  : '';
              return `<tr class="et-clickable" data-time="${r.val}">${names}<td class="et-val"${names ? '' : ' colspan="3"'}>${_fmtCardTime(r.val, dayRef)}</td></tr>`;
            })
            .join('') +
          `</table>`
        : '') +
      (durLine ? `<div class="ec-dur-line">${durLine}</div>` : '');
    detail.hidden = false;
    detail.querySelectorAll('.et-clickable').forEach((row) => {
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        TimeState.resetTo(new Date(row.dataset.time));
      });
    });
    requestAnimationFrame(() => card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  // An eclipse opened from elsewhere may be one the "visible here" switch hides; the switch goes
  // off so that its card exists.
  function _reveal(event) {
    if (!_eclUnseen(event)) return;
    _eclHere = false;
    const btn = document.querySelector('.eclipse-filter-row .list-here-btn');
    if (btn) btn.setAttribute('aria-pressed', 'false');
    _eclipseListCtrl.recenter();
    _origShowEclipseList(_eclipseListCtrl, _eclipseListOnSelect);

    // The rebuild may have reopened a card; the mark moves to this event's.
    collapseExpandedCard(false);
    const listEl = document.getElementById('eclipse-list-cards');
    if (!listEl) return;
    listEl.querySelectorAll('.eclipse-card[data-active]').forEach((c) => c.removeAttribute('data-active'));
    const card = listEl.querySelector(`[data-key="${event._kind}-${event.date}"]`);
    if (card) {
      card.setAttribute('data-active', 'true');
      card.scrollIntoView({ block: 'center' });
    }
  }

  function showEclipse(event, onBack) {
    collapseExpandedCard(false);
    _reveal(event);
    const card = document.querySelector('#eclipse-list-cards .eclipse-card[data-active]');
    if (!card) return;

    const totDur = _fmtDur(event.totalDurSec != null ? event.totalDurSec : event.centralDurationSec);
    const parDur = _fmtDur(
      event.partialDurSec != null
        ? event.partialDurSec
        : event.p1 && event.p4
          ? (new Date(event.p4) - new Date(event.p1)) / 1000
          : null
    );

    const metaParts = [];
    if (event.saros != null) metaParts.push(`<span${_glossAttr('saros')}>${_t('eclipse.saros')}</span> ${event.saros}`);
    metaParts.push(
      `<span${_glossAttr('obscuration')}>${_t('eclipse.obscuration')}</span> ${(event.obscuration * 100).toFixed(1)} %`
    );

    // Signed: north of the Earth's centre positive, south negative.
    const solarGamma = event.peak && event.peak.gamma;
    if (solarGamma != null && isFinite(solarGamma))
      metaParts.push(`<span${_glossAttr('gamma')}>γ</span> ${_signed(solarGamma, 3)}`);
    const metaLine = metaParts.join(' · ');

    const central = (event.kind || '').toLowerCase() === 'annular' ? 'annular' : 'total';
    const durParts = [];
    if (totDur)
      durParts.push(`<span${_glossAttr('duration_' + central)}>${_t('eclipse.duration.' + central)}</span> ${totDur}`);
    if (parDur)
      durParts.push(`<span${_glossAttr('duration_partial_solar')}>${_t('eclipse.duration.partial')}</span> ${parDur}`);
    const durLine = durParts.join(' · ');

    const times = [
      { key: 'P1', label: _t('eclipse.contact.p1'), val: event.p1, slug: 'contact_exterior' },
      { key: 'P2', label: _t('eclipse.contact.p2'), val: event.p2, slug: 'contact_interior' },
      { key: 'G', label: _t('eclipse.contact.greatest'), val: event.peak && event.peak.time, slug: 'greatest' },
      { key: 'P3', label: _t('eclipse.contact.p3'), val: event.p3, slug: 'contact_interior' },
      { key: 'P4', label: _t('eclipse.contact.p4'), val: event.p4, slug: 'contact_exterior' },
    ].filter((r) => r.val);

    const coordLine = _eclCoordLine(event);
    _renderInlineDetail(card, { coordLine, metaLine, times, durLine, dayRef: eclipseLocalDate(event) }, onBack);
  }

  function showLunarEclipse(event, onBack) {
    collapseExpandedCard(false);
    _reveal(event);
    const card = document.querySelector('#eclipse-list-cards .eclipse-card[data-active]');
    if (!card) return;
    const t = event.times || {};

    const totDur = _fmtDur(
      event.totalDurSec != null ? event.totalDurSec : t.u2 && t.u3 ? (new Date(t.u3) - new Date(t.u2)) / 1000 : null
    );
    const parDur = _fmtDur(
      event.partialDurSec != null ? event.partialDurSec : t.u1 && t.u4 ? (new Date(t.u4) - new Date(t.u1)) / 1000 : null
    );
    const penDur = _fmtDur(t.p1 && t.p4 ? (new Date(t.p4) - new Date(t.p1)) / 1000 : null);

    const metaParts = [];
    if (event.saros != null) metaParts.push(`<span${_glossAttr('saros')}>${_t('eclipse.saros')}</span> ${event.saros}`);
    metaParts.push(
      `<span${_glossAttr('obscuration')}>${_t('eclipse.obscuration')}</span> ${((event.obscuration || 0) * 100).toFixed(1)} %`
    );

    // lunar.json carries no gamma field; fall back to the runtime-computed γ.
    let gammaVal = event.gamma;
    if ((gammaVal == null || !isFinite(gammaVal)) && typeof EclipseGlyph !== 'undefined' && EclipseGlyph.lunarStats) {
      const ls = EclipseGlyph.lunarStats(event);
      if (ls && ls.gamma != null && isFinite(ls.gamma)) gammaVal = ls.gamma;
    }
    if (gammaVal != null && isFinite(gammaVal))
      metaParts.push(`<span${_glossAttr('gamma')}>γ</span> ${_signed(gammaVal, 3)}`);
    const metaLine = metaParts.join(' · ');

    const durParts = [];
    if (totDur) durParts.push(`<span${_glossAttr('duration_total')}>${_t('eclipse.duration.total')}</span> ${totDur}`);
    if (parDur)
      durParts.push(`<span${_glossAttr('duration_partial')}>${_t('eclipse.duration.partial')}</span> ${parDur}`);
    if (penDur && !parDur)
      durParts.push(`<span${_glossAttr('duration_penumbral')}>${_t('eclipse.duration.penumbral')}</span> ${penDur}`);
    const durLine = durParts.join(' · ');

    const rows = [
      { key: 'P1', label: _t('eclipse.lunar.contact.p1'), val: t.p1, slug: 'penumbral_contact' },
      { key: 'U1', label: _t('eclipse.lunar.contact.u1'), val: t.u1, slug: 'u1_first' },
      { key: 'U2', label: _t('eclipse.lunar.contact.u2'), val: t.u2, slug: 'u2_total_begin' },
      { key: 'G', label: _t('eclipse.lunar.contact.greatest'), val: t.peak, slug: 'greatest' },
      { key: 'U3', label: _t('eclipse.lunar.contact.u3'), val: t.u3, slug: 'u3_total_end' },
      { key: 'U4', label: _t('eclipse.lunar.contact.u4'), val: t.u4, slug: 'u4_last' },
      { key: 'P4', label: _t('eclipse.lunar.contact.p4'), val: t.p4, slug: 'penumbral_contact' },
    ].filter((r) => r.val);

    const coordLine = _eclCoordLine(event);
    _renderInlineDetail(card, { coordLine, metaLine, times: rows, durLine, dayRef: eclipseLocalDate(event) }, onBack);
  }

  let _eclipseFilter = 'solar';

  // Sub-filter armed alongside a solar/lunar primary: solar → central eclipses
  // only (total/annular/hybrid, hiding partials); lunar → total only. Resets on
  // any primary change so a forced-kind navigation never lands on a hidden card.
  let _eclipseCentralOnly = false;

  // Sync the contextual sub-seal to the active primary: label + press state when
  // a specific kind is selected, hidden entirely under the combined ('all') view.
  function updateEclipseSubSeal(content) {
    const btn = content.querySelector('.eclipse-subfilter-btn');
    if (!btn) return;
    if (_eclipseFilter === 'solar' || _eclipseFilter === 'lunar') {
      btn.hidden = false;
      btn.textContent = _t(_eclipseFilter === 'solar' ? 'eclipse.subfilter.central' : 'eclipse.subfilter.total');
      btn.setAttribute('aria-pressed', _eclipseCentralOnly);
    } else {
      btn.hidden = true;
    }
  }

  // Icon-only paging chevron for the eclipse and planet lists (up = earlier, down = later).
  // The label rides on aria-label alone (data-i18n-aria relabels it on locale switch); never
  // data-tip, whose glossary underline and help cursor are wrong for a button.
  function loadMoreBtnHtml(dir) {
    const isEarlier = dir === 'earlier';
    const key = isEarlier ? 'eclipse.list.load_earlier' : 'eclipse.list.load_later';
    const label = _t(key);
    const points = isEarlier ? '6 15 12 9 18 15' : '6 9 12 15 18 9';
    return `<button class="eclipse-load-more eclipse-load-${dir}" type="button" aria-label="${label}" data-i18n-aria="${key}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="${points}"/></svg></button>`;
  }

  function ensureLeftStructure() {
    const content = contentLeft();
    if (!content) return null;
    if (!content.querySelector('#sidebar-left-list')) {
      content.innerHTML = `
        <div id="sidebar-left-list">
          <div class="eclipse-list-header">
            <h3>${_t('eclipse.list.title')}</h3>
          </div>
          <div class="list-filter-row eclipse-filter-row">
            <button class="eclipse-filter-btn" data-filter="solar" aria-pressed="${_eclipseFilter === 'solar'}">${_t('eclipse.filter.solar')}</button>
            <button class="eclipse-filter-btn" data-filter="lunar" aria-pressed="${_eclipseFilter === 'lunar'}">${_t('eclipse.filter.lunar')}</button>
            <button class="eclipse-subfilter-btn" data-sub="central" aria-pressed="false" hidden></button>
            ${hereBtnHtml(_eclHere)}
          </div>
          ${loadMoreBtnHtml('earlier')}
          <div class="eclipse-list" id="eclipse-list-cards"></div>
          ${loadMoreBtnHtml('later')}
        </div>`;
    }
    _updateHandleVisibility();
    return content;
  }

  function showEclipseList(controller, onSelect) {
    // The controller is a windowed chronological view of events; cursorInWin() indexes the event
    // nearest the current time.
    const content = ensureLeftStructure();
    if (!content) return;

    // Pure DOM builder; opening the drawer is onLayerToggle('eclipse-list', true)'s job alone
    // (it honours manualOverride). Opening here would force it open on every re-render and,
    // on mobile, evict the right panel.
    function cardHtmlFor(e, i) {
      if (_eclUnseen(e)) return '';
      const isSolar = e._kind === 'solar';
      const peakTime = isSolar ? e.peak.time : e.times.peak;
      const kindKey = Eclipse.typeKey(e);
      const magLabel = _t('eclipse.card.magnitude');

      // Solar magnitude is topocentric (the catalog value). Lunar magnitude is geocentric,
      // derived from the glyph geometry so penumbral events (catalog magnitude 0) show their
      // real penumbral magnitude.
      let magVal = e.magnitude || 0;
      if (!isSolar && typeof EclipseGlyph !== 'undefined' && EclipseGlyph.lunarMagnitude) {
        const m = EclipseGlyph.lunarMagnitude(e);
        if (m != null && isFinite(m)) magVal = Math.max(0, m);
      }
      const magStr = `<span${_glossAttr('ecl_magnitude')}>${magLabel}</span> ${magVal.toFixed(3)}`;

      const when = TimeState.formatISO(new Date(peakTime)).slice(0, 16);
      const kindGloss = e.nonCentral ? _glossAttr('noncentral_eclipse') : '';
      const name = `<span class="ec-kind"${kindGloss}>${_eclName(e)}</span>`;
      const glyphSvg =
        typeof EclipseGlyph !== 'undefined'
          ? EclipseGlyph.render(e, { size: 42, idPrefix: `eg-${e._kind}-${e.date}` })
          : '';
      return `
        <div class="eclipse-card" data-idx="${i}" data-key="${e._kind}-${e.date}" data-kind="${e._kind}" data-ecltype="${e.nonCentral ? 'noncentral' : kindKey}">
          <div class="ec-header" role="button" tabindex="0" aria-expanded="false">
            <span class="ec-glyph">${glyphSvg}</span>
            <div class="ec-body">
              <div class="ec-row1">
                <span class="ec-name">${name}</span>
                <span class="ec-dt">${relativeTimeLabel(e._peakMs)}</span>
              </div>
              <div class="ec-row2"><span class="ec-date">${when}</span> · ${magStr}</div>
            </div>
          </div>
          <div class="ec-detail" hidden></div>
        </div>`;
    }

    // Assigning onclick replaces prior listeners, so re-wiring is idempotent.
    const earlierBtn = content.querySelector('.eclipse-load-earlier');
    const laterBtn = content.querySelector('.eclipse-load-later');

    const listEl = content.querySelector('#eclipse-list-cards');
    let _winEvents = [];

    // Paging must trim to FILTER_MAX_WINDOW while a filter is armed, not the 60-event
    // unfiltered cap, or each page collapses the window and empties the panel.
    const narrowed = () => _eclipseFilter !== 'all' || _eclipseCentralOnly;
    const effMax = () => (_eclHereActive() ? Infinity : narrowed() ? FILTER_MAX_WINDOW : controller.maxWindow());

    // Trim after expanding the window; return the number trimmed so scroll indices can be
    // corrected.
    function _maybeTrimLater() {
      // Freeze the tail once the window reaches the true last event: trimming it
      // there would delete the cards the user just paged down to. Slide only
      // while the bottom edge is still mid-list.
      if (!controller.canLoadLater()) return 0;
      const excess = controller.windowSize() - effMax();
      if (excess <= 0) return 0;
      return controller.trimLater(excess);
    }

    function _maybeTrimEarlier() {
      // Mirror of _maybeTrimLater: keep the head frozen at the true first event.
      if (!controller.canLoadEarlier()) return 0;
      const excess = controller.windowSize() - effMax();
      if (excess <= 0) return 0;
      return controller.trimEarlier(excess);
    }

    earlierBtn.onclick = () => {
      const prevLen = controller.events().length;
      controller.loadEarlier();
      const added = controller.events().length - prevLen;
      _maybeTrimLater();
      renderCards({ scrollTo: { type: 'preserveAfterPrepend', added: added } });
    };
    laterBtn.onclick = () => {
      const prevLen = controller.events().length;
      controller.loadLater();
      const trimmed = _maybeTrimEarlier();
      renderCards({ scrollTo: { type: 'index', index: prevLen - trimmed } });
    };

    _wirePaging(listEl, controller, {
      earlierBtn,
      laterBtn,
      renderCards,
      trimEarlier: _maybeTrimEarlier,
      trimLater: _maybeTrimLater,
    });

    // Filters apply through CSS (data-filter / data-central on the list container), so toggling
    // never rebuilds the DOM; it only re-centres the cursor. This mirrors the CSS rules so the
    // cursor math matches what is shown.
    const isVisibleCard = (node) => {
      if (_eclipseFilter !== 'all' && node.dataset.kind !== _eclipseFilter) return false;
      if (!_eclipseCentralOnly) return true;
      const t = node.dataset.ecltype;
      if (_eclipseFilter === 'solar') return t !== 'partial' && t !== 'noncentral';
      if (_eclipseFilter === 'lunar') return t !== 'partial' && t !== 'penumbral';
      return true;
    };

    // The card at window index `idx`, or the nearest visible one when a filter hides it.
    function nodeAt(idx) {
      let node = listEl.querySelector(`.eclipse-card[data-idx="${idx}"]`);
      if (node && !isVisibleCard(node)) node = null;
      if (!node) {
        let bestDist = Infinity;
        listEl.querySelectorAll('.eclipse-card').forEach((c) => {
          if (!isVisibleCard(c)) return;
          const d = Math.abs(+c.dataset.idx - idx);
          if (d < bestDist) {
            bestDist = d;
            node = c;
          }
        });
      }
      return node;
    }

    function scrollToIdx(idx, block, markActive) {
      const node = nodeAt(idx);
      if (!node) return;
      if (markActive) node.setAttribute('data-active', 'true');
      node.scrollIntoView({ block });
    }

    function positionCursor() {
      collapseExpandedCard();
      listEl.querySelectorAll('.eclipse-card[data-active]').forEach((c) => c.removeAttribute('data-active'));
      scrollToIdx(controller.cursorInWin(), 'center', true);
    }

    // Sizes the window for the armed filters, re-rendering only when it changed.
    function refit() {
      const before = controller.windowSize();
      if (_eclHereActive() || narrowed()) fillWindow();
      else shrinkWindow(controller);
      if (controller.windowSize() !== before) renderCards();
      else positionCursor();
    }

    // Narrows the list to the eclipses seen from the place once the catalog has been walked, and
    // widens it again when the switch or the place goes.
    let hereApplied = _eclHereActive();
    const hereBtn = content.querySelector('.eclipse-filter-row .list-here-btn');
    function applyHere() {
      const show = () => {
        hereBtn.removeAttribute('aria-busy');
        if (!listEl.isConnected) return;
        const on = _eclHereActive();
        if (!on && !hereApplied) return;
        if (!on) controller.recenter();
        fillWindow();
        hereApplied = on;
        renderCards();
      };
      if (!_eclHere || !_herePlace()) return show();
      hereBtn.setAttribute('aria-busy', 'true');
      Eclipse.ready(() => _scanEclipses(show));
    }
    hereBtn.onclick = () => {
      _eclHere = !_eclHere;
      hereBtn.setAttribute('aria-pressed', _eclHere);
      applyHere();
      if (typeof AppState !== 'undefined') AppState.touch();
    };

    // Wire filter buttons — CSS-only show/hide, no re-render. Changing the
    // primary kind clears any armed central-only sub-filter (its meaning is
    // tied to the active kind) and re-syncs the contextual sub-seal.
    content.querySelectorAll('.eclipse-filter-btn').forEach((btn) => {
      btn.onclick = () => {
        const f = btn.dataset.filter;
        _eclipseFilter = _eclipseFilter === f ? 'all' : f;
        _eclipseCentralOnly = false;
        delete listEl.dataset.central;
        content.querySelectorAll('.eclipse-filter-btn').forEach((b) => {
          b.setAttribute('aria-pressed', b.dataset.filter === _eclipseFilter);
        });
        listEl.dataset.filter = _eclipseFilter;
        updateEclipseSubSeal(content);
        refit();
        if (typeof AppState !== 'undefined') AppState.touch();
      };
    });

    // Contextual central-only sub-filter — an independent on/off armed on top of
    // the active primary kind. Kept off the .eclipse-filter-btn class so it never
    // trips the primary handler, which keys off data-filter.
    const subBtn = content.querySelector('.eclipse-subfilter-btn');
    if (subBtn) {
      subBtn.onclick = () => {
        _eclipseCentralOnly = !_eclipseCentralOnly;
        if (_eclipseCentralOnly) listEl.dataset.central = '1';
        else delete listEl.dataset.central;
        subBtn.setAttribute('aria-pressed', _eclipseCentralOnly);
        refit();
        if (typeof AppState !== 'undefined') AppState.touch();
      };
    }
    updateEclipseSubSeal(content);
    if (_eclipseCentralOnly) listEl.dataset.central = '1';

    // Single delegated click handler (replaces the per-card listeners).
    listEl.onclick = (ev) => {
      if (ev.target.closest('.ec-detail')) return;
      const card = ev.target.closest('.eclipse-card');
      if (!card || !listEl.contains(card) || _selectingIn(card)) return;
      if (card === _expandedCard) {
        collapseExpandedCard();
        if (typeof Eclipse !== 'undefined') Eclipse.dismiss();
        return;
      }
      listEl.querySelectorAll('.eclipse-card[data-active]').forEach((c) => c.removeAttribute('data-active'));
      card.setAttribute('data-active', 'true');
      if (onSelect) onSelect(_winEvents[+card.dataset.idx]);
    };

    function renderCards(opts) {
      opts = opts || { scrollTo: { type: 'cursor' } };
      const savedEvent = _eclipseDetailEvent;
      const savedType = _eclipseDetailType;
      const savedBack = _eclipseDetailOnBack;
      _expandedCard = null;
      _winEvents = controller.events();
      listEl.dataset.filter = _eclipseFilter;
      _keepCardFocus(listEl, () => (listEl.innerHTML = _winEvents.map((e, i) => cardHtmlFor(e, i)).join('')));

      earlierBtn.disabled = !controller.canLoadEarlier();
      laterBtn.disabled = !controller.canLoadLater();

      const target = opts.scrollTo;
      if (!target || target.type === 'cursor') positionCursor();
      else if (target.type === 'index') scrollToIdx(target.index, 'start', false);
      else if (target.type === 'preserveAfterPrepend') scrollToIdx(target.added, 'start', false);
      else if (target.type === 'restore') listEl.scrollTop = target.scrollTop;

      if (opts.newRange) {
        const { from, to } = opts.newRange;
        for (let i = from; i < to; i++) {
          const card = listEl.querySelector(`.eclipse-card[data-idx="${i}"]`);
          if (card) card.classList.add('ec-new');
        }
      }

      if (savedEvent) {
        const idx = _winEvents.findIndex((ev) => ev.date === savedEvent.date && ev._kind === savedType);
        if (idx >= 0) {
          const card = listEl.querySelector(`.eclipse-card[data-idx="${idx}"]`);
          if (card) {
            // The detail renderer fills the active card, so the cursor's mark must go first.
            listEl.querySelectorAll('.eclipse-card[data-active]').forEach((c) => c.removeAttribute('data-active'));
            card.setAttribute('data-active', 'true');
            if (savedType === 'lunar') {
              _origShowLunarEclipse(savedEvent, savedBack);
            } else {
              _origShowEclipse(savedEvent, savedBack);
            }
          }
        }
      }
    }

    // Fill the window for the armed filter, as a click on it would. The default ±10-event window
    // is drawn from all events, so under a filter it can hold almost no matching cards.
    // With the "visible here" switch on the window takes the whole catalog, as cards are built
    // only for the few eclipses that pass.
    function fillWindow() {
      if (_eclHereActive()) {
        controller.loadEarlier(Infinity);
        controller.loadLater(Infinity);
      } else if (narrowed()) autoFillWindow(controller, eclipseEventMatches, fillTarget(listEl), FILTER_MAX_WINDOW);
    }

    _wireCardKeys(listEl);
    fillWindow();
    renderCards();
    _trackList({ listEl, controller, nodeAt, fillWindow, renderCards, applyHere, msAt: (i) => _winEvents[i]._peakMs });
    applyHere();
  }

  // ---- Planetary Events List ----

  // Card and scroll machinery mirrors showEclipseList. The only filter is the multi-select
  // body chip row.

  // Body glyphs; Uranus uses the astronomical symbol ⛢ (not astrological ♅). MUST equal the
  // symbols in planets.js CONFIGS.
  const PEV_BODY_SYM = {
    sun: '☉',
    moon: '☾',
    mercury: '☿',
    venus: '♀',
    mars: '♂',
    jupiter: '♃',
    saturn: '♄',
    uranus: '⛢',
    neptune: '♆',
  };

  // Glossary slug per event type, for the type-label hover card.
  const PEV_TYPE_SLUG = {
    opposition: 'pev_opposition',
    conjunction: 'pev_conjunction',
    inferior_conjunction: 'pev_conj_inferior',
    superior_conjunction: 'pev_conj_superior',
    quadrature: 'pev_quadrature',
    greatest_elongation: 'pev_greatest_elong',
    station_retrograde: 'pev_station',
    station_direct: 'pev_station',
    appulse: 'pev_conjunction',
    appulse_star: 'pev_conjunction',
    new_moon: 'pev_moon_phase',
    first_quarter: 'pev_moon_phase',
    full_moon: 'pev_moon_phase',
    last_quarter: 'pev_moon_phase',
    comet_perihelion: 'pev_perihelion',
    comet_perigee: 'pev_perigee',
    comet_reach: 'pev_comet_milestone',
    comet_fade: 'pev_comet_milestone',
  };

  // Phenomenon symbol for single-body (Sun-relative) events, shown in the glyph's right slot
  // next to the planet disk.
  const PEV_PHENOM_SYM = {
    opposition: '☍',
    conjunction: '☌',
    inferior_conjunction: '☌',
    superior_conjunction: '☌',
    quadrature: '∟',
    greatest_elongation: '∠',
    station_retrograde: '↺',
    station_direct: '↻',
    // ✦ marks brightening past a magnitude milestone, ✧ fading past it. Lunar phases have no
    // symbol: the phased disk in the left slot already shows the phase.
    comet_perihelion: '☉',
    comet_perigee: '⊕',
    comet_reach: '✦',
    comet_fade: '✧',
  };

  const PEV_BODY_CHIPS = [
    'mercury',
    'venus',
    'mars',
    'asteroids',
    'jupiter',
    'saturn',
    'uranus',
    'neptune',
    'comet',
    'star',
    'moon',
  ];

  // The three main-belt bodies collapse into a single 'asteroids' filter chip
  // (⚳). Events still carry their real per-body id in `bodies`, so the chip
  // matches any of these — mirroring how the 'star' chip matches 'star:*' ids.
  const PEV_ASTEROID_IDS = ['ceres', 'pallas', 'vesta'];
  const PEV_DISK_ICON_PX = 20;

  // Active filter set persists across re-renders (empty set = show all).
  const _pevFilterBodies = new Set();

  function pevBodyName(id) {
    if (id.indexOf('star:') === 0) {
      const s = id.slice(5);
      return _t('pev.star.' + s) || s.charAt(0).toUpperCase() + s.slice(1);
    }

    // Before the roster loads, or for an unknown id, show the bare id.
    if (id.indexOf('comet:') === 0) {
      return (typeof Comet !== 'undefined' && Comet.displayName(id)) || id.slice(6).toUpperCase();
    }
    return _t('pev.body.' + id) || id;
  }

  // Body name for the merged event+object phrase; zh uses a short form (月 = Moon). Gated on
  // I18n.isZh(), because _t() falls back to the zh-Hans dictionary and would leak the short
  // form into every other locale.
  function pevBodyPhraseName(id) {
    if (I18n.isZh()) {
      const shortKey = 'pev.body_short.' + id;
      const s = _t(shortKey);
      if (s && s !== shortKey) return s;
    }
    return pevBodyName(id);
  }

  function pevTypeLabel(e) {
    // Directional configs (quadrature, greatest elongation) use per-direction
    // keys so each locale phrases E/W naturally ("Eastern quadrature", "东方照").
    let key = 'pev.type.' + e.type;
    if ((e.type === 'quadrature' || e.type === 'greatest_elongation') && e.elongDir) key += '_' + e.elongDir;

    // Comet brightness milestones name their threshold inline (增亮至 3 等 = Brightens to
    // magnitude 3); only these events carry `level`, so the param is harmless elsewhere.
    const params = e.level != null ? { level: e.level } : undefined;
    const s = _t(key, params);
    if (s && s !== key) return s;
    const base = _t('pev.type.' + e.type, params);
    return base && base !== 'pev.type.' + e.type ? base : e.type;
  }

  // Same directional-key-with-fallback shape as pevTypeLabel, for the
  // pev.desc.* narrative-sentence templates (single-body events only —
  // appulse/appulse_star share one template, pev.desc.conjunction_pair).
  function pevDescKey(e) {
    let key = 'pev.desc.' + e.type;
    if ((e.type === 'quadrature' || e.type === 'greatest_elongation') && e.elongDir) key += '_' + e.elongDir;
    return key;
  }

  // The non-primary body in a two-body event (primary is already picked by
  // the build script: Moon if present, else the brighter of the pair).
  function pevOtherBody(e) {
    return e.bodies[0] === e.primary ? e.bodies[1] : e.bodies[0];
  }

  // Merged object + phenomenon phrase, e.g. 木星 = Jupiter, 西方照 = western quadrature. A
  // locale-authored template, so word order can differ per language. The primary body leads a
  // two-body phrase.
  function pevPhraseHtml(e) {
    const slug = PEV_TYPE_SLUG[e.type];
    const typeHtml = `<span class="ec-kind"${slug ? _glossAttr(slug) : ''}>${pevTypeLabel(e)}</span>`;
    if (slug === 'pev_moon_phase' && !I18n.isZh()) return typeHtml;
    if (e.bodies.length === 1) {
      return _t('pev.phrase.single', { body: pevBodyPhraseName(e.bodies[0]), type: typeHtml });
    }
    return _t('pev.phrase.pair', {
      body1: pevBodyPhraseName(e.primary),
      type: typeHtml,
      body2: pevBodyPhraseName(pevOtherBody(e)),
    });
  }

  // Non-star bodies in a two-body event, ordered by apparent angular
  // diameter (largest first) — the glyph draws the visually bigger disk on
  // the left. A star has no disk and always sorts last.
  function pevOrderedDiskIds(e) {
    const withSize = e.bodies.map((id) => {
      if (id.indexOf('star:') === 0) return { id, size: -1 };
      const cfg = Planets.CONFIGS.find((c) => c.id === id);
      const size = cfg ? Planets.bodyAngularDiamArcsec(cfg.body, id, new Date(e.time)) : 0;
      return { id, size: isNaN(size) ? 0 : size };
    });
    withSize.sort((a, b) => b.size - a.size);
    return withSize.map((x) => x.id);
  }

  function pevDiskOrStarHtml(id, date) {
    if (id.indexOf('star:') === 0) return '<span class="pev-glyph-star"></span>';
    if (id.indexOf('comet:') === 0) return '<span class="pev-glyph-comet">☄︎</span>';
    return Planets.buildEventDiskIcon(id, date, PEV_DISK_ICON_PX);
  }

  // Two-slot glyph: single-body events pair the planet disk with its
  // phenomenon symbol; two-body events pair two disks (or disk + star)
  // ordered by apparent size.
  function pevGlyphHtml(e) {
    const date = new Date(e.time);
    if (e.bodies.length === 1) {
      const rightSym = PEV_PHENOM_SYM[e.type] || '';
      const disk = `<span class="pev-glyph-slot">${pevDiskOrStarHtml(e.bodies[0], date)}</span>`;

      // Drop the empty phenom slot entirely when there is no right-hand symbol
      // (e.g. moon phases, whose left disk already shows the phase) so the lone
      // disk centres in the glyph column instead of hugging the left slot.
      if (!rightSym) return disk;
      return disk + `<span class="pev-glyph-slot pev-glyph-phenom">${rightSym}</span>`;
    }
    return pevOrderedDiskIds(e)
      .map((id) => `<span class="pev-glyph-slot">${pevDiskOrStarHtml(id, date)}</span>`)
      .join('');
  }

  // Space Latin↔CJK boundaries, e.g. 视亮度 = apparent brightness: "ATLAS视亮度" → "ATLAS 视亮度".
  // Only ideographs and kana count as CJK, so fullwidth punctuation keeps its own spacing.
  // Idempotent: an already-spaced boundary has no adjacent pair to match.
  const _CJK_RUN = '\\u4e00-\\u9fff\\u3040-\\u30ff';
  const _CJK_AFTER_LATIN = new RegExp('([A-Za-z0-9])([' + _CJK_RUN + '])', 'g');
  const _CJK_BEFORE_LATIN = new RegExp('([' + _CJK_RUN + '])([A-Za-z0-9])', 'g');

  function _cjkLatinSpace(s) {
    return s.replace(_CJK_AFTER_LATIN, '$1 $2').replace(_CJK_BEFORE_LATIN, '$1 $2');
  }

  function _fmtSep(deg) {
    return deg < 1 ? deg.toFixed(2) + '°' : deg.toFixed(1) + '°';
  }

  // Time from now to `ms` in hours, days or years: "in 3d", "2h ago".
  function relativeTimeLabel(ms) {
    const dt = ms - TimeState.current.getTime();
    const absDays = Math.abs(dt) / 86400000;
    const suffix = dt < 0 ? 'ago' : 'later';
    if (Math.abs(dt) < 1800000) return _t('eclipse.time.now');
    return absDays < 1
      ? _t('eclipse.time.hours_' + suffix, { n: Math.round(Math.abs(dt) / 3600000) })
      : absDays < 365
        ? _t('eclipse.time.days_' + suffix, { n: Math.round(absDays) })
        : _t('eclipse.time.years_' + suffix, { n: (absDays / 365).toFixed(1) });
  }

  // The figures of an event. A card shows the first beside its time: the separation of a pair,
  // the elongation at a greatest elongation, else the magnitude. The rest go into the expanded card.
  function pevFigures(e) {
    const out = [];
    if (e.sep != null)
      out.push(`<span${_glossAttr('pev_separation')}>${_t('pev.card.separation')}</span> ${_fmtSep(e.sep)}`);
    else if (e.type === 'greatest_elongation')
      out.push(`<span${_glossAttr('pev_elongation')}>${_t('pev.card.elongation')}</span> ${e.elong.toFixed(1)}°`);
    if (e.mag != null)
      out.push(`<span${_glossAttr('magnitude')}>${_t('pev.card.magnitude')}</span> ${_signed(e.mag, 1)}`);
    return out;
  }

  function planetCardHtml(e, i) {
    const dt = relativeTimeLabel(e._timeMs);
    const when = TimeState.formatISO(new Date(e.time)).slice(0, 16);
    const bodies = e.bodies.join(' ');
    const figure = pevFigures(e)[0];
    return (
      `<div class="eclipse-card pev-card" data-idx="${i}" data-key="${e.type} ${e.time} ${bodies}" data-type="${e.cat}" data-bodies="${bodies}">` +
      `<div class="ec-header" role="button" tabindex="0" aria-expanded="false">` +
      `<span class="ec-glyph pev-glyph">${pevGlyphHtml(e)}</span>` +
      `<div class="ec-body">` +
      `<div class="ec-row1"><span class="ec-name pev-phrase">${pevPhraseHtml(e)}</span><span class="ec-dt">${dt}</span></div>` +
      `<div class="ec-row2"><span class="ec-date">${when}</span>${figure ? ' · ' + figure : ''}</div>` +
      `</div></div><div class="ec-detail" hidden></div></div>`
    );
  }

  function showPlanetEventDetail(e, card) {
    collapseExpandedCard(false);
    if (!card) return;
    const meta = pevFigures(e).slice(1);
    if (e.con) {
      const con = _t('constellation.' + e.con);
      meta.unshift(`<span${_glossAttr('pev_constellation')}>${_t('pev.card.in_constellation', { con })}</span>`);
    }

    // Description sentences use each body's full name, never the merged header's short form
    // (月 = Moon).
    let descLine;
    if (e.bodies.length === 1) {
      const params = { body: pevBodyName(e.bodies[0]) };
      if (e.type === 'comet_perigee' && e.dist != null) params.dist = e.dist.toFixed(3);

      // Perihelion carries a heliocentric distance (q) rather than a geocentric one.
      if (e.type === 'comet_perihelion' && e.helioDist != null) params.dist = e.helioDist.toFixed(3);
      if (e.level != null) params.level = e.level;
      descLine = _t(pevDescKey(e), params);
    } else {
      descLine = _t('pev.desc.conjunction_pair', {
        body1: pevBodyName(e.primary),
        body2: pevBodyName(pevOtherBody(e)),
        sep: _fmtSep(e.sep),
        dir: _t('pev.dir.' + e.dir),
      });
    }
    descLine = _cjkLatinSpace(descLine);
    const times = [{ label: '', val: e.time }];
    _renderInlineDetail(card, { descLine, metaLine: meta.join(' · '), times, durLine: '' }, null);
  }

  // A filtered list may grow past the 60-event unfiltered cap.
  const FILTER_MAX_WINDOW = 200;

  // Under-estimates the collapsed card height so fillTarget overshoots the real count and the
  // panel fills instead of leaving a bottom gap.
  const PEV_MIN_CARD_PX = 64;
  function fillTarget(listEl) {
    return Math.ceil((listEl.clientHeight || 320) / PEV_MIN_CARD_PX) + 1;
  }

  // Grow the window outward until `target` events pass the predicate, the data is exhausted,
  // or the window reaches maxSize. Returns whether it grew; the caller re-renders.
  function autoFillWindow(controller, predicate, target, maxSize) {
    const startSize = controller.windowSize();
    let guard = 0;
    while (guard++ < 128) {
      if (controller.events().filter(predicate).length >= target) break;
      if (controller.windowSize() >= maxSize) break;
      let grew = false;
      if (controller.canLoadEarlier()) {
        controller.loadEarlier();
        grew = true;
      }
      if (controller.canLoadLater()) {
        controller.loadLater();
        grew = true;
      }
      if (!grew) break;
    }
    return controller.windowSize() > startSize;
  }

  // Trim a cleared filter's oversized window back to the unfiltered cap, split across
  // both ends so the cursor stays roughly centred. Paired with autoFillWindow: grow on
  // a filter, shrink on clear.
  function shrinkWindow(controller) {
    const excess = controller.windowSize() - controller.maxWindow();
    if (excess <= 0) return;
    const half = Math.floor(excess / 2);
    controller.trimEarlier(half);
    controller.trimLater(excess - half);
  }

  // Does body id `b` satisfy the active chip set? Direct membership, plus aggregate chips:
  // 'star' covers 'star:*' ids, 'comet' 'comet:*' ids, 'asteroids' the three main-belt ids.
  function pevBodyChipMatches(b) {
    return (
      _pevFilterBodies.has(b) ||
      (b.indexOf('star:') === 0 && _pevFilterBodies.has('star')) ||
      (b.indexOf('comet:') === 0 && _pevFilterBodies.has('comet')) ||
      (PEV_ASTEROID_IDS.includes(b) && _pevFilterBodies.has('asteroids'))
    );
  }

  function pevEventMatches(e) {
    if (_pevFilterBodies.size === 0) return true;
    return e.bodies.some(pevBodyChipMatches);
  }

  function eclipseEventMatches(e) {
    if (_eclipseFilter !== 'all' && e._kind !== _eclipseFilter) return false;
    if (!_eclipseCentralOnly) return true;
    const t = (e.kind || '').toLowerCase();
    if (_eclipseFilter === 'solar') return t !== 'partial' && !e.nonCentral;
    if (_eclipseFilter === 'lunar') return t !== 'partial' && t !== 'penumbral';
    return true;
  }

  function ensurePlanetLeftStructure() {
    const content = contentLeft();
    if (!content) return null;
    if (!content.querySelector('#sidebar-left-plist')) {
      const bodyChips = PEV_BODY_CHIPS.map((b) => {
        const sym = b === 'star' ? '✶' : b === 'asteroids' ? '⚳' : b === 'comet' ? '☄︎' : PEV_BODY_SYM[b];
        const name =
          b === 'star'
            ? _t('pev.filter.star')
            : b === 'asteroids'
              ? _t('pev.filter.asteroids')
              : b === 'comet'
                ? _t('pev.filter.comet')
                : pevBodyName(b);
        return `<button class="pev-body-chip" data-body="${b}" aria-pressed="${_pevFilterBodies.has(b)}" aria-label="${name}"${_glossTip(name)}>${sym}</button>`;
      }).join('');
      content.innerHTML = `
        <div id="sidebar-left-plist">
          <div class="eclipse-list-header">
            <h3>${_t('pev.list.title')}</h3>
          </div>
          <div class="list-filter-row pev-filter-bodies">${hereBtnHtml(_pevHere, 'list.filter.here.planets.tooltip')}${bodyChips}</div>
          ${loadMoreBtnHtml('earlier')}
          <div class="eclipse-list" id="planet-list-cards"></div>
          ${loadMoreBtnHtml('later')}
        </div>`;
    }
    _updateHandleVisibility();
    return content;
  }

  // Drag-to-scroll for the body-chip row, which overflows the narrow drawer with its scrollbar
  // hidden. A left-button drag becomes scrollLeft and the click that ends it is swallowed.
  // Skipped for touch (native panning) and when the row does not overflow.
  function _wirePevDragScroll(row) {
    if (!row || row.dataset.pevDragWired) return;
    row.dataset.pevDragWired = '1';

    // Fade a side only while content is hidden that way: none at scrollLeft 0, none on the
    // right at the far end, neither when the row does not overflow.
    const updateFade = () => {
      const max = row.scrollWidth - row.clientWidth;
      row.classList.toggle('pev-fade-l', row.scrollLeft > 1);
      row.classList.toggle('pev-fade-r', max > 1 && row.scrollLeft < max - 1);
    };
    row.addEventListener('scroll', updateFade, { passive: true });

    // A viewport resize changes overflow (wide row fits → narrow row scrolls) but
    // fires no scroll event, so recompute on resize too. Skip once the row leaves
    // the DOM so a stale rebuilt row is never touched.
    window.addEventListener('resize', () => {
      if (row.isConnected) updateFade();
    });
    updateFade();

    let down = false;
    let dragged = false;
    let startX = 0;
    let startLeft = 0;
    row.addEventListener(
      'click',
      (e) => {
        if (dragged) {
          e.stopPropagation();
          e.preventDefault();
        }
      },
      true
    );
    row.addEventListener('pointerdown', (e) => {
      dragged = false;
      if (e.pointerType === 'touch' || e.button !== 0) return;
      if (row.scrollWidth - row.clientWidth < 1) return;
      down = true;
      startX = e.clientX;
      startLeft = row.scrollLeft;
    });
    row.addEventListener('pointermove', (e) => {
      if (!down) return;
      const dx = e.clientX - startX;

      // Capture only once a real drag begins: capturing on pointerdown would retarget the
      // closing click from the chip to this row, so a plain click would never toggle the chip.
      if (!dragged && Math.abs(dx) > 3) {
        dragged = true;
        row.setPointerCapture(e.pointerId);
        row.classList.add('pev-dragging');
      }
      if (!dragged) return;
      row.scrollLeft = startLeft - dx;
      e.preventDefault();
    });

    const end = (e) => {
      if (!down) return;
      down = false;
      row.classList.remove('pev-dragging');
      try {
        row.releasePointerCapture(e.pointerId);
      } catch (_) {}
    };
    row.addEventListener('pointerup', end);
    row.addEventListener('pointercancel', end);

    // Edge nudge: clicking the chip at the visible left/right edge scrolls the row to expose its
    // hidden neighbour. Runs in the bubble phase, after the chip's own toggle; a drag-click is
    // stopped in the capture phase above and never reaches here.
    row.addEventListener('click', (e) => {
      const chip = e.target.closest('.pev-body-chip');
      if (!chip || row.scrollWidth - row.clientWidth < 1) return;
      const rowRect = row.getBoundingClientRect();
      const visible = [...row.querySelectorAll('.pev-body-chip')].filter((c) => {
        const r = c.getBoundingClientRect();
        return r.right > rowRect.left + 1 && r.left < rowRect.right - 1;
      });
      const inset = 24;

      // Reveal the hidden neighbour past the clicked edge chip; with no neighbour, reveal the
      // chip itself if the fade clips it. Aiming past the true end is safe: the browser clamps
      // scrollLeft to [0, max]. The direction guard scrolls only the way that exposes more.
      const prev = chip.previousElementSibling;
      const next = chip.nextElementSibling;
      if (chip === visible[0]) {
        const target = prev || chip;
        const d = target.getBoundingClientRect().left - (rowRect.left + inset);
        if (d < 0) row.scrollTo({ left: row.scrollLeft + d, behavior: 'smooth' });
      } else if (chip === visible[visible.length - 1]) {
        const target = next || chip;
        const d = target.getBoundingClientRect().right - (rowRect.right - inset);
        if (d > 0) row.scrollTo({ left: row.scrollLeft + d, behavior: 'smooth' });
      }
    });
  }

  // Fly the map to the event's sub-point(s) at event time, jump the clock, and open trajectories
  // for every participating body. jumpTo (not setTime) marks a discrete navigation, so
  // BodyTrajectory clears previously open trajectories before these are opened.
  function _jumpToPevEvent(e) {
    const map = window.appMap;
    if (!map) return;
    const t = new Date(e._timeMs);
    TimeState.jumpTo(t);
    const pts = e.bodies.map((id) => Planets.getSearchLatLng(id, t)).filter(Boolean);
    if (pts.length > 0) {
      const centerLng = map.getCenter().lng;
      const lngs = pts.map((p) => {
        let lng = p.lng;
        while (lng - centerLng > 180) lng -= 360;
        while (lng - centerLng < -180) lng += 360;
        return lng;
      });

      // Centre on the sub-point (one body) or the wrap-normalised midpoint (two). An appulse's
      // two bodies fit a zoom-6 viewport. Asteroids use zoom 8 so their dot and engraving icon
      // are drawn on landing.
      const lat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
      const lng = lngs.reduce((s, l) => s + l, 0) / lngs.length;
      const jumpZoom = e.bodies.some((b) => PEV_ASTEROID_IDS.includes(b)) ? 8 : 6;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      map.flyTo([lat, lng], jumpZoom, { animate: !reduced });
    }
    if (typeof BodyTrajectory !== 'undefined') {
      e.bodies.forEach((id) => {
        if (!BodyTrajectory.isOn(id)) BodyTrajectory.toggle(id);
      });
    }
  }

  function showPlanetEventList(controller, onSelect) {
    const content = ensurePlanetLeftStructure();
    if (!content) return;

    // Pure DOM builder: opening is onLayerToggle('planet-events', true)'s job, so a re-render
    // (locale switch, card flip) never forces the drawer open or evicts the right panel on
    // mobile.
    const earlierBtn = content.querySelector('.eclipse-load-earlier');
    const laterBtn = content.querySelector('.eclipse-load-later');
    const listEl = content.querySelector('#planet-list-cards');
    let _winEvents = [];

    // The controller windows over the filtered subset (see setFilter), so every
    // card in the window is a match — the 60-event cap holds whether or not a
    // filter is active, no larger filtered bound needed.
    const effMax = () => controller.maxWindow();

    function _maybeTrimLater() {
      // Freeze the tail once the window reaches the true last event: trimming it
      // there would delete the cards the user just paged down to. Slide only
      // while the bottom edge is still mid-list.
      if (!controller.canLoadLater()) return 0;
      const excess = controller.windowSize() - effMax();
      return excess > 0 ? controller.trimLater(excess) : 0;
    }

    function _maybeTrimEarlier() {
      // Mirror of _maybeTrimLater: keep the head frozen at the true first event.
      if (!controller.canLoadEarlier()) return 0;
      const excess = controller.windowSize() - effMax();
      return excess > 0 ? controller.trimEarlier(excess) : 0;
    }

    // The card at window index `idx`, or the nearest visible one when a filter hides it.
    function nodeAt(idx) {
      let node = listEl.querySelector(`.pev-card[data-idx="${idx}"]`);
      if (node && node.style.display === 'none') node = null;
      if (!node) {
        let best = Infinity;
        listEl.querySelectorAll('.pev-card').forEach((c) => {
          if (c.style.display === 'none') return;
          const d = Math.abs(+c.dataset.idx - idx);
          if (d < best) {
            best = d;
            node = c;
          }
        });
      }
      return node;
    }

    function scrollToIdx(idx, block, markActive) {
      const node = nodeAt(idx);
      if (!node) return;
      if (markActive) node.setAttribute('data-active', 'true');
      node.scrollIntoView({ block });
    }

    function positionCursor() {
      collapseExpandedCard();
      listEl.querySelectorAll('.pev-card[data-active]').forEach((c) => c.removeAttribute('data-active'));
      scrollToIdx(controller.cursorInWin(), 'center', true);
    }

    function renderCards(opts) {
      opts = opts || { scrollTo: { type: 'cursor' } };
      _expandedCard = null;
      _winEvents = controller.events();
      _keepCardFocus(listEl, () => (listEl.innerHTML = _winEvents.map((e, i) => planetCardHtml(e, i)).join('')));
      earlierBtn.disabled = !controller.canLoadEarlier();
      laterBtn.disabled = !controller.canLoadLater();
      const target = opts.scrollTo;
      if (!target || target.type === 'cursor') positionCursor();
      else if (target.type === 'index') scrollToIdx(target.index, 'start', false);
      else if (target.type === 'preserveAfterPrepend') scrollToIdx(target.added, 'start', false);
      else if (target.type === 'restore') listEl.scrollTop = target.scrollTop;
      if (opts.newRange) {
        for (let i = opts.newRange.from; i < opts.newRange.to; i++) {
          const c = listEl.querySelector(`.pev-card[data-idx="${i}"]`);
          if (c) c.classList.add('ec-new');
        }
      }
    }

    earlierBtn.onclick = () => {
      const prevLen = controller.events().length;
      controller.loadEarlier();
      const added = controller.events().length - prevLen;
      _maybeTrimLater();
      renderCards({ scrollTo: { type: 'preserveAfterPrepend', added }, newRange: { from: 0, to: added } });
    };
    laterBtn.onclick = () => {
      const prevLen = controller.events().length;
      controller.loadLater();
      const trimmed = _maybeTrimEarlier();
      renderCards({ scrollTo: { type: 'index', index: prevLen - trimmed } });
    };

    _wirePaging(listEl, controller, {
      earlierBtn,
      laterBtn,
      renderCards,
      trimEarlier: _maybeTrimEarlier,
      trimLater: _maybeTrimLater,
    });

    // Body-chip filter (multi-select, non-exclusive — unlike the eclipse filter).
    content.querySelectorAll('.pev-body-chip').forEach((chip) => {
      chip.onclick = () => {
        const b = chip.dataset.body;
        if (_pevFilterBodies.has(b)) _pevFilterBodies.delete(b);
        else _pevFilterBodies.add(b);
        chip.setAttribute('aria-pressed', _pevFilterBodies.has(b));
        controller.setFilter(_pevFilterBodies.size ? pevEventMatches : null);
        if (typeof AppState !== 'undefined') AppState.touch();
        autoFillWindow(controller, () => true, fillTarget(listEl), controller.maxWindow());
        renderCards();
      };
    });
    _wirePevDragScroll(content.querySelector('.pev-filter-bodies'));

    // Click a card → expand its inline detail (appulse time, extra numbers).
    listEl.onclick = (ev) => {
      if (ev.target.closest('.ec-detail')) return;
      const card = ev.target.closest('.pev-card');
      if (!card || !listEl.contains(card) || _selectingIn(card)) return;
      if (card === _expandedCard) {
        collapseExpandedCard();
        return;
      }
      listEl.querySelectorAll('.pev-card[data-active]').forEach((c) => c.removeAttribute('data-active'));
      card.setAttribute('data-active', 'true');
      const e = _winEvents[+card.dataset.idx];
      if (onSelect) onSelect(e);
      showPlanetEventDetail(e, card);
      _jumpToPevEvent(e);
    };

    // Push the persisted filter into the controller so it windows over the matching subset, then
    // fill the viewport. Reading listEl.clientHeight forces a layout, so fillTarget sees the real
    // panel height instead of its 320px fallback.
    function fillWindow() {
      autoFillWindow(controller, () => true, fillTarget(listEl), controller.maxWindow());
    }

    if (_pevFilterBodies.size) controller.setFilter(pevEventMatches);

    const hereBtn = content.querySelector('.pev-filter-bodies .list-here-btn');
    function applyHere() {
      const test = _pevSlowFilter();
      controller.setSlowFilter(test);
      if (test && !controller.cursorLoaded()) hereBtn.setAttribute('aria-busy', 'true');
      else hereBtn.removeAttribute('aria-busy');
      fillWindow();
      renderCards();
    }

    controller.onProgress((ready) => {
      if (!listEl.isConnected) return;
      if (ready) {
        hereBtn.removeAttribute('aria-busy');
        fillWindow();
        renderCards();
      } else {
        earlierBtn.disabled = !controller.canLoadEarlier();
        laterBtn.disabled = !controller.canLoadLater();
      }
    });
    hereBtn.onclick = () => {
      _pevHere = !_pevHere;
      hereBtn.setAttribute('aria-pressed', _pevHere);
      applyHere();
      if (typeof AppState !== 'undefined') AppState.touch();
    };
    _wireCardKeys(listEl);
    fillWindow();
    renderCards();
    _trackList({ listEl, controller, nodeAt, fillWindow, renderCards, applyHere, msAt: (i) => _winEvents[i]._timeMs });
    if (_pevHere) applyHere();
  }

  // ---- Following the Clock ----

  // The list in front follows the app time: its relative labels, the highlighted next event and,
  // once that event leaves the loaded window, the window.
  const LEFT_REFRESH_MS = 250;
  const DAY_MS = 86400000;
  let _tracked = null;
  let _trackedMs = NaN; // app time of the last pass
  let _recenterDue = false; // the window must move once the open card is closed
  let _leftTimer = null;
  let _leftPaintedAt = 0;

  function _trackList(list) {
    _tracked = list;
    _trackedMs = TimeState.current.getTime();
    _recenterDue = false;
  }

  function _followClock() {
    if (!_tracked || !_tracked.listEl.isConnected || !sidebarState.left.open) return;
    const { listEl, controller, nodeAt, fillWindow, renderCards, msAt } = _tracked;
    _leftPaintedAt = performance.now();
    const now = TimeState.current.getTime();

    // A step of a day or more is a jump and takes the list along. Slower time only does so while
    // the reader has not paged away from the current event.
    const jumped = Math.abs(now - _trackedMs) >= DAY_MS;
    _trackedMs = now;
    const wasLoaded = controller.cursorLoaded();
    controller.seek(now);
    if (!controller.cursorLoaded()) {
      if (jumped || wasLoaded) _recenterDue = true;
      if (_recenterDue && (jumped || !_expandedCard)) {
        controller.recenter();
        fillWindow();
        renderCards();
        _recenterDue = false;
        return;
      }
    } else _recenterDue = false;

    for (const card of listEl.children) {
      const label = card.querySelector('.ec-dt');
      const text = relativeTimeLabel(msAt(+card.dataset.idx));
      if (label && label.textContent !== text) label.textContent = text;
    }

    // The mark stays on a card the reader has opened.
    if (_expandedCard || !controller.cursorLoaded()) return;
    const next = nodeAt(controller.cursorInWin());
    const prev = listEl.querySelector('[data-active]');
    if (!next || next === prev) return;
    const box = listEl.getBoundingClientRect();
    const at = prev && prev.getBoundingClientRect();
    if (prev) prev.removeAttribute('data-active');
    next.setAttribute('data-active', 'true');
    if (at && at.bottom > box.top && at.top < box.bottom) next.scrollIntoView({ block: 'nearest' });
  }

  TimeState.subscribe(() => {
    if (_leftTimer || !_tracked) return;
    const wait = LEFT_REFRESH_MS - (performance.now() - _leftPaintedAt);
    if (wait <= 0) _followClock();
    else
      _leftTimer = setTimeout(() => {
        _leftTimer = null;
        _followClock();
      }, wait);
  });

  // ---- Left-Panel Owner Arbiter ----

  // The eclipse and planetary-event lists share the left panel as a flip card. A newly claimed
  // list comes to the front, a released front yields to the survivor, and swapping never
  // touches the map-layer toggles.

  let _eclipseListCtrl = null;
  let _eclipseListOnSelect = null;
  let _planetListCtrl = null;
  let _planetListOnSelect = null;
  let _leftFront = null; // which claim faces front; null = fall back to first claim

  // Front card a permalink asked for, honoured until that list actually claims.
  // The two catalogues load independently, so without it whichever finishes last
  // would take the front and the restored link would open on the wrong card.
  let _leftFrontWanted = null;
  let _leftSwapPending = false; // rapid re-click guard while the crossfade runs
  const _origShowEclipseList = showEclipseList;
  const _origShowPlanetEventList = showPlanetEventList;
  const LEFT_TITLE_KEYS = { 'eclipse-list': 'eclipse.list.title', 'planet-events': 'pev.list.title' };

  function _leftClaims() {
    const claims = [];
    if (_eclipseListCtrl) claims.push('eclipse-list');
    if (_planetListCtrl) claims.push('planet-events');
    return claims;
  }

  function _leftOwner() {
    const claims = _leftClaims();
    if (claims.length === 0) return null;
    return _leftFront && claims.indexOf(_leftFront) !== -1 ? _leftFront : claims[0];
  }

  function _clearLeftStructures() {
    const content = contentLeft();
    if (!content) return;
    const a = content.querySelector('#sidebar-left-list');
    if (a) a.remove();
    const b = content.querySelector('#sidebar-left-plist');
    if (b) b.remove();
    const c = content.querySelector('.panel-empty');
    if (c) c.remove();
  }

  // Render the front card in full, wiping the loser's DOM so the two list
  // structures never coexist, then graft the flip control onto the front header.
  // Called on every claim/release/swap, not on filter/scroll.
  function _renderLeftOwner() {
    const owner = _leftOwner();
    _clearLeftStructures();
    if (owner === 'eclipse-list') _origShowEclipseList(_eclipseListCtrl, _eclipseListOnSelect);
    else if (owner === 'planet-events') _origShowPlanetEventList(_planetListCtrl, _planetListOnSelect);
    else _showEmptyLeft();
    _renderLeftFlip(owner);
  }

  // The scrolling element of whichever list is up. Both lists scroll their own
  // card container, not the drawer.
  function _leftScrollEl() {
    const content = contentLeft();
    return content ? content.querySelector('#eclipse-list-cards, #planet-list-cards') : null;
  }

  // Re-render the front card without moving the reader. The anchor is the first card still in
  // view, not a raw scrollTop, because a new locale re-wraps rows and shifts every height
  // below the fold.
  function _renderLeftOwnerInPlace() {
    const prev = _leftScrollEl();
    let idx = -1;
    let offset = 0;
    if (prev) {
      const top = prev.getBoundingClientRect().top;
      idx = Array.from(prev.children).findIndex((c) => c.getBoundingClientRect().bottom > top + 1);

      // How far that card's top already sits above the fold, so the rebuild lands
      // mid-card exactly where it was instead of snapping to the card boundary.
      if (idx >= 0) offset = prev.children[idx].getBoundingClientRect().top - top;
    }
    _renderLeftOwner();
    const next = _leftScrollEl();
    const card = idx > 0 && next ? next.children[idx] : null;
    if (card) next.scrollTop += card.getBoundingClientRect().top - next.getBoundingClientRect().top - offset;
  }

  function _renderLeftFlip(owner) {
    const content = contentLeft();
    if (!content || !owner) return;
    const back = _leftClaims().filter((c) => c !== owner)[0];
    if (!back) return;
    const list = content.querySelector('#sidebar-left-list, #sidebar-left-plist');
    const header = list && list.querySelector('.eclipse-list-header');
    if (!header) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'left-flip-btn';
    btn.setAttribute('aria-label', _t(LEFT_TITLE_KEYS[back]));

    // Two counter arrows read as "flip to the other card"; currentColor lets hover recolour the
    // stroke. No data-tip: its glossary underline is wrong for a button, and the aria-label
    // already names the target.
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="7 4 7 20"/><polyline points="4 7 7 4 10 7"/><polyline points="17 20 17 4"/><polyline points="14 17 17 20 20 17"/></svg>';
    btn.addEventListener('click', () => _swapLeftFront(back));
    header.appendChild(btn);
  }

  // Record a list's first claim on the front, unless a permalink asked for the other card.
  // Overruling a claim retires that preference: both catalogues have reported in, so later
  // claims go back to taking the front.
  function _claimLeftFront(which) {
    if (_leftFrontWanted && _leftFrontWanted !== which) {
      _leftFrontWanted = null;
      return;
    }
    _leftFront = which;
  }

  function _swapLeftFront(front) {
    if (_leftSwapPending || _leftOwner() === front) return;
    _leftFrontWanted = null; // a hand flip settles the question for good
    _leftSwapPending = true;
    const content = contentLeft();
    if (!content) {
      _leftSwapPending = false;
      return;
    }

    // Two-step flip: the outgoing header turns away (rotateX) while its body fades, then the
    // stack rebuilds and the new header flips in from the opposite tilt. The pending flag
    // absorbs rapid re-clicks mid-flip.
    const outList = content.querySelector('#sidebar-left-list, #sidebar-left-plist');
    if (outList) outList.classList.add('left-flip-out');
    setTimeout(() => {
      _leftFront = front;
      _renderLeftOwner();
      const inList = content.querySelector('#sidebar-left-list, #sidebar-left-plist');
      if (inList) {
        inList.classList.add('left-flip-in');
        setTimeout(() => inList.classList.remove('left-flip-in'), 200);
      }
      setTimeout(() => {
        _leftSwapPending = false;
      }, 130);
      if (typeof AppState !== 'undefined') AppState.touch();
    }, 130);
  }

  showEclipseList = function (controller, onSelect) {
    const isNewClaim = !_eclipseListCtrl;
    _eclipseListCtrl = controller;
    _eclipseListOnSelect = onSelect;
    if (isNewClaim) _claimLeftFront('eclipse-list');
    _renderLeftOwner();
  };
  showPlanetEventList = function (controller, onSelect) {
    const isNewClaim = !_planetListCtrl;
    _planetListCtrl = controller;
    _planetListOnSelect = onSelect;
    if (isNewClaim) _claimLeftFront('planet-events');
    _renderLeftOwner();
  };

  // ---- Detail Tracking and Wiring ----

  // Track last eclipse detail event for i18n re-render
  let _eclipseDetailEvent = null;
  let _eclipseDetailOnBack = null;
  let _eclipseDetailType = null; // 'solar' | 'lunar'

  const _origShowEclipse = showEclipse;
  showEclipse = function (event, onBack) {
    _eclipseDetailEvent = event;
    _eclipseDetailOnBack = onBack;
    _eclipseDetailType = 'solar';
    _origShowEclipse(event, onBack);
  };
  const _origShowLunarEclipse = showLunarEclipse;
  showLunarEclipse = function (event, onBack) {
    _eclipseDetailEvent = event;
    _eclipseDetailOnBack = onBack;
    _eclipseDetailType = 'lunar';
    _origShowLunarEclipse(event, onBack);
  };

  // Reveal the given eclipse kind in the browse list before navigating to it. A hidden cursor
  // card makes the active marker fall back to the nearest visible, wrong-kind card, which then
  // receives the detail render. No-op when the kind is shown and no sub-filter can hide it.
  function setEclipseListFilter(kind) {
    if (kind !== 'solar' && kind !== 'lunar') return;

    // A targeted event must not be hidden by either filter. Switch the primary unless the
    // combined view already shows this kind, and always disarm central-only: a partial target
    // of the active kind would stay hidden behind it.
    const needKind = _eclipseFilter !== 'all' && _eclipseFilter !== kind;
    if (!needKind && !_eclipseCentralOnly) return;
    if (needKind) _eclipseFilter = kind;
    _eclipseCentralOnly = false;
    const content = contentLeft();
    if (content) {
      content
        .querySelectorAll('.eclipse-filter-btn')
        .forEach((b) => b.setAttribute('aria-pressed', b.dataset.filter === _eclipseFilter));
      const listEl = content.querySelector('#eclipse-list-cards');
      if (listEl) {
        listEl.dataset.filter = _eclipseFilter;
        delete listEl.dataset.central;
      }
      updateEclipseSubSeal(content);
    }
  }

  function _updateAtlasInfoHref() {
    var el = document.getElementById('atlas-info-link');
    if (!el) return;
    var loc = typeof I18n !== 'undefined' ? I18n.getLocale() : 'en';
    el.href = 'https://github.com/Higashimado/SubstellarAtlas/blob/main/' + loc + '/README.md';
  }

  _updateAtlasInfoHref();

  if (typeof I18n !== 'undefined') {
    I18n.subscribe(function () {
      _updateAtlasInfoHref();
      if (_lat !== null && sidebarState.right.open) {
        _renderRightInPlace(_lat, _lng, TimeState.current);
      }

      // Rebuild the left list even while the drawer is closed: ensurePlanetLeftStructure's
      // querySelector guard would otherwise skip the rebuild and leave the title and chips in
      // the old locale until the next open.
      if (_leftOwner()) {
        _renderLeftOwnerInPlace();
      }
    });
  }

  TimeState.onTzChange(function () {
    // A zone picked by hand ends the local-time switch.
    if (_localTime && _localTime.zone && TimeState.timezone !== _localTime.zone) _localTime = null;
    refreshRight();
    if (_leftOwner()) {
      _renderLeftOwnerInPlace();
    }
  });

  // Called from wireToggles, not at script load: sidebar.js is parsed before state.js, so
  // AppState does not exist yet at the bottom of this IIFE. DOMContentLoaded is late enough,
  // and still ahead of app.js's applyFromURL.
  function registerUrlParams() {
    if (typeof AppState === 'undefined') return;

    // Which of the two left-panel cards faces front. Only a question when both
    // lists claim the panel, so a single-claim state emits nothing.
    AppState.registerParam('list', {
      get: () => (_leftClaims().length < 2 ? null : _leftOwner() === 'planet-events' ? 'planets' : 'eclipse'),
      set: (v) => {
        _leftFrontWanted = v === 'planets' ? 'planet-events' : 'eclipse-list';
      },
    });

    // Eclipse-list filter: the primary kind plus an optional central-only field (ecl=lunar,c).
    // They are one control, where changing the kind disarms the sub-filter. The page opens on
    // solar with the sub-filter off, so that state is the omitted default.
    AppState.registerParam('ecl', {
      get: () =>
        _eclipseFilter === 'solar' && !_eclipseCentralOnly && !_eclHere
          ? null
          : _eclipseFilter + (_eclipseCentralOnly ? ',c' : '') + (_eclHere ? ',h' : ''),
      set: (v) => {
        const parts = String(v).split(',');
        if (parts[0] === 'solar' || parts[0] === 'lunar' || parts[0] === 'all') _eclipseFilter = parts[0];

        // 'all' hides the sub-seal entirely, so central-only cannot ride on it.
        _eclipseCentralOnly = parts.includes('c') && _eclipseFilter !== 'all';
        _eclHere = parts.includes('h');
      },
    });

    // Armed body chips of the Planets & Comets list, in chip order so the same
    // selection always serialises identically. Empty (show everything) is omitted.
    AppState.registerParam('pev', {
      get: () => {
        const tokens = PEV_BODY_CHIPS.filter((b) => _pevFilterBodies.has(b));
        if (_pevHere) tokens.push('here');
        return tokens.join(',') || null;
      },
      set: (v) => {
        _pevFilterBodies.clear();
        String(v)
          .split(',')
          .filter((b) => PEV_BODY_CHIPS.indexOf(b) !== -1)
          .forEach((b) => _pevFilterBodies.add(b));
        _pevHere = String(v).split(',').includes('here');
      },
    });

    AppState.registerParam('panel', {
      get: () => {
        const l = sidebarState.left.open;
        const r = sidebarState.right.open;
        if (l || r) return (l ? 'l' : '') + (r ? 'r' : '');

        // These layers open the left panel as they come on, so a link has to say that it was shut.
        return ['eclipse', 'planets', 'moon'].some((k) => AppState.isLayerOn(k)) ? 'none' : null;
      },
      set: (v) => {
        setSidebar('left', v.includes('l'), 'manual');
        setSidebar('right', v.includes('r'), 'manual');
      },
    });
  }

  return {
    show(lat, lng) {
      _lat = lat;
      _lng = lng;
      _updateHandleVisibility();
      if (typeof Sheet !== 'undefined') Sheet.placed(lat, lng);
      _applyLocalTime(lat, lng);

      // A pin that opens a card leaves a closed panel closed; the panel picks the location up
      // when it next opens.
      if (!sidebarState.right.open && typeof PinPopup !== 'undefined' && PinPopup.hasCard()) return;
      render(lat, lng, TimeState.current);
      setSidebar('right', true, 'auto');
    },

    // Re-render the current location's panels in place; scroll is preserved.
    refresh: refreshRight,

    // Update the observer location and re-render in place. Called on every observer move,
    // including marker re-click and drag paths that bypass show(). No-op while the panel is
    // closed (show() picks up the location when it next opens).
    setLocation(lat, lng) {
      _lat = lat;
      _lng = lng;
      if (typeof Sheet !== 'undefined') Sheet.placed(lat, lng);
      _applyLocalTime(lat, lng);
      _syncHere();
      if (sidebarState.right.open) render(lat, lng, TimeState.current);
    },

    showWeather,
    showEclipse,
    showLunarEclipse,
    showEclipseList,
    showPlanetEventList,
    setEclipseListFilter,
    eclipseLocal,
    eclipseLocalDate,
    eclipseForecast,
    placeLunarSchemStats: _placeLunarSchemStats,

    locate: _geoLocate,

    setSidebar,
    onLayerToggle,
    updateHandleVisibility: _updateHandleVisibility,

    hide() {
      setSidebar('right', false, 'auto');
    },
  };
})();
