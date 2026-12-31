/**
 * cloud-sat.js — observed cloud from the geostationary ring, painted as a white wash.
 *
 * Data source: EUMETSAT's multimission IR10.8 composite, one global WMS layer; the poles arrive
 * transparent. The tiles carry brightness temperature, so each tile is read back and remapped
 * through a transfer function with a clear-sky floor instead of being blended as it arrives.
 *
 * Public API (CloudSat): create(map)
 */

const CloudSat = (() => {
  const WMS_URL = 'https://view.eumetsat.int/geoserver/mumi/wms';
  const WMS_LAYER = 'mumi:worldcloudmap_ir108';

  // The composite publishes every three hours; quantising keeps tile URLs stable for caching.
  const FRAME_MS = 3 * 3600 * 1000;
  const ARCHIVE_START_MS = Date.UTC(2021, 5, 6, 15);

  // One frame of grace past the wall clock, so "now" stays covered until the next frame publishes.
  const FUTURE_GRACE_MS = FRAME_MS;

  // Luminance below CLEAR_L is warm ground and paints nothing; above OPAQUE_L is cold cloud top
  // and paints solid.
  const CLEAR_L = 92;
  const OPAQUE_L = 205;

  function alphaFor(lum) {
    if (lum <= CLEAR_L) return 0;
    if (lum >= OPAQUE_L) return 255;
    const t = (lum - CLEAR_L) / (OPAQUE_L - CLEAR_L);
    return Math.round(255 * t * t * (3 - 2 * t)); // smoothstep, so the cloud edge has no banding
  }

  // Luminance of each painted tile, keyed z/x/y, so the hover readout needs no request. Bounded
  // to the most recent tiles.
  const _values = new Map();
  const VALUE_CACHE_MAX = 256;

  function remember(key, raw) {
    if (_values.size >= VALUE_CACHE_MAX) _values.delete(_values.keys().next().value);
    _values.set(key, raw);
  }

  function repaint(tile, img, size, key) {
    // Kept in memory: reading pixels back from the GPU would wait for its pending work.
    const ctx = tile.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, size.x, size.y);
    const frame = ctx.getImageData(0, 0, size.x, size.y);
    const d = frame.data;
    const raw = new Uint8Array(d.length / 4);
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      if (d[i + 3] === 0) continue; // outside the ring: stay transparent
      raw[p] = d[i]; // greyscale, so red is the luminance

      // Clear sky keeps a trace of alpha, too faint to see, which sets it apart from no data.
      d[i + 3] = Math.max(1, alphaFor(d[i]));
      d[i] = 255;
      d[i + 1] = 255;
      d[i + 2] = 255;
    }
    ctx.putImageData(frame, 0, 0);
    remember(key, raw);
  }

  const SatLayer = L.TileLayer.WMS.extend({
    createTile: function (coords, done) {
      const tile = document.createElement('canvas');
      const size = this.getTileSize();
      tile.width = size.x;
      tile.height = size.y;

      const key = coords.z + '/' + coords.x + '/' + coords.y;
      const img = new Image();
      img.crossOrigin = 'anonymous'; // getImageData needs an untainted canvas
      img.onload = function () {
        repaint(tile, img, size, key);
        done(null, tile);
      };

      // A gap in the archive answers with an error; the blank canvas keeps it transparent.
      img.onerror = function () {
        done(null, tile);
      };
      img.src = this.getTileUrl(coords);

      return tile;
    },
  });

  function frameFor(date) {
    const t = Math.floor(date.getTime() / FRAME_MS) * FRAME_MS;
    return new Date(t).toISOString().replace(/\.\d{3}Z$/, '.000Z');
  }

  function covers(date) {
    const t = date.getTime();
    return t >= ARCHIVE_START_MS && t <= Date.now() + FUTURE_GRACE_MS;
  }

  function create(map) {
    map.createPane('clouds-sat');
    map.getPane('clouds-sat').style.zIndex = 320;
    map.getPane('clouds-sat').style.pointerEvents = 'none';

    const layer = new SatLayer(WMS_URL, {
      pane: 'clouds-sat',
      layers: WMS_LAYER,
      styles: '',
      format: 'image/png',
      transparent: true,
      version: '1.3.0',
      opacity: 0.85,
      attribution: 'Cloud imagery: <a href="https://view.eumetsat.int/">EUMETSAT</a>',
    });

    let _frame = null;

    function setTime(date) {
      const frame = frameFor(date);
      if (frame === _frame) return;
      _frame = frame;
      layer.setParams({ time: frame });
    }

    function frame() {
      return _frame;
    }

    // Returns the 0-100 index the layer paints (cloud-top coldness, not cloud fraction); null
    // outside the ring or before the tile is drawn.
    function sampleAt(lat, lng) {
      const z = Math.round(map.getZoom());
      const p = map.project(L.latLng(lat, lng).wrap(), z);
      const n = Math.pow(2, z);
      const tx = ((Math.floor(p.x / 256) % n) + n) % n;
      const ty = Math.floor(p.y / 256);
      const raw = _values.get(z + '/' + tx + '/' + ty);
      if (!raw) return null;
      const lum = raw[(Math.floor(p.y) & 255) * 256 + (Math.floor(p.x) & 255)];
      if (!lum) return null;
      return Math.round((alphaFor(lum) / 255) * 100);
    }

    return { layer, setTime, covers, frame, sampleAt };
  }

  return { create };
})();
