/**
 * perf-probe.js — render-performance instrumentation, armed only by `?perf=1`.
 *
 * Also reads the experiment switches `?x=a,b,c`; they are honoured only while armed, so the
 * production path never takes an experimental branch. Read the result with `Perf.snapshot()`.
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

  // Buckets keyed by name: { count, total, max }, durations in ms.
  const _totals = new Map();
  const _longTasks = [];
  const _frames = [];

  // Per pane: ms spent with that layer's paint not covering the viewport, sampled per frame.
  const _uncovered = new Map();
  let _frameRaf = null;
  let _t0 = 0;

  function flag(name) {
    return _on && _flags.has(name);
  }

  function mark(name) {
    if (!_on) return;
    performance.mark(name);
  }

  // Runs fn, adds its wall time to the `name` bucket and returns fn's value.
  function time(name, fn) {
    if (!_on) return fn();
    const t = performance.now();
    try {
      return fn();
    } finally {
      _add(name, performance.now() - t);
    }
  }

  // Adds the interval since a caller-captured timestamp; measures a block without a callback.
  function fold(name, since) {
    if (!_on) return;
    _add(name, performance.now() - since);
  }

  // Wraps target[method] so every call is timed into the `label` bucket.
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

  // Backing store of every live canvas, 4 bytes (RGBA) per pixel, largest first.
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

    // Frame intervals in ms between consecutive rAF timestamps.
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
        // Some engines lack the longtask entry type; frame gaps still carry the signal.
      }
    }

    // Continuous rAF sampler: records frame timestamps and accrues uncovered time per pane.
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
