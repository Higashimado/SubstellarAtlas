/**
 * meteor-popup.js — pin card for meteor showers: the ZHR measured through the season, the altitude
 * of the radiant at the pin, and the total predicted for the next 24 hours.
 *
 * Shows one active shower at a time, the measured ones first, the strongest leading. A shower
 * without a measurement shows the catalogue's figures and needs no network.
 * Data sources: Global Meteor Network shower fluxes, published daily as plots and read by FluxPlot;
 * the IMO Working List of Visual Meteor Showers; the light-pollution atlas read by LightPollution.
 * Moonlight on the zenith follows Krisciunas & Schaefer 1991 (PASP 103, 1033).
 */

(() => {
  const _t = (k, p) => (typeof I18n !== 'undefined' ? I18n.t(k, p) : k);
  const { esc, GUTTER, W, LABEL_GAP, labelBox, hLine } = PinPopup.ui;
  const { row, whereStr, fmtDay, fmtTime, fmtDayTime, midnights, nights } = PinPopup.ui;

  // Both sides carry an axis here: the rate on the left, the radiant's altitude on the right.
  const PLOT_W = W - 2 * GUTTER;

  const SITE_URL = 'https://globalmeteornetwork.org/flux/';
  const PLOTS_URL = SITE_URL + 'plots/';
  const IMO_URL = 'https://www.imo.net/';
  const H = 3600000;
  const DAY = 24 * H;
  const YEAR_DAYS = 365.2422;

  // The plots change once a day and the server refuses bursts of requests: keep what has been read,
  // and fetch the plots one after another.
  const KEEP_MS = 60 * 60000;

  // ---- Seasons ----

  // The instant nearest to `near` (ms) when the Sun reaches the given J2000 longitude.
  function timeOfSol(sol, near) {
    let t = near;
    for (let i = 0; i < 4; i++) {
      const off = ((sol - Meteor.solarLongitude(new Date(t)) + 540) % 360) - 180;
      t += (off / 360) * YEAR_DAYS * DAY;
    }
    return t;
  }

  // Showers active at the shown instant, strongest first, each with the instant of its maximum in
  // this return and that year, by which the network files its plots.
  function seasons() {
    const date = TimeState.current;
    return Meteor.activeAt(date)
      .sort((a, b) => b.zhr - a.zhr)
      .map((s) => {
        const maxMs = timeOfSol(s.sol_lon, date.getTime());
        return { shower: s, maxMs, year: new Date(maxMs).getUTCFullYear() };
      });
  }

  const nearNow = () => Math.abs(TimeState.current.getTime() - Date.now()) < DAY / 2;

  // ---- Feeds ----

  const _kept = new Map();

  function keep(key, read) {
    const had = _kept.get(key);
    if (had && Date.now() - had.at < KEEP_MS) return had.promise;
    const promise = read();
    _kept.set(key, { at: Date.now(), promise });
    promise.catch(() => _kept.delete(key));
    return promise;
  }

  function get(url) {
    return fetch(url).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    });
  }

  // The folder's listing: 'QUA2026' → { file, sol0, sol1 }.
  function readListing() {
    return keep('listing', () =>
      get(PLOTS_URL)
        .then((r) => r.text())
        .then((html) => {
          const out = new Map();
          const names = /href="(flux_([A-Z]{3})_sol(?:%3D|=)([\d.]+)-([\d.]+)_year_(\d{4})\.png)"/g;
          for (const m of html.matchAll(names)) out.set(m[2] + m[5], { file: m[1], sol0: +m[3], sol1: +m[4] });
          return out;
        })
    );
  }

  // Peak ZHR of all showers and the sporadic background over the next 24 hours, from the network's
  // page. Optional: the card is drawn without it.
  function readTotal() {
    return keep('total', () =>
      get(SITE_URL)
        .then((r) => r.text())
        .then((html) => {
          const dial = /Visual ZHR([\s\S]*?)meteors\/hr/.exec(html);
          const m = dial && /(\d+)\D*$/.exec(dial[1].replace(/<[^>]*>/g, ' '));
          return m ? +m[1] : null;
        })
    ).catch(() => null);
  }

  async function readPlot(file) {
    const blob = await get(PLOTS_URL + file).then((r) => r.blob());
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    return FluxPlot.read(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
  }

  // One shower's season: { t0, t1, points: [{ t, zhr }] }, with no points when its plot could not
  // be fetched or made out, for the card to link to the picture alone. Null for an empty plot.
  async function readSeason(entry, near) {
    const mid = timeOfSol((entry.sol0 + entry.sol1) / 2, near);
    const t0 = timeOfSol(entry.sol0, mid);
    const t1 = timeOfSol(entry.sol1, mid);
    const points = await keep(entry.file, () => readPlot(entry.file)).catch((err) => {
      console.warn('[MeteorPopup] ' + entry.file + ' read failed:', err && err.message);
      return null;
    });
    if (points && !points.length) return null;
    return {
      url: PLOTS_URL + entry.file.replace('.png', '_full.png'),
      t0,
      t1,
      points: (points || []).map((p) => ({ t: t0 + p.u * (t1 - t0), zhr: p.zhr })),
    };
  }

  // ---- Chart ----

  // Tops of the ZHR axis, shared by all showers so that their charts compare; the last ones are for
  // outbursts.
  const SCALES = [10, 50, 200, 500, 1000];

  const fmtZhr = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));

  // A smooth curve through the measurements: at each step a parabola fitted to the nearest points,
  // the nearer the heavier, which keeps the height of a sharp maximum. It breaks at long gaps.
  // Returns runs of [t, zhr].
  function fitRuns(points, t0, t1) {
    const n = points.length;
    if (n < 6) return [];
    const near = Math.min(n, Math.max(7, Math.min(11, Math.round(n * 0.08))));
    const step = (t1 - t0) / PLOT_W;
    const gap = (t1 - t0) / 8;
    const out = [];
    let run = [];
    let i = 0;
    for (let t = points[0].t; t <= points[n - 1].t; t += step) {
      while (i < n - 2 && points[i + 1].t < t) i++;
      if (points[i + 1].t - points[i].t > gap) {
        if (run.length) out.push(run);
        run = [];
        continue;
      }
      let lo = i;
      let hi = i + 1;
      while (hi - lo + 1 < near) {
        if (hi === n - 1 || (lo > 0 && t - points[lo - 1].t < points[hi + 1].t - t)) lo--;
        else hi++;
      }
      run.push([t, Math.max(0, parabolaAt(points, lo, hi, t))]);
    }
    if (run.length) out.push(run);
    return out;
  }

  // Value at t of the weighted least-squares parabola through points lo to hi, from the normal
  // equations with t as origin, so that the value is the constant term.
  function parabolaAt(points, lo, hi, t) {
    const reach = Math.max(t - points[lo].t, points[hi].t - t) * 1.05 || 1;
    const m = [0, 0, 0, 0, 0];
    const v = [0, 0, 0];
    for (let i = lo; i <= hi; i++) {
      const d = (points[i].t - t) / reach;
      const w = (1 - Math.abs(d) ** 3) ** 3;
      for (let k = 0; k < 5; k++) m[k] += w * d ** k;
      for (let k = 0; k < 3; k++) v[k] += w * d ** k * points[i].zhr;
    }
    const det = (a, b, c) =>
      a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    const whole = det([m[0], m[1], m[2]], [m[1], m[2], m[3]], [m[2], m[3], m[4]]);
    if (Math.abs(whole) < 1e-9) return v[0] / m[0];
    return det([v[0], m[1], m[2]], [v[1], m[2], m[3]], [v[2], m[3], m[4]]) / whole;
  }

  // Apparent altitude in degrees of the radiant at the pin, as a function of time in ms. The
  // radiant stays put among the stars, so its sub-point only slides west at the sidereal rate.
  function altitudeOf(shower, at, t0) {
    const r = Math.PI / 180;
    const sub = Meteor.locate(shower, new Date(t0));
    const s = Math.sin(at.lat * r) * Math.sin(sub.lat * r);
    const c = Math.cos(at.lat * r) * Math.cos(sub.lat * r);
    return (t) => {
      const lng = sub.lng - ((t - t0) / DAY) * 360.98565;
      const alt = Math.asin(Math.max(-1, Math.min(1, s + c * Math.cos((at.wlng - lng) * r)))) / r;
      return alt + Astronomy.Refraction('normal', alt);
    };
  }

  // The radiant's altitude as hills along the time axis, the full height of the plot being 90°.
  function altitudeHills(alt, t0, t1, x, bottom, h) {
    const step = Math.min(DAY / 24, (t1 - t0) / PLOT_W);
    let d = `M${GUTTER} ${bottom}`;
    for (let t = t0; t <= t1; t += step) {
      d += `L${x(t).toFixed(1)} ${(bottom - (Math.max(0, alt(t)) / 90) * h).toFixed(1)}`;
    }
    return `<path d="${d}L${GUTTER + PLOT_W} ${bottom}Z" class="cp-alt-hills"/>`;
  }

  function zhrChart(season, shower, at) {
    const { t0, t1, points } = season;
    const top = 17;
    const h = 64;
    const bottom = top + h;
    const peak = points.reduce((a, b) => (b.zhr > a.zhr ? b : a));
    const max = SCALES.find((v) => v >= peak.zhr) || peak.zhr;
    const x = (t) => GUTTER + ((t - t0) / (t1 - t0)) * PLOT_W;
    const y = (v) => bottom - (v / max) * h;

    const labelX = Math.min(Math.max(x(peak.t), GUTTER + 10), GUTTER + PLOT_W - 10);
    const labelY = y(peak.zhr) - LABEL_GAP;
    const boxes = [labelBox(labelX, labelY, fmtZhr(peak.zhr))];

    let grid = '';
    for (const v of [0, max / 2, max]) {
      grid +=
        hLine(GUTTER, GUTTER + PLOT_W, y(v), 'cp-grid', boxes) +
        `<text x="${GUTTER - 4}" y="${(y(v) + 3).toFixed(1)}" class="cp-tick" text-anchor="end">${Math.round(v)}</text>` +
        `<text x="${GUTTER + PLOT_W + 4}" y="${(y(v) + 3).toFixed(1)}" class="cp-tick">${(v / max) * 90}°</text>`;
    }

    // As many dates as fit at about 50 px each.
    const days = midnights(t0, t1);
    const every = Math.max(1, Math.ceil(days.length / (PLOT_W / 50)));
    for (let i = Math.floor(every / 2); i < days.length; i += every) {
      const dx = x(days[i]).toFixed(1);
      grid +=
        `<line x1="${dx}" x2="${dx}" y1="${top}" y2="${bottom}" class="cp-grid"/>` +
        `<text x="${dx}" y="${bottom + 11}" class="cp-tick" text-anchor="middle">${esc(fmtDay(days[i]))}</text>`;
    }

    const hills = altitudeHills(altitudeOf(shower, at, t0), t0, t1, x, bottom, h);
    const fit = fitRuns(points, t0, t1)
      .map(
        (run) =>
          `<polyline points="${run.map(([t, v]) => x(t).toFixed(1) + ',' + y(v).toFixed(1)).join(' ')}" class="cp-zhr-fit"/>`
      )
      .join('');

    let dots = '';
    let hits = '';
    points.forEach((p, i) => {
      dots += `<circle cx="${x(p.t).toFixed(1)}" cy="${y(p.zhr).toFixed(1)}" r="1.3" class="cp-zhr-dot"/>`;

      // Each point answers for the ground halfway to its neighbours, but not across a long gap.
      const a = Math.max(i ? (x(points[i - 1].t) + x(p.t)) / 2 : 0, x(p.t) - 6);
      const b = Math.min(i < points.length - 1 ? (x(points[i + 1].t) + x(p.t)) / 2 : W, x(p.t) + 6);
      const tip = fmtDayTime(p.t) + ' ' + _t('meteor.zhr') + ' {{' + fmtZhr(p.zhr) + '}}';
      hits += `<rect x="${a.toFixed(2)}" y="${top}" width="${Math.max(0.5, b - a).toFixed(2)}" height="${h}" class="cp-hit" data-tip="${esc(tip)}" data-jump="${Math.round(p.t)}"/>`;
    });

    const mark = (t, cls) =>
      t >= t0 && t <= t1
        ? `<line x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="${top}" y2="${bottom}" class="${cls}"/>`
        : '';
    const now = Date.now();
    const shown = TimeState.current.getTime();
    const marks = mark(now, 'cp-now-line') + (Math.abs(shown - now) > H / 2 ? mark(shown, 'cp-at-line') : '');

    const svgH = bottom + 14;
    return (
      `<svg class="cp-chart" viewBox="0 0 ${W} ${svgH}" width="${W}" height="${svgH}">` +
      hills +
      grid +
      marks +
      dots +
      fit +
      `<text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" class="cp-bar-label" text-anchor="middle">${fmtZhr(peak.zhr)}</text>` +
      hits +
      `</svg>`
    );
  }

  // ---- Night Chart ----

  // The night at the pin that is running at the shown instant, or else the next one, as
  // [sunset, sunrise] in ms; null where the Sun does not set.
  function comingNight(at) {
    const t = TimeState.current.getTime();
    const span = nights(at.lat, at.wlng, t - 1.5 * DAY, t + 2 * DAY).find((s) => s[1] > t);
    if (!span) return null;
    const [a, b] = span;
    if (b - a <= DAY) return span;
    const from = Math.max(a, t - DAY / 2);
    return [from, from + DAY];
  }

  // The radiant's altitude through one night, for a shower with no measured curve. `tip` shows
  // while the pointer is on the plot.
  function nightChart(shower, at, [t0, t1], tip) {
    const top = 6;
    const h = 56;
    const bottom = top + h;
    const x = (t) => GUTTER + ((t - t0) / (t1 - t0)) * PLOT_W;

    let grid = '';
    for (const deg of [0, 45, 90]) {
      const y = bottom - (deg / 90) * h;
      grid +=
        hLine(GUTTER, GUTTER + PLOT_W, y, 'cp-grid', []) +
        `<text x="${GUTTER - 4}" y="${(y + 3).toFixed(1)}" class="cp-tick" text-anchor="end">${deg}°</text>`;
    }
    for (let t = Math.ceil(t0 / H) * H; t <= t1; t += H) {
      const label = fmtTime(t);
      if (parseInt(label, 10) % 3) continue;
      const dx = x(t).toFixed(1);
      grid +=
        `<line x1="${dx}" x2="${dx}" y1="${top}" y2="${bottom}" class="cp-grid"/>` +
        `<text x="${dx}" y="${bottom + 11}" class="cp-tick" text-anchor="middle">${label}</text>`;
    }

    const mark = (t, cls) =>
      t >= t0 && t <= t1
        ? `<line x1="${x(t).toFixed(1)}" x2="${x(t).toFixed(1)}" y1="${top}" y2="${bottom}" class="${cls}"/>`
        : '';
    const now = Date.now();
    const shown = TimeState.current.getTime();
    const marks = mark(now, 'cp-now-line') + (Math.abs(shown - now) > H / 2 ? mark(shown, 'cp-at-line') : '');

    const svgH = bottom + 14;
    return (
      `<svg class="cp-chart" viewBox="0 0 ${W} ${svgH}" width="${W}" height="${svgH}">` +
      altitudeHills(altitudeOf(shower, at, t0), t0, t1, x, bottom, h) +
      grid +
      marks +
      (tip
        ? `<rect x="${GUTTER}" y="${top}" width="${PLOT_W}" height="${h}" class="cp-hit" data-tip="${esc(tip)}"/>`
        : '') +
      `</svg>`
    );
  }

  // ---- Expected Count ----

  // The sky brightness at the pin's zenith without the Moon, in mag per square arcsecond; null
  // offline and outside the atlas.
  function readSky(at) {
    if (typeof LightPollution === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
      setTimeout(resolve, 8000, null);
      LightPollution.fetch(at.lat, at.wlng, LightPollution.yearFor(TimeState.current), (err, res) =>
        resolve(err || !res || res.outOfBounds ? null : res.mpsas)
      );
    });
  }

  // Faintest star the naked eye makes out at the zenith at time t: the artificial and natural sky
  // of the atlas plus moonlight, with sky brightness turned into a magnitude by the usual
  // conversion for sky quality meters. Brightnesses add in nanolamberts.
  function limitingMag(mpsas, at, t) {
    const date = new Date(t);
    let sky = 34.08 * Math.exp(20.7233 - 0.92104 * mpsas);
    const moonAlt = bodyHorizontal(Astronomy.Body.Moon, date, at.lat, at.wlng).alt;
    if (moonAlt > 0) {
      const phase = Astronomy.Illumination(Astronomy.Body.Moon, date).phase_angle;
      const z = ((90 - moonAlt) * Math.PI) / 180;
      const dist = 90 - moonAlt; // the Moon's distance from the zenith, degrees
      const light = 10 ** (-0.4 * (3.84 + 0.026 * phase + 4e-9 * phase ** 4));
      const scatter = 10 ** 5.36 * (1.06 + Math.cos(z) ** 2) + 10 ** (6.15 - Math.max(10, dist) / 40);
      const EXTINCTION = 0.172; // mag per air mass, V band
      const airmass = 1 / Math.sqrt(1 - 0.96 * Math.sin(z) ** 2);
      sky += scatter * light * 10 ** (-0.4 * EXTINCTION * airmass) * (1 - 10 ** (-0.4 * EXTINCTION));
    }
    const v = (20.7233 - Math.log(sky / 34.08)) / 0.92104;
    return 7.93 - 5 * Math.log10(10 ** (4.316 - v / 5) + 1);
  }

  // ZHR as a function of time: the fitted measurements where they reach, else the catalogue's peak
  // value through the night of the maximum and nothing on other nights.
  function zhrAt(item, night) {
    const season = item.season;
    const runs = season ? fitRuns(season.points, season.t0, season.t1) : [];
    const peakNight = !item.shower.variable && Math.abs(item.maxMs - (night[0] + night[1]) / 2) <= DAY / 2;
    return (t) => {
      const run = runs.find((r) => t >= r[0][0] && t <= r[r.length - 1][0]);
      if (run) return run.find((p) => p[0] >= t)[1];
      return peakNight ? item.shower.zhr : null;
    };
  }

  // The most meteors an observer at the pin can expect to see in one clock hour of the coming
  // night; null when an input is missing. Only hours with the Sun more than 12°
  // down count.
  function bestRate(item, at, mpsas) {
    const night = comingNight(at);
    if (mpsas === null || !night) return null;
    const zhr = zhrAt(item, night);
    const alt = altitudeOf(item.shower, at, night[0]);
    let best = null;
    for (let from = Math.ceil(night[0] / H) * H; from + H <= night[1]; from += H) {
      const t = from + H / 2;
      if (bodyHorizontal(Astronomy.Body.Sun, new Date(t), at.lat, at.wlng).alt > -12) continue;
      const z = zhr(t);
      if (z === null) continue;
      const height = Math.max(0, Math.sin((alt(t) * Math.PI) / 180));
      const rate = z * height * item.shower.r ** (limitingMag(mpsas, at, t) - 6.5);
      if (best === null || rate > best) best = rate;
    }
    return best;
  }

  function expectedRow(item, at, mpsas) {
    const best = bestRate(item, at, mpsas);
    if (best === null) return '';
    const rate = best < 0.5 ? '0' : best < 1 ? '&lt;1' : '≈ ' + Math.round(best);
    return row(esc(_t('popup.meteor.expected')), rate, _t('popup.meteor.expected.tooltip'));
  }

  // ---- Card ----

  // Block titles are set in capitals, which would turn the σ of a star's name into Σ.
  const greekSafe = (text) => esc(text).replace(/[α-ω]/g, '<span class="cp-sym">$&</span>');

  // The shower chosen with the arrows, by code; null for the strongest. A new pin starts afresh.
  let _chosen = null;

  // Codes in the order last drawn, for the arrows to step through, and the one on show.
  let _order = [];
  let _onShow = null;
  let _plotUrl = null; // the plot on show, which the credit links to
  let _listed = true; // whether the network's listing could be read

  // ZHR measured nearest to the shown instant.
  function rateNow(item) {
    const t = TimeState.current.getTime();
    let best = null;
    for (const p of item.season.points) {
      if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    }
    return best ? best.zhr : -1;
  }

  function step(what) {
    const n = _order.length;
    if (!n) return;
    _chosen = _order[(_order.indexOf(_onShow) + (what === 'prev' ? n - 1 : 1)) % n];
  }

  function arrow(what) {
    const d = what === 'prev' ? 'M7.5 2 3.5 6l4 4' : 'M4.5 2l4 4-4 4';
    return (
      `<button type="button" class="cp-step" data-pp-act="${what}" aria-label="${esc(_t('popup.meteor.' + what))}">` +
      `<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="${d}"/></svg></button>`
    );
  }

  // `total` is the row for all showers together, or empty.
  function showerBlock(item, at, total, mpsas) {
    const s = item.shower;
    const obs = GeoUtils.skyObservation(s.ra, s.dec, TimeState.current);
    let html =
      `<div class="info-block"><div class="cp-stepper">` +
      `<div class="info-block-title">${greekSafe(Meteor.displayName(s))} ${item.year}</div>` +
      (_order.length > 1
        ? arrow('prev') +
          `<span class="cp-step-n">${_order.indexOf(s.code) + 1}/${_order.length}</span>` +
          arrow('next')
        : '') +
      `</div>` +
      total +
      (obs ? row(esc(_t('popup.meteor.radiant')), obs.alt.toFixed(1) + '°', _t('glossary.radiant_altitude')) : '') +
      expectedRow(item, at, mpsas);
    if (!item.season) {
      const night = comingNight(at);
      return (
        html +
        row('IMO ' + esc(_t('meteor.zhr')), s.variable ? esc(_t('meteor.zhr_variable')) : s.zhr, _t('glossary.zhr')) +
        row(esc(_t('popup.meteor.max')), fmtDayTime(item.maxMs)) +
        (night
          ? nightChart(s, at, night, _listed ? _t('popup.meteor.no_curve') : '') +
            `<div class="cp-legend cp-legend-pairs"><span class="cp-pair"><span class="cp-key cp-key-alt"></span>` +
            `<span data-tip="${esc(_t('popup.meteor.hills.tooltip'))}">${esc(_t('popup.meteor.radiant'))}</span></span></div>`
          : '') +
        (_listed ? '' : `<div class="cp-note">${esc(_t('popup.meteor.unreachable'))}</div>`) +
        `</div>`
      );
    }
    if (!item.season.points.length) {
      const text = esc(_t('popup.meteor.plot'));
      const link = `<a href="${esc(item.season.url)}" target="_blank" rel="noopener">${text}</a>`;
      return html + `<div class="cp-note">${link}</div></div>`;
    }
    const { t0, t1 } = item.season;
    const inSeason = (t) => t >= t0 && t <= t1;
    const key = (cls, text, tip) =>
      `<span class="cp-pair"><span class="${cls}"></span>` +
      `<span${tip ? ` data-tip="${esc(_t(tip))}"` : ''}>${esc(_t(text))}</span></span>`;
    html +=
      zhrChart(item.season, s, at) +
      `<div class="cp-legend cp-legend-pairs">` +
      key('cp-key cp-key-zhr', 'popup.meteor.measured', 'popup.meteor.measured.tooltip') +
      key('cp-key cp-key-alt', 'popup.meteor.radiant', 'popup.meteor.hills.tooltip') +
      (inSeason(Date.now()) ? key('cp-key cp-key-now', 'popup.legend.now') : '') +
      (inSeason(TimeState.current.getTime()) ? key('cp-key cp-key-at', 'popup.legend.at') : '') +
      `</div>`;
    return html + `</div>`;
  }

  PinPopup.register({
    id: 'meteor',
    tab: 'meteor',
    label: () => _t('popup.meteor.tab'),

    // Showers come on with the sky layer, so placing a pin does not open this card by itself.
    quiet: true,
    active: () => typeof Meteor !== 'undefined' && !!Meteor.isOn() && Meteor.activeAt(TimeState.current).length > 0,
    dataKey: () =>
      seasons()
        .map((s) => s.shower.code + s.year)
        .join(',') + (nearNow() ? '|now' : ''),
    frameKey: () => Math.floor(TimeState.current.getTime() / 600000) + '|' + Math.floor(Date.now() / 600000),
    failed: 'popup.meteor.failed',
    act: step,

    async load(at) {
      _chosen = null;
      const sky = readSky(at);
      const list = seasons();
      const near = TimeState.current.getTime();
      const wantTotal = nearNow();

      // Offline the card still stands, on the catalogue's figures.
      const listing = await readListing().catch((err) => {
        console.warn('[MeteorPopup] listing read failed:', err && err.message);
        return null;
      });
      const total = listing && wantTotal ? await readTotal() : null;
      const showers = [];
      for (const s of list) {
        const entry = listing && listing.get(s.shower.code + s.year);
        showers.push({ ...s, season: entry ? await readSeason(entry, near) : null });
      }
      return { readAt: listing ? _kept.get('listing').at : null, total, showers, mpsas: await sky };
    },

    head(at) {
      return { title: _t('popup.meteor.title'), sub: whereStr(at.lat, at.lng) };
    },

    render(data, at) {
      const total =
        data.total == null ? '' : row(esc(_t('popup.meteor.total')), data.total, _t('popup.meteor.total.tooltip'));

      // Measured showers first, by the rate at the shown instant; the rest keep their ZHR order.
      const measured = data.showers
        .filter((e) => e.season)
        .map((item) => ({ item, rate: rateNow(item) }))
        .sort((a, b) => b.rate - a.rate)
        .map((e) => e.item);
      const list = measured.concat(data.showers.filter((e) => !e.season));
      _plotUrl = null;
      _listed = data.readAt !== null;
      if (!list.length) return '';
      const item = list.find((e) => e.shower.code === _chosen) || list[0];
      _order = list.map((e) => e.shower.code);
      _onShow = item.shower.code;
      _plotUrl = item.season ? item.season.url : null;
      return showerBlock(item, at, total, data.mpsas);
    },

    credit: (data) => {
      const gmn =
        data && data.readAt !== null && (_plotUrl || data.total != null)
          ? (_plotUrl
              ? `<a href="${esc(_plotUrl)}" target="_blank" rel="noopener" data-tip="${esc(_t('popup.meteor.plot'))}">`
              : `<a href="${SITE_URL}" target="_blank" rel="noopener">`) +
            'Global Meteor Network</a> ' +
            esc(_t('credits.updated', { time: new Date(data.readAt).toISOString().slice(11, 16) + ' UTC' }))
          : '';
      const imo = _plotUrl ? '' : `<a href="${IMO_URL}" target="_blank" rel="noopener">IMO</a>`;
      return '© ' + [imo, gmn].filter(Boolean).join(' · ');
    },
  });
})();
