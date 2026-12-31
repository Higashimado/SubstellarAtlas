/**
 * lp-popup.js — Pin card for light pollution: how the sky at the pin brightened year by year.
 *
 * Reads the same Lorenz atlas tiles as the map for every year the atlas publishes and charts the
 * artificial brightness on a log scale over the atlas's colour zones.
 */

(() => {
  const _t = (k, p) => (typeof I18n !== 'undefined' ? I18n.t(k, p) : k);
  const { esc, GUTTER, PLOT_W, W, LABEL_GAP, labelWidth, whereStr } = PinPopup.ui;

  const YEARS = LightPollution.YEARS;

  // The atlas year the map layer paints at the shown instant.
  const mapYear = () => LightPollution.yearFor(TimeState.current);

  function readYear(lat, lng, year) {
    return new Promise((resolve, reject) => {
      LightPollution.fetch(lat, lng, year, (err, d) => (err ? reject(err) : resolve(d)));
    });
  }

  // Outer edge of the gold ring, so the label gap is measured from the ring as on a bar's top.
  const RING_R = 4.2;

  // Relative luminance of a zone band as it shows: the zone colour at the band's 0.55 opacity over
  // the card's rgb(32, 34, 38).
  function bandLuminance(hex) {
    const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const mix = [32, 34, 38].map((bg, i) => (0.55 * parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) + 0.45 * bg) / 255);
    return 0.2126 * lin(mix[0]) + 0.7152 * lin(mix[1]) + 0.0722 * lin(mix[2]);
  }

  // The map year's brightness index over its gold dot, or under it where the dot sits too close to
  // the top for the digits to fit. Gold fades into the pale zones from 4b up, so above a band
  // luminance of 0.1 the digits turn dark.
  function mapYearLabel(cx, cy, ratio, top, ratioAt) {
    const text = LightPollution.roundBrightness(ratio);
    const half = labelWidth(text) / 2;
    const lx = Math.min(Math.max(cx, GUTTER + half), GUTTER + PLOT_W - half);
    const above = cy - RING_R - LABEL_GAP;
    const ly = above - 7 >= top ? above : cy + RING_R + LABEL_GAP + 7;
    const band = LightPollution.zoneInfo(ratioAt(ly - 3.5));
    const ink = bandLuminance(band.color) > 0.1 ? ' cp-lp-label-ink' : '';
    return `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="cp-bar-label cp-bar-label-now${ink}" text-anchor="middle">${text}</text>`;
  }

  // ---- Chart ----

  function chart(points) {
    const shown = mapYear();
    const top = 6;
    const h = 96;
    const bottom = top + h;
    const ratios = points.map((p) => Math.max(p.ratio, 0.001));

    // At least one decade tall, so a flat record does not stretch noise across the chart.
    let lo = Math.log10(Math.min(...ratios) / 1.6);
    let hi = Math.log10(Math.max(...ratios) * 1.6);
    if (hi - lo < 1) {
      const c = (hi + lo) / 2;
      lo = c - 0.5;
      hi = c + 0.5;
    }
    const y = (r) => top + h - ((Math.log10(Math.max(r, 0.001)) - lo) / (hi - lo)) * h;
    const ratioAt = (yy) => 10 ** (lo + ((top + h - yy) / h) * (hi - lo));
    const yr0 = YEARS[0];
    const yr1 = YEARS[YEARS.length - 1];
    const pad = 10;
    const x = (yr) => GUTTER + pad + ((yr - yr0) / (yr1 - yr0)) * (PLOT_W - 2 * pad);

    let bands = '';
    for (const z of LightPollution.ZONES) {
      const a = Math.max(Math.log10(Math.max(z.min, 1e-4)), lo);
      const b = Math.min(Math.log10(Math.min(z.max, 1e4)), hi);
      if (b <= a) continue;
      const yb = y(10 ** a);
      const yt = y(10 ** b);
      bands += `<rect x="${GUTTER}" y="${yt.toFixed(1)}" width="${PLOT_W}" height="${(yb - yt).toFixed(1)}" fill="${z.color}" class="cp-zone"/>`;
      if (yb - yt >= 9) {
        bands += `<text x="${GUTTER - 4}" y="${((yt + yb) / 2 + 3).toFixed(1)}" class="cp-tick" text-anchor="end">${z.zone}</text>`;
      }
    }

    let ticks = '';
    for (const yr of YEARS) {
      ticks += `<text x="${x(yr).toFixed(1)}" y="${bottom + 11}" class="cp-tick" text-anchor="middle">${yr}</text>`;
    }

    const pts = points.map((p) => x(p.year).toFixed(1) + ',' + y(p.ratio).toFixed(1)).join(' ');
    let dots = '';
    let label = '';
    for (const p of points) {
      if (p.year === shown) label = mapYearLabel(x(p.year), y(p.ratio), p.ratio, top, ratioAt);
      const tip = '{{' + p.mpsas.toFixed(2) + '}} mag/arcsec²';
      dots +=
        `<circle cx="${x(p.year).toFixed(1)}" cy="${y(p.ratio).toFixed(1)}" r="5" class="cp-lp-dot-halo"/>` +
        `<circle cx="${x(p.year).toFixed(1)}" cy="${y(p.ratio).toFixed(1)}" r="3.2" fill="${p.zoneColor}"` +
        ` class="cp-lp-dot${p.year === shown ? ' cp-lp-dot-map' : ''}"/>` +
        `<circle cx="${x(p.year).toFixed(1)}" cy="${y(p.ratio).toFixed(1)}" r="9" class="cp-hit" data-tip="${esc(tip)}"/>`;
    }

    const svgH = bottom + 14;
    return (
      `<svg class="cp-chart" viewBox="0 0 ${W} ${svgH}" width="${W}" height="${svgH}">` +
      bands +
      `<rect x="${GUTTER}" y="${top}" width="${PLOT_W}" height="${h}" class="cp-frame"/>` +
      `<polyline points="${pts}" class="cp-lp-halo"/>` +
      `<polyline points="${pts}" class="cp-lp-line"/>` +
      dots +
      label +
      ticks +
      `</svg>`
    );
  }

  // Zone colour key, one swatch per zone in the chart's band shade.
  function zoneKey() {
    const zones = LightPollution.ZONES;
    const sw = 8;
    const rects = zones
      .map((z, i) => `<rect x="${i * sw}" width="${sw}" height="8" fill="${z.color}" class="cp-zone"/>`)
      .join('');
    return (
      `<span class="cp-ramp-wrap">${esc(zones[0].zone)}` +
      `<svg class="cp-ramp" viewBox="0 0 ${zones.length * sw} 8" width="${zones.length * sw}" height="8">${rects}</svg>` +
      `${esc(zones[zones.length - 1].zone)}</span>`
    );
  }

  // ---- Reading ----

  // The shown atlas year in plain figures, ahead of the chart that compares the years.
  function reading(points) {
    const shown = mapYear();
    const p = points.find((q) => q.year === shown) || points[points.length - 1];
    const loc = typeof I18n !== 'undefined' ? I18n.getLocale() : 'en';
    const mpsas = new Intl.NumberFormat(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(p.mpsas);
    const gloss = typeof I18n !== 'undefined' ? I18n.glossAttr('lp_zone') : '';
    return (
      `<div class="info-block">` +
      `<div class="cp-lp-read"><span class="cp-lp-mpsas">${mpsas} mag/arcsec²</span>` +
      `<span class="cp-lp-zone"${gloss}>${esc(_t('tooltip.lp.level', { zone: p.zone }))}</span></div>` +
      `</div>`
    );
  }

  // ---- Card ----

  function render(data) {
    if (data.out) return PinPopup.ui.note(_t('panel.lp.error.out_of_bounds'));
    return (
      reading(data.points) +
      `<div class="info-block"><div class="info-block-title">` +
      `${esc(_t('popup.lp.chart'))}</div>` +
      chart(data.points) +
      `<div class="cp-legend">${zoneKey()}</div>` +
      `</div>`
    );
  }

  PinPopup.register({
    id: 'lp',
    tab: 'lp',
    label: () => _t('panel.lp.title'),
    active: () => PinPopup.layerOn('lp'),
    failed: 'panel.lp.error.fetch_failed',

    load(at) {
      return Promise.allSettled(YEARS.map((yr) => readYear(at.lat, at.wlng, yr))).then((res) => {
        const ok = res.filter((r) => r.status === 'fulfilled').map((r) => r.value);
        if (!ok.length) throw res[0].reason || new Error('no year read');
        if (ok[0].outOfBounds) return { out: true };
        return { points: ok.sort((a, b) => a.year - b.year) };
      });
    },

    head(at) {
      return {
        title: _t('panel.lp.title'),
        sub: whereStr(at.lat, at.lng),
      };
    },

    render,
    frameKey: () => String(mapYear()),

    credit: () =>
      '© <a href="https://djlorenz.github.io/astronomy/lp/" target="_blank" rel="noopener">D.J. Lorenz</a>' +
      ' (VIIRS)',
  });
})();
