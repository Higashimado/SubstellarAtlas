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

    p.set('v', c.lat.toFixed(4) + ',' + c.lng.toFixed(4) + ',' + map.getZoom());

    if (typeof TimeState !== 'undefined') {
      if (!TimeState.isPlaying()) {
        // Keep sub-second precision of t (toFixed(3)); truncating to whole seconds shifts the
        // terminator on reload. Parsing MUST use parseFloat.
        const tSec = TimeState.current.getTime() / 1000;
        p.set('t', String(parseFloat(tSec.toFixed(3))));
      }
      if (TimeState.timezone) p.set('tz', TimeState.timezone);
    }

    _emitParam(p, 'base');
    _emitParam(p, 'cloud');

    if (typeof Sky !== 'undefined') {
      const m = Sky.getMode();
      if (m !== 'off') p.set('stars', m);
    }

    const on = Object.keys(_layers).filter((k) => _layers[k].isOn());
    if (on.length) p.set('layers', on.join(','));

    _emitParam(p, 'traj');

    // The compass lock flag c travels as the third field of obs (obs=lat,lng,1).
    if (window.currentObserverLatLng) {
      const o = window.currentObserverLatLng;
      const locked = _params['c'] && _params['c'].get ? _params['c'].get() : null;
      p.set('obs', o.lat.toFixed(4) + ',' + o.lng.toFixed(4) + (locked === '1' ? ',1' : ''));
    }

    _emitParam(p, 'list');
    _emitParam(p, 'ecl');
    _emitParam(p, 'shadow');
    _emitParam(p, 'pev');

    _emitParam(p, 'panel');

    return p;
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
      const lat = parts[0];
      const lng = parts[1];
      const z = parts[2];
      if (!isNaN(lat) && !isNaN(lng)) {
        map.setView([lat, lng], isNaN(z) ? map.getZoom() : z);
      }
    }

    const t = parseFloat(p.get('t')); // MUST be parseFloat: t carries milliseconds
    if (!isNaN(t) && typeof TimeState !== 'undefined') {
      TimeState.setTime(new Date(Math.round(t * 1000))); // rounds away float multiplication drift
    }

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

    const stars = p.get('stars');
    if (stars && typeof Sky !== 'undefined') {
      Sky.setMode(stars);
      if (typeof Asterism !== 'undefined') {
        if (stars === 'off') Asterism.hide();
        else Asterism.show();
      }
    }

    // Apply after view and time so trajectories anchor to the permalink instant.
    const traj = p.get('traj');
    if (traj && _params['traj'] && _params['traj'].set) _params['traj'].set(traj);

    // obs MUST precede the compass flag (the compass attaches to the observer marker) and panel.
    // The optional third field is the compass lock: obs=lat,lng[,1]; standalone c=1 also works.
    const obs = p.get('obs');
    if (obs) {
      const parts = obs.split(',');
      const oLat = Number(parts[0]);
      const oLng = Number(parts[1]);
      if (!isNaN(oLat) && !isNaN(oLng) && typeof window.enterLocationMode === 'function') {
        window.enterLocationMode(oLat, oLng);
      }
      if (parts[2] === '1' && _params['c'] && _params['c'].set) _params['c'].set('1');
    }

    if (!obs && p.get('c') === '1' && _params['c'] && _params['c'].set) _params['c'].set('1');

    const panel = p.get('panel');
    if (panel && _params['panel'] && _params['panel'].set) _params['panel'].set(panel);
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
    history.replaceState(null, '', url);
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
