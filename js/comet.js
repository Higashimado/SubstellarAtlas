/**
 * comet.js — comets from Keplerian orbital elements, drawn with symbol, label and info popup.
 *
 * Solves the orbit (elliptical, or Barker for near-parabolic), converts to geocentric RA/Dec
 * and a sub-stellar map point. Elements come from data/comets/elements.json, produced by an
 * offline generator. Magnitude parameters: `h` is absolute magnitude, `g` the slope factor.
 */

const Comet = (() => {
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
  const DEG = Math.PI / 180;

  // Obliquity of the ecliptic (J2000).
  const OBL = 23.4393 * DEG;
  const AU_KM = 149597870.7;
  const COPY_OFFSETS = [-360, 0, 360];

  // Above this eccentricity an orbit is propagated as a parabola. MUST equal the offline event
  // generator's value.
  const NEAR_PARABOLIC_E = 0.998;

  let _map = null;
  let _layer = null;
  let _comets = [];
  let _markers = [];
  let _unsub = false;
  let _loading = null; // in-flight roster load

  let _popup = null;
  let _popupBuilder = null;
  let _popupComet = null; // comet whose popup is open (for time-driven refresh)
  let _popupOffset = 0; // world-wrap copy the popup was opened in (× 360°)

  function jdFromDate(d) {
    return d.getTime() / 86400000 + 2440587.5;
  }

  // Kepler's equation for eccentric anomaly E (radians), by Newton iteration.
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

  // Barker's equation for near-parabolic orbits: true anomaly v and distance r (AU).
  function solveBarker(q, tp_jd, jd) {
    const k = 0.01720209895; // Gaussian gravitational constant
    const dt = jd - tp_jd;
    const W = (3 * k * dt) / (2 * Math.sqrt(2) * q * Math.sqrt(q));
    const Y = Math.cbrt(W + Math.sqrt(W * W + 1));
    const tanV2 = Y - 1 / Y;
    const v = 2 * Math.atan(tanV2);
    const r = q * (1 + tanV2 * tanV2);
    return { r, v };
  }

  // Orbital elements valid at `jd`. Perturbations change a periodic comet's period, so it lists
  // one set per perihelion passage; the nearest passage applies.
  function elementsAt(c, jd) {
    if (!c.returns) return c;
    let best = c.returns[0];
    for (const r of c.returns) if (Math.abs(r.tp_jd - jd) < Math.abs(best.tp_jd - jd)) best = r;
    return best;
  }

  // Heliocentric ecliptic rectangular coordinates, AU.
  function cometPosition(c, jd) {
    const el = elementsAt(c, jd);
    const e = el.e;
    const q = el.q;
    const i = el.i * DEG;
    const node = el.node * DEG;
    const peri = el.peri * DEG;

    let r, v;
    if (e > NEAR_PARABOLIC_E) {
      const result = solveBarker(q, el.tp_jd, jd);
      r = result.r;
      v = result.v;
    } else {
      const a = q / (1 - e);
      const n = 0.01720209895 / (a * Math.sqrt(a)); // mean motion (rad/day)
      const M = n * (jd - el.tp_jd);
      const E = solveKepler(((M % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), e);
      v = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
      r = a * (1 - e * Math.cos(E));
    }

    const cosV = Math.cos(v + peri);
    const sinV = Math.sin(v + peri);
    const cosN = Math.cos(node);
    const sinN = Math.sin(node);
    const cosI = Math.cos(i);
    const sinI = Math.sin(i);

    const x = r * (cosN * cosV - sinN * sinV * cosI);
    const y = r * (sinN * cosV + cosN * sinV * cosI);
    const z = r * (sinV * sinI);

    return { x, y, z, r };
  }

  // Earth position in heliocentric ecliptic frame (to match cometPosition's frame).
  function earthPosition(jd) {
    if (typeof Astronomy !== 'undefined') {
      const time = Astronomy.MakeTime(new Date((jd - 2440587.5) * 86400000));

      // AE HelioVector returns EQJ (equatorial J2000); rotate to ecliptic so
      // subtraction from cometPosition's ecliptic vector is frame-consistent.
      const earth = Astronomy.HelioVector('Earth', time);
      const ce = Math.cos(OBL),
        se = Math.sin(OBL);
      return { x: earth.x, y: earth.y * ce + earth.z * se, z: -earth.y * se + earth.z * ce };
    }

    // Rough approximation (already in ecliptic plane, z≈0 valid)
    const L = (280.46 + 360.9856474 * (jd - 2451545.0)) * DEG;
    return { x: -Math.cos(L), y: -Math.sin(L), z: 0 };
  }

  // Geocentric equatorial RA/Dec (degrees) and distance (AU) from heliocentric ecliptic.
  function toRaDec(hx, hy, hz, earth) {
    const gx = hx - earth.x;
    const gy = hy - earth.y;
    const gz = hz - earth.z;

    const eps = OBL;
    const eqX = gx;
    const eqY = gy * Math.cos(eps) - gz * Math.sin(eps);
    const eqZ = gy * Math.sin(eps) + gz * Math.cos(eps);

    const ra = (Math.atan2(eqY, eqX) / DEG + 360) % 360;
    const dec = Math.atan2(eqZ, Math.sqrt(eqX * eqX + eqY * eqY)) / DEG;
    const dist = Math.sqrt(gx * gx + gy * gy + gz * gz);

    return { ra, dec, dist };
  }

  // Apparent magnitude: h + 5·log10(Δ) + g·2.5·log10(r), Δ geocentric and r heliocentric AU.
  function apparentMag(c, r, dist) {
    return c.h + 5 * Math.log10(dist) + c.g * 2.5 * Math.log10(r);
  }

  function _computeState(c, date) {
    const jd = jdFromDate(date);
    const earth = earthPosition(jd);
    const pos = cometPosition(c, jd);
    const rd = toRaDec(pos.x, pos.y, pos.z, earth);
    const mag = apparentMag(c, pos.r, rd.dist);
    return { pos, rd, mag };
  }

  // Public: the name shown for a comet, given as a roster record or a `comet:<designation>` id.
  // Discovery surveys name many comets alike, so a shared name carries its designation. `dict` is
  // a ui.json dictionary for a locale other than the current one.
  function displayName(comet, dict) {
    const c = typeof comet === 'string' ? _byId(comet.replace(/^comet:/, '')) : comet;
    if (!c) return null;
    const key = 'comet.name.' + c.designation;
    const own = dict ? dict[key] : _t(key);
    const name = own && own !== key ? own : c.name;
    const shared = _comets.some((x) => x !== c && x.name === c.name && x.designation !== c.designation);
    return shared ? name + ' (' + c.designation + ')' : name;
  }

  function _buildPopupHTML(c, st) {
    const { rd, pos, mag } = st;
    const name = displayName(c);
    const desig =
      c.designation && !name.includes(c.designation) ? '<div class="star-ids">' + c.designation + '</div>' : '';
    const skyInfo = GeoUtils.buildSkyInfoHTML(rd.ra, rd.dec, TimeState.current, _t);
    return (
      '<div class="star-panel">' +
      '<h2 class="star-name">☄︎ ' +
      name +
      '</h2>' +
      desig +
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

  // Public: sub-stellar point {lat,lng} of comet `c` at `date` (null if uncomputable).
  function locate(c, date) {
    try {
      const st = _computeState(c, date);
      return GeoUtils.subStellarPoint(st.rd.ra, st.rd.dec, date);
    } catch (e) {
      return null;
    }
  }

  // Public: open the comet info popup at `latlng` (used by search).
  function showSearchPopup(c, date, latlng, map) {
    const m = map || _map;
    if (!m) return;

    // Recompute state on every call so a later time change refreshes the popup.
    _popupComet = c;
    const ll = L.latLng(latlng);
    const base = locate(c, TimeState.current);
    _popupOffset = base ? Math.round((ll.lng - base.lng) / 360) * 360 : 0;
    _popupBuilder = function () {
      return _buildPopupHTML(c, _computeState(c, TimeState.current));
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
        _popupComet = null;
      });
    }
    _popup.setLatLng(latlng).setContent(_popupBuilder()).openOn(m);
  }

  // Nucleus plus 3-ray fan tail. The nucleus sits at viewBox (3,9), pixel (4,12) once rendered,
  // so iconAnchor MUST be [4,12].
  function _cometSvg(color) {
    var ns = 'http://www.w3.org/2000/svg';
    var sh = 'overflow:visible;filter:drop-shadow(0 0 2px rgba(0,0,0,0.9))';
    return (
      '<svg class="comet-sym" xmlns="' +
      ns +
      '" width="16" height="16" viewBox="0 0 12 12"' +
      ' style="' +
      sh +
      '">' +
      '<path d="M3.586 6.063 6.75 1m-.813 7.414L11 5.25M11 1 5.238 6.762M5 9c0-.552-.224-1.052-.586-1.414A1.999 1.999 0 0 0 1 9a1.999 1.999 0 1 0 4 0z"' +
      ' fill="none" stroke="' +
      color +
      '" stroke-width=".6" stroke-linecap="butt" stroke-linejoin="miter" stroke-miterlimit="5.5"/>' +
      '</svg>'
    );
  }

  // The comets drawn at `date`: each with its sub-point, place in the sky and magnitude.
  function _visible(date) {
    const jd = jdFromDate(date);
    const earth = earthPosition(jd);
    const out = [];
    for (const c of _comets) {
      try {
        const pos = cometPosition(c, jd);
        const rd = toRaDec(pos.x, pos.y, pos.z, earth);
        const mag = apparentMag(c, pos.r, rd.dist);

        if (mag > 12) continue; // too faint

        const { lat, lng: lon } = GeoUtils.subStellarPoint(rd.ra, rd.dec, date);
        const color = mag < 6 ? '#00FF88' : mag < 8 ? '#88DDAA' : '#AABBCC';
        const label = _t('comet.label', { name: displayName(c), mag: mag.toFixed(1) });
        out.push({ c, rd, mag, color, label, lat, lon });
      } catch (e) {
        /* skip failed propagation */
      }
    }
    return out;
  }

  function _onContextMenu(c, rd, ev) {
    // Trajectory ids carry a `comet:` prefix followed by the lowercase designation.
    const trajId = 'comet:' + String(c.designation || c.name).toLowerCase();
    const extra =
      typeof BodyTrajectory !== 'undefined'
        ? [{ label: _t('sky.menu.trajectory'), onClick: () => BodyTrajectory.toggle(trajId) }]
        : undefined;
    if (window._showBodyContextMenu) {
      window._showBodyContextMenu(
        ev,
        () => {
          if (window.activateCelestialVis) window.activateCelestialVis(rd.ra, rd.dec);
        },
        extra
      );
    } else if (window.activateCelestialVis) {
      window.activateCelestialVis(rd.ra, rd.dec);
    }
  }

  // Public: what the globe draws while the layer is on, with the same symbol, name and actions.
  function globeShapes(date) {
    if (!isOn()) return [];
    return _visible(date).map(({ c, rd, mag, color, label, lat, lon }) => ({
      id: 'comet:' + (c.designation || c.name),
      lat,
      lng: lon,
      mag,
      color,
      symbol: _cometSvg(color),
      anchor: [4, 12],
      reach: 9,
      label,
      labelClass: 'comet-label',
      gap: 12,
      glow: true,
      onClick: (latlng) => showSearchPopup(c, date, latlng),
      onContextMenu: (ev) => _onContextMenu(c, rd, ev),
    }));
  }

  function _render(date) {
    if (!_layer || !_map) return;
    _layer.clearLayers();
    _markers = [];

    for (const { c, rd, color, label, lat, lon } of _visible(date)) {
      for (const offset of COPY_OFFSETS) {
        const symIcon = L.divIcon({
          className: 'comet-marker',
          html: _cometSvg(color),
          iconSize: [16, 16],
          iconAnchor: [4, 12],
        });
        const symM = L.marker([lat, lon + offset], {
          icon: symIcon,
          pane: 'sky-stars',
          interactive: true,
          keyboard: false,
          bubblingMouseEvents: false,
        });
        symM.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          showSearchPopup(c, TimeState.current, [lat, lon + offset]);
        });
        symM.on('contextmenu', (ev) => {
          L.DomEvent.stopPropagation(ev);
          if (ev.originalEvent) ev.originalEvent.preventDefault();
          _onContextMenu(c, rd, ev);
        });
        _layer.addLayer(symM);
        _markers.push(symM);

        // Non-interactive label; the class MUST match its entry in js/label-collider.js.
        const lblIcon = L.divIcon({
          className: 'comet-label',
          html: label,
          iconSize: null,
          iconAnchor: [-12, 5],
        });
        const lblM = L.marker([lat, lon + offset], {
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

  function _onTimeChange() {
    if (!_map || !_layer || !_map.hasLayer(_layer)) return;
    _render(TimeState.current);

    // Refresh an open popup and slide it to the comet's new point in the same world copy.
    if (_popup && _popupBuilder && _popupComet && _map.hasLayer(_popup)) {
      const p = locate(_popupComet, TimeState.current);
      if (p) _popup.setLatLng([p.lat, p.lng + _popupOffset]);
      _popup.setContent(_popupBuilder());
    }
  }

  async function _loadData() {
    try {
      const resp = await fetch('data/comets/elements.json');
      if (!resp.ok) return;
      const data = await resp.json();
      _comets = Array.isArray(data) ? data : data.comets || [];
    } catch (e) {
      console.warn('[comet] load failed', e);
    }
  }

  // Public: load the roster once, even while the layer is off, since a trajectory or search may
  // need a sub-point first. Then asks BodyTrajectory to rebuild, as it may have sampled an
  // empty roster.
  function ensureLoaded() {
    if (_comets.length) return Promise.resolve();
    if (!_loading) {
      _loading = _loadData().then(() => {
        if (typeof BodyTrajectory !== 'undefined' && BodyTrajectory.update) BodyTrajectory.update();
      });
    }
    return _loading;
  }

  // Roster record matching a designation or name, case-insensitive.
  function _byId(id) {
    const key = String(id).toLowerCase();
    return _comets.find(
      (x) => (x.designation && x.designation.toLowerCase() === key) || (x.name && x.name.toLowerCase() === key)
    );
  }

  // Public: sub-stellar point {lat,lng} for a comet by id (its designation or name,
  // case-insensitive), used by Planets.getSearchLatLng for trajectory sampling.
  // Returns null (and kicks off a load) when the roster is not yet available.
  function subPointById(id, date) {
    const c = _byId(id);
    if (!c) {
      ensureLoaded();
      return null;
    }
    return locate(c, date);
  }

  function init(map) {
    _map = map;
    _layer = L.layerGroup();
  }

  async function addTo(map) {
    if (!_layer) init(map);
    _layer.addTo(map);
    await ensureLoaded();
    _render(TimeState.current);
    if (!_unsub && typeof TimeState !== 'undefined') {
      _unsub = true;
      TimeState.subscribe(_onTimeChange);
      if (typeof I18n !== 'undefined') {
        I18n.subscribe(() => {
          // The map label carries a translated magnitude, so the markers are rebuilt too.
          if (_map && _map.hasLayer(_layer)) _render(TimeState.current);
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

  // Public: instantaneous geocentric equatorial coordinates (degrees).
  function computeRaDec(c, date) {
    try {
      const st = _computeState(c, date);
      return { ra: st.rd.ra, dec: st.rd.dec };
    } catch (e) {
      return null;
    }
  }

  return {
    init,
    addTo,
    removeFrom,
    isOn,
    toggle,
    locate,
    showSearchPopup,
    computeRaDec,
    elementsAt,
    heliocentric: cometPosition,
    ensureLoaded,
    subPointById,
    displayName,
    globeShapes,
  };
})();
