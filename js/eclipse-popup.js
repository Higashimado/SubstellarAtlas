/**
 * eclipse-popup.js — Pin card for eclipses: how one eclipse looks from the pin.
 *
 * The card takes the eclipse selected on the map, else the one in progress at the shown instant.
 * When that eclipse can be seen from the pin, it draws the same schematic and contact table as the
 * sidebar does during an eclipse, computed for the pin. When it cannot, or when there is none, the
 * card lists the next eclipse of each kind seen from the pin, as the sidebar does.
 */

(() => {
  const _t = (k, p) => (typeof I18n !== 'undefined' ? I18n.t(k, p) : k);
  const { esc, whereStr, note } = PinPopup.ui;

  // Per-render map from a forecast row's data-ecl-open id to its event, read by the click handler.
  let _events = {};

  function idOf(ev) {
    return ev ? ev._kind + '-' + ev.date : '';
  }

  function chosen() {
    const sel = Eclipse.selected && Eclipse.selected();
    return { ev: sel || Eclipse.findActive(TimeState.current) };
  }

  // The next eclipse of each kind seen from the pin, after ev when there is one.
  function forecast(ev, at) {
    const rows = Sidebar.eclipseForecast(at.lat, at.wlng, ev, _events);
    return rows ? `<div class="info-block">${rows}</div>` : '';
  }

  function render(data, at) {
    _events = {};
    const ev = data.ev;
    if (!ev) return forecast(null, at);
    const local = Sidebar.eclipseLocal(ev, at.lat, at.wlng);
    if (!local) return note(_t('panel.eclipse.not_visible_here')) + forecast(ev, at);

    const block = (key, html) =>
      html ? `<div class="info-block"><div class="info-block-title">${esc(_t(key))}</div>${html}</div>` : '';
    return block('popup.eclipse.diagram', local.diagram) + block('popup.eclipse.table', local.table);
  }

  // A forecast row opens its eclipse as in the sidebar. The click stops at the row: opening moves
  // the clock, which re-renders the card and detaches the row, and Leaflet would then hand the
  // click to the map as a new pin.
  function bindRows(el) {
    el.querySelectorAll('[data-ecl-open]').forEach((row) => {
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        const ev = _events[row.dataset.eclOpen];
        if (ev && Eclipse.openEvent) Eclipse.openEvent(ev);
      });
    });
  }

  PinPopup.register({
    id: 'eclipse',
    tab: 'eclipse',
    label: () => _t('layer.eclipse'),
    active: () => typeof Eclipse !== 'undefined' && PinPopup.layerOn('eclipse'),

    // The forecast moves on once the shown day passes its first eclipse.
    dataKey: () => {
      const c = chosen();
      return c.ev ? idOf(c.ev) : 'next|' + Math.floor(TimeState.current.getTime() / 86400000);
    },
    failed: 'popup.eclipse.failed',

    load() {
      return new Promise((resolve) => Eclipse.ready(resolve)).then(chosen);
    },

    // The title names the eclipse by date and kind; the subtitle names the pin.
    head(at, data) {
      const ev = data && data.ev;
      const title = ev
        ? _t('popup.eclipse.title.' + ev._kind + '.' + (ev.kind || '').toLowerCase(), {
            date: Sidebar.eclipseLocalDate(ev),
          })
        : _t('panel.eclipse.title');
      return { title, sub: whereStr(at.lat, at.lng) };
    },

    render,

    // The lunar readout dodges the Moon discs, which needs the laid-out card.
    placed: (el) => {
      bindRows(el);
      Sidebar.placeLunarSchemStats(el);
    },

    credit: () =>
      '<a href="https://github.com/cosinekitty/astronomy" target="_blank" rel="noopener">Astronomy Engine</a>' +
      ' · <a href="https://eclipse.gsfc.nasa.gov/" target="_blank" rel="noopener">NASA GSFC</a>',
  });
})();
