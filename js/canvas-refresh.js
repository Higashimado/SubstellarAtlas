/**
 * canvas-refresh.js — repaints canvas overlays mid-pan, one per frame, before the view leaves them.
 *
 * Public API (CanvasRefresh):
 *   CanvasRefresh.trackPan(layer, priority) → stop()
 *   CanvasRefresh.enqueue(key, priority, fn)
 *   CanvasRefresh.cancel(key)
 *   CanvasRefresh.uncovered() → pane names whose paint no longer reaches the viewport
 *   CanvasRefresh.viewKey(map, budget) → string naming the view a canvas layer paints for
 *
 * A tracked layer must expose `_map`, `_reset()`, `_drawTLLatLng`, `_drawZoom`, `_w`, `_h`.
 */

const CanvasRefresh = (() => {
  // Repaint when the painted area comes within this many px of a viewport edge; a queued
  // repaint takes a frame or two to reach the screen.
  const EDGE_MARGIN = 24;

  // key → { priority, fn }. Re-queuing a key replaces its entry, so it repaints once per frame.
  const _pending = new Map();
  let _raf = null;

  // key → layer for every tracked layer, including those with repainting switched off.
  const _tracked = new Map();

  function enqueue(key, priority, fn) {
    _pending.set(key, { priority, fn });
    if (_raf == null) _raf = requestAnimationFrame(_flush);
  }

  function cancel(key) {
    _pending.delete(key);
  }

  // Runs the pending repaint with the lowest priority number; layers covering more screen go first.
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

  // True while the painted area reaches every viewport edge with EDGE_MARGIN to spare. A zoom
  // mismatch answers true: the layer's own zoom handlers own that path.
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

  // The view a layer paints for: zoom, viewport size, resolution, and the container's top-left
  // in layer and projected pixels. Layers compare it to paint one view once across zoom events.
  function viewKey(map, budget) {
    const size = map.getSize();
    const tl = map.containerPointToLayerPoint([0, 0]);
    const origin = map.getPixelOrigin();
    return [map.getZoom(), size.x, size.y, tl.x, tl.y, origin.x, origin.y, budget.dpr, budget.padding].join(',');
  }

  function uncovered() {
    const out = [];
    for (const [k, layer] of _tracked) {
      if (!covers(layer)) out.push(k);
    }
    return out;
  }

  // Queues a repaint of `layer` before the viewport leaves its painted area; returns a disposer.
  function trackPan(layer, priority) {
    const map = layer._map;
    const key = (layer.options && layer.options.paneName) || 'layer:' + priority;
    _tracked.set(key, layer);

    // A null priority waits for settle: mid-pan repainting costs main-thread time.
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

    // Perf flag `notrack` disables repainting; the layer stays registered for coverage checks.
    if (effective == null || Perf.flag('notrack')) return stop;

    map.on('move', onMove);
    return stop;
  }

  const api = { trackPan, enqueue, cancel, uncovered, viewKey };
  if (typeof window !== 'undefined') window.CanvasRefresh = api;
  return api;
})();
