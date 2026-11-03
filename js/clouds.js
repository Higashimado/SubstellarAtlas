/**
 * clouds.js — Cloud layer: one toggle holding one source at a time.
 *
 * Observed geostationary imagery up to now, an Open-Meteo forecast (Weather.fetchCloudGrid) for
 * the days ahead, a monthly climatology (record chosen by the reader) for every other instant.
 * The climatology is never a floor under the other tiers: observed clear sky is transparent,
 * and a floor would paint an average over it.
 * Public API (Clouds): init(map), isShown(), activeTier(), climSource(), satFrame(),
 * sampleAt(lat, lng)
 */

const Clouds = (() => {
  // Spatial step (degrees) for the network grid query — finer at higher zooms.
  function gridStep(zoom) {
    if (zoom < 3) return 2;
    if (zoom < 5) return 1;
    if (zoom < 7) return 0.5;
    if (zoom < 9) return 0.25;
    return 0.1;
  }

  // Open-Meteo is asked for three days; the fetched grid's own last timestamp
  // supersedes this once a grid has actually arrived.
  const NOMINAL_FORECAST_MS = 3 * 24 * 3600 * 1000;

  // The sidebar needs to name the tier that is painting, and it only ever sees
  // the module, never the controller init() hands back to the map.
  let _instance = null;

  function init(map) {
    map.createPane('clouds-fcst');
    map.getPane('clouds-fcst').style.zIndex = 310;
    map.getPane('clouds-fcst').style.pointerEvents = 'none';

    let _grid = null; // { time, grid, step, latIdx, lngIdx } indexed
    let _timeIdx = 0;
    let _fetchTimer = null;
    let _tier = null;

    // What the group holds: the tier plus, for the climatology, the record.
    let _shown = null;
    let _climSource = CloudClim.SOURCES[0].id;

    // Total cloud cover at (lat, lng) for time _timeIdx. Tiles pass wrapped longitudes and hover
    // passes world-copy ones; both are shifted to the copy nearest the grid's centre, since the
    // grid itself may run past ±180°.
    function sampleCloud(lat, lng, useHigh) {
      if (!_grid) return 0;
      const { step, latIdx, lngIdx } = _grid;
      const mid = (lngIdx[0] + lngIdx[lngIdx.length - 1]) / 2;
      lng += 360 * Math.round((mid - lng) / 360);

      const xf = (lng - _grid.lng0) / step;
      const yf = (lat - _grid.lat0) / step;
      const x0 = Math.floor(xf),
        y0 = Math.floor(yf);
      const fx = xf - x0,
        fy = yf - y0;

      function valAt(xi, yi) {
        const lngK = lngIdx[xi];
        const latK = latIdx[yi];
        if (lngK === undefined || latK === undefined) return null;
        const pt = _grid.byKey[latK + ',' + lngK];
        if (!pt) return null;
        if (useHigh) {
          return pt.high[_timeIdx] || 0;
        }
        const lo = pt.low[_timeIdx] || 0;
        const md = pt.mid[_timeIdx] || 0;
        const hi = pt.high[_timeIdx] || 0;
        return Math.min(100, lo + md + hi); // sum cap 100
      }

      const v00 = valAt(x0, y0);
      const v10 = valAt(x0 + 1, y0);
      const v01 = valAt(x0, y0 + 1);
      const v11 = valAt(x0 + 1, y0 + 1);

      // If any neighbour is missing, fall back to nearest available
      const vals = [v00, v10, v01, v11].filter((v) => v !== null);
      if (vals.length === 0) return 0;
      if (vals.length < 4) return vals.reduce((a, b) => a + b, 0) / vals.length;

      return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy;
    }

    const CloudLayer = L.GridLayer.extend({
      createTile: function (coords) {
        const tile = document.createElement('canvas');
        const size = this.getTileSize();
        tile.width = size.x;
        tile.height = size.y;

        if (!_grid) return tile;

        const ctx = tile.getContext('2d');
        const img = ctx.createImageData(size.x, size.y);
        const data = img.data;

        const z = coords.z;
        const tilePxX = coords.x * size.x;
        const tilePxY = coords.y * size.y;

        // Sample every second pixel and replicate it into a 2×2 block.
        const STRIDE = 2;
        for (let py = 0; py < size.y; py += STRIDE) {
          for (let px = 0; px < size.x; px += STRIDE) {
            const ll = map.unproject(L.point(tilePxX + px, tilePxY + py), z);
            const cloud = sampleCloud(ll.lat, ll.lng, false);
            const high = sampleCloud(ll.lat, ll.lng, true);
            const a = Math.max(0, Math.min(220, Math.round(cloud * 2.0)));

            // High cirrus → ice-blue tint
            let r = 255,
              g = 255,
              b = 255;
            if (high > 50) {
              const blend = Math.min(1, (high - 50) / 50);
              r = Math.round(255 * (1 - blend * 0.3) + 199 * blend * 0.3);
              g = Math.round(255 * (1 - blend * 0.2) + 210 * blend * 0.2);
              b = Math.round(255 * (1 - blend * 0.0) + 254 * blend * 0.0);
            }

            for (let dy = 0; dy < STRIDE && py + dy < size.y; dy++) {
              for (let dx = 0; dx < STRIDE && px + dx < size.x; dx++) {
                const idx = ((py + dy) * size.x + (px + dx)) * 4;
                data[idx] = r;
                data[idx + 1] = g;
                data[idx + 2] = b;
                data[idx + 3] = a;
              }
            }
          }
        }
        ctx.putImageData(img, 0, 0);
        return tile;
      },
    });

    const fcstLayer = new CloudLayer({
      pane: 'clouds-fcst',
      tileSize: 256,
      opacity: 0.85,
      attribution: 'Cloud forecast: <a href="https://open-meteo.com/">Open-Meteo</a>',
    });

    const satCtl = CloudSat.create(map);

    // Both climatologies are built up front; only one is in the group.
    const climCtls = {};
    for (const s of CloudClim.SOURCES) climCtls[s.id] = CloudClim.create(map, s);

    // A new satellite frame changes the data time the pin card's credit names.
    satCtl.layer.on('load', () => {
      if (typeof PinPopup !== 'undefined') PinPopup.sync();
    });

    // The group is what the toggle, the permalink and the layeradd handler all
    // hold on to, so tiers can be swapped underneath without any of them
    // knowing there is more than one source.
    const layer = L.layerGroup();

    function forecastHorizonMs() {
      if (_grid && _grid.time && _grid.time.length) {
        return new Date(_grid.time[_grid.time.length - 1] + ':00Z') - Date.now();
      }
      return NOMINAL_FORECAST_MS;
    }

    function tierFor(date) {
      if (satCtl.covers(date)) return 'sat';
      const ahead = date.getTime() - Date.now();
      if (ahead > 0 && ahead <= forecastHorizonMs()) return 'fcst';
      return 'clim';
    }

    function applyTier() {
      if (!map.hasLayer(layer)) return;

      // Both get the frame, not just the shown one: redraw is a no-op off the
      // map, so the idle record is simply already correct when it is picked.
      const month = TimeState.current.getUTCMonth() + 1;
      const hour = TimeState.current.getUTCHours();
      for (const id of Object.keys(climCtls)) climCtls[id].setFrame(month, hour);
      const want = tierFor(TimeState.current);
      if (want === 'sat') satCtl.setTime(TimeState.current);

      // Compare the record too: switching records within the climatology must re-swap.
      const wantKey = want === 'clim' ? 'clim:' + _climSource : want;
      if (wantKey === _shown) return;
      _shown = wantKey;
      _tier = want;
      layer.removeLayer(satCtl.layer);
      layer.removeLayer(fcstLayer);
      for (const id of Object.keys(climCtls)) layer.removeLayer(climCtls[id].layer);
      if (want === 'sat') {
        layer.addLayer(satCtl.layer);
      } else if (want === 'fcst') {
        layer.addLayer(fcstLayer);
        fetchGrid();
      } else {
        layer.addLayer(climCtls[_climSource].layer);
      }

      // A record swap changes what the pin card's climatology charts.
      if (typeof PinPopup !== 'undefined') PinPopup.sync();
    }

    layer.on('add', applyTier);
    layer.on('remove', function () {
      if (typeof PinPopup !== 'undefined') PinPopup.sync();
    });

    TimeState.subscribe(function (date) {
      applyTier();
      if (_tier !== 'fcst' || !_grid) return;
      if (!_grid.time || !_grid.time.length) return;
      const t0 = new Date(_grid.time[0] + ':00Z');
      const newIdx = Math.max(0, Math.min(_grid.time.length - 1, Math.floor((date - t0) / 3600000)));
      if (newIdx !== _timeIdx) {
        _timeIdx = newIdx;
        fcstLayer.redraw();
      }
    });

    function indexGrid(payload) {
      const lats = new Set(),
        lngs = new Set();
      const byKey = {};
      for (const pt of payload.grid) {
        lats.add(pt.lat);
        lngs.add(pt.lng);
        byKey[pt.lat + ',' + pt.lng] = pt;
      }
      const sortedLats = Array.from(lats).sort((a, b) => a - b);
      const sortedLngs = Array.from(lngs).sort((a, b) => a - b);

      const lat0 = sortedLats[0],
        lng0 = sortedLngs[0];
      return {
        time: payload.time,
        grid: payload.grid,
        step: payload.step,
        lat0,
        lng0,
        latIdx: sortedLats,
        lngIdx: sortedLngs,
        byKey,
      };
    }

    function fetchGrid() {
      if (!map.hasLayer(layer) || _tier !== 'fcst') return;
      const bounds = map.getBounds();
      const step = gridStep(map.getZoom());

      Weather.fetchCloudGrid(bounds, step, function (err, data) {
        if (err) {
          console.warn('[Clouds] grid fetch failed:', err.message);
          return;
        }
        _grid = indexGrid(data);

        if (data.time && data.time.length) {
          const t0 = new Date(data.time[0] + ':00Z');
          _timeIdx = Math.max(0, Math.min(data.time.length - 1, Math.floor((TimeState.current - t0) / 3600000)));
        }

        fcstLayer.redraw();
      });
    }

    map.on('moveend zoomend', function () {
      if (!map.hasLayer(layer) || _tier !== 'fcst') return;
      clearTimeout(_fetchTimer);
      _fetchTimer = setTimeout(fetchGrid, 500);
    });

    function destroy() {
      if (map.hasLayer(layer)) map.removeLayer(layer);
      clearTimeout(_fetchTimer);
    }

    // Picked by the reader rather than following from the shown instant, so it
    // is set here and not derived. Off the map this only records the choice;
    // the group's own add handler swaps when the layer comes back.
    function setClimSource(id) {
      if (!climCtls[id] || id === _climSource) return;
      _climSource = id;
      applyTier();

      // A swap while the layer is off fires no layeradd, so nothing else would
      // tell the permalink that the URL is now stale.
      if (typeof AppState !== 'undefined' && AppState.touch) AppState.touch();
    }

    // Reading from the painting tier. The unit depends on tier and record: forecast and ERA5
    // are % of sky, MODCF is % of days, infrared is only an index.
    function sampleAt(lat, lng) {
      if (!map.hasLayer(layer)) return null;
      if (_tier === 'sat') {
        const v = satCtl.sampleAt(lat, lng);
        return v == null ? null : { tier: 'sat', value: v };
      }
      if (_tier === 'fcst') {
        if (!_grid) return null;
        return { tier: 'fcst', value: Math.round(sampleCloud(lat, lng, false)) };
      }
      if (_tier === 'clim') {
        const v = climCtls[_climSource].sampleAt(lat, lng);
        return v == null ? null : { tier: 'clim', source: _climSource, value: v };
      }
      return null;
    }

    _instance = {
      layer,
      refresh: applyTier,
      destroy,
      sampleAt,
      setClimSource,
      isShown: function () {
        return map.hasLayer(layer);
      },
      activeTier: function () {
        return _tier;
      },
      climSource: function () {
        return _climSource;
      },
      satFrame: function () {
        return satCtl.frame();
      },
    };

    return _instance;
  }

  function isShown() {
    return _instance ? _instance.isShown() : false;
  }

  function activeTier() {
    return _instance ? _instance.activeTier() : null;
  }

  function satFrame() {
    return _instance ? _instance.satFrame() : null;
  }

  function climSource() {
    return _instance ? _instance.climSource() : CloudClim.SOURCES[0].id;
  }

  function sampleAt(lat, lng) {
    return _instance ? _instance.sampleAt(lat, lng) : null;
  }

  return { init, isShown, activeTier, satFrame, climSource, sampleAt };
})();
