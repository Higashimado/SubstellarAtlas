/**
 * observer.js — Observer pin and azimuthal compass at the observer location.
 *
 * Compass: azimuthal equidistant disc of fixed pixel size, r = (1 − alt/90) × R; alt 0 = rim,
 * 90 = centre. On the globe it lies in the observer's horizon plane and tilts with the ground.
 *
 * Public API (Observer): init(map, opts), place(lat, lng), clear(), lock(), unlock(), isLocked(),
 * offerCard(open); for the globe view refresh(), follow(), clickPin(pt), menuAt(pt), footprint().
 * opts.onPlace(lat, lng) is called each time place() runs.
 */

const Observer = (() => {
  const _t = typeof I18n !== 'undefined' ? I18n.t.bind(I18n) : (k) => k;

  let _map = null;
  let _onPlace = null;
  let _marker = null;
  let _cardBtn = null; // button at the pin's lower right that opens its card
  let _openCard = null;
  let _name = ''; // of the place, written over the pin
  let _nameTag = null;
  let _nameHalf = 0; // half its width in px
  let _homeBtn = null; // brings the view back to the pin
  let _locked = false;
  let _skipNextDblClick = false;

  let _frame = null;
  let _hidden = true;

  // Compass is split across sibling panes by celestial tier (SVG has no per-
  // element z-index). Each pane holds one <svg> with a <g class="compass-root">;
  // all roots share the same translate.
  let _svgBase = null,
    _svgPlanet = null,
    _svgMoon = null,
    _svgSun = null;
  let _rootBase = null,
    _rootPlanet = null,
    _rootMoon = null,
    _rootSun = null;

  // Lines pane (traces, rays, hover ray) sits below the glyph tiers so no line covers an icon
  // or label; the cardinals pane sits above the lines.
  let _svgLines = null,
    _rootLines = null;
  let _svgCardinals = null,
    _rootCardinals = null;

  // Top-most compass pane (z=950): body hit-targets and the hover name label.
  let _svgFx = null,
    _rootFx = null;
  let _hoveredBodyId = null;

  // id → { x, y, az, alt, raDeg, dec, tint, name, glyphId, body } for every body
  // currently drawn on the compass (sun, moon, and each visible planet).
  let _bodyPositions = {};

  // The hover ray lives in the lines pane; the hover body name lives in the fx pane.
  let _hoverRayGroup = null;
  let _hoverNameGroup = null;

  // Pinned (click-locked) compass rays: body glyphIds whose azimuth line stays extended and
  // labelled until clicked again. Rebuilt each sync into _pinRayGroup (lines pane) and
  // _pinLabelGroup (fx pane).
  let _pinnedBodyIds = new Set();
  let _pinRayGroup = null;
  let _pinLabelGroup = null;

  // Rim-barb keep-out quads (viewport px), computed once per sync so the pin/hover rays,
  // rebuilt outside _doSync, can truncate under a rim barb.
  let _barbQuadsCache = [];

  // Locked great-circle lines on the map: id → { glyphId, name, body, color }.
  // Rebuilt into _lockedGroup each sync because the body's ground point moves with time.
  let _lockedBodies = {};
  let _lockedGroup = null;
  let _R = 0; // current horizon radius (px), set each sync

  // The locked line as drawn on the globe: { svg, paths, pts, dot, tag }, re-projected by follow().
  let _globeLine = null;

  // On the globe, the direction rays' layer and the mask that dims them under text.
  let _raysHost = null;
  let _rootRays = null;
  let _textMask = null; // { el, lit, names, plate }

  // Envelope cache, keyed by `lat_0.1|year`.
  let _envCache = { key: '', summer: null, winter: null };

  const SVG_NS = 'http://www.w3.org/2000/svg';

  // SVG path data for celestial body symbols — stroke-based line art, centered at (0,0).
  const PLANET_PATHS = {
    sun: 'M0,-5 A5,5 0 1,0 0,5 A5,5 0 1,0 0,-5' + ' M0,-1.5 A1.5,1.5 0 1,0 0,1.5 A1.5,1.5 0 1,0 0,-1.5',
    moon: 'M3.5,-4.2 A4.8,4.8 0 1,0 3.5,4.2 A4.2,4.2 0 1,1 3.5,-4.2 Z',
    mercury:
      'M-2.8,-5.5 C-2.8,-4.5 -1.5,-3.7 0,-3.7 C1.5,-3.7 2.8,-4.5 2.8,-5.5' +
      ' M0,-3.7 A2.8,2.8 0 1,0 0,1.9 A2.8,2.8 0 1,0 0,-3.7' +
      ' M0,1.9 V5.5 M-2.2,3.7 H2.2',
    venus: 'M0,-5 A2.8,2.8 0 1,0 0,0.6 A2.8,2.8 0 1,0 0,-5' + ' M0,0.6 V6 M-2.2,3.3 H2.2',
    mars:
      'M-0.5,-1.6 A2.8,2.8 0 1,0 -0.5,4 A2.8,2.8 0 1,0 -0.5,-1.6' +
      ' M1.5,-0.8 L5.5,-5.5 M5.5,-5.5 L2,-5.5 M5.5,-5.5 L5.5,-2',
    jupiter:
      'M-3.9,3.0 H3.9' +
      ' M-3.9,3.0 C-3.0,3.0 -2.1,2.4 -1.4,1.1 C-0.6,-0.2 -0.3,-1.2 -0.3,-2.8' +
      ' C-0.3,-3.7 -0.5,-4.2 -0.8,-4.6 C-1.5,-5.5 -2.7,-5.5 -3.4,-4.5' +
      ' C-3.8,-4.0 -3.9,-3.4 -3.9,-2.8' +
      ' M2.0,-5.3 V5.5',
    saturn:
      'M-2.9,-4.1 H0.6' +
      ' M-1.5,-5.5 V3.1' +
      ' M2.7,4.9 C2.4,5.2 2.0,5.5 1.7,5.5 C1.5,5.5 0.9,5.2 0.9,4.6' +
      ' C0.9,4.0 1.2,3.4 1.7,2.8 C2.4,2.2 2.9,1.0 2.9,-0.2' +
      ' C2.9,-1.4 2.4,-2.6 1.2,-2.6 C0.1,-2.6 -0.9,-1.9 -1.5,-0.7',
    uranus:
      'M0,-0.1 A2.8,2.8 0 1,0 0,5.5 A2.8,2.8 0 1,0 0,-0.1' +
      ' M0,1.7 A1.0,1.0 0 1,0 0,3.7 A1.0,1.0 0 1,0 0,1.7' +
      ' M0,-0.1 V-5.5' +
      ' M-2.8,-2.8 L0,-5.5 L2.8,-2.8',
    neptune:
      'M0,5.5 V-5.5' + ' M-2.2,2.4 H2.2' + ' M-2.8,-2.7 A2.8,2.8 0 0,0 2.8,-2.7' + ' M-2.8,-2.7 V-5.5 M2.8,-2.7 V-5.5',
  };

  const GLYPH_SCALE = 1.6;

  // Black casing stroke for body glyphs. MUST equal the ring's dark casing width in drawRings.
  const GLYPH_CASING_WIDTH = 4.4;

  // ---- Direction Line Tuning ----

  // Centre→body rays are casing-less dotted lines that start DIR_CENTER_GAP from the centre.
  const DIR_CENTER_GAP = 18; // px; clears the locked pin's star tips (12px)
  const DIR_DASH = '2.2 5';
  const DIR_WIDTH = 2.2;
  const DIR_OPACITY = 0.7;
  const DIR_HOVER_WIDTH = 2.6;
  const DIR_HOVER_OPACITY = 0.95;
  const GC_SAMPLES = 96;
  const DIR_DIM_FACTOR = 0.2; // opacity multiplier under a label
  const DIR_DROP_FACTOR = 0.12; // opacity multiplier over barbs and glyph icons
  const DIR_BRIDGE_MAX = 10; // px; a short stub between two muted runs fades too

  const AZ_EDGE_INSET = 64; // px from the screen edge to the azimuth tag
  const AZ_BAR_GAP = 16; // px the azimuth tag keeps above the bottom rail
  const AZ_PERP_OFFSET = 14; // px the tag hangs perpendicular to its line
  const GC_END_GAP = 6; // px the far-end label keeps inside a body terminal
  const GC_BODY_MARGIN = 10; // px the far-end label slides past a body glow
  const GC_BELOW_HORIZON_FACTOR = 0.5; // opacity multiplier when the body is below the horizon

  // Compass text labels that rays dim under, besides those label-collider knows.
  // Excludes the fx-pane hover name so a ray never dims under its own label.
  const COMPASS_TEXT_SEL =
    '.leaflet-observer-compass-cardinals-pane text, .leaflet-observer-compass-sun-pane text, ' +
    '.leaflet-observer-compass-moon-pane text, .leaflet-observer-compass-planet-pane text';

  // ---- Compass Configuration ----

  const HORIZON_RADIUS_PX_BASE = 40;
  const HORIZON_RADIUS_PX_MAX = 288;
  const HORIZON_ZOOM_BASE = 2;
  const HORIZON_ZOOM_MAX = 19;

  // Narrow-screen keep-out per side of the disc, where the W/E cardinals meet the sidebar
  // handles: handle (22) + widest glyph reach past the ring (~24, Latin "W") + gap (16).
  const HORIZON_RADIUS_EDGE_KEEPOUT = 62;

  const TRACE_STEP_HR = 0.25; // 15-min steps for day traces (96 pts/day)
  const POLAR_LAT = 66.5;
  const MOON_GLYPH_R = 8; // px; equals the sun glyph's outer radius (5 × 1.6)

  // Max disc radius, capped so half the viewport's short edge minus the keep-out still holds
  // the ring. The minimum (BASE) is never lowered.
  function horizonRadiusMaxPx() {
    if (!_map || !_map.getSize) return HORIZON_RADIUS_PX_MAX;
    const size = _map.getSize();
    const cap = Math.min(size.x, size.y) / 2 - HORIZON_RADIUS_EDGE_KEEPOUT;
    return Math.max(HORIZON_RADIUS_PX_BASE, Math.min(HORIZON_RADIUS_PX_MAX, cap));
  }

  function horizonRadiusPx(zoom) {
    const rMax = horizonRadiusMaxPx();
    if (zoom <= HORIZON_ZOOM_BASE) return HORIZON_RADIUS_PX_BASE;
    if (zoom >= HORIZON_ZOOM_MAX) return rMax;
    const t = (zoom - HORIZON_ZOOM_BASE) / (HORIZON_ZOOM_MAX - HORIZON_ZOOM_BASE);
    return HORIZON_RADIUS_PX_BASE + (rMax - HORIZON_RADIUS_PX_BASE) * t;
  }

  // ---- Placement on the Map and the Globe ----

  function _onGlobe() {
    return typeof Globe !== 'undefined' && Globe.isOn();
  }

  // Where the compass lies on screen: its centre in container px and the matrix [a, b, c, d] taking
  // its local x (east) and y (south) to the screen. `depth` ≤ 0 is the far side of the globe.
  function _pose() {
    const obs = window.currentObserverLatLng;
    if (_onGlobe()) return Globe.horizonPose(obs.lat, obs.lng);
    const c = _map.latLngToContainerPoint(L.latLng(obs.lat, obs.lng));
    return { x: c.x, y: c.y, m: [1, 0, 0, 1], depth: 1 };
  }

  // Screen image of a compass-local direction.
  function _screenDir(m, x, y) {
    return { x: m[0] * x + m[2] * y, y: m[1] * x + m[3] * y };
  }

  // The globe zooms continuously; its hidden flat map only holds the nearest whole zoom.
  function _currentRadiusPx() {
    const obs = window.currentObserverLatLng;
    return horizonRadiusPx(_onGlobe() ? Globe.mapZoomAt(obs.lat) : _map.getZoom());
  }

  // Transform of every compass root. The globe hosts the compass panes at its own origin, so there
  // it takes container px; between rebuilds the drawing scales to the radius the zoom calls for.
  function _rootTransform() {
    if (_onGlobe()) {
      const p = _pose();
      const k = _R ? _currentRadiusPx() / _R : 1;
      const m = p.m.map((v) => (v * k).toFixed(5));
      return 'matrix(' + m.join(' ') + ' ' + p.x.toFixed(2) + ' ' + p.y.toFixed(2) + ')';
    }
    const obs = window.currentObserverLatLng;
    const cp = _map.latLngToLayerPoint(L.latLng(obs.lat, obs.lng));
    return 'translate(' + cp.x.toFixed(1) + ',' + cp.y.toFixed(1) + ')';
  }

  // ---- Marker and Lifecycle ----

  // Unlocked pin: plumb bob anchored at its tip.
  function _makeUnlockedIcon() {
    return L.divIcon({
      className: 'observer-pin-icon',
      html:
        '<svg viewBox="-8 -7 16 24" width="24" height="36">' +
        '<g class="observer-pin-plumb">' +
        '<path d="M 0,14 L -5.42,2.57 A 6 6 0 1 1 5.42,2.57 Z"' +
        ' fill="#0e1014" opacity="0.55" transform="translate(0.5,0.7)"/>' +
        '<path d="M 0,14 L -5.42,2.57 A 6 6 0 1 1 5.42,2.57 Z"' +
        ' fill="var(--const-line)" stroke="var(--dark-casing)"' +
        ' stroke-width="0.5" stroke-linejoin="miter"/>' +
        '<circle cx="0" cy="0" r="3.0" fill="var(--bg-deep)" stroke="#cce0df" stroke-width="0.55"/>' +
        '<circle cx="0" cy="0" r="1.6" fill="#cce0df"/>' +
        '</g>' +
        '</svg>',
      iconSize: [24, 36],
      // Pin tip: SVG y=14 → (14+7)/24×36 = 31.5px from top.
      iconAnchor: [12, 32],
    });
  }

  // Locked pin: 4-point star with cardinal ticks, centre-anchored; 35 viewBox units scaled to 42px.
  function _makeLockedIcon() {
    return L.divIcon({
      className: 'observer-pin-icon',
      html:
        '<svg viewBox="-17.5 -17.5 35 35" width="42" height="42">' +
        // Star body with the centre circle punched out (evenodd) so the map shows through.
        '<path d="M 0,-10 L 2.4,-2.4 L 10,0 L 2.4,2.4 L 0,10 L -2.4,2.4 L -10,0 L -2.4,-2.4 Z' +
        ' M -2.1,0 A 2.1,2.1 0 1,0 2.1,0 A 2.1,2.1 0 1,0 -2.1,0 Z"' +
        ' fill="var(--compass-ring)" fill-rule="evenodd" stroke="none"/>' +
        '<path d="M 0,-6 L 0,-10 M 0,6 L 0,10 M -6,0 L -10,0 M 6,0 L 10,0"' +
        ' stroke="var(--compass-ring)" stroke-width="1.2" stroke-opacity="0.9" transform="rotate(45)"/>' +
        '</svg>',
      iconSize: [42, 42],
      iconAnchor: [21, 21],
    });
  }

  function _updateMarkerIcon() {
    if (!_marker) return;
    _marker.setIcon(_locked ? _makeLockedIcon() : _makeUnlockedIcon());
    _updateCardButton();
    _placeName();
  }

  // The lower right of the pin: beside the plumb bob's tip, or outside the locked star and the
  // compass-centre target around it.
  function _makeCardIcon() {
    return L.divIcon({
      className: 'pin-card-btn' + (_locked ? ' is-locked' : ''),
      html:
        '<button type="button"><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">' +
        '<path d="M 7,1.5 H 10.5 V 5 M 10.5,1.5 L 7,5 M 5,10.5 H 1.5 V 7 M 1.5,10.5 L 5,7"/></svg></button>',
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
  }

  // Draws the button afresh for the pin's present place and form, or takes it away.
  function _updateCardButton() {
    if (_cardBtn) _map.removeLayer(_cardBtn);
    _cardBtn = null;
    if (!_marker || !_openCard) return;
    _cardBtn = L.marker(_marker.getLatLng(), {
      icon: _makeCardIcon(),
      interactive: false,
      keyboard: false,
      pane: 'observer-card',
    }).addTo(_map);

    // The map would take a click or double click here for a new place.
    const btn = _cardBtn.getElement().firstElementChild;
    L.DomEvent.disableClickPropagation(btn);
    btn.addEventListener('click', () => {
      btn.blur(); // takes its tooltip down before the button goes
      if (_openCard) _openCard();
    });
    _labelCardButton();
    if (_onGlobe()) L.DomUtil.setPosition(_cardBtn.getElement(), L.point(_pose().x, _pose().y));
  }

  function _labelCardButton() {
    if (!_cardBtn) return;
    const btn = _cardBtn.getElement().firstElementChild;
    btn.setAttribute('aria-label', _t('popup.open'));
    btn.setAttribute('data-tip', _t('popup.open'));
  }

  // Shows the card button, which calls `open`; null hides it.
  function offerCard(open) {
    // Drawing the button adds a map layer, whose event leads back here with nothing changed.
    if (open === _openCard) return;
    _openCard = open;
    _updateCardButton();
  }

  // Writes the name of the place over the pin; an empty one takes it away.
  function showName(text) {
    _name = text || '';
    _updateNameTag();
  }

  function _updateNameTag() {
    if (_nameTag) _map.removeLayer(_nameTag);
    _nameTag = null;
    if (!_marker || !_name) return;
    _nameTag = L.marker(_marker.getLatLng(), {
      icon: L.divIcon({ className: 'pin-name', html: '<span></span>', iconSize: [0, 0], iconAnchor: [0, 0] }),
      interactive: false,
      keyboard: false,
      pane: 'observer-card',
    }).addTo(_map);
    const span = _nameTag.getElement().firstElementChild;
    span.textContent = _name;
    _nameHalf = span.offsetWidth / 2;
    _placeName();
  }

  // Over the pin's head, or over the compass and its north letter. Near an edge of the window the
  // name moves inwards to stand whole, and goes out of view with its pin.
  const NAME_EDGE = 8;

  function _placeName() {
    if (!_nameTag || !window.currentObserverLatLng) return;
    const p = _pose();
    if (_onGlobe()) L.DomUtil.setPosition(_nameTag.getElement(), L.point(p.x, p.y));
    const box = footprint();
    if (!box) return;
    const room = _nameHalf + NAME_EDGE;
    const x = Math.max(room, Math.min(_map.getSize().x - room, p.x));
    const dx = Math.max(-_nameHalf, Math.min(_nameHalf, x - p.x)) - _nameHalf;
    _nameTag.getElement().firstElementChild.style.transform =
      'translate(' + dx.toFixed(1) + 'px,' + (box.y - p.y - 2).toFixed(1) + 'px) translateY(-100%)';
  }

  // Move or create the observer marker and update the global latlng.
  function place(lat, lng) {
    // Snap to the world copy nearest the view. The map spans -200°…+520°, so a raw lng
    // (geolocation, place search, permalink obs= in [-180,180)) can sit a wrap away and
    // render the marker and compass off-screen.
    if (_map) {
      const viewLng = _map.getCenter().lng;
      lng += 360 * Math.round((viewLng - lng) / 360);
    }

    // Relocating invalidates locked great-circle lines and pinned azimuth lines, which are
    // anchored to the old point. A double-click relocates and locks, so this also releases.
    _clearLockedLines();
    _pinnedBodyIds.clear();
    if (_marker) {
      _marker.setLatLng([lat, lng]);
      if (_cardBtn) _cardBtn.setLatLng([lat, lng]);
      if (_nameTag) _nameTag.setLatLng([lat, lng]);
    } else {
      // bubblingMouseEvents: false keeps the click from reaching the map's click handler,
      // which would pick an offset latlng from the icon hit area and jump the observer.
      _marker = L.marker([lat, lng], {
        icon: _makeUnlockedIcon(),
        keyboard: false,
        bubblingMouseEvents: false,
        // Bottom of the compass stack (z=943) so rays and glyphs layer over it. The pane name
        // MUST NOT contain "compass": the zoom-anim visibility rule hides such panes.
        pane: 'observer-pin',
      }).addTo(_map);

      // Clicking the pin (when unlocked) re-centers the compass on it.
      _marker.on('click', function (ev) {
        if (ev.originalEvent) {
          ev.originalEvent.stopPropagation();
          ev.originalEvent.preventDefault();
        }
        L.DomEvent.stopPropagation(ev);
        if (!_locked) {
          const ll = _marker.getLatLng();
          place(ll.lat, ll.lng);
        }
      });
    }

    window.currentObserverLatLng = { lat, lng };
    _placeName();
    _syncHome();
    if (typeof TimeState !== 'undefined') TimeState.setTime(TimeState.current);
    if (typeof Sidebar !== 'undefined' && Sidebar.updateHandleVisibility) Sidebar.updateHandleVisibility();

    if (typeof _onPlace === 'function') _onPlace(lat, lng);
  }

  function clear() {
    if (_marker) {
      _map.removeLayer(_marker);
      _marker = null;
    }
    offerCard(null);
    showName('');
    _locked = false;
    window.currentObserverLatLng = null;
    _syncHome();
    if (typeof TimeState !== 'undefined') TimeState.setTime(TimeState.current);
    _compassClear();
    if (typeof AppState !== 'undefined') AppState.touch();
    if (typeof Sidebar !== 'undefined' && Sidebar.updateHandleVisibility) Sidebar.updateHandleVisibility();
  }

  function lock() {
    _locked = true;
    _updateMarkerIcon();
    if (typeof Sidebar !== 'undefined' && Sidebar.updateHandleVisibility) Sidebar.updateHandleVisibility();
  }

  function unlock() {
    _locked = false;
    _updateMarkerIcon();
    if (typeof Sidebar !== 'undefined' && Sidebar.updateHandleVisibility) Sidebar.updateHandleVisibility();
  }

  function isLocked() {
    return _locked;
  }

  // Lock the observer at its current point and reveal the compass, as a double-click does.
  function lockAndShowCompass() {
    _locked = true;
    _updateMarkerIcon();
    _compassShow();
    if (typeof AppState !== 'undefined') AppState.touch();
  }

  // Toggle the observer lock and open or hide the compass to match. Shared by the
  // right-click menu and the compass-centre hit-target.
  function _toggleLock() {
    _locked = !_locked;
    _updateMarkerIcon();
    if (_locked) _compassShow();
    else _compassHide();
    if (typeof AppState !== 'undefined') AppState.touch();
  }

  // Context-menu items for the observer marker: lock/unlock, remove, and clear-direction-lines
  // when any exist. Shared by the map right-click near the pin and the compass-centre hit-target.
  function _markerMenuItems() {
    const items = [
      {
        label: _locked ? _t('map.context.unlock_marker') : _t('map.context.lock_marker'),
        onClick: _toggleLock,
      },
      { label: _t('map.context.remove_marker'), onClick: clear },
    ];
    if (Object.keys(_lockedBodies).length || _pinnedBodyIds.size) {
      items.push({
        label: _t('map.context.clear_direction_lines'),
        onClick: () => {
          _clearLockedLines();
          _pinnedBodyIds.clear();
          _renderPins();
        },
      });
    }
    return items;
  }

  // Opens the marker menu when container point `pt` is near the pin; false when it is not.
  function menuAt(pt) {
    if (!_marker || !window.currentObserverLatLng) return false;
    const p = _pose();
    if (p.depth <= 0 || Math.hypot(p.x - pt.x, p.y - pt.y) > 40) return false;
    if (typeof window.showCtxMenu === 'function') window.showCtxMenu(pt, _markerMenuItems());
    return true;
  }

  function init(map, opts) {
    if (_map) return;
    _map = map;
    _onPlace = (opts && opts.onPlace) || null;

    // Compass panes, bottom→top: observer-pin 943, ring 944, rays and traces 945, cardinals 946,
    // glyph tiers planet 947 < moon 948 < sun 949, fx 950 (hover name + hit-targets).
    // Every SVG pane is pointer-transparent; hit-targets re-enable events.
    [
      ['observer-compass', 944],
      ['observer-compass-lines', 945],
      ['observer-compass-cardinals', 946],
      ['observer-compass-planet', 947],
      ['observer-compass-moon', 948],
      ['observer-compass-sun', 949],
      ['observer-compass-fx', 950],
    ].forEach(([name, z]) => {
      if (!map.getPane(name)) {
        map.createPane(name);
        map.getPane(name).style.zIndex = String(z);
        map.getPane(name).style.pointerEvents = 'none';
      }
    });

    // Separate pane so Leaflet animates the marker natively during zoom. It keeps default
    // pointer events so the pin stays clickable.
    if (!map.getPane('observer-pin')) {
      map.createPane('observer-pin');
      map.getPane('observer-pin').style.zIndex = '943';
    }

    // Above the compass hit-targets, so a ray under the card button does not take its click. Like
    // the pin's pane, the name must not contain "compass".
    if (!map.getPane('observer-card')) {
      map.createPane('observer-card');
      map.getPane('observer-card').style.zIndex = '951';
    }
    if (typeof I18n !== 'undefined' && I18n.subscribe) I18n.subscribe(_labelCardButton);

    // Locked great-circle lines sit in the reference-line band (z=627: above the twilight
    // mask 612, meteor labels 626 and coordinate grids; below eclipse curves 629).
    if (!map.getPane('observer-greatcircle')) {
      map.createPane('observer-greatcircle');
      map.getPane('observer-greatcircle').style.zIndex = '627';
      map.getPane('observer-greatcircle').style.pointerEvents = 'none';
    }
    _lockedGroup = L.layerGroup().addTo(map);

    // Single click places the observer unless locked. When _skyClickConsumed is set, skip
    // placement and set window._observerSkipped so map.js skips its sidebar update too.
    map.on('click', (e) => {
      if (_locked) return;
      Promise.resolve().then(() => {
        if (window._skyClickConsumed) {
          window._skyClickConsumed = false;
          window._observerSkipped = true;
          setTimeout(() => {
            window._observerSkipped = false;
          }, 400);
          _skipNextDblClick = true;
          setTimeout(() => {
            _skipNextDblClick = false;
          }, 400);
          return;
        }
        window._observerSkipped = false;
        place(e.latlng.lat, e.latlng.lng);
      });
    });

    map.on('dblclick', (e) => {
      if (_skipNextDblClick) {
        _skipNextDblClick = false;
        return;
      }
      place(e.latlng.lat, e.latlng.lng);
      _locked = true;
      _updateMarkerIcon();
      _compassShow();
    });

    map.on('contextmenu', (e) => {
      if (menuAt(map.latLngToContainerPoint(e.latlng))) L.DomEvent.preventDefault(e.originalEvent);
    });

    // Global alias of place() for callers outside this file.
    window.enterLocationMode = place;

    _compassInit(map);

    // Register here, not at module load: observer.js loads before state.js, so a
    // top-level call would silently no-op with AppState undefined and c=1 links could not restore
    // the compass.
    if (typeof AppState !== 'undefined') {
      AppState.registerParam('c', {
        get: () => (isLocked() ? '1' : null),
        set: (v) => {
          if (v === '1') lockAndShowCompass();
        },
      });
    }
  }

  // ---- Compass Renderer Helpers ----

  function fmtTime(d) {
    if (!d || isNaN(d.getTime())) return '—';
    return TimeState.formatTime(d, false);
  }

  function isLayerOn(layerId) {
    const btn = document.querySelector('.layer-btn[data-layer="' + layerId + '"]');
    return btn && btn.getAttribute('aria-pressed') === 'true';
  }

  // Azimuthal equidistant projection: radius is linear in zenith distance, so
  // equal altitude steps are equal ring spacings all the way to the horizon.
  // Returns {x, y} relative to compass center (0,0).
  function projectAltAz(azDeg, altDeg) {
    const r = (1 - Math.max(0, Math.min(90, altDeg)) / 90) * _R;
    const az = (azDeg * Math.PI) / 180;
    return { x: Math.sin(az) * r, y: -Math.cos(az) * r };
  }

  // Smallest absolute angular separation between two azimuths, in degrees.
  function azSeparation(a, b) {
    let d = Math.abs(a - b) % 360;
    if (d > 180) d = 360 - d;
    return d;
  }

  // ---- SVG DOM Helpers ----

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) Object.keys(attrs).forEach((k) => el.setAttribute(k, attrs[k]));
    return el;
  }

  function pointsToD(pts) {
    if (!pts.length) return '';
    return 'M' + pts.map((p) => p.x.toFixed(1) + ',' + p.y.toFixed(1)).join('L');
  }

  // ---- Trace Gradient Helpers ----

  function _clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
  }

  function _hexToRgb(h) {
    h = (h || '').trim().replace('#', '');
    if (h.length === 3)
      h = h
        .split('')
        .map((c) => c + c)
        .join('');
    return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0];
  }

  function _resolveVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  // sRGB mix — matches an SVG linearGradient's default interpolation.
  function _mixColor(hexA, hexB, t) {
    const a = _hexToRgb(hexA),
      b = _hexToRgb(hexB);
    t = _clamp01(t);
    const m = (i) => Math.round(a[i] + (b[i] - a[i]) * t);
    return 'rgb(' + m(0) + ',' + m(1) + ',' + m(2) + ')';
  }

  // Fraction of `pt` along the rise→set chord (0 at rise rim, 1 at set rim).
  function _chordFrac(grad, pt) {
    const vx = grad.setRim.x - grad.riseRim.x,
      vy = grad.setRim.y - grad.riseRim.y;
    const len2 = vx * vx + vy * vy;
    if (!len2) return 0;
    return _clamp01(((pt.x - grad.riseRim.x) * vx + (pt.y - grad.riseRim.y) * vy) / len2);
  }

  function _gradColorAt(grad, pt) {
    return _mixColor(grad.cRise, grad.cSet, _chordFrac(grad, pt));
  }

  // Append a userSpaceOnUse rise→set linear gradient to `g`; return its url(#id).
  // Endpoints come from the trace's own rim points (segs[0][0] → last seg's last point).
  function addTraceGradient(g, id, segs, cRise, cSet) {
    if (!segs.length) return null;
    const riseRim = segs[0][0];
    const lastSeg = segs[segs.length - 1];
    const setRim = lastSeg[lastSeg.length - 1];
    const lg = svgEl('linearGradient', {
      id: id,
      gradientUnits: 'userSpaceOnUse',
      x1: riseRim.x.toFixed(1),
      y1: riseRim.y.toFixed(1),
      x2: setRim.x.toFixed(1),
      y2: setRim.y.toFixed(1),
    });
    lg.appendChild(svgEl('stop', { offset: '0', 'stop-color': cRise }));
    lg.appendChild(svgEl('stop', { offset: '1', 'stop-color': cSet }));
    g.appendChild(lg);
    return { url: 'url(#' + id + ')', riseRim, setRim, cRise, cSet };
  }

  // ---- Astronomy Engine Wrappers ----

  function aeObserver(obs) {
    return new Astronomy.Observer(obs.lat, obs.lng, 0);
  }

  function bodyAzAlt(body, date, aeObs) {
    const equ = Astronomy.Equator(body, date, aeObs, true, true);
    const hor = Astronomy.Horizon(date, aeObs, equ.ra, equ.dec, 'normal');
    return { az: hor.azimuth, alt: hor.altitude };
  }

  // Like bodyAzAlt but also returns the apparent RA (deg) and Dec.
  function bodyRaDecAzAlt(body, date, aeObs) {
    const equ = Astronomy.Equator(body, date, aeObs, true, true);
    const hor = Astronomy.Horizon(date, aeObs, equ.ra, equ.dec, 'normal');
    return { raDeg: equ.ra * 15, dec: equ.dec, az: hor.azimuth, alt: hor.altitude };
  }

  // Localized display name for a body id via the shared `planet.*` namespace
  // (covers the sun, moon and every planet). Falls back to Planets.CONFIGS, then
  // the id, when a translation is missing.
  function bodyName(id) {
    const key = 'planet.' + id;
    const tr = _t(key);
    if (tr && tr !== key) return tr;
    if (typeof Planets !== 'undefined' && Planets.CONFIGS) {
      const c = Planets.CONFIGS.find((c) => c.id === id);
      if (c && c.name) return c.name;
    }
    return id;
  }

  function searchRiseSet(body, aeObs, direction, startDate, limitDays) {
    try {
      const r = Astronomy.SearchRiseSet(body, aeObs, direction, startDate, limitDays);
      return r ? r : null;
    } catch (_) {
      return null;
    }
  }

  // ---- Sampling ----

  function observerMidnightMs(obs, date) {
    const lngOffsetMs = (obs.lng / 15) * 3600000;
    const localMs = date.getTime() + lngOffsetMs;
    return Math.floor(localMs / 86400000) * 86400000 - lngOffsetMs;
  }

  // Sample a body's (az, alt) at TRACE_STEP_HR intervals across [00:00, 24:00]
  // local day. Returns [{az, alt, time}, ...].
  function sampleBodyPath(body, obs, date) {
    const aeObs = aeObserver(obs);
    const dayStartMs = observerMidnightMs(obs, date);
    const out = [];
    const stepMs = TRACE_STEP_HR * 3600000;
    for (let ms = 0; ms <= 24 * 3600000; ms += stepMs) {
      const t = new Date(dayStartMs + ms);
      const p = bodyAzAlt(body, t, aeObs);
      out.push({ az: p.az, alt: p.alt, time: t });
    }
    return out;
  }

  // Sample a body's (az, alt) over an arbitrary [startMs, endMs] window at
  // TRACE_STEP_HR intervals (plus an exact endpoint at endMs). The moon arc may cross local
  // midnight.
  function sampleBodyRange(body, obs, startMs, endMs) {
    const aeObs = aeObserver(obs);
    const stepMs = TRACE_STEP_HR * 3600000;
    const out = [];
    let ms = startMs;
    for (; ms <= endMs; ms += stepMs) {
      const t = new Date(ms);
      const p = bodyAzAlt(body, t, aeObs);
      out.push({ az: p.az, alt: p.alt, time: t });
    }

    // Ensure the exact end instant is represented (rise/set endpoint).
    if (!out.length || out[out.length - 1].time.getTime() < endMs) {
      const t = new Date(endMs);
      const p = bodyAzAlt(body, t, aeObs);
      out.push({ az: p.az, alt: p.alt, time: t });
    }
    return out;
  }

  // Moon arc to display: the above-horizon arc the moon is in, or the next one once it rises.
  // Returns { mRise, mSet, segs }: SearchRiseSet results (or null) and drawTrace-ready arrays.
  function computeMoonArc(obs, date, aeObs) {
    const Moon = Astronomy.Body.Moon;

    // Decide up/down from rise/set event order, never centre altitude: SearchRiseSet uses the
    // upper limb at −0.833°, so a centre check disagrees while the limb is up but the centre
    // is still below zero.
    const lastRise = searchRiseSet(Moon, aeObs, +1, date, -2);
    const lastSet = searchRiseSet(Moon, aeObs, -1, date, -2);
    const up = !!lastRise && (!lastSet || lastRise.date > lastSet.date);

    let mRise, mSet;
    if (up) {
      // Up now: last rise already found above; search forward for the next set.
      mRise = lastRise;
      mSet = searchRiseSet(Moon, aeObs, -1, date, 2);
    } else {
      // Down now: show the next arc — next rise, then its following set.
      mRise = searchRiseSet(Moon, aeObs, +1, date, 2);
      mSet = mRise ? searchRiseSet(Moon, aeObs, -1, mRise.date, 2) : null;
    }

    // Arc window: event instants when available, else ±12h around now so circumpolar and
    // never-rising cases keep whatever is above the horizon (aboveHorizonSegments clips it).
    const anchor = up || !mRise ? date : mRise.date;
    const startMs = mRise ? mRise.date.getTime() : anchor.getTime() - 12 * 3600000;
    const endMs = mSet ? mSet.date.getTime() : anchor.getTime() + 12 * 3600000;
    const samples = sampleBodyRange(Moon, obs, startMs, endMs);
    return { mRise, mSet, segs: aboveHorizonSegments(samples) };
  }

  // Split samples into contiguous above-horizon segments, each with endpoint
  // forcing (prepend/append alt=0 rim point at the rise/set azimuth).
  function aboveHorizonSegments(samples) {
    const segs = [];
    let cur = [];
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].alt > 0) {
        cur.push(samples[i]);
      } else if (cur.length) {
        segs.push(cur);
        cur = [];
      }
    }
    if (cur.length) segs.push(cur);

    return segs.map((seg) => {
      const pts = [];

      // Rim start: interpolate to alt=0 before the first above-horizon sample.
      const first = seg[0];
      const idx0 = samples.indexOf(first);
      if (idx0 > 0) {
        const prev = samples[idx0 - 1];
        const frac = -prev.alt / (first.alt - prev.alt);
        const rimAz = prev.az + frac * (((first.az - prev.az + 540) % 360) - 180);
        pts.push({ x: projectAltAz(rimAz, 0).x, y: projectAltAz(rimAz, 0).y });
      } else {
        pts.push(projectAltAz(first.az, 0));
      }

      seg.forEach((s) => pts.push(projectAltAz(s.az, s.alt)));

      // Rim end: interpolate to alt=0 after the last above-horizon sample.
      const last = seg[seg.length - 1];
      const idxN = samples.indexOf(last);
      if (idxN < samples.length - 1) {
        const next = samples[idxN + 1];
        const frac = last.alt / (last.alt - next.alt);
        const rimAz = last.az + frac * (((next.az - last.az + 540) % 360) - 180);
        pts.push({ x: projectAltAz(rimAz, 0).x, y: projectAltAz(rimAz, 0).y });
      } else {
        pts.push(projectAltAz(last.az, 0));
      }
      return pts;
    });
  }

  // ---- Drawing Functions ----

  function drawRings(g, R) {
    g.appendChild(
      svgEl('circle', {
        r: R,
        fill: 'none',
        stroke: 'var(--dark-casing)',
        'stroke-width': 4.4,
        'stroke-opacity': 0.55,
      })
    );

    g.appendChild(
      svgEl('circle', {
        r: R,
        fill: 'none',
        stroke: 'var(--compass-ring)',
        'stroke-width': 2.0,
        'stroke-opacity': 0.85,
      })
    );
  }

  function drawTicks(g, R) {
    for (let az = 0; az < 360; az += 5) {
      let r1, r2, sw, so, color;
      if (az % 30 === 0) {
        r1 = R;
        r2 = R - 18;
        sw = 1.7;
        so = 0.95;
        color = 'var(--fg-primary)';
      } else if (az % 15 === 0) {
        r1 = R;
        r2 = R - 13;
        sw = 1.2;
        so = 0.75;
        color = 'var(--compass-ring)';
      } else {
        r1 = R;
        r2 = R - 9;
        sw = 0.9;
        so = 0.45;
        color = 'var(--fg-muted)';
      }
      const rad = (az * Math.PI) / 180;
      const sin = Math.sin(rad),
        cos = Math.cos(rad);
      g.appendChild(
        svgEl('line', {
          x1: (sin * r1).toFixed(1),
          y1: (-cos * r1).toFixed(1),
          x2: (sin * r2).toFixed(1),
          y2: (-cos * r2).toFixed(1),
          stroke: color,
          'stroke-width': sw,
          'stroke-opacity': so,
        })
      );
    }
  }

  function drawCardinals(g, R, rimAzimuths) {
    // GAP: px from ring edge to nearest character edge, equal for all four.
    // CAP: approximate cap height of the 14px serif label (offsets S downward).
    const GAP = 8,
      CAP = 10;
    const dirs = [
      {
        az: 0,
        key: 'n',
        label: _t('rays.cardinal.n'),
        fill: 'var(--compass-cardinal-n)',
        dx: 0,
        dy: -(R + GAP),
        anchor: 'middle',
      }, // bottom of N = GAP above ring
      {
        az: 90,
        key: 'e',
        label: _t('rays.cardinal.e'),
        fill: 'var(--compass-cardinal)',
        dx: R + GAP,
        dy: CAP / 2,
        anchor: 'start',
      }, // left of E = GAP from ring
      {
        az: 180,
        key: 's',
        label: _t('rays.cardinal.s'),
        fill: 'var(--compass-cardinal)',
        dx: 0,
        dy: R + GAP + CAP,
        anchor: 'middle',
      }, // top of S = GAP below ring
      {
        az: 270,
        key: 'w',
        label: _t('rays.cardinal.w'),
        fill: 'var(--compass-cardinal)',
        dx: -(R + GAP),
        dy: CAP / 2,
        anchor: 'end',
      }, // right of W = GAP from ring
    ];
    return dirs.map((d) => {
      const txt = svgEl('text', {
        x: d.dx,
        y: d.dy,
        fill: d.fill,
        'fill-opacity': 1.0,
        'text-anchor': d.anchor,
        'font-family': 'var(--font-ui)',
        'font-size': '14px',
        'letter-spacing': '0.22em',
      });
      txt.textContent = d.label;
      g.appendChild(txt);
      return { az: d.az, key: d.key, label: d.label, fill: d.fill, el: txt };
    });
  }

  function drawTrace(g, segments, cssColor, width, casingWidth, dashArray) {
    segments.forEach((pts) => {
      const d = pointsToD(pts);
      if (!d) return;

      g.appendChild(
        svgEl('path', {
          d: d,
          fill: 'none',
          stroke: 'var(--dark-casing)',
          'stroke-width': casingWidth,
          'stroke-opacity': 0.55,
          'stroke-linecap': 'round',
        })
      );

      const attrs = {
        d: d,
        fill: 'none',
        stroke: cssColor,
        'stroke-width': width,
        'stroke-linecap': 'round',
      };
      if (dashArray) attrs['stroke-dasharray'] = dashArray;
      g.appendChild(svgEl('path', attrs));
    });
  }

  // Whether `now` lies inside a rise→set arc. Returns null when either endpoint
  // is missing (polar day/night, circumpolar) so the caller falls back to a plain
  // altitude test. Handles a set instant that precedes rise (arc wraps midnight).
  function inRiseSetWindow(now, riseDate, setDate) {
    if (!riseDate || !setDate) return null;
    const t = now.getTime(),
      r = riseDate.getTime(),
      s = setDate.getTime();
    return r <= s ? t >= r && t <= s : t >= r || t <= s;
  }

  // Unit vector + centre-gap start point for a ray toward `pt`.
  function _rayGeom(pt) {
    const len = Math.hypot(pt.x, pt.y) || 1;
    const ux = pt.x / len,
      uy = pt.y / len;
    return { ux, uy, len, sx: ux * DIR_CENTER_GAP, sy: uy * DIR_CENTER_GAP };
  }

  // forceShow true/false gates the glyph on the labelled rise/set arc, so it appears when the rim
  // rise/set fires; null falls back to alt > 0. The ray goes into `gRay` (below every glyph and
  // label), the glyph into `gGlyph` (its sun/moon tier pane).
  function drawDirectionLine(
    gRay,
    gGlyph,
    body,
    date,
    aeObs,
    cssColor,
    cssOpacity,
    glyphId,
    forceShow,
    grad,
    barbQuads
  ) {
    const p = bodyRaDecAzAlt(body, date, aeObs);
    const show = forceShow == null ? p.alt > 0 : forceShow;
    if (!show) return;
    const pt = projectAltAz(p.az, p.alt);

    // With a trace gradient, line and glyph take the colour at the body's position on its arc.
    const tint = grad ? _gradColorAt(grad, pt) : cssColor;

    const ray = _rayGeom(pt);

    // Dim under labels (pad 0, so a ray grazing a glyph is not faded); fade harder under a rim
    // barb or a body icon.
    _drawDimmedRay(
      gRay,
      ray.sx,
      ray.sy,
      pt.x,
      pt.y,
      {
        stroke: tint,
        'stroke-width': DIR_WIDTH,
        'stroke-opacity': DIR_OPACITY,
        'stroke-dasharray': DIR_DASH,
        'stroke-linecap': 'round',
      },
      _rayTextQuads(),
      barbQuads.concat(_glyphQuads())
    );

    // Record the body for hover emphasis and click-to-pin.
    _bodyPositions[glyphId] = {
      x: pt.x,
      y: pt.y,
      az: p.az,
      alt: p.alt,
      raDeg: p.raDeg,
      dec: p.dec,
      tint: tint,
      name: bodyName(glyphId),
      glyphId: glyphId,
      body: body,
    };
    if (glyphId === 'moon') {
      // Phase-aware disc, lit limb pointing toward the sun's position on the disc.
      const sunP = bodyAzAlt(Astronomy.Body.Sun, date, aeObs);
      const sunPt = projectAltAz(sunP.az, Math.max(0, sunP.alt));
      drawMoonPhaseGlyph(gGlyph, pt.x, pt.y, MOON_GLYPH_R, date, sunPt, tint);
      return;
    }
    const pathD = glyphId && PLANET_PATHS[glyphId];
    if (pathD) {
      // Sun: casing opacity pinned to 0.55 like the moon disc, plus a bright edge ring like the
      // moon's outline.
      const isSun = glyphId === 'sun';
      drawPlanetGlyph(gGlyph, pathD, pt.x, pt.y, tint, 0.95, null, true, isSun ? 0.55 : null);
      if (isSun) {
        gGlyph.appendChild(
          svgEl('circle', {
            cx: pt.x.toFixed(1),
            cy: pt.y.toFixed(1),
            r: (5 * GLYPH_SCALE).toFixed(2), // sun disc radius = MOON_GLYPH_R
            fill: 'none',
            stroke: tint,
            'stroke-width': 0.8,
            'stroke-opacity': 1.0,
          })
        );
      }
    } else {
      gGlyph.appendChild(
        svgEl('circle', {
          cx: pt.x.toFixed(1),
          cy: pt.y.toFixed(1),
          r: 4.8,
          fill: tint,
          'fill-opacity': 0.95,
        })
      );
    }
  }

  // Moon disc: dark floor plus a lit lens whose width follows the illuminated fraction and whose
  // limb points toward `sunPt` (the sun on the compass disc). Near new moon the lens vanishes,
  // so a faint halo and the disc outline keep the position legible.
  function drawMoonPhaseGlyph(parent, x, y, r, date, sunPt, tint) {
    const moonCol = tint || 'var(--moon-trace)';
    const illum = Astronomy.Illumination(Astronomy.Body.Moon, date);
    const i = (illum.phase_angle * Math.PI) / 180; // 0 = full, π = new
    const frac = illum.phase_fraction; // illuminated fraction 0..1
    const b = r * Math.cos(i),
      absB = Math.abs(b);
    const sweep = b >= 0 ? 1 : 0; // 1 gibbous (lit > 50%), 0 crescent
    const dx = sunPt.x - x,
      dy = sunPt.y - y;
    const limbDeg = dx === 0 && dy === 0 ? 0 : (Math.atan2(dy, dx) * 180) / Math.PI;
    const litPath =
      'M0,' +
      (-r).toFixed(2) +
      ' A' +
      r.toFixed(2) +
      ',' +
      r.toFixed(2) +
      ' 0 0 1 0,' +
      r.toFixed(2) +
      ' A' +
      absB.toFixed(2) +
      ',' +
      r.toFixed(2) +
      ' 0 0 ' +
      sweep +
      ' 0,' +
      (-r).toFixed(2) +
      ' Z';

    const g = svgEl('g', { transform: 'translate(' + x.toFixed(1) + ',' + y.toFixed(1) + ')' });

    // Faint halo keeps the disc from vanishing into the dark casing.
    g.appendChild(
      svgEl('circle', {
        r: (r + 0.6).toFixed(2),
        fill: moonCol,
        'fill-opacity': 0.06,
      })
    );

    g.appendChild(
      svgEl('circle', {
        r: r.toFixed(2),
        fill: 'var(--dark-casing)',
        'fill-opacity': 0.5,
      })
    );

    // Wide casing stroke below the lit lens; only its outer edge stays visible.
    g.appendChild(
      svgEl('circle', {
        r: r.toFixed(2),
        fill: 'none',
        stroke: 'var(--dark-casing)',
        'stroke-width': GLYPH_CASING_WIDTH,
        'stroke-opacity': 0.55,
      })
    );

    g.appendChild(
      svgEl('circle', {
        r: r.toFixed(2),
        fill: 'none',
        stroke: moonCol,
        'stroke-width': 0.8,
        'stroke-opacity': 1.0,
      })
    );

    g.appendChild(
      svgEl('path', {
        d: litPath,
        transform: 'rotate(' + limbDeg.toFixed(1) + ')',
        fill: moonCol,
        'fill-opacity': 0.95,
      })
    );
    parent.appendChild(g);
  }

  function drawPlanetGlyph(parent, pathD, x, y, color, opacity, scale, filled, casingOpacity) {
    const s = scale || GLYPH_SCALE;

    // Casing opacity scales with the glyph so dim planets get a dim casing; callers can pin it
    // (the sun passes 0.55 to match the moon disc).
    const co = (casingOpacity != null ? casingOpacity : 0.55 * opacity).toFixed(2);
    const tx = 'translate(' + x.toFixed(1) + ',' + y.toFixed(1) + ') scale(' + s + ')';
    if (filled) {
      parent.appendChild(
        svgEl('path', {
          d: pathD,
          fill: 'var(--dark-casing)',
          'fill-opacity': co,
          stroke: 'var(--dark-casing)',
          'stroke-width': (GLYPH_CASING_WIDTH / s).toFixed(2),
          'stroke-opacity': co,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          transform: tx,
        })
      );
      parent.appendChild(
        svgEl('path', {
          d: pathD,
          fill: color,
          'fill-opacity': opacity,
          stroke: 'none',
          transform: tx,
        })
      );
    } else {
      parent.appendChild(
        svgEl('path', {
          d: pathD,
          fill: 'none',
          stroke: 'var(--dark-casing)',
          'stroke-width': (GLYPH_CASING_WIDTH / s).toFixed(2),
          'stroke-opacity': (0.55 * opacity).toFixed(2),
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          transform: tx,
        })
      );
      parent.appendChild(
        svgEl('path', {
          d: pathD,
          fill: 'none',
          stroke: color,
          'stroke-width': (1.5 / s).toFixed(2),
          'stroke-opacity': opacity,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          transform: tx,
        })
      );
    }
  }

  function drawPlanetSymbols(g, R, date, aeObs) {
    if (typeof Planets === 'undefined' || !Planets.CONFIGS) return;
    if (!isLayerOn('planets')) return;

    // Hidden at zoom ≤ 6, where the disc is small and planet symbols crowd the rim. Sun and moon
    // stay.
    if (_map && _map.getZoom() <= 6) return;
    Planets.CONFIGS.forEach((cfg) => {
      if (cfg.id === 'moon' || cfg.id === 'sun') return;
      const pathD = PLANET_PATHS[cfg.id];
      if (!pathD) return;
      const p = bodyRaDecAzAlt(cfg.body, date, aeObs);
      if (p.alt <= 0) return;
      const pt = projectAltAz(p.az, p.alt);
      _bodyPositions[cfg.id] = {
        x: pt.x,
        y: pt.y,
        az: p.az,
        alt: p.alt,
        raDeg: p.raDeg,
        dec: p.dec,
        tint: 'var(--compass-planet)',
        name: cfg.name,
        glyphId: cfg.id,
        body: cfg.body,
      };

      // The group lets _refreshPlanetGlyphs toggle opacity without a redraw.
      const active = _hoveredBodyId === cfg.id || _pinnedBodyIds.has(cfg.id);
      const wrap = svgEl('g', { 'data-glyph-id': cfg.id });
      wrap.setAttribute('opacity', active ? '1' : '0.45');
      g.appendChild(wrap);

      // Base ratios (casing 0.55, stroke 1.0); the group opacity applies the dimming.
      drawPlanetGlyph(wrap, pathD, pt.x, pt.y, 'var(--compass-planet)', 1.0, undefined, undefined, 0.55);
    });
  }

  // Distance (compass-local px) from the centre to the viewport edge along unit direction (ux, uy).
  // topInset / botInset (default 0) pull the top / bottom edge inward so the azimuth tag clears
  // the top control strip and bottom time rail; the ray itself uses the true edge.
  function _edgeDistance(ux, uy, topInset, botInset) {
    if (!_map || !window.currentObserverLatLng) return _R * 3;
    const c = _pose();
    const d = _screenDir(c.m, ux, uy);
    const size = _map.getSize();
    const top = topInset || 0,
      bot = botInset || 0;
    let t = Infinity;
    if (d.x > 1e-6) t = Math.min(t, (size.x - c.x) / d.x);
    else if (d.x < -1e-6) t = Math.min(t, (0 - c.x) / d.x);
    if (d.y > 1e-6) t = Math.min(t, (size.y - bot - c.y) / d.y);
    else if (d.y < -1e-6) t = Math.min(t, (top - c.y) / d.y);
    if (!isFinite(t) || t < _R) t = _R * 3;
    return t;
  }

  // Client-px quads (same space as _labelQuads) for the time rail and the © credit box, padded by
  // AZ_BAR_GAP on the TOP edge, the side the azimuth tag approaches from. Missing or unmeasured
  // elements are skipped.
  function _bottomFurnitureQuads() {
    const quads = [];
    const add = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      quads.push([
        { x: r.left - 4, y: r.top - AZ_BAR_GAP },
        { x: r.right + 4, y: r.top - AZ_BAR_GAP },
        { x: r.right + 4, y: r.bottom + 4 },
        { x: r.left - 4, y: r.bottom + 4 },
      ]);
    };
    add('#time-bar');
    add('.sheet');
    add('.map-attribution');
    return quads;
  }

  // Heights (container px) of the opaque top control strip and bottom time rail, which the azimuth
  // tag treats as screen edges. A missing element gives inset 0.
  function _barInsets() {
    let top = 0,
      bot = 0;
    if (!_map) return { top, bot };
    const box = _map.getContainer().getBoundingClientRect();
    const rail = document.querySelector('.sheet') || document.querySelector('#time-bar');
    if (rail) bot = Math.max(0, box.bottom - rail.getBoundingClientRect().top);
    const ctrl = document.querySelector('.places-search');
    if (ctrl) top = Math.max(0, ctrl.getBoundingClientRect().bottom - box.top);
    return { top, bot };
  }

  // ---- Label-Collision Dimming for Compass/Great-Circle Lines ----

  // Lines are dimmed where they pass under a label of the page (collider sources and compass rim
  // text); basemap place names are raster and cannot be detected. On the flat map a line is cut
  // into bright and dim runs once per sync; on the globe a mask does it.

  // Keep-out polygons of the visible labels in client px, MUST be the same space as the ray samples
  // (_localToViewport), so quads use getScreenCTM, NOT getCTM. Rotated rim text keeps its oriented
  // quad (getBBox corners through getScreenCTM), never an AABB.
  function _labelQuads(padX, padY) {
    padX = padX || 0;
    padY = padY !== undefined ? padY : padX;
    const quads = [];

    // External labels (constellations, stars, ecliptic ticks); compass text is added below as
    // oriented quads.
    let rects = [];
    if (_onGlobe()) {
      const box = _map.getContainer().getBoundingClientRect();
      rects = Globe.labelBoxes().map((b) => ({
        left: box.left + b.x - padX,
        top: box.top + b.y - padX,
        right: box.left + b.x + b.w + padX,
        bottom: box.top + b.y + b.h + padX,
      }));
    } else if (window.LabelCollider && LabelCollider.collectRects) rects = LabelCollider.collectRects(null, padX);
    rects.forEach((r) =>
      quads.push([
        { x: r.left, y: r.top },
        { x: r.right, y: r.top },
        { x: r.right, y: r.bottom },
        { x: r.left, y: r.bottom },
      ])
    );

    // Compass rim labels + cardinals — oriented quads matching the visible glyphs.
    // padX extends along the text baseline (local x), padY perpendicular to it.
    document.querySelectorAll(COMPASS_TEXT_SEL).forEach((t) => {
      if (t.classList.contains('label-occluded')) return;
      let bb, m;
      try {
        bb = t.getBBox();
        m = t.getScreenCTM();
      } catch (_) {
        return;
      }
      if (!bb || !m || bb.width <= 0 || bb.height <= 0) return;
      const x0 = bb.x - padX,
        y0 = bb.y - padY;
      const x1 = bb.x + bb.width + padX,
        y1 = bb.y + bb.height + padY;
      quads.push(
        [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ].map(([x, y]) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }))
      );
    });
    return quads;
  }

  // Text that cuts a ray into runs: none on the globe, where the mask dims it.
  function _rayTextQuads() {
    return _onGlobe() ? [] : _labelQuads(2, 0).concat(_nameLabelQuads());
  }

  // Compass-local (x,y) → viewport pixel point (same space as getBoundingClientRect).
  function _localToViewport(x, y) {
    const p = _pose();
    const d = _screenDir(p.m, x, y);
    const box = _map.getContainer().getBoundingClientRect();
    return { x: box.left + p.x + d.x, y: box.top + p.y + d.y };
  }

  // Point inside a single convex keep-out polygon (winding-agnostic edge-sign test).
  function _ptInQuad(p, poly) {
    let pos = false,
      neg = false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i],
        b = poly[(i + 1) % poly.length];
      const cr = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      if (cr > 0) pos = true;
      else if (cr < 0) neg = true;
      if (pos && neg) return false;
    }
    return true;
  }

  function _ptInQuads(p, quads) {
    for (let i = 0; i < quads.length; i++) if (_ptInQuad(p, quads[i])) return true;
    return false;
  }

  // Convex-quad overlap by vertex containment; misses cross-shaped overlaps, which near-rectangular
  // text quads do not produce.
  function _quadsOverlap(qa, qb) {
    for (let i = 0; i < qa.length; i++) if (_ptInQuad(qa[i], qb)) return true;
    for (let i = 0; i < qb.length; i++) if (_ptInQuad(qb[i], qa)) return true;
    return false;
  }

  // Oriented client-px quad of an SVG text element (getBBox corners through getScreenCTM), the
  // same space as _labelQuads.
  function _textQuad(el, padX, padY) {
    padX = padX || 0;
    padY = padY !== undefined ? padY : padX;
    let bb, m;
    try {
      bb = el.getBBox();
      m = el.getScreenCTM();
    } catch (_) {
      return null;
    }
    if (!bb || !m || bb.width <= 0 || bb.height <= 0) return null;
    const x0 = bb.x - padX,
      y0 = bb.y - padY;
    const x1 = bb.x + bb.width + padX,
      y1 = bb.y + bb.height + padY;
    return [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ].map(([x, y]) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }));
  }

  // Splits samples [{ v: viewport px, e: emit geometry }] into same-state runs, cutting at the
  // interpolated boundary (stateFn classifies v, lerpE interpolates e) so a band never overshoots
  // its keep-out. Returns [{ state, items }]; adjacent runs share their boundary emit.
  function _dimRuns(samples, stateFn, lerpE) {
    const st = samples.map((s) => stateFn(s.v));
    const runs = [];
    let cur = { state: st[0], items: [samples[0].e] };
    for (let i = 1; i < samples.length; i++) {
      if (st[i] === cur.state) {
        cur.items.push(samples[i].e);
        continue;
      }

      // Bisect the viewport sub-segment for the precise state crossing, then split
      // both the test point and the emitted geometry at the same parameter.
      const a = samples[i - 1].v,
        b = samples[i].v,
        aState = st[i - 1];
      let lo = 0,
        hi = 1;
      for (let k = 0; k < 10; k++) {
        const mid = (lo + hi) / 2;
        const p = { x: a.x + (b.x - a.x) * mid, y: a.y + (b.y - a.y) * mid };
        if (stateFn(p) === aState) lo = mid;
        else hi = mid;
      }
      const bEmit = lerpE(samples[i - 1].e, samples[i].e, (lo + hi) / 2);
      cur.items.push(bEmit);
      runs.push(cur);
      cur = { state: st[i], items: [bEmit, samples[i].e] };
    }
    runs.push(cur);
    return runs;
  }

  // Draws a straight compass ray (local coords) as one line per label-dimmed run. baseAttrs holds
  // the stroke attributes and the undimmed stroke-opacity. Under dimQuads (text labels) the ray
  // fades to DIR_DIM_FACTOR; under dropQuads (optional; rim barbs, body icons) to DIR_DROP_FACTOR.
  function _drawDimmedRay(parent, ax, ay, bx, by, baseAttrs, dimQuads, dropQuads) {
    const N = 24;
    const samples = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const x = ax + (bx - ax) * t,
        y = ay + (by - ay) * t;
      samples.push({ v: _localToViewport(x, y), e: { x, y } });
    }
    const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    const baseOp = parseFloat(baseAttrs['stroke-opacity']);
    const hasDrop = dropQuads && dropQuads.length;
    const stateFn = (v) => (hasDrop && _ptInQuads(v, dropQuads) ? 'drop' : _ptInQuads(v, dimQuads) ? 'dim' : 'full');
    const runs = _dimRuns(samples, stateFn, lerp);

    // Mute a short bright stub between two muted runs so the faded band reads continuous.
    const segLen = (r) => {
      const a = r.items[0],
        b = r.items[r.items.length - 1];
      return Math.hypot(b.x - a.x, b.y - a.y);
    };
    runs.forEach((r, i) => {
      if (r.state !== 'full') return;
      const p = runs[i - 1],
        n = runs[i + 1];
      if (p && n && p.state !== 'full' && n.state !== 'full' && segLen(r) <= DIR_BRIDGE_MAX) r.state = 'dim';
    });
    runs.forEach((run) => {
      const a = run.items[0],
        b = run.items[run.items.length - 1];
      const factor = run.state === 'drop' ? DIR_DROP_FACTOR : run.state === 'dim' ? DIR_DIM_FACTOR : 1;
      parent.appendChild(
        svgEl(
          'line',
          Object.assign({}, baseAttrs, {
            x1: a.x.toFixed(1),
            y1: a.y.toFixed(1),
            x2: b.x.toFixed(1),
            y2: b.y.toFixed(1),
            'stroke-opacity': (baseOp * factor).toFixed(3),
          })
        )
      );
    });
  }

  // Keep-out quads for the rim-label barbs, so _drawDimmedRay fades a collinear direction ray there
  // instead of stacking two strokes. The radial extent R−5 to R+24 MUST match drawRimLabel's barb.
  function _barbQuads(events, R) {
    const quads = [];
    if (!events) return quads;
    const halfW = 5; // perpendicular half-thickness
    events.forEach((e) => {
      if (e.az == null || isNaN(e.az)) return;
      const rad = (e.az * Math.PI) / 180;
      const sinA = Math.sin(rad),
        cosA = Math.cos(rad);
      const corner = (r, side) => _localToViewport(sinA * r + cosA * side, -cosA * r + sinA * side);
      quads.push([corner(R - 5, halfW), corner(R + 24, halfW), corner(R + 24, -halfW), corner(R - 5, -halfW)]);
    });
    return quads;
  }

  // Keep-out quads for the body glyph icons, so a ray under another body's icon fades there: the
  // screen image of a square around each local point. Event pseudo-bodies (rise/set rim points)
  // have no icon and are skipped.
  function _glyphQuads() {
    const quads = [];
    const half = MOON_GLYPH_R + 2; // ≈ widest glyph half-extent + a little air
    Object.keys(_bodyPositions).forEach((id) => {
      const pos = _bodyPositions[id];
      if (!pos || pos.isEvent) return;
      const corners = [
        [-half, -half],
        [half, -half],
        [half, half],
        [-half, half],
      ];
      quads.push(corners.map((c) => _localToViewport(pos.x + c[0], pos.y + c[1])));
    });
    return quads;
  }

  // Oriented quads for the persistent body name labels (class compass-name-label). The "Az … El …"
  // tag is excluded so a ray does not fade under its own readout.
  function _nameLabelQuads() {
    const quads = [];
    document.querySelectorAll('.compass-name-label').forEach((t) => {
      const q = _textQuad(t, 2, 0);
      if (q) quads.push(q);
    });
    return quads;
  }

  // ---- Text Mask on the Globe ----

  // On the turning globe, names move with the ground while the rays tilt with the compass. Draw the
  // rays and the locked line whole, under a mask darker over each piece of text, placed anew for
  // each frame.
  const TEXT_MASK_ID = 'observer-text-mask';

  function _buildTextMask(svg) {
    const el = svgEl('mask', { id: TEXT_MASK_ID, maskUnits: 'userSpaceOnUse', x: 0, y: 0 });
    const lit = svgEl('rect', { fill: '#fff' });
    const names = svgEl('g', {});
    const plate = svgEl('g', { 'fill-opacity': 1 - DIR_DIM_FACTOR, style: 'opacity:var(--lettering,1)' });
    [lit, names, plate].forEach((node) => el.appendChild(node));
    svg.appendChild(el);
    _textMask = { el, lit, names, plate };
  }

  // Outlines the compass's own text in compass-local px; it moves with the plate.
  function _maskPlateText() {
    if (!_textMask) return;
    if (!_onGlobe()) {
      _raysHost.removeAttribute('mask');
      return;
    }
    _raysHost.setAttribute('mask', 'url(#' + TEXT_MASK_ID + ')');
    let d = '';
    document.querySelectorAll(COMPASS_TEXT_SEL + ', .compass-name-label').forEach((t) => {
      const bb = t.getBBox();
      if (!bb.width) return;
      let m = _textMask.el.ownerSVGElement.createSVGMatrix();
      for (let n = t; n && !n.classList.contains('compass-root'); n = n.parentNode) {
        const own = n.transform.baseVal.consolidate();
        if (own) m = own.matrix.multiply(m);
      }
      const corners = [
        [bb.x - 2, bb.y],
        [bb.x + bb.width + 2, bb.y],
        [bb.x + bb.width + 2, bb.y + bb.height],
        [bb.x - 2, bb.y + bb.height],
      ];
      const at = ([x, y]) => (m.a * x + m.c * y + m.e).toFixed(1) + ',' + (m.b * x + m.d * y + m.f).toFixed(1);
      d += '<path d="M' + corners.map(at).join('L') + 'Z"/>';
    });
    _textMask.plate.innerHTML = d;
  }

  function _placeTextMask(rootTransform) {
    if (!_textMask || _hidden || !_locked) return;
    const size = _map.getSize();
    _textMask.el.setAttribute('width', size.x);
    _textMask.el.setAttribute('height', size.y);
    _textMask.lit.setAttribute('width', size.x);
    _textMask.lit.setAttribute('height', size.y);
    _textMask.names.innerHTML = Globe.labelBoxes()
      .map((b) => {
        const box = 'x="' + (b.x - 2).toFixed(1) + '" y="' + b.y.toFixed(1) + '" width="' + (b.w + 4).toFixed(1);
        const dark = ((1 - DIR_DIM_FACTOR) * b.opacity).toFixed(3);
        return '<rect ' + box + '" height="' + b.h.toFixed(1) + '" fill-opacity="' + dark + '"/>';
      })
      .join('');
    _textMask.plate.setAttribute('transform', rootTransform);
  }

  // Azimuth/elevation tag (e.g. "Az 330° · El 12°") hung below an extended ray, AZ_EDGE_INSET px in
  // from where the ray exits the screen, rotated with the ray but kept upright, and never inside
  // the disc. It is removed when no placement clears the obstacles.
  function _drawAzimuthLabel(parent, ux, uy, edge, az, alt, color) {
    const m = _pose().m;

    // Perpendicular pointing screen-down.
    let nx = -uy,
      ny = ux;
    if (_screenDir(m, nx, ny).y < 0) {
      nx = -nx;
      ny = -ny;
    }
    let deg = (Math.atan2(uy, ux) * 180) / Math.PI;
    if (_screenDir(m, ux, uy).x < 0) deg += 180; // keep glyphs upright when the ray points left
    const t = svgEl('text', {
      fill: color,
      'fill-opacity': 0.95,
      'text-anchor': 'middle',
      'dominant-baseline': 'middle',
      'font-family': 'var(--font-ui)',
      'font-size': '12px',
      style: 'font-variant-numeric: tabular-nums',
    });
    const azR = Math.round(((az % 360) + 360) % 360);
    t.textContent = alt == null ? 'Az ' + azR + '°' : 'Az ' + azR + '° · El ' + Math.round(alt) + '°';
    parent.appendChild(t);

    // Place the tag at distance D along the ray + a perpendicular offset. side=+1
    // hangs it below the ray (default, reads like the rim time labels); side=-1
    // lifts it above the ray (fallback when below would sit on the bottom furniture).
    const place = (D, side) => {
      const cx = ux * D + nx * AZ_PERP_OFFSET * side,
        cy = uy * D + ny * AZ_PERP_OFFSET * side;
      t.setAttribute('x', cx.toFixed(1));
      t.setAttribute('y', cy.toFixed(1));
      t.setAttribute('transform', 'rotate(' + deg.toFixed(1) + ' ' + cx.toFixed(1) + ' ' + cy.toFixed(1) + ')');
    };

    // Obstacles (client px): rim/cardinal labels + the bottom time rail + © credit
    // box. The tag lives on the fx pane, which COMPASS_TEXT_SEL excludes, so
    // _labelQuads never sees itself.
    const obstacles = _labelQuads(2).concat(_bottomFurnitureQuads());
    const overlaps = () => {
      const q = _textQuad(t, 2);
      if (!q) return false;
      for (let i = 0; i < obstacles.length; i++) if (_quadsOverlap(q, obstacles[i])) return true;
      return false;
    };
    const floor = _R + 30;
    let D0 = edge - AZ_EDGE_INSET;
    if (D0 < floor) D0 = Math.max(floor, edge - 8);

    // Pull the tag inward along the ray until it clears every obstacle. Try below the ray first,
    // then above it; remove the tag if neither side clears.
    for (const side of [1, -1]) {
      let D = D0,
        guard = 0;
      place(D, side);
      while (overlaps() && D > floor && guard++ < 80) {
        D = Math.max(floor, D - 12);
        place(D, side);
      }
      if (!overlaps()) return;
    }
    parent.removeChild(t);
  }

  // Builds transparent hit targets on the top fx pane for every recorded body: hover emphasis,
  // click to pin its azimuth line, right-click for the Lock/Unlock direction-line menu.
  // Rise/set rim pseudo-bodies (`isEvent`) drive hover only.
  function _buildInteraction() {
    if (!_rootFx) return;

    // Wires a hit element to a body id: hover emphasis, click-to-pin and the context menu. Shared
    // by the glyph, event and direction-line hits.
    const wire = (hit, id) => {
      hit.addEventListener('mouseenter', () => {
        _hoveredBodyId = id;
        _applyHover();
      });
      hit.addEventListener('mouseleave', () => {
        if (!hit.isConnected) return;
        _hoveredBodyId = null;
        _clearHover();
      });
      hit.style.cursor = 'pointer';
      hit.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (ev.preventDefault) ev.preventDefault();
        _togglePin(id);
      });

      // stopPropagation keeps the event off the map's marker contextmenu handler; preventDefault
      // suppresses the native browser menu.
      hit.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const pinned = _pinnedBodyIds.has(id);
        const items = [
          {
            label: _t(pinned ? 'map.context.unlock_direction_line' : 'map.context.lock_direction_line'),
            onClick: () => _togglePin(id),
          },
        ];
        if (typeof window.showCtxMenu === 'function') {
          window.showCtxMenu(_map.mouseEventToContainerPoint(ev), items);
        }
      });
      _rootFx.appendChild(hit);
    };

    // Pass 1: sun/moon ray hits (wide transparent line, centre to glyph) go in FIRST, so any
    // overlapping glyph hit wins.
    ['moon', 'sun'].forEach((id) => {
      const pos = _bodyPositions[id];
      if (!pos) return;
      const ray = _rayGeom({ x: pos.x, y: pos.y });
      const lineHit = svgEl('line', {
        x1: ray.sx.toFixed(1),
        y1: ray.sy.toFixed(1),
        x2: pos.x.toFixed(1),
        y2: pos.y.toFixed(1),
        stroke: 'transparent',
        'stroke-width': HitWidths.COMPASS,
        'stroke-linecap': 'round',
        fill: 'none',
        'pointer-events': 'stroke',
        class: 'compass-hit',
      });
      wire(lineHit, id);
    });

    // Pass 2: glyph/event hits in ascending rank, so the sun ends up on top: sun > moon > planet >
    // event > pass-1 line hits.
    const rank = (id, pos) => (id === 'sun' ? 3 : id === 'moon' ? 2 : pos.isEvent ? 0 : 1);
    Object.keys(_bodyPositions)
      .sort((a, b) => rank(a, _bodyPositions[a]) - rank(b, _bodyPositions[b]))
      .forEach((id) => {
        const pos = _bodyPositions[id];

        // Rise/set pseudo-bodies use a rect spanning their whole rim label (barb +
        // text) so the trigger range covers the label, not just the rim point; real
        // bodies (and any event without a bbox) keep the round glyph hit.
        let hit;
        if (pos.isEvent && pos.hitRect) {
          const r = pos.hitRect;
          hit = svgEl('rect', {
            x: r.x.toFixed(1),
            y: r.y.toFixed(1),
            width: r.w.toFixed(1),
            height: r.h.toFixed(1),
            fill: 'transparent',
            class: 'compass-hit',
          });
        } else {
          hit = svgEl('circle', {
            cx: pos.x.toFixed(1),
            cy: pos.y.toFixed(1),
            r: 18,
            fill: 'transparent',
            class: 'compass-hit',
          });
        }
        wire(hit, id);
      });

    // Centre hub hit target goes in LAST so it sits above every other hit (_rootFx is translated to
    // the compass centre). A body glyph near the centre must not steal the observer lock click.
    const centerHit = svgEl('circle', {
      cx: '0',
      cy: '0',
      r: String(DIR_CENTER_GAP),
      fill: 'transparent',
      class: 'compass-hit',
    });
    centerHit.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (ev.preventDefault) ev.preventDefault();
      _toggleLock();
    });
    centerHit.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof window.showCtxMenu === 'function') {
        window.showCtxMenu(_map.mouseEventToContainerPoint(ev), _markerMenuItems());
      }
    });
    _rootFx.appendChild(centerHit);
  }

  // Toggles a body's pinned azimuth line, redraws the pins and refreshes the hover, then runs a
  // full sync() so the glyph picks up its pinned bright/dim state (drawn outside _renderPins).
  function _togglePin(id) {
    if (_pinnedBodyIds.has(id)) _pinnedBodyIds.delete(id);
    else _pinnedBodyIds.add(id);
    _renderPins();
    if (_hoveredBodyId) _applyHover();
    sync();
  }

  // Persistent body name label (class compass-name-label, read by _nameLabelQuads). Rise/set rim
  // points reuse their rim label's text and are skipped.
  function _drawNameLabel(labelGroup, pos) {
    if (pos.isEvent) return;
    const nameText = svgEl('text', {
      x: pos.x.toFixed(1),
      y: (pos.y + 22).toFixed(1),
      fill: pos.tint,
      'fill-opacity': 0.95,
      class: 'compass-name-label',
      'text-anchor': 'middle',
      'font-family': 'var(--font-map)',
      'font-size': '12px',
    });
    nameText.textContent = pos.name || pos.glyphId;
    labelGroup.appendChild(nameText);
  }

  // Draws a body's brightened, screen-edge-extended ray and azimuth tag, for hover and pin alike.
  // The ray dims under text labels and fades harder under rim barbs and body icons. nameDrawn=true
  // means a prior pass emitted the name label, so its quad is available to dim the ray.
  function _drawExtendedRay(rayGroup, labelGroup, pos, nameDrawn) {
    if (!nameDrawn) _drawNameLabel(labelGroup, pos);
    const ray = _rayGeom({ x: pos.x, y: pos.y });
    const edge = _edgeDistance(ray.ux, ray.uy);
    const stroke = {
      stroke: pos.tint,
      'stroke-width': DIR_HOVER_WIDTH,
      'stroke-opacity': DIR_HOVER_OPACITY,
      'stroke-dasharray': DIR_DASH,
      'stroke-linecap': 'round',
    };
    _drawDimmedRay(
      rayGroup,
      ray.sx,
      ray.sy,
      ray.ux * edge,
      ray.uy * edge,
      stroke,
      _rayTextQuads(),
      _barbQuadsCache.concat(_glyphQuads())
    );

    // The turning globe carries the ray along until the next sync; run it on past the screen edge,
    // or its end would be drawn into view.
    if (_onGlobe()) {
      const size = _map.getSize();
      const far = edge + 3 * Math.hypot(size.x, size.y);
      const at = { x1: ray.ux * edge, y1: ray.uy * edge, x2: ray.ux * far, y2: ray.uy * far };
      rayGroup.appendChild(svgEl('line', Object.assign({}, stroke, at)));
    }

    // Azimuth + elevation tag below the extended ray. Uses the bar-inset edge so
    // it stays clear of the top control strip / bottom time rail.
    const ins = _barInsets();
    const edgeLbl = _edgeDistance(ray.ux, ray.uy, ins.top, ins.bot);
    _drawAzimuthLabel(labelGroup, ray.ux, ray.uy, edgeLbl, pos.az, pos.alt, pos.tint);
  }

  // Rebuilds the pinned rays. Pinned ids not on the compass (body set, layer off) stay in the Set
  // and reappear with the body. All name labels are emitted first so every ray dims under any name.
  function _renderPins() {
    if (!_pinRayGroup || !_pinLabelGroup) return;
    [_pinRayGroup, _pinLabelGroup].forEach((g) => {
      while (g.firstChild) g.removeChild(g.firstChild);
    });
    const live = [];
    _pinnedBodyIds.forEach((id) => {
      const pos = _bodyPositions[id];
      if (pos) live.push(pos);
    });
    live.forEach((pos) => _drawNameLabel(_pinLabelGroup, pos));
    live.forEach((pos) => _drawExtendedRay(_pinRayGroup, _pinLabelGroup, pos, true));
    _maskPlateText();
  }

  // Hover emphasis: brighten and extend the ray to the screen edge and label the body. Pinned
  // bodies are skipped; their pin already shows it.
  function _applyHover() {
    if (!_hoverRayGroup || !_hoverNameGroup || !_hoveredBodyId) return;
    _clearHover(); // also calls _refreshPlanetGlyphs()
    if (_pinnedBodyIds.has(_hoveredBodyId)) return;
    const pos = _bodyPositions[_hoveredBodyId];
    if (!pos) return;
    _drawExtendedRay(_hoverRayGroup, _hoverNameGroup, pos);
    _maskPlateText();
  }

  function _clearHover() {
    [_hoverRayGroup, _hoverNameGroup].forEach((g) => {
      if (g) while (g.firstChild) g.removeChild(g.firstChild);
    });
    _refreshPlanetGlyphs();
  }

  function _refreshPlanetGlyphs() {
    if (!_rootPlanet) return;
    _rootPlanet.querySelectorAll('[data-glyph-id]').forEach((wrap) => {
      const id = wrap.getAttribute('data-glyph-id');
      const active = _hoveredBodyId === id || _pinnedBodyIds.has(id);
      wrap.setAttribute('opacity', active ? '1' : '0.45');
    });
  }

  // ---- Locked Great-Circle Lines ----

  // A locked line runs from the observer to a body's ground point, set by clicking the body on the
  // map. Specs are `{ id, kind:'body', name }` (sun, moon, planet) or `{ id, kind:'fixed', name,
  // raDeg, dec }` (star, DSO). At most one line exists; re-clicking the same body removes it.

  // Returns false, leaving normal body clicks alone, unless the observer is locked and shown.
  function toggleGreatCircleTo(spec) {
    if (!_locked || _hidden) return false;
    if (!spec || !spec.id) return false;
    const wasLocked = !!_lockedBodies[spec.id];
    _lockedBodies = {}; // at most one line at a time
    if (!wasLocked) {
      if (spec.kind === 'body' && !spec.name) spec.name = bodyName(spec.id);
      _lockedBodies[spec.id] = spec;
    }
    _rebuildLockedLines();
    if (_hoveredBodyId) _applyHover(); // refresh ring locked-state
    return true;
  }

  function _clearLockedLines() {
    _lockedBodies = {};
    _eraseLockedLines();
  }

  function _eraseLockedLines() {
    if (_lockedGroup) _lockedGroup.clearLayers();
    if (!_globeLine) return;
    _globeLine.svg.remove();
    if (_globeLine.tag) _globeLine.tag.el.remove();
    _globeLine = null;
  }

  function _lockedColor(spec) {
    if (spec.kind === 'body') {
      if (spec.id === 'sun') return _resolveVar('--sun-label') || '#c8c2b4';
      if (spec.id === 'moon') return _resolveVar('--moon-trace') || '#9fb4c4';
      return _resolveVar('--compass-planet') || '#cce0df';
    }
    return _resolveVar('--fg-primary') || '#e7e3da'; // stars / DSOs
  }

  // Ground point {lat, lng} of a locked spec at `date`; recomputed every sync because it drifts.
  function _subPointFor(spec, date) {
    try {
      if (spec.kind === 'fixed') {
        return GeoUtils.subStellarPoint(spec.raDeg, spec.dec, date);
      }
      if (typeof Planets !== 'undefined' && Planets.getSearchLatLng) {
        return Planets.getSearchLatLng(spec.id, date);
      }
    } catch (_) {}
    return null;
  }

  // Substitutes {name} into a localized template, adding a space at any CJK/non-CJK boundary the
  // substitution creates: 指向 = toward, so "指向{name}" gives "指向 Menkent" for a Latin name.
  function _joinLocalizedName(template, name) {
    const isCJK = (ch) => /[⺀-鿿　-〿぀-ヿ＀-￯豈-﫿]/.test(ch);
    const idx = template.indexOf('{name}');
    if (idx < 0) return template;
    const before = template.slice(0, idx);
    const after = template.slice(idx + 6);
    let sep1 = '',
      sep2 = '';
    if (name) {
      const bLast = before.slice(-1),
        nFirst = name[0];
      if (bLast && !/\s/.test(bLast) && isCJK(bLast) !== isCJK(nFirst)) sep1 = ' ';
      const nLast = name.slice(-1),
        aFirst = after[0];
      if (aFirst && !/\s/.test(aFirst) && isCJK(aFirst) !== isCJK(nLast)) sep2 = ' ';
    }
    return before + sep1 + name + sep2 + after;
  }

  // Initial great-circle bearing in degrees, 0-360 clockwise from north, from point 1 to point 2.
  function _initialBearing(lat1, lng1, lat2, lng2) {
    const D = Math.PI / 180;
    const phi1 = lat1 * D,
      phi2 = lat2 * D,
      dLng = (lng2 - lng1) * D;
    const y = Math.sin(dLng) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLng);
    return ((((Math.atan2(y, x) * 180) / Math.PI) % 360) + 360) % 360;
  }

  // Great-circle (slerp) sampling between two lat/lng points, anchored at the
  // observer's actual longitude and kept continuous so it doesn't tear at the
  // antimeridian.
  function _slerpLatLngs(lat1, lng1, lat2, lng2, n) {
    const D = Math.PI / 180;
    const xyz = (la, lo) => {
      const a = la * D,
        b = lo * D,
        ca = Math.cos(a);
      return [ca * Math.cos(b), ca * Math.sin(b), Math.sin(a)];
    };
    const v1 = xyz(lat1, lng1),
      v2 = xyz(lat2, lng2);
    let dot = v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2];
    dot = Math.max(-1, Math.min(1, dot));
    const om = Math.acos(dot);
    const raw = [];
    if (om < 1e-7) {
      raw.push([lat1, lng1], [lat2, lng2]);
    } else {
      const so = Math.sin(om);
      for (let i = 0; i <= n; i++) {
        const f = i / n,
          s1 = Math.sin((1 - f) * om) / so,
          s2 = Math.sin(f * om) / so;
        const x = s1 * v1[0] + s2 * v2[0],
          y = s1 * v1[1] + s2 * v2[1],
          z = s1 * v1[2] + s2 * v2[2];
        raw.push([Math.atan2(z, Math.hypot(x, y)) / D, Math.atan2(y, x) / D]);
      }
    }
    raw[0] = [lat1, lng1];
    const out = [raw[0].slice()];
    let prev = raw[0][1];
    for (let i = 1; i < raw.length; i++) {
      let l = raw[i][1];
      while (l - prev > 180) l -= 360;
      while (l - prev < -180) l += 360;
      out.push([raw[i][0], l]);
      prev = l;
    }
    return out;
  }

  // World-wrap copies of a polyline's longitude span that intersect the viewport.
  function _gcOffsets(base) {
    let W = -200,
      E = 520;
    if (_map) {
      const b = _map.getBounds();
      W = Math.max(W, b.getWest());
      E = Math.min(E, b.getEast());
    }
    let lo = Infinity,
      hi = -Infinity;
    for (const p of base) {
      if (p[1] < lo) lo = p[1];
      if (p[1] > hi) hi = p[1];
    }
    const out = [];
    for (let w = -2; w <= 2; w++) {
      const off = w * 360;
      if (hi + off < W - 1 || lo + off > E + 1) continue;
      out.push(off);
    }
    return out.length ? out : [0];
  }

  function _rebuildLockedLines() {
    if (!_lockedGroup) return;
    _eraseLockedLines();
    const obs = window.currentObserverLatLng;
    if (!obs || _hidden) return;
    if (typeof GeoUtils === 'undefined') return;
    const date = TimeState.current;
    const casingCol = _resolveVar('--dark-casing') || '#0e1014';

    // The line and far-end label use a neutral tone; only the endpoint dot takes the body's colour.
    const lineCol = _resolveVar('--great-circle') || '#b6c0cf';
    const quads = _labelQuads(2);
    const box = _map.getContainer().getBoundingClientRect();
    Object.keys(_lockedBodies).forEach((id) => {
      const spec = _lockedBodies[id];
      const sub = _subPointFor(spec, date);
      if (!sub || sub.lat == null || sub.lng == null) return;
      const base = _slerpLatLngs(obs.lat, obs.lng, sub.lat, sub.lng, GC_SAMPLES);
      if (base.length < 2) return;
      const color = _lockedColor(spec);

      const azR = Math.round(_initialBearing(obs.lat, obs.lng, sub.lat, sub.lng));

      // Apparent topocentric altitude, as the compass ray shows. Equator/Horizon 'normal' includes
      // parallax, which the observer→sub-point central angle (geocentric) lacks. Stars, DSOs and
      // planetary moons have no Astronomy.Body and use that central angle plus refraction.
      const _D = Math.PI / 180;
      const _aeBody = spec.kind === 'body' ? Astronomy.Body[spec.id.charAt(0).toUpperCase() + spec.id.slice(1)] : null;
      let gcAlt;
      if (_aeBody != null) {
        gcAlt = Math.round(bodyAzAlt(_aeBody, date, aeObserver(obs)).alt);
      } else {
        const _sinAlt =
          Math.sin(obs.lat * _D) * Math.sin(sub.lat * _D) +
          Math.cos(obs.lat * _D) * Math.cos(sub.lat * _D) * Math.cos((sub.lng - obs.lng) * _D);
        const _geomAlt = Math.asin(Math.max(-1, Math.min(1, _sinAlt))) / _D;
        gcAlt = Math.round(_geomAlt + Astronomy.Refraction('normal', _geomAlt));
      }

      const elFactor = gcAlt < 0 ? GC_BELOW_HORIZON_FACTOR : 1;

      // Stars and DSOs resolve through Sky.starDisplayName (xingguan names in Chinese),
      // re-evaluated every rebuild for language switches; the spec's static name is the fallback.
      let gcName;
      if (spec.kind === 'body') {
        gcName = bodyName(spec.id);
      } else if (spec.star && typeof Sky !== 'undefined' && Sky.starDisplayName) {
        gcName = Sky.starDisplayName(spec.star) || spec.name || '';
      } else {
        gcName = spec.name || '';
      }

      const gcToText = _joinLocalizedName(_t('rays.to_body'), gcName);
      const gcSize = _map.getSize();
      const gcObsC = _pose();
      const gcInsets = _barInsets(); // opaque top strip / bottom rail
      const gcObstacles = quads.concat(_bottomFurnitureQuads()); // same set the compass tag avoids

      if (_onGlobe()) {
        const samples = _drawGlobeLine(base, box, color, lineCol, casingCol, elFactor);
        _drawGcEndLabel(samples, gcSize, gcInsets, gcObsC, box, lineCol, gcToText, azR, gcAlt, gcObstacles);
        _placeGlobeLine();
        return;
      }

      // Zero-length dashes with a round linecap render as circles (diameter = weight). Each wrap
      // copy is split into runs so the dots dim under labels.
      _gcOffsets(base).forEach((off) => {
        const samples = base.map((p2) => {
          const ll = [p2[0], p2[1] + off];
          const c = _map.latLngToContainerPoint(L.latLng(ll[0], ll[1]));
          return { v: { x: box.left + c.x, y: box.top + c.y }, c: { x: c.x, y: c.y }, e: ll };
        });
        const llLerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const stateFn = (v) => (_ptInQuads(v, quads) ? 'dim' : 'full');
        _dimRuns(samples, stateFn, llLerp).forEach((run) => {
          const seg = run.items;
          if (seg.length < 2) return;
          const om = (run.state === 'dim' ? DIR_DIM_FACTOR : 1) * elFactor;
          L.polyline(seg, {
            pane: 'observer-greatcircle',
            color: casingCol,
            weight: 5.4,
            opacity: 0.55 * om,
            dashArray: '0 11',
            lineCap: 'round',
            interactive: false,
            smoothFactor: 1,
          }).addTo(_lockedGroup);
          L.polyline(seg, {
            pane: 'observer-greatcircle',
            color: lineCol,
            weight: 3.6,
            opacity: 0.95 * om,
            dashArray: '0 11',
            lineCap: 'round',
            interactive: false,
            smoothFactor: 1,
          }).addTo(_lockedGroup);
        });
        const last = samples[samples.length - 1];
        const end = last.e;
        const endOm = (_ptInQuads(last.v, quads) ? DIR_DIM_FACTOR : 1) * elFactor;
        L.circleMarker(end, {
          pane: 'observer-greatcircle',
          radius: 3,
          color: color,
          weight: 1.4,
          opacity: 0.95 * endOm,
          fillColor: color,
          fillOpacity: 0.5 * endOm,
          interactive: false,
        }).addTo(_lockedGroup);
        _drawGcEndLabel(samples, gcSize, gcInsets, gcObsC, box, lineCol, gcToText, azR, gcAlt, gcObstacles);
      });
    });
  }

  // Builds the locked line for the globe and returns its samples for the end tag. The elements keep
  // ground points, so follow() can move them cheaply.
  function _drawGlobeLine(base, box, color, lineCol, casingCol, elFactor) {
    const samples = base.map((ll) => {
      const p = Globe.project(ll[0], ll[1]);
      return { v: { x: box.left + p.x, y: box.top + p.y }, c: { x: p.x, y: p.y, behind: p.z <= 0 }, e: ll };
    });
    const svg = svgEl('svg', { class: 'rays-overlay-svg', style: 'position:absolute;left:0;top:0;overflow:visible' });
    _map.getPane('observer-greatcircle').appendChild(svg);
    const g = svg.appendChild(svgEl('g', { mask: 'url(#' + TEXT_MASK_ID + ')', opacity: elFactor }));
    const paths = [
      [casingCol, 5.4, 0.55],
      [lineCol, 3.6, 0.95],
    ].map(([stroke, width, opacity]) =>
      g.appendChild(
        svgEl('path', {
          fill: 'none',
          stroke,
          'stroke-width': width,
          'stroke-opacity': opacity,
          'stroke-dasharray': '0 11',
          'stroke-linecap': 'round',
        })
      )
    );
    const dot = g.appendChild(
      svgEl('circle', {
        r: 3,
        stroke: color,
        'stroke-width': 1.4,
        'stroke-opacity': 0.95,
        fill: color,
        'fill-opacity': 0.5,
      })
    );
    _globeLine = { svg, paths, pts: base, dot, tag: null };
    return samples;
  }

  // Re-projects the locked line on the globe. The part behind the limb is left out, and the line
  // breaks where the map is cut open opposite the viewer.
  function _placeGlobeLine() {
    if (!_globeLine) return;
    const { paths, pts, dot } = _globeLine;
    let d = '';
    let last = null;
    for (const [lat, lng] of pts) {
      const p = Globe.project(lat, lng);
      const joined = last && last.z > 0 && Math.abs(p.turn - last.turn) < Math.PI;
      if (p.z > 0) d += (joined ? 'L' : 'M') + p.x.toFixed(1) + ',' + p.y.toFixed(1);
      last = p;
    }
    paths.forEach((el) => el.setAttribute('d', d));
    dot.setAttribute('cx', last.x.toFixed(1));
    dot.setAttribute('cy', last.y.toFixed(1));
    dot.style.display = last.z > 0 ? '' : 'none';

    const tag = _globeLine.tag;
    if (!tag || !tag.at) return;
    const g = Globe.project(tag.at.lat, tag.at.lng);
    tag.el.style.transform = 'translate(' + (g.x + tag.dx).toFixed(1) + 'px,' + (g.y + tag.dy).toFixed(1) + 'px)';
    tag.el.style.display = g.z > 0 ? '' : 'none';
  }

  // The end tag of a locked line, set by container px. On the flat map it is a marker, which pans
  // and zooms with the map; on the globe an element tied to the point of the line it hangs from.
  function _makeGcTag(html, x, y) {
    if (_onGlobe()) {
      const el = document.createElement('div');
      el.className = 'gc-end-label';
      el.style.cssText = 'position:absolute;left:0;top:0';
      el.innerHTML = html;
      _map.getPane('observer-greatcircle').appendChild(el);
      const tag = (_globeLine.tag = { el, at: null, dx: 0, dy: 0 });
      return {
        el,
        move: (next, cx, cy, from) => {
          el.innerHTML = next;
          tag.at = Globe.unproject(from.x, from.y);
          tag.dx = cx - from.x;
          tag.dy = cy - from.y;
        },
        remove: () => {
          el.remove();
          _globeLine.tag = null;
        },
      };
    }
    const icon = (content) =>
      L.divIcon({ className: 'gc-end-label', html: content, iconSize: null, iconAnchor: [0, 0] });
    const marker = L.marker(_map.containerPointToLatLng(L.point(x, y)), {
      icon: icon(html),
      pane: 'observer-greatcircle',
      interactive: false,
      keyboard: false,
      bubblingMouseEvents: false,
    }).addTo(_lockedGroup);
    return {
      el: marker.getElement(),
      move: (next, cx, cy) => {
        marker.setIcon(icon(next));
        marker.setLatLng(_map.containerPointToLatLng(L.point(cx, cy)));
      },
      remove: () => marker.remove(),
    };
  }

  // Client-px radius of the largest `body-*` pane element centred near container point (px, py),
  // or 0 if none. Measured live because glyphs and halos grow with zoom.
  function _bodyRadiusAt(px, py, box) {
    if (_onGlobe()) return Globe.bodyReachAt(px, py);
    const cx = box.left + px,
      cy = box.top + py;
    let R = 0;
    document.querySelectorAll('.leaflet-pane[class*="body-"]').forEach((p) => {
      p.querySelectorAll('img, div').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.width > 400) return;
        const ex = r.left + r.width / 2,
          ey = r.top + r.height / 2;
        if (Math.hypot(ex - cx, ey - cy) > 64) return; // not the body at this terminal
        R = Math.max(R, r.width / 2, r.height / 2);
      });
    });
    return R;
  }

  // Walks `dist` container px inward (toward the hub) along the polyline from terminal P, which
  // lies on sample `fi` or between `fi` and the screen edge. Returns { x, y, tx, ty }, the point
  // and the inward unit tangent of its segment, or null if `dist` exceeds the visible length.
  function _walkInward(samples, fi, P, dist) {
    let cur = { x: P.x, y: P.y };
    let startIdx = fi;

    // If P coincides with sample fi (body terminal), the first inward vertex is fi-1.
    if (Math.abs(P.x - samples[fi].c.x) < 1e-6 && Math.abs(P.y - samples[fi].c.y) < 1e-6) startIdx = fi - 1;
    let remaining = dist;
    for (let i = startIdx; i >= 0; i--) {
      const nx = samples[i].c;
      if (nx.behind) return null;
      const sx = nx.x - cur.x,
        sy = nx.y - cur.y;
      const segLen = Math.hypot(sx, sy);
      if (segLen < 1e-6) {
        cur = { x: nx.x, y: nx.y };
        continue;
      }
      if (remaining <= segLen) {
        const t = remaining / segLen;
        return { x: cur.x + sx * t, y: cur.y + sy * t, tx: sx / segLen, ty: sy / segLen };
      }
      remaining -= segLen;
      cur = { x: nx.x, y: nx.y };
    }
    return null;
  }

  // Far-end label of a locked line, just inside its visible terminal (sub-point if on screen, else
  // the line's crossing of the bar-inset viewport), hung beside the line like `_drawAzimuthLabel`.
  // `samples[i].c` are container points; obsC is the hub; box maps container to client px.
  function _drawGcEndLabel(samples, sz, insets, obsC, box, color, toText, azR, altR, obstacles) {
    const N = samples.length;
    if (N < 2) return;
    const top = insets.top || 0,
      bot = insets.bot || 0;
    const inRect = (p) => !p.behind && p.x >= 0 && p.x <= sz.x && p.y >= top && p.y <= sz.y - bot;

    let fi = -1;
    for (let i = N - 1; i >= 0; i--) {
      if (inRect(samples[i].c)) {
        fi = i;
        break;
      }
    }
    if (fi < 0) return; // line not visible
    let P, terminalIsEdge;
    if (fi === N - 1) {
      P = { x: samples[N - 1].c.x, y: samples[N - 1].c.y }; // body sub-point in view
      terminalIsEdge = false;
    } else if (samples[fi + 1].c.behind) {
      P = { x: samples[fi].c.x, y: samples[fi].c.y }; // the line passes behind the globe here
      terminalIsEdge = false;
    } else {
      const a = samples[fi].c,
        b = samples[fi + 1].c; // a inside, b outside
      const dx = b.x - a.x,
        dy = b.y - a.y;
      let t = 1;
      if (dx > 1e-6) t = Math.min(t, (sz.x - a.x) / dx);
      else if (dx < -1e-6) t = Math.min(t, (0 - a.x) / dx);
      if (dy > 1e-6) t = Math.min(t, (sz.y - bot - a.y) / dy);
      else if (dy < -1e-6) t = Math.min(t, (top - a.y) / dy);
      P = { x: a.x + dx * t, y: a.y + dy * t }; // crossing of the bar-inset rect
      terminalIsEdge = true;
    }
    const floor = _R; // keep the tag's centre outside the horizon ring
    if (Math.hypot(P.x - obsC.x, P.y - obsC.y) < floor) return; // nothing to label near the hub

    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // The DOM order is always "Az X° · El Y° · To Name"; rotation alone keeps the text upright.
    const azElStr = 'Az ' + azR + '° · El ' + altR + '°';
    const toStr = esc(toText);
    const mk = (html, deg) =>
      '<div class="gc-end-inner" style="transform:translate(-50%,-50%) rotate(' +
      deg.toFixed(1) +
      'deg);color:' +
      color +
      '">' +
      html +
      '</div>';

    // Created at P first to measure the tag's along-line length (offsetWidth ignores rotation).
    const tag = _makeGcTag(mk(azElStr + ' · ' + toStr, 0), P.x, P.y);
    const innerEl = tag.el && tag.el.querySelector('.gc-end-inner');
    const W = innerEl ? innerEl.offsetWidth : 0,
      H = innerEl ? innerEl.offsetHeight : 0;
    if (!W) {
      tag.remove();
      return;
    }

    // An on-screen body's radius grows with zoom, so `gap` (the along-line start) clears it live;
    // AZ_PERP_OFFSET lifts the tag off the dots.
    const Rb = terminalIsEdge ? 0 : _bodyRadiusAt(P.x, P.y, box);
    const gap = terminalIsEdge ? AZ_EDGE_INSET : Rb > 0 ? Rb + GC_BODY_MARGIN : GC_END_GAP;

    // Slide the anchor inward in 12px steps, screen-down side first then above, until the
    // client-px AABB clears every obstacle. Positions are analytic, so no per-step reflow.
    let chosen = null;
    for (const side of [1, -1]) {
      for (let c = W / 2 + gap, guard = 0; guard < 120; c += 12, guard++) {
        const w = _walkInward(samples, fi, P, c);
        if (!w) break; // ran past the inner end
        if (Math.hypot(w.x - obsC.x, w.y - obsC.y) < floor) break; // reached the hub → try other side
        let deg = (Math.atan2(-w.ty, -w.tx) * 180) / Math.PI; // outward = opposite the inward walk
        let reverse = false;
        if (deg > 90 || deg < -90) {
          deg += 180;
          reverse = true;
        }

        // Perpendicular pointing screen-down (local +y), same convention as the compass tag.
        let nx = -w.ty,
          ny = w.tx;
        if (ny < 0) {
          nx = -nx;
          ny = -ny;
        }
        const ctrX = w.x + nx * AZ_PERP_OFFSET * side,
          ctrY = w.y + ny * AZ_PERP_OFFSET * side;
        const th = (deg * Math.PI) / 180,
          ac = Math.abs(Math.cos(th)),
          as = Math.abs(Math.sin(th));
        const hx = (W / 2) * ac + (H / 2) * as,
          hy = (W / 2) * as + (H / 2) * ac;
        const cx = box.left + ctrX,
          cy = box.top + ctrY;
        const quad = [
          { x: cx - hx, y: cy - hy },
          { x: cx + hx, y: cy - hy },
          { x: cx + hx, y: cy + hy },
          { x: cx - hx, y: cy + hy },
        ];

        let hit = false;
        for (let i = 0; i < obstacles.length; i++)
          if (_quadsOverlap(quad, obstacles[i])) {
            hit = true;
            break;
          }
        if (!hit) {
          chosen = { ctr: { x: ctrX, y: ctrY }, from: w, deg: deg, reverse: reverse };
          break;
        }
      }
      if (chosen) break;
    }
    if (!chosen) {
      tag.remove();
      return;
    } // collide everywhere → don't show

    tag.move(mk(azElStr + ' · ' + toStr, chosen.deg), chosen.ctr.x, chosen.ctr.y, chosen.from);
  }

  function drawRimLabel(g, R, az, label, timeStr, cssColor) {
    if (az == null || isNaN(az)) return;
    const rad = (az * Math.PI) / 180;
    const sinA = Math.sin(rad),
      cosA = Math.cos(rad);
    const rimX = sinA * R;
    const rimY = -cosA * R;

    const barbLen = 24;
    const dx = sinA * barbLen;
    const dy = -cosA * barbLen;

    // The rim-side end of the text is pinned to the barb tip: anchor 'start' in the east half,
    // 'end' in the west half.
    const east = !(az > 180 && az < 360);
    const anchor = east ? 'start' : 'end';

    const labelG = svgEl('g', { transform: 'translate(' + rimX.toFixed(1) + ',' + rimY.toFixed(1) + ')' });

    labelG.appendChild(
      svgEl('line', {
        x1: (-sinA * 5).toFixed(1),
        y1: (cosA * 5).toFixed(1),
        x2: dx.toFixed(1),
        y2: dy.toFixed(1),
        stroke: cssColor,
        'stroke-width': 2.4,
        'stroke-opacity': 0.85,
        'stroke-linecap': 'round',
      })
    );

    // Both label rows hang off the barb tip plus a small radial gap.
    const pivotX = sinA * (barbLen + 6);
    const pivotY = -cosA * (barbLen + 6);

    // The baseline stays parallel to the spoke: the east half reads outward, the west half inward,
    // so glyphs stay upright. SVG rotate is clockwise (y-down).
    const deg =
      ((east
        ? Math.atan2(-cosA, sinA) // reading dir = radial outward
        : Math.atan2(cosA, -sinA)) * // reading dir = radial inward
        180) /
      Math.PI;

    const textG = svgEl('g', {
      transform: 'translate(' + pivotX.toFixed(1) + ',' + pivotY.toFixed(1) + ') ' + 'rotate(' + deg.toFixed(1) + ')',
    });

    const t1 = svgEl('text', {
      x: 0,
      y: 4,
      fill: cssColor,
      'text-anchor': anchor,
      'font-family': 'var(--font-ui)',
      'font-size': '13px',
    });
    t1.textContent = label;
    textG.appendChild(t1);

    const t2 = svgEl('text', {
      x: 0,
      y: 18,
      fill: cssColor,
      'text-anchor': anchor,
      'font-family': 'var(--font-ui)',
      'font-size': '13px',
      style: 'font-variant-numeric: tabular-nums',
    });
    t2.textContent = timeStr;
    textG.appendChild(t2);

    labelG.appendChild(textG);
    g.appendChild(labelG);
    return labelG;
  }

  // ---- Annual Envelope ----

  function getEnvelopeData(obs, year) {
    const lat01 = Math.round(obs.lat * 10) / 10;
    const key = lat01 + '|' + year;
    if (_envCache.key === key) return _envCache;

    const seasons = Astronomy.Seasons(year);
    const isNorth = obs.lat >= 0;
    const summerDate = isNorth ? seasons.jun_solstice.date : seasons.dec_solstice.date;
    const winterDate = isNorth ? seasons.dec_solstice.date : seasons.jun_solstice.date;

    const summer = sampleBodyPath(Astronomy.Body.Sun, obs, summerDate);
    const winter = sampleBodyPath(Astronomy.Body.Sun, obs, winterDate);

    _envCache = { key, summer, winter };
    return _envCache;
  }

  function drawEnvelope(g, R, obs, year) {
    if (Math.abs(obs.lat) > POLAR_LAT) return;

    const data = getEnvelopeData(obs, year);
    const sumAbove = data.summer.filter((s) => s.alt > 0);
    const winAbove = data.winter.filter((s) => s.alt > 0);
    if (sumAbove.length < 2) return;

    const sumPts = sumAbove.map((s) => projectAltAz(s.az, s.alt));

    const sumRiseAz = sumAbove[0].az;
    const sumSetAz = sumAbove[sumAbove.length - 1].az;
    const sumRiseRim = projectAltAz(sumRiseAz, 0);
    const sumSetRim = projectAltAz(sumSetAz, 0);

    let pathD;

    if (winAbove.length < 2) {
      // Degenerate winter: crescent = summer arc + horizon arc back
      pathD = 'M' + sumRiseRim.x.toFixed(1) + ',' + sumRiseRim.y.toFixed(1);
      sumPts.forEach((p) => {
        pathD += 'L' + p.x.toFixed(1) + ',' + p.y.toFixed(1);
      });
      pathD += 'L' + sumSetRim.x.toFixed(1) + ',' + sumSetRim.y.toFixed(1);

      // Rim arc from sumSet back to sumRise through the sun side (south in the northern one).
      const sweepFlag = shortestArcSweep(sumSetAz, sumRiseAz, obs.lat >= 0) ? 1 : 0;
      pathD +=
        'A' +
        R.toFixed(1) +
        ',' +
        R.toFixed(1) +
        ' 0 0 ' +
        sweepFlag +
        ' ' +
        sumRiseRim.x.toFixed(1) +
        ',' +
        sumRiseRim.y.toFixed(1);
      pathD += 'Z';
    } else {
      // Normal: summer arc → west rim arc → winter arc reversed → east rim arc
      const winPts = winAbove.map((s) => projectAltAz(s.az, s.alt));
      const winRiseAz = winAbove[0].az;
      const winSetAz = winAbove[winAbove.length - 1].az;
      const winRiseRim = projectAltAz(winRiseAz, 0);
      const winSetRim = projectAltAz(winSetAz, 0);

      pathD = 'M' + sumRiseRim.x.toFixed(1) + ',' + sumRiseRim.y.toFixed(1);
      sumPts.forEach((p) => {
        pathD += 'L' + p.x.toFixed(1) + ',' + p.y.toFixed(1);
      });
      pathD += 'L' + sumSetRim.x.toFixed(1) + ',' + sumSetRim.y.toFixed(1);

      // Both rim arcs take the short way round.
      const westSweep = rimArcSweep(sumSetAz, winSetAz);
      const westLarge = rimArcLarge(sumSetAz, winSetAz);
      pathD +=
        'A' +
        R.toFixed(1) +
        ',' +
        R.toFixed(1) +
        ' 0 ' +
        westLarge +
        ' ' +
        westSweep +
        ' ' +
        winSetRim.x.toFixed(1) +
        ',' +
        winSetRim.y.toFixed(1);

      winPts
        .slice()
        .reverse()
        .forEach((p) => {
          pathD += 'L' + p.x.toFixed(1) + ',' + p.y.toFixed(1);
        });
      pathD += 'L' + winRiseRim.x.toFixed(1) + ',' + winRiseRim.y.toFixed(1);

      const eastSweep = rimArcSweep(winRiseAz, sumRiseAz);
      const eastLarge = rimArcLarge(winRiseAz, sumRiseAz);
      pathD +=
        'A' +
        R.toFixed(1) +
        ',' +
        R.toFixed(1) +
        ' 0 ' +
        eastLarge +
        ' ' +
        eastSweep +
        ' ' +
        sumRiseRim.x.toFixed(1) +
        ',' +
        sumRiseRim.y.toFixed(1);
      pathD += 'Z';
    }

    g.appendChild(
      svgEl('path', {
        d: pathD,
        stroke: 'none',
        fill: 'var(--annual-envelope)',
        'fill-opacity': 0.07,
      })
    );
  }

  // SVG arc sweep/large flags for a rim arc from azStart to azEnd. Compass N is -Y and azimuth
  // increases clockwise, matching SVG's sweep=1.
  function rimArcSweep(azStart, azEnd) {
    let delta = azEnd - azStart;
    while (delta < -180) delta += 360;
    while (delta > 180) delta -= 360;

    return delta >= 0 ? 1 : 0;
  }

  function rimArcLarge(azStart, azEnd) {
    let delta = Math.abs(azEnd - azStart);
    if (delta > 180) delta = 360 - delta;
    return delta > 180 ? 1 : 0;
  }

  function shortestArcSweep(azFrom, azTo, isNorth) {
    // The degenerate winter crescent runs through the sun side: south in the northern hemisphere,
    // north in the southern.
    const sunSideAz = isNorth ? 180 : 0;

    let cw = azTo - azFrom;
    if (cw < 0) cw += 360;
    const midCw = (azFrom + cw / 2) % 360;
    let ccw = azFrom - azTo;
    if (ccw < 0) ccw += 360;
    const midCcw = (azTo + ccw / 2) % 360;
    function azDist(a, b) {
      let d = Math.abs(a - b);
      if (d > 180) d = 360 - d;
      return d;
    }
    return azDist(midCw, sunSideAz) < azDist(midCcw, sunSideAz);
  }

  // ---- Main Sync ----

  function _compassRoots() {
    return [_rootBase, _rootLines, _rootRays, _rootCardinals, _rootPlanet, _rootMoon, _rootSun, _rootFx];
  }

  function clearCompass() {
    _compassRoots().forEach((root) => {
      if (root) while (root.firstChild) root.removeChild(root.firstChild);
    });
  }

  function ensureSvg() {
    if (_rootBase) return;
    function build(paneName) {
      const pane = _map.getPane(paneName);
      if (!pane) return null;
      const svg = svgEl('svg', {
        class: 'rays-overlay-svg',
        style: 'position:absolute;left:0;top:0;overflow:visible',
      });
      const root = svgEl('g', { class: 'compass-root leaflet-zoom-animated' });
      svg.appendChild(root);
      pane.appendChild(svg);
      return { svg, root };
    }
    const base = build('observer-compass');
    const lines = build('observer-compass-lines');
    const cards = build('observer-compass-cardinals');
    const planet = build('observer-compass-planet');
    const moon = build('observer-compass-moon');
    const sun = build('observer-compass-sun');
    const fx = build('observer-compass-fx');
    if (!base || !lines || !cards || !planet || !moon || !sun || !fx) return;
    _svgBase = base.svg;
    _rootBase = base.root;
    _svgLines = lines.svg;
    _rootLines = lines.root;

    // The rays lie over the traces in a root of their own, inside the group that carries the mask.
    _raysHost = _svgLines.appendChild(svgEl('g', {}));
    _rootRays = _raysHost.appendChild(svgEl('g', { class: 'compass-root leaflet-zoom-animated' }));
    _buildTextMask(_svgLines);
    _svgCardinals = cards.svg;
    _rootCardinals = cards.root;
    _svgPlanet = planet.svg;
    _rootPlanet = planet.root;
    _svgMoon = moon.svg;
    _rootMoon = moon.root;
    _svgSun = sun.svg;
    _rootSun = sun.root;
    _svgFx = fx.svg;
    _rootFx = fx.root;
  }

  function _doSync() {
    if (!_map) return;
    if (window.LabelCollider) LabelCollider.schedule(); // runs next frame, over the rebuilt text
    clearCompass();
    _hoverRayGroup = null;
    _hoverNameGroup = null;
    _pinRayGroup = null;
    _pinLabelGroup = null;
    _bodyPositions = {};
    if (_hidden) {
      _rebuildLockedLines();
      return;
    }
    const obs = window.currentObserverLatLng;
    if (!obs) return;
    if (typeof Astronomy === 'undefined') return;

    ensureSvg();
    const date = TimeState.current;
    _R = _currentRadiusPx();
    const R = _R;

    const cpTransform = _rootTransform();
    _compassRoots().forEach((root) => {
      if (!root) return;
      root.style.transform = ''; // clear zoom-tween transform for the attribute
      root.setAttribute('transform', cpTransform);
    });

    const aeObs = aeObserver(obs);
    const twilightOn = isLayerOn('twilight');
    const moonOn = isLayerOn('moon');
    const dayStart = new Date(observerMidnightMs(obs, date));

    // The Moon's continuous above-horizon arc (current, or next if down), shared by the trace,
    // rim labels and cardinal fade.
    const moonArc = moonOn ? computeMoonArc(obs, date, aeObs) : null;

    // Rise/set events are shared by the cardinal fade, rim labels and direction-line glyph gating.
    const events = []; // { az, label, timeStr, color, body }
    let sunRiseDate = null,
      sunSetDate = null;
    if (twilightOn) {
      const sunrise = searchRiseSet(Astronomy.Body.Sun, aeObs, +1, dayStart, 1);
      const sunset = searchRiseSet(Astronomy.Body.Sun, aeObs, -1, dayStart, 1);
      sunRiseDate = sunrise ? sunrise.date : null;
      sunSetDate = sunset ? sunset.date : null;
      if (sunrise) {
        const p = bodyAzAlt(Astronomy.Body.Sun, sunrise.date, aeObs);
        events.push({
          az: p.az,
          label: _t('rays.sunrise'),
          timeStr: fmtTime(sunrise.date),
          color: 'var(--sunrise-label)',
          body: 'sun',
          kind: 'rise',
        });
      }
      if (sunset) {
        const p = bodyAzAlt(Astronomy.Body.Sun, sunset.date, aeObs);
        events.push({
          az: p.az,
          label: _t('rays.sunset'),
          timeStr: fmtTime(sunset.date),
          color: 'var(--sunset-label)',
          body: 'sun',
          kind: 'set',
        });
      }
    }
    if (moonArc) {
      if (moonArc.mRise) {
        const p = bodyAzAlt(Astronomy.Body.Moon, moonArc.mRise.date, aeObs);
        events.push({
          az: p.az,
          label: _t('rays.moonrise'),
          timeStr: fmtTime(moonArc.mRise.date),
          color: 'var(--moonrise-label)',
          body: 'moon',
          kind: 'rise',
        });
      }
      if (moonArc.mSet) {
        const p = bodyAzAlt(Astronomy.Body.Moon, moonArc.mSet.date, aeObs);
        events.push({
          az: p.az,
          label: _t('rays.moonset'),
          timeStr: fmtTime(moonArc.mSet.date),
          color: 'var(--moonset-label)',
          body: 'moon',
          kind: 'set',
        });
      }
    }
    const rimAzimuths = events.map((e) => e.az);

    // Ring and envelope go to the base root, all lines to the lines root (so none covers an icon or
    // label), cardinals above them. Glyphs and rim labels split by body so panes stack
    // planet < moon < sun.
    const gEnvelope = svgEl('g', { class: 'envelope' });
    const gRings = svgEl('g', { class: 'rings' });
    const gSunTrace = svgEl('g', { class: 'sun-trace' });
    const gMoonTrace = svgEl('g', { class: 'moon-trace' });
    const gCardinals = svgEl('g', { class: 'cardinals' });
    const gSunRay = svgEl('g', { class: 'dir-lines sun-dir' });
    const gMoonRay = svgEl('g', { class: 'dir-lines moon-dir' });
    const gSunGlyph = svgEl('g', { class: 'body-glyph sun-glyph' });
    const gMoonGlyph = svgEl('g', { class: 'body-glyph moon-glyph' });
    const gPlanets = svgEl('g', { class: 'planet-symbols' });
    const gSunRim = svgEl('g', { class: 'rim-labels sun-rim' });
    const gMoonRim = svgEl('g', { class: 'rim-labels moon-rim' });

    if (twilightOn) {
      drawEnvelope(gEnvelope, R, obs, date.getFullYear());
    }
    _rootBase.appendChild(gEnvelope);

    drawRings(gRings, R);
    _rootBase.appendChild(gRings);

    // Trace colours ramp rise→set, resolved to hex so gradient stops and glyph tint stay identical.
    const cSunRise = _resolveVar('--sunrise-label'),
      cSunSet = _resolveVar('--sunset-label');
    const cMoonRise = _resolveVar('--moonrise-label'),
      cMoonSet = _resolveVar('--moonset-label');
    let sunGrad = null,
      moonGrad = null;

    if (twilightOn) {
      const sunSamples = sampleBodyPath(Astronomy.Body.Sun, obs, date);
      const sunSegs = aboveHorizonSegments(sunSamples);
      sunGrad = addTraceGradient(gSunTrace, 'obs-sun-trace-grad', sunSegs, cSunRise, cSunSet);
      drawTrace(gSunTrace, sunSegs, sunGrad ? sunGrad.url : cSunRise, 2.4, 5.2, null);
    }
    _rootLines.appendChild(gSunTrace);

    if (moonArc) {
      moonGrad = addTraceGradient(gMoonTrace, 'obs-moon-trace-grad', moonArc.segs, cMoonRise, cMoonSet);
      drawTrace(gMoonTrace, moonArc.segs, moonGrad ? moonGrad.url : cMoonRise, 2.0, 4.8, null);
    }
    _rootLines.appendChild(gMoonTrace);

    // Cardinals sit in their own root above the lines so a ray never covers a letter.
    const cardinalEls = drawCardinals(gCardinals, R, rimAzimuths);
    _rootCardinals.appendChild(gCardinals);

    // Keep-out quads of the rim barbs: a resting direction ray fades where it runs under one.
    const barbQuads = _barbQuads(events, R);

    // Cached so the pin/hover extended rays, rebuilt elsewhere, fade at rim barbs too.
    _barbQuadsCache = barbQuads;

    // The glyph shows only inside the labelled rise/set window (null falls back to alt>0 for polar
    // day and night), so it appears exactly when the rim rise label does.
    if (twilightOn) {
      const sunShow = inRiseSetWindow(date, sunRiseDate, sunSetDate);
      drawDirectionLine(
        gSunRay,
        gSunGlyph,
        Astronomy.Body.Sun,
        date,
        aeObs,
        'var(--sun-trace)',
        0.7,
        'sun',
        sunShow,
        sunGrad,
        barbQuads
      );
    }
    if (moonOn) {
      const moonShow = inRiseSetWindow(
        date,
        moonArc && moonArc.mRise && moonArc.mRise.date,
        moonArc && moonArc.mSet && moonArc.mSet.date
      );
      drawDirectionLine(
        gMoonRay,
        gMoonGlyph,
        Astronomy.Body.Moon,
        date,
        aeObs,
        'var(--moon-trace)',
        0.7,
        'moon',
        moonShow,
        moonGrad,
        barbQuads
      );
    }
    _rootRays.appendChild(gMoonRay);
    _rootRays.appendChild(gSunRay);
    _rootMoon.appendChild(gMoonGlyph);
    _rootSun.appendChild(gSunGlyph);

    drawPlanetSymbols(gPlanets, R, date, aeObs);
    _rootPlanet.appendChild(gPlanets);

    // Appended after the glyphs so rim labels render on top. The pin/hover rays and the pseudo-body
    // registration below run later, so the rim text is in the DOM when _labelQuads reads it.
    events.forEach((e) => {
      e._labelG = drawRimLabel(e.body === 'sun' ? gSunRim : gMoonRim, R, e.az, e.label, e.timeStr, e.color);
    });
    _rootSun.appendChild(gSunRim);
    _rootMoon.appendChild(gMoonRim);

    // Rise/set rim points register as hover-only pseudo-bodies, giving them the same hit target
    // and screen-edge ray as body glyphs.
    events.forEach((e) => {
      const pt = projectAltAz(e.az, 0);

      // Hit area is the rim label's bbox (barb and both label rows) shifted by pt, a compass-local
      // rect in the same space as the fx-pane hit targets.
      let hitRect = null;
      if (e._labelG) {
        try {
          const bb = e._labelG.getBBox();
          if (bb && bb.width > 0 && bb.height > 0)
            hitRect = { x: pt.x + bb.x - 3, y: pt.y + bb.y - 3, w: bb.width + 6, h: bb.height + 6 };
        } catch (_) {}
      }
      _bodyPositions[e.body + ':' + e.kind] = {
        x: pt.x,
        y: pt.y,
        az: e.az,
        alt: 0,
        tint: e.color,
        name: e.label,
        glyphId: e.body + ':' + e.kind,
        isEvent: true,
        hitRect: hitRect,
      };
    });

    // Cardinal letters register as pseudo-bodies too: alt:null (no altitude) and isEvent:true skip
    // the elevation readout and the duplicate name label. gCardinals is in the DOM for getBBox.
    cardinalEls.forEach((c) => {
      const pt = projectAltAz(c.az, 0);
      let hitRect = null;
      try {
        const bb = c.el.getBBox();
        if (bb && bb.width > 0 && bb.height > 0)
          hitRect = { x: bb.x - 4, y: bb.y - 4, w: bb.width + 8, h: bb.height + 8 };
      } catch (_) {}
      _bodyPositions['cardinal:' + c.key] = {
        x: pt.x,
        y: pt.y,
        az: c.az,
        alt: null,
        tint: c.fill,
        name: c.label,
        glyphId: 'cardinal:' + c.key,
        isEvent: true,
        hitRect: hitRect,
      };
    });

    // Hover and pinned rays go to the rays root; their names, azimuth tags and hit targets go to
    // the fx root above every glyph and label. Pins rebuild every sync because bodies move.
    _hoverRayGroup = svgEl('g', { class: 'compass-hover-ray' });
    _hoverNameGroup = svgEl('g', { class: 'compass-hover' });
    _pinRayGroup = svgEl('g', { class: 'compass-pin-ray' });
    _pinLabelGroup = svgEl('g', { class: 'compass-pin' });
    _rootRays.appendChild(_pinRayGroup);
    _rootRays.appendChild(_hoverRayGroup);
    _rootFx.appendChild(_pinLabelGroup);
    _rootFx.appendChild(_hoverNameGroup);
    _renderPins();
    _buildInteraction();
    if (_hoveredBodyId) {
      if (_bodyPositions[_hoveredBodyId]) {
        _applyHover();
      } else {
        _hoveredBodyId = null;
      }
    }

    // Locked lines follow moving bodies, so they rebuild every sync.
    _rebuildLockedLines();

    _placeName(); // the compass may have changed its size
  }

  function sync() {
    if (_frame) return;
    _frame = setTimeout(() => {
      _frame = null;
      _doSync();
    }, 0);
  }

  // Moves the roots during drag without a rebuild. MUST NOT clear style.transform: Leaflet fires
  // 'move' at the end of an animated zoom, and clearing the scale there flashes the old radius
  // until _doSync rebuilds.
  function _reposition() {
    _placeName();
    _syncHome();
    if (!_map || !_rootBase || !window.currentObserverLatLng) return;
    const cpTransform = _rootTransform();
    _compassRoots().forEach((root) => root && root.setAttribute('transform', cpTransform));
    if (_onGlobe()) _placeTextMask(cpTransform);
  }

  // ---- Way Back To The Pin ----

  // The pin counts as in the middle within this share of the view's shorter side.
  const HOME_SLACK = 0.25;

  const HomeControl = L.Control.extend({
    options: { position: 'topright' },
    onAdd: function () {
      const box = L.DomUtil.create('div', 'home-control layer-toggle-control');
      _homeBtn = L.DomUtil.create('button', 'layer-btn', box);
      _homeBtn.type = 'button';
      _homeBtn.dataset.i18nAria = 'map.home';
      _homeBtn.dataset.i18nTitle = 'map.home';
      _homeBtn.setAttribute('aria-label', _t('map.home'));
      _homeBtn.dataset.tip = _t('map.home');
      _homeBtn.innerHTML =
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
        'stroke-linecap="round" aria-hidden="true">' +
        '<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5"/></svg>';
      _homeBtn.addEventListener('click', _goHome);
      L.DomEvent.disableClickPropagation(box);
      box.hidden = true;
      return box;
    },
  });

  function addHomeButton(map) {
    new HomeControl().addTo(map);
  }

  function _goHome() {
    const obs = window.currentObserverLatLng;
    if (!obs) return;
    if (_onGlobe()) Globe.turnTo(obs.lat, obs.lng);
    else {
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      _map.panTo([obs.lat, obs.lng], { animate: !still });
    }
  }

  // The button stands while there is a pin; `is-near` marks one that has nowhere to go.
  function _syncHome() {
    if (!_homeBtn) return;
    const box = _homeBtn.parentNode;
    const obs = window.currentObserverLatLng;
    if (box.hidden !== !obs) {
      box.hidden = !obs;
      if (window.__syncToolbar) window.__syncToolbar();
    }
    if (!obs) return;
    const p = _pose();
    const size = _map.getSize();
    const mid = _onGlobe() ? Globe.centre() : size.divideBy(2);
    const reach = HOME_SLACK * Math.min(size.x, size.y);
    box.classList.toggle('is-near', p.depth > 0 && Math.hypot(p.x - mid.x, p.y - mid.y) < reach);
  }

  // ---- Globe View Access ----

  // Called for every globe frame: puts the pin, the compass and the locked line where the turned
  // globe has them.
  function follow() {
    if (_marker && window.currentObserverLatLng) {
      const p = _pose();
      const el = _marker.getElement();
      L.DomUtil.setPosition(el, L.point(p.x, p.y));
      if (_cardBtn) L.DomUtil.setPosition(_cardBtn.getElement(), L.point(p.x, p.y));

      // The plumb bob stands upright; the locked star lies flat with the compass around it.
      if (_locked) el.firstElementChild.style.transform = 'matrix(' + p.m.join() + ',0,0)';
    }
    _reposition();
    _placeGlobeLine();
  }

  // Rebuilds at once, when the panes change hands between the flat map and the globe.
  function refresh() {
    _updateMarkerIcon(); // a fresh icon carries no tilt
    _doSync();
    if (_onGlobe()) follow();
  }

  // Container px kept clear of the globe's own labels, as { x, y, w, h } about the centre, or null.
  function footprint() {
    if (!_marker || !window.currentObserverLatLng) return null;
    const p = _pose();
    if (p.depth <= 0) return null;
    if (!_locked || _hidden) return { x: p.x - 12, y: p.y - 32, w: 24, h: 36 };
    const reach = _R + 26; // ring plus the cardinal letters
    const w = reach * Math.hypot(p.m[0], p.m[2]);
    const h = reach * Math.hypot(p.m[1], p.m[3]);
    return { x: p.x - w, y: p.y - h, w: 2 * w, h: 2 * h };
  }

  // A click on the unlocked pin places it again, as on the flat map; false when `pt` misses it.
  function clickPin(pt) {
    if (_locked) return false;
    const box = footprint();
    if (!box || pt.x < box.x || pt.x > box.x + box.w || pt.y < box.y || pt.y > box.y + box.h) return false;
    const ll = _marker.getLatLng();
    place(ll.lat, ll.lng);
    return true;
  }

  // The compass radius follows horizonRadiusPx(), not the map's 2^Δz scale, so the scale is the
  // radius ratio and the translate is the observer's target layer point. _doSync clears this
  // inline transform at rest.
  function _animateZoom(ev) {
    if (!_map || !_rootBase || _onGlobe()) return;
    const obs = window.currentObserverLatLng;
    if (!obs) return;
    const target = _map._latLngToNewLayerPoint(L.latLng(obs.lat, obs.lng), ev.zoom, ev.center);
    const scale = horizonRadiusPx(ev.zoom) / _R;
    const t = 'translate(' + target.x + 'px,' + target.y + 'px) scale(' + scale + ')';
    _compassRoots().forEach((root) => {
      if (root) root.style.transform = t;
    });
  }

  // ---- Compass Lifecycle ----

  function _compassInit(map) {
    _map = map;
    if (window.LabelCollider) LabelCollider.addKeepOut(COMPASS_TEXT_SEL + ', .compass-name-label, .pin-name span');
    if (typeof TimeState !== 'undefined') {
      TimeState.subscribe(() => sync());
    }

    // Localized cardinal letters and rim labels rebuild on language change.
    if (typeof I18n !== 'undefined' && I18n.subscribe) {
      I18n.subscribe(() => sync());
    }
    map.on('move', _reposition); // smooth follow during drag
    map.on('zoomanim', _animateZoom); // glide compass during zoom tween, no blanking
    map.on('zoomend moveend', sync);
    map.on('resize', sync); // narrow-screen radius cap follows the viewport

    function watchButtons() {
      document.querySelectorAll('.layer-btn').forEach((btn) => {
        new MutationObserver(() => sync()).observe(btn, {
          attributes: true,
          attributeFilter: ['aria-pressed'],
        });
      });
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', watchButtons);
    } else {
      setTimeout(watchButtons, 0);
    }
  }

  function _compassHide() {
    _hidden = true;
    _hoveredBodyId = null;
    _pinnedBodyIds.clear();
    _clearLockedLines();
    sync();
  }

  function _compassShow() {
    _hidden = false;
    sync();
  }

  function _compassClear() {
    _hidden = true;
    _hoveredBodyId = null;
    _pinnedBodyIds.clear();
    _hoverRayGroup = null;
    _hoverNameGroup = null;
    _pinRayGroup = null;
    _pinLabelGroup = null;
    _clearLockedLines();
    window.currentObserverLatLng = null;
    clearCompass();
  }

  return {
    init,
    place,
    clear,
    lock,
    unlock,
    isLocked,
    lockAndShowCompass,
    toggleGreatCircleTo,
    refresh,
    follow,
    clickPin,
    menuAt,
    footprint,
    offerCard,
    showName,
    addHomeButton,
  };
})();
