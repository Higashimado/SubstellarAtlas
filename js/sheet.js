/**
 * sheet.js — phone layout: a full-screen map and one bottom sheet.
 *
 * The sheet has three pages (layers, chosen place, event lists) and three heights: peek leaves only
 * the grip on the time bar, half leaves the map in view above it, full reaches the search box.
 * The place and event pages are the sidebars' own content elements, moved here and back.
 *
 * Public API (Sheet): isOn, attach, layerHost, onSidebar, declines, setClaims, placed, onRail,
 * lower, peekHeight.
 */

const Sheet = (() => {
  'use strict';

  const PHONE = '(max-width: 559.98px), (max-width: 699.98px) and (orientation: portrait)';
  const HALF = 0.5; // of the room under the search box, plus half the tabs
  const FLICK = 0.4; // px per ms, above which a release goes on to the next height
  const TOP_GAP = 8; // px left under the search box at full height
  const SNAPS = ['peek', 'half', 'full'];
  const TABS = ['layers', 'place', 'events'];
  const SIDE = { place: 'right', events: 'left' };
  const CONTENT = { place: 'sidebar-right-content', events: 'sidebar-left-content' };

  const _t = (k) => (typeof I18n !== 'undefined' ? I18n.t(k) : k);
  const _mq = window.matchMedia(PHONE);
  const $ = (id) => document.getElementById(id);

  let _on = false;
  let _map = null;
  let _snap = 'peek';
  let _tab = 'layers';
  let _busy = false; // the sheet itself is opening or closing a sidebar
  let _quiet = false; // the place page was put away by hand; new pins leave it there
  let _placeName = '';
  let _placeGen = 0;
  let _homes = []; // [{el, parent, next}], each moved element's wide place

  let _root = null;
  let _grip = null;
  let _tabs = null;
  let _body = null;
  let _tiles = null; // the layer buttons
  let _options = null; // basemaps and overlays
  let _links = null; // the site's own links
  const _tabEls = {};
  const _pages = {};

  // ---- Heights ----

  const railTop = () => $('time-bar').getBoundingClientRect().top;
  const gripHeight = () => _grip.offsetHeight;
  const headHeight = () => _root.firstElementChild.offsetHeight; // grip and tabs

  function searchBottom() {
    const box = document.querySelector('.places-search');
    const row = document.querySelector('.leaflet-top.leaflet-right');
    return box ? row.offsetTop + box.offsetHeight : 57;
  }

  function heightOf(snap) {
    if (snap === 'peek') return gripHeight();
    const room = railTop() - searchBottom() - TOP_GAP;
    return Math.round(snap === 'full' ? room : room * HALF + headHeight() / 2);
  }

  // The map's centre moves with the middle of what stays uncovered, up to half height; above that
  // hardly any map is left to centre.
  function setHeight(h) {
    _root.style.height = h + 'px';
    const lift = Math.round((Math.min(h, heightOf('half')) - gripHeight()) / 2);
    document.documentElement.style.setProperty('--sheet-lift', lift + 'px');
    document.documentElement.classList.toggle('sheet-lifted', lift > 0);
  }

  function layout() {
    // The pages keep their half-height box while the sheet is down, so a list rendered then still
    // knows how many cards it must fill.
    _body.style.minHeight = heightOf('half') - headHeight() + 'px';
    document.documentElement.style.setProperty('--sheet-head', headHeight() + 'px');
    document.documentElement.style.setProperty('--sheet-peek', gripHeight() + 'px');
    setHeight(heightOf(_snap));
  }

  function go(snap) {
    if (!_on) return;
    const wasDown = _snap === 'peek';
    _snap = snap;
    _root.dataset.snap = snap;
    _grip.setAttribute('aria-expanded', String(snap !== 'peek'));
    syncTabs();
    setHeight(heightOf(snap));
    if (snap === 'peek') return;
    if (window.__setRailExpanded) window.__setRailExpanded(false);
    if (wasDown) keepPinInView();
  }

  // Pans a pin set low on the screen clear of the rising sheet. The globe needs only the lift.
  function keepPinInView() {
    const at = window.currentObserverLatLng;
    if (_tab !== 'place' || !at || !_map || (typeof Globe !== 'undefined' && Globe.isOn())) return;
    const size = _map.getSize();
    const p = _map.latLngToContainerPoint([at.lat, at.lng]);
    const lift = (heightOf('half') - gripHeight()) / 2;
    const top = searchBottom() + lift + 60;
    const bottom = railTop() - heightOf('half') + lift - 40;
    if (p.x < 0 || p.x > size.x || p.y < 0 || p.y > size.y) return;
    const dy = p.y > bottom ? p.y - bottom : p.y < top ? p.y - top : 0;
    if (dy) _map.panBy([0, dy]);
  }

  function onSettled(ev) {
    if (ev.target !== _root || ev.propertyName !== 'height' || !_map) return;
    _map.eachLayer((l) => {
      if (l instanceof L.Popup) l.update();
    });
  }

  // ---- Pages ----

  // Opens and closes the sidebars behind the pages, whose state gates their rendering and is what
  // a permalink records.
  function syncSidebars(source) {
    _busy = true;
    for (const tab of ['place', 'events']) {
      const open = _snap !== 'peek' && _tab === tab;
      const aside = $(tab === 'place' ? 'sidebar-right' : 'sidebar-left');
      if ((aside.dataset.state === 'open') !== open) Sidebar.setSidebar(SIDE[tab], open, source);
    }
    _busy = false;
  }

  function show(tab, snap) {
    _tab = tab;
    if (tab === 'events') delete _tabEls.events.dataset.fresh;
    go(snap);
  }

  function syncTabs() {
    if (!_on) return;
    const down = _snap === 'peek';
    _tabs.inert = down;
    for (const tab of TABS) {
      const on = !down && tab === _tab;
      _tabEls[tab].setAttribute('aria-selected', String(on));
      _pages[tab].classList.toggle('is-on', tab === _tab);
      _pages[tab].inert = !on;
    }

    // The open page has the name in its own heading.
    const named = _placeName && _tab !== 'place';
    _tabEls.place.textContent = named ? _placeName : _t('sheet.place');
  }

  // A choice made by hand: a tab, the grip, a drag.
  function choose(tab, snap) {
    if (snap === 'peek') _quiet = _tab === 'place' || _quiet;
    else if (tab === 'place') _quiet = false;
    show(tab, snap);
    syncSidebars('manual');
  }

  // ---- From The Sidebars ----

  // Whether the sheet leaves a sidebar shut that a layer or a pin asks to open: a layer switched on
  // from the layer page does not change the page, and a place page put away by hand stays away.
  function declines(side, source) {
    if (!_on || _busy || source !== 'auto') return false;
    if (side === 'left' && _tab === 'layers' && _snap !== 'peek') {
      _tabEls.events.dataset.fresh = '';
      return true;
    }
    return side === 'right' && _quiet && _snap === 'peek';
  }

  function onSidebar(side, open) {
    if (!_on || _busy) return;
    if (open) show(side === 'right' ? 'place' : 'events', _snap === 'peek' ? 'half' : _snap);
    else if (SIDE[_tab] === side) go('peek');
  }

  // Which sidebars have something to show; a pin taken away takes its name off the tab.
  function setClaims(hasEvents, hasPlace) {
    if (!_on) return;
    if (!hasEvents) delete _tabEls.events.dataset.fresh;
    if (!hasPlace) {
      _placeName = '';
      _placeGen++;
    }
    syncTabs();
  }

  // The tab carries the name of the chosen place while another page is open.
  function placed(lat, lng) {
    const gen = ++_placeGen;
    if (!_on || typeof Places === 'undefined' || !Places.ensureLoaded) return;
    Places.ensureLoaded().then(
      () => {
        if (gen !== _placeGen) return;
        _placeName = Places.placeText(lat, ((((lng + 180) % 360) + 360) % 360) - 180) || '';
        syncTabs();
      },
      () => {}
    );
  }

  // Down to the grip, giving the map its room back.
  function lower() {
    if (!_on || _snap === 'peek') return;
    _snap = 'peek';
    syncSidebars('auto');
    go('peek');
  }

  // The opened time bar needs the room.
  function onRail(expanded) {
    if (!_on) return;
    if (expanded && _snap !== 'peek') lower();
    else layout();
  }

  // ---- Paging ----

  // A list grows as a finger scrolls it near either end, in place of the two paging buttons that
  // the sheet hides. Only a touch counts: the lists also scroll themselves to the current event.
  const EDGE = 60; // px
  const PAGE_REST = 400; // ms between two loads
  let _touchedAt = 0;
  let _pagedAt = 0;
  let _listTop = 0;
  let _listHeight = 0;

  function onListScroll(ev) {
    const list = ev.target;
    if (!list.matches || !list.matches('.eclipse-list')) return;
    const up = list.scrollTop < _listTop;
    _listTop = list.scrollTop;

    // The sheet changing height shifts the list as well.
    const resized = list.clientHeight !== _listHeight;
    _listHeight = list.clientHeight;
    if (resized || _snap === 'peek') return;
    const now = performance.now();
    if (now - _touchedAt > 2000 || now - _pagedAt < PAGE_REST) return;
    const left = list.scrollHeight - list.clientHeight - list.scrollTop;
    if (up ? list.scrollTop > EDGE : left > EDGE) return;
    const btn = list.parentNode.querySelector(up ? '.eclipse-load-earlier' : '.eclipse-load-later');
    if (!btn || btn.disabled) return;
    _pagedAt = now;
    btn.click();
  }

  // ---- Dragging ----

  let _drag = null; // {x, y, h, scroller, held, lastY, lastT, speed}

  function begin(x, y, target) {
    _drag = {
      x,
      y,
      h: _root.offsetHeight,
      scroller: target.closest('.sidebar-scroll, .eclipse-list, .sheet-page--layers'),
      held: null,
      lastY: y,
      lastT: performance.now(),
      speed: 0,
    };
  }

  // A drag on a list moves the sheet while there is sheet to move that way: up until it is full,
  // down once the list stands at its top. Otherwise the list scrolls as usual.
  function takes(dx, dy) {
    if (Math.abs(dx) > Math.abs(dy)) return false;
    if (!_drag.scroller) return true;
    return dy < 0 ? _snap !== 'full' : _drag.scroller.scrollTop <= 0;
  }

  // True while the sheet has hold of the pointer.
  function drag(x, y) {
    const d = _drag;
    if (!d) return false;
    const dx = x - d.x;
    const dy = y - d.y;
    if (d.held === null) {
      if (Math.abs(dx) + Math.abs(dy) < 4) return false;
      d.held = takes(dx, dy);
      if (d.held) document.documentElement.classList.add('sheet-drag');
    }
    if (!d.held) return false;
    const now = performance.now();
    if (now > d.lastT) d.speed = 0.6 * d.speed + (0.4 * (d.lastY - y)) / (now - d.lastT);
    d.lastY = y;
    d.lastT = now;
    setHeight(Math.max(heightOf('peek'), Math.min(heightOf('full'), d.h - dy)));
    return true;
  }

  function release() {
    const d = _drag;
    _drag = null;
    if (!d || !d.held) return;
    document.documentElement.classList.remove('sheet-drag');
    const h = _root.offsetHeight;
    const flick = performance.now() - d.lastT < 80 && Math.abs(d.speed) > FLICK;
    const ahead = (s) => (d.speed > 0 ? heightOf(s) > h : heightOf(s) < h);
    const from = flick && SNAPS.some(ahead) ? SNAPS.filter(ahead) : SNAPS;
    choose(
      _tab,
      from.reduce((a, b) => (Math.abs(heightOf(b) - h) < Math.abs(heightOf(a) - h) ? b : a))
    );
  }

  function wireDrag() {
    _root.addEventListener(
      'touchstart',
      (ev) => {
        _touchedAt = performance.now();
        if (ev.touches.length > 1) return;
        begin(ev.touches[0].clientX, ev.touches[0].clientY, ev.target);
      },
      { passive: true }
    );
    _root.addEventListener(
      'touchmove',
      (ev) => {
        if (_drag && drag(ev.touches[0].clientX, ev.touches[0].clientY) && ev.cancelable) ev.preventDefault();
      },
      { passive: false }
    );
    for (const type of ['touchend', 'touchcancel']) {
      _root.addEventListener(type, () => {
        _touchedAt = performance.now();
        release();
      });
    }

    // A mouse drags by the grip alone; over a page it selects text and turns the wheel.
    let dragged = false;
    _grip.addEventListener('pointerdown', (ev) => {
      dragged = false;
      if (ev.pointerType !== 'mouse') return;
      _grip.setPointerCapture(ev.pointerId);
      begin(ev.clientX, ev.clientY, _grip);
    });
    _grip.addEventListener('pointermove', (ev) => {
      if (ev.pointerType === 'mouse' && drag(ev.clientX, ev.clientY)) dragged = true;
    });
    _grip.addEventListener('pointerup', (ev) => ev.pointerType === 'mouse' && release());
    _grip.addEventListener('click', () => {
      if (!dragged) choose(_tab, _snap === 'peek' ? 'half' : 'peek');
    });
    _grip.addEventListener('keydown', (ev) => {
      const step = { ArrowUp: 1, ArrowDown: -1 }[ev.key];
      if (!step) return;
      ev.preventDefault();
      choose(_tab, SNAPS[Math.max(0, Math.min(SNAPS.length - 1, SNAPS.indexOf(_snap) + step))]);
    });
  }

  // ---- Entering And Leaving ----

  function build() {
    const el = (tag, cls, parent) => {
      const node = document.createElement(tag);
      node.className = cls;
      if (parent) parent.appendChild(node);
      return node;
    };
    _root = el('section', 'sheet');
    const head = el('div', 'sheet-head', _root);
    _grip = el('button', 'sheet-grip', head);
    _grip.type = 'button';
    _grip.dataset.i18nAria = 'sheet.resize';
    _grip.setAttribute('aria-label', _t('sheet.resize'));
    _tabs = el('div', 'sheet-tabs', head);
    _tabs.setAttribute('role', 'tablist');
    _body = el('div', 'sheet-body', _root);
    for (const tab of TABS) {
      const btn = (_tabEls[tab] = el('button', 'sheet-tab', _tabs));
      btn.type = 'button';
      btn.id = 'sheet-tab-' + tab;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', 'sheet-page-' + tab);
      if (tab !== 'place') btn.dataset.i18n = 'sheet.' + tab;
      btn.textContent = _t('sheet.' + tab);

      // The tab of the page in view puts the sheet away again.
      btn.addEventListener('click', () => {
        const up = _snap !== 'peek';
        choose(tab, up && tab === _tab ? 'peek' : up ? _snap : 'half');
      });
      const page = (_pages[tab] = el('div', 'sheet-page sheet-page--' + tab, _body));
      page.id = 'sheet-page-' + tab;
      page.setAttribute('role', 'tabpanel');
      page.setAttribute('aria-labelledby', btn.id);
    }
    _tiles = el('div', 'sheet-tiles', _pages.layers);

    // Leaflet's own classes, for the rules they give the list of basemaps and overlays.
    _options = el(
      'div',
      'sheet-options leaflet-control-layers leaflet-control-layers-expanded leaflet-control',
      _pages.layers
    );
    _links = el('div', 'sheet-links', _pages.layers);

    _root.addEventListener('transitionend', onSettled);
    _pages.events.addEventListener('scroll', onListScroll, { capture: true, passive: true });
    wireDrag();
  }

  function move(el, parent) {
    if (!el) return;
    _homes.push({ el, parent: el.parentNode, next: el.nextSibling });
    parent.appendChild(el);
  }

  function takeOptions() {
    move(document.querySelector('.leaflet-top .leaflet-control-layers-list'), _options);
  }

  function enter() {
    _on = true;
    document.documentElement.classList.add('phone');
    if (!_root) build();
    document.body.insertBefore(_root, $('time-bar'));
    for (const tab of ['place', 'events']) move($(CONTENT[tab]), _pages[tab]);
    for (const id of ['atlas-info-link', 'sister-project-link', 'github-link']) move($(id), _links);
    if (_map) takeOptions();
    const at = window.currentObserverLatLng;
    if (at) placed(at.lat, at.lng);

    // An open sidebar goes on as an open page.
    const open = $('sidebar-right').dataset.state === 'open' ? 'place' : 'events';
    _snap = $(SIDE[open] === 'right' ? 'sidebar-right' : 'sidebar-left').dataset.state === 'open' ? 'half' : 'peek';
    if (_snap === 'half') _tab = open;
    _root.dataset.snap = _snap;
    syncTabs();
    layout();
  }

  function leave() {
    _on = false;
    document.documentElement.classList.remove('phone', 'sheet-lifted', 'sheet-drag');
    for (const { el, parent, next } of _homes.splice(0).reverse()) {
      parent.insertBefore(el, next && next.parentNode === parent ? next : null);
    }
    _root.remove();
  }

  function sync() {
    if (_mq.matches !== _on) {
      if (_mq.matches) enter();
      else leave();
      if (window.__syncRailHeight) window.__syncRailHeight();
      if (window.__syncToolbar) window.__syncToolbar();
    } else if (_on) layout();
  }

  // js/map.js gives the map once its controls stand.
  function attach(map) {
    _map = map;
    if (_on) takeOptions();

    // A card opening on the map wants the room that the layer page takes.
    map.on('popupopen', () => {
      if (_on && _tab === 'layers' && _snap !== 'peek') go('peek');
    });
    const input = document.querySelector('.places-search input');
    if (input) input.addEventListener('focus', () => _on && _snap !== 'peek' && choose(_tab, 'peek'));
  }

  _mq.addEventListener('change', sync);
  window.addEventListener('resize', () => _on && layout());
  if (typeof I18n !== 'undefined') {
    I18n.subscribe(() => {
      if (!_on) return;
      const at = window.currentObserverLatLng;
      if (at) placed(at.lat, at.lng);
      syncTabs();
    });
  }
  sync();

  return {
    isOn: () => _on,
    attach,
    layerHost: () => _tiles,
    onSidebar,
    declines,
    setClaims,
    placed,
    onRail,
    lower,
    peekHeight: () => (_on ? gripHeight() : 0),
  };
})();
window.Sheet = Sheet;
