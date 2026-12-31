/** aurora.js — Aurora oval overlay from the NOAA SWPC OVATION feed.
 *
 * The feed is a 1°×1° equirectangular grid (360×181 points). Each screen pixel is sampled
 * through map.unproject in an L.GridLayer, never an imageOverlay, which would misplace the oval
 * at high latitudes under Web Mercator.
 */

const Aurora = (() => {
  const _t =
    typeof I18n !== 'undefined'
      ? I18n.t.bind(I18n)
      : function (k) {
          return k;
        };

  const OVATION_URL = 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';
  const REFRESH_MS = 5 * 60 * 1000;

  // Stops of NOAA's "Probability of Aurora" legend; values between them interpolate in RGB.
  const AURORA_STOPS = [
    { p: 10, c: [25, 200, 50] }, // green
    { p: 50, c: [245, 215, 35] }, // yellow
    { p: 90, c: [235, 45, 35] }, // red
  ];

  // Probability (%) at which opacity saturates, earlier than the hue.
  const AURORA_OPAQUE = 40;

  // Cells below this probability (%) are model noise and are not painted.
  const AURORA_MIN = 3;

  // Opacity ramps up over this many percent above the floor, so the oval has no hard rim.
  const AURORA_FEATHER = 9;

  const OPACITY = 0.85;

  // Beyond this distance from the observation time the overlay desaturates.
  const AURORA_VALID_MS = 60 * 60 * 1000;

  let _map = null;
  let _pane = null;
  let _layer = null;
  let _refreshTimer = null;
  let _lastData = null;
  let _grid = null; // { w, h, data: Float32Array }  dense 360×181 grid
  let _valid = true; // is the nowcast valid for the current TimeState?

  function _rampColor(v) {
    const s = AURORA_STOPS;
    if (v <= s[0].p) return s[0].c;
    if (v >= s[s.length - 1].p) return s[s.length - 1].c;
    for (let i = 0; i < s.length - 1; i++) {
      if (v <= s[i + 1].p) {
        const f = (v - s[i].p) / (s[i + 1].p - s[i].p);
        const a = s[i].c,
          b = s[i + 1].c;
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
      }
    }
    return s[s.length - 1].c;
  }

  // RGBA for a probability (%), or null when the cell is not painted.
  function _color(v, valid) {
    if (v == null || v < AURORA_MIN) return null;
    let [r, g, b] = _rampColor(v);
    if (!valid) {
      // Outside the validity window: grey by luminance.
      const gy = 0.3 * r + 0.59 * g + 0.11 * b;
      r = g = b = gy;
    }

    const tA = Math.min(v / AURORA_OPAQUE, 1);
    const u = Math.min((v - AURORA_MIN + 1) / AURORA_FEATHER, 1);
    const a = (0.1 + tA * 0.7) * u * u * (3 - 2 * u) * 255;
    return [Math.round(r), Math.round(g), Math.round(b), Math.round(a)];
  }

  function _indexGrid(coords) {
    const w = 360,
      h = 181;
    const data = new Float32Array(w * h);
    for (let i = 0; i < coords.length; i++) {
      const lon = ((coords[i][0] % 360) + 360) % 360; // 0..359
      const yi = coords[i][1] + 90; // 0..180
      if (yi < 0 || yi > 180) continue;
      data[yi * w + lon] = coords[i][2];
    }
    return { w, h, data };
  }

  // Bilinear sample of probability (%) at a geographic point.
  function _sampleAt(lat, lng) {
    if (!_grid) return null;
    const { w, data } = _grid;
    const x = ((lng % 360) + 360) % 360; // [0, 360)
    let y = lat + 90; // [0, 180]
    if (y < 0) y = 0;
    else if (y > 180) y = 180;

    const x0 = Math.floor(x),
      y0 = Math.floor(y);
    const fx = x - x0,
      fy = y - y0;
    const xa = x0 % 360,
      xb = (x0 + 1) % 360; // wrap longitude
    const yb = Math.min(y0 + 1, 180);

    const v00 = data[y0 * w + xa];
    const v10 = data[y0 * w + xb];
    const v01 = data[yb * w + xa];
    const v11 = data[yb * w + xb];
    return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy;
  }

  function _makeLayer() {
    const AuroraGrid = L.GridLayer.extend({
      createTile: function (coords) {
        const tile = document.createElement('canvas');
        const size = this.getTileSize();
        tile.width = size.x;
        tile.height = size.y;
        if (!_grid) return tile;

        const ctx = tile.getContext('2d');
        const img = ctx.createImageData(size.x, size.y);
        const d = img.data;

        const z = coords.z;
        const ox = coords.x * size.x;
        const oy = coords.y * size.y;

        const STRIDE = 2; // px per sampled block

        for (let py = 0; py < size.y; py += STRIDE) {
          for (let px = 0; px < size.x; px += STRIDE) {
            const ll = _map.unproject(L.point(ox + px, oy + py), z);
            const col = _color(_sampleAt(ll.lat, ll.lng), _valid);
            if (!col) continue;
            for (let dy = 0; dy < STRIDE && py + dy < size.y; dy++) {
              for (let dx = 0; dx < STRIDE && px + dx < size.x; dx++) {
                const idx = ((py + dy) * size.x + (px + dx)) * 4;
                d[idx] = col[0];
                d[idx + 1] = col[1];
                d[idx + 2] = col[2];
                d[idx + 3] = col[3];
              }
            }
          }
        }
        ctx.putImageData(img, 0, 0);
        return tile;
      },
    });

    // Tiles repeat across the wrapped world (−200°…+520°).
    return new AuroraGrid({ pane: 'aurora', tileSize: 256, opacity: OPACITY });
  }

  // The whole oval as one latitude-longitude picture for the globe, from Greenwich eastwards and
  // from the north pole down; null while the layer is off or its data is still on the way.
  const PICTURE_PER_DEG = 2;
  let _picture = { grid: null, valid: null, canvas: null };

  function globePicture() {
    if (!isOn() || !_grid) return null;
    if (_picture.grid !== _grid || _picture.valid !== _valid) {
      const canvas = document.createElement('canvas');
      canvas.width = 360 * PICTURE_PER_DEG;
      canvas.height = 180 * PICTURE_PER_DEG;
      const ctx = canvas.getContext('2d');
      const img = ctx.createImageData(canvas.width, canvas.height);
      for (let y = 0, o = 0; y < canvas.height; y++) {
        const lat = 90 - (y + 0.5) / PICTURE_PER_DEG;
        for (let x = 0; x < canvas.width; x++, o += 4) {
          const col = _color(_sampleAt(lat, (x + 0.5) / PICTURE_PER_DEG), _valid);
          if (col) img.data.set(col, o);
        }
      }
      ctx.putImageData(img, 0, 0);
      _picture = { grid: _grid, valid: _valid, canvas };
    }
    return { picture: _picture.canvas, opacity: OPACITY };
  }

  function _redraw() {
    if (_layer && _map && _map.hasLayer(_layer)) _layer.redraw();
  }

  // A new nowcast changes the probability the open pin card prints at now.
  function _syncCard() {
    if (typeof PinPopup !== 'undefined') PinPopup.sync();
  }

  function _obsTimeMs() {
    if (!_lastData || !_lastData['Observation Time']) return null;
    return new Date(_lastData['Observation Time']).getTime();
  }

  function _recomputeValid(date) {
    const obs = _obsTimeMs();
    if (obs == null) {
      _valid = true;
      return;
    }
    const ref = date instanceof Date ? date : typeof TimeState !== 'undefined' ? TimeState.current : new Date();
    const nv = Math.abs(ref.getTime() - obs) <= AURORA_VALID_MS;
    if (nv !== _valid) {
      _valid = nv;
      _redraw();
    }
  }

  async function _fetchOvation() {
    try {
      const resp = await fetch(OVATION_URL);
      if (!resp.ok) return;
      const json = await resp.json();
      _lastData = json;
      _grid = _indexGrid(json.coordinates);
      _recomputeValid();
      _redraw();
      _syncCard();
      if (typeof Globe !== 'undefined') Globe.refresh();
    } catch (e) {
      console.warn('[aurora] OVATION fetch failed', e);
    }
  }

  function _startRefresh() {
    _stopRefresh();
    _fetchOvation();
    _refreshTimer = setInterval(_fetchOvation, REFRESH_MS);
  }

  function _stopRefresh() {
    if (_refreshTimer) {
      clearInterval(_refreshTimer);
      _refreshTimer = null;
    }
  }

  function init(map) {
    _map = map;
    if (!_map.getPane('aurora')) {
      _pane = _map.createPane('aurora');
      _pane.style.zIndex = 200;
      _pane.style.pointerEvents = 'none'; // let the map receive hover/clicks
    }
    if (typeof TimeState !== 'undefined') {
      TimeState.subscribe((date) => _recomputeValid(date));
    }
  }

  function addTo(map) {
    if (!_layer) _layer = _makeLayer();
    _layer.addTo(map);
    _startRefresh();
  }

  function removeFrom(map) {
    if (_layer && map.hasLayer(_layer)) map.removeLayer(_layer);
    _stopRefresh();
  }

  function isOn() {
    return !!(_map && _layer && _map.hasLayer(_layer));
  }

  function toggle(map) {
    if (isOn()) removeFrom(map);
    else addTo(map);
  }

  // Interpolated aurora probability (%) at a point, or null if no data.
  function sampleAt(lat, lng) {
    return _sampleAt(lat, lng);
  }

  function getObservationTime() {
    return _lastData ? _lastData['Observation Time'] : null;
  }

  // CSS hex colour for a probability (%) on the rendered ramp.
  function colorFor(prob) {
    const [r, g, b] = _rampColor(prob);
    const h = (v) => Math.round(v).toString(16).padStart(2, '0');
    return '#' + h(r) + h(g) + h(b);
  }

  return {
    init,
    addTo,
    removeFrom,
    isOn,
    toggle,
    globePicture,
    sampleAt,
    getObservationTime,
    isValid: () => _valid,
    colorFor,
  };
})();
