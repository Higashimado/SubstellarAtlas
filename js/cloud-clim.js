/**
 * cloud-clim.js — Monthly cloud climatology layer for where no observation or forecast reaches.
 *
 * MODCF gives the fraction of days cloudy at the daytime overpass, over land only. ERA5 covers
 * the globe and gives the fraction of sky covered at the hour shown. Both are PMTiles frames from
 * the offline climatology builder: a month for MODCF, a month and a UTC hour for ERA5. Tiles hold
 * one grey channel, 0-255 for 0-100 %, where 0 is nodata; the colour is composed here.
 *
 * The popup's month-by-hour chart reads the same records transposed: ERA5 from a point-series
 * file built offline, MODCF from the twelve monthly archives at one pixel.
 *
 * Public API (CloudClim): SOURCES, create(map, source), series(sourceId, lat, lng), colour(pct)
 */

const CloudClim = (() => {
  // First entry is the default. Each source gets its own layer instance: maxNativeZoom is fixed
  // when a GridLayer resets its view and attribution is read once on add.
  const SOURCES = [
    {
      id: 'modcf',
      label: 'MODIS MODCF',
      hourly: false,
      maxNativeZoom: 6,
      attribution:
        'Cloud climatology: <a href="https://www.earthenv.org/cloud">EarthEnv</a> (Wilson &amp; Jetz 2016, CC BY-NC)',
    },
    {
      id: 'era5',
      label: 'ECMWF ERA5',
      hourly: true,
      maxNativeZoom: 4,
      attribution:
        'Cloud climatology: ERA5, generated using ' +
        '<a href="https://cds.climate.copernicus.eu/">Copernicus Climate Change Service</a> information 2026',
    },
  ];

  // Sequential [percent, r, g, b] ramp: night blue for clear, steel blue, moon white for overcast.
  // Lightness only rises, so brighter always reads as cloudier.
  const RAMP = [
    [0, 22, 42, 86],
    [20, 41, 83, 154],
    [40, 79, 128, 188],
    [60, 141, 176, 212],
    [80, 200, 214, 226],
    [100, 246, 245, 240],
  ];

  // Value 0 is nodata and gets alpha 0, so the offline builder clamps ERA5 cloudless cells to 1.
  // The first FADE_IN_PCT percent fade in so coastlines have no hard edge.
  const ALPHA = 240;
  const FADE_IN_PCT = 6;

  // 256 RGBA entries indexed by grey value.
  const LUT = (() => {
    const t = new Uint8Array(256 * 4);
    for (let v = 0; v < 256; v++) {
      const pct = (v / 255) * 100;
      let i = 0;
      while (i < RAMP.length - 2 && pct > RAMP[i + 1][0]) i++;
      const [p0, r0, g0, b0] = RAMP[i];
      const [p1, r1, g1, b1] = RAMP[i + 1];
      const f = p1 === p0 ? 0 : Math.min(1, Math.max(0, (pct - p0) / (p1 - p0)));
      t[v * 4] = Math.round(r0 + (r1 - r0) * f);
      t[v * 4 + 1] = Math.round(g0 + (g1 - g0) * f);
      t[v * 4 + 2] = Math.round(b0 + (b1 - b0) * f);
      t[v * 4 + 3] = v === 0 ? 0 : Math.round(ALPHA * Math.min(1, pct / FADE_IN_PCT));
    }
    return t;
  })();

  // Ramp colour for a percentage, so charts drawn elsewhere match the map's paint.
  function colour(pct) {
    const o = Math.round((Math.min(100, Math.max(0, pct)) / 100) * 255) * 4;
    return 'rgb(' + LUT[o] + ',' + LUT[o + 1] + ',' + LUT[o + 2] + ')';
  }

  const _archives = {};

  // Keyed by source so one unreadable archive cannot silence the warning for the other.
  const _warned = {};

  // Raw grey values per tile for the hover readout; bounded so panning cannot grow it forever.
  const _values = new Map();
  const VALUE_CACHE_MAX = 256;

  function remember(key, raw) {
    if (_values.size >= VALUE_CACHE_MAX) _values.delete(_values.keys().next().value);
    _values.set(key, raw);
  }

  // Archive name; also the cache-key prefix that keeps the two records apart.
  function frameName(source, month, hour) {
    const mm = String(month).padStart(2, '0');
    if (!source.hourly) return source.id + '-' + mm;
    return source.id + '-' + mm + '-' + String(hour).padStart(2, '0');
  }

  function archiveFor(name) {
    if (!_archives[name]) _archives[name] = new pmtiles.PMTiles('data/cloud/' + name + '.pmtiles');
    return _archives[name];
  }

  // Grey values of one tile, through the same cache the hover readout fills. Null where the
  // archive has no tile (ocean, or a cloud-free MODCF month).
  function rawTile(name, z, x, y) {
    const key = name + '/' + z + '/' + x + '/' + y;
    if (_values.has(key)) return Promise.resolve(_values.get(key));
    return archiveFor(name)
      .getZxy(z, x, y)
      .then(function (res) {
        if (!res || !res.data) return null;
        return createImageBitmap(new Blob([res.data], { type: 'image/webp' }));
      })
      .then(function (bitmap) {
        if (!bitmap) return null;
        const c = document.createElement('canvas');
        c.width = c.height = 256;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bitmap, 0, 0);
        const d = ctx.getImageData(0, 0, 256, 256).data;
        const raw = new Uint8Array(256 * 256);
        for (let i = 0, p = 0; i < d.length; i += 4, p++) raw[p] = d[i];
        remember(key, raw);
        return raw;
      });
  }

  function paint(tile, bitmap, key) {
    // Kept in memory: reading pixels back from the GPU would wait for its pending work.
    const ctx = tile.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0, tile.width, tile.height);
    const frame = ctx.getImageData(0, 0, tile.width, tile.height);
    const d = frame.data;
    const raw = new Uint8Array(d.length / 4);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      const v = d[i]; // single channel, red holds the value
      raw[p] = v;
      const o = v * 4;
      d[i] = LUT[o];
      d[i + 1] = LUT[o + 1];
      d[i + 2] = LUT[o + 2];
      d[i + 3] = LUT[o + 3];
    }
    ctx.putImageData(frame, 0, 0);
    remember(key, raw);
  }

  const ClimLayer = L.GridLayer.extend({
    createTile: function (coords, done) {
      const tile = document.createElement('canvas');
      const size = this.getTileSize();
      tile.width = size.x;
      tile.height = size.y;

      const source = this.options.source;
      const name = frameName(source, this.options.month, this.options.hour);
      const key = name + '/' + coords.z + '/' + coords.x + '/' + coords.y;
      archiveFor(name)
        .getZxy(coords.z, coords.x, coords.y)
        .then(function (res) {
          // A missing tile means nothing here: ocean or a cloud-free month.
          if (!res || !res.data) return null;
          return createImageBitmap(new Blob([res.data], { type: 'image/webp' }));
        })
        .then(function (bitmap) {
          if (bitmap) paint(tile, bitmap, key);
          done(null, tile);
        })
        .catch(function (err) {
          // An unreadable archive looks like an ocean tile, so warn once.
          if (!_warned[source.id]) {
            _warned[source.id] = true;
            console.warn('[CloudClim]', source.id, 'archive read failed:', err && err.message);
          }
          done(null, tile);
        });

      return tile;
    },
  });

  function create(map, source) {
    // createPane does not check for an existing pane: a second call orphans the first pane
    // and every tile already in it.
    if (!map.getPane('clouds-clim')) {
      map.createPane('clouds-clim');
      map.getPane('clouds-clim').style.zIndex = 300;
      map.getPane('clouds-clim').style.pointerEvents = 'none';
    }

    const layer = new ClimLayer({
      pane: 'clouds-clim',
      tileSize: 256,
      source: source,
      month: 1,
      hour: 0,
      maxNativeZoom: source.maxNativeZoom,
      opacity: 0.8,
      attribution: source.attribution,
    });

    // The hour is ignored by a record that has none, so one clock can drive both instances.
    function setFrame(month, hour) {
      const nextHour = source.hourly ? hour : layer.options.hour;
      if (month === layer.options.month && nextHour === layer.options.hour) return;
      layer.options.month = month;
      layer.options.hour = nextHour;
      layer.redraw();
    }

    // Cloud amount in percent, or null where the record has nothing (MODCF ocean, undrawn tile).
    // Clamp the zoom exactly as the layer does, or the tile key never matches.
    function sampleAt(lat, lng) {
      const z = Math.min(source.maxNativeZoom, Math.round(map.getZoom()));
      const p = map.project(L.latLng(lat, lng).wrap(), z);
      const n = Math.pow(2, z);
      const tx = ((Math.floor(p.x / 256) % n) + n) % n;
      const ty = Math.floor(p.y / 256);
      const name = frameName(source, layer.options.month, layer.options.hour);
      const raw = _values.get(name + '/' + z + '/' + tx + '/' + ty);
      if (!raw) return null;
      const v = raw[(Math.floor(p.y) & 255) * 256 + (Math.floor(p.x) & 255)];
      return v ? Math.round((v / 255) * 100) : null;
    }

    return { id: source.id, layer, setFrame, sampleAt };
  }

  // ---- Point Series ----
  // ERA5 point-series layout: 1 deg cells, 181 rows from 90N, 360 columns from 180W, each cell
  // 288 bytes ordered month then UTC hour.
  const SERIES_URL = 'data/cloud/era5-series.bin';
  const SERIES_W = 360;
  const SERIES_H = 181;
  const SERIES_LEN = 288;
  const _cells = new Map();

  // One cell by byte range. A server that ignores Range would answer with the whole 19 MB
  // file, so anything but 206 is cancelled rather than read.
  function seriesCell(row, col) {
    const idx = row * SERIES_W + col;
    if (_cells.has(idx)) return _cells.get(idx);
    const start = idx * SERIES_LEN;
    const ctl = new AbortController();
    const p = fetch(SERIES_URL, {
      headers: { Range: 'bytes=' + start + '-' + (start + SERIES_LEN - 1) },
      signal: ctl.signal,
    })
      .then(function (res) {
        if (res.status !== 206) {
          ctl.abort();
          throw new Error('series read needs a byte-range answer, got ' + res.status);
        }
        return res.arrayBuffer();
      })
      .then(function (buf) {
        return new Uint8Array(buf);
      });
    _cells.set(idx, p);
    p.catch(function () {
      _cells.delete(idx);
    });
    return p;
  }

  // Bilinear across the four surrounding degrees, so the chart moves smoothly with the pin.
  function era5Series(lat, lng) {
    const fy = Math.min(SERIES_H - 1, Math.max(0, 90 - lat));
    const fx = (((lng + 180) % 360) + 360) % 360;
    const r0 = Math.floor(fy);
    const r1 = Math.min(SERIES_H - 1, r0 + 1);
    const c0 = Math.floor(fx);
    const c1 = (c0 + 1) % SERIES_W;
    const ty = fy - r0;
    const tx = fx - c0;
    return Promise.all([seriesCell(r0, c0), seriesCell(r0, c1), seriesCell(r1, c0), seriesCell(r1, c1)]).then(
      function ([a, b, c, d]) {
        const out = new Float32Array(SERIES_LEN);
        for (let i = 0; i < SERIES_LEN; i++) {
          const v = (a[i] * (1 - tx) + b[i] * tx) * (1 - ty) + (c[i] * (1 - tx) + d[i] * tx) * ty;
          out[i] = (v / 255) * 100;
        }
        return out;
      }
    );
  }

  // MODCF has no hour axis, so its series is twelve pixels, one per monthly archive, read at
  // the record's full resolution. Null months are ocean or nodata.
  function modcfSeries(source, lat, lng) {
    const z = source.maxNativeZoom;
    const n = Math.pow(2, z);
    const ll = L.latLng(lat, lng).wrap();
    const px = ((ll.lng + 180) / 360) * n * 256;
    const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, ll.lat)) * Math.PI) / 180);
    const py = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n * 256;
    const tx = Math.min(n - 1, Math.floor(px / 256));
    const ty = Math.min(n - 1, Math.floor(py / 256));
    const at = (Math.floor(py) & 255) * 256 + (Math.floor(px) & 255);
    const months = [];
    for (let m = 1; m <= 12; m++) {
      months.push(
        rawTile(frameName(source, m, 0), z, tx, ty).then(function (raw) {
          const v = raw ? raw[at] : 0;
          return v ? (v / 255) * 100 : null;
        })
      );
    }
    return Promise.all(months);
  }

  // Resolves to { hourly: true, values: 288 percentages, month-major by UTC hour } for ERA5, or
  // { hourly: false, values: 12 percentages or null } for MODCF.
  function series(sourceId, lat, lng) {
    const source = SOURCES.find((s) => s.id === sourceId);
    if (!source) return Promise.reject(new Error('unknown source ' + sourceId));
    if (source.hourly) {
      return era5Series(lat, lng).then((values) => ({ hourly: true, values }));
    }
    return modcfSeries(source, lat, lng).then((values) => ({ hourly: false, values }));
  }

  return { SOURCES, create, series, colour };
})();
