/**
 * display.js — Display: the display mode, kept on this device and outside the permalink.
 *
 * One button on the time bar steps through three modes: normal, night (red only) and high contrast.
 * The last two are classes on the root element, first set by the inline script in the page head so
 * that a reload never flashes.
 *
 * Public API (Display):
 *   mode(), setMode(name), nameButton()
 *   lineFactor(), subscribe(fn), called when the factor changes
 */

const Display = (() => {
  // The head script of index.html reads the key as well.
  const KEY = 'substellaratlas.display';
  const MODES = ['normal', 'night', 'contrast'];

  // Width factor of the eclipse curves under high contrast, on the flat map and the globe.
  const CONTRAST_LINE_FACTOR = 1.6;

  const root = document.documentElement;
  const moreContrast = window.matchMedia('(prefers-contrast: more)');
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const dayTheme = '#242628';
  const nightTheme = '#140000';
  const button = document.getElementById('tc-mode');
  const label = document.getElementById('tc-mode-label'); // shown on narrow screens only
  const subs = [];

  // Storage can be refused (private windows); the choice then lasts for the visit.
  let chosen = false;
  try {
    chosen = localStorage.getItem(KEY) !== null;
  } catch {
    /* nothing is stored */
  }

  const mode = () => MODES.find((m) => root.classList.contains(m)) || 'normal';

  function nameButton() {
    if (!button) return;
    const name = I18n.t('display.mode', { mode: I18n.t('display.' + mode()) });
    button.dataset.mode = mode();
    button.dataset.tip = name;
    button.setAttribute('aria-label', name);
    label.textContent = I18n.t('display.short.' + mode());
  }

  function apply(next) {
    const was = mode();
    for (const m of ['night', 'contrast']) root.classList.toggle(m, m === next);
    if (themeColor) themeColor.content = next === 'night' ? nightTheme : dayTheme;
    nameButton();

    // The eclipse lines take their width when they are drawn.
    if ((was === 'contrast') !== (next === 'contrast')) subs.forEach((fn) => fn());
  }

  function setMode(name) {
    chosen = true;
    try {
      localStorage.setItem(KEY, name);
    } catch {
      /* lasts for the visit */
    }
    apply(name);
  }

  // The system setting rules until the button has been used once.
  moreContrast.addEventListener('change', () => {
    if (!chosen) apply(moreContrast.matches ? 'contrast' : 'normal');
  });

  if (button) {
    button.addEventListener('click', () => {
      setMode(MODES[(MODES.indexOf(mode()) + 1) % MODES.length]);
      GlossaryTip.show(button);
    });
  }
  I18n.subscribe(nameButton);

  const lineFactor = () => (mode() === 'contrast' ? CONTRAST_LINE_FACTOR : 1);

  return {
    mode,
    setMode,
    nameButton,
    lineFactor,
    subscribe: (fn) => subs.push(fn),
  };
})();
window.Display = Display;
