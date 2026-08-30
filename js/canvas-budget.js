/**
 * canvas-budget.js — single decision point for layer-canvas resolution and
 * oversize, shared by every canvas overlay.
 *
 * Each canvas layer paints into a bitmap `padding` viewports larger than the
 * screen on every side, at some device-pixel ratio. Both numbers used to be
 * inlined in five separate `_reset` bodies, which made the total GPU working set
 * an emergent property nobody owned.
 *
 * That total is what governs pan smoothness, and not for the reason the draw
 * code suggests. Measured on a 412x915 screen at DPR 3, the layers' own drawing
 * accounts for about a tenth of the time a pan spends stalled; the rest is the
 * cost of moving the bitmaps through the compositor, which scales with their
 * pixel count and not with how much was drawn into them. At full resolution and
 * 0.5 oversize the page asks for 173 MB of backing store and a half-screen pan
 * produces ~35 main-thread stalls over 50 ms. Under the caps below it asks for
 * ~49 MB and the same pan produces ~20, with no measurable loss of content at
 * the canvas edges.
 *
 * Public API (CanvasBudget):
 *   CanvasBudget.resolve({ padding, maxDpr }) → { dpr, padding }
 */
const CanvasBudget = (() => {
  // Oversize when a layer expresses no preference. Canvas edge is
  // (1 + 2×padding) viewports, so this is quadratic in cost.
  const DEFAULT_PADDING = 0.5;

  // Oversize ceiling. 0.25 spends 2.25× the viewport's pixels where 0.5 spends
  // 4×, and it measured free: the edge bands lose content no more often at 0.25
  // than at 0.5, because a canvas that only repaints once the view settles
  // already blanks its leading edge under a fast pan at either size. Shrinking
  // it further would start costing coverage, so this is the floor as well.
  const MAX_PADDING = 0.25;

  // Resolution ceiling. Only bites on DPR-3 screens, which is exactly where the
  // bitmaps are largest and where the softening is least visible; DPR 1 and 2
  // screens keep native resolution. Together with the oversize cap this puts a
  // layer's bitmap at roughly the pixel count of the screen itself on a phone,
  // down from four times it.
  const MAX_DPR = 2;

  /**
   * Resolve the backing-store parameters for one layer. `maxDpr` is the layer's
   * own ceiling (low-frequency layers such as the veil cap themselves at 1); the
   * policy can only tighten it, never raise it.
   */
  function resolve(opts) {
    opts = opts || {};
    let padding = opts.padding != null ? opts.padding : DEFAULT_PADDING;
    let dpr = window.devicePixelRatio || 1;
    if (opts.maxDpr != null) dpr = Math.min(dpr, opts.maxDpr);

    // The pre-policy behaviour, kept reachable so a measurement run can be
    // compared against what shipped before rather than a remembered number.
    if (!Perf.flag('nobudget')) {
      padding = Math.min(padding, MAX_PADDING);
      dpr = Math.min(dpr, MAX_DPR);
    }

    // Experiment switches — inert unless `?perf=1` armed them, and applied last
    // so a differential run overrides the policy rather than fighting it.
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
