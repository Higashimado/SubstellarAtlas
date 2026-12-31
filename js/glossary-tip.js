/**
 * glossary-tip.js — Themed definition card for `data-gloss` term labels and `data-tip` name chips.
 *
 * Never use a native `title` tooltip; every tooltip goes through data-gloss or data-tip.
 * Delegated document listeners drive one shared card, so re-rendered info cards need no re-binding.
 */

(function () {
  'use strict';

  const MARGIN = 8; // px between the term and the card
  const EDGE = 8; // px of viewport edge padding
  const GRACE = 150; // ms the card lingers so the cursor can cross onto it
  const TAP_LINGER = 1500; // ms the name of a tapped control stays

  let tip = null;
  let activeEl = null;
  let hideTimer = null;

  function ensureTip() {
    if (tip) return tip;
    tip = document.createElement('div');
    tip.className = 'glossary-tip';
    tip.setAttribute('role', 'tooltip');

    // Hovering the card keeps it alive so its text can be selected.
    tip.addEventListener('mouseenter', cancelHide);
    tip.addEventListener('mouseleave', scheduleHide);
    document.body.appendChild(tip);
    return tip;
  }

  function position(target) {
    const el = ensureTip();
    const r = target.getBoundingClientRect();

    // Measure only after content and visibility are set.
    const tw = el.offsetWidth;
    const th = el.offsetHeight;

    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;

    const centre = r.left + r.width / 2;
    let left = centre - tw / 2;
    left = Math.max(EDGE, Math.min(left, vw - tw - EDGE));

    // Prefer above the term; flip below when there is no room.
    let top = r.top - th - MARGIN;
    const below = top < EDGE && r.bottom + MARGIN + th <= vh - EDGE;
    if (below) top = r.bottom + MARGIN;
    el.classList.toggle('is-below', below);

    // Keeps the arrow on the term's centre after horizontal clamping.
    const arrow = Math.max(10, Math.min(centre - left, tw - 10));
    el.style.setProperty('--tip-arrow', arrow + 'px');
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, GRACE);
  }

  function cancelHide() {
    clearTimeout(hideTimer);
    hideTimer = null;
  }

  function show(target) {
    // A data-gloss attribute gives a definition card; data-tip gives a compact chip (.is-label).
    const text = target.getAttribute('data-gloss') || target.getAttribute('data-tip');
    if (!text) return;

    // A finger never leaves a control the way a cursor does, so the name of a tapped one goes by
    // itself. A tile of the phone sheet prints its name and shows none.
    const tapped = lastPointerType === 'touch' && !target.hasAttribute('data-gloss') && target.matches('button, a');
    if (tapped && target.closest('.sheet-tiles')) {
      hide();
      return;
    }
    cancelHide();
    activeEl = target;
    const el = ensureTip();
    el.classList.toggle('is-label', !target.hasAttribute('data-gloss'));

    // A reading off a card's chart takes the map's hover-readout style.
    el.classList.toggle('is-reading', !!target.closest('.cp-chart'));
    el.textContent = '';

    // A chip marks its readings as {{…}}, set apart in the value colour as on the cards. Built as
    // text nodes so the attribute can never inject markup.
    const parts = target.hasAttribute('data-gloss') ? [text] : text.split(/\{\{(.*?)\}\}/);
    parts.forEach((part, i) => {
      if (!part) return;
      if (i % 2 === 0) return el.append(part);
      const span = document.createElement('span');
      span.className = 'glossary-tip-value';
      span.textContent = part;
      el.append(span);
    });
    el.style.left = '-9999px'; // render off-screen to measure before placing
    el.classList.add('is-visible');
    position(target);
    if (tapped) hideTimer = setTimeout(hide, TAP_LINGER);
  }

  function hide() {
    cancelHide();
    activeEl = null;
    if (tip) tip.classList.remove('is-visible');
  }

  const SELECTOR = '[data-gloss],[data-tip]';

  // Touchscreens never hover: a tap shows the card, a second tap or a tap elsewhere hides it.
  // The click handler acts only when the preceding pointerdown was a touch.
  let lastPointerType = '';
  let lastTapTarget = null;

  function onPointerDown(e) {
    lastPointerType = e.pointerType || '';
  }

  function onClick(e) {
    if (lastPointerType !== 'touch') return;
    const target = (e.target.closest && e.target.closest(SELECTOR)) || null;

    // Compare with the previous tap's element, never activeEl: the synthetic mouseover
    // before the click has already made activeEl this target.
    const prev = lastTapTarget;
    lastTapTarget = target;
    if (!target) {
      hide();
      return;
    }
    if (target === prev && activeEl === target) {
      hide();
      lastTapTarget = null;
      return;
    }
    show(target);
  }

  function onOver(e) {
    const target = e.target.closest && e.target.closest(SELECTOR);
    if (!target || target === activeEl) return;
    show(target);
  }

  function onOut(e) {
    if (!activeEl) return;

    const to = e.relatedTarget;
    if (to && activeEl.contains(to)) return;
    if (to && to.closest && to.closest(SELECTOR) === activeEl) return;

    // Delayed: the cursor may be crossing the gap onto the card; its mouseenter cancels this.
    scheduleHide();
  }

  function init() {
    document.addEventListener('mouseover', onOver, true);
    document.addEventListener('mouseout', onOut, true);
    document.addEventListener('focusin', onOver, true);
    document.addEventListener('focusout', onOut, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('click', onClick, true);

    // The fixed-position card goes stale on scroll or resize.
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide, true);
  }

  // `show` names a control whose tap or click has just changed its label. `refresh` re-reads the
  // term the card stands on, for a label that changes under a resting pointer.
  window.GlossaryTip = {
    show,
    refresh: (target) => {
      if (target === activeEl) show(target);
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
