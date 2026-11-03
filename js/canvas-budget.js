/**
 * canvas-budget.js — single decision point for layer-canvas resolution and oversize.
 *
 * Each canvas layer paints into a bitmap `padding` viewports larger than the screen on every
 * side, at some device-pixel ratio. Pan smoothness follows the total pixel count of these
 * bitmaps (compositor cost), so the caps below are set in one place for every canvas overlay.
 *
 * Public API (CanvasBudget): resolve({ padding, maxDpr }) → { dpr, padding }
 */

const CanvasBudget = (() => {
  // Oversize when a layer states no preference. Canvas edge is (1 + 2×padding) viewports, so
  // cost is quadratic in it.
  const DEFAULT_PADDING = 0.5;

  // Oversize ceiling. Re-measure by panning half a screen on a phone with `?perf=1` and counting
  // main-thread stalls, then checking the canvas edges for blank bands.
  const MAX_PADDING = 0.25;

  // Resolution ceiling; only DPR-3 screens are affected.
  const MAX_DPR = 2;

  /**
   * Resolve the backing-store parameters for one layer. `maxDpr` is the layer's own ceiling;
   * the policy can only tighten it, never raise it.
   */
  function resolve(opts) {
    opts = opts || {};
    let padding = opts.padding != null ? opts.padding : DEFAULT_PADDING;
    let dpr = window.devicePixelRatio || 1;
    if (opts.maxDpr != null) dpr = Math.min(dpr, opts.maxDpr);

    // The `nobudget` flag skips the caps so a measurement run can compare against no policy.
    if (!Perf.flag('nobudget')) {
      padding = Math.min(padding, MAX_PADDING);
      dpr = Math.min(dpr, MAX_DPR);
    }

    // Experiment switches for differential runs; applied last so they override the policy.
    if (Perf.flag('dpr2')) dpr = Math.min(dpr, 2);
    if (Perf.flag('dpr1')) dpr = Math.min(dpr, 1);
    if (Perf.flag('pad50')) padding = 0.5;
    if (Perf.flag('pad25')) padding = Math.min(padding, 0.25);
    if (Perf.flag('pad10')) padding = Math.min(padding, 0.1);

    return { dpr, padding };
  }

  const api = { resolve };
  if (typeof window !== 'undefined') window.CanvasBudget = api;
  return api;
})();
