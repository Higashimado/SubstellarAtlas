/**
 * cloud-forecast-popup.js — Pin card for the days around now: hourly cloud from three days back to
 * a week ahead.
 *
 * One Open-Meteo point query gives total cover and the low, mid and high layers for the whole
 * window. The pin's nights are shaded, the cover ahead of now is dashed, and the total cover is
 * printed at now and at the shown instant. Shown on the cloud tab whenever the shown instant falls
 * inside the window; the climatology card takes every other instant.
 *
 * Public API (CloudForecastPopup): covers(date)
 */

const CloudForecastPopup = (() => {
  const _t = (k, p) => (typeof I18n !== 'undefined' ? I18n.t(k, p) : k);
  const { esc, pct, GUTTER, PLOT_W, W, LABEL_GAP, whereStr, fmtDayTime, keyPair } = PinPopup.ui;
  const { nights, timeline, timelineLegend } = PinPopup.ui;

  const H = 3600000;
  const PAST_H = 72;
  const AHEAD_H = 168;

  // A pin's read is kept for a while, so going back to a pin or a tab does not ask again.
  const KEEP_MS = 30 * 60000;
  const _cache = new Map();

  function covers(date) {
    const d = date.getTime() - Date.now();
    return d >= -PAST_H * H && d <= AHEAD_H * H;
  }

  function fetchSeries(lat, lng) {
    const key = lat.toFixed(2) + ',' + lng.toFixed(2);
    const hit = _cache.get(key);
    if (hit && Date.now() - hit.at < KEEP_MS) return hit.promise;
    const url =
      'https://api.open-meteo.com/v1/forecast?latitude=' +
      lat.toFixed(4) +
      '&longitude=' +
      lng.toFixed(4) +
      '&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high' +
      '&past_days=3&forecast_days=8&timezone=UTC';
    const promise = fetch(url).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
    _cache.set(key, { at: Date.now(), promise });
    promise.catch(() => _cache.delete(key));
    return promise;
  }

  // Index of the hourly reading nearest an instant, or -1 when no reading is near it.
  function nearestHour(times, total, t) {
    let best = -1;
    times.forEach((s, i) => {
      if (total[i] != null && Math.abs(s - t) <= H / 2 && (best < 0 || Math.abs(s - t) < Math.abs(times[best] - t))) {
        best = i;
      }
    });
    return best;
  }

  // Total cover at now and at the shown instant, over their lines. The shown instant gets its own
  // label only where its line is drawn and its hour differs from now's; two labels that would
  // touch are pushed to either side of their lines.
  function readings(times, total, x, y0) {
    const now = Date.now();
    const at = TimeState.current.getTime();
    const iNow = nearestHour(times, total, now);
    const iAt = Math.abs(at - now) > 1800000 ? nearestHour(times, total, at) : -1;
    const marks = [];
    if (iNow >= 0) marks.push({ x: x(now), v: total[iNow], cls: 'cp-bar-label cp-bar-label-now' });
    if (iAt >= 0 && iAt !== iNow) marks.push({ x: x(at), v: total[iAt], cls: 'cp-bar-label cp-at-label' });

    const lo = GUTTER + 10;
    const hi = GUTTER + PLOT_W - 10;
    marks.forEach((m) => (m.anchor = 'middle'));
    if (marks.length === 2 && Math.abs(marks[0].x - marks[1].x) < 26) {
      const [l, r] = marks[0].x < marks[1].x ? marks : [marks[1], marks[0]];
      l.anchor = 'end';
      l.x -= 2;
      r.anchor = 'start';
      r.x += 2;
    }
    return marks
      .map((m) => {
        const mx = m.anchor === 'middle' ? Math.max(lo, Math.min(hi, m.x)) : m.x;
        return `<text x="${mx.toFixed(1)}" y="${y0}" class="${m.cls}" text-anchor="${m.anchor}">${pct(m.v)}</text>`;
      })
      .join('');
  }

  // The satellite frame's UTC time while the map paints it, else empty.
  function satStamp() {
    if (typeof Clouds === 'undefined' || Clouds.activeTier() !== 'sat') return '';
    const frame = Clouds.satFrame();
    return frame ? frame.slice(11, 16) + ' UTC' : '';
  }

  // ---- Chart ----

  function chart(data) {
    const { t0, t1, times, total, low, mid, high } = data;
    const top = 16;
    const labelTop = top - LABEL_GAP;
    const h = 58;
    const rowH = 9;
    const rowsTop = top + h + 4;
    const bottom = rowsTop + rowH * 3;
    const tl = timeline(t0, t1, top, bottom, data.nights);
    const x = tl.x;
    const y = (v) => top + h - (v / 100) * h;
    const hourW = PLOT_W / ((t1 - t0) / H);

    let grid = '';
    for (const v of [0, 50, 100]) {
      grid +=
        `<line x1="${GUTTER}" x2="${GUTTER + PLOT_W}" y1="${y(v)}" y2="${y(v)}" class="cp-grid"/>` +
        `<text x="${GUTTER - 4}" y="${y(v) + 3}" class="cp-tick" text-anchor="end">${v}</text>`;
    }

    const pts = [];
    let cells = '';
    let hits = '';
    times.forEach((t, i) => {
      if (t < t0 || t > t1 || total[i] == null) return;
      pts.push([x(t), y(total[i])]);
      const cx = x(t) - hourW / 2;
      [high[i], mid[i], low[i]].forEach((v, r) => {
        if (v == null) return;
        cells += `<rect x="${cx.toFixed(2)}" y="${rowsTop + r * rowH}" width="${(hourW + 0.4).toFixed(2)}" height="${rowH}" fill="${CloudClim.colour(v)}"/>`;
      });
      const tip =
        fmtDayTime(t) +
        ' ' +
        _t('popup.fcst.tip', {
          total: '{{' + pct(total[i]) + '}}',
          low: '{{' + pct(low[i] || 0) + '}}',
          mid: '{{' + pct(mid[i] || 0) + '}}',
          high: '{{' + pct(high[i] || 0) + '}}',
        });
      hits += `<rect x="${cx.toFixed(2)}" y="${top}" width="${hourW.toFixed(2)}" height="${bottom - top}" class="cp-hit" data-tip="${esc(tip)}" data-jump="${t}"/>`;
    });

    let area = '';
    if (pts.length > 1) {
      const fmt = (ps) => ps.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
      const base = y(0).toFixed(1);
      area = `<polygon points="${pts[0][0].toFixed(1)},${base} ${fmt(pts)} ${pts[pts.length - 1][0].toFixed(1)},${base}" class="cp-area"/>`;

      // The line splits at now, through a point between the two hours around it: what has been
      // is solid, the forecast ahead dashed.
      const xNow = x(Date.now());
      const k = pts.findIndex((p) => p[0] > xNow);
      if (k <= 0) {
        area += `<polyline points="${fmt(pts)}" class="${k === 0 ? 'cp-mean cp-mean-ahead' : 'cp-mean'}"/>`;
      } else {
        const [a, b] = [pts[k - 1], pts[k]];
        const cut = [xNow, a[1] + ((b[1] - a[1]) * (xNow - a[0])) / (b[0] - a[0])];
        area +=
          `<polyline points="${fmt(pts.slice(0, k).concat([cut]))}" class="cp-mean"/>` +
          `<polyline points="${fmt([cut].concat(pts.slice(k)))}" class="cp-mean cp-mean-ahead"/>`;
      }
    }

    let rowLabels = '';
    ['high', 'mid', 'low'].forEach((k, r) => {
      rowLabels += `<text x="${GUTTER - 4}" y="${rowsTop + r * rowH + rowH - 1}" class="cp-tick" text-anchor="end">${esc(_t('popup.fcst.layer.' + k))}</text>`;
    });

    const svgH = bottom + 14;
    return (
      `<svg class="cp-chart" viewBox="0 0 ${W} ${svgH}" width="${W}" height="${svgH}">` +
      tl.back +
      grid +
      area +
      cells +
      readings(times, total, x, labelTop) +
      rowLabels +
      tl.labels +
      tl.marks +
      hits +
      `</svg>`
    );
  }

  function rampKey() {
    const stops = [0, 20, 40, 60, 80, 100]
      .map((p) => `<stop offset="${p}%" stop-color="${CloudClim.colour(p)}"/>`)
      .join('');
    return (
      `<svg class="cp-ramp" viewBox="0 0 56 8" width="56" height="8">` +
      `<defs><linearGradient id="cp-fcst-ramp">${stops}</linearGradient></defs>` +
      `<rect width="56" height="8" fill="url(#cp-fcst-ramp)"/></svg>`
    );
  }

  // ---- Card ----

  function render(data) {
    return (
      `<div class="info-block"><div class="info-block-title">` +
      `${esc(_t('popup.fcst.chart'))}</div>` +
      chart(data) +
      `<div class="cp-legend">${timelineLegend()}` +
      `<span class="cp-ramp-wrap">0${rampKey()}100%</span></div>` +
      `</div>`
    );
  }

  PinPopup.register({
    id: 'cloud-fcst',
    tab: 'clouds',
    label: () => _t('panel.clouds.title'),
    active: () => typeof Clouds !== 'undefined' && Clouds.isShown() && covers(TimeState.current),
    frameKey: () =>
      Math.floor(TimeState.current.getTime() / H) + '|' + Math.floor(Date.now() / 600000) + '|' + satStamp(),
    failed: 'popup.fcst.failed',

    load(at) {
      return fetchSeries(at.lat, at.wlng).then((json) => {
        const hr = json.hourly || {};
        const times = (hr.time || []).map((s) => new Date(s + ':00Z').getTime());
        if (!times.length) throw new Error('empty series');
        const t0 = Math.floor(Date.now() / H) * H - PAST_H * H;
        const t1 = t0 + (PAST_H + AHEAD_H) * H;

        // Nights are found past both ends, so one cut by the window is still shaded to its edge.
        const spans = nights(at.lat, at.wlng, t0 - 18 * H, t1 + 18 * H);
        return {
          t0,
          t1,
          times,
          total: hr.cloud_cover || [],
          low: hr.cloud_cover_low || [],
          mid: hr.cloud_cover_mid || [],
          high: hr.cloud_cover_high || [],
          nights: spans,
        };
      });
    },

    head(at) {
      return { title: _t('popup.fcst.title'), sub: whereStr(at.lat, at.lng) };
    },

    render,

    // The chart is Open-Meteo's; the map under the card is the satellite frame while the clock
    // is near now, and that frame's time is the age of what the map shows.
    credit: () => {
      const stamp = satStamp();
      return (
        '© <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>' +
        (stamp
          ? ' · © <a href="https://view.eumetsat.int/" target="_blank" rel="noopener">EUMETSAT</a> ' +
            esc(_t('credits.updated', { time: stamp }))
          : '')
      );
    },
  });

  return { covers };
})();
