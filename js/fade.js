/**
 * fade.js — LayerFade: pane-level opacity fade for map layer toggles.
 *
 * Fades a whole Leaflet pane with one style write; only for layers that own their pane
 * exclusively. Per-pane state cancels the in-flight fade, so a rapid re-toggle MUST go through
 * fadePane (the pending timer and frame are cleared there). Reduced motion sets opacity instantly.
 */

const LayerFade = (() => {
  const DEFAULT_MS = 380; // MUST equal LINE_ANIM_DURATION in sky.js

  // One query object serves every caller, including per-tile checks on each time step; its
  // .matches follows the system setting live.
  const _reducedQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function reduced() {
    return !!(_reducedQuery && _reducedQuery.matches);
  }

  const _state = new WeakMap(); // pane -> { timer, raf }

  function _clear(pane) {
    const s = _state.get(pane);
    if (s) {
      if (s.timer) clearTimeout(s.timer);
      if (s.raf) cancelAnimationFrame(s.raf);
    }
    const n = {};
    _state.set(pane, n);
    return n;
  }

  // on=true fades 0→1 then clears inline opacity so CSS rules resume; on=false fades to 0.
  function fadePane(pane, on, ms) {
    if (!pane) return Promise.resolve();
    ms = ms || DEFAULT_MS;
    const st = _clear(pane);

    if (reduced()) {
      pane.style.transition = '';
      pane.style.opacity = on ? '' : '0';
      return Promise.resolve();
    }

    pane.style.transition = 'none';
    pane.style.opacity = on ? '0' : pane.style.opacity || '';
    void pane.offsetWidth; // force reflow so the start opacity commits

    return new Promise((resolve) => {
      st.raf = requestAnimationFrame(() => {
        st.raf = null;
        pane.style.transition = 'opacity ' + (ms / 1000).toFixed(3) + 's ease-out';
        pane.style.opacity = on ? '' : '0';
        st.timer = setTimeout(() => {
          st.timer = null;
          pane.style.transition = '';
          if (on) pane.style.opacity = '';
          resolve();
        }, ms);
      });
    });
  }

  function fadePanes(map, names, on, ms) {
    if (!map) return Promise.resolve();
    const panes = names.map((n) => map.getPane(n)).filter(Boolean);
    return Promise.all(panes.map((p) => fadePane(p, on, ms)));
  }

  // on=true runs addFn before fading in; on=false fades out, then runs removeFn.
  function toggle(map, names, on, addFn, removeFn, ms) {
    if (on) {
      if (addFn) addFn();
      return fadePanes(map, names, true, ms);
    }
    return fadePanes(map, names, false, ms).then(() => {
      if (removeFn) removeFn();
    });
  }

  return { fadePane, fadePanes, toggle, reducedMotion: reduced, DEFAULT_MS };
})();
window.LayerFade = LayerFade;
