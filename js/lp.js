/**
 * lp.js — Light pollution lookup from Lorenz binary tiles.
 *
 * Each 5°×5° tile holds 600×600 grid points (1/120° step) as gzip-compressed Int8 deltas.
 */

const LightPollution = (() => {
  const BINARY_BASE = 'https://djlorenz.github.io/astronomy/binary_tiles';

  // Zone bounds as a brightness ratio.
  const ZONES = [
    { zone: '0', min: 0, max: 0.01, color: '#000000' },
    { zone: '1a', min: 0.01, max: 0.06, color: '#222222' },
    { zone: '1b', min: 0.06, max: 0.11, color: '#424242' },
    { zone: '2a', min: 0.11, max: 0.19, color: '#142f72' },
    { zone: '2b', min: 0.19, max: 0.33, color: '#2154d8' },
    { zone: '3a', min: 0.33, max: 0.58, color: '#0f5714' },
    { zone: '3b', min: 0.58, max: 1.0, color: '#1fa12a' },
    { zone: '4a', min: 1.0, max: 1.73, color: '#6e641e' },
    { zone: '4b', min: 1.73, max: 3.0, color: '#b8a625' },
    { zone: '5a', min: 3.0, max: 5.2, color: '#bf641e' },
    { zone: '5b', min: 5.2, max: 9.0, color: '#fd9650' },
    { zone: '6a', min: 9.0, max: 15.59, color: '#fb5a49' },
    { zone: '6b', min: 15.59, max: 27.0, color: '#fb998a' },
    { zone: '7a', min: 27.0, max: 46.77, color: '#a0a0a0' },
    { zone: '7b', min: 46.77, max: Infinity, color: '#f2f2f2' },
  ];

  // Years the atlas publishes, oldest first.
  const YEARS = [2016, 2020, 2022, 2023, 2024, 2025];

  // The atlas year for a date: the latest one published in or before its year, the first one for
  // any earlier date.
  function yearFor(date) {
    const y = date.getUTCFullYear();
    let pick = YEARS[0];
    for (const yr of YEARS) if (yr <= y) pick = yr;
    return pick;
  }

  // Key `${tileX}_${tileY}_${year}` → ungzipped Int8Array of the whole tile.
  const _tileCache = new Map();

  // Key → callbacks awaiting the tile's single in-flight download.
  const _tileWaiters = new Map();

  function mod(n, m) {
    return ((n % m) + m) % m;
  }

  function zoneInfo(br) {
    for (const z of ZONES) {
      if (br < z.max) return z;
    }
    return ZONES[ZONES.length - 1];
  }

  function roundBrightness(b) {
    if (b < 0.1) return b.toFixed(3);
    if (b < 3) return b.toFixed(2);
    return b.toFixed(1);
  }

  function compressed2full(x) {
    return (5.0 / 195.0) * (Math.exp(0.0195 * x) - 1.0);
  }

  function brightnessToMpsas(br) {
    return 22.0 - 2.5 * Math.log10(1.0 + br);
  }

  // Decode one point by summing deltas; ix and iy are 1-based grid indices (1..600).
  function _valueAt(data, ix, iy) {
    const firstNumber = 128 * data[0] + data[1];
    let change = 0;
    for (let i = 1; i < iy; i++) change += data[600 * i + 1];
    for (let i = 1; i < ix; i++) change += data[600 * (iy - 1) + 1 + i];
    return firstNumber + change;
  }

  function _tileKey(tileX, tileY, year) {
    return `${tileX}_${tileY}_${year}`;
  }

  function _decodeResult(data, ix, iy, lat, lng, year) {
    const compressed = _valueAt(data, ix, iy);
    const ratio = compressed2full(compressed);
    const mpsas = brightnessToMpsas(ratio);
    const zi = zoneInfo(ratio);
    return { lat, lng, outOfBounds: false, ratio, mpsas, zone: zi.zone, zoneColor: zi.color, year };
  }

  // Downloads and ungzips a tile once; concurrent requests for the same key join the download
  // already in flight. cb(err, data).
  function _loadTile(tileX, tileY, year, cb) {
    const key = _tileKey(tileX, tileY, year);
    const waiting = _tileWaiters.get(key);
    if (waiting) {
      waiting.push(cb);
      return;
    }
    _tileWaiters.set(key, [cb]);

    function finish(err, data) {
      const cbs = _tileWaiters.get(key) || [];
      _tileWaiters.delete(key);
      for (const fn of cbs) fn(err, data);
    }

    const xhr = new XMLHttpRequest();
    xhr.responseType = 'arraybuffer';
    xhr.onload = function () {
      if (xhr.status !== 200) {
        finish(new Error(`HTTP ${xhr.status} fetching LP tile`));
        return;
      }
      let data;
      try {
        data = new Int8Array(pako.ungzip(xhr.response));
      } catch (e) {
        finish(e);
        return;
      }
      _tileCache.set(key, data);
      finish(null, data);
    };
    xhr.onerror = function () {
      finish(new Error('Network error fetching LP tile'));
    };
    xhr.open('GET', `${BINARY_BASE}/${year}/binary_tile_${tileX}_${tileY}.dat.gz`, true);
    xhr.send();
  }

  // Synchronous sample: a result on cache hit; null on a miss (which starts a background
  // fetch) and for out-of-bounds points.
  function sampleAt(lat, lng, year) {
    const lonFromDateLine = mod(lng + 180.0, 360.0);
    const latFromStart = lat + 65.0;
    const tileX = Math.floor(lonFromDateLine / 5.0) + 1;
    const tileY = Math.floor(latFromStart / 5.0) + 1;
    if (tileY < 1 || tileY > 28) return null;

    const key = _tileKey(tileX, tileY, year);
    const cached = _tileCache.get(key);
    if (cached) {
      const ix = Math.round(120 * (lonFromDateLine - 5.0 * (tileX - 1) + 1 / 240));
      const iy = Math.round(120 * (latFromStart - 5.0 * (tileY - 1) + 1 / 240));
      return _decodeResult(cached, ix, iy, lat, lng, year);
    }

    _loadTile(tileX, tileY, year, () => {});
    return null;
  }

  /**
   * Fetch LP data for a given lat/lng.
   * @param {number} lat   Latitude (-90 to 90)
   * @param {number} lng   Longitude (-180 to 180)
   * @param {number} year  Dataset year
   * @param {function} cb  cb(err, data); data = { lat, lng, ratio, mpsas, zone, zoneColor, year }
   */
  function fetch(lat, lng, year, cb) {
    const lonFromDateLine = mod(lng + 180.0, 360.0);
    const latFromStart = lat + 65.0;

    const tileX = Math.floor(lonFromDateLine / 5.0) + 1;
    const tileY = Math.floor(latFromStart / 5.0) + 1;

    // The atlas covers 65°S to 75°N.
    if (tileY < 1 || tileY > 28) {
      cb(null, { lat, lng, outOfBounds: true });
      return;
    }

    // 1-based grid index within the tile (1..600).
    const ix = Math.round(120 * (lonFromDateLine - 5.0 * (tileX - 1) + 1 / 240));
    const iy = Math.round(120 * (latFromStart - 5.0 * (tileY - 1) + 1 / 240));

    const key = _tileKey(tileX, tileY, year);
    const cached = _tileCache.get(key);
    if (cached) {
      cb(null, _decodeResult(cached, ix, iy, lat, lng, year));
      return;
    }

    _loadTile(tileX, tileY, year, (err, data) => {
      if (err) cb(err);
      else cb(null, _decodeResult(data, ix, iy, lat, lng, year));
    });
  }

  // True while the tile for this in-bounds point is being fetched.
  function isPending(lat, lng, year) {
    const lonFromDateLine = mod(lng + 180.0, 360.0);
    const latFromStart = lat + 65.0;
    const tileX = Math.floor(lonFromDateLine / 5.0) + 1;
    const tileY = Math.floor(latFromStart / 5.0) + 1;
    if (tileY < 1 || tileY > 28) return false;
    return _tileWaiters.has(_tileKey(tileX, tileY, year));
  }

  return { fetch, sampleAt, isPending, YEARS, yearFor, ZONES, zoneInfo, roundBrightness, brightnessToMpsas };
})();
