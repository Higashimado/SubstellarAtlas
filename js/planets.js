/**
 * planets.js — Moon and planet markers, phased disks, planetary moons, and info cards.
 * IIFE; exports a Planets global. Depends on Leaflet (L), Astronomy Engine (Astronomy),
 * Lum (luminosity.js), and the map.js globals placeWrappedLumBody and drawVisibilityRange.
 */

const Planets = (() => {
  // ---- Coordinates and Sub-Points ----

  const RAD = Math.PI / 180;
  const DEG = 180 / Math.PI;
  function rad(d) {
    return d * RAD;
  }

  function deg(r) {
    return r * DEG;
  }

  // Geocentric EQJ right ascension and declination in radians; dist in AU.
  function bodyPosition(date, body) {
    const t = Astronomy.MakeTime(date);
    const v = Astronomy.GeoVector(body, t, true);
    const d = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
    return { alpha: Math.atan2(v.y, v.x), delta: Math.asin(v.z / d), dist: d };
  }

  // Sun altitude in degrees for an observer at the body's sub-point. There LST equals
  // bodyRA, so the sun's hour angle is bodyRA − sunRA and longitude cancels.
  function sunAltAtSubpoint(date, bodyRA, bodyDec) {
    const sun = bodyPosition(date, Astronomy.Body.Sun);
    const H = bodyRA - sun.alpha;
    const sinAlt = Math.sin(bodyDec) * Math.sin(sun.delta) + Math.cos(bodyDec) * Math.cos(sun.delta) * Math.cos(H);
    return Math.asin(Math.max(-1, Math.min(1, sinAlt))) * DEG;
  }

  function _dayStrengthFromSunAlt(altDeg) {
    return typeof GeoUtils !== 'undefined' && GeoUtils.dayStrength
      ? GeoUtils.dayStrength(altDeg)
      : (function (a) {
          const t = Math.max(0, Math.min(1, (a + 18) / 18));
          return t * t * (3 - 2 * t);
        })(altDeg);
  }

  // The EQJ vector MUST be rotated to EQD (true equator of date) before its right
  // ascension is paired with apparent sidereal time (GAST); a raw J2000 RA trails the
  // true sub-point by the precession accumulated since J2000.
  function _eqjVecToSubPoint(date, vec) {
    const t = Astronomy.MakeTime(date);
    const v = Astronomy.RotateVector(Astronomy.Rotation_EQJ_EQD(t), vec);
    const d = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
    const gast = Astronomy.SiderealTime(t) * 15; // apparent sidereal time, degrees
    const raw = deg(Math.atan2(v.y, v.x)) - gast;

    // distAU is the geocentric distance in AU.
    return { lat: deg(Math.asin(v.z / d)), lng: ((raw % 360) + 360) % 360, distAU: d };
  }

  function bodySubPoint(date, body) {
    return _eqjVecToSubPoint(date, Astronomy.GeoVector(body, Astronomy.MakeTime(date), true));
  }

  // Antipode of bodySubPoint: the centre of the alt < 0 night cap.
  function antiBodySubPoint(date, body) {
    const sp = bodySubPoint(date, body);
    let antiLng = GeoUtils.normLng(sp.lng + 180);
    return { lat: -sp.lat, lng: antiLng };
  }

  // ---- Engraving Icons and Disk Sizing ----

  const ENGRAVING = {
    mercury: {
      small: { src: 'img/mercury-small.svg', w: 16, h: 16 },
      large: { src: 'img/mercury-large.svg', w: 140, h: 140 },
    },
    venus: {
      small: { src: 'img/venus-small.svg', w: 16, h: 16 },
      large: { src: 'img/venus-large.svg', w: 140, h: 140 },
    },
    jupiter: {
      small: { src: 'img/jupiter-small.svg', w: 16, h: 16 },
      large: { src: 'img/jupiter-large.svg', w: 112, h: 112 },
    },
    saturn: {
      small: { src: 'img/saturn-small.svg', w: 34, h: 16 },
      large: { src: 'img/saturn-large.svg', w: 204, h: 84 },
    },
    mars: {
      small: { src: 'img/mars-small.svg', w: 16, h: 16 },
      large: { src: 'img/mars-large.svg', w: 112, h: 112 },
    },
    uranus: {
      small: { src: 'img/uranus-small.svg', w: 16, h: 16 },
      large: { src: 'img/uranus-large.svg', w: 132, h: 132 },
    },
    neptune: {
      small: { src: 'img/neptune-small.svg', w: 16, h: 16 },
      large: { src: 'img/neptune-large.svg', w: 132, h: 132 },
    },
    io: {
      small: { src: 'img/io-small.svg', w: 16, h: 16 },
      large: { src: 'img/io-large.svg', w: 124, h: 124 },
    },
    europa: {
      small: { src: 'img/europa-small.svg', w: 16, h: 16 },
      large: { src: 'img/europa-large.svg', w: 124, h: 124 },
    },
    ganymede: {
      small: { src: 'img/ganymede-small.svg', w: 16, h: 16 },
      large: { src: 'img/ganymede-large.svg', w: 124, h: 124 },
    },
    callisto: {
      small: { src: 'img/callisto-small.svg', w: 16, h: 16 },
      large: { src: 'img/callisto-large.svg', w: 124, h: 124 },
    },
    titan: {
      small: { src: 'img/titan-small.svg', w: 16, h: 16 },
      large: { src: 'img/titan-large.svg', w: 124, h: 124 },
    },
    rhea: {
      small: { src: 'img/rhea-small.svg', w: 16, h: 16 },
      large: { src: 'img/rhea-large.svg', w: 124, h: 124 },
    },
    iapetus: {
      small: { src: 'img/iapetus-small.svg', w: 16, h: 16 },
      large: { src: 'img/iapetus-large.svg', w: 124, h: 124 },
    },
    ceres: {
      small: { src: 'img/ceres-small.svg', w: 18, h: 18 },
      large: { src: 'img/ceres-large.svg', w: 126, h: 126 },
    },
    vesta: {
      small: { src: 'img/vesta-small.svg', w: 18, h: 18 },
      large: { src: 'img/vesta-large.svg', w: 126, h: 121 },
    },
    pallas: {
      small: { src: 'img/pallas-small.svg', w: 19, h: 16 },
      large: { src: 'img/pallas-large.svg', w: 131, h: 108 },
    },
  };

  // Body equatorial diameters (km); Saturn includes its rings.
  const BODY_DIAM_KM = {
    mercury: 4879,
    venus: 12104,
    mars: 6779,
    jupiter: 139822,
    saturn: 270000,
    uranus: 50724,
    neptune: 49244,
    moon: 3474,
  };

  // Bare-disk diameters (km) for angular size; Saturn's is twice the IAU equatorial
  // radius, where BODY_DIAM_KM includes the rings.
  const BODY_DISK_DIAM_KM = {
    mercury: 4879,
    venus: 12104,
    mars: 6779,
    jupiter: 139822,
    saturn: 120536,
    uranus: 50724,
    neptune: 49244,
    moon: 3474,
  };

  // Major-moon diameters (km), for sizing moon disks by real angular extent.
  const MOON_DIAM_KM = {
    io: 3643,
    europa: 3122,
    ganymede: 5268,
    callisto: 4821,
    titan: 5150,
    rhea: 1527,
    iapetus: 1469,
  };

  const EARTH_R_KM = 6371.0;
  const AU_KM = 149597870.7;

  function footprintKmFromDist(diamKm, distAU) {
    const angDiam = diamKm / (distAU * AU_KM);
    return EARTH_R_KM * angDiam;
  }

  function bodyFootprintKm(body, bodyId, date) {
    const t = Astronomy.MakeTime(date);
    const v = Astronomy.GeoVector(body, t, true);
    const distAU = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
    return footprintKmFromDist(BODY_DIAM_KM[bodyId] || 1, distAU);
  }

  function bodyAngularDiamArcsec(body, bodyId, date) {
    try {
      const t = Astronomy.MakeTime(date);
      const v = Astronomy.GeoVector(body, t, true);
      const distAU = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
      const diamKm = BODY_DISK_DIAM_KM[bodyId];
      if (!diamKm || !distAU) return NaN;
      return (diamKm / (distAU * AU_KM)) * 206265;
    } catch (_) {
      return NaN;
    }
  }

  // Browsers rasterize an SVG <image> at its display size, so large disks at high zoom
  // overrun GPU memory. Render at most CAP px and CSS-scale the disk up to its visual size.
  const DISK_RASTER_CAP_PX = 512;

  function diskRenderSize(fpPx) {
    return Math.min(fpPx, DISK_RASTER_CAP_PX);
  }

  // Scales content built at renderW×renderH up to visualW×visualH; transform-origin 0 0
  // keeps the visual center on the divIcon's iconAnchor.
  function scaleDiskWrap(innerHtml, renderW, renderH, visualW, visualH) {
    if (visualW <= renderW + 0.5 && visualH <= renderH + 0.5) return innerHtml;
    const k = visualW / renderW;
    return (
      '<div style="width:' +
      renderW +
      'px;height:' +
      renderH +
      'px;transform:scale(' +
      k.toFixed(4) +
      ');transform-origin:0 0">' +
      innerHtml +
      '</div>'
    );
  }

  // Build engraving SVG icon(s) with LOD crossfade between small and large.
  // Returns { html, width, height } suitable for diskHtml in placeWrappedLumBody.
  function buildEngravingIconLOD(planetId, fpPx, diskAlpha) {
    const e = ENGRAVING[planetId];
    const lodMix = Lum.smoothstep(14, 22, fpPx); // 0 = small only, 1 = large only

    const dom = lodMix > 0.5 ? e.large : e.small;
    const domAspect = dom.w / dom.h;
    const visualW = Math.max(6, Math.round(domAspect >= 1 ? fpPx : fpPx * domAspect));
    const visualH = Math.max(6, Math.round(domAspect >= 1 ? fpPx / domAspect : fpPx));

    // The larger edge is capped at DISK_RASTER_CAP_PX; scaleDiskWrap restores the visual size.
    const k = Math.max(visualW, visualH) > DISK_RASTER_CAP_PX ? Math.max(visualW, visualH) / DISK_RASTER_CAP_PX : 1;
    const renderW = Math.max(6, Math.round(visualW / k));
    const renderH = Math.max(6, Math.round(visualH / k));

    function makeImg(variant, opacity) {
      const aspect = variant.w / variant.h;
      let w, h;
      if (aspect >= 1) {
        w = renderW;
        h = Math.max(6, Math.round(renderW / aspect));
      } else {
        h = renderH;
        w = Math.max(6, Math.round(renderH * aspect));
      }
      return (
        '<img src="' +
        variant.src +
        '" width="' +
        w +
        '" height="' +
        h +
        '" style="display:block;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);opacity:' +
        opacity.toFixed(3) +
        '">'
      );
    }

    let parts = [];
    parts.push('<div style="position:relative;width:' + renderW + 'px;height:' + renderH + 'px">');

    // The opacity ramp runs twice as fast so grid lines behind the disc do not bleed through.
    const dAEff = Math.min(1, diskAlpha * 2);
    if (lodMix < 0.99) parts.push(makeImg(e.small, dAEff * (1 - lodMix)));
    if (lodMix > 0.01) parts.push(makeImg(e.large, dAEff * lodMix));

    parts.push('</div>');
    const html = scaleDiskWrap(parts.join(''), renderW, renderH, visualW, visualH);
    return { html: html, width: visualW, height: visualH };
  }

  // Phased disk for the square-aspect planets; the small/large LOD textures crossfade as
  // the lit-region image. Saturn is NOT routed here (rings, non-square asset).
  function buildPhasedEngravingIcon(planetId, fpPx, diskAlpha, i, chi) {
    const e = ENGRAVING[planetId];
    const lodMix = Lum.smoothstep(14, 22, fpPx);

    const visualSz = Math.max(6, Math.round(fpPx));
    const renderSz = Math.max(6, Math.round(diskRenderSize(fpPx)));
    const R = renderSz / 2;

    function makeSvg(variant, opacity) {
      const svg = buildPhasedDiskSVG(R, i, chi, {
        litImageHref: variant.src,
        darkColor: '#0a0c10',
      });
      return (
        '<div style="position:absolute;left:50%;top:50%;width:' +
        renderSz +
        'px;height:' +
        renderSz +
        'px;transform:translate(-50%,-50%);opacity:' +
        opacity.toFixed(3) +
        '">' +
        svg +
        '</div>'
      );
    }

    const parts = [];
    parts.push('<div style="position:relative;width:' + renderSz + 'px;height:' + renderSz + 'px">');

    // The opacity ramp runs twice as fast so grid lines behind the disc do not bleed through.
    const dAEff = Math.min(1, diskAlpha * 2);
    if (lodMix < 0.99) parts.push(makeSvg(e.small, dAEff * (1 - lodMix)));
    if (lodMix > 0.01) parts.push(makeSvg(e.large, dAEff * lodMix));
    parts.push('</div>');
    const html = scaleDiskWrap(parts.join(''), renderSz, renderSz, visualSz, visualSz);
    return { html: html, width: visualSz, height: visualSz };
  }

  // ---- Body Configs ----

  const _t =
    typeof I18n !== 'undefined'
      ? I18n.t.bind(I18n)
      : function (k) {
          return k;
        };

  // ` data-gloss="…"` attribute for a term label (shared themed glossary tooltip).
  const _glossAttr =
    typeof I18n !== 'undefined'
      ? I18n.glossAttr.bind(I18n)
      : function () {
          return '';
        };

  const MOON_CORE_COLOR = '#e0dde6'; // cool silver (oklch ~0.92 0.012 250)
  const MOON_GLOW_COLOR = '#9fb4c4'; // cool silver-blue

  const CONFIGS = [
    {
      body: Astronomy.Body.Moon,
      id: 'moon',
      get name() {
        return _t('planet.moon');
      },
      symbol: '☾',
      color: '#94a3b8',
      labelColor: '#cbd5e1',
    },
    {
      body: Astronomy.Body.Mercury,
      id: 'mercury',
      get name() {
        return _t('planet.mercury');
      },
      symbol: '☿',
      color: '#a8a29e',
      labelColor: '#d6d3d1',
    },
    {
      body: Astronomy.Body.Venus,
      id: 'venus',
      get name() {
        return _t('planet.venus');
      },
      symbol: '♀',
      color: '#f59e0b',
      labelColor: '#fde68a',
    },
    {
      body: Astronomy.Body.Mars,
      id: 'mars',
      get name() {
        return _t('planet.mars');
      },
      symbol: '♂',
      color: '#ef4444',
      labelColor: '#fecaca',
    },
    {
      body: Astronomy.Body.Jupiter,
      id: 'jupiter',
      get name() {
        return _t('planet.jupiter');
      },
      symbol: '♃',
      color: '#f97316',
      labelColor: '#fed7aa',
    },
    {
      body: Astronomy.Body.Saturn,
      id: 'saturn',
      get name() {
        return _t('planet.saturn');
      },
      symbol: '♄',
      color: '#eab308',
      labelColor: '#fef08a',
    },
    {
      body: Astronomy.Body.Uranus,
      id: 'uranus',
      get name() {
        return _t('planet.uranus');
      },
      symbol: '⛢',
      color: '#9fc9dc',
      labelColor: '#bfd7e2',
    },
    {
      body: Astronomy.Body.Neptune,
      id: 'neptune',
      get name() {
        return _t('planet.neptune');
      },
      symbol: '♆',
      color: '#6ea0d8',
      labelColor: '#9eb6e0',
    },
  ];

  // ---- Phased Disks ----

  // Position angle of point 2 from point 1, radians from north through east.
  function positionAngle(ra1, dec1, ra2, dec2) {
    const dRA = ra2 - ra1;
    const sinPA = Math.cos(dec2) * Math.sin(dRA);
    const cosPA = Math.sin(dec2) * Math.cos(dec1) - Math.cos(dec2) * Math.sin(dec1) * Math.cos(dRA);
    return Math.atan2(sinPA, cosPA);
  }

  // Outline of the lit part of a disc of radius R at phase angle i, its lit limb at (R, 0). The
  // second arc runs (0,R)→(0,−R); sweep=1 bulges left (gibbous, lit > 50%) and sweep=0 bulges right
  // (crescent, lit < 50%). At b = 0 (quarter) it is a vertical line.
  function litPathOf(R, i) {
    const b = R * Math.cos(i);
    const r = R.toFixed(2);
    const top = (-R).toFixed(2);
    const sweep = b >= 0 ? 1 : 0;
    return `M0,${top} A${r},${r} 0 0 1 0,${r} A${Math.abs(b).toFixed(2)},${r} 0 0 ${sweep} 0,${top} Z`;
  }

  // Suffix that keeps SVG clipPath ids unique.
  let _iconId = 0;

  // The caller floors fpPx at moonMinDiskPx, so the small tier is never reached.
  function moonSvgSrc(fpPx) {
    return Lum.smoothstep(80, 160, fpPx) > 0.5 ? 'img/moon-xlarge.svg' : 'img/moon-large.svg';
  }

  // R: disk radius (px); i: phase angle (rad, 0 = full, π = new); chi: bright-limb position
  // angle (rad, north through east). opts.baseImageHref is the Moon texture under a dark
  // overlay (earthshine); opts.litImageHref is a planet texture clipped to the lit region.
  const _phaseCache = new Map();
  const _PHASE_CACHE_LIMIT = 256;

  function buildPhasedDiskSVG(R, i, chi, opts) {
    const baseHref = opts.baseImageHref || '';
    const litHref = opts.litImageHref || '';
    const litColor = opts.litColor || '#e0dde6';
    const darkColor = opts.darkColor || '#0e1014';
    const darkOverlayAlpha = opts.darkOverlayAlpha != null ? opts.darkOverlayAlpha : 0.75;

    // texRotDeg (lunar north-pole position angle) rotates the surface texture; only the
    // terminator follows chi, else the texture would spin once per synodic month.
    // shadow: EclipseGlyph.lunarShadowAt geometry for the red umbra/penumbra bite.
    const texRotDeg = opts.texRotDeg || 0;
    const shadow = opts.shadow || null;

    const mode = baseHref ? 'B' : litHref ? 'L' : 'C';
    const shSig = shadow
      ? shadow.sep.toFixed(5) +
        ',' +
        shadow.pa.toFixed(3) +
        ',' +
        shadow.rho_umbra.toFixed(5) +
        ',' +
        shadow.rho_penum.toFixed(5)
      : '';
    const cacheKey =
      mode +
      '|' +
      R +
      '|' +
      (baseHref || litHref) +
      '|' +
      i.toFixed(2) +
      '|' +
      chi.toFixed(2) +
      '|' +
      texRotDeg.toFixed(1) +
      '|' +
      shSig +
      '|' +
      litColor +
      '|' +
      darkColor +
      '|' +
      darkOverlayAlpha.toFixed(2);
    const hit = _phaseCache.get(cacheKey);
    if (hit) return hit;

    const sz = 2 * R;

    // The unrotated lit limb sits at (R, 0); rotating by χ − π/2 puts it at (R·sin χ, −R·cos χ).
    const degLit = (chi - Math.PI / 2) * DEG;

    const litPath = litPathOf(R, i);

    const id = 'ph' + ++_iconId;
    const minXY = -R;
    const imgAttrs =
      'x="' +
      minXY.toFixed(2) +
      '" y="' +
      minXY.toFixed(2) +
      '" width="' +
      sz +
      '" height="' +
      sz +
      '" preserveAspectRatio="none"';

    const parts = [];
    parts.push(
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        sz +
        '" height="' +
        sz +
        '" viewBox="' +
        minXY +
        ' ' +
        minXY +
        ' ' +
        sz +
        ' ' +
        sz +
        '">'
    );

    if (mode === 'B') {
      // The clip path carries its own rotate(degLit) in root user space, so the terminator
      // ignores texRotDeg.
      const texT = ' transform="rotate(' + texRotDeg.toFixed(2) + ')"';
      parts.push(
        '<defs><clipPath id="' +
          id +
          '"><path d="' +
          litPath +
          '" transform="rotate(' +
          degLit.toFixed(2) +
          ')"/></clipPath></defs>'
      );
      parts.push('<image href="' + baseHref + '" ' + imgAttrs + texT + '/>');
      parts.push(
        '<circle cx="0" cy="0" r="' +
          R.toFixed(2) +
          '" fill="' +
          darkColor +
          '" opacity="' +
          darkOverlayAlpha.toFixed(3) +
          '"/>'
      );
      parts.push('<g clip-path="url(#' + id + ')"><image href="' + baseHref + '" ' + imgAttrs + texT + '/></g>');

      // Earth-shadow bite in the screen-north frame, clipped to the moon disk.
      if (shadow && shadow.penumbralMag > 0) {
        const sd = shadow.sd_primary;
        const amp = (R * shadow.sep) / sd;
        const bdx = (-amp * Math.sin(shadow.pa)).toFixed(2);
        const bdy = (-amp * Math.cos(shadow.pa)).toFixed(2);
        const bite = [];
        if (shadow.penumbralMag > 0) {
          const rp = ((R * shadow.rho_penum) / sd).toFixed(2);
          bite.push(
            '<circle cx="' + bdx + '" cy="' + bdy + '" r="' + rp + '" fill="var(--ecl-penumbra)" opacity="0.4"/>'
          );
        }
        if (shadow.umbralMag > 0) {
          const ru = ((R * shadow.rho_umbra) / sd).toFixed(2);
          bite.push('<circle cx="' + bdx + '" cy="' + bdy + '" r="' + ru + '" fill="var(--ecl-umbra)" opacity="0.8"/>');
        }
        const dskId = 'dsk' + _iconId;
        parts.push(
          '<defs><clipPath id="' + dskId + '"><circle cx="0" cy="0" r="' + R.toFixed(2) + '"/></clipPath></defs>'
        );
        parts.push('<g clip-path="url(#' + dskId + ')">' + bite.join('') + '</g>');
      }
    } else if (mode === 'L') {
      parts.push('<defs><clipPath id="' + id + '"><path d="' + litPath + '"/></clipPath></defs>');
      parts.push('<g transform="rotate(' + degLit.toFixed(2) + ')">');
      parts.push('<circle cx="0" cy="0" r="' + R.toFixed(2) + '" fill="' + darkColor + '"/>');
      parts.push('<image href="' + litHref + '" ' + imgAttrs + ' clip-path="url(#' + id + ')"/>');
      parts.push('</g>');
    } else {
      parts.push('<defs><clipPath id="' + id + '"><path d="' + litPath + '"/></clipPath></defs>');
      parts.push('<g transform="rotate(' + degLit.toFixed(2) + ')">');
      parts.push('<circle cx="0" cy="0" r="' + R.toFixed(2) + '" fill="' + darkColor + '"/>');
      parts.push('<path d="' + litPath + '" fill="' + litColor + '"/>');
      parts.push('</g>');
    }

    parts.push('</svg>');
    const svg = parts.join('');

    if (_phaseCache.size >= _PHASE_CACHE_LIMIT) {
      // FIFO eviction: a Map iterates in insertion order.
      const firstKey = _phaseCache.keys().next().value;
      if (firstKey !== undefined) _phaseCache.delete(firstKey);
    }
    _phaseCache.set(cacheKey, svg);
    return svg;
  }

  function buildMoonDiskHtml(illum, paDeg, fpPx, diskAlpha, northPADeg, shadow) {
    const visualSz = Math.max(4, Math.round(fpPx));
    const renderSz = Math.max(4, Math.round(diskRenderSize(fpPx)));
    const R = renderSz / 2;
    const i = rad(illum.phase_angle);
    const chi = rad(paDeg);

    const svg = buildPhasedDiskSVG(R, i, chi, {
      baseImageHref: moonSvgSrc(fpPx),
      darkColor: '#0e1014',
      darkOverlayAlpha: 0.75,
      texRotDeg: northPADeg || 0,
      shadow: shadow || null,
    });

    // The opacity ramp runs twice as fast so grid lines behind the disc do not bleed through.
    const wrapperOpacity = Math.min(1, diskAlpha * 2);
    const clipped =
      '<div style="width:' +
      renderSz +
      'px;height:' +
      renderSz +
      'px;border-radius:50%;overflow:hidden;opacity:' +
      wrapperOpacity.toFixed(3) +
      '">' +
      svg +
      '</div>';
    const html = scaleDiskWrap(clipped, renderSz, renderSz, visualSz, visualSz);
    return { html: html, size: visualSz };
  }

  // Saturn's ringed asset is width-fit, so at event-icon size its disc is far smaller than
  // the other planets'. The render is oversized by SAT_ICON_DISC_BOOST and tilted by
  // SAT_ICON_TILT_DEG so the ring runs diagonally and clears the adjacent slot.
  const SAT_ICON_DISC_BOOST = 1.8;
  const SAT_ICON_TILT_DEG = 40;

  // Asteroid event icons are flat engraving disks (phase ≤ 6°) at 0.8× the slot size.
  const AST_ICON_SCALE = 0.8;

  // The outer span holds a slot-sized layout footprint so the flex row is not
  // shoved by the oversized art; the inner span overflows and rotates about the
  // disc centre, which sits at the box centre of the LOD render.
  function buildSaturnEventIcon(sizePx) {
    const art = buildEngravingIconLOD('saturn', Math.round(sizePx * SAT_ICON_DISC_BOOST), 1).html;
    return (
      '<span class="pev-saturn-icon" style="position:relative;display:inline-block;vertical-align:middle;overflow:visible;width:' +
      sizePx +
      'px;height:' +
      sizePx +
      'px"><span style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) rotate(-' +
      SAT_ICON_TILT_DEG +
      'deg)">' +
      art +
      '</span></span>'
    );
  }

  function buildAsteroidEventIcon(bodyId, sizePx) {
    const fpPx = Math.round(sizePx * AST_ICON_SCALE);
    const { html, width, height } = buildEngravingIconLOD(bodyId, fpPx, 1);
    return (
      '<span style="display:inline-flex;align-items:center;justify-content:center;width:' +
      sizePx +
      'px;height:' +
      sizePx +
      'px">' +
      html +
      '</span>'
    );
  }

  // Fixed-size phased disk for sidebar cards: the map markers' phase math without the LOD
  // crossfade. Saturn skips the terminator (its phase is imperceptible from Earth).
  function buildEventDiskIcon(bodyId, date, sizePx) {
    // Asteroids are not AE Body constants; they use a flat engraving icon.
    if (ENGRAVING[bodyId] && !CONFIGS.find((c) => c.id === bodyId)) return buildAsteroidEventIcon(bodyId, sizePx);
    const cfg = CONFIGS.find((c) => c.id === bodyId);
    if (!cfg) return '';
    const bodyPos = bodyPosition(date, cfg.body);
    const sunPos = bodyPosition(date, Astronomy.Body.Sun);
    const illum = Astronomy.Illumination(cfg.body, date);
    if (bodyId === 'moon') {
      const paDeg = deg(positionAngle(bodyPos.alpha, bodyPos.delta, sunPos.alpha, sunPos.delta));
      return buildMoonDiskHtml(illum, paDeg, sizePx, 1, 0, null).html;
    }
    if (bodyId === 'saturn') return buildSaturnEventIcon(sizePx);
    const i = rad(illum.phase_angle);
    const chi = positionAngle(bodyPos.alpha, bodyPos.delta, sunPos.alpha, sunPos.delta);
    return buildPhasedEngravingIcon(bodyId, sizePx, 1, i, chi).html;
  }

  // The lit part of a plain Moon disc of radius R as the sky shows it, north up and east at the
  // left: its outline and the angle to turn it by. The Moon on the map has east at the right.
  function moonLitShape(date, R) {
    const moon = bodyPosition(date, Astronomy.Body.Moon);
    const sun = bodyPosition(date, Astronomy.Body.Sun);
    const i = rad(Astronomy.Illumination(Astronomy.Body.Moon, date).phase_angle);
    return { d: litPathOf(R, i), turn: -90 - deg(positionAngle(moon.alpha, moon.delta, sun.alpha, sun.delta)) };
  }

  // The Moon as it looks at this moment: phase, tilt and any eclipse shadow.
  function buildLiveMoonDisk(date, illum, sunPos, fpPx, diskAlpha) {
    const moon = Astronomy.Body.Moon;
    const bodyPos = bodyPosition(date, moon);
    const pa = deg(positionAngle(bodyPos.alpha, bodyPos.delta, sunPos.alpha, sunPos.delta));

    // Lunar north-pole position angle; RotationAxis.ra is in sidereal hours.
    let northPADeg = 0;
    try {
      const ax = Astronomy.RotationAxis(moon, Astronomy.MakeTime(date));
      northPADeg = deg(positionAngle(bodyPos.alpha, bodyPos.delta, rad(ax.ra * 15), rad(ax.dec)));
    } catch (_) {
      /* keep texture upright if axis unavailable */
    }

    const shadow =
      typeof EclipseGlyph !== 'undefined' && EclipseGlyph.lunarShadowAt ? EclipseGlyph.lunarShadowAt(date) : null;
    return buildMoonDiskHtml(illum, pa, fpPx, diskAlpha, northPADeg, shadow);
  }

  // Least diameter of the engraved icons on the globe. Saturn's art is as wide as its rings.
  const GLOBE_ICON_PX = 18;
  const GLOBE_SATURN_PX = 32;
  const GLOBE_MOON_PX = 32;

  // The two pictures the globe view shows of the Moon or a planet, or null for any other body.
  // icon: engraved disk for the sub-point. sky: magnitude, name and optional disk of the body seen
  // in space, which depend on neither the zoom nor the daylight veil.
  function globeArt(id, date, zoom, lat) {
    const cfg = CONFIGS.find((c) => c.id === id);
    if (!cfg) return null;
    const illum = Astronomy.Illumination(cfg.body, date);
    const sunPos = bodyPosition(date, Astronomy.Body.Sun);
    const fpPx = Lum.footprintPx(zoom, bodyFootprintKm(cfg.body, id, date), lat);
    if (id === 'moon') {
      return {
        icon: buildLiveMoonDisk(date, illum, sunPos, Math.max(GLOBE_MOON_PX, fpPx), 1),
        sky: { mag: illum.mag, name: null, disk: buildLiveMoonDisk(date, illum, sunPos, GLOBE_MOON_PX, 1) },
      };
    }
    const sky = { mag: illum.mag, name: cfg.name, disk: null };
    if (id === 'saturn') return { icon: buildEngravingIconLOD(id, Math.max(GLOBE_SATURN_PX, fpPx), 1), sky };
    const p = bodyPosition(date, cfg.body);
    const chi = positionAngle(p.alpha, p.delta, sunPos.alpha, sunPos.delta);
    const icon = buildPhasedEngravingIcon(id, Math.max(GLOBE_ICON_PX, fpPx), 1, rad(illum.phase_angle), chi);
    return { icon, sky };
  }

  // ---- Body Markers ----

  function placeLumBody(lat, lng, mag, bodyColor, glowColor, zoom, group, tooltipText, onClick, diskHtml) {
    const scale = Lum.zoomScale(zoom);
    const sp = Lum.spriteRadii(mag, scale);
    const hasGlow = sp.glow > sp.core;

    const glowSpec =
      hasGlow || sp.glare > 0
        ? {
            coreR: sp.core,
            glowR: sp.glow,
            glareR: sp.glare,
            coreCol: bodyColor,
            tint: glowColor,
            alpha: 1,
          }
        : null;

    const coreOpts = {
      radius: sp.core,
      fillColor: bodyColor,
      fillOpacity: Lum.coreOpacity(sp.lnB),
      stroke: hasGlow,
      color: 'rgba(0,0,0,0.25)',
      weight: hasGlow ? 0.8 : 0,
      opacity: hasGlow ? 1 : 0,
      interactive: true,
    };

    placeWrappedLumBody(lat, lng, coreOpts, glowSpec, diskHtml, group, tooltipText, onClick);
  }

  let _onBodyClick = null;
  let _onBodyContextMenu = null;

  function init(map, date, onBodyClick, onBodyContextMenu) {
    _onBodyClick = onBodyClick || null;
    _onBodyContextMenu = onBodyContextMenu || null;
    const sunPos = bodyPosition(date, Astronomy.Body.Sun);
    const zoom = map.getZoom();

    return CONFIGS.map((cfg) => {
      const sp = bodySubPoint(date, cfg.body);
      const entry = {
        config: cfg,
        markerLayer: null,
        contourLayer: null,
        markerGroup: null,
        linesGroup: null,
        labelsGroup: null,
      };
      const onClick = _onBodyClick ? (ev) => _onBodyClick(entry, ev) : null;
      const onContextMenu = _onBodyContextMenu ? (ev) => _onBodyContextMenu(entry, ev) : null;

      const markerGroup = L.layerGroup();
      placeBodyMarker(cfg, date, sunPos, sp, zoom, markerGroup, onClick, onContextMenu);
      const markerLayer = L.layerGroup([markerGroup]);

      // Visibility-range overlay: 0° altitude boundary lines plus a low-alpha fill.
      const linesGroup = L.layerGroup();
      const labelsGroup = L.layerGroup(); // kept for entry-shape compatibility
      const fillGroup = L.layerGroup();

      const mag = (function () {
        try {
          return Astronomy.Illumination(cfg.body, date).mag;
        } catch (_) {
          return 0;
        }
      })();

      // Planets use a fixed fillOpacity; the Moon keeps its magnitude-derived alpha.
      const _visOpts = cfg.id === 'moon' ? undefined : { fillOpacity: 0.04 };
      drawVisibilityRange(antiBodySubPoint(date, cfg.body), cfg, mag, linesGroup, fillGroup, _visOpts);
      const contourLayer = L.layerGroup([linesGroup, fillGroup, labelsGroup]);

      entry.markerLayer = markerLayer;
      entry.contourLayer = contourLayer;
      entry.markerGroup = markerGroup;
      entry.linesGroup = linesGroup;
      entry.labelsGroup = labelsGroup;
      entry.fillGroup = fillGroup;
      return entry;
    });
  }

  // Day mode desaturates halos toward white so they do not stack as warm blobs on the
  // bright veil.
  let _dayModeActive = false;
  function setDayMode(active) {
    _dayModeActive = !!active;
  }

  // Day-mode tint for a Lum.colorForBody pair: the halo desaturates far more than the
  // core, which keeps the body disk recognizable.
  function _dayTinted(colors) {
    if (!_dayModeActive) return colors;
    return {
      core: Lum.desaturateForDay(colors.core, 0.25),
      halo: Lum.desaturateForDay(colors.halo, 0.7),
      disk: colors.disk,
    };
  }

  function placeBodyMarker(cfg, date, sunPos, sp, zoom, group, onClick, onContextMenu) {
    const illum = Astronomy.Illumination(cfg.body, date);
    const mag = illum.mag;

    // The Moon is never labeled here; planets use a zoom-dependent magnitude cutoff.
    let _magCutoff = zoom <= 3 ? 2.0 : zoom <= 5 ? 3.0 : zoom <= 6 ? 4.5 : zoom <= 7 ? 5.5 : 7.0;

    // Day mode lowers the planet-label cutoff by 1 mag so dim planets in daylight go unlabeled.
    if (_dayModeActive && cfg.id !== 'moon') _magCutoff -= 1.0;
    const bodyLabel = cfg.id === 'moon' ? null : mag <= _magCutoff ? cfg.name : null;

    // Non-Moon planets fade with the Sun's altitude at their sub-point (smoothstep over
    // −18°..0°). dayFade runs from 1 at night down to 0.6 in full day.
    let dayFade = 1.0;
    if (_dayModeActive && cfg.id !== 'moon') {
      const bp = bodyPosition(date, cfg.body);
      const sunAlt = sunAltAtSubpoint(date, bp.alpha, bp.delta);
      const s = _dayStrengthFromSunAlt(sunAlt);
      dayFade = 1 - 0.4 * s;
    }

    const fpKm = bodyFootprintKm(cfg.body, cfg.id, date);
    const fpPx = Lum.footprintPx(zoom, fpKm, sp.lat);

    const bodyPane = 'body-' + cfg.id;

    if (cfg.id === 'moon') {
      // Stellarium-style display floor (Lum.params.moonMinDiskPx): at low zoom the
      // natural-size Moon is too small to show a phased disk.
      const floor = (Lum.params && Lum.params.moonMinDiskPx) || 32;
      const fpPxEff = Math.max(fpPx, floor);
      const dA = Lum.smoothstep(6, 40, fpPxEff);
      let diskHtml = null;
      if (dA > 0.01) diskHtml = buildLiveMoonDisk(date, illum, sunPos, fpPxEff, dA);
      const glowRetire = 1 - 0.7 * dA;
      const scale = Lum.zoomScale(zoom);
      const sr = Lum.spriteRadii(mag, scale);

      // Apparent magnitude drives the halo strength, so the halo follows lunar phase.
      const colors = _dayTinted(Lum.colorForBody('Moon', scale, mag));
      const hasGlow = sr.glow > sr.core;

      const glowSpec =
        hasGlow || sr.glare > 0
          ? {
              coreR: sr.core,
              glowR: sr.glow,
              glareR: sr.glare,
              coreCol: colors.core,
              tint: colors.halo,
              alpha: glowRetire,
            }
          : null;

      const coreOpts = {
        pane: bodyPane,
        radius: sr.core,
        fillColor: colors.core,
        fillOpacity: Lum.coreOpacity(sr.lnB) * (1 - dA),
        stroke: false,
        interactive: true,
      };
      placeWrappedLumBody(
        sp.lat,
        sp.lng,
        coreOpts,
        glowSpec,
        diskHtml,
        group,
        cfg.name,
        onClick,
        onContextMenu,
        bodyLabel,
        cfg.id,
        sp.distAU
      );
    } else if (ENGRAVING[cfg.id]) {
      const scale = Lum.zoomScale(zoom);
      const sr = Lum.spriteRadii(mag, scale);

      // The disk is revealed by its size relative to the glow, not absolute px; the glow
      // and core dot retire by the same ramp.
      const reveal = Lum.diskGlowReveal(fpPx, sr.glow);
      const glowRetire = (1 - reveal) * dayFade;

      const bodyName = cfg.id.charAt(0).toUpperCase() + cfg.id.slice(1);

      // Apparent magnitude sets the halo and core colour and strength.
      const colors = _dayTinted(Lum.colorForBody(bodyName, scale, mag));
      const hasGlow = sr.glow > sr.core;

      const glowSpec =
        hasGlow || sr.glare > 0
          ? {
              coreR: sr.core,
              glowR: sr.glow,
              glareR: sr.glare,
              coreCol: colors.core,
              tint: colors.halo,
              alpha: glowRetire,
            }
          : null;

      const coreOpts = {
        pane: bodyPane,
        radius: sr.core,
        fillColor: colors.core,
        fillOpacity: Lum.coreOpacity(sr.lnB) * (1 - reveal) * dayFade,
        stroke: false,
        interactive: true,
      };

      let diskHtml = null;
      if (fpPx >= 3) {
        // The helpers multiply disk opacity by dAEff, so reveal * dayFade carries both fades.
        const dAEff = reveal * dayFade;
        if (cfg.id === 'saturn') {
          // Saturn keeps the flat engraving (rings, non-square asset); its phase is imperceptible.
          diskHtml = buildEngravingIconLOD(cfg.id, fpPx, dAEff);
        } else {
          const bodyPos = bodyPosition(date, cfg.body);
          const i = rad(illum.phase_angle);
          const chi = positionAngle(bodyPos.alpha, bodyPos.delta, sunPos.alpha, sunPos.delta);
          diskHtml = buildPhasedEngravingIcon(cfg.id, fpPx, dAEff, i, chi);
        }
      }

      placeWrappedLumBody(
        sp.lat,
        sp.lng,
        coreOpts,
        glowSpec,
        diskHtml,
        group,
        cfg.name,
        onClick,
        onContextMenu,
        bodyLabel,
        cfg.id,
        sp.distAU
      );
    } else {
      // Bodies without an ENGRAVING entry render as glow and core only, with no disk.
      const scale = Lum.zoomScale(zoom);
      const sr = Lum.spriteRadii(mag, scale);
      const bodyName = cfg.id.charAt(0).toUpperCase() + cfg.id.slice(1);

      // Apparent magnitude keeps dim bodies' hue instead of clipping to white.
      const colors = _dayTinted(Lum.colorForBody(bodyName, scale, mag));
      const hasGlow = sr.glow > sr.core;

      const glowSpec =
        hasGlow || sr.glare > 0
          ? {
              coreR: sr.core,
              glowR: sr.glow,
              glareR: sr.glare,
              coreCol: colors.core,
              tint: colors.halo,
              alpha: dayFade,
            }
          : null;

      const coreOpts = {
        pane: bodyPane,
        radius: sr.core,
        fillColor: colors.core,
        fillOpacity: Lum.coreOpacity(sr.lnB) * dayFade,
        stroke: false,
        interactive: true,
      };

      placeWrappedLumBody(
        sp.lat,
        sp.lng,
        coreOpts,
        glowSpec,
        null,
        group,
        cfg.name,
        onClick,
        onContextMenu,
        bodyLabel,
        cfg.id,
        sp.distAU
      );
    }
  }

  // ---- Planetary Moons ----

  // A moon's geocentric vector is Jupiter's EQJ vector plus astronomy-engine's jovicentric
  // EQJ vector. Magnitude is Stellarium's V(1,0) + 5·log10(r·Δ); the phase term is omitted
  // (the Galilean phase angle stays below 12°, under 0.1 mag).
  const JUPITER_MOONS = [
    {
      id: 'io',
      key: 'io',
      get name() {
        return _t('planet.io');
      },
      v10: -1.68,
    },
    {
      id: 'europa',
      key: 'europa',
      get name() {
        return _t('planet.europa');
      },
      v10: -1.41,
    },
    {
      id: 'ganymede',
      key: 'ganymede',
      get name() {
        return _t('planet.ganymede');
      },
      v10: -2.09,
    },
    {
      id: 'callisto',
      key: 'callisto',
      get name() {
        return _t('planet.callisto');
      },
      v10: -1.05,
    },
  ];

  const _JMOON_BY_ID = Object.fromEntries(JUPITER_MOONS.map((m) => [m.id, m]));

  // Below this zoom the moons' sub-points collapse onto Jupiter's disk; the dots fade in
  // over the next two levels.
  const Z_JMOON_ON = 9;

  let _jmoonParent = null;
  let _jmoonGroups = null;

  // Saturn's six moons brighter than mag 12; positions come from js/saturn-moons.js (TASS 1.7).
  // v10: Stellarium ssystem_major.ini absolute magnitudes.
  const SATURN_MOONS = [
    {
      id: 'enceladus',
      key: 'enceladus',
      get name() {
        return _t('planet.enceladus');
      },
      v10: 2.1,
    },
    {
      id: 'tethys',
      key: 'tethys',
      get name() {
        return _t('planet.tethys');
      },
      v10: 0.6,
    },
    {
      id: 'dione',
      key: 'dione',
      get name() {
        return _t('planet.dione');
      },
      v10: 0.8,
    },
    {
      id: 'rhea',
      key: 'rhea',
      get name() {
        return _t('planet.rhea');
      },
      v10: 0.1,
    },
    {
      id: 'titan',
      key: 'titan',
      get name() {
        return _t('planet.titan');
      },
      v10: -1.28,
    },
    {
      id: 'iapetus',
      key: 'iapetus',
      get name() {
        return _t('planet.iapetus');
      },
      v10: 1.5,
    },
  ];

  const _SMOON_BY_ID = Object.fromEntries(SATURN_MOONS.map((m) => [m.id, m]));

  const Z_SMOON_ON = 9;

  let _smoonParent = null;
  let _smoonGroups = null;

  // Start loading the TASS 1.7 table; saturnMoonGeo returns null until it lands.
  if (typeof SaturnMoons !== 'undefined') SaturnMoons.init();

  // Sub-point of a geocentric EQJ vector for a planetary moon, plus its distAU (Δ).
  function vecSubPoint(date, vec) {
    return _eqjVecToSubPoint(date, vec);
  }

  // Shared by the renderer, info card, and lookups. "along" is the moon's signed depth along
  // the Earth→Jupiter line (positive = beyond Jupiter's centre); "perp" is its miss distance
  // (AU) from that line. Together they decide whether Jupiter's disk hides the moon.
  function jupiterMoonGeo(date, key, ctx) {
    ctx = ctx || jupiterMoonGeoCtx(date);
    const jv = ctx.jv;
    const jm = ctx.jmAll[key];
    const vec = { x: jv.x + jm.x, y: jv.y + jm.y, z: jv.z + jm.z };
    const sp = vecSubPoint(date, vec);
    const { ra, dec } = _vecRaDec(vec);

    const along = (jm.x * jv.x + jm.y * jv.y + jm.z * jv.z) / ctx.dJup;
    const perp = Math.hypot(
      jm.x - (along * jv.x) / ctx.dJup,
      jm.y - (along * jv.y) / ctx.dJup,
      jm.z - (along * jv.z) / ctx.dJup
    );
    return { vec, sp, ra, dec, rHelio: ctx.rHelio, along, perp };
  }

  // J2000 RA/Dec of an EQJ vector, degrees.
  function _vecRaDec(vec) {
    return {
      ra: ((deg(Math.atan2(vec.y, vec.x)) % 360) + 360) % 360,
      dec: deg(Math.asin(vec.z / Math.hypot(vec.x, vec.y, vec.z))),
    };
  }

  // When the light arriving at time t left a body `distAU` away.
  function _emissionTime(t, distAU) {
    return t.AddDays(-distAU / Astronomy.C_AUDAY);
  }

  // The moon-independent half of jupiterMoonGeo, built once per updateMarkers and shared
  // by all four moons. GeoVector is already light-time corrected; JupiterMoons is not.
  function jupiterMoonGeoCtx(date) {
    const t = Astronomy.MakeTime(date);
    const jv = Astronomy.GeoVector(Astronomy.Body.Jupiter, t, true);
    const hv = Astronomy.HelioVector(Astronomy.Body.Jupiter, t);
    const dJup = Math.hypot(jv.x, jv.y, jv.z);
    return {
      jv,
      jmAll: Astronomy.JupiterMoons(_emissionTime(t, dJup)),
      rHelio: Math.hypot(hv.x, hv.y, hv.z),
      dJup,
    };
  }

  // Saturn counterpart of jupiterMoonGeo. SaturnMoons.state() returns Saturncentric
  // ecliptic-J2000 vectors (AU), rotated ECL→EQJ before summing with GeoVector(Saturn).
  // Returns null until the TASS table has loaded.
  function saturnMoonGeo(date, key, ctx) {
    ctx = ctx || saturnMoonGeoCtx(date);
    const stAll = ctx.stAll;
    if (!stAll || !stAll[key]) return null;
    const ecl = stAll[key];
    const sm = Astronomy.RotateVector(ctx.rotEclEqj, new Astronomy.Vector(ecl.x, ecl.y, ecl.z, ctx.t));
    const sv = ctx.sv;
    const vec = { x: sv.x + sm.x, y: sv.y + sm.y, z: sv.z + sm.z };
    const sp = vecSubPoint(date, vec);
    const { ra, dec } = _vecRaDec(vec);

    const along = (sm.x * sv.x + sm.y * sv.y + sm.z * sv.z) / ctx.dSat;
    const perp = Math.hypot(
      sm.x - (along * sv.x) / ctx.dSat,
      sm.y - (along * sv.y) / ctx.dSat,
      sm.z - (along * sv.z) / ctx.dSat
    );
    return { vec, sp, ra, dec, rHelio: ctx.rHelio, along, perp };
  }

  // The moon-independent half of saturnMoonGeo: the TASS state table at the light's emission
  // time, Saturn's geo/helio vectors, and the constant ECL→EQJ rotation.
  function saturnMoonGeoCtx(date) {
    const t = Astronomy.MakeTime(date);
    const sv = Astronomy.GeoVector(Astronomy.Body.Saturn, t, true);
    const dSat = Math.hypot(sv.x, sv.y, sv.z);
    const stAll = typeof SaturnMoons !== 'undefined' ? SaturnMoons.state(_emissionTime(t, dSat)) : null;
    const hv = Astronomy.HelioVector(Astronomy.Body.Saturn, t);
    return {
      t,
      stAll,
      sv,
      rotEclEqj: Astronomy.Rotation_ECL_EQJ(),
      rHelio: Math.hypot(hv.x, hv.y, hv.z),
      dSat,
    };
  }

  function placeJupiterMoons(map, date, zoom, entries) {
    if (!_jmoonParent) {
      _jmoonParent = L.layerGroup();
      _jmoonGroups = {};
      for (const m of JUPITER_MOONS) {
        const g = L.layerGroup();
        _jmoonGroups[m.id] = g;
        _jmoonParent.addLayer(g);
      }
      _jmoonParent.addTo(map);
    }

    // Moons render only with Jupiter's marker layer on and zoom ≥ Z_JMOON_ON.
    const jup = entries && entries.find((e) => e.config.id === 'jupiter');
    const show = zoom >= Z_JMOON_ON && jup && map.hasLayer(jup.markerLayer);
    if (!show) {
      for (const m of JUPITER_MOONS) _jmoonGroups[m.id].clearLayers();
      return;
    }

    const scale = Lum.zoomScale(zoom);
    const fade = Lum.smoothstep(Z_JMOON_ON, Z_JMOON_ON + 2, zoom);

    // Jupiter's equatorial radius in AU: a far-side moon whose miss distance falls inside
    // it is hidden. Oblateness is ignored.
    const rJupAU = BODY_DIAM_KM.jupiter / 2 / AU_KM;

    const jctx = jupiterMoonGeoCtx(date);
    for (const m of JUPITER_MOONS) {
      const g = jupiterMoonGeo(date, m.key, jctx);
      const sp = g.sp;

      // Drop the whole moon when Jupiter's disk covers it (far side, inside the silhouette).
      // Near-side transits keep rendering. Occlusion by the Sun and inner planets is left to
      // z-order: body-jmoons sits below their zone.
      if (g.along > 0 && g.perp < rJupAU) {
        _jmoonGroups[m.id].clearLayers();
        continue;
      }

      const mag = m.v10 + 5 * Math.log10(g.rHelio * sp.distAU);
      const sr = Lum.spriteRadii(mag, scale);
      const bodyName = m.id.charAt(0).toUpperCase() + m.id.slice(1);
      const colors = _dayTinted(Lum.colorForBody(bodyName, scale, mag));
      const hasGlow = sr.glow > sr.core;

      // Disk size follows the planets' footprint chain (real angular diameter), so each moon
      // stays smaller than Jupiter. The reveal keeps a bright glow-point until the disk grows
      // to the glow's scale.
      const fpKm = footprintKmFromDist(MOON_DIAM_KM[m.id], sp.distAU);
      const fpPx = Lum.footprintPx(zoom, fpKm, sp.lat);
      const reveal = Lum.diskGlowReveal(fpPx, sr.glow);

      const glowSpec =
        hasGlow || sr.glare > 0
          ? {
              coreR: sr.core,
              glowR: sr.glow,
              glareR: sr.glare,
              coreCol: colors.core,
              tint: colors.halo,
              alpha: fade * (1 - reveal),
            }
          : null;

      const coreOpts = {
        pane: 'body-jmoons',
        radius: sr.core,
        fillColor: colors.core,
        fillOpacity: Lum.coreOpacity(sr.lnB) * fade * (1 - reveal),
        stroke: false,
        interactive: true,
      };

      // The moon id stands in for a body config; a moon has no contour layer.
      const onClick = _onBodyClick ? (ev) => _onBodyClick({ config: { id: m.id }, contourLayer: null }, ev) : null;

      // Labels wait until the dots are mostly faded in, so four names do not crowd Jupiter.
      const label = fade > 0.5 ? m.name : null;

      const diskHtml = fpPx >= 3 && reveal > 0.01 ? buildEngravingIconLOD(m.id, fpPx, fade * reveal) : null;

      placeWrappedLumBody(
        sp.lat,
        sp.lng,
        coreOpts,
        glowSpec,
        diskHtml,
        _jmoonGroups[m.id],
        m.name,
        onClick,
        null,
        label,
        m.id,
        sp.distAU
      );
    }
  }

  function placeSaturnMoons(map, date, zoom, entries) {
    if (!_smoonParent) {
      _smoonParent = L.layerGroup();
      _smoonGroups = {};
      for (const m of SATURN_MOONS) {
        const g = L.layerGroup();
        _smoonGroups[m.id] = g;
        _smoonParent.addLayer(g);
      }
      _smoonParent.addTo(map);
    }

    // Same gating as the Galilean moons, keyed to Saturn's marker layer and Z_SMOON_ON.
    const sat = entries && entries.find((e) => e.config.id === 'saturn');
    const show = zoom >= Z_SMOON_ON && sat && map.hasLayer(sat.markerLayer);
    if (!show) {
      for (const m of SATURN_MOONS) _smoonGroups[m.id].clearLayers();
      return;
    }

    const scale = Lum.zoomScale(zoom);
    const fade = Lum.smoothstep(Z_SMOON_ON, Z_SMOON_ON + 2, zoom);

    // Saturn's ring-inclusive radius is the occulter: a far-side moon whose miss distance
    // falls inside it is hidden, which gives a coarse ring occlusion.
    const rSatAU = BODY_DIAM_KM.saturn / 2 / AU_KM;

    const sctx = saturnMoonGeoCtx(date);
    for (const m of SATURN_MOONS) {
      const g = saturnMoonGeo(date, m.key, sctx);

      // Null until the TASS table loads.
      if (!g) {
        _smoonGroups[m.id].clearLayers();
        continue;
      }
      const sp = g.sp;

      // Same far-side cull as the Galileans; body-smoons sits below the Sun/inner-planet zone.
      if (g.along > 0 && g.perp < rSatAU) {
        _smoonGroups[m.id].clearLayers();
        continue;
      }

      const mag = m.v10 + 5 * Math.log10(g.rHelio * sp.distAU);
      const sr = Lum.spriteRadii(mag, scale);
      const bodyName = m.id.charAt(0).toUpperCase() + m.id.slice(1);
      const colors = _dayTinted(Lum.colorForBody(bodyName, scale, mag));
      const hasGlow = sr.glow > sr.core;

      // Same footprint chain as the planets. Only Titan, Rhea, and Iapetus have engraving
      // icons; the other moons get fpPx≈0 and reveal≈0, so their glow and core are unchanged.
      const fpKm = footprintKmFromDist(MOON_DIAM_KM[m.id] || 1, sp.distAU);
      const fpPx = Lum.footprintPx(zoom, fpKm, sp.lat);
      const reveal = Lum.diskGlowReveal(fpPx, sr.glow);

      const glowSpec =
        hasGlow || sr.glare > 0
          ? {
              coreR: sr.core,
              glowR: sr.glow,
              glareR: sr.glare,
              coreCol: colors.core,
              tint: colors.halo,
              alpha: fade * (1 - reveal),
            }
          : null;

      const coreOpts = {
        pane: 'body-smoons',
        radius: sr.core,
        fillColor: colors.core,
        fillOpacity: Lum.coreOpacity(sr.lnB) * fade * (1 - reveal),
        stroke: false,
        interactive: true,
      };

      const onClick = _onBodyClick ? (ev) => _onBodyClick({ config: { id: m.id }, contourLayer: null }, ev) : null;
      const label = fade > 0.5 ? m.name : null;

      const diskHtml =
        ENGRAVING[m.id] && fpPx >= 3 && reveal > 0.01 ? buildEngravingIconLOD(m.id, fpPx, fade * reveal) : null;

      placeWrappedLumBody(
        sp.lat,
        sp.lng,
        coreOpts,
        glowSpec,
        diskHtml,
        _smoonGroups[m.id],
        m.name,
        onClick,
        null,
        label,
        m.id,
        sp.distAU
      );
    }
  }

  // ---- Refresh on Time and Zoom ----

  function updateContours(map, entries, date) {
    for (const e of entries) {
      if (!map.hasLayer(e.contourLayer)) continue;

      // drawVisibilityRange moves the paths it already put in linesGroup and fillGroup.
      e.labelsGroup.clearLayers();
      const mag = (function () {
        try {
          return Astronomy.Illumination(e.config.body, date).mag;
        } catch (_) {
          return 0;
        }
      })();

      // Planets use a fixed fillOpacity; the Moon keeps its magnitude-derived alpha.
      const _visOpts = e.config.id === 'moon' ? undefined : { fillOpacity: 0.04 };
      drawVisibilityRange(antiBodySubPoint(date, e.config.body), e.config, mag, e.linesGroup, e.fillGroup, _visOpts);
    }
  }

  function updateMarkers(map, entries, date) {
    const sunPos = bodyPosition(date, Astronomy.Body.Sun);
    const zoom = map.getZoom();

    // Clear every canvas body except the Sun first; anything not re-added below (hidden
    // bodies, culled moons) must not linger on the shared canvas.
    if (typeof bodyCanvasBeginPass === 'function') bodyCanvasBeginPass();

    for (const e of entries) {
      if (!map.hasLayer(e.markerLayer)) continue;
      const sp = bodySubPoint(date, e.config.body);
      const onClick = _onBodyClick ? (ev) => _onBodyClick(e, ev) : null;
      const onContextMenu = _onBodyContextMenu ? (ev) => _onBodyContextMenu(e, ev) : null;
      placeBodyMarker(e.config, date, sunPos, sp, zoom, e.markerGroup, onClick, onContextMenu);
    }

    placeJupiterMoons(map, date, zoom, entries);
    placeSaturnMoons(map, date, zoom, entries);
  }

  function updateMarkerSizes(map, entries) {
    // Sizes depend on zoom through the luminosity model, so rebuild fully.
    const date = typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date();
    updateMarkers(map, entries, date);
  }

  // ---- Search and Info Cards ----

  const _BODY_BY_ID = {
    sun: Astronomy.Body.Sun,
    moon: Astronomy.Body.Moon,
    mercury: Astronomy.Body.Mercury,
    venus: Astronomy.Body.Venus,
    mars: Astronomy.Body.Mars,
    jupiter: Astronomy.Body.Jupiter,
    saturn: Astronomy.Body.Saturn,
    uranus: Astronomy.Body.Uranus,
    neptune: Astronomy.Body.Neptune,
  };

  const _SYM_BY_ID = {
    sun: '☉',
    moon: '☾',
    mercury: '☿',
    venus: '♀',
    mars: '♂',
    jupiter: '♃',
    saturn: '♄',
    uranus: '⛢',
    neptune: '♆',
  };

  function getSearchLatLng(id, date) {
    // A "comet:"-prefixed id carries the bare designation for Comet.subPointById.
    if (typeof id === 'string' && id.slice(0, 6) === 'comet:' && typeof Comet !== 'undefined' && Comet.subPointById) {
      const cp = Comet.subPointById(id.slice(6), date);
      return cp ? { lat: cp.lat, lng: GeoUtils.normLng(cp.lng) } : null;
    }

    if (typeof Asteroids !== 'undefined') {
      const ast = Asteroids.subPointById(id, date);
      if (ast) return { lat: ast.lat, lng: GeoUtils.normLng(ast.lng) };
    }
    if (_JMOON_BY_ID[id]) {
      const sp = jupiterMoonGeo(date, _JMOON_BY_ID[id].key).sp;
      return { lat: sp.lat, lng: GeoUtils.normLng(sp.lng) };
    }
    if (_SMOON_BY_ID[id]) {
      const g = saturnMoonGeo(date, _SMOON_BY_ID[id].key);
      return g ? { lat: g.sp.lat, lng: GeoUtils.normLng(g.sp.lng) } : null;
    }
    const body = _BODY_BY_ID[id];
    if (!body) return null;
    const sp = bodySubPoint(date, body);
    return { lat: sp.lat, lng: GeoUtils.normLng(sp.lng) };
  }

  // Geocentric J2000 RA/Dec in degrees for the Sun, Moon, planets, and their moons.
  function getBodyRaDec(id, date) {
    if (_JMOON_BY_ID[id]) {
      const g = jupiterMoonGeo(date, _JMOON_BY_ID[id].key);
      return { ra: g.ra, dec: g.dec };
    }
    if (_SMOON_BY_ID[id]) {
      const g = saturnMoonGeo(date, _SMOON_BY_ID[id].key);
      return g ? { ra: g.ra, dec: g.dec } : null;
    }
    const body = _BODY_BY_ID[id];
    if (!body) return null;
    try {
      const bp = bodyPosition(date, body);
      const ra = ((deg(bp.alpha) % 360) + 360) % 360;
      return { ra, dec: deg(bp.delta) };
    } catch (e) {
      return null;
    }
  }

  // Roster of planetary moon ids for the celestial search index.
  function getMoonIds() {
    return [...JUPITER_MOONS, ...SATURN_MOONS].map((m) => m.id);
  }

  let _searchPopup = null;
  let _searchPopupBuilder = null;
  let _searchPopupId = null;

  // Moons are not Astronomy.Body values, so they cannot use the planet card; RA/Dec, Δ, and
  // magnitude come from jupiterMoonGeo.
  function _buildJupiterMoonInfoHTML(id, date) {
    const m = _JMOON_BY_ID[id];
    const g = jupiterMoonGeo(date, m.key);
    const raDeg = g.ra;
    const decDeg = g.dec;
    const mag = m.v10 + 5 * Math.log10(g.rHelio * g.sp.distAU);

    const magRow =
      '<div class="info-row"><span class="label"' +
      _glossAttr('magnitude') +
      '>' +
      _t('star.magnitude') +
      '</span><span class="value">' +
      mag.toFixed(2) +
      '</span></div>';
    const distRow =
      '<div class="info-row"><span class="label"' +
      _glossAttr('distance') +
      '>' +
      _t('star.distance') +
      '</span><span class="value">' +
      g.sp.distAU.toFixed(3) +
      ' AU</span></div>';
    const _moonDiamKm = MOON_DIAM_KM[m.id];
    const diamRow = _moonDiamKm
      ? '<div class="info-row"><span class="label"' +
        _glossAttr('apparent_diameter') +
        '>' +
        _t('sky.angular_diam') +
        '</span><span class="value">' +
        ((_moonDiamKm / (g.sp.distAU * AU_KM)) * 206265).toFixed(2) +
        '″</span></div>'
      : '';
    const parentRow =
      '<div class="info-row"><span class="label">' +
      _t('sky.parent_body') +
      '</span><span class="value">' +
      _SYM_BY_ID.jupiter +
      ' ' +
      _t('planet.jupiter') +
      '</span></div>';

    const skyInfo = GeoUtils.buildSkyInfoHTML(raDeg, decDeg, date, _t);
    return (
      '<div class="star-panel">' +
      '<h2 class="star-name">' +
      _t('planet.' + id) +
      '</h2>' +
      '<div class="star-scroll">' +
      '<div class="info-block">' +
      '<div class="info-block-title">' +
      _t('sky.object_data') +
      '</div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('ra') +
      '>' +
      _t('star.ra') +
      '</span><span class="value">' +
      GeoUtils.fmtRA(raDeg) +
      '</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('dec') +
      '>' +
      _t('star.dec') +
      '</span><span class="value">' +
      GeoUtils.fmtDec(decDeg) +
      '</span></div>' +
      magRow +
      distRow +
      diamRow +
      parentRow +
      '</div>' +
      skyInfo +
      '</div>' +
      GeoUtils.cardCredits([{ name: 'Astronomy Engine', url: 'https://github.com/cosinekitty/astronomy' }]) +
      '</div>'
    );
  }

  // Saturn-moon card, parallel to the Galilean one; its credit names TASS 1.7.
  function _buildSaturnMoonInfoHTML(id, date) {
    const m = _SMOON_BY_ID[id];
    const g = saturnMoonGeo(date, m.key);
    if (!g) return '<div class="star-panel"></div>';
    const raDeg = g.ra;
    const decDeg = g.dec;
    const mag = m.v10 + 5 * Math.log10(g.rHelio * g.sp.distAU);

    const magRow =
      '<div class="info-row"><span class="label"' +
      _glossAttr('magnitude') +
      '>' +
      _t('star.magnitude') +
      '</span><span class="value">' +
      mag.toFixed(2) +
      '</span></div>';
    const distRow =
      '<div class="info-row"><span class="label"' +
      _glossAttr('distance') +
      '>' +
      _t('star.distance') +
      '</span><span class="value">' +
      g.sp.distAU.toFixed(3) +
      ' AU</span></div>';
    const _smoonDiamKm = MOON_DIAM_KM[m.id];
    const diamRow = _smoonDiamKm
      ? '<div class="info-row"><span class="label"' +
        _glossAttr('apparent_diameter') +
        '>' +
        _t('sky.angular_diam') +
        '</span><span class="value">' +
        ((_smoonDiamKm / (g.sp.distAU * AU_KM)) * 206265).toFixed(2) +
        '″</span></div>'
      : '';
    const parentRow =
      '<div class="info-row"><span class="label">' +
      _t('sky.parent_body') +
      '</span><span class="value">' +
      _SYM_BY_ID.saturn +
      ' ' +
      _t('planet.saturn') +
      '</span></div>';

    const skyInfo = GeoUtils.buildSkyInfoHTML(raDeg, decDeg, date, _t);
    return (
      '<div class="star-panel">' +
      '<h2 class="star-name">' +
      _t('planet.' + id) +
      '</h2>' +
      '<div class="star-scroll">' +
      '<div class="info-block">' +
      '<div class="info-block-title">' +
      _t('sky.object_data') +
      '</div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('ra') +
      '>' +
      _t('star.ra') +
      '</span><span class="value">' +
      GeoUtils.fmtRA(raDeg) +
      '</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('dec') +
      '>' +
      _t('star.dec') +
      '</span><span class="value">' +
      GeoUtils.fmtDec(decDeg) +
      '</span></div>' +
      magRow +
      distRow +
      diamRow +
      parentRow +
      '</div>' +
      skyInfo +
      '</div>' +
      GeoUtils.cardCredits([{ name: 'TASS 1.7 (Vienne & Duriez 1995)', url: 'https://www.imcce.fr/' }]) +
      '</div>'
    );
  }

  function _buildSearchPopupHTML(id, date) {
    if (_JMOON_BY_ID[id]) return _buildJupiterMoonInfoHTML(id, date);
    if (_SMOON_BY_ID[id]) return _buildSaturnMoonInfoHTML(id, date);
    const body = _BODY_BY_ID[id];
    const bp = bodyPosition(date, body);
    const raDeg = ((deg(bp.alpha) % 360) + 360) % 360;
    const decDeg = deg(bp.delta);

    let magRow = '',
      diamRow = '',
      phaseRow = '',
      illumRow = '',
      libRow = '',
      distRow = '';
    let elonRow = '',
      elatRow = '';
    let spectralRow = '',
      tempRow = '';
    let absMagRow = '';

    try {
      const ill = Astronomy.Illumination(body, date);
      if (ill && Number.isFinite(ill.mag)) {
        const magVal = id === 'sun' ? '−26.74' : ill.mag.toFixed(2);
        magRow =
          '<div class="info-row"><span class="label"' +
          _glossAttr('magnitude') +
          '>' +
          _t('star.magnitude') +
          '</span><span class="value">' +
          magVal +
          '</span></div>';
      }
      if (ill && id !== 'sun' && Number.isFinite(ill.phase_angle)) {
        let phaseVal = ill.phase_angle.toFixed(1) + '°';
        if (id === 'moon') {
          try {
            const slug = 'moonphase.' + moonPhaseAt(date).key;
            phaseVal += ' (<span' + _glossAttr(slug) + '>' + _t(slug) + '</span>)';
          } catch (_) {}
        }
        phaseRow =
          '<div class="info-row"><span class="label"' +
          _glossAttr('phase_angle') +
          '>' +
          _t('sky.phase_angle') +
          '</span><span class="value">' +
          phaseVal +
          '</span></div>';
      }
      if (ill && id !== 'sun' && Number.isFinite(ill.phase_fraction)) {
        illumRow =
          '<div class="info-row"><span class="label"' +
          _glossAttr('illumination') +
          '>' +
          _t('sky.illumination') +
          '</span><span class="value">' +
          (ill.phase_fraction * 100).toFixed(1) +
          '%</span></div>';
      }
      if (id === 'moon') {
        try {
          const lib = Astronomy.Libration(date);
          const ns = lib.elat >= 0 ? 'N' : 'S';
          const ew = lib.elon >= 0 ? 'E' : 'W';
          libRow =
            '<div class="info-row"><span class="label"' +
            _glossAttr('libration') +
            '>' +
            _t('sky.libration') +
            '</span><span class="value">' +
            Math.abs(lib.elat).toFixed(1) +
            '°' +
            ns +
            ' ' +
            Math.abs(lib.elon).toFixed(1) +
            '°' +
            ew +
            '</span></div>';
        } catch (_) {}
      }
    } catch (_) {}

    try {
      const t = Astronomy.MakeTime(date);
      const v = Astronomy.GeoVector(body, t, true);
      const distAU = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
      if (id === 'moon') {
        const distKm = distAU * 149597870.7;
        distRow =
          '<div class="info-row"><span class="label"' +
          _glossAttr('distance') +
          '>' +
          _t('star.distance') +
          '</span><span class="value">' +
          Math.round(distKm).toLocaleString('en-US') +
          ' km</span></div>';
      } else if (id === 'sun') {
        distRow =
          '<div class="info-row"><span class="label"' +
          _glossAttr('distance') +
          '>' +
          _t('star.distance') +
          '</span><span class="value">' +
          distAU.toFixed(3) +
          ' AU</span></div>';

        // The Sun's V-band absolute magnitude is a constant +4.83, shown as a yardstick for
        // the −26.74 apparent value.
        absMagRow =
          '<div class="info-row"><span class="label"' +
          _glossAttr('absolute_magnitude') +
          '>' +
          _t('star.absolute_magnitude') +
          '</span><span class="value">+4.83</span></div>';
      } else {
        distRow =
          '<div class="info-row"><span class="label"' +
          _glossAttr('distance') +
          '>' +
          _t('star.distance') +
          '</span><span class="value">' +
          distAU.toFixed(3) +
          ' AU</span></div>';
      }
      const _SUN_DIAM_KM = 1391400;
      const _diskKm = id === 'sun' ? _SUN_DIAM_KM : BODY_DISK_DIAM_KM[id];
      if (_diskKm) {
        const _arcsec = (_diskKm / (distAU * AU_KM)) * (180 / Math.PI) * 3600;
        const _diamVal = _arcsec >= 60 ? (_arcsec / 60).toFixed(1) + '′' : _arcsec.toFixed(1) + '″';
        diamRow =
          '<div class="info-row"><span class="label"' +
          _glossAttr('apparent_diameter') +
          '>' +
          _t('sky.angular_diam') +
          '</span><span class="value">' +
          _diamVal +
          '</span></div>';
      }
      try {
        const ecl = Astronomy.Ecliptic(v);
        if (ecl && Number.isFinite(ecl.elon) && Number.isFinite(ecl.elat)) {
          elonRow =
            '<div class="info-row"><span class="label"' +
            _glossAttr('ecliptic_lon') +
            '>' +
            _t('sky.ecliptic_lon') +
            '</span><span class="value">' +
            ecl.elon.toFixed(2) +
            '°</span></div>';
          elatRow =
            '<div class="info-row"><span class="label"' +
            _glossAttr('ecliptic_lat') +
            '>' +
            _t('sky.ecliptic_lat') +
            '</span><span class="value">' +
            ecl.elat.toFixed(2) +
            '°</span></div>';
        }
      } catch (_) {}
    } catch (_) {}

    if (id === 'sun') {
      spectralRow =
        '<div class="info-row"><span class="label"' +
        _glossAttr('spectral_type') +
        '>' +
        _t('star.spectral_type') +
        '</span><span class="value"' +
        Spectral.tipAttr('G2V') +
        '>G2V</span></div>';
      tempRow =
        '<div class="info-row"><span class="label"' +
        _glossAttr('effective_temp') +
        '>' +
        _t('sky.effective_temp') +
        '</span><span class="value">5778 K</span></div>';
    }

    const skyInfo = GeoUtils.buildSkyInfoHTML(raDeg, decDeg, date, _t, body);
    return (
      '<div class="star-panel">' +
      '<h2 class="star-name">' +
      (_SYM_BY_ID[id] || '') +
      ' ' +
      _t('planet.' + id) +
      '</h2>' +
      '<div class="star-scroll">' +
      '<div class="info-block">' +
      '<div class="info-block-title">' +
      _t('sky.object_data') +
      '</div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('ra') +
      '>' +
      _t('star.ra') +
      '</span><span class="value">' +
      GeoUtils.fmtRA(raDeg) +
      '</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('dec') +
      '>' +
      _t('star.dec') +
      '</span><span class="value">' +
      GeoUtils.fmtDec(decDeg) +
      '</span></div>' +
      elonRow +
      elatRow +
      magRow +
      diamRow +
      spectralRow +
      tempRow +
      phaseRow +
      illumRow +
      libRow +
      distRow +
      absMagRow +
      '</div>' +
      skyInfo +
      '</div>' +
      GeoUtils.cardCredits([{ name: 'Astronomy Engine', url: 'https://github.com/cosinekitty/astronomy' }]) +
      '</div>'
    );
  }

  function showSearchPopup(id, date, latlng, map) {
    if (!_BODY_BY_ID[id] && !_JMOON_BY_ID[id] && !_SMOON_BY_ID[id]) return;
    const m = map;
    if (!m) return;
    _searchPopupId = id;
    _searchPopupBuilder = function () {
      return _buildSearchPopupHTML(id, TimeState.current);
    };
    if (!_searchPopup) {
      _searchPopup = L.popup({
        className: 'sky-star-popup',
        maxWidth: 250,
        offset: [0, -6],
        closeButton: true,
        autoPan: false,
      });
      _searchPopup.on('remove', () => {
        _searchPopupBuilder = null;
        _searchPopupId = null;
      });
      if (typeof I18n !== 'undefined') {
        I18n.subscribe(() => {
          if (_searchPopup && _searchPopupBuilder && _searchPopup.isOpen()) {
            _searchPopup.setContent(_searchPopupBuilder());
          }
        });
      }
      if (typeof TimeState !== 'undefined') {
        TimeState.subscribe(() => {
          if (_searchPopup && _searchPopupBuilder && _searchPopupId && _searchPopup.isOpen()) {
            const newPos = getSearchLatLng(_searchPopupId, TimeState.current);
            if (newPos) _searchPopup.setLatLng(L.latLng(newPos.lat, newPos.lng));
            _searchPopup.setContent(_searchPopupBuilder());
          }
        });
      }
    }
    _searchPopup.setLatLng(latlng).setContent(_searchPopupBuilder()).openOn(m);
  }

  return {
    init,
    updateContours,
    updateMarkers,
    updateMarkerSizes,
    CONFIGS,
    bodySubPoint,
    bodyAngularDiamArcsec,
    buildEventDiskIcon,
    buildEngravingIconLOD,
    moonLitShape,
    globeArt,
    getSearchLatLng,
    getBodyRaDec,
    getMoonIds,
    showSearchPopup,
    setDayMode,
    buildBodyInfoHTML: _buildSearchPopupHTML,
  };
})();

// Global alias of Planets.bodySubPoint.
const bodySubPoint = Planets.bodySubPoint;
