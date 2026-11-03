/**
 * spectral.js — Decode an MK spectral string (e.g. "A7IV-V") into a localized reading.
 *
 * The result joins colour, luminosity form and modifiers. Colour enters the form template through
 * its {color} slot (e.g. "géante {color}"), so word order lives in the translation. The subclass
 * digit is dropped.
 *
 * Public API (Spectral):
 *   tip(sp)     -> localized description ('' when unparseable)
 *   tipAttr(sp) -> ` data-gloss="…"` attribute (escaped), or '' to attach none
 */

const Spectral = (() => {
  const _t =
    typeof I18n !== 'undefined'
      ? I18n.t.bind(I18n)
      : function (k) {
          return k;
        };

  // Roman-numeral luminosity token -> form-template key; Ia, Ib and Iab all map to supergiant.
  const LUM_MAP = {
    Iab: 'supergiant',
    Ia: 'supergiant',
    Ib: 'supergiant',
    I: 'supergiant',
    II: 'bright_giant',
    III: 'giant',
    IV: 'subgiant',
    V: 'main_sequence',
    VI: 'subdwarf',
    VII: 'white_dwarf',
  };

  // Alternatives run longest-first so "III" beats "II" and "VII" beats "VI". A range tail ("IV-V")
  // is consumed whole and only its first end is used.
  const LUM_RE = /(Iab|Ia|Ib|VII|VI|IV|III|II|V|I)(?:\s*[-/]\s*(?:Iab|Ia|Ib|VII|VI|IV|III|II|V|I))?/;

  function tip(sp) {
    const raw = (sp || '').trim();
    if (!raw) return '';

    // White dwarfs (DA, DB, DZ…) have no MK colour word.
    if (/^D/i.test(raw)) return _t('spectral.form.white_dwarf');

    const mClass = /^([OBAFGKM])(?:\d(?:\.\d)?)?/i.exec(raw);
    if (!mClass) return '';
    const color = _t('spectral.color.' + mClass[1].toUpperCase());

    let tail = raw.slice(mClass[0].length);

    let formKey = 'plain';
    const mLum = LUM_RE.exec(tail);
    if (mLum) {
      formKey = LUM_MAP[mLum[1]] || 'plain';
      tail = tail.slice(0, mLum.index) + tail.slice(mLum.index + mLum[0].length);
    }
    const main = _t('spectral.form.' + formKey, { color });

    // Strip multi-character tokens first so the letters of "comp" do not trip the single-letter
    // flags. Modifiers are emitted in a fixed order.
    const hasComposite = /comp/i.test(tail);
    let flags = tail.replace(/comp/gi, '');
    const hasUndetermined = flags.includes('...') || flags.includes('…');
    flags = flags.replace(/\.\.\.|…/g, '');

    const mods = [];
    if (formKey === 'plain') mods.push('unknown_luminosity');
    if (flags.includes('+')) mods.push('binary');
    if (hasComposite) mods.push('composite');
    if (/m/i.test(flags)) mods.push('metallic');
    if (/e/i.test(flags)) mods.push('emission');
    if (/p/i.test(flags)) mods.push('peculiar');
    if (/n/i.test(flags)) mods.push('broad');
    if (flags.includes(':')) mods.push('uncertain');
    if (hasUndetermined) mods.push('undetermined');

    const sep = _t('spectral.sep');
    return [main, ...mods.map((m) => _t('spectral.mod.' + m))].join(sep);
  }

  function tipAttr(sp) {
    const text = tip(sp);
    if (!text) return '';
    const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    return ' data-gloss="' + esc + '"';
  }

  return { tip, tipAttr };
})();

if (typeof window !== 'undefined') window.Spectral = Spectral;
