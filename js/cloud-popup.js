/**
 * cloud-popup.js — Pin card for the cloud climatology: the yearly and daily cycle at the pin.
 *
 * Shown on the cloud tab whenever the shown instant lies outside the window the recent-days card
 * covers. ERA5 has an hour axis, so it gets a monthly chart (daily mean, night mean, diurnal
 * range) and a month-by-hour heatmap in local mean solar time with sunrise and sunset traced
 * across it. MODCF is one value per month and gets a bar chart. The shown instant's month and
 * hour are marked and follow the time bar.
 */

(() => {
  const _t = (k, p) => (typeof I18n !== 'undefined' ? I18n.t(k, p) : k);
  const { esc, pct, W, GUTTER, PLOT_W, LABEL_GAP, labelBox, hLine, whereStr, monthName, runs } = PinPopup.ui;

  // ---- Sun Through The Year ----
  // Sunrise and sunset on the 15th of each month, as local mean solar hours 0-24, or a polar
  // flag. Mean solar time puts midnight at 0 everywhere, which a civil zone does not.
  function sunTimes(lat, lng, year) {
    const off = lng / 15;
    const obs = new Astronomy.Observer(lat, lng, 0);
    const out = [];
    for (let m = 1; m <= 12; m++) {
      const t0 = Date.UTC(year, m - 1, 15) - off * 3600000;
      let rise = null;
      let set = null;
      try {
        const r = Astronomy.SearchRiseSet(Astronomy.Body.Sun, obs, +1, new Date(t0), 1);
        const s = Astronomy.SearchRiseSet(Astronomy.Body.Sun, obs, -1, new Date(t0), 1);
        if (r) rise = (r.date.getTime() - t0) / 3600000;
        if (s) set = (s.date.getTime() - t0) / 3600000;
      } catch (_) {
        // Leaves both null and falls to the polar test below.
      }

      // No crossing in the day: polar day or polar night, told apart by the noon altitude.
      let polar = null;
      if (rise == null || set == null) {
        const noon = bodyHorizontal(Astronomy.Body.Sun, new Date(t0 + 12 * 3600000), lat, lng);
        polar = noon && noon.alt > 0 ? 'day' : 'night';
        rise = set = null;
      }
      out.push({ rise, set, polar });
    }
    return out;
  }

  function isNight(sun, localHour) {
    if (sun.polar) return sun.polar === 'night';
    if (sun.rise < sun.set) return localHour < sun.rise || localHour > sun.set;
    return localHour > sun.set && localHour < sun.rise;
  }

  // Per-month digest of the 288 ERA5 values: daily mean, night mean (null without a night),
  // and the diurnal range.
  function digestEra5(values, lng, sun) {
    const off = lng / 15;
    const months = [];
    for (let m = 0; m < 12; m++) {
      let sum = 0;
      let min = Infinity;
      let max = -Infinity;
      let nSum = 0;
      let nCount = 0;
      for (let h = 0; h < 24; h++) {
        const v = values[m * 24 + h];
        sum += v;
        min = Math.min(min, v);
        max = Math.max(max, v);
        if (isNight(sun[m], (((h + off) % 24) + 24) % 24)) {
          nSum += v;
          nCount++;
        }
      }
      months.push({ mean: sum / 24, min, max, night: nCount ? nSum / nCount : null });
    }
    return months;
  }

  // ---- Charts ----
  // Grid lines open where the value label sits, so a line never runs through its digits.
  function yAxis(top, h, boxes) {
    let s = '';
    for (const v of [0, 50, 100]) {
      const y = top + h - (v / 100) * h;
      s +=
        hLine(GUTTER, GUTTER + PLOT_W, y, 'cp-grid', boxes) +
        `<text x="${GUTTER - 4}" y="${y + 3}" class="cp-tick" text-anchor="end">${v}</text>`;
    }
    return s;
  }

  function monthAxis(y) {
    const slot = PLOT_W / 12;
    let s = '';
    for (let m = 1; m <= 12; m++) {
      s += `<text x="${GUTTER + slot * (m - 0.5)}" y="${y}" class="cp-tick" text-anchor="middle">${m}</text>`;
    }
    return s;
  }

  function seasonalChart(months, curMonth) {
    const top = 6;
    const h = 80;
    const slot = PLOT_W / 12;
    const x = (m) => GUTTER + slot * (m + 0.5);
    const y = (v) => top + h - (v / 100) * h;

    const upper = months.map((d, m) => x(m).toFixed(1) + ',' + y(d.max).toFixed(1));
    const lower = months.map((d, m) => x(m).toFixed(1) + ',' + y(d.min).toFixed(1)).reverse();

    // The shown month's diurnal range, written over its column: above the band, below it when the
    // band reaches the top, inside the plot when it spans both ends. Kept clear of the plot edges.
    const cur = months[curMonth - 1];
    const lx = Math.min(Math.max(x(curMonth - 1), GUTTER + 22), GUTTER + PLOT_W - 22);

    // Under the band the gap runs to the digits' top.
    const above = y(cur.max) - LABEL_GAP;
    const below = y(cur.min) + LABEL_GAP + 7;
    const ly = above >= top + 8 ? above : below <= top + h - 2 ? below : top + 9;
    const rangeText = `${Math.round(cur.min)}%–${Math.round(cur.max)}%`;
    const range = `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="cp-range-label" text-anchor="middle">${rangeText}</text>`;
    const boxes = [labelBox(lx, ly, rangeText, 10.5)];

    return (
      `<svg class="cp-chart" viewBox="0 0 ${W} ${top + h + 16}" width="${W}" height="${top + h + 16}">` +
      `<rect x="${GUTTER + slot * (curMonth - 1)}" y="${top}" width="${slot}" height="${h}" class="cp-now-col"/>` +
      yAxis(top, h, boxes) +
      `<polygon points="${upper.concat(lower).join(' ')}" class="cp-band"/>` +
      runs(
        months.map((d, m) => [x(m), y(d.mean)]),
        'cp-mean'
      ) +
      runs(
        months.map((d, m) => (d.night == null ? null : [x(m), y(d.night)])),
        'cp-night'
      ) +
      monthAxis(top + h + 12) +
      range +
      `</svg>`
    );
  }

  // A cell's month and local hour, "Jul 22 h"; zh renders 7 月 (month) 22 时 (hour).
  function cellName(month, localHour) {
    return _t('popup.cloud.tip.hour', { month: monthName(month), m: month, hour: Math.floor(localHour) });
  }

  // A bar's month, "Jul"; zh renders 7 月 (month).
  function barName(month) {
    return _t('popup.cloud.tip.month', { month: monthName(month), m: month });
  }

  function heatmap(values, lng, sun, curMonth, curHour) {
    const top = 4;
    const rowH = 9;
    const h = rowH * 12;
    const hourW = PLOT_W / 24;
    const off = lng / 15;
    const xOf = (localHour) => GUTTER + localHour * hourW;

    let cells = '';
    let mark = '';
    for (let m = 0; m < 12; m++) {
      const y = top + m * rowH;
      for (let h = 0; h < 24; h++) {
        const v = values[m * 24 + h];

        // ERA5 values are the instant on the hour, so each cell is centred on it.
        const start = (((h + off - 0.5) % 24) + 24) % 24;
        const tip = cellName(m + 1, (start + 0.5) % 24) + ' {{' + pct(v) + '}}';
        const fill = CloudClim.colour(v);

        // A cell straddling local midnight is drawn as two pieces, one at each edge. The extra
        // half pixel closes antialiasing seams between neighbours.
        const pieces =
          start + 1 > 24
            ? [
                [start, 24 - start],
                [0, start + 1 - 24],
              ]
            : [[start, 1]];
        for (const [s0, len] of pieces) {
          cells +=
            `<rect x="${xOf(s0).toFixed(2)}" y="${y}" width="${(len * hourW + 0.5).toFixed(2)}" height="${rowH + 0.5}"` +
            ` fill="${fill}" data-tip="${esc(tip)}"/>`;
        }
        if (m === curMonth - 1 && h === curHour) {
          for (const [s0, len] of pieces) {
            mark += `<rect x="${xOf(s0).toFixed(2)}" y="${y}" width="${(len * hourW).toFixed(2)}" height="${rowH}" class="cp-now-cell"/>`;
          }
        }
      }
    }

    const riseLine = runs(
      sun.map((s, m) => (s.rise == null ? null : [xOf(s.rise), top + (m + 0.5) * rowH])),
      'cp-rise'
    );
    const setLine = runs(
      sun.map((s, m) => (s.set == null ? null : [xOf(s.set), top + (m + 0.5) * rowH])),
      'cp-set'
    );

    let labels = '';
    for (let m = 1; m <= 12; m++) {
      labels += `<text x="${GUTTER - 4}" y="${top + (m - 0.5) * rowH + 3}" class="cp-tick" text-anchor="end">${m}</text>`;
    }
    for (const hr of [0, 6, 12, 18, 24]) {
      labels += `<text x="${xOf(hr)}" y="${top + h + 11}" class="cp-tick" text-anchor="middle">${hr}</text>`;
    }

    return (
      `<svg class="cp-chart" viewBox="0 0 ${W} ${top + h + 14}" width="${W}" height="${top + h + 14}">` +
      cells +
      riseLine +
      setLine +
      mark +
      labels +
      `</svg>`
    );
  }

  // Each month's share written over its bar, the shown month's in the value colour; the numbers say
  // all a hover would, so the bars carry no tooltip.
  function barChart(values, curMonth) {
    const top = 16;
    const h = 80;
    const slot = PLOT_W / 12;
    const barW = slot * 0.7;
    let bars = '';
    let label = '';
    const boxes = [];
    let hits = '';
    values.forEach((v, m) => {
      if (v == null) return;
      const x = GUTTER + slot * m + (slot - barW) / 2;
      const bh = Math.max(1, (v / 100) * h);
      const now = m === curMonth - 1;
      bars += `<rect x="${x.toFixed(1)}" y="${(top + h - bh).toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" fill="${CloudClim.colour(v)}" class="${now ? 'cp-bar cp-bar-now' : 'cp-bar'}"/>`;

      // Only the current month is labelled; the others read on hover. The hover area starts just
      // above the bar, since the tip opens over the area's top edge.
      if (now) {
        const lx = GUTTER + slot * (m + 0.5);
        const ly = top + h - bh - LABEL_GAP;
        boxes.push(labelBox(lx, ly, pct(v)));
        label = `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="cp-bar-label cp-bar-label-now" text-anchor="middle">${pct(v)}</text>`;
      } else {
        const tip = barName(m + 1) + ' {{' + pct(v) + '}}';
        const hy = Math.min(top + h - bh, top + h - 12) - 4;
        hits += `<rect x="${(GUTTER + slot * m).toFixed(1)}" y="${hy.toFixed(1)}" width="${slot.toFixed(1)}" height="${(top + h - hy).toFixed(1)}" class="cp-hit" data-tip="${esc(tip)}"/>`;
      }
    });
    return (
      `<svg class="cp-chart" viewBox="0 0 ${W} ${top + h + 16}" width="${W}" height="${top + h + 16}">` +
      `<rect x="${GUTTER + slot * (curMonth - 1)}" y="${top}" width="${slot}" height="${h}" class="cp-now-col"/>` +
      yAxis(top, h, boxes) +
      bars +
      label +
      hits +
      monthAxis(top + h + 12) +
      `</svg>`
    );
  }

  // Colour ramp key, drawn from the same LUT as the map.
  function rampKey() {
    const stops = [0, 20, 40, 60, 80, 100]
      .map((p) => `<stop offset="${p}%" stop-color="${CloudClim.colour(p)}"/>`)
      .join('');
    return (
      `<svg class="cp-ramp" viewBox="0 0 56 8" width="56" height="8">` +
      `<defs><linearGradient id="cp-ramp-grad">${stops}</linearGradient></defs>` +
      `<rect width="56" height="8" fill="url(#cp-ramp-grad)"/></svg>`
    );
  }

  // ---- Rendering ----

  function credit(source) {
    return source === 'era5'
      ? '© <a href="https://cds.climate.copernicus.eu/" target="_blank" rel="noopener">' +
          'Copernicus Climate Change Service</a> (ERA5, 2000–2020)'
      : '© <a href="https://www.earthenv.org/cloud" target="_blank" rel="noopener">EarthEnv</a> ' +
          '(Wilson &amp; Jetz 2016, CC BY-NC)';
  }

  function renderEra5(data, at, cur) {
    const { values, months, sun } = data;
    const legend1 =
      `<div class="cp-legend">` +
      `<span class="cp-key cp-key-mean"></span>${esc(_t('popup.cloud.legend.mean'))}` +
      `<span class="cp-key cp-key-night"></span>${esc(_t('popup.cloud.legend.night'))}` +
      `<span class="cp-key cp-key-band"></span>${esc(_t('popup.cloud.legend.range'))}` +
      `</div>`;
    const legend2 =
      `<div class="cp-legend">` +
      `<span class="cp-key cp-key-rise"></span>${esc(_t('popup.cloud.legend.rise'))}` +
      `<span class="cp-key cp-key-set"></span>${esc(_t('popup.cloud.legend.set'))}` +
      `<span class="cp-ramp-wrap">0${rampKey()}100%</span>` +
      `</div>`;

    return (
      `<div class="info-block"><div class="info-block-title">${esc(_t('popup.cloud.chart.monthly'))}</div>` +
      seasonalChart(months, cur.month) +
      legend1 +
      `</div>` +
      `<div class="info-block"><div class="info-block-title">` +
      `${esc(_t('popup.cloud.chart.hourly'))}</div>` +
      heatmap(values, at.wlng, sun, cur.month, cur.hour) +
      legend2 +
      `</div>`
    );
  }

  function renderModcf(data, cur) {
    const { values } = data;
    if (values.every((v) => v == null)) {
      return `<div class="info-block"><div class="cp-note">${esc(_t('popup.cloud.nodata'))}</div></div>`;
    }
    return (
      `<div class="info-block"><div class="info-block-title">${esc(_t('popup.cloud.chart.days'))}</div>` +
      barChart(values, cur.month) +
      `<div class="cp-legend"><span class="cp-ramp-wrap">0${rampKey()}100%</span></div>` +
      `</div>`
    );
  }

  // The map paints the UTC month and hour of the shown instant, so the marks use the same.
  function currentFrame() {
    const d = TimeState.current;
    return { month: d.getUTCMonth() + 1, hour: d.getUTCHours() };
  }

  PinPopup.register({
    id: 'cloud-clim',
    tab: 'clouds',
    label: () => _t('panel.clouds.title'),
    active: () =>
      typeof Clouds !== 'undefined' &&
      Clouds.isShown() &&
      !(typeof CloudForecastPopup !== 'undefined' && CloudForecastPopup.covers(TimeState.current)),
    dataKey: () => Clouds.climSource(),
    frameKey: () => {
      const cur = currentFrame();
      return cur.month + '/' + cur.hour;
    },
    failed: 'popup.cloud.failed',

    load(at) {
      const source = Clouds.climSource();
      return CloudClim.series(source, at.lat, at.wlng).then((res) => {
        if (!res.hourly) return { source, hourly: false, values: res.values };
        const sun = sunTimes(at.lat, at.wlng, TimeState.current.getUTCFullYear());
        return { source, hourly: true, values: res.values, sun, months: digestEra5(res.values, at.wlng, sun) };
      });
    },

    head(at) {
      return { title: _t('popup.cloud.title'), sub: whereStr(at.lat, at.lng) };
    },

    render(data, at) {
      const cur = currentFrame();
      return data.hourly ? renderEra5(data, at, cur) : renderModcf(data, cur);
    },

    credit: () => credit(Clouds.climSource()),
  });
})();
