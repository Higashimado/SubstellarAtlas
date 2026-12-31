/**
 * pin-popup.js — Card that expands from the observer pin, with a tab of charts per data layer on.
 * On a phone the same card stands in the sheet's place page.
 *
 * A provider is { id, tab, label(), active(), load(at), head(at, data), render(data, at),
 * credit(data), failed, and optionally quiet, dataKey(), frameKey(), placed(el) and act(what) }. A
 * click on an element with data-pp-act calls act and draws the card again. dataKey names what
 * load reads beyond the pin; frameKey what render reads from the clock; placed runs once the card
 * is laid out. head returns { title, sub }, sub as HTML. A quiet provider does not open the card by
 * itself; a button beside the pin opens it, as it does a card that was closed.
 *
 * Public API (PinPopup): register, init, place, open, hasCard, sync, offer, rehost, layerOn, viewing,
 * onView, ui
 */

const PinPopup = (() => {
  const _t = (k, p) => (typeof I18n !== 'undefined' ? I18n.t(k, p) : k);

  // ---- Shared Pieces ----

  const esc = (s) =>
    String(s == null ? '' : s).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  const glossAttr = (text) => (text ? ' data-gloss="' + esc(text) + '"' : '');
  const pct = (v) => (v == null ? '—' : Math.round(v) + '%');

  // Card width in px: just room for the longest eclipse title on one line ("2028-07-06 Éclipse
  // lunaire pénombrale") below the tabs, narrowed on a phone to keep a 16px gutter each side.
  const CARD_W = Math.max(300, Math.min(326, window.innerWidth - 32));

  // Chart geometry in px. W fills the card's content width (CARD_W minus side padding).
  const W = CARD_W - 24;
  // Chart labels are set in the tick size, a rem, so their room follows the root font size.
  const TICK_PX = 0.6875 * parseFloat(getComputedStyle(document.documentElement).fontSize);
  // Wide enough for the longest row label ("Haut").
  const GUTTER = Math.ceil(TICK_PX * 2.4) + 4;
  const PLOT_W = W - GUTTER - 4;

  // Space from a value label's baseline to the bar, line or band it names.
  const LABEL_GAP = 6;

  // Approximate rendered width of a value label: a Latin glyph 0.57 em, a CJK one 1 em.
  function labelWidth(text, size = TICK_PX) {
    let w = 0;
    for (const ch of text) w += ch.charCodeAt(0) > 0x2e80 ? size : size * 0.57;
    return w;
  }

  // The area a value label's glyphs cover, with a little room round it, for lines to stop short of.
  // Digits stand about three quarters of an em over the baseline.
  function labelBox(x, baseline, text, size = TICK_PX, anchor = 'middle') {
    const w = labelWidth(text, size);
    const left = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    return { x0: left - 2, x1: left + w + 2, y0: baseline - size * 0.75 - 1.5, y1: baseline + 1.5 };
  }

  // A horizontal line from x0 to x1, left open wherever it would run through a label's box.
  function hLine(x0, x1, y, cls, boxes = []) {
    const cuts = boxes
      .filter((b) => y >= b.y0 && y <= b.y1)
      .map((b) => [Math.max(x0, b.x0), Math.min(x1, b.x1)])
      .filter(([a, b]) => b > a)
      .sort((a, b) => a[0] - b[0]);
    let s = '';
    let from = x0;
    const seg = (a, b) => {
      if (b > a) {
        s += `<line x1="${a.toFixed(1)}" x2="${b.toFixed(1)}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="${cls}"/>`;
      }
    };
    for (const [a, b] of cuts) {
      seg(from, a);
      from = Math.max(from, b);
    }
    seg(from, x1);
    return s;
  }

  function locale() {
    return typeof I18n !== 'undefined' && I18n.getLocale ? I18n.getLocale() : 'en';
  }

  // A value that does not end in a degree sign leaves the room of one, so the digits of all rows
  // end on one line.
  function row(label, value, tip) {
    const cls = String(value).endsWith('°') ? 'value' : 'value cp-bare';
    return (
      `<div class="info-row"><span class="label"${glossAttr(tip)}>${label}</span>` +
      `<span class="${cls}">${value}</span></div>`
    );
  }

  function note(text) {
    return `<div class="info-block"><div class="cp-note">${esc(text)}</div></div>`;
  }

  // The pin as a card's subtitle, in the gazetteer style "Xi'an (34.27°N, 108.95°E)"; the
  // coordinates alone until the gazetteer has loaded. Escaped HTML.
  function whereStr(lat, lng) {
    const w = wrapLng(lng);
    const coords = _t('popup.coords', {
      lat: Math.abs(lat).toFixed(2) + '°' + (lat >= 0 ? 'N' : 'S'),
      lng: Math.abs(w).toFixed(2) + '°' + (w >= 0 ? 'E' : 'W'),
    });
    const place = typeof Places !== 'undefined' && Places.placeText ? Places.placeText(lat, w) : '';
    return esc(place ? _t('popup.where', { place, coords }) : coords);
  }

  function wrapLng(lng) {
    return ((((lng + 180) % 360) + 360) % 360) - 180;
  }

  function monthName(m) {
    try {
      return new Intl.DateTimeFormat(locale(), { month: 'short', timeZone: 'UTC' }).format(
        new Date(Date.UTC(2001, m - 1, 15))
      );
    } catch (_) {
      return String(m);
    }
  }

  // Dates and times in the zone the time bar shows, so the charts read like the rest of the page.
  function zone() {
    return typeof TimeState !== 'undefined' && TimeState.timezone ? TimeState.timezone : 'UTC';
  }

  const _fmt = new Map();
  function formatter(opts) {
    const key = locale() + '|' + zone() + '|' + JSON.stringify(opts);
    let f = _fmt.get(key);
    if (!f) {
      f = new Intl.DateTimeFormat(locale(), Object.assign({ timeZone: zone() }, opts));
      _fmt.set(key, f);
    }
    return f;
  }

  const fmtDay = (ms) => formatter({ month: 'numeric', day: 'numeric' }).format(new Date(ms));
  const fmtTime = (ms) => formatter({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

  // Joined here because Intl puts a comma between the date and the time in several languages.
  const fmtDayTime = (ms) => fmtDay(ms) + ' ' + fmtTime(ms);

  // Local hour 0-23 in the shown zone. Read in English, where the hour is a bare number; other
  // locales add a unit, such as "0时" (0 o'clock).
  let _hourFmt = null;
  let _hourZone = '';
  function localHour(ms) {
    if (!_hourFmt || _hourZone !== zone()) {
      _hourZone = zone();
      _hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: _hourZone, hour: 'numeric', hourCycle: 'h23' });
    }
    return +_hourFmt.format(new Date(ms)) % 24;
  }

  // Local midnights between t0 and t1, found on the UTC hour, which a zone with a half-hour
  // offset misses by half an hour at most.
  function midnights(t0, t1) {
    const out = [];
    for (let t = Math.ceil(t0 / 3600000) * 3600000; t <= t1; t += 3600000) {
      if (localHour(t) === 0) out.push(t);
    }
    return out;
  }

  // Spans [start, end] in ms with the Sun below the horizon at the point. Sampled every ten
  // minutes; -0.833° is the altitude at which the Sun's upper limb meets the refracted horizon.
  function nights(lat, lng, t0, t1) {
    const STEP = 600000;
    const HORIZON = (-0.833 * Math.PI) / 180;
    const out = [];
    let start = null;
    for (let t = t0; t <= t1 + STEP; t += STEP) {
      const down = SunCalc.getPosition(new Date(t), lat, lng).altitude < HORIZON;
      if (down && start == null) start = t;
      if ((!down || t > t1) && start != null) {
        out.push([start, Math.min(t, t1)]);
        start = null;
      }
    }
    return out;
  }

  // The scaffold of a chart over time from t0 to t1: nights shaded, local midnights ruled, each
  // day labelled under its noon, and lines at the real now and at the shown instant.
  function timeline(t0, t1, top, bottom, spans) {
    const x = (t) => GUTTER + ((t - t0) / (t1 - t0)) * PLOT_W;
    let back = '';
    for (const [a, b] of spans) {
      const s = Math.max(a, t0);
      const e = Math.min(b, t1);
      if (e <= s) continue;
      back += `<rect x="${x(s).toFixed(1)}" y="${top}" width="${(x(e) - x(s)).toFixed(1)}" height="${bottom - top}" class="cp-nightbg"/>`;
    }
    let labels = '';
    const days = midnights(t0, t1);
    for (const m of days) {
      back += `<line x1="${x(m).toFixed(1)}" x2="${x(m).toFixed(1)}" y1="${top}" y2="${bottom}" class="cp-grid"/>`;
    }

    // Ten days do not fit ten full dates, so only the first label and the first of a month carry
    // the month.
    let first = true;
    for (const m of days.length ? [days[0] - 86400000].concat(days) : []) {
      const noon = m + 43200000;
      if (noon < t0 || noon > t1) continue;
      const dom = formatter({ day: 'numeric' }).format(new Date(noon));
      const text = first || parseInt(dom, 10) === 1 ? fmtDay(noon) : dom;
      first = false;
      labels += `<text x="${x(noon).toFixed(1)}" y="${bottom + 11}" class="cp-tick" text-anchor="middle">${esc(text)}</text>`;
    }

    let marks = '';
    const now = Date.now();
    if (now >= t0 && now <= t1) {
      marks += `<line x1="${x(now).toFixed(1)}" x2="${x(now).toFixed(1)}" y1="${top}" y2="${bottom}" class="cp-now-line"/>`;
    }
    const at = TimeState.current.getTime();
    if (at >= t0 && at <= t1 && Math.abs(at - now) > 1800000) {
      marks += `<line x1="${x(at).toFixed(1)}" x2="${x(at).toFixed(1)}" y1="${top}" y2="${bottom}" class="cp-at-line"/>`;
    }
    return { x, back, labels, marks };
  }

  // Keys for the timeline's shading and lines.
  function timelineLegend() {
    return (
      keyPair('cp-key-nightbg', _t('popup.legend.night')) +
      keyPair('cp-key-now', _t('popup.legend.now')) +
      keyPair('cp-key-at', _t('popup.legend.at'))
    );
  }

  // A swatch and its name, held together when the legend wraps.
  function keyPair(cls, name) {
    return `<span class="cp-pair"><span class="cp-key ${cls}"></span>${esc(name)}</span>`;
  }

  // A polyline per run of non-null points, so a gap in the data breaks the line.
  function runs(points, cls) {
    let s = '';
    let run = [];
    const flush = () => {
      if (run.length > 1) {
        s += `<polyline points="${run.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}" class="${cls}"/>`;
      } else if (run.length === 1) {
        s += `<circle cx="${run[0][0].toFixed(1)}" cy="${run[0][1].toFixed(1)}" r="1.6" class="${cls}-dot"/>`;
      }
      run = [];
    };
    for (const p of points) {
      if (p == null) flush();
      else run.push(p);
    }
    flush();
    return s;
  }

  // ---- The Card ----
  // Wait this long (ms) for a read before opening the loading note, held at the height the same
  // view last took so the chart lands on the side already chosen.
  const OPEN_WAIT = 400;

  const _providers = [];
  let _map = null;
  let _popup = null;
  let _body = null;
  let _isLayerOn = () => false;

  // The pin, and what has been read for it: view key → { data } or { error }.
  let _at = null;
  const _data = new Map();
  const _loading = new Set();

  // Bumped on every new pin so a slow answer for an old pin cannot land on a newer one.
  let _gen = 0;

  // The reader's last tab pick, kept across pins.
  let _tab = null;

  // What is on screen, to tell a change of view from a change of marks.
  let _shownKey = '';
  let _tabsKey = '';
  let _frameKey = '';

  const _cardH = {};
  let _wait = 0;

  function register(provider) {
    _providers.push(provider);
  }

  function layerOn(key) {
    return _isLayerOn(key);
  }

  function activeProviders() {
    return _providers.filter((p) => {
      try {
        return p.active();
      } catch (_) {
        return false;
      }
    });
  }

  // The tab of the card on the map, null while there is none, for panels that yield to it.
  let _viewing = null;
  const _viewers = [];

  function setViewing(tab) {
    if (tab === _viewing) return;
    _viewing = tab;
    _viewers.forEach((fn) => fn(tab));
  }

  // Providers sharing a tab (the two cloud views) are never active together.
  function pick(active) {
    return active.find((p) => p.tab === _tab) || active.find((p) => !p.quiet) || active[0] || null;
  }

  // ---- Host ----

  // The element of the sheet's place page that holds the card on a phone; null where the card
  // floats beside the pin.
  function sheetHost() {
    return typeof Sheet !== 'undefined' && Sheet.isOn() ? Sheet.cardHost() : null;
  }

  function isShown() {
    const host = sheetHost();
    return host ? _body.parentNode === host : _map.hasLayer(_popup);
  }

  // Whether some data layer is on whose card opens by itself.
  function autoCard() {
    return activeProviders().some((p) => !p.quiet);
  }

  // Whether placing a pin now opens a card beside it. A sidebar that a new pin would open stays
  // shut then; on a phone the card is part of that page, which opens.
  function hasCard() {
    return !!_map && !sheetHost() && autoCard();
  }

  // The button beside the pin stands wherever there is a card to open and none is in view.
  function offer() {
    if (typeof Observer === 'undefined' || !_map) return;
    const inView = !!_at && (!sheetHost() || Sheet.cardInView());
    const can = !inView && !!window.currentObserverLatLng && activeProviders().length > 0;
    Observer.offerCard(can ? open : null);
  }

  function keyOf(p) {
    return p.id + '|' + (p.dataKey ? p.dataKey() : '');
  }

  function load(p) {
    const key = keyOf(p);
    if (_data.has(key) || _loading.has(key)) return;
    _loading.add(key);
    const gen = _gen;
    const at = _at;
    Promise.resolve()
      .then(() => p.load(at))
      .then(
        (data) => landed(gen, key, { data }),
        (err) => {
          console.warn('[PinPopup] ' + p.id + ' read failed:', err && err.message);
          landed(gen, key, { error: true });
        }
      );
  }

  function landed(gen, key, entry) {
    if (gen !== _gen) return;
    _loading.delete(key);
    _data.set(key, entry);
    const p = pick(activeProviders());
    if (p && keyOf(p) === key) show();
  }

  // Unlocked, the pin is a plumb bob with its tip on the point; locked, a star centred on it.
  function pinOffset() {
    const locked = typeof Observer !== 'undefined' && Observer.isLocked && Observer.isLocked();
    return locked ? [0, -14] : [0, -26];
  }

  function render() {
    const active = activeProviders();
    const p = pick(active);
    if (!p || !_at) return false;
    const key = keyOf(p);
    const entry = _data.get(key);

    // A re-render for the clock keeps the reader's place in the scrolled body.
    const scroller = _body.querySelector('.star-scroll');
    const scrollTop = scroller && _shownKey === key ? scroller.scrollTop : 0;

    _shownKey = key;
    _tabsKey = active.map((q) => q.tab).join(',');
    _frameKey = p.frameKey ? p.frameKey() : '';

    const tabs =
      active.length > 1
        ? `<div class="pp-tabs" role="tablist">` +
          active
            .map(
              (q) =>
                `<button type="button" role="tab" class="pp-tab${q === p ? ' is-on' : ''}"` +
                ` aria-selected="${q === p}" data-pp-tab="${q.tab}">${esc(q.label())}</button>`
            )
            .join('') +
          `</div>`
        : '';

    const data = entry && entry.data;
    const head = p.head(_at, data);
    let body;
    let hold = '';
    if (!entry) {
      body = note(_t('popup.loading'));
      if (_cardH[key]) hold = ` style="height:${_cardH[key]}px"`;
    } else if (entry.error) {
      body = note(_t(p.failed));
    } else {
      body = p.render(data, _at);
    }

    _body.innerHTML =
      `<div class="star-panel pin-panel"${hold}>${tabs}` +
      `<div class="star-name">${esc(head.title)}</div>` +
      `<div class="star-ids">${head.sub}</div>` +
      `<div class="star-scroll">${body}</div>` +
      `<div class="card-credits">${p.credit(data)}</div></div>`;
    if (scrollTop) _body.querySelector('.star-scroll').scrollTop = scrollTop;
    if (p.placed && data) requestAnimationFrame(() => p.placed(_body));
    return true;
  }

  function show() {
    if (!_at) return;
    clearTimeout(_wait);
    if (!render()) {
      close();
      return;
    }
    const host = sheetHost();
    if (host) {
      if (_body.parentNode !== host) host.appendChild(_body);
    } else if (!_map.hasLayer(_popup)) _popup.openOn(_map);
    else _popup.update();
    setViewing(pick(activeProviders()).tab);

    // A card squeezed to fit a small room does not tell how tall the chart is.
    const panel = _body.querySelector('.pin-panel');
    const entry = _data.get(_shownKey);
    const squeezed = !host && _popup.getElement().style.getPropertyValue('--popup-room');
    if (panel && entry && !entry.error && !squeezed) _cardH[_shownKey] = panel.offsetHeight;
  }

  function reset() {
    clearTimeout(_wait);
    _gen++;
    _at = null;
    _data.clear();
    _loading.clear();
    offer();
    setViewing(null);
  }

  // Takes the card off the screen, wherever it stands.
  function detach() {
    if (_popup && _map && _map.hasLayer(_popup)) _map.closePopup(_popup);
    else if (_body && _body.parentNode) _body.remove();
  }

  function close() {
    reset();
    detach();
  }

  function place(lat, lng) {
    // The old card goes at once; leaving it up while the new pin's data loads would show the old
    // charts at the old pin.
    close();
    if (_map && autoCard()) openAt(lat, lng);
  }

  function open() {
    const obs = window.currentObserverLatLng;
    if (!obs || !_map) return;

    // A card already in the sheet for this pin only has to be brought into view.
    const same = !!sheetHost() && !!_at && _at.lat === obs.lat && _at.lng === obs.lng && isShown();
    if (!same) {
      close();
      openAt(obs.lat, obs.lng);
    }
    if (sheetHost()) Sheet.showCard();
  }

  // Moves an open card between the map and the sheet as the layout changes.
  let _moving = false;

  function rehost() {
    if (!_map) return;
    if (_at && (_map.hasLayer(_popup) || _body.parentNode)) {
      _moving = true;
      detach();
      _moving = false;
      _popup.options.offset = pinOffset();
      _popup.setLatLng([_at.lat, _at.lng]);
      show();
    }
    offer();
  }

  function openAt(lat, lng) {
    const p = pick(activeProviders());
    if (!p) return;
    _at = { lat, lng, wlng: wrapLng(lng) };
    offer();
    _popup.options.offset = pinOffset();
    _popup.setLatLng([lat, lng]);
    load(p);

    // In the sheet the card has its place from the start, so the loading note goes up at once.
    if (sheetHost()) show();
    else _wait = setTimeout(show, OPEN_WAIT);

    // A card that opened before the gazetteer loaded gains its place name in the subtitle.
    if (typeof Places !== 'undefined' && Places.ensureLoaded) {
      const gen = _gen;
      Places.ensureLoaded().then(
        () => {
          if (gen === _gen && isShown()) render();
        },
        () => {}
      );
    }
  }

  // Called when a layer turns on or off and when the clock moves. Turning a layer on does not open
  // a card; it adds a tab to one that is open, or brings up the button that opens one.
  function sync() {
    if (!_at) {
      offer();
      return;
    }
    const active = activeProviders();
    const p = pick(active);
    if (!p) {
      close();
      return;
    }
    load(p);

    // Still waiting for the first read: the read or the wait timer opens the card.
    if (!isShown()) return;

    if (keyOf(p) !== _shownKey || active.map((q) => q.tab).join(',') !== _tabsKey) show();
    else if (p.frameKey && p.frameKey() !== _frameKey) render();
  }

  function init(map, isLayerOn) {
    _map = map;
    if (isLayerOn) _isLayerOn = isLayerOn;
    _body = document.createElement('div');
    _popup = L.popup({
      className: 'sky-star-popup pin-popup',
      maxWidth: CARD_W,
      minWidth: CARD_W,
      closeButton: true,
      // The card opens on a side of the pin that has room for it; panning the map to make room
      // would move the spot the observer just clicked.
      autoPan: false,
    }).setContent(_body);

    // The close button, Esc, or another card opening.
    _popup.on('remove', () => {
      if (!_moving) reset();
    });

    // The clicks below re-render the card, which detaches the clicked element; Leaflet then can no
    // longer trace it back into the popup and would hand the click to the map as a new pin. The
    // event stops here instead.
    _body.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-pp-tab]');
      const jump = e.target.closest('[data-jump]');
      const time = e.target.closest('[data-time]');
      const act = e.target.closest('[data-pp-act]');
      if (tab || jump || time || act) e.stopPropagation();
      if (act) {
        const what = act.dataset.ppAct;
        const p = pick(activeProviders());
        if (p && p.act) p.act(what);
        show();

        // The button pressed was replaced; its successor takes the keyboard focus over.
        const again = _body.querySelector(`[data-pp-act="${what}"]`);
        if (again) again.focus({ preventScroll: true });
        return;
      }
      if (tab) {
        _tab = tab.dataset.ppTab;
        const p = pick(activeProviders());
        if (p) load(p);
        show();
        return;
      }

      // Chart columns carry their instant; a click takes the time bar there.
      if (jump && typeof TimeState !== 'undefined') TimeState.jumpTo(new Date(+jump.dataset.jump));

      // Contact times in the eclipse table carry an ISO instant, as in the sidebar.
      if (time && typeof TimeState !== 'undefined') {
        const d = new Date(time.dataset.time);
        if (!isNaN(d.getTime())) TimeState.resetTo(d);
      }
    });

    TimeState.subscribe(() => {
      if (_at && !window.currentObserverLatLng) {
        close();
        return;
      }
      sync();
    });
    if (TimeState.onTzChange) {
      TimeState.onTzChange(() => {
        if (_at && isShown()) render();
      });
    }

    if (typeof I18n !== 'undefined' && I18n.subscribe) {
      I18n.subscribe(() => {
        if (_at && isShown()) show();
      });
    }
  }

  return {
    register,
    init,
    place,
    open,
    hasCard,
    sync,
    offer,
    rehost,
    layerOn,
    viewing: () => _viewing,
    onView: (fn) => _viewers.push(fn),
    ui: {
      esc,
      glossAttr,
      pct,
      W,
      GUTTER,
      PLOT_W,
      LABEL_GAP,
      labelWidth,
      labelBox,
      hLine,
      row,
      note,
      whereStr,
      monthName,
      fmtDay,
      fmtTime,
      fmtDayTime,
      midnights,
      nights,
      timeline,
      timelineLegend,
      keyPair,
      runs,
    },
  };
})();
