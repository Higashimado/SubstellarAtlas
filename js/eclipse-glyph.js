/**
 * eclipse-glyph.js — inline-SVG eclipse disk glyphs and contact schematics for the sidebar.
 *
 * Geometry comes from `event.glyph`, or is computed at runtime with the Astronomy engine.
 * Five variants layer a shadow onto img/sun-large.svg or img/moon-large.svg (each fills its
 * viewBox, embedded at 28×28 so the disk sits at R=14 about (20,20)); a total solar eclipse
 * draws a fixed corona glyph. Exposes the global `EclipseGlyph`.
 */

window.EclipseGlyph = (function () {
  'use strict';

  const R = 14; // rendered primary-disk radius in the 40×40 viewBox
  const CX = 20,
    CY = 20; // disk center

  // Sky view: east on the left, north up. P is measured from celestial north counterclockwise
  // toward east.
  const skyOffset = (amp, pa) => ({ dx: -amp * Math.sin(pa), dy: -amp * Math.cos(pa) });

  const f = (x) => (+x).toFixed(3);
  const isNum = (x) => typeof x === 'number' && isFinite(x);

  // ---- Runtime Fallback Geometry ----

  const R_SUN_KM = 695700.0,
    R_MOON_KM = 1737.4,
    R_EARTH_KM = 6378.137,
    DANJON = 1.02;

  function wrapPi(x) {
    while (x > Math.PI) x -= 2 * Math.PI;
    while (x < -Math.PI) x += 2 * Math.PI;
    return x;
  }

  function norm2Pi(x) {
    let v = x % (2 * Math.PI);
    if (v < 0) v += 2 * Math.PI;
    return v;
  }

  function eqAtPeak(body, peakIso) {
    const t = Astronomy.MakeTime(new Date(peakIso));
    const v = Astronomy.GeoVector(body, t, true);
    const dist = Math.hypot(v.x, v.y, v.z);
    return { ra: Math.atan2(v.y, v.x), dec: Math.asin(v.z / dist), dist_km: dist * Astronomy.KM_PER_AU };
  }

  // Position angle (0=N, π/2=E) of `target` relative to `origin`.
  function posAngle(origin, target) {
    const dec_avg = 0.5 * (origin.dec + target.dec);
    const dRAx = wrapPi(target.ra - origin.ra) * Math.cos(dec_avg);
    return norm2Pi(Math.atan2(dRAx, target.dec - origin.dec));
  }

  // Tangent-plane offset: angular separation (rad) + position angle in one pass.
  function skyVec(origin, target) {
    const dec_avg = 0.5 * (origin.dec + target.dec);
    const dRAx = wrapPi(target.ra - origin.ra) * Math.cos(dec_avg);
    const dDec = target.dec - origin.dec;
    return { sep: Math.hypot(dRAx, dDec), pa: norm2Pi(Math.atan2(dRAx, dDec)) };
  }

  // sep is derived from the catalog magnitude: sd_sun + sd_moon − 2·mag·sd_sun.
  function runtimeSolar(peakIso, event) {
    const sun = eqAtPeak(Astronomy.Body.Sun, peakIso),
      moon = eqAtPeak(Astronomy.Body.Moon, peakIso);
    const sd_sun = Math.asin(R_SUN_KM / sun.dist_km),
      sd_moon = Math.asin(R_MOON_KM / moon.dist_km);
    const mag = event && typeof event.magnitude === 'number' ? event.magnitude : 0;
    return {
      sd_primary: sd_sun,
      sd_occluder: sd_moon,
      sep: Math.max(0, sd_sun + sd_moon - 2 * mag * sd_sun),
      pa: posAngle(sun, moon),
    };
  }

  // Takes `sep` from the real Moon↔antisolar separation, never from the catalog magnitude.
  function runtimeLunar(peakIso, _event) {
    const sun = eqAtPeak(Astronomy.Body.Sun, peakIso),
      moon = eqAtPeak(Astronomy.Body.Moon, peakIso);
    const sd_sun = Math.asin(R_SUN_KM / sun.dist_km),
      sd_moon = Math.asin(R_MOON_KM / moon.dist_km);
    const pi_moon = Math.asin(R_EARTH_KM / moon.dist_km),
      pi_sun = Math.asin(R_EARTH_KM / sun.dist_km);
    const rho_umbra = DANJON * (pi_moon + pi_sun - sd_sun);
    const rho_penum = DANJON * (pi_moon + pi_sun + sd_sun);
    const anti = { ra: sun.ra + Math.PI, dec: -sun.dec };
    const { sep, pa } = skyVec(moon, anti);
    return { sd_primary: sd_moon, rho_umbra, rho_penum, sep, pa };
  }

  /**
   * Lunar eclipse magnitude (penumbral for Penumbral events, else umbral) from the glyph
   * geometry. Returns null when no geometry is available.
   */
  function lunarMagnitude(event) {
    const g = ensureGlyph(event);
    if (!g || !isNum(g.sd_primary) || g.sd_primary <= 0 || !isNum(g.sep)) return null;
    const ring = event.kind === 'Penumbral' ? g.rho_penum : g.rho_umbra;
    if (!isNum(ring)) return null;
    return (ring + g.sd_primary - g.sep) / (2 * g.sd_primary);
  }

  /**
   * Lunar eclipse stats { umbralMag, penumbralMag, gamma, partialMin, totalMin }; null where
   * underivable. gamma is in Earth radii, north positive; durations are in minutes.
   */
  function lunarStats(event) {
    const g = ensureGlyph(event);
    const t = event.times || {};
    const out = { umbralMag: null, penumbralMag: null, gamma: null, partialMin: null, totalMin: null };
    if (g && isNum(g.sd_primary) && g.sd_primary > 0 && isNum(g.sep)) {
      const sd = g.sd_primary;
      if (isNum(g.rho_umbra)) out.umbralMag = (g.rho_umbra + sd - g.sep) / (2 * sd);
      if (isNum(g.rho_penum)) out.penumbralMag = (g.rho_penum + sd - g.sep) / (2 * sd);
      try {
        if (typeof Astronomy !== 'undefined' && Astronomy.GeoVector && t.peak) {
          const sun = eqAtPeak(Astronomy.Body.Sun, t.peak),
            moon = eqAtPeak(Astronomy.Body.Moon, t.peak);
          const pi_moon = Math.asin(R_EARTH_KM / moon.dist_km);
          const anti = { ra: sun.ra + Math.PI, dec: -sun.dec };
          const { sep, pa } = skyVec(anti, moon);
          out.gamma = (sep / pi_moon) * (Math.cos(pa) >= 0 ? 1 : -1);
        }
      } catch (_) {
        /* leave gamma null */
      }
    }

    // Only a positive stored value overrides the geometric magnitude (a stored 0 is not one).
    if (isNum(event.umbralMag) && event.umbralMag > 0) out.umbralMag = event.umbralMag;
    if (isNum(event.penumbralMag) && event.penumbralMag > 0) out.penumbralMag = event.penumbralMag;
    const durSec = (a, b) => (a && b ? (Date.parse(b) - Date.parse(a)) / 1000 : null);
    const par = isNum(event.partialDurSec) ? event.partialDurSec : durSec(t.u1, t.u4);
    const tot = isNum(event.totalDurSec) ? event.totalDurSec : durSec(t.u2, t.u3);
    if (par != null && isFinite(par)) out.partialMin = par / 60;
    if (tot != null && isFinite(tot)) out.totalMin = tot / 60;
    return out;
  }

  // Earth-shadow geometry at an arbitrary instant: the glyph fields plus the Moon's umbral and
  // penumbral immersion magnitudes (≥1 = fully inside). Null when the engine is unavailable.
  function lunarShadowAt(date) {
    if (typeof Astronomy === 'undefined' || !Astronomy.GeoVector) return null;
    try {
      const g = runtimeLunar(date);
      const sd = g.sd_primary;
      if (!isNum(sd) || sd <= 0) return null;
      return Object.assign({}, g, {
        umbralMag: (g.rho_umbra + sd - g.sep) / (2 * sd),
        penumbralMag: (g.rho_penum + sd - g.sep) / (2 * sd),
      });
    } catch (_) {
      return null;
    }
  }

  // Resolve glyph geometry, computing and caching it on the event if absent.
  function ensureGlyph(event) {
    if (event.glyph) return event.glyph;
    if (typeof Astronomy === 'undefined' || !Astronomy.GeoVector) return null;
    try {
      const isSolar = event._kind === 'solar';
      const peakIso = isSolar ? event.peak && event.peak.time : event.times && event.times.peak;
      if (!peakIso) return null;
      event.glyph = isSolar ? runtimeSolar(peakIso, event) : runtimeLunar(peakIso, event);
      return event.glyph;
    } catch (_) {
      return null;
    }
  }

  // ---- SVG Fragment Builders ----

  const svgOpen = (size) => `<svg viewBox="0 0 40 40" width="${size}" height="${size}" aria-hidden="true">`;
  const sunDisk = (base) => `<image href="${base}img/sun-large.svg"  x="6" y="6" width="28" height="28"/>`;
  const moonDisk = (base) => `<image href="${base}img/moon-large.svg" x="6" y="6" width="28" height="28"/>`;

  // Solar partial and annular: Moon silhouette over the Sun disk.
  function solarOverlay(g, size, base) {
    const r_moon = R * (g.sd_occluder / g.sd_primary);
    const amp = R * (g.sep / g.sd_primary);
    const { dx, dy } = skyOffset(amp, g.pa);
    return (
      svgOpen(size) +
      sunDisk(base) +
      `<circle cx="${f(CX + dx)}" cy="${f(CY + dy)}" r="${f(r_moon)}" fill="var(--ecl-moon-silhouette)"/>` +
      `</svg>`
    );
  }

  // Total and hybrid solar: fixed corona ring, black disk and diamond bead.
  function solarTotal(size) {
    return (
      svgOpen(size) +
      `<circle cx="20" cy="20" r="13.5" fill="none" stroke="var(--ecl-corona)" stroke-width="1.1"/>` +
      `<circle cx="20" cy="20" r="10.5" fill="var(--ecl-corona-disk)"/>` +
      `<circle cx="29.55" cy="10.45" r="1.85" fill="var(--ecl-corona-bead)"/>` +
      `</svg>`
    );
  }

  // Corona at an arbitrary centre and radius; at rPx = 14 it matches solarTotal's literal geometry.
  function coronaAt(cx, cy, rPx) {
    const kS = rPx / 14;
    return (
      `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(13.5 * kS)}" fill="none" stroke="var(--ecl-corona,#b7c2cd)" stroke-width="${f(1.1 * kS)}"/>` +
      `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(10.5 * kS)}" fill="var(--ecl-corona-disk,#15161a)"/>` +
      `<circle cx="${f(cx + 9.55 * kS)}" cy="${f(cy - 9.55 * kS)}" r="${f(1.85 * kS)}" fill="var(--ecl-corona-bead,#eef1f4)"/>`
    );
  }

  // Partial lunar: Earth's umbra over the Moon disk, clipped to it.
  function lunarUmbra(g, size, base, cid) {
    const r_umbra = R * (g.rho_umbra / g.sd_primary);
    const amp = R * (g.sep / g.sd_primary);
    const { dx, dy } = skyOffset(amp, g.pa);
    return (
      svgOpen(size) +
      `<defs><clipPath id="${cid}"><circle cx="20" cy="20" r="14"/></clipPath></defs>` +
      moonDisk(base) +
      `<g clip-path="url(#${cid})">` +
      `<circle cx="${f(CX + dx)}" cy="${f(CY + dy)}" r="${f(r_umbra)}" fill="var(--ecl-umbra)" opacity="0.8"/>` +
      `</g></svg>`
    );
  }

  // Penumbral lunar: penumbra over the Moon disk, clipped to it.
  function lunarPenumbra(g, size, base, cid) {
    const r_penum = R * (g.rho_penum / g.sd_primary);
    const amp = R * (g.sep / g.sd_primary);
    const { dx, dy } = skyOffset(amp, g.pa);
    return (
      svgOpen(size) +
      `<defs><clipPath id="${cid}"><circle cx="20" cy="20" r="14"/></clipPath></defs>` +
      moonDisk(base) +
      `<g clip-path="url(#${cid})">` +
      `<circle cx="${f(CX + dx)}" cy="${f(CY + dy)}" r="${f(r_penum)}" fill="var(--ecl-penumbra)" opacity="0.4"/>` +
      `</g></svg>`
    );
  }

  // Total lunar: uniform blood-red disk with no asymmetry. The Moon disk is drawn underneath so
  // its texture shows through the semi-transparent red.
  function lunarTotal(size, base, cid) {
    return (
      svgOpen(size) +
      `<defs><clipPath id="${cid}"><circle cx="20" cy="20" r="14"/></clipPath></defs>` +
      moonDisk(base) +
      `<g clip-path="url(#${cid})"><circle cx="20" cy="20" r="14" fill="var(--ecl-bloodmoon)" opacity="0.8"/></g>` +
      `<circle cx="20" cy="20" r="14" fill="none" stroke="var(--ecl-bloodmoon-rim)" stroke-width="0.8"/>` +
      `</svg>`
    );
  }

  // Plain-disk fallback when geometry is unavailable.
  function plainDisk(isSolar, size, base) {
    return svgOpen(size) + (isSolar ? sunDisk(base) : moonDisk(base)) + `</svg>`;
  }

  // ---- Contact-Trajectory Schematic ----

  // Each diagram draws the occulting body at every contact instant along its crossing
  // trajectory. The lunar figure is global; the solar figure is topocentric to the observer.

  // Escape text for SVG markup.
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

  // Also escapes quotes, for inlining gloss text into a data-gloss attribute.
  const escAttr = (s) => esc(s).replace(/"/g, '&quot;');

  // ` data-gloss="…"` fragment for an SVG element, or '' when no text given.
  const glossAttr = (s) => (s ? ` data-gloss="${escAttr(s)}"` : '');

  // Transparent fat hit band for a thin schematic line, carrying its gloss so the whole band
  // triggers the definition card. The SVG renders ~316px wide whatever the viewBox W, so the
  // screen-px floor HitWidths.MIN is scaled by W/316.
  function hitCasing(x1, y1, x2, y2, W, gloss) {
    const w = f((HitWidths.MIN * W) / 316);
    return (
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="transparent" ` +
      `stroke-width="${w}" fill="none" pointer-events="stroke"${glossAttr(gloss)}/>`
    );
  }

  // Polyline form of hitCasing, for a multi-point line.
  function hitCasingPoly(points, W, gloss) {
    const w = f((HitWidths.MIN * W) / 316);
    return (
      `<polyline points="${points}" stroke="transparent" stroke-width="${w}" ` +
      `fill="none" stroke-linejoin="round" stroke-linecap="round" pointer-events="stroke"${glossAttr(gloss)}/>`
    );
  }

  // Arrowhead marker pointing along the line it terminates; `color` defaults to the path colour.
  function arrowMarker(id, color) {
    color = color || 'var(--ecl-schem-path, #8a93a3)';
    return (
      `<defs><marker id="${id}" viewBox="0 0 10 10" refX="8.5" refY="5" ` +
      `markerWidth="5" markerHeight="5" orient="auto-start-reverse">` +
      `<path d="M0,0 L10,5 L0,10 z" fill="${color}"/></marker></defs>`
    );
  }

  // Body disc drawn with the Sun/Moon disk art, with an optional translucent tint and an
  // optional rim stroke.
  function texturedDisc(href, cx, cy, r, tintColor, tintOpacity, rim) {
    const d = 2 * r;
    let out = `<image href="${href}" x="${f(cx - r)}" y="${f(cy - r)}" width="${f(d)}" height="${f(d)}"/>`;
    if (tintColor && tintOpacity > 0)
      out += `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="${tintColor}" opacity="${tintOpacity}"/>`;
    if (rim) out += `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="none" stroke="${rim}" stroke-width="0.8"/>`;
    return out;
  }

  // Lunar: the Moon at each contact along its crossing trajectory through Earth's penumbra and
  // umbra, in sky view (north up, east left). Each Moon sits at its true offset from the
  // antisolar point (the shadow centre). `gloss` supplies hover text for rings, ecliptic, path.
  function lunarSchematic(event, base, gloss) {
    base = base || '';
    gloss = gloss || {};
    if (typeof Astronomy === 'undefined' || !Astronomy.GeoVector) return '';
    const g = ensureGlyph(event);
    const t = event.times || {};
    if (!g || !isNum(g.sd_primary) || g.sd_primary <= 0 || !isNum(g.rho_umbra) || !isNum(g.rho_penum)) return '';
    const sd = g.sd_primary;
    const rUm = g.rho_umbra / sd,
      rPen = g.rho_penum / sd;

    // Moon offset from the antisolar point (Moon-radii, sky view) at one instant.
    function moonAt(iso) {
      const sun = eqAtPeak(Astronomy.Body.Sun, iso),
        moon = eqAtPeak(Astronomy.Body.Moon, iso);
      const anti = { ra: sun.ra + Math.PI, dec: -sun.dec };
      const v = skyVec(anti, moon);
      const o = skyOffset(v.sep / sd, v.pa);
      return { x: o.dx, y: o.dy };
    }

    const order = [
      ['P1', t.p1],
      ['U1', t.u1],
      ['U2', t.u2],
      ['G', t.peak],
      ['U3', t.u3],
      ['U4', t.u4],
      ['P4', t.p4],
    ].filter((o) => o[1]);
    const pts = [];
    for (const [key, iso] of order) {
      try {
        const m = moonAt(iso);
        if (isFinite(m.x) && isFinite(m.y)) pts.push({ key, x: m.x, y: m.y });
      } catch (_) {
        /* skip */
      }
    }
    if (!pts.length) return '';

    // Moon-path direction (ingress→egress) and its extended, arrowed endpoints.
    const a = pts[0],
      z = pts[pts.length - 1];
    let pdx = z.x - a.x,
      pdy = z.y - a.y;
    const plen = Math.hypot(pdx, pdy) || 1;
    pdx /= plen;
    pdy /= plen;
    const EXT = 1.6;
    const path0 = { x: a.x - pdx * EXT, y: a.y - pdy * EXT };
    const path1 = { x: z.x + pdx * EXT, y: z.y + pdy * EXT };

    // Ecliptic direction through the shadow centre: two antisolar samples.
    let ecl0 = null,
      ecl1 = null;
    try {
      const pk = Date.parse(t.peak);
      const s0 = eqAtPeak(Astronomy.Body.Sun, t.peak);
      const s1 = eqAtPeak(Astronomy.Body.Sun, new Date(pk + 3600000).toISOString());
      const v = skyVec({ ra: s0.ra + Math.PI, dec: -s0.dec }, { ra: s1.ra + Math.PI, dec: -s1.dec });
      const u = skyOffset(1, v.pa);

      // Same total length as the Moon path (plen + 2·EXT), so the two lines cross evenly.
      const L = plen / 2 + EXT;
      ecl0 = { x: u.dx * L, y: u.dy * L };
      ecl1 = { x: -u.dx * L, y: -u.dy * L };
    } catch (_) {
      /* ecliptic optional */
    }

    // Pixel mapping: S px per Moon radius, with bounds gathered over every drawn element.
    const S = 20,
      pad = 16;
    const xs = [-rPen, rPen, path0.x, path1.x],
      ys = [-rPen, rPen, path0.y, path1.y];
    if (ecl0) {
      xs.push(ecl0.x, ecl1.x);
      ys.push(ecl0.y, ecl1.y);
    }
    for (const p of pts) {
      xs.push(p.x - 1, p.x + 1);
      ys.push(p.y - 1, p.y + 1);
    }
    const minX = Math.min(...xs),
      maxX = Math.max(...xs),
      minY = Math.min(...ys),
      maxY = Math.max(...ys);
    const W = (maxX - minX) * S + 2 * pad,
      H = (maxY - minY) * S + 2 * pad + 18;
    const Xn = (u) => (u - minX) * S + pad,
      Yn = (u) => (u - minY) * S + pad;

    const X = (u) => f(Xn(u)),
      Y = (u) => f(Yn(u));
    const cx0 = Xn(0),
      cy0 = Yn(0),
      rPenPx = rPen * S,
      rUmPx = rUm * S;
    const uid = String(event.date || 'lun').replace(/[^a-z0-9]/gi, '');

    // The SVG renders ~316px wide whatever W is, so scale text up with W to stay above 11px.
    const labelFS = f(12 * Math.max(1, W / 320));
    const cg = gloss.contacts || {}; // per-contact hover definitions, keyed P1/U1/…

    let s = `<svg viewBox="0 0 ${f(W)} ${f(H)}" width="100%" class="ecl-schematic" role="img">`;
    s += arrowMarker(`arr-${uid}`);

    // Background shadow rings are neutral; red appears only on the shadowed Moon faces.
    s += `<circle cx="${X(0)}" cy="${Y(0)}" r="${f(rPenPx)}" fill="var(--ecl-schem-pen, #353b47)" opacity="0.5" stroke="var(--ecl-schem-pen-rim, #5a6373)" stroke-width="1"${glossAttr(gloss.penumbra)}/>`;
    s += `<circle cx="${X(0)}" cy="${Y(0)}" r="${f(rUmPx)}" fill="var(--ecl-schem-umb, #23262d)" opacity="0.85" stroke="var(--ecl-schem-umb-rim, #3a3f49)" stroke-width="1"${glossAttr(gloss.umbra)}/>`;

    // Ecliptic (solid, faint) and × at the shadow centre.
    if (ecl0) {
      s += `<line x1="${X(ecl0.x)}" y1="${Y(ecl0.y)}" x2="${X(ecl1.x)}" y2="${Y(ecl1.y)}" stroke="var(--ecl-schem-axis, #6f7787)" stroke-width="1" opacity="0.7" pointer-events="none"/>`;
      s += hitCasing(X(ecl0.x), Y(ecl0.y), X(ecl1.x), Y(ecl1.y), W, gloss.ecliptic);
    }
    const xr = S * 0.275;
    s +=
      `<g stroke="var(--ecl-schem-axis, #6f7787)" stroke-width="1.1" opacity="0.9" pointer-events="none">` +
      `<line x1="${f(cx0 - xr)}" y1="${f(cy0 - xr)}" x2="${f(cx0 + xr)}" y2="${f(cy0 + xr)}"/>` +
      `<line x1="${f(cx0 - xr)}" y1="${f(cy0 + xr)}" x2="${f(cx0 + xr)}" y2="${f(cy0 - xr)}"/></g>`;

    // Shadow-centre hit target: emitted after the ring fills (it beats the umbra) and before the
    // Moon disks (a disk covering the centre beats it).
    const xHitR = f((HitWidths.MIN * W) / 316);
    s += `<circle cx="${f(cx0)}" cy="${f(cy0)}" r="${xHitR}" fill="transparent" pointer-events="all"${glossAttr(gloss.shadowcenter)}/>`;

    // Moon path: dashed, arrow at the egress end. The visible line is non-interactive; the fat
    // casing carries the gloss and is emitted before the opaque Moon disks.
    s += `<line x1="${X(path0.x)}" y1="${Y(path0.y)}" x2="${X(path1.x)}" y2="${Y(path1.y)}" stroke="var(--ecl-schem-path, #8a93a3)" stroke-width="1" stroke-dasharray="3 3" opacity="0.85" marker-end="url(#arr-${uid})" pointer-events="none"/>`;
    s += hitCasing(X(path0.x), Y(path0.y), X(path1.x), Y(path1.y), W, gloss.moonpath);

    // Contact labels precede the Moon disks so the disks occlude them on overlap.
    const labelY = f((maxY - minY) * S + pad + 13);
    for (const p of pts) {
      s += `<text x="${X(p.x)}" y="${labelY}" text-anchor="middle" font-size="${labelFS}" fill="var(--ecl-schem-label, #9aa4b2)"${glossAttr(cg[p.key])}>${esc(p.key)}</text>`;
    }

    // Moon at each contact: disk art plus penumbra and umbra washes clipped to the disk, so each
    // wash covers exactly the Moon ∩ shadow overlap.
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i],
        mx = Xn(p.x),
        my = Yn(p.y),
        cid = `eclm-${uid}-${i}`;

      // Group disk and wash under the contact's gloss so hovering the disk shows the same card as
      // its label.
      s += `<g${glossAttr(cg[p.key])}>`;
      s += `<image href="${base}img/moon-large.svg" x="${f(mx - S)}" y="${f(my - S)}" width="${f(2 * S)}" height="${f(2 * S)}"/>`;
      s += `<defs><clipPath id="${cid}"><circle cx="${f(mx)}" cy="${f(my)}" r="${f(S)}"/></clipPath></defs>`;
      s +=
        `<g clip-path="url(#${cid})">` +
        `<circle cx="${f(cx0)}" cy="${f(cy0)}" r="${f(rPenPx)}" fill="var(--ecl-penumbra, #2a221c)" opacity="0.4"/>` +
        `<circle cx="${f(cx0)}" cy="${f(cy0)}" r="${f(rUmPx)}" fill="var(--ecl-umbra, #a8472e)" opacity="0.8"/>` +
        `</g>`;
      s += `</g>`;
    }
    s += `</svg>`;
    return s;
  }

  // Solar: altitude-azimuth diagram of the Sun's diurnal arc, with Sun and Moon glyphs at each
  // contact's sky position. x = windowed azimuth (time runs left to right); y = altitude,
  // 0° (horizon) at the bottom to 90° (zenith) at the top.
  function solarSkyPath(event, opts) {
    if (typeof Astronomy === 'undefined' || typeof bodyHorizontal !== 'function') return '';
    const base = opts.assetBase || '';
    const obs = opts.observer,
      c = opts.contacts || {};
    const cg = opts.gloss || {}; // per-contact hover definitions, keyed P1/G/P4

    // Optional per-key display text (e.g. a localized "Sunset" for a horizon P4); else the key.
    const labels = opts.labels || {};
    if (!obs) return '';
    const lat = obs.lat,
      lng = obs.lng;
    const Sun = Astronomy.Body.Sun,
      Moon = Astronomy.Body.Moon;
    const aeObs = new Astronomy.Observer(lat, lng, 0);

    // Only P1, G and P4 are drawn; C2/C3 would crowd a narrow azimuth window. The P1/P4 slots may
    // hold a sunrise/sunset marker, flagged by c.c1AtHorizon / c.c4AtHorizon, which puts the Sun on
    // the horizon line instead of filtering it out.
    const order = [
      ['P1', c.c1, !!c.c1AtHorizon],
      ['G', c.maxTime, false],
      ['P4', c.c4, !!c.c4AtHorizon],
    ].filter((o) => o[1] instanceof Date && !isNaN(o[1]));
    if (!order.length) return '';

    // Per-contact sky geometry: Sun/Moon alt-az (degrees) + angular semidiameters (degrees).
    function contactGeom(date) {
      const sunH = bodyHorizontal(Sun, date, lat, lng);
      const moonH = bodyHorizontal(Moon, date, lat, lng);
      if (!sunH || !moonH) return null;
      const se = Astronomy.Equator(Sun, date, aeObs, true, true);
      const me = Astronomy.Equator(Moon, date, aeObs, true, true);
      const sdSun = (Math.asin(R_SUN_KM / (se.dist * Astronomy.KM_PER_AU)) * 180) / Math.PI;
      const sdMoon = (Math.asin(R_MOON_KM / (me.dist * Astronomy.KM_PER_AU)) * 180) / Math.PI;
      return { sunAz: sunH.az, sunAlt: sunH.alt, moonAz: moonH.az, moonAlt: moonH.alt, sdSun, sdMoon };
    }

    const contacts = [];
    for (const [key, date, atHorizon] of order) {
      try {
        const g = contactGeom(date);
        if (g && isFinite(g.sunAlt) && isFinite(g.sunAz)) {
          // Clamp a horizon marker onto the horizon so the sunAlt ≥ 0 gate keeps it.
          if (atHorizon) g.sunAlt = Math.max(0, g.sunAlt);
          contacts.push({ key, date, ...g });
        }
      } catch (_) {
        /* skip */
      }
    }
    if (!contacts.length) return '';

    // Unwrap azimuths relative to G so arcs crossing due north stay continuous.
    const gContact = contacts.find((p) => p.key === 'G') || contacts[Math.floor(contacts.length / 2)];
    const refAz = gContact.sunAz;
    const unwrap = (a) => {
      let d = a - refAz;
      while (d > 180) d -= 360;
      while (d < -180) d += 360;
      return refAz + d;
    };
    for (const p of contacts) {
      p.sunAzU = unwrap(p.sunAz);
      p.moonAzU = unwrap(p.moonAz);
    }

    // Eclipse time span P1→P4. The drawn arc is sampled wider than this, while the azimuth window
    // below is sized by the contacts alone.
    const tC1 = order[0][1].getTime(),
      tC4 = order[order.length - 1][1].getTime();
    const span = Math.max(tC4 - tC1, 60000);

    // Fixed viewBox 320×210: padB holds the azimuth tick row, padL the altitude ticks. FS is the
    // text size in user units; the SVG renders ~316px wide, so FS=12 clears the 11px floor.
    const VBW = 320,
      VBH = 210;
    const padL = 36,
      padR = 16,
      padT = 16,
      padB = 30;
    const plotW = VBW - padL - padR;
    const plotH = VBH - padT - padB;
    const rPx = 16; // Sun glyph radius (also the L/R draw inset)
    const FS = 12;

    // Azimuth window: unwrapped Sun and Moon azimuths of the above-horizon contacts plus a margin.
    // Falls back to all contacts when none is above the horizon.
    const azVals = [];
    for (const p of contacts) if (p.sunAlt >= 0) azVals.push(p.sunAzU, p.moonAzU);
    if (!azVals.length) for (const p of contacts) azVals.push(p.sunAzU);
    let azMin = Math.min(...azVals),
      azMax = Math.max(...azVals);
    const azPad = Math.max((azMax - azMin) * 0.12, 0.6); // floor prevents zero-width window
    azMin -= azPad;
    azMax += azPad;

    // y: 90° top, 0° bottom. x is inset by rPx so the outermost disc and label stay off the axes.
    const inset = rPx + 2;
    const yOf = (alt) => padT + ((90 - alt) / 90) * plotH;
    const xOf = (az) => padL + inset + ((az - azMin) / (azMax - azMin)) * (plotW - 2 * inset);

    const uid = String(event.date || 'sol').replace(/[^a-z0-9]/gi, '');
    let s = `<svg viewBox="0 0 ${VBW} ${VBH}" width="100%" class="ecl-schematic ecl-skypath" role="img">`;
    s += arrowMarker(`arr-path-${uid}`); // diurnal-arc arrow (path colour)
    s += arrowMarker(`arr-axis-${uid}`, 'var(--ecl-schem-axis,#6f7787)'); // coordinate-axis arrows

    // Coordinate frame: altitude gridlines at 30° and 60°, a left axis with a zenith arrow, and
    // degree ticks. The horizon (0°) is drawn separately below.
    s += `<g class="ecl-skp-axis">`;
    for (const gAlt of [30, 60]) {
      const gy = f(yOf(gAlt));
      s += `<line x1="${f(padL)}" y1="${gy}" x2="${f(VBW - padR)}" y2="${gy}" stroke="var(--ecl-schem-grid,var(--ecl-schem-axis,#6f7787))" stroke-width="0.6" stroke-opacity="0.18"/>`;
    }

    s += `<line x1="${f(padL)}" y1="${f(yOf(0))}" x2="${f(padL)}" y2="${f(yOf(90) - 4)}" stroke="var(--ecl-schem-axis,#6f7787)" stroke-width="0.8" stroke-opacity="0.5" marker-end="url(#arr-axis-${uid})"/>`;
    for (const gAlt of [0, 30, 60, 90]) {
      s += `<text x="${f(padL - 4)}" y="${f(yOf(gAlt) + FS * 0.34)}" text-anchor="end" font-size="${FS}" fill="var(--ecl-schem-label,#9aa4b2)" opacity="0.65">${gAlt}°</text>`;
    }
    s += `</g>`;

    // Diurnal arc: sampled over a window wider than the contacts, above the horizon only, split
    // into runs at the horizon and clipped to x∈[padL, VBW−padR]. The latest run carries the
    // direction arrow.
    const xL = padL,
      xR = VBW - padR;
    const padMsDraw = span * 1.0;
    const ARC_DRAW_N = 56;
    const arcRuns = [];
    let run = [];
    for (let i = 0; i <= ARC_DRAW_N; i++) {
      const t = new Date(tC1 - padMsDraw + ((span + 2 * padMsDraw) * i) / ARC_DRAW_N);
      const h = bodyHorizontal(Sun, t, lat, lng);
      if (h && isFinite(h.az) && isFinite(h.alt) && h.alt >= 0) run.push({ x: xOf(unwrap(h.az)), y: yOf(h.alt) });
      else if (run.length) {
        arcRuns.push(run);
        run = [];
      }
    }
    if (run.length) arcRuns.push(run);

    // Clip each run to the box's left/right edges (the path is monotonic in x), interpolating
    // the edge crossings.
    const crossX = (a, b, x) => ({ x, y: a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y) });
    const clipRunX = (pts) => {
      const outRuns = [];
      let cur = [];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i],
          inside = p.x >= xL && p.x <= xR;
        if (inside) {
          if (!cur.length && i > 0) {
            const q = pts[i - 1];
            cur.push(crossX(q, p, q.x < xL ? xL : xR));
          }
          cur.push(p);
        } else if (cur.length) {
          const q = cur[cur.length - 1];
          cur.push(crossX(q, p, p.x < xL ? xL : xR));
          outRuns.push(cur);
          cur = [];
        } else if (i > 0) {
          const q = pts[i - 1];
          if ((q.x < xL && p.x > xR) || (q.x > xR && p.x < xL))
            outRuns.push([crossX(q, p, q.x < xL ? xL : xR), crossX(q, p, p.x < xL ? xL : xR)]);
        }
      }
      if (cur.length) outRuns.push(cur);
      return outRuns;
    };
    const drawRuns = [];
    for (const r of arcRuns) for (const c of clipRunX(r)) if (c.length >= 2) drawRuns.push(c);
    for (let si = 0; si < drawRuns.length; si++) {
      const pts = drawRuns[si].map((p) => `${f(p.x)},${f(p.y)}`).join(' ');
      const arrow = si === drawRuns.length - 1 ? ` marker-end="url(#arr-path-${uid})"` : '';

      // Visible arc is non-interactive; the fat casing carries the gloss. Emitted before the
      // contact groups so their hit circles win near the discs.
      s += `<polyline class="ecl-skp-arc" points="${pts}" fill="none" stroke="var(--ecl-schem-path,#8a93a3)" stroke-width="1.2" stroke-opacity="0.4" pointer-events="none"${arrow}/>`;
      s += hitCasingPoly(pts, VBW, cg.sunpath);
    }

    // Horizon line: the solid x-axis baseline, arrow toward increasing azimuth (later in time).
    const hy = f(yOf(0));
    s += `<line class="ecl-skp-horizon" x1="${f(padL)}" y1="${hy}" x2="${f(VBW - padR)}" y2="${hy}" stroke="var(--ecl-horizon,var(--ecl-schem-axis,#6f7787))" stroke-width="1" stroke-opacity="0.6" marker-end="url(#arr-axis-${uid})"/>`;

    // Each contact gets one <g class="ecl-skp-pt"> so a single CSS :hover reveals its crosshair
    // and read-outs. A contact whose Sun is below the horizon is skipped.
    const maxPhase = (c.maxPhase || '').toLowerCase();
    const drawn = contacts.filter((p) => p.sunAlt >= 0);
    const azRowY = f(VBH - padB + FS + 2); // azimuth tick baseline, below the axis

    // Per-contact geometry: Sun centre (gx,gy), Moon offset (mdx,mdy), and the vertical extent
    // of the Sun∪Moon glyph, used to place the label clear of both discs.
    const geo = drawn.map((p) => {
      const gx = xOf(p.sunAzU),
        gy = yOf(p.sunAlt);

      // Moon offset in the alt-az frame, not celestial PA: cos(alt) compensates for azimuth
      // circles converging toward the zenith.
      const k = rPx / p.sdSun;
      const dxDeg = (p.moonAzU - p.sunAzU) * Math.cos((p.sunAlt * Math.PI) / 180);
      const dyDeg = p.moonAlt - p.sunAlt;
      const mdx = k * dxDeg,
        mdy = -k * dyDeg; // +alt → −y (screen y grows downward)
      const rMoonPx = rPx * (p.sdMoon / p.sdSun);
      const glyphTop = Math.min(gy - rPx, gy + mdy - rMoonPx);
      const glyphBot = Math.max(gy + rPx, gy + mdy + rMoonPx);
      return { p, gx, gy, mdx, mdy, rMoonPx, glyphTop, glyphBot, ly: 0 };
    });

    // Label collision avoidance: try above the glyph, then below, stepping outward, skipping
    // spots that overlap placed labels. The disc is drawn after the label, so it occludes any
    // residual overlap.
    const yMin = padT + FS,
      yMax = VBH - padB - 4;
    const STEP = FS + 6; // vertical stacking pitch (> rendered glyph height)
    const placedBoxes = [];
    const boxesOverlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

    // ly is the text baseline; the footprint runs FS above it to 3 below.
    const boxAt = (ly, x0, x1) => ({ x0, x1, y0: ly - FS, y1: ly + 3 });
    for (const g of geo) {
      const w = Math.max(FS, esc(labels[g.p.key] || g.p.key).length * FS * 0.66) + 4; // +4: keep a horizontal gap
      const x0 = g.gx - w / 2,
        x1 = g.gx + w / 2;
      const cand = [];
      for (let i = 0; i < 6; i++) cand.push(g.glyphTop - 4 - i * STEP); // above the glyph
      for (let i = 0; i < 6; i++) cand.push(g.glyphBot + FS + i * STEP); // below the glyph
      let chosen = null;
      for (const ly of cand) {
        if (ly - FS < yMin || ly + 3 > yMax) continue;
        const box = boxAt(ly, x0, x1);
        if (!placedBoxes.some((b) => boxesOverlap(box, b))) {
          chosen = { ly, box };
          break;
        }
      }
      if (!chosen) {
        const ly = Math.min(yMax - 3, Math.max(yMin + FS, g.glyphTop - 4));
        chosen = { ly, box: boxAt(ly, x0, x1) };
      }
      g.ly = chosen.ly;
      placedBoxes.push(chosen.box);
    }

    // Paint order inside each group: read-outs, then the coverage glyph (occluding overlapping
    // text), then the transparent hit circle so the whole disc area triggers :hover.
    for (const g of geo) {
      const p = g.p,
        gx = g.gx,
        gy = g.gy,
        mdx = g.mdx,
        mdy = g.mdy,
        rMoonPx = g.rMoonPx;
      s += `<g class="ecl-skp-pt">`;

      // Hover-only crosshair: vertical drop to the horizon, horizontal run to the altitude axis.
      s += `<line class="ecl-skp-cross" x1="${f(gx)}" y1="${f(gy)}" x2="${f(gx)}" y2="${hy}"/>`;
      s += `<line class="ecl-skp-cross" x1="${f(gx)}" y1="${f(gy)}" x2="${f(padL)}" y2="${f(gy)}"/>`;

      // Hover-only altitude read-out at the left axis, signed with +/−.
      const altDeg = Math.round(p.sunAlt);
      const altStr = (altDeg < 0 ? '−' : '+') + Math.abs(altDeg) + '°';
      s += `<text class="ecl-skp-hialt" x="${f(padL - 4)}" y="${f(gy + FS * 0.34)}" text-anchor="end" font-size="${FS}">${altStr}</text>`;

      // P-label with its hover definition.
      s += `<text class="ecl-skp-label" x="${f(gx)}" y="${f(g.ly)}" text-anchor="middle" font-size="${FS}" fill="var(--ecl-schem-label,#9aa4b2)"${glossAttr(cg[p.key])}>${esc(labels[p.key] || p.key)}</text>`;

      // Azimuth tick beneath the horizon, always visible.
      const azDeg = Math.round(((p.sunAz % 360) + 360) % 360);
      const ax = Math.max(FS, Math.min(VBW - FS, gx));
      s += `<text class="ecl-skp-az" x="${f(ax)}" y="${azRowY}" text-anchor="middle" font-size="${FS}" fill="var(--ecl-schem-label,#9aa4b2)" opacity="0.7">${azDeg}°</text>`;

      s += `<g class="ecl-skyglyph">`;
      if (p.key === 'G') {
        if (maxPhase === 'total') {
          s += coronaAt(gx, gy, rPx);
        } else if (maxPhase === 'annular') {
          // Ring of fire: the Moon is smaller than the Sun, so a ring stays visible.
          s += texturedDisc(`${base}img/sun-large.svg`, gx, gy, rPx, null, 0, null);
          s += `<circle cx="${f(gx + mdx)}" cy="${f(gy + mdy)}" r="${f(rMoonPx)}" fill="var(--ecl-moon-silhouette,#15161a)"/>`;
        } else {
          // Local partial or hybrid seen as partial: deepest-bite glyph.
          s += texturedDisc(`${base}img/sun-large.svg`, gx, gy, rPx, null, 0, null);
          s += texturedDisc(
            `${base}img/moon-large.svg`,
            gx + mdx,
            gy + mdy,
            rMoonPx,
            'var(--ecl-moon-silhouette,#15161a)',
            0.9,
            null
          );
        }
      } else {
        s += texturedDisc(`${base}img/sun-large.svg`, gx, gy, rPx, null, 0, null);
        s += texturedDisc(
          `${base}img/moon-large.svg`,
          gx + mdx,
          gy + mdy,
          rMoonPx,
          'var(--ecl-moon-silhouette,#15161a)',
          0.9,
          null
        );
      }
      s += `</g>`;

      // Transparent hit target on top: the whole disc area triggers :hover and carries the
      // contact's gloss.
      const rHit = f(Math.max(rPx, rMoonPx) + 2);
      s += `<circle class="ecl-skp-hit" cx="${f(gx)}" cy="${f(gy)}" r="${rHit}"${glossAttr(cg[p.key])}/>`;

      s += `</g>`;
    }

    s += `</svg>`;
    return s;
  }

  // Contact schematic for the active-eclipse sidebar; '' when geometry is unavailable.
  function renderSchematic(event, opts) {
    opts = opts || {};
    try {
      return event._kind === 'solar' ? solarSkyPath(event, opts) : lunarSchematic(event, opts.assetBase, opts.gloss);
    } catch (_) {
      return '';
    }
  }

  /**
   * Build an inline SVG string for an eclipse-list card.
   * @param {Object} event  — record with `_kind` ('solar'/'lunar'), `kind`, `glyph`
   * @param {Object} [opts]
   * @param {number} [opts.size=42]
   * @param {string} [opts.idPrefix]  unique per card (clipPath id namespace)
   * @param {string} [opts.assetBase=''] path prefix for img/ assets
   * @returns {string}
   */
  function render(event, opts) {
    opts = opts || {};
    const size = opts.size || 42;
    const base = opts.assetBase || '';
    const idPrefix = opts.idPrefix || `eg-${event._kind || 'e'}-${event.date || 'x'}`;
    const cid = `${idPrefix}-clip`;

    const isSolar = event._kind === 'solar';
    const kind = event.kind || '';

    // Total and hybrid solar: fixed glyph, no geometry needed.
    if (isSolar && (kind === 'Total' || kind === 'Hybrid')) return solarTotal(size);

    const g = ensureGlyph(event);

    // A glyph may be partially populated; validate the fields the builders dereference so a
    // plain disk replaces <circle r="NaN">.
    const baseOk = g && isNum(g.sd_primary) && g.sd_primary > 0 && isNum(g.sep) && isNum(g.pa);

    if (isSolar) {
      // Partial and annular share one formula; annular has r_moon < R, which shows a ring.
      return baseOk && isNum(g.sd_occluder) ? solarOverlay(g, size, base) : plainDisk(true, size, base);
    }

    if (kind === 'Total') return lunarTotal(size, base, cid); // geometry ignored
    if (!baseOk) return plainDisk(false, size, base);
    if (kind === 'Penumbral')
      return isNum(g.rho_penum) ? lunarPenumbra(g, size, base, cid) : plainDisk(false, size, base);
    return isNum(g.rho_umbra) ? lunarUmbra(g, size, base, cid) : plainDisk(false, size, base); // Partial
  }

  return { render, renderSchematic, lunarMagnitude, lunarStats, lunarShadowAt };
})();
