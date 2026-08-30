/**
 * canvas-refresh.js — keeps the canvas overlays painted while the view is still
 * moving, and spreads their repaints across frames.
 *
 * The overlays repaint only once the view settles. That is fine for a short pan:
 * each canvas is drawn larger than the screen, and the surplus covers the
 * distance travelled. A pan longer than that surplus, though, walks the viewport
 * off the painted bitmap entirely, and the layer shows nothing at all until
 * `moveend` — a 1.3-viewport pan blanks the centre of the screen for 700-1100 ms
 * that way. That is the flicker the map is reported to have, and no practical
 * oversize fixes it: measured at 0.5 and at 0.25, with and without a resolution
 * cap, the blackout is the same length every time, because the view outruns any
 * of them.
 *
 * So coverage is checked on every `move`, and a layer about to run out repaints
 * mid-gesture instead of waiting. Repaints go through a queue that runs at most
 * one per frame — each is a full canvas repaint, and five landing together in
 * one frame is exactly how a settle burst becomes a single long task.
 *
 * Public API (CanvasRefresh):
 *   CanvasRefresh.trackPan(layer, priority) → stop()
 *   CanvasRefresh.enqueue(key, priority, fn)
 *   CanvasRefresh.cancel(key)
 *   CanvasRefresh.uncovered()  → pane names whose paint no longer reaches the
 *                                viewport, for measuring what this module buys
 *
 * A tracked layer must expose `_map`, `_reset()`, and the state `_reset` records:
 * `_drawTLLatLng`, `_drawZoom`, `_w`, `_h`. All five canvas overlays do — they
 * share one scaffolding, and this is the contract that makes it shareable.
 */
const CanvasRefresh = (() => {
  // Repaint once the painted area comes within this many pixels of a viewport
  // edge rather than at the moment it is crossed. A queued repaint takes a frame
  // or two to reach the screen, and arriving late is the entire failure here.
  const EDGE_MARGIN = 24;

  // key → { priority, fn }. A key already queued is replaced, so a layer that
  // runs out of coverage on ten consecutive frames still repaints once.
  const _pending = new Map();
  let _raf = null;

  // key → layer, for every tracked layer including ones whose repainting is
  // switched off. Whether a layer covers the viewport is the quantity this
  // module exists to control, so it has to stay observable when it is disabled.
  const _tracked = new Map();

  function enqueue(key, priority, fn) {
    _pending.set(key, { priority, fn });
    if (_raf == null) _raf = requestAnimationFrame(_flush);
  }

  function cancel(key) {
    _pending.delete(key);
  }

  /**
   * Run the highest-priority pending repaint, one per frame. Lower number wins,
   * so the layers that cover the most screen come back first: a missing veil
   * recolours the whole day side, while a missing planet disc is a few pixels.
   */
  function _flush() {
    _raf = null;
    let bestKey = null;
    let best = null;
    for (const [k, v] of _pending) {
      if (best == null || v.priority < best.priority) {
        best = v;
        bestKey = k;
      }
    }
    if (bestKey == null) return;
    _pending.delete(bestKey);
    if (_pending.size) _raf = requestAnimationFrame(_flush);
    best.fn();
  }

  /**
   * Does the layer's painted area still reach every edge of the viewport, with
   * the margin to spare? Zoom changes make the question meaningless — the paint
   * is being CSS-scaled and the layer's own zoom handlers own that path — so a
   * mismatched zoom answers yes and is left alone.
   */
  function covers(layer) {
    if (!layer._map || layer._drawTLLatLng == null) return true;
    if (layer._map.getZoom() !== layer._drawZoom) return true;
    const tl = layer._map.latLngToContainerPoint(layer._drawTLLatLng);
    const size = layer._map.getSize();
    return (
      tl.x <= -EDGE_MARGIN &&
      tl.y <= -EDGE_MARGIN &&
      tl.x + layer._w >= size.x + EDGE_MARGIN &&
      tl.y + layer._h >= size.y + EDGE_MARGIN
    );
  }

  function uncovered() {
    const out = [];
    for (const [k, layer] of _tracked) {
      if (!covers(layer)) out.push(k);
    }
    return out;
  }

  /**
   * Watch one layer's painted area and queue a repaint before the viewport
   * leaves it, at the given priority. Returns a disposer.
   */
  function trackPan(layer, priority) {
    const map = layer._map;
    const key = (layer.options && layer.options.paneName) || 'layer:' + priority;
    _tracked.set(key, layer);
    // A null priority means the layer waits for settle like it always did. Most
    // of them do: repainting one mid-pan costs main-thread time during the very
    // gesture that is supposed to stay smooth, and for a layer whose absence at a
    // screen edge is not noticeable that is a bad trade. Measured, tracking every
    // layer through a 0.37-viewport drag cut layer-uncovered time from 4300 ms to
    // 1200 ms but raised main-thread stalls from 3 to 21.
    const effective = Perf.flag('trackall') && priority == null ? 90 : priority;

    function stop() {
      _tracked.delete(key);
      map.off('move', onMove);
      cancel(key);
    }

    function onMove() {
      if (covers(layer)) return;
      enqueue(key, effective, function () {
        if (layer._map) Perf.time('refresh:' + key, () => layer._reset());
      });
    }

    // Measurement switch: with repainting off the layers go back to waiting for
    // settle, which is what the mid-pan blackout has to be compared against. The
    // layer stays registered above so coverage remains observable either way.
    if (effective == null || Perf.flag('notrack')) return stop;

    map.on('move', onMove);
    return stop;
  }

  const api = { trackPan, enqueue, cancel, uncovered };
  if (typeof window !== 'undefined') window.CanvasRefresh = api;
  return api;
})();
