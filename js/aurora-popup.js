/**
 * aurora-popup.js — Pin card for aurora: the past week's geomagnetic activity, the three-day
 * forecast, the 27-day outlook, and the Kp the pin needs.
 *
 * Kp says how far the auroral oval reaches from the magnetic pole, so the pin's geomagnetic
 * latitude turns it into a threshold: the Kp at which aurora shows low over the poleward horizon.
 * It is drawn across both charts, and bars that fall short of it are shaded.
 *
 * Data sources: NOAA SWPC planetary K-index (observed, estimated, predicted) and the 27-day
 * outlook table.
 */

(() => {
  const _t = (k, p) => (typeof I18n !== 'undefined' ? I18n.t(k, p) : k);
  const { esc, GUTTER, PLOT_W, W, LABEL_GAP, labelWidth, labelBox, hLine } = PinPopup.ui;
  const { whereStr, fmtDay, fmtDayTime, fmtTime } = PinPopup.ui;
  const { nights, timeline, timelineLegend } = PinPopup.ui;

  const KP_URL = 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json';
  const OUTLOOK_URL = 'https://services.swpc.noaa.gov/text/27-day-outlook.txt';
  const H = 3600000;
  const KP_STEP = 3 * H;

  // Both feeds are global, so one read serves every pin for a while.
  const KEEP_MS = 10 * 60000;
  let _feeds = null;

  // Geomagnetic north pole of the IGRF dipole for 2025.
  const POLE_LAT = 80.8;
  const POLE_LNG = -72.7;

  // Equatorward edge of the oval in geomagnetic latitude by Kp, after the widely used table that
  // runs from 66.5° at Kp 0 to 48.1° at Kp 9, close to linear.
  const EDGE_KP0 = 66.5;
  const EDGE_PER_KP = 2.05;

  // Aurora's lower border sits near 110 km; from 4.5° of latitude away it stands 10° above the
  // horizon.
  const LOW_SKY_REACH = 4.5;

  function magLat(lat, lng) {
    const r = Math.PI / 180;
    const s =
      Math.sin(lat * r) * Math.sin(POLE_LAT * r) +
      Math.cos(lat * r) * Math.cos(POLE_LAT * r) * Math.cos((lng - POLE_LNG) * r);
    return Math.asin(Math.max(-1, Math.min(1, s))) / r;
  }

  const kpToReach = (mlatAbs) => (EDGE_KP0 - mlatAbs) / EDGE_PER_KP;

  // ---- Feeds ----
  // The K-index feed has been both an array of objects and a header row over arrays; read either.
  function parseKp(json) {
    const out = [];
    for (const r of json || []) {
      const o = Array.isArray(r) ? { time_tag: r[0], kp: r[1], observed: r[2], noaa_scale: r[3] } : r;
      const t = new Date(String(o.time_tag).replace(' ', 'T') + 'Z').getTime();
      const kp = parseFloat(o.kp);
      if (!isFinite(t) || !isFinite(kp)) continue;
      out.push({ t, kp, kind: o.observed || 'predicted', scale: o.noaa_scale || null });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Rows read "2026 Nov 02  95  10  3": date, radio flux, Ap, largest Kp of the UTC day.
  function parseOutlook(text) {
    const out = [];
    for (const line of String(text).split('\n')) {
      const m = /^(\d{4})\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+\d+\s+\d+\s+(\d+)/.exec(line.trim());
      if (!m) continue;
      const mo = MONTHS.indexOf(m[2]);
      if (mo < 0) continue;
      out.push({ t: Date.UTC(+m[1], mo, +m[3]), kp: +m[4] });
    }
    return out;
  }

  function readFeeds() {
    if (_feeds && Date.now() - _feeds.at < KEEP_MS) return _feeds.promise;
    const at = Date.now();
    const kp = fetch(KP_URL).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });

    // The outlook is a bonus; the card stands without it.
    const outlook = fetch(OUTLOOK_URL)
      .then((r) => (r.ok ? r.text() : ''))
      .catch(() => '');
    const promise = Promise.all([kp, outlook]).then(([k, o]) => ({ at, kp: parseKp(k), outlook: parseOutlook(o) }));
    _feeds = { at, promise };
    promise.catch(() => {
      _feeds = null;
    });
    return promise;
  }

  // ---- Charts ----

  function kpClass(kp) {
    return kp >= 5 ? 'cp-kp-storm' : kp >= 4 ? 'cp-kp-active' : 'cp-kp-quiet';
  }

  // A bar's look says two things at once: shaded when its Kp falls short of the low-sky threshold,
  // dashed when it is a forecast. Colour stays with the NOAA scale.
  function barClass(kp, need, ahead) {
    return 'cp-kp ' + kpClass(kp) + (kp < need ? ' cp-kp-below' : '') + (ahead ? ' cp-kp-ahead' : '');
  }

  // A dashed outline is drawn half outside its rect, so a forecast bar is drawn half a stroke
  // smaller all round to keep its footprint the same as an observed one's.
  function bar(bx, by, bw, bh, cls, ahead, attrs) {
    const d = ahead ? 0.5 : 0;
    return `<rect x="${(bx + d).toFixed(2)}" y="${(by + d).toFixed(1)}" width="${Math.max(0.5, bw - 2 * d).toFixed(2)}" height="${Math.max(0.5, bh - 2 * d).toFixed(1)}" class="${cls}"${attrs || ''}/>`;
  }

  // Off the 0 to 9 scale the line has nowhere to go: every bar clears it, or none can.
  const onScale = (need) => need > 0 && need <= 9;

  function thresholdLine(y, need, boxes) {
    return onScale(need) ? hLine(GUTTER, GUTTER + PLOT_W, y(need), 'cp-thresh', boxes) : '';
  }

  // Grid lines at the given Kp values with their ticks, open where a value label sits.
  function kpGrid(y, ks, boxes) {
    return ks
      .map(
        (k) =>
          hLine(GUTTER, GUTTER + PLOT_W, y(k), 'cp-grid', boxes) +
          `<text x="${GUTTER - 4}" y="${y(k) + 3}" class="cp-tick" text-anchor="end">${k}</text>`
      )
      .join('');
  }

  // The OVATION nowcast is for the real now, so its probability at the pin sits over the now line.
  function nowProbLabel(x, ly, prob, boxes) {
    const text = _t('popup.aurora.prob', { p: Math.round(prob) + '%' });
    const half = labelWidth(text) / 2;
    const lx = Math.min(Math.max(x, GUTTER + half), GUTTER + PLOT_W - half);
    const tip = esc(_t('popup.aurora.prob.tooltip'));
    boxes.push(labelBox(lx, ly, text));
    return `<text x="${lx.toFixed(1)}" y="${ly}" class="cp-bar-label cp-bar-label-now" text-anchor="middle" data-tip="${tip}">${esc(text)}</text>`;
  }

  function kpChart(data, need, at) {
    const series = data.kp;
    const t0 = series[0].t;
    const t1 = series[series.length - 1].t + KP_STEP;
    const top = 17;
    const h = 72;
    const bottom = top + h;
    const tl = timeline(t0, t1, top, bottom, data.nights);
    const x = tl.x;
    const y = (k) => top + h - (Math.min(9, Math.max(0, k)) / 9) * h;
    const barW = (x(t0 + KP_STEP) - x(t0)) * 0.78;

    let bars = '';
    let hits = '';
    for (const e of series) {
      const bx = x(e.t) + (x(t0 + KP_STEP) - x(t0) - barW) / 2;
      const bh = Math.max(1, bottom - y(e.kp));
      const ahead = e.kind !== 'observed' && e.kind !== 'estimated';
      bars += bar(bx, bottom - bh, barW, bh, barClass(e.kp, need, ahead), ahead);

      // Kp moves in thirds, so one decimal tells them apart without claiming a finer reading, and
      // matches the sidebar.
      const tip =
        fmtDayTime(e.t) +
        '–' +
        fmtTime(e.t + KP_STEP) +
        ' Kp {{' +
        e.kp.toFixed(1) +
        '}}' +
        (e.scale ? ' {{' + e.scale + '}}' : '');
      hits += `<rect x="${x(e.t).toFixed(2)}" y="${top}" width="${(x(e.t + KP_STEP) - x(e.t)).toFixed(2)}" height="${h}" class="cp-hit" data-tip="${esc(tip)}" data-jump="${e.t + KP_STEP / 2}"/>`;
    }

    const now = Date.now();
    const prob = typeof Aurora !== 'undefined' ? Aurora.sampleAt(at.lat, at.wlng) : null;
    const boxes = [];
    const probMark = prob != null && now >= t0 && now <= t1 ? nowProbLabel(x(now), top - LABEL_GAP, prob, boxes) : '';

    const svgH = bottom + 14;
    return (
      `<svg class="cp-chart" viewBox="0 0 ${W} ${svgH}" width="${W}" height="${svgH}">` +
      tl.back +
      kpGrid(y, [0, 3, 6, 9], boxes) +
      bars +
      thresholdLine(y, need, boxes) +
      tl.labels +
      tl.marks +
      hits +
      probMark +
      `</svg>`
    );
  }

  // The day of each run at Kp 4 or more that carries the run's largest value; the first such day
  // when the peak repeats.
  function runPeaks(days) {
    const out = new Set();
    let best = -1;
    days.forEach((d, i) => {
      if (d.kp < 4) {
        best = -1;
        return;
      }
      if (best < 0 || d.kp > days[best].kp) {
        if (best >= 0) out.delete(best);
        best = i;
        out.add(i);
      }
    });
    return out;
  }

  // Every outlook bar is a forecast, so a dash would set none apart; the bars are drawn solid.
  // The day of the shown instant is framed in brass and carries its value in gold.
  function outlookChart(days, need) {
    const top = 16;
    const h = 40;
    const bottom = top + h;
    const slot = PLOT_W / days.length;
    const barW = slot * 0.7;
    const y = (k) => top + h - (Math.min(9, Math.max(0, k)) / 9) * h;

    // Outlook days are UTC dates; their noon names the same date in any zone within 12 hours.
    const at = TimeState.current.getTime();
    const peaks = runPeaks(days);
    let bars = '';
    let marks = '';
    let labels = '';
    const boxes = [];
    days.forEach((d, i) => {
      const bx = GUTTER + slot * i + (slot - barW) / 2;
      const cx = (GUTTER + slot * (i + 0.5)).toFixed(1);
      const bh = Math.max(1, bottom - y(d.kp));
      const noon = d.t + 12 * H;
      const tip = ` data-tip="${esc(fmtDay(noon) + ' Kp {{' + d.kp + '}}')}"`;
      bars += bar(bx, bottom - bh, barW, bh, barClass(d.kp, need, false), false, tip);
      const today = at >= d.t && at < d.t + 24 * H;
      if (today) {
        marks += `<rect x="${(bx - 0.6).toFixed(2)}" y="${(bottom - bh - 0.6).toFixed(1)}" width="${(barW + 1.2).toFixed(2)}" height="${(bh + 0.6).toFixed(1)}" class="cp-kp-frame"/>`;
      }
      if (today || peaks.has(i)) {
        const cls = today ? 'cp-bar-label cp-bar-label-now' : 'cp-bar-label';
        const ly = bottom - bh - LABEL_GAP;
        boxes.push(labelBox(+cx, ly, String(d.kp)));
        marks += `<text x="${cx}" y="${ly.toFixed(1)}" class="${cls}" text-anchor="middle">${d.kp}</text>`;
      }
      if (i % 7 === 0) {
        labels += `<text x="${cx}" y="${bottom + 11}" class="cp-tick" text-anchor="middle">${esc(fmtDay(noon))}</text>`;
      }
    });

    const svgH = bottom + 14;
    return (
      `<svg class="cp-chart" viewBox="0 0 ${W} ${svgH}" width="${W}" height="${svgH}">` +
      kpGrid(y, [0, 5, 9], boxes) +
      bars +
      thresholdLine(y, need, boxes) +
      marks +
      labels +
      `</svg>`
    );
  }

  // ---- Card ----
  // Block titles are set in capitals, which would turn the index's name into "KP".
  function kpSym(text) {
    return esc(text).replace(/\bKp\b/g, '<span class="cp-sym">Kp</span>');
  }

  function render(data, at) {
    const need = kpToReach(Math.abs(data.mlat) + LOW_SKY_REACH);

    // The threshold key joins the timeline's keys and carries what the line means, since no row
    // states the Kp it marks. Off the scale there is no line, so no key either.
    let keys = timelineLegend();
    if (onScale(need)) {
      keys +=
        `<span class="cp-key cp-key-thresh"></span>` +
        `<span data-tip="${esc(_t('popup.aurora.need.tooltip'))}">${esc(_t('popup.aurora.need.label'))}</span>`;
    }

    let html =
      `<div class="info-block"><div class="info-block-title">` +
      `${kpSym(_t('popup.aurora.chart.kp'))}</div>` +
      kpChart(data, need, at) +
      `<div class="cp-legend">${keys}</div>` +
      `</div>`;
    if (data.outlook.length) {
      html +=
        `<div class="info-block"><div class="info-block-title">` +
        `${kpSym(_t('popup.aurora.chart.outlook'))}</div>` +
        outlookChart(data.outlook, need) +
        `</div>`;
    }
    return html;
  }

  PinPopup.register({
    id: 'aurora',
    tab: 'aurora',
    label: () => _t('panel.aurora.title'),
    active: () => typeof Aurora !== 'undefined' && Aurora.isOn(),
    frameKey: () =>
      Math.floor(TimeState.current.getTime() / H) +
      '|' +
      Math.floor(Date.now() / 600000) +
      '|' +
      (typeof Aurora !== 'undefined' ? Aurora.getObservationTime() : ''),
    failed: 'popup.aurora.failed',

    load(at) {
      return readFeeds().then((f) => {
        if (!f.kp.length) throw new Error('empty K-index feed');
        const t0 = f.kp[0].t;
        const t1 = f.kp[f.kp.length - 1].t + KP_STEP;
        return {
          kp: f.kp,
          outlook: f.outlook,
          readAt: f.at,
          mlat: magLat(at.lat, at.wlng),
          nights: nights(at.lat, at.wlng, t0, t1),
        };
      });
    },

    head(at) {
      return { title: _t('popup.aurora.title'), sub: whereStr(at.lat, at.lng) };
    },

    render,

    // The time the feeds were read, since the card shows that read until the pin moves; the
    // credit also stands under the loading and failure notes, which have no read to date.
    credit: (data) =>
      '© <a href="https://www.swpc.noaa.gov/products/planetary-k-index" target="_blank" rel="noopener">NOAA SWPC</a>' +
      (data
        ? ' ' + esc(_t('credits.updated', { time: new Date(data.readAt).toISOString().slice(11, 16) + ' UTC' }))
        : ''),
  });
})();
