/**
 * hit-widths.js — HitWidths: the single source of hover hit-band widths for thin lines (screen px).
 *
 * Widths are screen px; viewBox-scaled SVG MUST convert them. Coarse pointers get wider bands
 * (WCAG 2.2 24px target floor); the pointer type is sampled once at load.
 */

const HIT_COARSE = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

const HitWidths = Object.freeze({
  MIN: HIT_COARSE ? 24 : 12, // baseline for thin lines
  COMPASS: HIT_COARSE ? 28 : 16, // observer compass direction rays
  ASTERISM: HIT_COARSE ? 40 : 28, // constellation asterism lines
  VERTEX: HIT_COARSE ? 26 : 18, // asterism vertex hit circles (radius px)
});
if (typeof window !== 'undefined') window.HitWidths = HitWidths;
