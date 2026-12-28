/**
 * flux-plot.js — reads the measured ZHR curve out of a Global Meteor Network flux plot.
 *
 * The plots are pictures: black dots with error bars for the flux at magnitude +6.5, grey dots for
 * a brighter limit, and a ZHR scale on the right-hand axis. Dots are told from bars by shape, and
 * a scale whose tick values are not proportional to their heights is refused as misread.
 *
 * Public API (FluxPlot): read
 */

const FluxPlot = (() => {
  // Sizes in px of the 4500 by 1500 pictures the network draws.
  const DOT_FIT = 12; // a circle that fits into a dot, whose own radius is 14.5
  const MIN_SPOT = 12; // least px covered by a dot's possible centres
  const DOT_SLACK = 2; // how far that circle's centre can stray from the dot's
  const LOW = 40; // below this height a grey dot covers part of its black one
  const SAMPLE_STEP = 14; // half a dot, for dots that run together
  const LABEL_HALF = 24; // half the height of the band searched for a tick label
  const TITLE_REACH = 12; // how far the axis title's superscript stands left of its body

  const DARK = 90;

  // Shapes of the digits 0 to 9 in the plots' typeface on an 8 by 12 grid: a bit per cell that is
  // mostly ink, row by row, two hex figures to the row.
  const GRID_W = 8;
  const GRID_H = 12;
  const DIGITS = [
    '3c6642c3c3c1c1c1c342663c',
    'fcfc1c1c1c1c1c1c1c1c1cff',
    'fcc60303030604183870e0ff',
    '7c060303063c0603030387fe',
    '0e0e1e16262646c6ff060606',
    'fee0c0c0fc460303030387fe',
    '1e3060c0dce6c3c1c143633e',
    'ff03030206040c0c18181830',
    '3c66c3c3423c7ec3c1c1c37e',
    '3c66c3c3c3c3673d0303067c',
  ].map((hex) => [...hex].map((c) => parseInt(c, 16).toString(2).padStart(4, '0')).join(''));

  // The run of indexes [first, last] for each stretch where test holds.
  function stretches(from, to, test) {
    const out = [];
    let start = -1;
    for (let i = from; i <= to + 1; i++) {
      const on = i <= to && test(i);
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        out.push([start, i - 1]);
        start = -1;
      }
    }
    return out;
  }

  function reader(rgba, w, h) {
    const dark = (x, y) => {
      const i = (y * w + x) * 4;
      return rgba[i] < DARK && rgba[i + 1] < DARK && rgba[i + 2] < DARK;
    };

    // The grey of the second set of dots, well apart from the lighter grid and legend border.
    const grey = (x, y) => {
      const i = (y * w + x) * 4;
      return rgba[i] > 105 && rgba[i] < 150 && Math.abs(rgba[i] - rgba[i + 2]) < 12;
    };

    // Share of a column or row that is dark, from every fourth pixel.
    const colShare = (x) => {
      let n = 0;
      for (let y = 0; y < h; y += 4) if (dark(x, y)) n++;
      return (n * 4) / h;
    };

    const rowShare = (y) => {
      let n = 0;
      for (let x = 0; x < w; x += 4) if (dark(x, y)) n++;
      return (n * 4) / w;
    };
    return { dark, grey, colShare, rowShare };
  }

  function findFrame(px, w, h) {
    const cols = stretches(0, w - 1, (x) => px.colShare(x) > 0.6);
    const rows = stretches(0, h - 1, (y) => px.rowShare(y) > 0.6);
    if (cols.length < 2 || rows.length < 2) return null;
    const mid = ([a, b]) => (a + b) / 2;
    const right = cols[cols.length - 1];
    return {
      left: mid(cols[0]),
      right: mid(right),
      rightEdge: right[1],
      top: mid(rows[0]),
      bottom: mid(rows[rows.length - 1]),
    };
  }

  // ---- Tick Labels ----

  // The digit's bits, or null for a speck such as a decimal point.
  function glyphBits(px, x0, x1, y0, y1) {
    let top = y1;
    let bottom = y0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (px.dark(x, y)) {
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
    }
    const gw = x1 - x0 + 1;
    const gh = bottom - top + 1;
    if (gh < 12) return null;
    let bits = '';
    for (let r = 0; r < GRID_H; r++) {
      for (let c = 0; c < GRID_W; c++) {
        const ya = top + Math.floor((r * gh) / GRID_H);
        const yb = Math.max(ya + 1, top + Math.floor(((r + 1) * gh) / GRID_H));
        const xa = x0 + Math.floor((c * gw) / GRID_W);
        const xb = Math.max(xa + 1, x0 + Math.floor(((c + 1) * gw) / GRID_W));
        let ink = 0;
        for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) if (px.dark(x, y)) ink++;
        bits += ink * 2 >= (yb - ya) * (xb - xa) ? '1' : '0';
      }
    }
    return bits;
  }

  function matchDigit(bits) {
    let best = -1;
    let bestOff = Infinity;
    DIGITS.forEach((shape, d) => {
      let off = 0;
      for (let i = 0; i < bits.length; i++) if (bits[i] !== shape[i]) off++;
      if (off < bestOff) {
        bestOff = off;
        best = d;
      }
    });
    return best;
  }

  // The characters right of a tick, as bit strings with '.' for a decimal point.
  function labelGlyphs(px, x0, x1, tickY) {
    const y0 = Math.round(tickY) - LABEL_HALF;
    const y1 = Math.round(tickY) + LABEL_HALF;
    const inked = (x) => {
      for (let y = y0; y <= y1; y++) if (px.dark(x, y)) return true;
      return false;
    };
    return stretches(x0, x1, inked).map(([a, b]) => glyphBits(px, a, b, y0, y1) || '.');
  }

  // Left edge of the upright axis title, the only ink out there at heights between the ticks.
  function titleEdge(px, x0, w, rows) {
    const between = [];
    for (let i = 1; i < rows.length; i++) {
      for (let y = Math.round(rows[i - 1]) + LABEL_HALF; y <= rows[i] - LABEL_HALF; y++) between.push(y);
    }
    for (let x = x0; x < w; x++) if (between.some((y) => px.dark(x, y))) return x - TITLE_REACH;
    return w - 1;
  }

  function ticks(px, frame, w) {
    const x = frame.rightEdge + 7;
    const rows = stretches(Math.floor(frame.top) - 3, Math.ceil(frame.bottom) + 3, (y) => px.dark(x, y));
    const ys = rows.map(([a, b]) => (a + b) / 2);
    const x0 = frame.rightEdge + 20;
    const x1 = titleEdge(px, x0, w, ys);
    return ys.map((y) => ({ y, glyphs: labelGlyphs(px, x0, x1, y) }));
  }

  // ZHR per px of height, or null when the labels do not lie on one scale rising from zero.
  function readScale(marks, bottom) {
    const read = marks.map((m) => {
      const text = m.glyphs.map((g) => (g === '.' ? '.' : matchDigit(g))).join('');
      const point = text.indexOf('.');
      return { up: bottom - m.y, value: parseFloat(text), unit: point < 0 ? 1 : 10 ** (point + 1 - text.length) };
    });
    if (read.length < 3 || read.some((m) => !isFinite(m.value))) return null;
    const top = read.reduce((a, b) => (b.up > a.up ? b : a));
    const k = top.value / top.up;
    if (!(k > 0)) return null;
    const fits = read.every((m) => Math.abs(m.value - k * m.up) <= 1.1 * m.unit + 2 * k);
    return fits ? k : null;
  }

  // ---- Dots ----

  // The legend's box, whose sample dot would pass for a measurement. Its border is a long
  // light-grey line, darker than the grid.
  function findLegend(rgba, w, frame) {
    const grey = (x, y) => {
      const v = rgba[(y * w + x) * 4];
      return v > 195 && v < 222;
    };
    let box = null;

    // The line is 4 px thick, so every other row and every fourth column will not miss it.
    const x0 = Math.ceil(frame.left) + 4;
    const cols = Math.floor((frame.right - 4 - x0) / 4);
    for (let y = Math.ceil(frame.top) + 4; y < frame.bottom - 4; y += 2) {
      for (const [a, b] of stretches(0, cols, (i) => grey(x0 + 4 * i, y))) {
        if (b - a < 75) continue;
        if (!box) box = { x0: x0 + 4 * a, x1: x0 + 4 * b, y0: y, y1: y };
        box.y1 = y;
      }
    }
    return box;
  }

  // Points on the circle of radius DOT_FIT, opposite ones in turn so that a miss shows early.
  const RIM = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15].map((i) => [
    Math.round(DOT_FIT * Math.cos((i * Math.PI) / 8)),
    Math.round(DOT_FIT * Math.sin((i * Math.PI) / 8)),
  ]);

  // Centres of the dots drawn in one ink, as [{ x, up }], up being the height over the axis in px.
  // A pixel can be a centre when a circle of radius DOT_FIT around it is all ink. The axis cuts off
  // dots near zero, so everything under it counts as ink.
  function dots(ink, frame, legend) {
    const x0 = Math.ceil(frame.left) + 4;
    const x1 = Math.floor(frame.right) - 4;
    const y0 = Math.ceil(frame.top) + 4;
    const y1 = Math.floor(frame.bottom);
    const floor = y1 - 4;
    const fits = (x, y) =>
      RIM.every(([dx, dy]) => y + dy > floor || (y + dy >= y0 && x + dx >= x0 && x + dx <= x1 && ink(x + dx, y + dy)));

    // Spots of possible centres, grown column by column: { x0, tops: upper edge per column }.
    const spots = [];
    let open = [];
    for (let x = x0; x <= x1; x++) {
      const inLegend = legend && x > legend.x0 - 8 && x < legend.x1 + 8;
      const next = [];
      const centre = (y) => {
        if (inLegend && y > legend.y0 - 8 && y < legend.y1 + 8) return false;
        return (y > floor - 2 ? ink(x, floor - 2) : ink(x, y)) && fits(x, y);
      };
      for (const [a, b] of stretches(y0, y1, centre)) {
        let spot = open.find((o) => a <= o.b + 2 && b >= o.a - 2 && !next.some((n) => n.spot === o.spot));
        if (spot) spot = spot.spot;
        else spots.push((spot = { x0: x, tops: [], area: 0 }));
        spot.tops.push(a);
        spot.area += b - a + 1;
        next.push({ spot, a, b });
      }
      open = next;
    }

    // Dots closer than about half their width share one long spot, which runs along their centres.
    const out = [];
    for (const { x0: sx, tops, area } of spots) {
      if (area < MIN_SPOT) continue;
      const steps = tops.length <= SAMPLE_STEP ? 0 : Math.round((tops.length - 2 * DOT_SLACK) / SAMPLE_STEP);
      if (!steps) {
        out.push({ x: sx + (tops.length - 1) / 2, up: frame.bottom - Math.min(...tops) - DOT_SLACK });
        continue;
      }
      for (let i = 0; i <= steps; i++) {
        const c = Math.round(DOT_SLACK + ((tops.length - 1 - 2 * DOT_SLACK) * i) / steps);
        out.push({ x: sx + c, up: frame.bottom - tops[c] - DOT_SLACK });
      }
    }
    return out.sort((p, q) => p.x - q.x);
  }

  // Near zero the grey dots hide the black ones they are drawn over. Grey is black divided by one
  // factor throughout a plot, so where both show they give the factor, and grey stands in below.
  function restoreLow(black, grey) {
    const partner = (list, d) => list.find((e) => Math.abs(e.x - d.x) <= SAMPLE_STEP);
    const ratios = [];
    for (const b of black) {
      const g = b.up > 3 * LOW && partner(grey, b);
      if (g && g.up > 0) ratios.push(b.up / g.up);
    }
    if (ratios.length < 3) return black;
    ratios.sort((a, b) => a - b);
    const factor = ratios[ratios.length >> 1];

    const kept = black.filter((b) => b.up >= LOW || !partner(grey, b));
    const filled = grey.filter((g) => !partner(kept, g)).map((g) => ({ x: g.x, up: Math.max(0, g.up) * factor }));
    return kept.concat(filled.filter((d) => d.up < 2 * LOW)).sort((a, b) => a.x - b.x);
  }

  // The measurements as [{ u, zhr }], u running from 0 at the left end of the axis to 1 at the
  // right, or null when the picture is not laid out as expected.
  function read(rgba, w, h) {
    const px = reader(rgba, w, h);
    const frame = findFrame(px, w, h);
    if (!frame) return null;
    const k = readScale(ticks(px, frame, w), frame.bottom);
    if (!k) return null;
    const legend = findLegend(rgba, w, frame);
    const black = dots(px.dark, frame, legend);
    const grey = dots(px.grey, frame, legend);
    return restoreLow(black, grey).map((d) => ({
      u: (d.x - frame.left) / (frame.right - frame.left),
      zhr: Math.max(0, d.up * k),
    }));
  }

  return { read };
})();
