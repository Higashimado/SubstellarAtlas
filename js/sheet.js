/**
 * sheet.js — phone layout: a full-screen map and one bottom sheet.
 *
 * The sheet has three pages (layers, chosen place, event lists) and three heights: peek leaves only
 * a grip in the first row of the time bar, half leaves the map in view above it, full reaches the
 * search box. On a phone held sideways the sheet stands at the right edge and is either out or away.
 * The place and event pages are the sidebars' own content elements, moved here and back.
 *
 * Public API (Sheet): isOn, attach, layerHost, cardHost, cardInView, showCard, onSidebar, declines,
 * setClaims, placed, onRail, lower, dismiss, mapBox, isDown.
 */

const Sheet = (() => {
  'use strict';

  // A phone on its side has no height to spare: there the sheet stands at the right instead.
  const SIDEWAYS = '(pointer: coarse) and (orientation: landscape) and (max-height: 479.98px)';
  const PHONE = '(max-width: 559.98px), (max-width: 699.98px) and (orientation: portrait), ' + SIDEWAYS;
  const HALF = 0.5; // of the room under the search box, plus half the tabs
  const FLICK = 0.4; // px per ms, above which a release goes on to the next height
  const TOP_GAP = 8; // px left under the search box at full height
  const SNAPS = ['peek', 'half', 'full'];
  const TABS = ['layers', 'place', 'events'];
  const SIDE = { place: 'right', events: 'left' };
  const CONTENT = { place: 'sidebar-right-content', events: 'sidebar-left-content' };

  const _t = (k) => (typeof I18n !== 'undefined' ? I18n.t(k) : k);
  const _mq = window.matchMedia(PHONE);
  const _mqSide = window.matchMedia(SIDEWAYS);
  const $ = (id) => document.getElementById(id);

  let _on = false;
  let _side = false; // standing at the right edge, on a phone held sideways
  let _map = null;
  let _snap = 'peek';
  let _tab = 'layers';
  let _busy = false; // the sheet itself is opening or closing a sidebar
  let _quiet = false; // the place page was put away by hand; new pins leave it there
  let _placeGen = 0;
  let _spot = ''; // the coordinates of the chosen place
  let _homes = []; // [{el, parent, next}], each moved element's wide place

  let _root = null;
  let _grip = null; // at the top of the raised sheet
  let _railGrip = null; // in the time bar, while the sheet is down
  let _tabs = null;
  let _body = null;
  let _tiles = null; // the layer buttons
  let _options = null; // basemaps and overlays
  let _card = null; // the pin card's place on the place page
  const _tabEls = {};
  const _pages = {};

  // ---- Heights ----

  const railTop = () => $('time-bar').getBoundingClientRect().top;
  const headHeight = () => _root.firstElementChild.offsetHeight; // grip and tabs

  function searchBottom() {
    const box = document.querySelector('.places-search');
    const row = document.querySelector('.leaflet-top.leaflet-right');
    return box ? row.offsetTop + box.offsetHeight : 57;
  }

  function heightOf(snap) {
    if (snap === 'peek') return 0;
    const room = railTop() - searchBottom() - TOP_GAP;
    return Math.round(snap === 'full' ? room : room * HALF + headHeight() / 2);
  }

  // The map's centre moves with the middle of what stays uncovered, up to half height; above that
  // hardly any map is left to centre.
  function setHeight(h) {
    // At the side the stylesheet gives the panel the full height, and the map moves leftwards.
    _root.style.height = _side ? '' : h + 'px';
    const lift = _side
      ? Math.round(_snap === 'peek' ? 0 : _root.offsetWidth / 2)
      : Math.round(Math.min(h, heightOf('half')) / 2);
    document.documentElement.style.setProperty('--sheet-lift', lift + 'px');
    document.documentElement.classList.toggle('sheet-lifted', lift > 0);
  }

  function layout() {
    // The pages keep their half-height box while the sheet is down, so a list rendered then still
    // knows how many cards it must fill.
    _body.style.minHeight = _side ? '' : heightOf('half') - headHeight() + 'px';
    document.documentElement.style.setProperty('--sheet-head', headHeight() + 'px');
    setHeight(heightOf(_snap));
  }

  function go(snap) {
    if (!_on) return;
    const wasDown = _snap === 'peek';
    _snap = snap;
    _root.dataset.snap = snap;
    document.documentElement.classList.toggle('sheet-open', snap !== 'peek');
    syncGrips();
    syncTabs();
    setHeight(heightOf(snap));
    syncHistory();
    if (snap === 'peek') return;
    if (window.__setRailExpanded) window.__setRailExpanded(false);
    if (wasDown) keepPinInView();
  }

  // One grip is in sight at a time; the focus goes along to it.
  function syncGrips() {
    const up = _snap !== 'peek';
    const [now, before] = up || _side ? [_grip, _railGrip] : [_railGrip, _grip];
    for (const grip of [now, before]) grip.setAttribute('aria-expanded', String(up));
    if (document.activeElement === before) now.focus({ preventScroll: true });
  }

  // Pans a pin set low on the screen clear of the rising sheet. The globe needs only the lift.
  function keepPinInView() {
    const at = window.currentObserverLatLng;
    if (_tab !== 'place' || !at || !_map || (typeof Globe !== 'undefined' && Globe.isOn())) return;
    const size = _map.getSize();
    const p = _map.latLngToContainerPoint([at.lat, at.lng]);
    if (_side) {
      const right = size.x - _root.offsetWidth / 2 - 40;
      if (p.x > right && p.x <= size.x) _map.panBy([p.x - right, 0]);
      return;
    }
    const lift = heightOf('half') / 2;
    const top = searchBottom() + lift + 60;
    const bottom = railTop() - heightOf('half') + lift - 40;
    if (p.x < 0 || p.x > size.x || p.y < 0 || p.y > size.y) return;
    const dy = p.y > bottom ? p.y - bottom : p.y < top ? p.y - top : 0;
    if (dy) _map.panBy([0, dy]);
  }

  // The part of the window the sheet leaves to the map.
  function mapBox() {
    const box = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    if (!_on) return box;
    const r = _root.getBoundingClientRect();
    if (_side) box.right = Math.min(box.right, r.left);
    else box.bottom = Math.min(box.bottom, r.top);
    return box;
  }

  function onSettled(ev) {
    if (ev.target !== _root || ev.propertyName !== 'height' || !_map) return;
    _map.eachLayer((l) => {
      if (l instanceof L.Popup) l.update();
    });
  }

  // ---- Back ----

  // A raised sheet holds one history entry, so that Back lowers it before it leaves the site.
  // Lowering it by hand takes the entry back.
  let _stepping = false; // that step back is under way

  const holdsEntry = () => !!history.state && history.state.sheet === true;

  function syncHistory() {
    if (_stepping) return;
    const up = _on && _snap !== 'peek';
    if (up && !holdsEntry()) history.pushState({ sheet: true }, '');
    else if (!up && holdsEntry()) {
      _stepping = true;
      history.back();
    }
  }

  function onPopState() {
    if (_stepping) _stepping = false;
    else if (_on && holdsEntry() !== (_snap !== 'peek')) choose(_tab, holdsEntry() ? 'half' : 'peek');

    // The entry arrived at carries an older address.
    if (typeof AppState !== 'undefined') AppState.touch();
    syncHistory();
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

    // The button beside the pin stands while the card is out of sight.
    if (typeof PinPopup !== 'undefined') PinPopup.offer();
  }

  // A choice made by hand: a tab, the grip, a drag.
  function choose(tab, snap) {
    if (snap === 'peek') _quiet = (_tab === 'place' && _snap !== 'peek') || _quiet;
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

  // Which sidebars have something to show.
  function setClaims(hasEvents, hasPlace) {
    if (!_on) return;
    if (!hasEvents) delete _tabEls.events.dataset.fresh;
    if (!hasPlace) _placeGen++;
    syncTabs();
  }

  // Writes the name of the chosen place over its pin. A new place starts at the top of its page.
  function placed(lat, lng) {
    const gen = ++_placeGen;
    const spot = lat.toFixed(4) + ',' + lng.toFixed(4);
    if (_on && spot !== _spot) {
      _pages.place.scrollTop = 0;
      Observer.showName('');
    }
    _spot = spot;
    if (!_on || typeof Places === 'undefined' || !Places.ensureLoaded) return;
    Places.ensureLoaded().then(
      () => {
        if (gen !== _placeGen || !_on) return;
        Observer.showName(Places.placeText(lat, ((((lng + 180) % 360) + 360) % 360) - 180));
      },
      () => {}
    );
  }

  // Raises the place page at the pin card.
  function showCard() {
    if (!_on) return;
    choose('place', _snap === 'peek' ? 'half' : _snap);
    _pages.place.scrollTop = Math.max(0, _card.offsetTop - 4);
  }

  // Puts the sheet away, giving the map its room back.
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

  // ---- Tapping Elsewhere ----

  // What belongs to an open drawer: the drawers and whatever they open over the page.
  const INSIDE = '.sheet, #time-bar, .rail-dropdown, .glossary-tip';

  // What answers to a tap on the map of its own accord; the last is the button beside the pin.
  const CONTROLS = '.leaflet-control, .leaflet-popup, .leaflet-observer-card-pane button';

  let _press = null; // {x, y, open}: where the finger went down, and whether a drawer stood open

  const railOpen = () => $('time-bar').classList.contains('rail-expanded') && $('tc-handle').offsetWidth > 0;

  // Puts an open drawer away; true when there was one. Unlike putting the place page away by hand,
  // this leaves the next pin free to raise it.
  function dismiss() {
    if (!_press || !_press.open) return false;
    _press.open = false;
    lower();
    if (railOpen()) window.__setRailExpanded(false);
    return true;
  }

  // On the map such a tap does nothing else, so that no pin is lost to it. A control does its own
  // work as well. The globe makes its taps from pointer events and asks dismiss() itself.
  function onClick(ev) {
    if (!_press || ev.target.closest(INSIDE)) return;
    if (Math.hypot(ev.clientX - _press.x, ev.clientY - _press.y) > 10) return; // the end of a drag
    if (!dismiss() || !ev.target.closest('#map') || ev.target.closest(CONTROLS)) return;
    ev.preventDefault();
    ev.stopPropagation();
  }

  document.addEventListener(
    'pointerdown',
    (ev) => {
      _press = { x: ev.clientX, y: ev.clientY, open: (_on && _snap !== 'peek') || railOpen() };
    },
    true
  );
  document.addEventListener('click', onClick, true);

  // ---- Dragging ----

  // The parts of the time bar that answer to a finger of their own accord. Its first row otherwise
  // raises the sheet, as the grip in it does.
  const OWN_TOUCH = '.scale, .rail-jump:not(.rail-jump-now), .rail-rate, .rail-skip';

  // How far a finger may slip, in px, and still tap the button under it.
  const SLOP = 8;

  let _drag = null; // {x, y, h, scroller, held, lastY, lastT, speed}

  function begin(x, y, target) {
    if (_side) return; // the grip is a button there
    _drag = {
      x,
      y,
      h: _root.offsetHeight,
      // The place page scrolls as a whole, so the lists inside it do not count.
      scroller:
        target.closest('.sheet-page--place') || target.closest('.sidebar-scroll, .eclipse-list, .sheet-page--layers'),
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
      if (Math.abs(dx) + Math.abs(dy) < SLOP) return false;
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

  function wireTouch(el) {
    el.addEventListener(
      'touchstart',
      (ev) => {
        if (!_on || ev.touches.length > 1 || ev.target.closest(OWN_TOUCH)) return;
        begin(ev.touches[0].clientX, ev.touches[0].clientY, ev.target);
      },
      { passive: true }
    );
    el.addEventListener(
      'touchmove',
      (ev) => {
        if (_drag && drag(ev.touches[0].clientX, ev.touches[0].clientY) && ev.cancelable) ev.preventDefault();
      },
      { passive: false }
    );
    for (const type of ['touchend', 'touchcancel']) {
      el.addEventListener(type, release);
    }
  }

  // A mouse drags by a grip alone; over a page it selects text and turns the wheel.
  function wireGrip(grip) {
    let dragged = false;
    grip.addEventListener('pointerdown', (ev) => {
      dragged = false;
      if (ev.pointerType !== 'mouse') return;
      grip.setPointerCapture(ev.pointerId);
      begin(ev.clientX, ev.clientY, grip);
    });
    grip.addEventListener('pointermove', (ev) => {
      if (ev.pointerType === 'mouse' && drag(ev.clientX, ev.clientY)) dragged = true;
    });
    grip.addEventListener('pointerup', (ev) => ev.pointerType === 'mouse' && release());
    grip.addEventListener('click', () => {
      if (!dragged) choose(_tab, _snap === 'peek' ? 'half' : 'peek');
    });
    grip.addEventListener('keydown', (ev) => {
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
      btn.dataset.i18n = 'sheet.' + tab;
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
    _card = el('div', 'sheet-card', _pages.place);

    // Leaflet's own classes, for the rules they give the list of basemaps and overlays.
    _options = el(
      'div',
      'sheet-options leaflet-control-layers leaflet-control-layers-expanded leaflet-control',
      _pages.layers
    );

    _root.addEventListener('transitionend', onSettled);
    _railGrip = $('tc-grip');
    for (const area of [_root, $('time-bar')]) wireTouch(area);
    for (const grip of [_grip, _railGrip]) wireGrip(grip);
  }

  function move(el, parent) {
    if (!el) return;
    _homes.push({ el, parent: el.parentNode, next: el.nextSibling });
    parent.appendChild(el);
  }

  function takeOptions() {
    move(document.querySelector('.leaflet-top .leaflet-control-layers-list'), _options);
  }

  function turn() {
    _side = _mqSide.matches;
    document.documentElement.classList.toggle('sheet-side', _side);
  }

  function enter() {
    _on = true;
    document.documentElement.classList.add('phone');
    if (!_root) build();
    turn();
    document.body.insertBefore(_root, $('time-bar'));
    for (const tab of ['place', 'events']) move($(CONTENT[tab]), _pages[tab]);
    if (_map) takeOptions();
    const at = window.currentObserverLatLng;
    if (at) placed(at.lat, at.lng);

    // An open sidebar goes on as an open page.
    const open = $('sidebar-right').dataset.state === 'open' ? 'place' : 'events';
    _snap = $(SIDE[open] === 'right' ? 'sidebar-right' : 'sidebar-left').dataset.state === 'open' ? 'half' : 'peek';
    if (_snap === 'half') _tab = open;
    _root.dataset.snap = _snap;
    document.documentElement.classList.toggle('sheet-open', _snap !== 'peek');
    syncGrips();
    syncTabs();
    layout();
  }

  function leave() {
    _on = false;
    _side = false;
    document.documentElement.classList.remove('phone', 'sheet-side', 'sheet-open', 'sheet-lifted', 'sheet-drag');
    for (const { el, parent, next } of _homes.splice(0).reverse()) {
      parent.insertBefore(el, next && next.parentNode === parent ? next : null);
    }
    _root.remove();
    if (typeof Observer !== 'undefined') Observer.showName('');
    syncHistory();
  }

  function sync() {
    if (_mq.matches !== _on) {
      if (_mq.matches) enter();
      else leave();
      if (typeof PinPopup !== 'undefined') PinPopup.rehost();
      if (window.__syncRailHeight) window.__syncRailHeight();
      if (window.__syncToolbar) window.__syncToolbar();
      if (window.__syncAttr) window.__syncAttr();
    } else if (_on) {
      turn();
      syncTabs();
      layout();
    }
  }

  // js/map.js gives the map once its controls stand.
  function attach(map) {
    _map = map;
    if (_on) takeOptions();

    // A card opening on the map would stand under the sheet, so the sheet goes down.
    map.on('popupopen', lower);

    const input = document.querySelector('.places-search input');
    if (input) input.addEventListener('focus', () => _on && _snap !== 'peek' && choose(_tab, 'peek'));
  }

  // An entry left by the page before a reload has no sheet raised behind it.
  if (holdsEntry()) history.replaceState(null, '');
  window.addEventListener('popstate', onPopState);
  _mq.addEventListener('change', sync);
  _mqSide.addEventListener('change', sync);
  window.addEventListener('resize', () => _on && _mqSide.matches === _side && layout());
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
    cardHost: () => _card,
    cardInView: () => _on && _tab === 'place' && _snap !== 'peek',
    showCard,
    onSidebar,
    declines,
    setClaims,
    placed,
    onRail,
    lower,
    dismiss,
    mapBox,
    isDown: () => _on && _snap === 'peek',
  };
})();
window.Sheet = Sheet;
