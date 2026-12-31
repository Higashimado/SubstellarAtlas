/**
 * asteroids.js — Numbered main-belt asteroids plotted from Keplerian elements.
 *
 * Brightness follows the IAU two-parameter H–G phase system (Bowell et al. 1989).
 * The roster is the offline asteroid builder's data/asteroids/elements.json (JPL
 * Small-Body Database / MPC elements, H, G); a body appears at the same
 * zoom-adaptive magnitude cutoff as a star of equal brightness.
 */

const Asteroids = (() => {
  const _t =
    typeof I18n !== 'undefined'
      ? I18n.t.bind(I18n)
      : function (k) {
          return k;
        };
  const _glossAttr =
    typeof I18n !== 'undefined'
      ? I18n.glossAttr.bind(I18n)
      : function () {
          return '';
        };
  const DEG = Math.PI / 180;
  const GAUSS_K = 0.01720209895; // Gaussian gravitational constant (rad/day)
  const AU_KM = 149597870.7;
  const COPY_OFFSETS = [-360, 0, 360];

  // Astronomical symbols for asteroids 1–4 (Unicode U+26B3–26B6).
  const SYMBOLS = { 1: '⚳', 2: '⚴', 3: '⚵', 4: '⚶' };

  // Fainter asteroids keep their point but get no standing label (clutter).
  const LABEL_MAG_MAX = 8.5;

  // Engraving disk for Ceres/Vesta/Pallas (num 1, 2, 4), sized from apparent diameter.
  // True disks are sub-pixel, so AST_DISK_MAGNIFY scales them up; keep it below planet disks.
  // The reveal is keyed to the resulting px, not to zoom.
  const EARTH_R_KM = 6371.0;
  const AST_DISK_MAGNIFY = 26;
  const AST_REVEAL_FP_LO = 3; // px: disk begins to fade in
  const AST_REVEAL_FP_HI = 10; // px: dot fully retired, engraving solo

  let _map = null;
  let _layer = null;
  let _asteroids = [];
  let _markers = [];
  let _unsub = false;
  let _loadPromise = null;

  let _popup = null;
  let _popupBuilder = null;
  let _popupAst = null; // asteroid whose popup is open (for time-driven refresh)
  let _popupOffset = 0; // world-wrap copy the popup was opened in (× 360°)

  function jdFromDate(d) {
    return d.getTime() / 86400000 + 2440587.5;
  }

  // Solve Kepler's equation for the eccentric anomaly (Newton–Raphson).
  function solveKepler(M, e, tol) {
    tol = tol || 1e-8;
    let E = M;
    for (let i = 0; i < 50; i++) {
      const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
      E -= dE;
      if (Math.abs(dE) < tol) break;
    }
    return E;
  }

  // Heliocentric ecliptic rectangular coordinates from mean-anomaly elements.
  function asteroidPosition(a, jd) {
    const e = a.e;
    const inc = a.i * DEG;
    const node = a.node * DEG;
    const peri = a.peri * DEG;

    const n = GAUSS_K / (a.a * Math.sqrt(a.a)); // mean motion (rad/day)
    const M = a.ma * DEG + n * (jd - a.epoch);
    const E = solveKepler(((M % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), e);
    const v = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
    const r = a.a * (1 - e * Math.cos(E));

    const cosV = Math.cos(v + peri);
    const sinV = Math.sin(v + peri);
    const cosN = Math.cos(node);
    const sinN = Math.sin(node);
    const cosI = Math.cos(inc);
    const sinI = Math.sin(inc);

    const x = r * (cosN * cosV - sinN * sinV * cosI);
    const y = r * (sinN * cosV + cosN * sinV * cosI);
    const z = r * (sinV * sinI);
    return { x, y, z, r };
  }

  // Earth heliocentric position, equatorial J2000 (Astronomy Engine when present).
  function earthPosition(jd) {
    if (typeof Astronomy !== 'undefined') {
      const time = Astronomy.MakeTime(new Date((jd - 2440587.5) * 86400000));
      const earth = Astronomy.HelioVector('Earth', time);
      return { x: earth.x, y: earth.y, z: earth.z };
    }
    const L = (280.46 + 360.9856474 * (jd - 2451545.0)) * DEG;
    return { x: -Math.cos(L), y: -Math.sin(L), z: 0 };
  }

  // Geocentric equatorial RA/Dec (degrees). The asteroid is ecliptic and `earth` is
  // equatorial: rotate the asteroid into the equatorial frame first, then subtract.
  function toRaDec(hx, hy, hz, earth) {
    const eps = 23.4393 * DEG;
    const axEq = hx;
    const ayEq = hy * Math.cos(eps) - hz * Math.sin(eps);
    const azEq = hy * Math.sin(eps) + hz * Math.cos(eps);
    const gx = axEq - earth.x;
    const gy = ayEq - earth.y;
    const gz = azEq - earth.z;
    const ra = (Math.atan2(gy, gx) / DEG + 360) % 360;
    const dec = Math.atan2(gz, Math.sqrt(gx * gx + gy * gy)) / DEG;
    const dist = Math.sqrt(gx * gx + gy * gy + gz * gz);
    return { ra, dec, dist };
  }

  // IAU H–G apparent visual magnitude; alpha is the Sun–asteroid–Earth angle (radians).
  function apparentMag(a, r, delta, alpha) {
    const t = Math.tan(alpha / 2);
    const phi1 = Math.exp(-3.33 * Math.pow(t, 0.63));
    const phi2 = Math.exp(-1.87 * Math.pow(t, 1.22));
    const G = a.G;
    return a.H + 5 * Math.log10(r * delta) - 2.5 * Math.log10((1 - G) * phi1 + G * phi2);
  }

  // Full state: heliocentric position, RA/Dec, phase angle, magnitude.
  // `earth` is optional so the batch render can compute the Earth vector once.
  function _computeState(a, date, earth) {
    const jd = jdFromDate(date);
    if (!earth) earth = earthPosition(jd);
    const pos = asteroidPosition(a, jd);
    const rd = toRaDec(pos.x, pos.y, pos.z, earth);
    const R = Math.sqrt(earth.x * earth.x + earth.y * earth.y + earth.z * earth.z);

    // Law of cosines on the Sun–asteroid–Earth triangle for the phase angle.
    const cosAlpha = (pos.r * pos.r + rd.dist * rd.dist - R * R) / (2 * pos.r * rd.dist);
    const alpha = Math.acos(Math.max(-1, Math.min(1, cosAlpha)));
    const mag = apparentMag(a, pos.r, rd.dist, alpha);
    return { pos, rd, alpha, mag };
  }

  function _cutoff() {
    if (typeof Sky !== 'undefined' && Sky.starMagCutoff) {
      const c = Sky.starMagCutoff();
      if (Number.isFinite(c)) return c;
    }
    return 11.0;
  }

  function _buildPopupHTML(a, st) {
    const { rd, pos, mag, alpha } = st;
    const sym = SYMBOLS[a.num];
    const locKey = 'asteroid.name.' + a.num;
    const locName = _t(locKey);
    const displayName = locName !== locKey ? locName : a.name;
    const skyInfo = GeoUtils.buildSkyInfoHTML(rd.ra, rd.dec, TimeState.current, _t);
    let diamRow = '';
    if (a.diamKm) {
      const _arcsec = (a.diamKm / (rd.dist * AU_KM)) * 206265;
      diamRow =
        '<div class="info-row"><span class="label"' +
        _glossAttr('apparent_diameter') +
        '>' +
        _t('sky.angular_diam') +
        '</span><span class="value">' +
        _arcsec.toFixed(2) +
        '″</span></div>';
    }
    return (
      '<div class="star-panel">' +
      '<h2 class="star-name">' +
      (sym || '⬡') +
      ' ' +
      displayName +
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
      GeoUtils.fmtRA(rd.ra) +
      '</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('dec') +
      '>' +
      _t('star.dec') +
      '</span><span class="value">' +
      GeoUtils.fmtDec(rd.dec) +
      '</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('magnitude') +
      '>' +
      _t('comet.magnitude') +
      '</span><span class="value">' +
      mag.toFixed(1) +
      '</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('geo_distance') +
      '>' +
      _t('comet.distance') +
      '</span><span class="value">' +
      rd.dist.toFixed(2) +
      ' AU</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('helio_distance') +
      '>' +
      _t('comet.helio_dist') +
      '</span><span class="value">' +
      pos.r.toFixed(2) +
      ' AU</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('phase_angle') +
      '>' +
      _t('sky.phase_angle') +
      '</span><span class="value">' +
      (alpha / DEG).toFixed(1) +
      '°</span></div>' +
      diamRow +
      '</div>' +
      skyInfo +
      '</div>' +
      GeoUtils.cardCredits([
        { name: 'JPL Small-Body Database', url: 'https://ssd.jpl.nasa.gov/' },
        { name: 'MPC', url: 'https://www.minorplanetcenter.net/' },
      ]) +
      '</div>'
    );
  }

  // Radius (px) of the point marker for an apparent magnitude — mirrors the star
  // sprite's core size so an asteroid reads the same as a star of equal mag.
  function _pointRadius(mag) {
    if (typeof Lum !== 'undefined' && Lum.spriteRadii && Lum.zoomScale) {
      const scale = Lum.zoomScale(_map ? _map.getZoom() : 5);
      const sr = Lum.spriteRadii(mag, scale);
      return Math.max(0.8, sr.core);
    }
    return Math.max(0.8, 3.2 - 0.28 * mag);
  }

  // Sub-stellar point {lat,lng} of asteroid `a` at `date` (null if uncomputable).
  function locate(a, date) {
    try {
      const st = _computeState(a, date);
      return GeoUtils.subStellarPoint(st.rd.ra, st.rd.dec, date);
    } catch (e) {
      return null;
    }
  }

  function _openPopup(a, latlng, offset) {
    _popupAst = a;
    _popupOffset = offset;
    _popupBuilder = function () {
      return _buildPopupHTML(a, _computeState(a, TimeState.current));
    };
    if (!_popup) {
      _popup = L.popup({
        className: 'sky-star-popup',
        maxWidth: 250,
        offset: [0, -6],
        closeButton: true,
        autoPan: false,
      });
      _popup.on('remove', () => {
        _popupBuilder = null;
        _popupAst = null;
      });
    }
    _popup.setLatLng(latlng).setContent(_popupBuilder()).openOn(_map);
  }

  function showSearchPopup(a, date, latlng, map) {
    const m = map || _map;
    if (!m) return;
    const ll = L.latLng(latlng);
    const base = locate(a, TimeState.current);
    const offset = base ? Math.round((ll.lng - base.lng) / 360) * 360 : 0;
    _openPopup(a, latlng, offset);
  }

  // The asteroids drawn at `date`, each with what its dot, engraving and name need.
  function _visible(date) {
    const jd = jdFromDate(date);
    const earth = earthPosition(jd);
    const cutoff = _cutoff();
    const zoom = _map.getZoom();
    const out = [];

    for (const a of _asteroids) {
      try {
        const st = _computeState(a, date, earth);
        if (st.mag > cutoff) continue; // fainter than the naked-eye/zoom limit

        const { lat, lng: lon } = GeoUtils.subStellarPoint(st.rd.ra, st.rd.dec, date);

        // Ceres/Vesta/Pallas get a high-zoom engraving icon crossfade.
        const isMain = a.num === 1 || a.num === 2 || a.num === 4;
        const hasEngraving =
          isMain && typeof Planets !== 'undefined' && typeof Planets.buildEngravingIconLOD === 'function';

        // Ground footprint (km) subtended by the disk, then screen px via Lum.footprintPx.
        const fpKm = hasEngraving && a.diamKm ? (EARTH_R_KM * a.diamKm) / (st.rd.dist * AU_KM) : 0;
        const fpPx = fpKm ? Math.round(Lum.footprintPx(zoom, fpKm, lat) * AST_DISK_MAGNIFY) : 0;
        const reveal = fpPx ? Lum.smoothstep(AST_REVEAL_FP_LO, AST_REVEAL_FP_HI, fpPx) : 0;

        // Engraving icon: fades in as the apparent-diameter footprint grows.
        const astId = a.name.toLowerCase();
        const icon = reveal > 0.01 ? Planets.buildEngravingIconLOD(astId, fpPx, reveal) : null;
        const radius = _pointRadius(st.mag);
        out.push({ a, st, isMain, astId, fpPx, reveal, icon, radius, lat, lon });
      } catch (e) {
        /* skip failed propagation */
      }
    }
    return out;
  }

  // Shared by the dot and the engraving marker.
  function _onContextMenu({ st, isMain, astId }, ev) {
    if (window._showBodyContextMenu) {
      // Trajectory is supported for the three main-belt bodies (Ceres/Vesta/Pallas).
      const extraItems = isMain
        ? [
            {
              label: _t('sky.menu.trajectory'),
              onClick: () => {
                if (typeof BodyTrajectory !== 'undefined') BodyTrajectory.toggle(astId);
              },
            },
          ]
        : [];
      window._showBodyContextMenu(
        ev,
        () => {
          if (window.activateCelestialVis) window.activateCelestialVis(st.rd.ra, st.rd.dec);
        },
        extraItems
      );
    } else if (window.activateCelestialVis) {
      window.activateCelestialVis(st.rd.ra, st.rd.dec);
    }
  }

  // The dot and engraving of one asteroid as HTML centred on its point, for the globe.
  function _symbolHtml({ icon, radius, reveal }) {
    const box = (w, h) =>
      'position:absolute;width:' + w + 'px;height:' + h + 'px;left:' + -w / 2 + 'px;top:' + -h / 2 + 'px;';
    const size = (2 * radius).toFixed(1);
    const dot =
      '<div style="' +
      box(+size, +size) +
      'border-radius:50%;background:#d8cfbf;opacity:' +
      (0.95 * (1 - reveal)).toFixed(3) +
      '"></div>';
    return icon ? dot + '<div style="' + box(icon.width, icon.height) + '">' + icon.html + '</div>' : dot;
  }

  // Public: what the globe draws while the layer is on, with the same symbol, name and actions.
  function globeShapes(date) {
    if (!isOn()) return [];
    return _visible(date).map((v) => {
      const { a, st, fpPx, reveal, icon, radius, lat, lon } = v;
      return {
        id: 'asteroid:' + a.num,
        lat,
        lng: lon,
        mag: st.mag,
        color: '#d8cfbf',
        symbol: _symbolHtml(v),
        anchor: [0, 0],
        reach: Math.max(6, icon ? icon.width / 2 : radius),
        label: st.mag <= LABEL_MAG_MAX ? a.name : null,
        labelClass: 'asteroid-label',
        gap: 8 + Math.round(reveal * fpPx * 0.5),
        glow: true,
        onClick: (latlng) => showSearchPopup(a, date, latlng),
        onContextMenu: (ev) => _onContextMenu(v, ev),
      };
    });
  }

  function _render(date) {
    if (!_layer || !_map) return;
    _layer.clearLayers();
    _markers = [];

    for (const v of _visible(date)) {
      const { a, fpPx, reveal, icon, radius, lat, lon } = v;
      const onCtxMenu = (ev) => {
        L.DomEvent.stopPropagation(ev);
        if (ev.originalEvent) ev.originalEvent.preventDefault();
        _onContextMenu(v, ev);
      };

      for (const offset of COPY_OFFSETS) {
        const latlng = [lat, lon + offset];

        // Dot: always rendered but fades out as the engraving icon fades in.
        const dot = L.circleMarker(latlng, {
          pane: 'sky-stars',
          radius,
          color: '#d8cfbf',
          weight: 0,
          fillColor: '#d8cfbf',
          fillOpacity: 0.95 * (1 - reveal),
          interactive: reveal < 0.99,
          bubblingMouseEvents: false,
        });

        dot.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          _openPopup(a, latlng, offset);
        });
        dot.on('contextmenu', onCtxMenu);
        _layer.addLayer(dot);
        _markers.push(dot);

        if (icon) {
          const { html, width, height } = icon;
          const engIcon = L.divIcon({
            className: '',
            html,
            iconSize: [width, height],
            iconAnchor: [Math.round(width / 2), Math.round(height / 2)],
          });
          const engM = L.marker(latlng, {
            icon: engIcon,
            pane: 'sky-stars',
            interactive: true,
            keyboard: false,
            bubblingMouseEvents: false,
          });

          engM.on('click', (ev) => {
            L.DomEvent.stopPropagation(ev);
            _openPopup(a, latlng, offset);
          });
          engM.on('contextmenu', onCtxMenu);
          _layer.addLayer(engM);
          _markers.push(engM);
        }

        if (v.st.mag <= LABEL_MAG_MAX) {
          // Shift label right to clear the engraving icon when fully revealed.
          const labelOffX = -(8 + Math.round(reveal * fpPx * 0.5));
          const lblIcon = L.divIcon({
            className: 'asteroid-label',
            html: a.name,
            iconSize: null,
            iconAnchor: [labelOffX, 5],
          });
          const lblM = L.marker(latlng, {
            icon: lblIcon,
            pane: 'small-body-labels',
            interactive: false,
            keyboard: false,
          });
          _layer.addLayer(lblM);
          _markers.push(lblM);
        }
      }
    }
  }

  function _onTimeChange() {
    if (!_map || !_layer || !_map.hasLayer(_layer)) return;
    _render(TimeState.current);
    if (_popup && _popupBuilder && _popupAst && _map.hasLayer(_popup)) {
      const p = locate(_popupAst, TimeState.current);
      if (p) _popup.setLatLng([p.lat, p.lng + _popupOffset]);
      _popup.setContent(_popupBuilder());
    }
  }

  function _onZoom() {
    // Visibility (and point size) tracks the zoom-adaptive cutoff, so redraw.
    if (_map && _layer && _map.hasLayer(_layer)) _render(TimeState.current);
  }

  async function _loadData() {
    try {
      const resp = await fetch('data/asteroids/elements.json');
      if (!resp.ok) return;
      const data = await resp.json();
      _asteroids = Array.isArray(data) ? data : data.asteroids || [];
    } catch (e) {
      console.warn('[asteroids] load failed', e);
    }
  }

  function _ensureLoaded() {
    if (!_loadPromise) _loadPromise = _loadData();
    return _loadPromise;
  }

  // Sub-stellar point {lat,lng} for the asteroid whose `id` is name.toLowerCase().
  // Returns null if it is not in the loaded roster.
  function subPointById(id, date) {
    const a = _asteroids.find((x) => x.name.toLowerCase() === id);
    if (!a) {
      _ensureLoaded();
      return null;
    }
    return locate(a, date);
  }

  function init(map) {
    _map = map;
    _layer = L.layerGroup();
  }

  async function addTo(map) {
    if (!_layer) init(map);
    _layer.addTo(map);
    if (!_asteroids.length) await _loadData();
    _render(TimeState.current);
    if (!_unsub && typeof TimeState !== 'undefined') {
      _unsub = true;
      TimeState.subscribe(_onTimeChange);
      _map.on('zoomend', _onZoom);
      if (typeof I18n !== 'undefined') {
        I18n.subscribe(() => {
          _render(TimeState.current);
          if (_popup && _popupBuilder && _map && _map.hasLayer(_popup)) {
            _popup.setContent(_popupBuilder());
          }
        });
      }
    }
  }

  function removeFrom(map) {
    if (_layer && map.hasLayer(_layer)) map.removeLayer(_layer);
  }

  function isOn() {
    return _map && _layer && _map.hasLayer(_layer);
  }

  async function toggle(map) {
    if (isOn()) {
      removeFrom(map);
    } else {
      await addTo(map);
    }
  }

  // Instantaneous geocentric equatorial coordinates (degrees), for search.
  function computeRaDec(a, date) {
    try {
      const st = _computeState(a, date);
      return { ra: st.rd.ra, dec: st.rd.dec };
    } catch (e) {
      return null;
    }
  }

  // Whether asteroid `id` paints now: the layer is on and the body clears the
  // same magnitude cutoff _render applies.
  function isDotVisible(id, date) {
    if (!isOn()) return false;
    const a = _asteroids.find((x) => x.name.toLowerCase() === id);
    if (!a) return false;
    try {
      return _computeState(a, date).mag <= _cutoff();
    } catch (e) {
      return false;
    }
  }

  return {
    init,
    addTo,
    removeFrom,
    isOn,
    toggle,
    locate,
    subPointById,
    showSearchPopup,
    computeRaDec,
    isDotVisible,
    globeShapes,
  };
})();
