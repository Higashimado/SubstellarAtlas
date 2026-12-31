/** state.js — AppState: URL permalink serialization & layer registry. */

const AppState = (() => {
  const _layers = {};
  const _params = {};
  let _debounceTimer = null;
  let _watching = false;

  const SUPPORTED_LANGS = ['zh-Hans', 'zh-Hant', 'en', 'fr', 'es', 'it', 'ja'];

  // Path-segment alternation; the segment equals the locale code. zh and zh-CN are accepted
  // as zh-Hans. The longer zh-* forms MUST precede bare zh.
  const LANG_PATH_GROUP = '(?:zh-Hans|zh-Hant|zh-CN|zh|en|fr|es|it|ja)';

  function registerLayer(key, handlers) {
    _layers[key] = handlers;
  }

  function isLayerOn(key) {
    const h = _layers[key];
    return !!(h && h.isOn && h.isOn());
  }

  // handlers.get() returns the string to encode (null/undefined omits it); set(v) restores.
  function registerParam(key, handlers) {
    _params[key] = handlers;
  }

  function _emitParam(p, key) {
    const h = _params[key];
    if (!h || !h.get) return;
    const v = h.get();
    if (v != null && v !== '') p.set(key, v);
  }

  function serialize() {
    const map = window.appMap || window.__map;
    if (!map) return new URLSearchParams();
    const c = map.getCenter();
    const p = new URLSearchParams();

    // Longitudes are written folded into ±180; restoring picks the world copy again.
    p.set('v', c.lat.toFixed(4) + ',' + GeoUtils.normLng(c.lng).toFixed(4) + ',' + map.getZoom());

    if (typeof TimeState !== 'undefined') {
      // A playing or following clock is left out, so the link opens on the reader's present.
      if (!TimeState.isPlaying() && !TimeState.isFollowing()) {
        // Keep sub-second precision of t (toFixed(3)); truncating to whole seconds shifts the
        // terminator on reload. Parsing MUST use parseFloat.
        const tSec = TimeState.current.getTime() / 1000;
        p.set('t', String(parseFloat(tSec.toFixed(3))));
      }
      if (TimeState.timezone) p.set('tz', TimeState.timezone);
    }

    _emitParam(p, 'base');
    _emitParam(p, 'cloud');

    _emitParam(p, 'stars');

    const on = Object.keys(_layers).filter((k) => _layers[k].isOn());
    if (on.length) p.set('layers', on.join(','));

    _emitParam(p, 'traj');
    _emitParam(p, 'ev');

    // The compass lock flag c travels as the third field of obs (obs=lat,lng,1).
    if (window.currentObserverLatLng) {
      const o = window.currentObserverLatLng;
      const locked = _params['c'] && _params['c'].get ? _params['c'].get() : null;
      p.set('obs', o.lat.toFixed(4) + ',' + GeoUtils.normLng(o.lng).toFixed(4) + (locked === '1' ? ',1' : ''));
    }

    _emitParam(p, 'list');
    _emitParam(p, 'ecl');
    _emitParam(p, 'shadow');
    _emitParam(p, 'pev');

    _emitParam(p, 'panel');
    _emitParam(p, 'globe');

    return p;
  }

  // Whether (lat, lng) lies on the map, whose longitudes run from −200° to +520°.
  function _isMapPoint(lat, lng) {
    return Math.abs(lat) <= 90 && lng >= -200 && lng <= 520;
  }

  // The world copy of a view centre that the map's side bounds leave in place: near the date line
  // at low zoom, the copy nearest Greenwich would be pushed sideways.
  function _viewLng(map, lng, zoom) {
    const half = (map.getSize().x / 2) * (360 / (256 * Math.pow(2, zoom)));
    if (lng - half < -200 && lng + 360 + half <= 520) return lng + 360;
    return lng;
  }

  function applyFromURL() {
    const p = new URLSearchParams(location.search);

    // Language comes from the path segment or ?lang=. Apply it BEFORE the early-out below:
    // a bare /fr/ link carries no query params.
    const pathForLang = location.pathname.replace(/index\.html$/, '');
    const pathLangMatch = pathForLang.match(new RegExp('/(' + LANG_PATH_GROUP + ')/?$'));
    let lang = pathLangMatch ? pathLangMatch[1] : p.get('lang');
    if (lang === 'zh' || lang === 'zh-CN') lang = 'zh-Hans';
    if (lang && SUPPORTED_LANGS.indexOf(lang) !== -1 && typeof I18n !== 'undefined') {
      I18n.setLocale(lang);
    }

    if (!p.toString()) return;

    const map = window.appMap || window.__map;

    const v = p.get('v');
    if (v && map) {
      const parts = v.split(',').map(Number);
      const z = parts[2];

      // No animation: one started in a background tab stays unfinished until the tab is shown.
      if (_isMapPoint(parts[0], parts[1])) {
        const zoom = isNaN(z) ? map.getZoom() : z;
        map.setView([parts[0], _viewLng(map, parts[1], zoom)], zoom, { animate: false });
      }
    }

    const t = parseFloat(p.get('t')); // MUST be parseFloat: t carries milliseconds
    const when = new Date(Math.round(t * 1000)); // rounds away float multiplication drift
    if (!isNaN(when.getTime()) && typeof TimeState !== 'undefined') TimeState.setTime(when);

    const tz = p.get('tz');
    if (tz && typeof TimeState !== 'undefined' && TimeState.setTimezone) {
      TimeState.setTimezone(tz);
    }

    const base = p.get('base');
    if (_params['base'] && _params['base'].set) _params['base'].set(base || 'carto');

    // Restore before the layers below so the cloud group comes on with the chosen source.
    // Absent means the default is already in place.
    const cloud = p.get('cloud');
    if (cloud && _params['cloud'] && _params['cloud'].set) _params['cloud'].set(cloud);

    // Restore before the layers below: the filters are read while a list's DOM is built.
    for (const key of ['list', 'ecl', 'shadow', 'pev']) {
      const val = p.get(key);
      if (val && _params[key] && _params[key].set) _params[key].set(val);
    }

    const layerStr = p.get('layers');
    if (layerStr) {
      const want = new Set(layerStr.split(','));
      for (const [key, h] of Object.entries(_layers)) {
        if (want.has(key) && !h.isOn()) h.setOn(true);
        else if (!want.has(key) && h.isOn()) h.setOn(false);
      }
    }

    // Apply after view, time and layers: trajectories anchor to the permalink instant, and the
    // selected eclipse needs its layer.
    for (const key of ['stars', 'traj', 'ev']) {
      const val = p.get(key);
      if (val && _params[key] && _params[key].set) _params[key].set(val);
    }

    // obs MUST precede the compass flag (the compass attaches to the observer marker) and panel.
    // The optional third field is the compass lock: obs=lat,lng[,1]; standalone c=1 also works.
    const obs = p.get('obs');
    if (obs) {
      const parts = obs.split(',');
      const oLat = Number(parts[0]);
      const oLng = Number(parts[1]);
      if (_isMapPoint(oLat, oLng) && typeof window.enterLocationMode === 'function') {
        // The pin goes on the world copy nearest the view, so that both arrive together.
        const near = map ? oLng + 360 * Math.round((map.getCenter().lng - oLng) / 360) : oLng;
        window.enterLocationMode(oLat, _isMapPoint(oLat, near) ? near : oLng);
      }
      if (parts[2] === '1' && _params['c'] && _params['c'].set) _params['c'].set('1');
    }

    if (!obs && p.get('c') === '1' && _params['c'] && _params['c'].set) _params['c'].set('1');

    const panel = p.get('panel');
    if (panel && _params['panel'] && _params['panel'].set) _params['panel'].set(panel);

    // Last: the globe opens on the view the steps above have set.
    const globe = p.get('globe');
    if (globe && _params['globe'] && _params['globe'].set) _params['globe'].set(globe);
  }

  function _basePath() {
    let path = location.pathname.replace(/index\.html$/, '');

    // Strip ALL trailing language segments, so nested /it/it/ collapses to /.
    path = path.replace(new RegExp('(?:/' + LANG_PATH_GROUP + ')+/?$'), '/');
    if (!path.endsWith('/')) path += '/';
    return path;
  }

  function _writeURL() {
    const qs = serialize().toString();
    const base = _basePath();
    const lang = typeof I18n !== 'undefined' ? I18n.getLocale() : 'zh-Hans';

    // Every language carries a /lang/ prefix equal to the locale code; there is no bare root.
    const url = base + lang + '/' + (qs ? '?' + qs : '');
    history.replaceState(history.state, '', url); // the phone sheet marks its own entry
  }

  function _scheduleWrite() {
    // Leading throttle: never clear and rearm the timer. serialize() reads live state when
    // it fires, and zoom and playback emit thousands of events.
    if (_debounceTimer) return;
    _debounceTimer = setTimeout(() => {
      _debounceTimer = null;
      _writeURL();
    }, 500);
  }

  function startWatching() {
    if (_watching) return;
    _watching = true;
    const map = window.appMap || window.__map;
    if (map) {
      map.on('moveend zoomend', _scheduleWrite);
      map.on('layeradd layerremove', _scheduleWrite);
    }
    if (typeof TimeState !== 'undefined') {
      TimeState.subscribe(_scheduleWrite);
    }
    if (typeof I18n !== 'undefined') {
      I18n.subscribe(_scheduleWrite);
    }
  }

  function setLayerOn(key, on) {
    const h = _layers[key];
    if (h && h.setOn) h.setOn(on);
  }

  return {
    registerLayer,
    isLayerOn,
    setLayerOn,
    registerParam,
    serialize,
    applyFromURL,
    startWatching,
    touch: _scheduleWrite,
  };
})();
