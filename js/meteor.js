/** meteor.js — Meteor shower radiant markers. */

const Meteor = (() => {
  const _t =
    typeof I18n !== 'undefined'
      ? I18n.t.bind(I18n)
      : function (k) {
          return k;
        };

  // Returns a ` data-gloss="…"` attribute string for a term label.
  const _glossAttr =
    typeof I18n !== 'undefined'
      ? I18n.glossAttr.bind(I18n)
      : function () {
          return '';
        };
  const COPY_OFFSETS = [-360, 0, 360];

  let _map = null;
  let _layer = null;
  let _showers = [];
  let _unsub = false;

  let _popup = null;
  let _popupBuilder = null;
  let _popupShower = null; // shower whose popup is open (for time-driven refresh)
  let _popupOffset = 0; // world-copy longitude offset of the popup, degrees

  // Degrees, equinox J2000.0: the IMO tabulates every shower's solar longitudes in that equinox.
  function solarLongitude(date) {
    if (typeof Astronomy !== 'undefined') {
      const sun = Astronomy.GeoVector(Astronomy.Body.Sun, Astronomy.MakeTime(date), true);
      const v = Astronomy.RotateVector(Astronomy.Rotation_EQJ_ECL(), sun);
      return ((Math.atan2(v.y, v.x) * 180) / Math.PI + 360) % 360;
    }

    // Fallback when astronomy-engine is absent: mean longitude only.
    const jd = date.getTime() / 86400000 + 2440587.5;
    const T = (jd - 2451545.0) / 36525;
    const L = (280.46646 + 35999.37245 * T) % 360;
    return (L + 360) % 360;
  }

  function isActive(shower, solLon) {
    let start = shower.start_sol;
    let end = shower.end_sol;
    if (start > end) {
      // Window wraps through 0°.
      return solLon >= start || solLon <= end;
    }
    return solLon >= start && solLon <= end;
  }

  // Showers whose activity window holds the date; none until the catalogue has loaded.
  function activeAt(date) {
    const solLon = solarLongitude(date);
    return _showers.filter((s) => isActive(s, solLon));
  }

  // Crimson ramp, dim to bright by ZHR (zenithal hourly rate); no other sky layer uses this hue.
  function zhrColor(zhr) {
    if (zhr >= 100) return '#FFB0C0'; // bright  — blush flare
    if (zhr >= 20) return '#DA7889'; // medium  — rose-red
    if (zhr >= 5) return '#B45F6D'; // faint   — dusky rose
    return '#8E4A54'; // dim     — garnet ember (recedes)
  }

  function _displayName(s) {
    const i18nKey = 'meteor.name.' + s.code;
    return _t(i18nKey) !== i18nKey ? _t(i18nKey) : s.name;
  }

  function _buildPopupHTML(s, date) {
    const solLon = solarLongitude(date);
    let distFromPeak = Math.abs(solLon - s.sol_lon);
    if (distFromPeak > 180) distFromPeak = 360 - distFromPeak;
    const nearPeak = distFromPeak < 3;
    const dn = _displayName(s);
    const sym = nearPeak ? '✦ ' : '✧ ';
    const parentRow = s.parent
      ? '<div class="info-row"><span class="label"' +
        _glossAttr('parent_body') +
        '>' +
        _t('meteor.parent') +
        '</span><span class="value">' +
        s.parent +
        '</span></div>'
      : '';
    const skyInfo = GeoUtils.buildSkyInfoHTML(s.ra, s.dec, TimeState.current, _t);
    return (
      '<div class="star-panel">' +
      '<h2 class="star-name">' +
      sym +
      dn +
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
      GeoUtils.fmtRA(s.ra) +
      '</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('dec') +
      '>' +
      _t('star.dec') +
      '</span><span class="value">' +
      GeoUtils.fmtDec(s.dec) +
      '</span></div>' +
      parentRow +
      '<div class="info-row"><span class="label"' +
      _glossAttr('zhr') +
      '>' +
      _t('meteor.zhr') +
      '</span><span class="value">' +
      (s.variable ? _t('meteor.zhr_variable') : s.zhr) +
      '</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('velocity') +
      '>' +
      _t('meteor.velocity') +
      '</span><span class="value">' +
      s.v +
      ' km/s</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('solar_longitude') +
      '>' +
      _t('meteor.peak_sol') +
      '</span><span class="value">' +
      s.sol_lon.toFixed(1) +
      '°</span></div>' +
      '<div class="info-row"><span class="label"' +
      _glossAttr('solar_longitude') +
      '>' +
      _t('meteor.current_sol') +
      '</span><span class="value">' +
      solLon.toFixed(1) +
      '°</span></div>' +
      '</div>' +
      skyInfo +
      '</div>' +
      GeoUtils.cardCredits([{ name: 'IMO', url: 'https://www.imo.net/' }]) +
      '</div>'
    );
  }

  // Radiant sub-stellar point {lat, lng} at `date`.
  function locate(s, date) {
    return GeoUtils.subStellarPoint(s.ra, s.dec, date);
  }

  function showSearchPopup(s, date, latlng, map) {
    const m = map || _map;
    if (!m) return;

    // Build from TimeState.current, not `date`: _onTimeChange re-runs the builder.
    _popupShower = s;
    const ll = L.latLng(latlng);
    const base = locate(s, TimeState.current);
    _popupOffset = base ? Math.round((ll.lng - base.lng) / 360) * 360 : 0;
    _popupBuilder = function () {
      return _buildPopupHTML(s, TimeState.current);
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
        _popupShower = null;
      });
    }
    _popup.setLatLng(latlng).setContent(_popupBuilder()).openOn(m);
  }

  // Four-point star icon: filled (✦) near the peak, outline (✧) otherwise.
  function _meteorSvg(nearPeak, color) {
    var ns = 'http://www.w3.org/2000/svg';
    var c = color;

    // Outer radius 6.5, inner notches at 45° and radius ~2.6, about the center (7,7).
    var path = 'M7,0.5 L8.8,5.2 L13.5,7 L8.8,8.8 L7,13.5 L5.2,8.8 L0.5,7 L5.2,5.2 Z';
    if (nearPeak) {
      return (
        '<svg class="meteor-sym" xmlns="' +
        ns +
        '" width="14" height="14" viewBox="0 0 14 14"' +
        ' style="overflow:visible">' +
        '<path d="' +
        path +
        '" fill="' +
        c +
        '"/>' +
        '</svg>'
      );
    } else {
      return (
        '<svg class="meteor-sym" xmlns="' +
        ns +
        '" width="14" height="14" viewBox="0 0 14 14"' +
        ' style="overflow:visible">' +
        '<path d="' +
        path +
        '" fill="none" stroke="' +
        c +
        '" stroke-width="1.2" stroke-linejoin="round"/>' +
        '</svg>'
      );
    }
  }

  // The showers active at `date`, each with its radiant's sub-point, symbol and name.
  function _visible(date) {
    const solLon = solarLongitude(date);
    return _showers
      .filter((s) => isActive(s, solLon))
      .map((s) => {
        const { lat, lng: lon } = locate(s, date);
        const color = zhrColor(s.zhr);

        // Degrees of solar longitude from the peak.
        let distFromPeak = Math.abs(solLon - s.sol_lon);
        if (distFromPeak > 180) distFromPeak = 360 - distFromPeak;
        const nearPeak = distFromPeak < 3;

        const lblRaw = _displayName(s) + (nearPeak ? ' ' + _t('meteor.peak') : '');
        const label = nearPeak && s.zhr >= 20 ? '<span style="color:' + color + '">' + lblRaw + '</span>' : lblRaw;
        return { s, lat, lon, color, nearPeak, symbol: _meteorSvg(nearPeak, color), label };
      });
  }

  function _onContextMenu(s, ev) {
    if (window._showBodyContextMenu) {
      window._showBodyContextMenu(ev, () => {
        if (window.activateCelestialVis) window.activateCelestialVis(s.ra, s.dec);
      });
    } else if (window.activateCelestialVis) {
      window.activateCelestialVis(s.ra, s.dec);
    }
  }

  // Public: what the globe draws while the layer is on, with the same symbol, name and actions.
  function globeShapes(date) {
    if (!isOn()) return [];
    return _visible(date).map(({ s, lat, lon, nearPeak, symbol, label }) => ({
      id: 'meteor:' + s.code,
      lat,
      lng: lon,
      symbol,
      anchor: [7, 7],
      reach: 7,
      label,
      labelClass: 'meteor-label' + (nearPeak ? ' meteor-peak' : ''),
      gap: 10,
      onClick: (latlng) => showSearchPopup(s, date, latlng),
      onContextMenu: (ev) => _onContextMenu(s, ev),
    }));
  }

  function _render(date) {
    if (!_layer || !_map) return;
    _layer.clearLayers();

    for (const { s, lat, lon, nearPeak, symbol, label } of _visible(date)) {
      for (const offset of COPY_OFFSETS) {
        const symIcon = L.divIcon({
          className: 'meteor-marker' + (nearPeak ? ' meteor-peak' : ''),
          html: symbol,
          iconSize: [14, 14],
          iconAnchor: [7, 7],
        });
        const symM = L.marker([lat, lon + offset], {
          icon: symIcon,
          pane: 'meteor-labels',
          interactive: true,
          keyboard: false,
          bubblingMouseEvents: false,
        });
        symM.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          showSearchPopup(s, TimeState.current, [lat, lon + offset]);
        });
        symM.on('contextmenu', (ev) => {
          L.DomEvent.stopPropagation(ev);
          if (ev.originalEvent) ev.originalEvent.preventDefault();
          _onContextMenu(s, ev);
        });
        _layer.addLayer(symM);

        const lblIcon = L.divIcon({
          className: 'meteor-label' + (nearPeak ? ' meteor-peak' : ''),
          html: label,
          iconSize: null,
          iconAnchor: [-10, 7],
        });
        const lblM = L.marker([lat, lon + offset], {
          icon: lblIcon,
          pane: 'meteor-labels',
          interactive: false,
          keyboard: false,
        });
        _layer.addLayer(lblM);
      }
    }
  }

  function _onTimeChange() {
    if (!_map || !_layer || !_map.hasLayer(_layer)) return;
    _render(TimeState.current);

    // Move an open popup to the radiant's new point, keeping its world copy.
    if (_popup && _popupBuilder && _popupShower && _map.hasLayer(_popup)) {
      const p = locate(_popupShower, TimeState.current);
      if (p) _popup.setLatLng([p.lat, p.lng + _popupOffset]);
      _popup.setContent(_popupBuilder());
    }
  }

  async function _loadData() {
    try {
      const resp = await fetch('data/meteors/showers.json');
      if (!resp.ok) return;
      _showers = await resp.json();
    } catch (e) {
      console.warn('[meteor] load failed', e);
    }
  }

  // The first shower maximum at or after `date`, as { shower, date }; null without the catalogue.
  async function nextPeak(date) {
    if (!_showers.length) await _loadData();
    let best = null;
    for (const shower of _showers) {
      const ahead = (((shower.sol_lon - solarLongitude(date)) % 360) + 360) % 360;
      let ms = date.getTime() + (ahead / 0.985647) * 86400000;

      // The Sun's rate varies by 3 %, so the mean-motion guess is refined.
      for (let i = 0; i < 4; i++) {
        const off = ((((shower.sol_lon - solarLongitude(new Date(ms))) % 360) + 540) % 360) - 180;
        ms += (off / 0.985647) * 86400000;
      }
      if (ms >= date.getTime() && (!best || ms < best.date.getTime())) best = { shower, date: new Date(ms) };
    }
    return best;
  }

  function init(map) {
    _map = map;
    _layer = L.layerGroup();
  }

  async function addTo(map) {
    if (!_layer) init(map);
    _layer.addTo(map);
    if (!_showers.length) await _loadData();
    _render(TimeState.current);

    // The pin card asked for its tabs when the layer came on, before the catalogue was here.
    if (typeof PinPopup !== 'undefined') PinPopup.sync();
    if (!_unsub && typeof TimeState !== 'undefined') {
      _unsub = true;
      TimeState.subscribe(_onTimeChange);
      if (typeof I18n !== 'undefined') {
        I18n.subscribe(() => {
          if (_map && _layer && _map.hasLayer(_layer)) _render(TimeState.current);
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

  return {
    init,
    addTo,
    removeFrom,
    isOn,
    toggle,
    locate,
    showSearchPopup,
    solarLongitude,
    activeAt,
    nextPeak,
    displayName: _displayName,
    globeShapes,
  };
})();
