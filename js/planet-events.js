/**
 * planet-events.js — global planetary-events catalog for the left sidebar list.
 *
 * Loads data/planet-events/planet-events.json and exposes a windowed chronological controller
 * with the same contract as Eclipse.makeListController.
 * Global ephemeris only; no per-observer visibility.
 *
 * Public API (PlanetEvents): init(map), ready(cb), makeListController(), isReady(), decode(table)
 */

const PlanetEvents = (() => {
  let _events = [];
  let _loaded = false;
  let _callbacks = [];

  // ---- Data Loading ----

  // Expands the columnar catalog into event records: `t` holds differences in seconds, `type`,
  // `body` and `con` index the dictionaries, and each sparse column lists the gaps between the
  // events that carry its field.
  function decode(table) {
    let sec = 0;
    const events = table.t.map((step, i) => {
      sec += step;
      const [type, cat] = table.types[table.type[i]];
      const bodies = table.bodySets[table.body[i]];
      const time = new Date(sec * 1000).toISOString().replace('.000Z', 'Z');
      const con = table.cons[table.con[i]];
      return { type, cat, time, date: time.slice(0, 10), bodies, primary: bodies[0], con, _timeMs: sec * 1000 };
    });
    for (const key in table.sparse) {
      const { gap, v } = table.sparse[key];
      let n = 0;
      gap.forEach((step, j) => {
        n += step;
        events[n][key] = v[j];
      });
    }
    return events;
  }

  function loadData(cb) {
    if (_loaded) {
      cb && cb();
      return;
    }
    _callbacks.push(cb);
    if (_callbacks.length > 1) return;

    // Event cards name comets from the roster, so it loads alongside the catalog.
    Promise.all([fetch('data/planet-events/planet-events.json?v=2').then((r) => r.json()), Comet.ensureLoaded()])
      .then(([table]) => {
        _events = decode(table);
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

  // A per-event test too slow to run over the whole catalog is run outward from the current
  // event, in slices of this many milliseconds, until this many matches lie spare on each side.
  const SLICE_MS = 20;
  const SPARE = 40;

  function makeListController() {
    // The catalog, or the subset once setFilter narrows it.
    let base = _events;

    // The array the window indexes into: `base` itself, or the events of base[lo, hi) that pass
    // the slow test. Window over the subset so a sparse body (comets) still fills the panel.
    let all = base;
    let test = null; // (event) => true, false, or null while it cannot be told yet
    let lo = 0;
    let hi = 0;
    let fresh = false; // no full first window has been evaluated yet
    let timer = null;
    let listener = null;

    // Seek target: starts at now; a change of filter re-anchors it to the mid-window event.
    let anchorMs = TimeState.current.getTime();
    let cursor = 0;
    let start = 0;
    let end = 0;

    // No upcoming event leaves the cursor past the end.
    function firstAt(list, ms) {
      const i = list.findIndex((e) => e._timeMs >= ms);
      return i === -1 ? list.length : i;
    }

    function restart() {
      all = [];
      cursor = start = end = 0;
      lo = hi = firstAt(base, anchorMs);
      fresh = base.length > 0;
      schedule(0);
    }

    function seek(ms) {
      anchorMs = ms;
      if (test) {
        const covered =
          hi > lo && (lo === 0 || base[lo]._timeMs <= ms) && (hi === base.length || ms <= base[hi - 1]._timeMs);
        if (!covered) return restart();
      }
      cursor = firstAt(all, ms);
    }

    function recenter() {
      start = Math.max(0, cursor - INITIAL_BEFORE);
      end = Math.min(all.length, cursor + INITIAL_AFTER);
      schedule(0);
    }

    const wantLater = () => hi < base.length && all.length - (fresh ? cursor : end) < SPARE;
    const wantEarlier = () => lo > 0 && (fresh ? cursor : start) < SPARE;

    function schedule(delay) {
      if (!test || timer !== null || !(wantLater() || wantEarlier())) return;
      timer = setTimeout(pump, delay);
    }

    function pump() {
      timer = null;
      const t0 = performance.now();
      let stalled = false;
      let later = true;
      while (performance.now() - t0 < SLICE_MS && (wantLater() || wantEarlier())) {
        later = wantLater() && (!later || !wantEarlier());
        const e = base[later ? hi : lo - 1];
        const passed = test(e);
        if (passed === null) {
          stalled = true;
          break;
        }
        if (later) {
          hi++;
          if (passed) all.push(e);
        } else {
          lo--;
          if (passed) {
            all.unshift(e);
            cursor++;
            start++;
            end++;
          }
        }
      }

      const ready =
        fresh && (all.length - cursor >= INITIAL_AFTER || hi === base.length) && (cursor >= INITIAL_BEFORE || lo === 0);
      if (ready) {
        fresh = false;
        recenter();
      }
      schedule(stalled ? 300 : 0);
      if (listener) listener(ready);
    }

    // Keeps the view on the event in the middle of the window through a change of filter.
    function refilter(change) {
      const anchor = all[Math.min(all.length - 1, (start + end) >> 1)];
      if (anchor) anchorMs = anchor._timeMs;
      change();
      clearTimeout(timer);
      timer = null;
      fresh = false;
      if (test) return restart();
      all = base;
      cursor = firstAt(all, anchorMs);
      recenter();
    }

    seek(anchorMs);
    recenter();

    return {
      seek,
      recenter,

      // Whether the window holds the cursor; past the last event counts when that event is loaded.
      cursorLoaded: () => !fresh && cursor >= start && (cursor < end || end === all.length),
      events: () => all.slice(start, end),
      total: () => all.length,
      cursorInWin: () => cursor - start,
      canLoadEarlier: () => start > 0 || (!!test && lo > 0),
      canLoadLater: () => end < all.length || (!!test && hi < base.length),
      loadEarlier(n = PAGE_SIZE) {
        start = Math.max(0, start - n);
        schedule(0);
      },
      loadLater(n = PAGE_SIZE) {
        end = Math.min(all.length, end + n);
        schedule(0);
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
      // Re-window over the events passing `pred` (null = full catalog).
      setFilter(pred) {
        refilter(() => (base = pred ? _events.filter(pred) : _events));
      },
      // Narrows the list by a slow test (null = none), evaluated lazily; see onProgress.
      setSlowFilter(fn) {
        if (fn !== test) refilter(() => (test = fn));
      },
      // `fn(ready)` runs after each slice of the slow test; `ready` marks the first full window.
      onProgress(fn) {
        listener = fn;
      },
    };
  }

  return {
    init,
    ready,
    makeListController,
    isReady: () => _loaded,
    decode,
  };
})();
