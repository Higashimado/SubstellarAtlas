/**
 * planet-events.js — global planetary-events catalog for the left sidebar list.
 *
 * Loads data/planet-events/planet-events.json and exposes a windowed chronological controller
 * with the same contract as Eclipse.makeListController.
 * Global ephemeris only; no per-observer visibility.
 *
 * Public API (PlanetEvents): init(map), ready(cb), makeListController(), isReady(), cometName(id)
 */

const PlanetEvents = (() => {
  let _events = [];
  let _loaded = false;
  let _callbacks = [];

  // Comet id ('comet:12p') → display label ('Pons-Brooks (12P)'), read from the `cname` field of
  // the catalog's comet events.
  const _cometNames = {};

  // ---- Data Loading ----

  function loadData(cb) {
    if (_loaded) {
      cb && cb();
      return;
    }
    _callbacks.push(cb);
    if (_callbacks.length > 1) return;
    fetch('data/planet-events/planet-events.json')
      .then((r) => r.json())
      .then((arr) => {
        _events = Array.isArray(arr) ? arr : [];

        // Parse each event's time once, since the list cursor compares it on every open.
        for (const e of _events) {
          e._timeMs = Date.parse(e.time);
          if (e.cname && e.bodies && e.bodies[0]) _cometNames[e.bodies[0]] = e.cname;
        }
        _events.sort((a, b) => a._timeMs - b._timeMs);
        _loaded = true;
        _callbacks.forEach((fn) => fn && fn());
        _callbacks = [];
      })
      .catch((err) => {
        console.warn('[PlanetEvents] data load failed:', err);
        _callbacks = [];
      });
  }

  function init(_map) {
    // The map argument exists for symmetry with Eclipse.init; this module draws no overlay. The
    // catalog loads on the first ready(), when the events list first opens, so a visit that never
    // opens it neither downloads nor parses it.
  }

  function ready(cb) {
    loadData(cb);
  }

  // ---- List Controller ----

  // Chronological window over all events, with the cursor at the first event not before the
  // current TimeState. Same contract as Eclipse.makeListController.
  const INITIAL_BEFORE = 10;
  const INITIAL_AFTER = 10;
  const PAGE_SIZE = 20;
  const MAX_WINDOW = 60;

  function makeListController() {
    // The array the window indexes into: the full catalog, or the subset once setFilter narrows
    // it. Window over the subset so a sparse body (comets) still fills the panel.
    let all = _events;

    // Seek target: starts at now; setFilter re-anchors it to the mid-window event.
    let anchorMs = TimeState.current.getTime();
    let cursor = 0;
    let start = 0;
    let end = 0;

    // No upcoming event leaves the cursor past the end.
    function seek(ms) {
      cursor = all.findIndex((e) => e._timeMs >= ms);
      if (cursor === -1) cursor = all.length;
    }

    function recenter() {
      start = Math.max(0, cursor - INITIAL_BEFORE);
      end = Math.min(all.length, cursor + INITIAL_AFTER);
    }

    seek(anchorMs);
    recenter();

    return {
      seek,
      recenter,

      // Whether the window holds the cursor; past the last event counts when that event is loaded.
      cursorLoaded: () => cursor >= start && (cursor < end || end === all.length),
      events: () => all.slice(start, end),
      total: () => all.length,
      cursorInWin: () => cursor - start,
      canLoadEarlier: () => start > 0,
      canLoadLater: () => end < all.length,
      loadEarlier(n = PAGE_SIZE) {
        start = Math.max(0, start - n);
      },
      loadLater(n = PAGE_SIZE) {
        end = Math.min(all.length, end + n);
      },
      windowSize: () => end - start,
      maxWindow: () => MAX_WINDOW,
      trimEarlier(n) {
        const t = Math.min(n, end - start);
        start += t;
        return t;
      },
      trimLater(n) {
        const t = Math.min(n, end - start);
        end -= t;
        return t;
      },
      // Re-window over the events passing `pred` (null = full catalog), anchored at the current
      // window's midpoint.
      setFilter(pred) {
        const anchor = all[Math.min(all.length - 1, (start + end) >> 1)];
        if (anchor) anchorMs = anchor._timeMs;
        all = pred ? _events.filter(pred) : _events;
        seek(anchorMs);
        recenter();
      },
    };
  }

  // Comet display label for a 'comet:<designation>' id; null before load or for an unknown id.
  function cometName(id) {
    return _cometNames[id] || null;
  }

  return {
    init,
    ready,
    makeListController,
    isReady: () => _loaded,
    cometName,
  };
})();
