/** i18n.js — Centralized UI string translation system. */

const I18n = (() => {
  // Each code MUST equal its URL path segment and its top-level directory name.
  const SUPPORTED = ['zh-Hans', 'zh-Hant', 'en', 'fr', 'es', 'it', 'ja'];
  const FALLBACK = 'zh-Hans'; // fills strings missing from the active dictionary

  // An explicit language pick persists here; detectLocale ranks it above browser language.
  const STORE_KEY = 'substellaratlas.locale';

  let _locale = FALLBACK;
  let _dict = {};
  let _fallbackDict = {};
  let _subs = [];
  let _ready = false;
  let _dictVersion = 0;

  function t(key, params) {
    let str = _dict[key] ?? _fallbackDict[key];
    if (str == null) return key;
    if (params) {
      for (const k of Object.keys(params)) {
        str = str.replace(new RegExp('\\{' + k + '\\}', 'g'), params[k]);
      }
    }
    return str;
  }

  // Definition for `glossary.<slug>`, or '' when the slug has no entry.
  function gloss(slug, params) {
    const key = 'glossary.' + slug;
    let str = _dict[key] ?? _fallbackDict[key];
    if (str == null) return '';
    if (params) {
      for (const k of Object.keys(params)) {
        str = str.replace(new RegExp('\\{' + k + '\\}', 'g'), params[k]);
      }
    }
    return str;
  }

  // Escaped ` data-gloss="…"` for an open tag, or '' when the slug is unknown.
  // The leading space is deliberate: call sites concatenate it straight after the tag name.
  function glossAttr(slug, params) {
    const str = gloss(slug, params);
    if (!str) return '';
    const esc = str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    return ' data-gloss="' + esc + '"';
  }

  // Bump ?v= whenever any data/i18n/*/ui.json changes, or browsers keep serving the cached copy.
  // Every reader of ui.json goes through here so one bump reaches all of them.
  function dictUrl(locale) {
    return 'data/i18n/' + locale + '/ui.json?v=1';
  }

  async function _loadDict(locale) {
    const url = dictUrl(locale);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error('i18n load failed: ' + url);
    return resp.json();
  }

  async function init(locale) {
    _locale = SUPPORTED.includes(locale) ? locale : FALLBACK;
    try {
      _dict = await _loadDict(_locale);
      if (_locale !== FALLBACK) {
        _fallbackDict = await _loadDict(FALLBACK);
      } else {
        _fallbackDict = _dict;
      }
    } catch (e) {
      console.warn('[i18n] init failed, using keys as fallback', e);
      _dict = {};
      _fallbackDict = {};
    }
    _ready = true;
  }

  async function setLocale(locale) {
    if (!SUPPORTED.includes(locale)) return;

    // Stored before the fetch: setLocale is reached only by an explicit pick or a /lang/ path.
    try {
      localStorage.setItem(STORE_KEY, locale);
    } catch (e) {
      // Storage disabled: the preference does not persist.
    }
    if (locale === _locale && _ready) return;
    _locale = locale;
    let dict = null;
    try {
      dict = await _loadDict(locale);
      if (locale !== FALLBACK && !Object.keys(_fallbackDict).length) {
        _fallbackDict = await _loadDict(FALLBACK);
      }
    } catch (e) {
      console.warn('[i18n] setLocale failed for', locale, e);
    }

    // Another language was picked while this one loaded; its own call finishes the switch.
    if (_locale !== locale) return;
    if (dict) {
      _dict = dict;
      if (locale === FALLBACK) _fallbackDict = dict;
      _dictVersion++;
    }
    document.documentElement.lang = _locale.startsWith('zh') ? 'zh' : _locale;
    _subs.forEach((fn) => {
      try {
        fn(_locale);
      } catch (e) {
        console.error(e);
      }
    });
  }

  function getLocale() {
    return _locale;
  }

  // Changes whenever t() starts returning other strings. A cache of rendered text MUST key on this:
  // getLocale() already names the new language while its strings are still loading, so a redraw in
  // between would file the old text under the new language.
  function dictVersion() {
    return _dictVersion;
  }

  function isZh() {
    return _locale === 'zh-Hans' || _locale === 'zh-Hant';
  }

  function isZhOrJa() {
    return _locale === 'zh-Hans' || _locale === 'zh-Hant' || _locale === 'ja';
  }

  function subscribe(fn) {
    _subs.push(fn);
  }

  function applyDOM() {
    document.documentElement.lang = _locale.startsWith('zh') ? 'zh' : _locale;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria));
    });

    // Name hints use data-tip (js/glossary-tip.js); never set a native title.
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      el.dataset.tip = t(el.dataset.i18nTitle);
    });
  }

  function detectLocale() {
    const params = new URLSearchParams(location.search);
    const urlLang = params.get('lang');
    if (urlLang === 'zh' || urlLang === 'zh-CN') return 'zh-Hans';
    if (urlLang && SUPPORTED.includes(urlLang)) return urlLang;

    // A stored explicit pick outranks browser language; a /lang/ path still overrides it later
    // through applyFromURL and setLocale.
    try {
      const stored = localStorage.getItem(STORE_KEY);
      if (stored && SUPPORTED.includes(stored)) return stored;
    } catch (e) {
      // Storage unavailable: fall through to navigator detection.
    }
    const nav = (navigator.language || '').toLowerCase();
    if (nav.startsWith('zh')) {
      if (/^zh[_-](tw|hk|mo|hant)/i.test(nav)) return 'zh-Hant';
      return 'zh-Hans';
    }
    if (nav.startsWith('ja')) return 'ja';
    if (nav.startsWith('fr')) return 'fr';
    if (nav.startsWith('es')) return 'es';
    if (nav.startsWith('it')) return 'it';
    if (nav.startsWith('en')) return 'en';

    // Unsupported browser languages get English, never FALLBACK.
    return 'en';
  }

  return {
    t,
    gloss,
    glossAttr,
    init,
    setLocale,
    getLocale,
    dictVersion,
    isZh,
    isZhOrJa,
    subscribe,
    detectLocale,
    applyDOM,
    dictUrl,
    SUPPORTED,
  };
})();
