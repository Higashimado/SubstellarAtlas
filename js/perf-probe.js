/**
 * perf-probe.js — render-performance instrumentation, armed only by `?perf=1`.
 *
 * Diagnosing the mobile flicker needs numbers rather than impressions: how long
 * the post-gesture settle blocks the main thread, how much canvas backing store
 * the page is asking the GPU to hold, and which subsystem owns each cost. This
 * module is the page-side half of that; tools/perf-probe.mjs drives it from
 * Playwright and derives the frame-based metrics from a screencast.
 *
 * It also owns the experiment switches (`?x=dpr2,pad25,…`) so one build can run
 * a whole hypothesis table as A/B differentials — and so the same URL can be
 * opened on a real phone for a qualitative cross-check. Switches are read only
 * while armed, so the production path can never take an experimental branch.
 *
 * Public API (Perf):
 *   Perf.on                    — true when instrumentation is armed
 *   Perf.flag(name)            — one experiment switch from `?x=a,b,c`
 *   Perf.mark(name)            — performance.mark; no-op when disarmed
 *   Perf.time(name, fn)        — run fn, accumulate count/total/max under `name`
 *   Perf.fold(name, since)     — accumulate the interval since a captured timestamp
 *   Perf.instrument(o, m, lbl) — wrap one method of an object into a bucket
 *   Perf.canvasBytes()         — canvas backing store, total and per element
 *   Perf.uncoveredMs()         — per-pane milliseconds spent with the layer's
 *                                paint not reaching the viewport
 *   Perf.snapshot()            — everything collected so far, as plain JSON
 *   Perf.reset()               — drop samples, keep observers armed
 */
const Perf = (() => {
  const _params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  const _on = _params.get('perf') === '1';
  const _flags = new Set(
    (_params.get('x') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  // name → { count, total, max }. Accumulated by time(); read by snapshot().
  const _totals = new Map();
  const _longTasks = [];
  const _frames = [];
  // pane → ms spent with that layer's paint not covering the screen. Sampled per
  // frame because it is a duration, and because the pixel metrics cannot see it:
  // an overlay vanishing over a basemap that is still painted barely changes the
  // image, yet it is exactly what a user notices going missing.
  const _uncovered = new Map();
  let _frameRaf = null;
  let _t0 = 0;

  // ---- Switches ----

  function flag(name) {
    return _on && _flags.has(name);
  }

  // ---- Sampling ----

  function mark(name) {
    if (!_on) return;
    performance.mark(name);
  }

  /**
   * Run `fn` and fold its wall time into the `name` bucket. Returns fn's value
   * so call sites can wrap an expression without restructuring. Disarmed, this
   * is a plain call — one boolean test of overhead on the production path.
   */
  function time(name, fn) {
    if (!_on) return fn();
    const t = performance.now();
    try {
      return fn();
    } finally {
      _add(name, performance.now() - t);
    }
  }

  /**
   * Fold the interval since a caller-captured timestamp into the named bucket.
   * Lets a long inline block be measured with one line at each end instead of
   * being re-indented into a callback.
   */
  function fold(name, since) {
    if (!_on) return;
    _add(name, performance.now() - since);
  }

  /**
   * Wrap one method of an object (typically a prototype) so every call folds
   * into the label bucket. Patching from here keeps the measured modules free
   * of instrumentation they would otherwise carry into production.
   */
  function instrument(target, method, label) {
    if (!_on || !target || typeof target[method] !== 'function') return;
    const orig = target[method];
    target[method] = function () {
      const self = this;
      const args = arguments;
      return time(label, () => orig.apply(self, args));
    };
  }

  function _add(name, dt) {
    let e = _totals.get(name);
    if (!e) {
      e = { count: 0, total: 0, max: 0 };
      _totals.set(name, e);
    }
    e.count++;
    e.total += dt;
    if (dt > e.max) e.max = dt;
  }

  // ---- Derived readings ----

  /**
   * Sum every live canvas's backing store. This is the direct reading for the
   * GPU-working-set hypothesis: the oversized full-DPR layer canvases dwarf
   * everything else, and the per-element list names the offenders.
   */
  function canvasBytes() {
    const els = document.querySelectorAll('canvas');
    let total = 0;
    const items = [];
    for (let i = 0; i < els.length; i++) {
      const c = els[i];
      const bytes = c.width * c.height * 4;
      total += bytes;
      items.push({ cls: c.className || '(none)', w: c.width, h: c.height, bytes });
    }
    items.sort((a, b) => b.bytes - a.bytes);
    return { total, items };
  }

  // ---- Collection lifecycle ----

  function uncoveredMs() {
    const out = {};
    for (const [k, v] of _uncovered) out[k] = Math.round(v);
    return out;
  }

  function reset() {
    _totals.clear();
    _longTasks.length = 0;
    _frames.length = 0;
    _uncovered.clear();
    _t0 = performance.now();
  }

  function snapshot() {
    const totals = {};
    for (const [k, v] of _totals) totals[k] = { count: v.count, total: +v.total.toFixed(2), max: +v.max.toFixed(2) };
    // Frame intervals, not raw stamps: the driver only ever asks "how many
    // frames were late", and deltas survive the JSON round-trip unrounded.
    const gaps = [];
    for (let i = 1; i < _frames.length; i++) gaps.push(+(_frames[i] - _frames[i - 1]).toFixed(2));
    return {
      t0: +_t0.toFixed(2),
      now: +performance.now().toFixed(2),
      totals,
      longTasks: _longTasks.slice(),
      frameGaps: gaps,
      canvas: canvasBytes(),
      uncoveredMs: uncoveredMs(),
      flags: Array.from(_flags),
    };
  }

  function _armed() {
    if (typeof PerformanceObserver === 'function') {
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            _longTasks.push({ start: +e.startTime.toFixed(2), dur: +e.duration.toFixed(2) });
          }
        }).observe({ type: 'longtask', buffered: true });
      } catch (err) {
        // longtask is unsupported in some engines; frame gaps still carry the signal.
      }
    }
    // A continuous rAF sampler gives a dropped-frame series that does not depend
    // on the screencast, so main-thread stalls stay visible even for gestures
    // whose pixels barely change.
    let prevTs = 0;
    const tick = (ts) => {
      if (prevTs && window.CanvasRefresh) {
        const dt = ts - prevTs;
        for (const key of window.CanvasRefresh.uncovered()) {
          _uncovered.set(key, (_uncovered.get(key) || 0) + dt);
        }
      }
      prevTs = ts;
      _frames.push(ts);
      _frameRaf = requestAnimationFrame(tick);
    };
    _frameRaf = requestAnimationFrame(tick);
    _t0 = performance.now();
  }

  if (_on) _armed();

  const api = { on: _on, flag, mark, time, fold, instrument, canvasBytes, uncoveredMs, snapshot, reset };
  if (typeof window !== 'undefined') window.Perf = api;
  return api;
})();
