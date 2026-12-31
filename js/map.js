/**
 * map.js — builds the Leaflet base map and owns all celestial overlay layers.
 *
 * Initialises the map, its pane z-index bands, the day/twilight/moonlight
 * veils, sub-point markers, coordinate grids, and the layer-toggle controls.
 */

// Light-pollution tiles, Lorenz VIIRS, one set per atlas year:
// https://djlorenz.github.io/astronomy/lp/overlay/dark.html
const LORENZ_BASE = 'https://djlorenz.github.io/astronomy/image_tiles/tiles';

// ---- Map Longitude Bounds ----

// Longitude range in degrees east; terminator polygons, fallback shapes, maxBounds derive from it.
const MAP_LNG_WEST = -200;
const MAP_LNG_EAST = 520;

const LNG_STEP = 2; // degrees between terminator samples
const LNG_BUF = 2; // padding beyond map bounds, degrees

// Leaflet map, set by initMap. Never read the bare `map`: the element with id="map" is exposed as
// window.map (an HTMLDivElement).
let _mapRef = null;

// Wraps Leaflet's _updatePosition so a sky-star-popup opens above its anchor, else below, else
// beside it, chosen from the measured card against the map minus the floating toolbars, time bar
// and open sidebars.
(function () {
  var _orig = L.Popup.prototype._updatePosition;
  var DIR_CLASSES = ['popup-dir-bottom', 'popup-dir-left', 'popup-dir-right'];
  var TIP_H = 20,
    GAP = 6,
    MARGIN = 10,
    MIN_ROOM = 120;

  L.Popup.prototype._updatePosition = function () {
    var el = this._container;
    if (el) el.style.removeProperty('--popup-room');
    _orig.call(this);
    if (!this._map || !el) return;
    if (!el.classList.contains('sky-star-popup')) return;

    var anchor = this._map.latLngToContainerPoint(this._latlng);
    var off = L.point(this.options.offset);
    var safe = _safeRect(this._map);
    var pH = el.offsetHeight,
      pW = el.offsetWidth;

    // Vertical room for the card on each side; a side placement also needs the card's width.
    var needW = pW + TIP_H + GAP;
    var room = {
      top: anchor.y + off.y - TIP_H - safe.top,
      bottom: safe.bottom - anchor.y - GAP,
      right: safe.right - anchor.x >= needW ? safe.bottom - safe.top : 0,
      left: anchor.x - safe.left >= needW ? safe.bottom - safe.top : 0,
    };
    var order =
      safe.right - anchor.x >= anchor.x - safe.left
        ? ['top', 'bottom', 'right', 'left']
        : ['top', 'bottom', 'left', 'right'];

    // A card refreshed in place keeps its side while that side still fits, so new content or a
    // pan never makes it hop.
    var key = this._latlng.lat + ',' + this._latlng.lng;
    var dir = el._dirKey === key && room[el._dir] >= pH ? el._dir : null;
    if (!dir) {
      dir = order.find(function (d) {
        return room[d] >= pH;
      });
    }

    // Nothing fits whole: take the side with the most room and let the card scroll inside it.
    if (!dir) {
      dir = order.reduce(function (a, d) {
        return room[d] > room[a] ? d : a;
      });
      var panel = el.querySelector('.star-panel');
      if (panel) {
        var cap = Math.max(MIN_ROOM, panel.offsetHeight - (pH - room[dir]));
        el.style.setProperty('--popup-room', cap + 'px');
        pH = el.offsetHeight;
      }
    }
    el._dir = dir;
    el._dirKey = key;

    DIR_CLASSES.forEach(function (c) {
      el.classList.remove(c);
    });
    var tipCt = el.querySelector('.leaflet-popup-tip-container');

    if (dir === 'top') {
      if (tipCt) {
        tipCt.style.left = '';
        tipCt.style.top = '';
        tipCt.style.marginLeft = '';
      }
      _nudgeH(el, tipCt, safe, pW);
      return;
    }

    el.classList.add('popup-dir-' + dir);

    if (dir === 'bottom') {
      el.style.bottom = -(pH + GAP) + 'px';
      if (tipCt) {
        tipCt.style.left = '';
        tipCt.style.top = '';
        tipCt.style.marginLeft = '';
      }
      _nudgeH(el, tipCt, safe, pW);
    } else {
      var halfH = Math.round(pH / 2);
      var curBottom = parseFloat(el.style.bottom) || 0;
      el.style.bottom = curBottom - halfH + GAP + 'px';
      if (dir === 'right') {
        var curLeft = parseFloat(el.style.left) || 0;
        el.style.left = curLeft + Math.round(pW / 2) + GAP + TIP_H + 'px';
      } else {
        var curLeft2 = parseFloat(el.style.left) || 0;
        el.style.left = curLeft2 - Math.round(pW / 2) - GAP - TIP_H + 'px';
      }
      if (tipCt) {
        tipCt.style.left = '';
        tipCt.style.marginLeft = '';
      }
      _nudgeV(el, tipCt, safe, pH);
    }
  };

  // The part of the map no floating chrome covers, in container pixels, inset by MARGIN. Top
  // controls cover a band along the top, the time bar one along the bottom, and an open sidebar
  // one along its side edge (the bottom edge where it opens as a full-width sheet).
  function _safeRect(map) {
    var box = map.getContainer().getBoundingClientRect();
    var s = { top: 0, bottom: box.height, left: 0, right: box.width };
    var visible = function (r) {
      return (
        r.width > 0 &&
        r.height > 0 &&
        r.right > box.left &&
        r.left < box.right &&
        r.bottom > box.top &&
        r.top < box.bottom
      );
    };
    map
      .getContainer()
      .querySelectorAll('.leaflet-top .leaflet-control')
      .forEach(function (c) {
        var r = c.getBoundingClientRect();
        if (visible(r)) s.top = Math.max(s.top, r.bottom - box.top);
      });
    document.querySelectorAll('#time-bar, .sidebar, .sheet').forEach(function (c) {
      var r = c.getBoundingClientRect();
      if (!visible(r)) return;
      if (r.width > box.width * 0.6) {
        if (r.top + r.height / 2 < box.top + box.height / 2) s.top = Math.max(s.top, r.bottom - box.top);
        else s.bottom = Math.min(s.bottom, r.top - box.top);
      } else if (r.left + r.width / 2 < box.left + box.width / 2) {
        s.left = Math.max(s.left, r.right - box.left);
      } else {
        s.right = Math.min(s.right, r.left - box.left);
      }
    });
    return { top: s.top + MARGIN, bottom: s.bottom - MARGIN, left: s.left + MARGIN, right: s.right - MARGIN };
  }

  function _nudgeH(el, tipCt, safe, pW) {
    var rect = el.getBoundingClientRect();
    var box = el.closest('.leaflet-container').getBoundingClientRect();
    var nudge = 0;
    if (rect.left < box.left + safe.left) nudge = box.left + safe.left - rect.left;
    else if (rect.right > box.left + safe.right) nudge = box.left + safe.right - rect.right;
    if (nudge !== 0) {
      var maxShift = pW / 2 - 24;
      nudge = Math.max(-maxShift, Math.min(maxShift, nudge));
      el.style.left = parseFloat(el.style.left) + nudge + 'px';
      if (tipCt) tipCt.style.marginLeft = parseFloat(tipCt.style.marginLeft || 0) - nudge + 'px';
    } else if (tipCt) {
      tipCt.style.marginLeft = '';
    }
  }

  function _nudgeV(el, tipCt, safe, pH) {
    var rect = el.getBoundingClientRect();
    var box = el.closest('.leaflet-container').getBoundingClientRect();
    var nudge = 0;
    if (rect.top < box.top + safe.top) nudge = box.top + safe.top - rect.top;
    else if (rect.bottom > box.top + safe.bottom) nudge = box.top + safe.bottom - rect.bottom;
    if (nudge !== 0) {
      var maxShift = pH / 2 - 24;
      nudge = Math.max(-maxShift, Math.min(maxShift, nudge));
      el.style.bottom = parseFloat(el.style.bottom) - nudge + 'px';
      if (tipCt) tipCt.style.top = 'calc(50% - ' + nudge + 'px)';
    } else if (tipCt) {
      tipCt.style.top = '';
    }
  }
})();

// Wrap offsets (degrees) whose ±180° span, widened by padDeg (default 0), meets the viewport, so
// SVG path and marker counts stay viewport-bounded.
function visibleWrapsFromBounds(m, padDeg) {
  if (!m || typeof m.getBounds !== 'function') return [0];
  const pad = padDeg || 0;
  const b = m.getBounds();
  const west = b.getWest() - pad,
    east = b.getEast() + pad;
  const ALL = [-720, -360, 0, 360, 720];
  const out = [];
  for (let i = 0; i < ALL.length; i++) {
    const off = ALL[i];
    if (off + 180 >= west && off - 180 <= east) out.push(off);
  }
  return out.length ? out : [0];
}

const T_LNG_START = MAP_LNG_WEST - LNG_BUF;
const T_LNG_END = MAP_LNG_EAST + LNG_BUF;
const T_FALLBACK = [
  [-90, MAP_LNG_WEST],
  [-90, MAP_LNG_EAST],
];

// Degrees of longitude between labels along each terminator line.
const LABEL_LNG_STEP = 60;

// Font size in px for contour and parallel labels.
function _labelFontSize() {
  return 13;
}

// ---- Solar-Position Helpers ----

function _rad(d) {
  return (d * Math.PI) / 180;
}

function _deg(r) {
  return (r * 180) / Math.PI;
}

/** Greenwich Apparent Sidereal Time in degrees; pairs only with RA on the equator of date. */
function _GAST(date) {
  return Astronomy.SiderealTime(Astronomy.MakeTime(date)) * 15; // hours → degrees
}

/**
 * Solar apparent equatorial position of date (EQD): { alpha (RA), delta (Dec) } in radians.
 * MUST rotate GeoVector's J2000 (EQJ) result to EQD, or the RA trails by the accumulated
 * precession and no longer pairs with the of-date `_GAST`.
 */
function _solarPosition(date) {
  const astroTime = Astronomy.MakeTime(date);
  let vec = Astronomy.GeoVector(Astronomy.Body.Sun, astroTime, true);
  vec = Astronomy.RotateVector(Astronomy.Rotation_EQJ_EQD(astroTime), vec);
  const dist = Math.sqrt(vec.x * vec.x + vec.y * vec.y + vec.z * vec.z);
  return {
    alpha: Math.atan2(vec.y, vec.x),
    delta: Math.asin(vec.z / dist),
  };
}

// Small-circle contour around a sub-point with great-circle radius 90° − altThresholdDeg (0 → the
// terminator, −6 → 96°). Returns [[lat, lng], …] for L.polygon, with pole-walk vertices spliced in
// where the cap encloses a pole.
function _computeAltitudeContourAround(centerLat, centerLng, altThresholdDeg, samples, thetas) {
  const dDeg = 90 - altThresholdDeg;
  if (dDeg < 0.001 || dDeg > 180 - 0.001) return [];

  const d = _rad(dDeg);
  const lat0 = _rad(centerLat);
  const lng0 = centerLng;
  const cosD = Math.cos(d);
  const sinD = Math.sin(d);
  const cosLat0 = Math.cos(lat0);
  const sinLat0 = Math.sin(lat0);

  // θ → [lat, lng] on the small circle. Ascending `thetas` (0..2π) replace the uniform sweep; the
  // pole-walk below only inspects consecutive points, so spacing may vary.
  function _capPoint(theta) {
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const sinLat = sinLat0 * cosD + cosLat0 * sinD * cosT;
    const lat = Math.asin(Math.max(-1, Math.min(1, sinLat)));
    const dlng = Math.atan2(sinT * sinD * cosLat0, cosD - sinLat0 * sinLat);
    return [_deg(lat), lng0 + _deg(dlng)];
  }

  const raw = [];
  if (thetas) {
    for (let i = 0; i < thetas.length; i++) raw.push(_capPoint(thetas[i]));
  } else {
    const N = samples || 720;
    for (let i = 0; i <= N; i++) raw.push(_capPoint((i / N) * 2 * Math.PI));
  }

  const enclosesPole = dDeg > 90 - Math.abs(centerLat);
  if (!enclosesPole) return raw;

  const poleLat = centerLat >= 0 ? 90 : -90;

  // Snap pole-walk endpoints to exactly centerLng ± 180 (raw samples fall short, leaving a wedge
  // gap that breaks wrap-copy tiling), then bridge up to the next sample's latitude.
  const eastEdge = centerLng + 180;
  const westEdge = centerLng - 180;
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    out.push(raw[i]);
    if (i + 1 < raw.length) {
      const a = raw[i][1],
        b = raw[i + 1][1];
      if (Math.abs(b - a) > 180) {
        // a near eastEdge walks east→west round the pole; near westEdge, west→east.
        const aIsEast = Math.abs(a - eastEdge) < Math.abs(a - westEdge);
        const aEdge = aIsEast ? eastEdge : westEdge;
        const bEdge = aIsEast ? westEdge : eastEdge;
        out.push([poleLat, aEdge]);
        out.push([poleLat, bEdge]);

        // Bridge: rise from (poleLat, bEdge) to raw[i+1].lat at the exact antimeridian.
        out.push([raw[i + 1][0], bEdge]);
      }
    }
  }

  // The wrap may fall on the closing edge raw[N]→raw[0]; the loop above then inserts no pole walk
  // and auto-close leaves the cap exposed. Polygon fills only: the arcs variant MUST NOT split
  // the closing edge.
  if (out.length >= 2) {
    const lastLng = out[out.length - 1][1];
    const firstLng = out[0][1];
    if (Math.abs(lastLng - firstLng) > 180) {
      const lastIsEast = Math.abs(lastLng - eastEdge) < Math.abs(lastLng - westEdge);
      const lastEdge = lastIsEast ? eastEdge : westEdge;
      const firstEdge = lastIsEast ? westEdge : eastEdge;
      out.push([poleLat, lastEdge]);
      out.push([poleLat, firstEdge]);
    }
  }
  return out;
}

/**
 * Raw small-circle arcs for L.polyline boundaries, split at antimeridian crossings with no
 * pole-walk bridge (it would stroke as a vertical line). Returns Array<Array<[lat, lng]>>: one
 * closed loop when the cap encloses no pole, two open arcs when it encloses one.
 */
function _computeAltitudeContourArcs(centerLat, centerLng, altThresholdDeg, samples, thetas) {
  const dDeg = 90 - altThresholdDeg;
  if (dDeg < 0.001 || dDeg > 180 - 0.001) return [];

  const d = _rad(dDeg);
  const lat0 = _rad(centerLat);
  const lng0 = centerLng;
  const cosD = Math.cos(d);
  const sinD = Math.sin(d);
  const cosLat0 = Math.cos(lat0);
  const sinLat0 = Math.sin(lat0);

  // θ → [lat, lng] on the small circle. Ascending `thetas` (0..2π) replace the uniform sweep; the
  // split below only inspects consecutive points, so spacing may vary.
  function _capPoint(theta) {
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const sinLat = sinLat0 * cosD + cosLat0 * sinD * cosT;
    const lat = Math.asin(Math.max(-1, Math.min(1, sinLat)));
    const dlng = Math.atan2(sinT * sinD * cosLat0, cosD - sinLat0 * sinLat);
    return [_deg(lat), lng0 + _deg(dlng)];
  }

  const raw = [];
  if (thetas) {
    for (let i = 0; i < thetas.length; i++) raw.push(_capPoint(thetas[i]));
  } else {
    const N = samples || 720;
    for (let i = 0; i <= N; i++) raw.push(_capPoint((i / N) * 2 * Math.PI));
  }

  // Split at each antimeridian crossing (|Δlng| > 180°) at the interpolated latitude, so arcs end
  // exactly on centerLng ± 180 and adjacent wrap copies join into one stroke.
  const eastEdge = centerLng + 180;
  const westEdge = centerLng - 180;

  function _splitAtAnti(prev, next) {
    // Returns { latCross, prevEdge, nextEdge }; the caller guarantees |Δlng| > 180.
    const prevIsEast = prev[1] > centerLng;
    const prevEdge = prevIsEast ? eastEdge : westEdge;
    const nextEdge = prevIsEast ? westEdge : eastEdge;

    // Unwrap next.lng onto prev's number line for linear interpolation.
    const nextLngUnwrap = next[1] + (prevIsEast ? 360 : -360);
    const denom = nextLngUnwrap - prev[1];

    // Guard 0/0: with both samples on the antimeridian the crossing is prev itself; this keeps
    // NaN out of L.polyline.
    const t = Math.abs(denom) < 1e-9 ? 0 : (prevEdge - prev[1]) / denom;
    const latCross = prev[0] + (next[0] - prev[0]) * t;
    return { latCross, prevEdge, nextEdge };
  }

  const arcs = [];
  let current = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = raw[i - 1];
    const next = raw[i];
    if (Math.abs(next[1] - prev[1]) > 180) {
      const { latCross, prevEdge, nextEdge } = _splitAtAnti(prev, next);
      current.push([latCross, prevEdge]);
      if (current.length >= 2) arcs.push(current);
      current = [[latCross, nextEdge]];
    }
    current.push(next);
  }

  // Without an in-loop crossing the sweep is one polyline spanning centerLng ± 180, and adjacent
  // wrap copies meet at its ends. Never split raw[N]→raw[0]: both samples sit on the antimeridian,
  // so the interpolation is 0/0.
  if (current.length >= 2) arcs.push(current);
  return arcs;
}

// ---- Viewport-Local Cap Densification ----

// At high zoom one VEIL_CAP_SAMPLES step of the ~90° night cap spans ~111 km and its screen chord
// bows off the true curve. Refine only the θ-range whose chord meets the padded viewport, measured
// in Mercator screen px.
const VEIL_DENSIFY_ZOOM = 13;
const VEIL_DENSIFY_MAX_CHORD_PX = 96;
const VEIL_DENSIFY_MAX_DEPTH = 24;

// Liang–Barsky segment∩AABB test — true when any part of a→b lies inside r.
function _segIntersectsRect(ax, ay, bx, by, r) {
  let t0 = 0,
    t1 = 1;
  const dx = bx - ax,
    dy = by - ay;
  const p = [-dx, dx, -dy, dy];
  const q = [ax - r.minX, r.maxX - ax, ay - r.minY, r.maxY - ay];
  for (let k = 0; k < 4; k++) {
    if (p[k] === 0) {
      if (q[k] < 0) return false;
    } else {
      const t = q[k] / p[k];
      if (p[k] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return true;
}

function _greatCircleDeg(lat1, lng1, lat2, lng2) {
  const a = _rad(lat1),
    b = _rad(lat2);
  const cosC = Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(_rad(lng1 - lng2));
  return _deg(Math.acos(Math.max(-1, Math.min(1, cosC))));
}

// Ascending θ ∈ [0, 2π], dense only where the cap crosses the padded viewport; null at low zoom,
// during playback, or when the ring is far from the viewport. Passed as `thetas` to the two
// contour functions.
function _densifyCapThetas(centerLat, centerLng, altThresholdDeg) {
  const map = window.appMap || window.__map;
  if (!map || map.getZoom() < VEIL_DENSIFY_ZOOM) return null;

  // Playback rebuilds the veil every frame; skip the per-point reprojection then.
  if (typeof TimeState !== 'undefined' && TimeState.isPlaying && TimeState.isPlaying()) return null;
  const dDeg = 90 - altThresholdDeg;
  if (dDeg < 0.001 || dDeg > 180 - 0.001) return null;

  // Reject bands whose ring (great-circle radius dDeg around the sub-point) cannot reach the
  // viewport; center↔corner is the viewport's angular radius. Off-screen wrap copies are pruned
  // by the segment∩rect test below.
  const ctr = map.getCenter();
  const bnd = map.getBounds();
  const vpRadiusDeg = _greatCircleDeg(ctr.lat, ctr.lng, bnd.getNorth(), bnd.getEast()) + 0.1;
  if (Math.abs(_greatCircleDeg(ctr.lat, ctr.lng, centerLat, centerLng) - dDeg) > vpRadiusDeg) return null;

  const d = _rad(dDeg),
    lat0 = _rad(centerLat);
  const cosD = Math.cos(d),
    sinD = Math.sin(d),
    cosLat0 = Math.cos(lat0),
    sinLat0 = Math.sin(lat0);
  function project(theta) {
    const cosT = Math.cos(theta),
      sinT = Math.sin(theta);
    const sinLat = sinLat0 * cosD + cosLat0 * sinD * cosT;
    const lat = Math.asin(Math.max(-1, Math.min(1, sinLat)));
    const dlng = Math.atan2(sinT * sinD * cosLat0, cosD - sinLat0 * sinLat);
    return map.latLngToContainerPoint([_deg(lat), centerLng + _deg(dlng)]);
  }

  // Pad the viewport by one screen on each side so a coarse pan bucket (refreshTimeMasks
  // granularity) never outruns the densified band.
  const size = map.getSize();
  const rect = { minX: -size.x, minY: -size.y, maxX: 2 * size.x, maxY: 2 * size.y };
  const out = [0];
  function refine(ta, pa, tb, pb, depth) {
    if (
      depth < VEIL_DENSIFY_MAX_DEPTH &&
      Math.hypot(pa.x - pb.x, pa.y - pb.y) > VEIL_DENSIFY_MAX_CHORD_PX &&
      _segIntersectsRect(pa.x, pa.y, pb.x, pb.y, rect)
    ) {
      const tm = (ta + tb) / 2,
        pm = project(tm);
      refine(ta, pa, tm, pm, depth + 1);
      refine(tm, pm, tb, pb, depth + 1);
    } else {
      out.push(tb);
    }
  }

  let prevT = 0,
    prevP = project(0);
  for (let i = 1; i <= VEIL_CAP_SAMPLES; i++) {
    const tb = (i / VEIL_CAP_SAMPLES) * 2 * Math.PI,
      pb = project(tb);
    refine(prevT, prevP, tb, pb, 0);
    prevT = tb;
    prevP = pb;
  }
  return out;
}

// Classifies a veil band's night cap against the viewport so the rebuild can skip the 7-wrap hole
// geometry: 'empty' (viewport inside the cap), 'solid' (outside it), 'crossing' (terminator
// crosses; build one wrap copy), 'all' (low zoom or playback). The test is wrap-independent.
function _veilBandCull(antiLat, antiLng, dDeg) {
  const map = window.appMap || window.__map;
  if (!map || map.getZoom() < VEIL_DENSIFY_ZOOM) return { mode: 'all' };
  if (typeof TimeState !== 'undefined' && TimeState.isPlaying && TimeState.isPlaying()) return { mode: 'all' };
  const ctr = map.getCenter();
  const bnd = map.getBounds();
  const vpR = _greatCircleDeg(ctr.lat, ctr.lng, bnd.getNorth(), bnd.getEast());

  // Build the cap before the terminator reaches the viewport edge: a drag only CSS-translates the
  // pane until moveend rebuilds it.
  const reach = vpR * 1.5 + 0.1;
  const D = _greatCircleDeg(ctr.lat, ctr.lng, antiLat, antiLng);
  if (D - dDeg > reach) return { mode: 'solid' };
  if (dDeg - D > reach) return { mode: 'empty' };
  const w0 = Math.round((ctr.lng - antiLng) / 360);
  return { mode: 'crossing', wrap: w0 };
}

// Longitude half-width in degrees of a spherical cap of radius dDeg centred at latitude lat;
// 180 once the cap holds a pole and so spans every longitude.
function _capLngHalfWidth(lat, dDeg) {
  if (Math.abs(lat) + dDeg >= 90) return 180;
  const s = Math.sin(_rad(dDeg)) / Math.cos(_rad(lat));
  return s >= 1 ? 180 : _deg(Math.asin(s));
}

function computeTerminator(date, altDeg) {
  const gst = _GAST(date); // apparent ST (pairs with EQD α below)
  const { alpha, delta } = _solarPosition(date); // both radians, of-date (EQD)
  const sinH = Math.sin(_rad(altDeg));
  const latLngs = [];

  for (let lng = T_LNG_START; lng <= T_LNG_END; lng += LNG_STEP) {
    const H = _rad(gst + lng) - alpha; // hour angle (radians)
    const a = Math.sin(delta);
    const b = Math.cos(delta) * Math.cos(H);
    const C = Math.sqrt(a * a + b * b);

    const sinLat = C > 1e-10 ? sinH / C : sinH >= 0 ? 1 : -1;

    if (sinLat > 1) continue; // perpetual light at this longitude

    let latDeg;
    if (sinLat < -1) {
      latDeg = delta > 0 ? -90 : 90;
    } else {
      const phi = Math.atan2(b, a);
      const asinVal = Math.asin(sinLat);
      let lat1 = _deg(asinVal - phi);
      if (lat1 >= -90 && lat1 <= 90) {
        latDeg = lat1;
      } else {
        let lat2 = _deg(Math.PI - asinVal - phi);
        if (lat2 > 90) lat2 -= 360;
        if (lat2 < -90) lat2 += 360;
        latDeg = Math.max(-90, Math.min(90, lat2));
      }
    }
    latLngs.push([latDeg, lng]);
  }

  if (latLngs.length < 2) return [];

  // Close polygon at the dark pole across the full computed longitude span.
  if (delta > 0) {
    latLngs.push([-90, T_LNG_END]);
    latLngs.push([-90, T_LNG_START]);
  } else {
    latLngs.push([90, T_LNG_END]);
    latLngs.push([90, T_LNG_START]);
  }
  return latLngs;
}

// Adds contour-style labels along a terminator line to labelGroup. linePts excludes the two
// pole-closure points.
function placeLabels(linePts, text, labelGroup) {
  if (linePts.length < 2) return;

  for (let lng = MAP_LNG_WEST + LABEL_LNG_STEP; lng < MAP_LNG_EAST; lng += LABEL_LNG_STEP) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < linePts.length; i++) {
      const d = Math.abs(linePts[i][1] - lng);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestDist > LNG_STEP * 2) continue;

    // Tangent from neighbours two points away, for smoothness.
    const prev = linePts[Math.max(0, bestIdx - 2)];
    const next = linePts[Math.min(linePts.length - 1, bestIdx + 2)];
    const dx = next[1] - prev[1];
    const dy = next[0] - prev[0];
    let perpDeg = (Math.atan2(dy, dx) * 180) / Math.PI;

    // Keep text upright.
    if (perpDeg > 90) perpDeg -= 180;
    if (perpDeg < -90) perpDeg += 180;

    L.marker(linePts[bestIdx], {
      icon: L.divIcon({
        className: 'terminator-label',
        html: `<span style="transform:rotate(${perpDeg.toFixed(1)}deg);font-size:${_labelFontSize()}px">${text}</span>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16],
      }),
      interactive: false,
      keyboard: false,
    }).addTo(labelGroup);
  }
}

// ---- Subsolar / Antisolar Points and Parallels ----

function fmtLat(deg) {
  const abs = Math.abs(deg).toFixed(2);
  return deg >= 0 ? abs + '°N' : abs + '°S';
}

/** Subsolar point (sun at zenith).  Returns { lat, lng } with lng in [0, 360). */
function computeSubsolarPoint(date) {
  const gst = _GAST(date); // apparent ST (pairs with EQD α below)
  const { alpha, delta } = _solarPosition(date); // of-date (EQD)
  const raw = _deg(alpha) - gst;
  return {
    lat: _deg(delta),
    lng: ((raw % 360) + 360) % 360,
  };
}

function computeAntisolarPoint(date) {
  const ss = computeSubsolarPoint(date);
  return { lat: -ss.lat, lng: ss.lng + 180 };
}

/** Antipode of a body's sub-point (lat = dec, lng = ra − gmst); ra, dec, gmst in degrees. */
function antiCelestialPoint(ra, dec, gmst) {
  let subLng = ra - gmst;
  subLng = GeoUtils.normLng(subLng);
  let antiLng = subLng + 180;
  antiLng = GeoUtils.normLng(antiLng);
  return { lat: -dec, lng: antiLng };
}

/** Subsolar parallel — fixed-latitude line spanning the full map longitude range. */
function computeSubsolarParallel(centerDate) {
  const ss = computeSubsolarPoint(centerDate);
  return [
    [ss.lat, MAP_LNG_WEST],
    [ss.lat, MAP_LNG_EAST],
  ];
}

/** Antisolar parallel — fixed-latitude line spanning the full map longitude range. */
function computeAntisolarParallel(centerDate) {
  const anti = computeAntisolarPoint(centerDate);
  return [
    [anti.lat, MAP_LNG_WEST],
    [anti.lat, MAP_LNG_EAST],
  ];
}

/** Places a circleMarker copy at every wrapped longitude inside the map bounds. */
function placeWrappedCircles(lat, lng, optsCore, optsGlow, group, tooltipText, onClick) {
  group.clearLayers();
  const wraps = visibleWrapsFromBounds(_mapRef);
  for (const off of wraps) {
    const wLng = lng + off;
    if (wLng >= MAP_LNG_WEST && wLng <= MAP_LNG_EAST) {
      if (optsGlow) {
        const glowOpts = Object.assign({}, optsGlow, { interactive: false });
        L.circleMarker([lat, wLng], glowOpts).addTo(group);
      }
      const coreOpts = Object.assign({ bubblingMouseEvents: false }, optsCore);
      const core = L.circleMarker([lat, wLng], coreOpts).addTo(group);
      if (tooltipText) {
        core.bindTooltip(tooltipText, {
          direction: 'top',
          offset: [0, -8],
          opacity: 0.92,
          className: 'celestial-tooltip',
        });
      }
      if (onClick) {
        core.on('click', function (ev) {
          L.DomEvent.stopPropagation(ev);
          onClick();
        });
      }
    }
  }
}

/** Places wrapped copies of a phase-planet divIcon marker (inline SVG), as placeWrappedCircles. */
function placeWrappedPhaseIcons(lat, lng, iconHtml, group, tooltipText, onClick, iconSize, onContextMenu) {
  group.clearLayers();
  const sz = iconSize || [28, 28];

  lng = GeoUtils.normLng(lng);
  const wraps = visibleWrapsFromBounds(_mapRef);
  for (const off of wraps) {
    const wLng = lng + off;
    if (wLng >= MAP_LNG_WEST && wLng <= MAP_LNG_EAST) {
      const interactive = !!tooltipText || !!onClick || !!onContextMenu;
      const marker = L.marker([lat, wLng], {
        icon: L.divIcon({
          className: 'phase-planet-icon',
          html: iconHtml,
          iconSize: sz,
          iconAnchor: [sz[0] / 2, sz[1] / 2],
        }),
        interactive: interactive,
        keyboard: false,
        bubblingMouseEvents: false,
      }).addTo(group);
      if (tooltipText) {
        marker.bindTooltip(tooltipText, {
          direction: 'top',
          offset: [0, -(sz[1] / 2 + 4)],
          opacity: 0.92,
          className: 'celestial-tooltip',
        });
      }
      if (onClick) {
        marker.on('click', function (ev) {
          L.DomEvent.stopPropagation(ev);
          onClick(ev);
        });
      }
      if (onContextMenu) {
        marker.on('contextmenu', function (ev) {
          L.DomEvent.stopPropagation(ev);
          if (ev.originalEvent) ev.originalEvent.preventDefault();
          onContextMenu(ev);
        });
      }
    }
  }
}

const BODY_RENDERERS = {};

// Screen px a body's name label can reach beyond its centre, glyph run included.
const BODY_LABEL_REACH_PX = 120;

// Shared body canvas, assigned in initMap.
let _bodyCanvas = null;

/**
 * Places a luminosity-model body, wrapped across the date line: glow, glare and core go on the
 * shared body canvas; the footprint disk and name label stay DOM markers.
 * @param {object|null} glowSpec { coreR, glowR, glareR, coreCol, tint, alpha }
 * @param {object|null} diskHtml { html, size | width + height }
 * @param {string} bodyId canvas registry key, e.g. 'sun', 'io'
 * @param {number} zKey geocentric distance in AU
 */
function placeWrappedLumBody(
  lat,
  lng,
  coreOpts,
  glowSpec,
  diskHtml,
  group,
  tooltipText,
  onClick,
  onContextMenu,
  labelSymbol,
  bodyId,
  zKey
) {
  group.clearLayers();

  // Callers pass lng in [0, 360); visibleWrapsFromBounds uses the [off−180, off+180] convention, so
  // normalise to [-180, 180] or western-hemisphere viewports lose the body.
  lng = GeoUtils.normLng(lng);
  const _bodyPane = coreOpts.pane || undefined;

  let _diskR = 0;
  if (diskHtml) {
    const dw = diskHtml.width || diskHtml.size;
    const dh = diskHtml.height || diskHtml.size;
    _diskR = Math.max(dw || 0, dh || 0) / 2;
  }

  // The canvas projects every world-wrap copy itself, so register one descriptor at the normalised
  // position. hitR covers the whole disc so a click anywhere on the body registers.
  if (bodyId && _bodyCanvas) {
    const hasGlow = glowSpec && (glowSpec.glowR > glowSpec.coreR || glowSpec.glareR > 0);
    _bodyCanvas.setBody(bodyId, {
      lat,
      lng,
      zKey: zKey != null ? zKey : 0,
      glow: hasGlow
        ? {
            glowR: glowSpec.glowR,
            glareR: glowSpec.glareR,
            coreR: glowSpec.coreR,
            coreCol: glowSpec.coreCol,
            tint: glowSpec.tint,
            alpha: glowSpec.alpha,
          }
        : null,
      core:
        coreOpts.radius > 0 && coreOpts.fillOpacity > 0
          ? { r: coreOpts.radius, color: coreOpts.fillColor, alpha: coreOpts.fillOpacity }
          : null,
      hitR: Math.max(coreOpts.radius || 4, _diskR),
      group,
      onClick: onClick || null,
      onContextMenu: onContextMenu || null,
      tooltipText: tooltipText || null,

      // The canvas draws neither of these; the globe view reads them.
      disk: diskHtml || null,
      label: labelSymbol || null,
    });
  }

  // Widen the wrap test by the disk radius plus a name label's width: a copy whose centre sits just
  // past the viewport edge still owns the part of its disk or label that reaches in.
  const padPx = _diskR + BODY_LABEL_REACH_PX;
  const padDeg = _mapRef ? (padPx * 360) / (256 * Math.pow(2, _mapRef.getZoom())) : 0;
  const wraps = visibleWrapsFromBounds(_mapRef, padDeg);
  for (const off of wraps) {
    const wLng = lng + off;
    if (wLng < MAP_LNG_WEST || wLng > MAP_LNG_EAST) continue;

    // Footprint disk / engraving icon (high zoom): non-interactive, the canvas owns the click.
    if (diskHtml) {
      const dw = diskHtml.width || diskHtml.size;
      const dh = diskHtml.height || diskHtml.size;
      const diskOpts = {
        icon: L.divIcon({
          className: 'lum-disk-icon',
          html: diskHtml.html,
          iconSize: [dw, dh],
          iconAnchor: [dw / 2, dh / 2],
        }),
        interactive: false,
        keyboard: false,
        bubblingMouseEvents: false,
      };
      if (_bodyPane) diskOpts.pane = _bodyPane;
      L.marker([lat, wLng], diskOpts).addTo(group);
    }

    // Name label in the label pane. DOM, so its text stays selectable and the label collider
    // can measure it.
    if (labelSymbol && _bodyPane) {
      let labelR = coreOpts.radius || 4;
      if (glowSpec) labelR = Math.max(labelR, glowSpec.glowR || 0);
      if (_diskR) labelR = Math.max(labelR, _diskR);
      const gap = 4;
      L.marker([lat, wLng], {
        icon: L.divIcon({
          className: 'body-symbol-label',
          html: labelSymbol,
          // iconSize null sizes the wrapper to its text so the label collider can measure it;
          // [0, 0] would make the collider skip it.
          iconSize: null,
          iconAnchor: [-(labelR + gap), 7],
        }),
        pane: _bodyPane + '-label',
        interactive: false,
        keyboard: false,
        bubblingMouseEvents: false,
      }).addTo(group);
    }
  }

  if (_bodyCanvas) _bodyCanvas.redraw();
}

// Drops every body except the Sun at the start of a full planet/moon refresh, so a body the
// refresh does not re-add leaves no stale glow.
function bodyCanvasBeginPass() {
  if (_bodyCanvas) _bodyCanvas.removeAllExcept(['sun']);
}

// ---- Veil Constants and Horizon Thresholds ----

// Fill opacity for the body-visible mask from apparent magnitude: bright bodies get a deeper wash,
// dim ones the floor.
function visFillAlpha(mag) {
  const FLOOR = 0.06;
  const CEIL = 0.2;
  if (!Number.isFinite(mag)) return FLOOR;

  // mag −27 → 1, +5 → 0
  const t = Math.max(0, Math.min(1, (5 - mag) / 32));
  return FLOOR + (CEIL - FLOOR) * t;
}

// VEIL_OUTER_RING MUST enclose every hole wrap copy, so pole-walk segments at lat ±90 stay
// interior and the even-odd fill has no coincident edges.
const VEIL_OUTER_RING = [
  [-90.5, -1080],
  [-90.5, 1440],
  [90.5, 1440],
  [90.5, -1080],
];

// w ∈ {−3..+3}: 7 copies tile the world for any anti-body lng.
const VEIL_WRAP_RANGE = 3;

// Night-cap circle resolution for the veil polygons. The cap is zoom-independent, so the count
// must suit low zoom, while every vertex of all 7 wrap copies is reprojected on each viewreset.
const VEIL_CAP_SAMPLES = 360;

// Geocentric center-altitude at which the apparent upper limb touches the horizon, matching
// Astronomy.SearchRiseSet. The horizontal-parallax term reconciles the geocentric contour with
// topocentric rise/set; for the Moon it can turn positive, hence moonHorizonDeg's pole guard.
const _EARTH_R_KM = 6378.137,
  _SUN_R_KM = 695700,
  _MOON_R_KM = 1737.4;
const _REFRACTION_DEG = 34 / 60; // standard horizon refraction

// Threshold in degrees for a body at geocentric distance distKm with physical radius radiusKm.
function _horizonDeg(distKm, radiusKm) {
  const SD = (Math.asin(radiusKm / distKm) * 180) / Math.PI; // angular semidiameter
  const HP = (Math.asin(_EARTH_R_KM / distKm) * 180) / Math.PI; // horizontal parallax
  return -_REFRACTION_DEG - SD + HP;
}

function _bodyDistKm(body, date) {
  const v = Astronomy.GeoVector(body, Astronomy.MakeTime(date), true);
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) * 149597870.7; // AU → km
}

// Sun threshold ≈ −0.83°, always negative: the anti-sun cap radius 90+T stays under 90°, so no
// pole guard is needed.
function sunHorizonDeg(date) {
  return _horizonDeg(_bodyDistKm(Astronomy.Body.Sun, date), _SUN_R_KM);
}

// Moon geo-vector shared by moonHorizonDeg and antiMoonPoint within one getBands call. Keyed by
// Date object identity: getBands passes the same live Date throughout one synchronous redraw.
let _moonVecCache = null;

function _getMoonVec(date) {
  if (_moonVecCache && _moonVecCache.date === date) return _moonVecCache;
  const t = Astronomy.MakeTime(date);
  let v = Astronomy.GeoVector(Astronomy.Body.Moon, t, true);
  v = Astronomy.RotateVector(Astronomy.Rotation_EQJ_EQD(t), v);
  const r = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  _moonVecCache = { date, v, r };
  return _moonVecCache;
}

// Moon threshold ≈ +0.10° (parallax-dominated). Pole guard: clamp T ≤ |dec| − 0.05 so the anti-moon
// cap (radius 90+T) encloses at most one pole (Case B), never both (Case C). dec is of-date (EQD)
// to match antiMoonPoint's sub-point.
function moonHorizonDeg(date) {
  const { v, r } = _getMoonVec(date);
  const decDeg = (Math.asin(v.z / r) * 180) / Math.PI;
  const T = _horizonDeg(r * 149597870.7, _MOON_R_KM);
  return Math.min(T, Math.abs(decDeg) - 0.05);
}

// Placeholders for the first band of the static day/moon style arrays; _withHorizon and
// _moonlightStylesFor inject the real per-date threshold.
const SUN_HORIZON_DEG = -0.833;
const MOON_HORIZON_DEG = -0.825;

// lineGroup → { pool, fill, fillGroup }: the paths one visibility range keeps across redraws.
const _visRangeState = new WeakMap();

// lineGroup → the range it shows, for the globe view: sub-point, altitude threshold and colours.
const _visRangeSpecs = new Map();

// Draws where a body is above the horizon: a boundary polyline in cfg.color (lineGroup) and a
// body-vis fill, the world rectangle minus the night-cap holes (fillGroup). antiPoint = {lat, lng}
// is the anti-body sub-point. Each call moves the previous range's SVG paths; MUST NOT clearLayers.
function drawVisibilityRange(antiPoint, cfg, mag, lineGroup, fillGroup, opts) {
  let state = _visRangeState.get(lineGroup);
  if (!state) {
    state = { pool: GeoUtils.createPolylinePool(lineGroup), fill: null, fillGroup };
    _visRangeState.set(lineGroup, state);
  }
  state.pool.begin();
  const clearFill = () => {
    if (state.fill) state.fillGroup.removeLayer(state.fill);
    state.fill = null;
  };
  if (!antiPoint || !Number.isFinite(antiPoint.lat) || !Number.isFinite(antiPoint.lng)) {
    state.pool.end();
    clearFill();
    return;
  }
  const color = cfg.color || '#cbd5e1';

  // opts.fillOpacity overrides the magnitude-derived alpha.
  const fillOpacity = opts && opts.fillOpacity != null ? opts.fillOpacity : visFillAlpha(mag);
  const lineStyle = {
    weight: 3,
    color: color,
    opacity: 0.85,
    smoothFactor: 0,
    noClip: true,
    interactive: false,
  };
  const fillStyle = {
    pane: 'body-vis',
    stroke: false,
    fillColor: color,
    fillOpacity: fillOpacity,
    fillRule: 'evenodd',
    smoothFactor: 0,
    noClip: true, // clipping would chop the polar extremes
    interactive: false,
  };

  // The Sun passes opts.altThreshold = sunHorizonDeg(date) so its edge matches almanac sunrise.
  const alt = opts && opts.altThreshold != null ? opts.altThreshold : 0;
  _visRangeSpecs.set(lineGroup, { lat: -antiPoint.lat, lng: antiPoint.lng + 180, alt, color, fill: fillOpacity });

  // The rings run around the anti-body point, where the body's altitude changes sign.
  const antiAlt = -alt;

  // Per wrap copy, `holes` are pole-walked closed rings for the fill; `arcs` carry no bridge
  // vertices, so the pole walk never strokes as a vertical line.
  const holes = [];
  const arcs = [];
  for (let w = -VEIL_WRAP_RANGE; w <= VEIL_WRAP_RANGE; w++) {
    const cLng = antiPoint.lng + w * 360;
    const thetas = _densifyCapThetas(antiPoint.lat, cLng, antiAlt);
    const hole = _computeAltitudeContourAround(antiPoint.lat, cLng, antiAlt, undefined, thetas);
    if (hole.length >= 3) holes.push(hole);
    const arcSet = _computeAltitudeContourArcs(antiPoint.lat, cLng, antiAlt, undefined, thetas);
    for (const a of arcSet) if (a.length >= 2) arcs.push(a);
  }
  if (!holes.length) {
    state.pool.end();
    clearFill();
    return;
  }

  // Fill: the outer ring minus every hole copy.
  const rings = [VEIL_OUTER_RING].concat(holes);
  if (state.fill) {
    state.fill.setLatLngs(rings);
    const o = state.fill.options;
    if (o.fillColor !== color || o.fillOpacity !== fillOpacity) state.fill.setStyle({ fillColor: color, fillOpacity });
  } else {
    state.fill = L.polygon(rings, fillStyle).addTo(fillGroup);
  }

  // Boundary: one polyline per arc, so the bridge vertices in `holes` never enter the stroke.
  for (const arc of arcs) state.pool.line(arc, lineStyle);
  state.pool.end();
}

// ---- Map Initialisation ----

// The longitude whose standard time is the browser's: a first view near the reader that needs no
// permission. Summer time only lowers getTimezoneOffset, so the larger of the two is standard.
function _timezoneLng() {
  const y = new Date().getFullYear();
  const std = Math.max(new Date(y, 0, 1).getTimezoneOffset(), new Date(y, 6, 1).getTimezoneOffset());
  return -std / 4;
}

function initMap() {
  const _t =
    typeof I18n !== 'undefined'
      ? I18n.t.bind(I18n)
      : function (k) {
          return k;
        };

  // Set while the white day veil is on the map. Read by buildSunOpts, passed to Planets via
  // setDayMode, and gates the CSS rules under the body.day-mask-active class.
  let _dayModeActive = false;

  // Every pane's SVG renderer repaints only on moveend, so the default 0.1 slack lets a drag
  // outrun it and cut each line at the old edge. Half a viewport per side matches the canvas
  // layers' oversize. Set before the map exists: renderers are created per pane on first use.
  L.SVG.mergeOptions({ padding: 0.5 });

  const map = L.map('map', {
    zoomControl: false,
    doubleClickZoom: false,
    maxBounds: [
      [-90, MAP_LNG_WEST],
      [90, MAP_LNG_EAST],
    ],
    maxBoundsViscosity: 1.0,
    minZoom: 3,
  }).setView([35, _timezoneLng()], 4);
  _mapRef = map; // read by visibleWrapsFromBounds()

  // Attributes each canvas layer's reposition and repaint to a named bucket. The three veil
  // instances share one prototype and therefore one bucket.
  if (Perf.on) {
    const timed = [
      ['sky', SkyCanvasLayer],
      ['dso', DsoCanvasLayer],
      ['body', BodyCanvasLayer],
      ['veil', VeilCanvasLayer],
      ['starlight', typeof StarlightCanvasLayer !== 'undefined' ? StarlightCanvasLayer : null],
    ];
    for (const [name, ctor] of timed) {
      if (!ctor) continue;
      Perf.instrument(ctor.prototype, '_reset', 'canvas:' + name + ':reset');
      Perf.instrument(ctor.prototype, '_doRedraw', 'canvas:' + name + ':draw');
    }
  }

  // The auto-flip patch (_updatePosition) recomputes only on zoom/viewreset, so a pure-pan
  // fly-to would leave the popup clipped. Re-run it once the movement ends.
  map.on('popupopen', function (e) {
    const el = e.popup._container;
    if (!el || !el.classList.contains('sky-star-popup')) return;
    map.once('moveend', function () {
      if (e.popup._map && e.popup._updatePosition) e.popup._updatePosition();
    });
  });

  // Leaflet labels the close button in English; data-i18n-aria relabels it on a locale switch.
  map.on('popupopen', function (e) {
    const btn = e.popup._closeButton;
    if (!btn) return;
    btn.dataset.i18nAria = 'map.popup_close';
    btn.setAttribute('aria-label', I18n.t('map.popup_close'));
  });

  L.control.zoom({ position: 'topright' }).addTo(map);

  if (typeof Places !== 'undefined' && Places.mountSearchBox) {
    Places.mountSearchBox(map);
  }

  // Multiply overlay: suppresses baked-in basemap labels (bright pixels) without darkening land.
  // It lives inside shadowPane, isolated, so the blend never reaches data layers.
  const mulEl = document.createElement('div');
  mulEl.className = 'map-multiply';

  const mulTileEl = document.createElement('div');
  mulTileEl.className = 'map-multiply-tile';

  const maskEl = document.createElement('div');
  maskEl.className = 'map-mask';
  map.getContainer().appendChild(maskEl);

  const sheenEl = document.createElement('div');
  sheenEl.className = 'map-sheen';
  map.getContainer().appendChild(sheenEl);

  let _lpLayerActive = false;
  function updateMaskOpacity() {
    if (_lpLayerActive) {
      maskEl.style.display = 'none';
      return;
    }
    maskEl.style.display = '';
    const z = map.getZoom();

    // Linear ramp: 0.22 at z≤3 down to 0.06 at z≥8.
    const a = Math.max(0.06, Math.min(0.22, 0.22 - ((z - 3) * (0.22 - 0.06)) / 5));
    maskEl.style.backgroundColor = `rgba(6,9,18,${a.toFixed(3)})`;
  }
  updateMaskOpacity();
  map.on('zoomend', updateMaskOpacity);

  // Pane z-index reference: a new pane must stay inside its band and be listed here. Each body's
  // glow pane is its core pane minus one; Sun / Mercury / Venus are re-sorted every tick by
  // updateInnerBodyZOrder() so transits and superior conjunctions occlude correctly.
  //
  // 50    tilePane — base map tiles
  // 80    day-brighten — soft-light blend on the day-side basemap
  //
  // 100-199  overlayPane(101), shadowPane(102), lp(150)
  //   180    body-vis — celestial-body visible-range fills
  //   190    ecliptic-hit — micro-tick hover bands, below the stars so bodies
  //          and stars keep click priority
  // 200-299  aurora(200)
  // 300-399  Cloud cover — one toggle, one source tier attached at a time
  //   300    clouds-clim — monthly cloud climatology
  //   310    clouds-fcst — Open-Meteo forecast, bilinear canvas
  //   320    clouds-sat — geostationary-ring IR remapped to a white wash,
  //          above the forecast so an observation wins where it has pixels
  //
  // 500-599  Deep-sky icons and frames, all BELOW the twilight mask
  //   500    milkyway
  //   505    sky-bounds, sky-lines
  //   508    asterism
  //          sky-bounds, sky-lines, asterism, sky-labels and asterism-top each hold a child
  //          pane named <parent>-drift with no z-index of its own; time steps translate it
  //   510    starlight — integrated-starlight underlight
  //   520    sky-stars
  //   521    dso-canvas — DsoCanvasLayer symbols
  //   522-599  reserved
  //
  // 600-699  Labels and reference lines, split by the veil pair
  //   below the veil, so daylight covers them:
  //     600  sky-labels
  //     602  asterism-top
  //   the veil pair:
  //     611  moonlight-mask
  //     612  twilight-mask
  //   above the veil, so they stay readable in daylight:
  //     615  equator
  //     616  galactic-equator
  //     617  lunar-path
  //     618  ecliptic
  //     619  body-trajectory — motion-trajectory ribbons
  //     620  equator-labels
  //     621  galactic-equator-labels
  //     622  lunar-path-labels
  //     623  ecliptic-labels
  //     624  small-body-labels — comet and asteroid names, above the lines they cross
  //     626  meteor-labels
  //     627  observer-greatcircle — locked-body great-circle lines
  //     628  eclipse-shadow-fill — hatched live solar-eclipse shadow (canvas)
  //     629  eclipse-curves
  //     630  eclipse-curves-points — greatest-eclipse marker
  //     631-699  reserved
  //
  // 700   body-trajectory-markers — disk + time markers, kept below every body
  //       pane so a body's own disk and label always win over a trajectory
  //       marker it happens to pass
  // 719   body-canvas — all bodies' glow + core in one bitmap, painter-ordered
  //       far to near; disks and labels sit above
  //
  // 720-752  Solar-system bodies, each block label / glow / core
  //   720-728  outer planets (Neptune, Uranus, Saturn), far to near
  //   729-731  body-smoons — Saturn moons (TASS 1.7), just above Saturn
  //   732-734  body-jupiter
  //   735-737  body-jmoons — Galilean moons, just above Jupiter
  //   738-740  body-mars
  //   741-749  Sun / Mercury / Venus dynamic zone, sorted by geocentric
  //            distance each tick (3 z per body)
  //   750-752  body-moon, always closest
  //
  // 800-899  sat(800) — satellites
  // 900-999  observer compass stack, bottom to top:
  //   943    observer-pin — centre pin marker
  //   944    observer-compass — ring + envelope
  //   945    ...-lines — traces, direction and hover rays
  //   946    ...-cardinals — N/E/S/W
  //   947    ...-planet
  //   948    ...-moon
  //   949    ...-sun — glyph + rim
  //   950    ...-fx — hover name + hit targets
  //   951    observer-card — button that opens the pin's card, and the name of the place
  //
  // 1000  markerPane — other Leaflet markers
  // 1900  globe — WebGL globe view; covers every pane above, stays under tooltips and popups, and
  //       holds panes 627 and 943-951 while it is on
  // 2000+ tooltipPane(2000), popupPane(2010)
  //
  // Leaflet's default panes are re-banded: tiles at the bottom, tooltip above all custom layers.
  map.getPane('tilePane').style.zIndex = '50';
  map.getPane('overlayPane').style.zIndex = '101';
  map.getPane('shadowPane').style.zIndex = '102';
  map.getPane('markerPane').style.zIndex = '1000';
  map.getPane('tooltipPane').style.zIndex = '2000';
  map.getPane('popupPane').style.zIndex = '2010';

  // Each block is label / glow / core. A satellite group sits just above its parent planet, so
  // z-order handles occlusion; updateInnerBodyZOrder() re-sorts Sun / Mercury / Venus (741–749).
  const BODY_PANES = [
    ['body-neptune-label', 720],
    ['body-neptune-glow', 721],
    ['body-neptune', 722],
    ['body-uranus-label', 723],
    ['body-uranus-glow', 724],
    ['body-uranus', 725],
    ['body-saturn-label', 726],
    ['body-saturn-glow', 727],
    ['body-saturn', 728],
    ['body-smoons-label', 729],
    ['body-smoons-glow', 730],
    ['body-smoons', 731],
    ['body-jupiter-label', 732],
    ['body-jupiter-glow', 733],
    ['body-jupiter', 734],
    ['body-jmoons-label', 735],
    ['body-jmoons-glow', 736],
    ['body-jmoons', 737],
    ['body-mars-label', 738],
    ['body-mars-glow', 739],
    ['body-mars', 740],
    ['body-sun-label', 741],
    ['body-sun-glow', 742],
    ['body-sun', 743],
    ['body-mercury-label', 744],
    ['body-mercury-glow', 745],
    ['body-mercury', 746],
    ['body-venus-label', 747],
    ['body-venus-glow', 748],
    ['body-venus', 749],
    ['body-moon-label', 750],
    ['body-moon-glow', 751],
    ['body-moon', 752],
  ];
  for (const [name, z] of BODY_PANES) {
    if (!map.getPane(name)) {
      map.createPane(name);
      map.getPane(name).style.zIndex = String(z);
      if (name.endsWith('-glow') || name.endsWith('-label')) {
        map.getPane(name).style.pointerEvents = 'none';
      } else {
        BODY_RENDERERS[name] = L.svg({ pane: name }).addTo(map);
      }
    }
  }

  // One canvas (z=719) carries every body's glow and core, painter-ordered for body-vs-body
  // occlusion; footprint disks and name labels stay in the per-body panes above. It draws only
  // the bodies whose Leaflet group is on the map.
  map.createPane('body-canvas');
  map.getPane('body-canvas').style.zIndex = '719';
  map.getPane('body-canvas').style.pointerEvents = 'none';
  _bodyCanvas = new BodyCanvasLayer({ paneName: 'body-canvas' });
  _bodyCanvas.addTo(map);

  // Read by sky.js before it claims a click: the body canvas paints above the star canvas, so a
  // click on a body's disc or glow belongs to the body.
  window.__bodyCanvasHitTest = (point) => !!(_bodyCanvas && _bodyCanvas.hitTest(point, 12));

  map.createPane('lp');
  map.getPane('lp').style.zIndex = '150';
  map.getPane('lp').style.pointerEvents = 'none';

  // Visible-range fills sit below everything interactive so they never intercept clicks.
  map.createPane('body-vis');
  map.getPane('body-vis').style.zIndex = '180';
  map.getPane('body-vis').style.pointerEvents = 'none';

  // Day-brighten uses the twilight-mask geometry with a CSS soft-light blend. It sits between
  // tilePane (50) and overlayPane (101) so the blend backdrop is base tiles only. It follows
  // twilightGroup (Sun layer) and has no checkbox of its own.
  map.createPane('day-brighten');
  map.getPane('day-brighten').style.zIndex = '80';
  map.getPane('day-brighten').style.pointerEvents = 'none';

  // The moonlight-mask (611) sits below twilight-mask (612) so daylight wins. Both are canvas veils
  // (veil-canvas-layer.js) with night-cap holes around the anti-body point.
  map.createPane('moonlight-mask');
  map.getPane('moonlight-mask').style.zIndex = '611';
  map.getPane('moonlight-mask').style.pointerEvents = 'none';

  map.createPane('twilight-mask');
  map.getPane('twilight-mask').style.zIndex = '612';
  map.getPane('twilight-mask').style.pointerEvents = 'none';

  // Grid line, label and eclipse panes (615–630) sit above the twilight mask so reference lines
  // and eclipse paths (eclipse-curves is created in eclipse.js) stay readable in daylight.
  map.createPane('equator');
  map.getPane('equator').style.zIndex = '615';
  map.getPane('equator').style.pointerEvents = 'none';
  map.createPane('ecliptic');
  map.getPane('ecliptic').style.zIndex = '618';
  map.getPane('ecliptic').style.pointerEvents = 'none';

  map.createPane('equator-labels');
  map.getPane('equator-labels').style.zIndex = '620';
  map.getPane('equator-labels').style.pointerEvents = 'none';
  map.createPane('ecliptic-labels');
  map.getPane('ecliptic-labels').style.zIndex = '623';
  map.getPane('ecliptic-labels').style.pointerEvents = 'none';

  map.createPane('small-body-labels');
  map.getPane('small-body-labels').style.zIndex = '624';
  map.getPane('small-body-labels').style.pointerEvents = 'none';

  map.createPane('meteor-labels');
  map.getPane('meteor-labels').style.zIndex = '626';
  map.getPane('meteor-labels').style.pointerEvents = 'none';

  // Both clipPaths hold the same 0° altitude contour (with wrap copies). #lp-night-clip clips the
  // lp pane; #twilight-night-clip clips the label panes and dim planet cores to the night side.
  const lpClipSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  lpClipSvg.style.cssText = 'position:absolute;top:0;left:0;width:100%;height:100%;pointer-events:none;';
  const lpClipDefs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  const lpClipPathEl = document.createElementNS('http://www.w3.org/2000/svg', 'clipPath');
  lpClipPathEl.id = 'lp-night-clip';
  lpClipPathEl.setAttribute('clipPathUnits', 'userSpaceOnUse');
  lpClipDefs.appendChild(lpClipPathEl);
  const twiClipPathEl = document.createElementNS('http://www.w3.org/2000/svg', 'clipPath');
  twiClipPathEl.id = 'twilight-night-clip';
  twiClipPathEl.setAttribute('clipPathUnits', 'userSpaceOnUse');
  lpClipDefs.appendChild(twiClipPathEl);

  // One pre-allocated <polygon> per wrap copy, so pan and zoom only rewrite `points`.
  // _nightRingCache memoizes the ring, which depends only on the antisolar point.
  const _NIGHT_WRAPS = 2 * VEIL_WRAP_RANGE + 1;
  const _lpClipPolys = [];
  const _twiClipPolys = [];
  for (let i = 0; i < _NIGHT_WRAPS; i++) {
    const a = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    a.setAttribute('fill-rule', 'evenodd');
    lpClipPathEl.appendChild(a);
    _lpClipPolys.push(a);
    const b = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    b.setAttribute('fill-rule', 'evenodd');
    twiClipPathEl.appendChild(b);
    _twiClipPolys.push(b);
  }
  const _nightRingCache = { key: '', rings: [] };
  lpClipSvg.appendChild(lpClipDefs);
  map.getContainer().appendChild(lpClipSvg);
  map.getPane('lp').style.clipPath = 'url(#lp-night-clip)';

  // CSS translate of mapPane in px. The lp pane inherits it during a drag, so container-space
  // clip coordinates must be shifted back by it.
  function _getMapPaneOffset() {
    const t = map.getPane('mapPane').style.transform;
    if (!t || t === 'none') return { x: 0, y: 0 };
    const m = t.match(/translate3d\(([^,]+),\s*([^,)]+)/);
    if (!m) return { x: 0, y: 0 };
    return { x: parseFloat(m[1]) || 0, y: parseFloat(m[2]) || 0 };
  }

  // Projects the ring once per frame and feeds both clip polygon sets.
  function rebuildNightClipPaths() {
    const anti = computeAntisolarPoint(TimeState.current);
    const off = _getMapPaneOffset();

    // A clipPath reveals the inside of its polygons, so the night cap itself is the clip region.
    // fill-rule evenodd (set at allocation) keeps the pole-walk bridge vertices of
    // _computeAltitudeContourAround from tripping the nonzero winding rule.
    const key = anti.lat.toFixed(4) + ',' + anti.lng.toFixed(4);
    if (key !== _nightRingCache.key) {
      const rings = [];
      for (let w = -VEIL_WRAP_RANGE; w <= VEIL_WRAP_RANGE; w++) {
        // 180 steps (2°) are sub-pixel for a clip mask.
        rings.push(_computeAltitudeContourAround(anti.lat, anti.lng + w * 360, 0, 180));
      }
      _nightRingCache.key = key;
      _nightRingCache.rings = rings;
    }

    const rings = _nightRingCache.rings;
    for (let w = 0; w < rings.length; w++) {
      const ring = rings[w];
      let s = '';
      if (ring.length >= 3) {
        for (let i = 0; i < ring.length; i++) {
          const pt = map.latLngToContainerPoint([ring[i][0], ring[i][1]]);
          s += `${pt.x - off.x},${pt.y - off.y} `;
        }
      }
      _lpClipPolys[w].setAttribute('points', s);
      _twiClipPolys[w].setAttribute('points', s);
    }
  }

  // Panes confined to the night region while the twilight mask is active. asterism-top is
  // excluded: asterism lines are not clipped, so their labels stay visible.
  const _twilightClippedLabelPanes = [
    'sky-lines',
    'sky-bounds',
    'sky-labels',
    'small-body-labels',
    'meteor-labels',
    'body-neptune-label',
    'body-uranus-label',
    'body-saturn-label',
    'body-jupiter-label',
    'body-mars-label',
    'body-sun-label',
    'body-mercury-label',
    'body-venus-label',
    'body-moon-label',
  ];

  // Planet cores fainter than TWILIGHT_DIM_MAG are clipped to night; Sun, Moon and Venus never.
  const TWILIGHT_DIM_MAG = 0.5;
  const _twilightDimCandidateCores = [
    'body-mercury',
    'body-mars',
    'body-jupiter',
    'body-saturn',
    'body-uranus',
    'body-neptune',
  ];

  let _twilightActive = false;

  // Glow checkbox state: one control for the day mask (Sun on) or the moon mask (Sun off, Moon
  // on); Sun takes priority. Resets to on whenever Sun or Moon goes off→on.
  let _glowExplicitlyOn = true;

  function _setPaneClip(paneName, on) {
    const p = map.getPane(paneName);
    if (!p) return;
    p.style.clipPath = on ? 'url(#twilight-night-clip)' : 'none';
  }

  function _refreshDimPlanetClips() {
    const on = _twilightActive;
    const date = typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date();
    for (const paneName of _twilightDimCandidateCores) {
      const id = paneName.replace(/^body-/, '');
      let dim = false;
      if (on && typeof Planets !== 'undefined' && Astronomy && Astronomy.Body) {
        const body = Astronomy.Body[id.charAt(0).toUpperCase() + id.slice(1)];
        if (body) {
          try {
            const ill = Astronomy.Illumination(body, date);
            if (ill && Number.isFinite(ill.mag) && ill.mag > TWILIGHT_DIM_MAG) dim = true;
          } catch (_) {}
        }
      }
      _setPaneClip(paneName, dim);
    }
  }

  function syncTwilightClips() {
    const on = _twilightActive;
    for (const name of _twilightClippedLabelPanes) _setPaneClip(name, on);
    _refreshDimPlanetClips();
  }

  // Keyed on whether the day veil is rendered (dayMaskGroup._map), never on the Sun layer: with
  // the glow unchecked nothing washes out the lines and labels, so they must stay whole.
  function syncLpClip() {
    _twilightActive = !!dayMaskGroup._map;
    window._twilightActive = _twilightActive;
    if (_twilightActive) {
      rebuildNightClipPaths();
      map.getPane('lp').style.clipPath = 'url(#lp-night-clip)';
    } else {
      map.getPane('lp').style.clipPath = 'none';
    }
    syncTwilightClips();
  }

  // At most one rebuild per frame.
  let lpClipRaf = 0;
  function scheduleNightClipUpdate() {
    // The noclip perf switch removes the per-frame ring reprojection.
    if (Perf.flag('noclip')) return;
    if (!lpClipRaf) {
      lpClipRaf = requestAnimationFrame(() => {
        lpClipRaf = 0;

        // Nothing reads the polygons while the veil is off; syncLpClip rebuilds on re-activation.
        if (_twilightActive) rebuildNightClipPaths();
      });
    }
  }

  // The overlayadd handler arms the clip once twilightGroup exists.
  map.getPane('lp').style.clipPath = 'none';

  map.on('move', scheduleNightClipUpdate);
  map.on('zoom', scheduleNightClipUpdate);

  // Default basemap: CARTO Dark Matter, a nolabels base plus an only_labels overlay.

  // CARTO raster tiles need a public key (?key=). Omit the query string when the key is empty:
  // a blank value forks the CDN cache key.
  const CARTO_KEY = 'cb1_29kp_1_aeab4d954a96fb23556da6bb';
  const cartoKeyParam = CARTO_KEY ? '?key=' + CARTO_KEY : '';

  const cartoAttribution =
    '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/">CARTO</a>' +
    ' | Stars: <a href="https://www.astronexus.com/hyg">HYG v4</a> (CC BY-SA)' +
    ' | Constellations: <a href="https://github.com/ofrohn/d3-celestial">d3-celestial</a> (BSD)' +
    ' | Chinese asterisms: <a href="https://github.com/Stellarium/stellarium-skycultures">Stellarium</a> (GPL)';

  // Leaflet defaults updateWhenIdle to true on touch devices, which withholds tiles until the pan
  // ends. Perf.flag('tileidle0') turns it off and deepens the off-screen buffer.
  const tileTuning = Perf.flag('tileidle0') ? { updateWhenIdle: false, updateWhenZooming: false, keepBuffer: 3 } : {};

  // Every basemap and the light-pollution overlay go through here so tile options live in one
  // place.
  function tiles(url, opts) {
    return L.tileLayer(url, Object.assign({}, tileTuning, opts));
  }

  const baseDark = tiles('https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png' + cartoKeyParam, {
    attribution: cartoAttribution,
    subdomains: 'abcd',
    maxZoom: 20,
  });

  const baseDarkLabels = tiles(
    'https://{s}.basemaps.cartocdn.com/dark_only_labels/{z}/{x}/{y}{r}.png' + cartoKeyParam,
    {
      subdomains: 'abcd',
      maxZoom: 20,
      pane: 'shadowPane',
      opacity: 0.4,
      className: 'carto-names',
    }
  );

  // One group per basemap so the layer control switches base and labels together.
  const baseDarkGroup = L.layerGroup([baseDark, baseDarkLabels]).addTo(map);

  // Isolate shadowPane so mulEl's multiply blend affects only the basemap labels.
  const shadowPane = map.getPane('shadowPane');
  shadowPane.style.isolation = 'isolate';
  shadowPane.appendChild(mulEl);

  // Isolate tilePane so mulTileEl's multiply blend stays within the base tiles.
  const tilePane = map.getPane('tilePane');
  tilePane.style.isolation = 'isolate';

  // Zoom-adaptive label opacity, shared by every base+labels pair. The first call and the zoomend
  // binding sit below the basemap consts: calling it from here would hit the temporal dead zone.
  function updateLabelOpacity() {
    const z = map.getZoom();
    const op = Math.max(0.4, Math.min(0.8, 0.4 + ((z - 3) * (0.8 - 0.4)) / 4));
    baseDarkLabels.setOpacity(op);

    // Esri's labels-only overlay uses the same ramp.
    baseEsriDarkLabels.setOpacity(op);
  }

  const stadiaAttribution =
    '© <a href="https://stadiamaps.com/">Stadia Maps</a> © <a href="https://openmaptiles.org/">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

  const baseStadiaSmoothDark = tiles('https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png', {
    attribution: stadiaAttribution,
    maxZoom: 20,
  });

  // Append mulTileEl after the tiles so it sits above them in the DOM.
  if (!Perf.flag('nomulblend')) tilePane.appendChild(mulTileEl);

  // Keep mulTileEl anchored to the viewport: tilePane translates with every pan. Perf.flag
  // ('multransform') moves it by transform instead of left/top. Size is cached; it changes only on
  // resize.
  const mulTileTransform = Perf.flag('multransform');
  let mulTileW = 0;
  let mulTileH = 0;

  function reanchorMulTile() {
    const w = 3 * window.innerWidth;
    const h = 3 * window.innerHeight;
    if (w !== mulTileW || h !== mulTileH) {
      mulTileW = w;
      mulTileH = h;
      mulTileEl.style.width = w + 'px';
      mulTileEl.style.height = h + 'px';
    }
    const pos = L.DomUtil.getPosition(map._mapPane);
    const x = -pos.x - window.innerWidth;
    const y = -pos.y - window.innerHeight;
    if (mulTileTransform) {
      mulTileEl.style.transform = 'translate3d(' + x + 'px, ' + y + 'px, 0)';
      return;
    }
    mulTileEl.style.left = x + 'px';
    mulTileEl.style.top = y + 'px';
  }
  map.on('move', reanchorMulTile);
  map.on('resize', reanchorMulTile);
  reanchorMulTile();

  const baseStadiaTonerLite = tiles('https://tiles.stadiamaps.com/tiles/stamen_toner_lite/{z}/{x}/{y}{r}.png', {
    attribution: stadiaAttribution,
    maxZoom: 20,
  });

  // Light and standard basemaps offered alongside the dark default.
  const cartoPositron = tiles('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png' + cartoKeyParam, {
    attribution: cartoAttribution,
    subdomains: 'abcd',
    maxZoom: 20,
  });

  const osmStandard = tiles('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  });

  const esriAttribution =
    'Tiles © <a href="https://www.esri.com/">Esri</a> — Esri, HERE, Garmin,' +
    ' © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, and the GIS user community';

  // Esri splits base and labels like CARTO; native tiles stop at z16 (maxNativeZoom), maxZoom 20
  // upscales beyond that.
  const baseEsriDark = tiles(
    'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    { attribution: esriAttribution, maxNativeZoom: 16, maxZoom: 20 }
  );

  const baseEsriDarkLabels = tiles(
    'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
    { maxNativeZoom: 16, maxZoom: 20, pane: 'shadowPane', opacity: 0.4 }
  );

  const baseEsriDarkGroup = L.layerGroup([baseEsriDark, baseEsriDarkLabels]);

  // Fetched on first selection of OpenFreeMap: its vector style needs MapLibre plus a Leaflet
  // bridge. The promise is cached. Pin MapLibre 5: 6 has no prebuilt UMD bundle, and script
  // injection is the only loader on this build-less site.
  const MAPLIBRE_ASSETS = [
    { css: 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.9.0/dist/maplibre-gl.css' },
    { js: 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.9.0/dist/maplibre-gl.js' },
    { js: 'https://cdn.jsdelivr.net/npm/@maplibre/maplibre-gl-leaflet@0.1.4/leaflet-maplibre-gl.js' },
  ];
  let maplibrePromise = null;

  function loadMapLibre() {
    if (maplibrePromise) return maplibrePromise;
    maplibrePromise = MAPLIBRE_ASSETS.reduce(
      (chain, asset) =>
        chain.then(
          () =>
            new Promise((resolve, reject) => {
              // The bridge reads a global `maplibregl`, so the two scripts must
              // resolve in order rather than race as parallel injections.
              const el = document.createElement(asset.css ? 'link' : 'script');
              if (asset.css) {
                el.rel = 'stylesheet';
                el.href = asset.css;
              } else {
                el.src = asset.js;
              }
              el.onload = resolve;
              el.onerror = () => reject(new Error('failed to load ' + (asset.css || asset.js)));
              document.head.appendChild(el);
            })
        ),
      Promise.resolve()
    );
    return maplibrePromise;
  }

  // Minzoom per OpenFreeMap symbol layer: the dark style leaves them all at 0, which labels the
  // whole planet at low zoom.
  const OFM_LABEL_MINZOOM = {
    place_country_major: 1,
    place_country_minor: 3,
    place_country_other: 4,
    place_state: 4,
    place_city_large: 3,
    place_city: 5,
    place_town: 7,
    place_village: 9,
    place_suburb: 11,
    place_other: 12,
    water_name: 5,
    highway_name_motorway: 10,
    highway_name_other: 12,
  };

  // The upstream grey for place names, raised one step.
  const OFM_PLACE_COLOR = 'rgb(138,138,138)';

  // Place and water names in the interface language, else the local name.
  function ofmNameField() {
    const loc = typeof I18n !== 'undefined' ? I18n.getLocale() : 'en';
    const keys = loc.startsWith('zh') ? ['name:' + loc, 'name:zh'] : ['name:' + loc];
    if (loc !== 'ja' && !loc.startsWith('zh')) keys.push('name:latin');
    return ['coalesce', ...keys.map((k) => ['get', k]), ['get', 'name']];
  }

  // Retunes the live style instead of forking its JSON: a layer missing upstream is skipped, where
  // a copy would silently revive old rules. Setting an unchanged value is a no-op in MapLibre, so
  // the styledata this raises does not loop.
  function thinOpenFreeMapLabels(glMap) {
    const name = ofmNameField();
    for (const id of Object.keys(OFM_LABEL_MINZOOM)) {
      const layer = glMap.getLayer(id);
      if (!layer) continue;
      glMap.setLayerZoomRange(id, OFM_LABEL_MINZOOM[id], layer.maxzoom ?? 24);

      // Motorway labels are route numbers.
      if (id === 'highway_name_motorway') continue;
      glMap.setLayoutProperty(id, 'text-field', name);
      if (id.startsWith('place_')) glMap.setPaintProperty(id, 'text-color', OFM_PLACE_COLOR);
    }
  }

  // An empty group stands in for the GL layer until the scripts load, so the layer control and the
  // permalink treat it like any basemap. The bridge adds its canvas to tilePane, inside the same
  // isolated blend context as the raster basemaps.
  const baseOpenFreeMapDark = L.layerGroup();
  let openFreeMapGL = null;

  baseOpenFreeMapDark.on('add', function () {
    loadMapLibre()
      .then(() => {
        if (!openFreeMapGL) {
          openFreeMapGL = L.maplibreGL({
            style: 'https://tiles.openfreemap.org/styles/dark',
            attribution:
              '© <a href="https://openfreemap.org/">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/">OpenMapTiles</a>' +
              ' © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
          });
        }

        // The basemap may have changed during the fetch; adding now would leave a GL canvas under
        // the one the reader chose.
        if (!map.hasLayer(baseOpenFreeMapDark)) return;
        baseOpenFreeMapDark.addLayer(openFreeMapGL);

        // getMaplibreMap() exists only after addLayer. Use styledata, not load: load waits for a
        // rendered frame, which a background tab never produces. Re-firing is harmless; the retune
        // is idempotent.
        const glMap = openFreeMapGL.getMaplibreMap();
        glMap.on('styledata', () => thinOpenFreeMapLabels(glMap));
      })
      .catch((err) => console.warn('[basemap] MapLibre unavailable:', err.message));
  });

  updateLabelOpacity();
  map.on('zoomend', updateLabelOpacity);

  if (typeof I18n !== 'undefined') {
    I18n.subscribe(() => {
      const glMap = openFreeMapGL && openFreeMapGL.getMaplibreMap();
      if (glMap && map.hasLayer(baseOpenFreeMapDark)) thinOpenFreeMapLabels(glMap);
    });
  }

  // Day veil: bands at the horizon, −6°, −12° and −18° stack their alphas into a day-to-night
  // gradient. The twilight-mask pane (z=612) covers stars, asterisms, deep-sky labels and the Milky
  // Way; grids (615–623) and bodies (720+) sit above it.
  const now = TimeState.current;
  const ss = computeSubsolarPoint(now);
  const anti = computeAntisolarPoint(now);

  // Shift for second subsolar copy visible within map bounds.
  let twilightShift = 0;
  if (ss.lng + 360 <= MAP_LNG_EAST) twilightShift = 360;
  else if (ss.lng - 360 >= MAP_LNG_WEST) twilightShift = -360;

  // With DAY_BRIGHTEN_ENABLED the soft-light wash carries part of the day contrast, so the veil
  // alphas are a third of the values used without it.
  const DAY_BRIGHTEN_ENABLED = true;

  // Bands render around the antisolar point (_computeVeilBands): the night-cap radius 90 + T° stays
  // ≤ 90°, never Case C. The first threshold is replaced per frame by sunHorizonDeg(date); the
  // −6/−12/−18 bands are geometric. Canvas bands read only altThreshold / fillColor / fillOpacity.
  const dayMaskStyles = DAY_BRIGHTEN_ENABLED
    ? [
        { altThreshold: SUN_HORIZON_DEG, fillColor: '#f5f2ee', fillOpacity: 0.04 },
        { altThreshold: -6, fillColor: '#f5f2ee', fillOpacity: 0.02 },
        { altThreshold: -12, fillColor: '#f5f2ee', fillOpacity: 0.02 },
        { altThreshold: -18, fillColor: '#f5f2ee', fillOpacity: 0.01 },
      ]
    : [
        { altThreshold: SUN_HORIZON_DEG, fillColor: '#f5f2ee', fillOpacity: 0.12 },
        { altThreshold: -6, fillColor: '#f5f2ee', fillOpacity: 0.06 },
        { altThreshold: -12, fillColor: '#f5f2ee', fillOpacity: 0.06 },
        { altThreshold: -18, fillColor: '#f5f2ee', fillOpacity: 0.03 },
      ];

  // Warm neutral wash; the pane's soft-light blend is set in CSS. Alphas run higher than the day
  // veil's to compensate for soft-light's lighter weight. Bands are read as in dayMaskStyles.
  const DAY_BRIGHTEN_TINT = '#f5f2ee'; // warm neutral, mirror of MOONLIGHT_TINT
  const dayBrightenStyles = [
    { altThreshold: SUN_HORIZON_DEG, fillColor: DAY_BRIGHTEN_TINT, fillOpacity: 0.35 },
    { altThreshold: -6, fillColor: DAY_BRIGHTEN_TINT, fillOpacity: 0.22 },
    { altThreshold: -12, fillColor: DAY_BRIGHTEN_TINT, fillOpacity: 0.13 },
    { altThreshold: -18, fillColor: DAY_BRIGHTEN_TINT, fillOpacity: 0.08 },
  ];

  // Day veil, canvas-rendered: the layer only transforms during a zoom animation and repaints on
  // settle. getBands pulls the live date; all geometry stays in _computeVeilBands.
  const dayMaskGroup = new VeilCanvasLayer({
    paneName: 'twilight-mask',
    maxDpr: 1, // soft gradient needs no retina resolution
    getBands: function (span) {
      const date = typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date();
      return _computeVeilBands(_withHorizon(dayMaskStyles, sunHorizonDeg(date)), date, antiSunPoint, span);
    },
  });

  // Day-brighten wash, canvas-rendered like the day veil. The canvas inherits the pane's CSS
  // mix-blend-mode: soft-light, so the tone blends with the base tiles.
  const dayBrightenGroup = new VeilCanvasLayer({
    paneName: 'day-brighten',
    maxDpr: 1, // soft gradient needs no retina resolution
    getBands: function (span) {
      const date = typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date();
      return _computeVeilBands(_withHorizon(dayBrightenStyles, sunHorizonDeg(date)), date, antiSunPoint, span);
    },
  });

  // Per-band veil geometry: null (nothing), { solid } (viewport wholly day-side) or { holes }
  // (canvas rect minus night caps of radius 90 + T° around the anti-body point, one ring per
  // wrap copy inside span = { west, east }, the canvas's longitude range).
  function _computeVeilBands(styles, date, antiCenterFn, span) {
    const anti = antiCenterFn(date);
    const bands = [];
    for (let i = 0; i < styles.length; i++) {
      const st = styles[i];
      const T = st.altThreshold;
      let band = null;
      if (90 + T > 0.001) {
        const dDeg = 90 + T;
        const cull = _veilBandCull(anti.lat, anti.lng, dDeg);
        if (cull.mode === 'empty') {
          band = null;
        } else if (cull.mode === 'solid') {
          band = { solid: true, color: st.fillColor, alpha: st.fillOpacity };
        } else {
          let wLo = -VEIL_WRAP_RANGE;
          let wHi = VEIL_WRAP_RANGE;
          if (cull.mode === 'crossing') {
            wLo = cull.wrap;
            wHi = cull.wrap;
          } else if (span) {
            // A hole copy whose cap misses the canvas changes no pixel.
            const h = _capLngHalfWidth(anti.lat, dDeg);
            wLo = Math.max(wLo, Math.ceil((span.west - h - anti.lng) / 360));
            wHi = Math.min(wHi, Math.floor((span.east + h - anti.lng) / 360));
          }
          const holes = [];
          for (let w = wLo; w <= wHi; w++) {
            const cLng = anti.lng + w * 360;
            const thetas = _densifyCapThetas(anti.lat, cLng, -T);
            const hole = _computeAltitudeContourAround(anti.lat, cLng, -T, VEIL_CAP_SAMPLES, thetas);
            if (hole.length >= 3) holes.push(hole);
          }

          // A crossing band with no usable hole falls back to a solid veil rather than punching it
          // open, and so does a band whose every cap copy misses the canvas: none of them would
          // have cut into it.
          if (holes.length) band = { holes: holes, color: st.fillColor, alpha: st.fillOpacity };
          else if (cull.mode === 'crossing' || wLo > wHi)
            band = { solid: true, color: st.fillColor, alpha: st.fillOpacity };
        }
      }
      bands.push(band);
    }
    return bands;
  }

  function antiSunPoint(date) {
    return computeAntisolarPoint(date);
  }

  // Antipode of the moon's geocentric sub-point, longitude normalised to (−180,180]. RA/Dec are
  // of-date (EQD) to pair with _GAST. Lunar parallax is not applied here: moonHorizonDeg folds it
  // into the altitude threshold.
  function antiMoonPoint(date) {
    const { v, r } = _getMoonVec(date);
    const ra = Math.atan2(v.y, v.x);
    const dec = Math.asin(v.z / r);
    const gast = _GAST(date);
    const subLat = _deg(dec);
    let subLng = _deg(ra) - gast;
    subLng = GeoUtils.normLng(subLng);
    let antiLng = subLng + 180;
    antiLng = GeoUtils.normLng(antiLng);
    return { lat: -subLat, lng: antiLng };
  }

  // Two-band frosted veil around the moon's sub-point; alpha scales with the moon's apparent
  // magnitude.
  const moonMaskGroup = new VeilCanvasLayer({
    paneName: 'moonlight-mask',
    maxDpr: 1, // soft gradient needs no retina resolution

    // A CSS filter on a viewport-sized canvas re-rasterizes on every composite; Perf.flag('noblur')
    // disables the feather.
    blur: Perf.flag('noblur') ? 0 : 3, // Gaussian feather for the moonset/moonrise edge
    blurMaxZoom: 10, // no blur from this zoom up
    getBands: function (span) {
      const date = typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date();

      return _computeVeilBands(moonVeilStyles(date), date, antiMoonPoint, span);
    },
  });

  // Per-frame fillOpacity = alphaMax × ratio.
  const moonlightStyleTemplates = [
    // Threshold replaced per frame by moonHorizonDeg(date) (parallax-corrected), so the veil edge
    // follows the compass moonrise; the value here is a placeholder.
    { altThreshold: MOON_HORIZON_DEG, ratio: 1.0 }, // full veil where the moon is up
    { altThreshold: -3, ratio: 0.35 }, // alpha step for the moonset/moonrise fringe
  ];

  const MOONLIGHT_TINT = '#eef2f5'; // cool milky white
  const ECLIPSE_RED = (window.C && C.eclipseRed) || '#b8321c'; // umbral-eclipse tint (deep rust)

  const MOON_MAG_FULL = -11.5; // gibbous reference; full moon (−12.7) is clamped to peak
  const MOONLIGHT_ALPHA_PEAK = 0.15;

  // Below this fill opacity the veil is imperceptible; skip building it near new moon.
  const MOONLIGHT_ALPHA_EPS = 0.002;

  // Residual veil fraction during an eclipse: zeroing it would also remove the red tint.
  const MOONLIGHT_ECLIPSE_FLOOR = 0.36;

  function moonlightAlphaMax(date) {
    try {
      const mag = Astronomy.Illumination(Astronomy.Body.Moon, date).mag;

      // Brightness ratio to full moon, linear in flux so a crescent fades to near zero.
      const B = Math.pow(10, -0.4 * (mag - MOON_MAG_FULL));
      return Math.max(0, Math.min(MOONLIGHT_ALPHA_PEAK, MOONLIGHT_ALPHA_PEAK * B));
    } catch (e) {
      return 0;
    }
  }

  // Fraction of the lunar disk area shadowed, given m = fraction of the disk diameter inside the
  // umbra (Eclipse.lunarRedness). The umbra edge is treated as a straight chord: one circular
  // segment.
  function umbralAreaLoss(m) {
    const h = 1 - 2 * m; // signed chord-to-centre distance, normalised to R
    return (Math.acos(h) - h * Math.sqrt(1 - h * h)) / Math.PI;
  }

  // Moonlight bands at `date`; empty near new moon, where the veil would be invisible.
  function moonVeilStyles(date) {
    // alphaMax feeds the new-moon skip and _moonlightStylesFor. _getMoonVec is cached per date and
    // shared by antiMoonPoint and moonHorizonDeg.
    let alphaMax = moonlightAlphaMax(date);

    // Illumination magnitude is phase-only and ignores Earth's shadow: scale alphaMax by the
    // shadowed disk area, down to a floor.
    const m = typeof Eclipse !== 'undefined' && Eclipse.lunarRedness ? Eclipse.lunarRedness(date) : 0;
    if (m > 0) alphaMax *= Math.max(MOONLIGHT_ECLIPSE_FLOOR, 1 - umbralAreaLoss(m));
    return alphaMax <= MOONLIGHT_ALPHA_EPS ? [] : _moonlightStylesFor(date, alphaMax);
  }

  function _moonlightStylesFor(date, alphaMax) {
    // Redden the veil from MOONLIGHT_TINT toward ECLIPSE_RED by umbral depth.
    let tint = MOONLIGHT_TINT;
    if (typeof Eclipse !== 'undefined' && Eclipse.lunarRedness) {
      const f = Eclipse.lunarRedness(date); // 0..1
      if (f > 0) tint = GeoUtils.lerpHex(MOONLIGHT_TINT, ECLIPSE_RED, f);
    }

    // The first band uses moonHorizonDeg; the −3° band stays fixed.
    const horizon = moonHorizonDeg(date);

    return moonlightStyleTemplates.map((t, i) => ({
      altThreshold: i === 0 ? horizon : t.altThreshold,
      fillColor: tint,
      fillOpacity: alphaMax * t.ratio,
    }));
  }

  function rebuildMoonMask() {
    // New-moon skip, eclipse reddening and alpha modulation live in moonMaskGroup's getBands.
    moonMaskGroup.redraw();
  }

  // Copy of styles with the first (rise/set) band's altThreshold replaced by h; the −6/−12/−18
  // bands are geometric and stay.
  function _withHorizon(styles, h) {
    const out = styles.slice();
    out[0] = Object.assign({}, out[0], { altThreshold: h });
    return out;
  }

  function rebuildDayMask() {
    // Both layers pull the live date via getBands.
    dayMaskGroup.redraw();
    if (DAY_BRIGHTEN_ENABLED) dayBrightenGroup.redraw();
  }

  // The key (instant + each mask's on-map state) makes a zoom or pan at the same instant skip the
  // rebuild; the layers reproject lat/lng geometry themselves. Toggle paths that call
  // rebuildDayMask or _setDayMode directly bypass this gate.
  let _lastMaskKey = '';
  function refreshTimeMasks(date) {
    let key = (date || now).getTime() + '|' + (dayMaskGroup._map ? 1 : 0) + (moonMaskGroup._map ? 1 : 0);

    // At high zoom the cap is viewport-densified (_densifyCapThetas): add a coarse viewport bucket
    // (~one tile) so a pan re-centres the dense arc.
    if (map.getZoom() >= VEIL_DENSIFY_ZOOM) {
      const ctr = map.project(map.getCenter());
      key += '|' + map.getZoom() + ':' + Math.round(ctr.x / 256) + ':' + Math.round(ctr.y / 256);
    }
    if (key === _lastMaskKey) return;
    _lastMaskKey = key;
    if (dayMaskGroup._map) rebuildDayMask(date);
    if (moonMaskGroup._map) rebuildMoonMask(date);
  }

  rebuildDayMask(now);

  const SUN_MAG = -26.74;
  const SUN_CORE_COLOR = '#fdf6e3'; // warm white (oklch ~0.97 0.03 85)
  const SUN_GLOW_COLOR = '#fde68a'; // warmer, lower L
  const SUN_FOOTPRINT_KM = 59; // ~31.5′ angular → ~59 km ground

  const SUN_MIN_DISK_PX = 10;

  // Overexposure bloom for the sun, used instead of the SVG disk when _dayModeActive. Four radial
  // gradients with mix-blend-mode: screen accumulate: white core over the veil, soft halo on night.
  // The outer ring L4 is cool-tinted so the halo edge does not read as a flat white smear.
  function buildSunBloomHtml(fpPxEff, dA) {
    const bloomSz = Math.max(8, Math.round(fpPxEff * 2.6));
    const fade = Math.max(0, Math.min(1, dA));
    if (fade < 0.01) return null;

    // Each layer's inset:0 stretches it to the wrapper.
    const layerStyle = 'position:absolute;inset:0;border-radius:50%;mix-blend-mode:screen';
    const L1 =
      '<div style="' +
      layerStyle +
      ';background:radial-gradient(circle,' +
      'rgba(255,255,255,1) 0%,' +
      'rgba(255,255,255,1) 14%,' +
      'rgba(255,255,255,0.92) 24%,' +
      'rgba(255,255,255,0) 40%)' +
      '"></div>';
    const L2 =
      '<div style="' +
      layerStyle +
      ';background:radial-gradient(circle,' +
      'rgba(255,255,255,0) 18%,' +
      'rgba(255,255,255,0.65) 30%,' +
      'rgba(255,255,255,0.20) 55%,' +
      'rgba(255,255,255,0) 75%)' +
      '"></div>';
    const L3 =
      '<div style="' +
      layerStyle +
      ';background:radial-gradient(circle,' +
      'rgba(255,255,255,0) 35%,' +
      'rgba(255,255,255,0.30) 55%,' +
      'rgba(255,255,255,0.10) 78%,' +
      'rgba(255,255,255,0) 95%)' +
      '"></div>';
    const L4 =
      '<div style="' +
      layerStyle +
      ';background:radial-gradient(circle,' +
      'rgba(245,250,255,0) 60%,' +
      'rgba(245,250,255,0.18) 80%,' +
      'rgba(220,235,255,0) 100%)' +
      '"></div>';

    // Opaque white core disc (~fpPxEff) centred in the wrapper: no screen blend and no fade, so
    // grid lines behind it stay hidden.
    const discSz = Math.max(4, Math.round(fpPxEff));
    const discInset = (bloomSz - discSz) / 2;
    const L0 =
      '<div style="position:absolute;left:' +
      discInset.toFixed(1) +
      'px;top:' +
      discInset.toFixed(1) +
      'px;width:' +
      discSz +
      'px;height:' +
      discSz +
      'px;border-radius:50%;background:#ffffff"></div>';

    // L1–L4 sit in a faded inner wrapper; L0 stays outside it so the disc keeps full opacity.
    return {
      html:
        '<div style="position:relative;width:' +
        bloomSz +
        'px;height:' +
        bloomSz +
        'px">' +
        '<div style="position:absolute;inset:0;opacity:' +
        fade.toFixed(3) +
        '">' +
        L1 +
        L2 +
        L3 +
        L4 +
        '</div>' +
        L0 +
        '</div>',
      size: bloomSz,
    };
  }

  function buildSunOpts(zoom, lat) {
    const scale = Lum.zoomScale(zoom);
    const sp = Lum.spriteRadii(SUN_MAG, scale);
    const colors = Lum.colorForBody('Sun', scale);

    const fpPx = Lum.footprintPx(zoom, SUN_FOOTPRINT_KM, lat || 0);
    const floor = (Lum.params && Lum.params.sunMinDiskPx) || 32;
    const fpPxEff = Math.max(fpPx, floor);

    const dA = Lum.smoothstep(6, 40, fpPxEff);
    const glowRetire = 1 - 0.5 * dA;

    // Under the day veil, desaturate the warm halo toward white so it does not stack as an orange
    // blob; the core gets a lighter nudge so the disk stays recognizable.
    const tint = _dayModeActive ? Lum.desaturateForDay(colors.halo, 0.7) : colors.halo;
    const cCol = _dayModeActive ? Lum.desaturateForDay(colors.core, 0.25) : colors.core;

    const glowSpec = {
      coreR: sp.core,
      glowR: sp.glow,
      glareR: sp.glare,
      coreCol: cCol,
      tint: tint,
      alpha: glowRetire,
    };

    const coreOpts = {
      pane: 'body-sun',
      radius: sp.core,
      fillColor: colors.core,
      fillOpacity: Lum.coreOpacity(sp.lnB) * (1 - dA),
      stroke: false,
      interactive: true,
    };

    let diskHtml = null;
    if (fpPxEff >= SUN_MIN_DISK_PX * 0.5) {
      // Day mode: CSS bloom instead of the SVG disk.
      if (_dayModeActive) {
        diskHtml = buildSunBloomHtml(fpPxEff, dA);
      } else {
        const sz = Math.max(4, Math.round(fpPxEff));

        // fpPxEff is floored to sunMinDiskPx, so the small LOD tier is unreachable: only the
        // large↔xlarge crossfade applies.
        const lodMix2 = Lum.smoothstep(80, 160, fpPxEff); // 0=large, 1=xlarge
        let imgs = [];
        if (lodMix2 < 0.99) {
          const op = dA * (1 - lodMix2);
          if (op > 0.01)
            imgs.push(
              '<img src="img/sun-large.svg" width="' +
                sz +
                '" height="' +
                sz +
                '" style="display:block;position:absolute;left:0;top:0;opacity:' +
                op.toFixed(3) +
                '">'
            );
        }
        if (lodMix2 > 0.01) {
          const op = dA * lodMix2;
          if (op > 0.01)
            imgs.push(
              '<img src="img/sun-xlarge.svg" width="' +
                sz +
                '" height="' +
                sz +
                '" style="display:block;position:absolute;left:0;top:0;opacity:' +
                op.toFixed(3) +
                '">'
            );
        }
        if (imgs.length > 0) {
          diskHtml = {
            html:
              '<div style="position:relative;width:' +
              sz +
              'px;height:' +
              sz +
              'px;border-radius:50%;overflow:hidden">' +
              imgs.join('') +
              '</div>',
            size: sz,
          };
        }
      }
    }
    return { coreOpts, glowSpec, diskHtml };
  }

  const antiOpts = { radius: 5, fillColor: '#1e293b', fillOpacity: 0.9, color: '#94a3b8', weight: 1.5 };

  const subsolarGroup = L.layerGroup();
  const antisolarGroup = L.layerGroup();

  const subParallelLine = L.polyline([], {
    weight: 4,
    color: '#f59e0b',
    opacity: 0.65,
    dashArray: '8 5',
    smoothFactor: 0,
  });
  const antiParallelLine = L.polyline([], {
    weight: 3,
    color: '#64748b',
    opacity: 0.55,
    dashArray: '6 4',
    smoothFactor: 0,
  });
  const antiParallelLabels = L.layerGroup();

  // Re-sorted by geocentric distance each tick so transits (planet nearer than the Sun) and
  // superior conjunctions occlude correctly.
  const INNER_BODIES = ['sun', 'mercury', 'venus'];
  const INNER_BODY_ASTRO = {
    sun: Astronomy.Body.Sun,
    mercury: Astronomy.Body.Mercury,
    venus: Astronomy.Body.Venus,
  };

  const INNER_Z_SLOTS = [
    [741, 742, 743],
    [744, 745, 746],
    [747, 748, 749],
  ];

  function updateInnerBodyZOrder(date) {
    const t = Astronomy.MakeTime(date);
    const dists = INNER_BODIES.map((id) => {
      const v = Astronomy.GeoVector(INNER_BODY_ASTRO[id], t, true);
      return { id, dist: Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) };
    });
    dists.sort((a, b) => b.dist - a.dist);
    dists.forEach((d, i) => {
      const lp = map.getPane('body-' + d.id + '-label');
      const gp = map.getPane('body-' + d.id + '-glow');
      const cp = map.getPane('body-' + d.id);
      if (lp) lp.style.zIndex = String(INNER_Z_SLOTS[i][0]);
      if (gp) gp.style.zIndex = String(INNER_Z_SLOTS[i][1]);
      if (cp) cp.style.zIndex = String(INNER_Z_SLOTS[i][2]);
    });
  }

  // Draws the Sun with its hover name; called again whenever time, zoom, view or language changes.
  function placeSunMarker(date) {
    const ss = computeSubsolarPoint(date);
    const sunVis = buildSunOpts(map.getZoom(), ss.lat);
    placeWrappedLumBody(
      ss.lat,
      ss.lng,
      sunVis.coreOpts,
      sunVis.glowSpec,
      sunVis.diskHtml,
      subsolarGroup,
      _t('map.celestial.sun'),
      onSunLeftClick,
      onSunContextMenu,
      null,
      'sun',
      1
    );
  }

  placeSunMarker(now);
  updateInnerBodyZOrder(now);

  // One bold 0° boundary line plus a fill in the body-vis pane (z=180); no labelled altitude
  // contours.
  const contourLinesGroup = L.layerGroup();
  const contourFillGroup = L.layerGroup();

  const SUN_VIS_CFG = { id: 'sun', color: '#f59e0b', labelColor: '#fde68a' };
  const SUN_VIS_MAG = -26.74;

  // Grouped separately so it is mutually exclusive with planet contours.
  const twilightContourGroup = L.layerGroup([contourLinesGroup, contourFillGroup]);

  // Built only while the range is on the map: on every time step, and once when activateSunMode
  // shows it.
  function rebuildSunVis(date) {
    if (!map.hasLayer(twilightContourGroup)) return;
    drawVisibilityRange(antiSunPoint(date), SUN_VIS_CFG, SUN_VIS_MAG, contourLinesGroup, contourFillGroup, {
      altThreshold: sunHorizonDeg(date),
    });
  }

  // twilightGroup holds only the Sun marker; the masks are managed by the glow checkbox through
  // refreshCelestialOverlays.
  const twilightGroup = L.layerGroup([subsolarGroup]);

  // Only the most recently toggled body shows contours. None is on the map at start; every range
  // is opt-in through its body's context menu.
  let activeContourLayer = null;
  let toggleCtrl = null; // assigned later; referenced inside activate* helpers

  // Shared info popup (left-click on Sun/Moon/Planet opens this)
  let _bodyInfoPopup = null;
  let _bodyInfoBuilder = null;
  let _bodyInfoId = null;
  function _showBodyInfoPopup(bodyId, latlng) {
    if (typeof Planets === 'undefined' || !Planets.buildBodyInfoHTML) return;
    _bodyInfoId = bodyId;
    _bodyInfoBuilder = function () {
      return Planets.buildBodyInfoHTML(bodyId, TimeState.current);
    };
    if (!_bodyInfoPopup) {
      _bodyInfoPopup = L.popup({
        className: 'sky-star-popup',
        maxWidth: 280,
        offset: [0, -6],
        closeButton: true,
        autoPan: false,
      });
      _bodyInfoPopup.on('remove', () => {
        _bodyInfoBuilder = null;
        _bodyInfoId = null;
      });
      if (typeof I18n !== 'undefined') {
        I18n.subscribe(() => {
          if (_bodyInfoPopup && _bodyInfoBuilder && _bodyInfoPopup.isOpen()) {
            _bodyInfoPopup.setContent(_bodyInfoBuilder());
          }
        });
      }
      TimeState.subscribe(() => {
        if (_bodyInfoPopup && _bodyInfoBuilder && _bodyInfoId && _bodyInfoPopup.isOpen()) {
          const newPos = Planets.getSearchLatLng(_bodyInfoId, TimeState.current);
          if (newPos) _bodyInfoPopup.setLatLng(L.latLng(newPos.lat, newPos.lng));
          _bodyInfoPopup.setContent(_bodyInfoBuilder());
        }
      });
    }
    _bodyInfoPopup.setLatLng(latlng).setContent(_bodyInfoBuilder()).openOn(map);
  }

  // Close any active body contour (used when left-clicking a different body)
  function _clearActiveContour(except) {
    if (!activeContourLayer || activeContourLayer === except) return;
    map.removeLayer(activeContourLayer);
    activeContourLayer = null;
    if (toggleCtrl && toggleCtrl._update) toggleCtrl._update();
  }

  // Shared floating context menu for marker right-click (lock/unlock/remove) and body right-click
  // (visible range). Created here so _showBodyContextMenu can reuse it; showCtxMenu is also used
  // further below.
  const ctxMenu = L.DomUtil.create('div', 'map-context-menu', map.getContainer());
  ctxMenu.style.display = 'none';
  function hideCtxMenu() {
    ctxMenu.style.display = 'none';
  }
  document.addEventListener('click', hideCtxMenu);
  map.on('movestart zoomstart', hideCtxMenu);

  function showCtxMenu(containerPt, items) {
    ctxMenu.innerHTML = '';
    items.forEach((it) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'map-context-item';
      btn.textContent = it.label;
      btn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        hideCtxMenu();
        it.onClick();
      });
      ctxMenu.appendChild(btn);
    });
    ctxMenu.style.left = containerPt.x + 'px';
    ctxMenu.style.top = containerPt.y + 'px';
    ctxMenu.style.display = '';
  }

  // Right-click menu for a celestial body: always "Visible range", plus extraItems (Motion
  // trajectory) for solar-system bodies. Uses the same .map-context-menu DIV as the location-marker
  // menu.
  function _showBodyContextMenu(ev, onVisibleRange, extraItems) {
    const _t = typeof I18n !== 'undefined' ? I18n.t.bind(I18n) : (k) => k;
    let clickPx = ev && ev.containerPoint ? ev.containerPoint : null;
    if (!clickPx && ev && ev.originalEvent) {
      try {
        clickPx = map.mouseEventToContainerPoint(ev.originalEvent);
      } catch (_) {}
    }
    if (!clickPx && ev && ev.latlng) clickPx = map.latLngToContainerPoint(ev.latlng);
    if (!clickPx) return;
    const items = [{ label: _t('sky.menu.visible_range'), onClick: onVisibleRange }];
    if (extraItems) items.push.apply(items, extraItems);
    showCtxMenu(clickPx, items);
  }

  // Menu item that toggles a solar-system body's motion trajectory (js/body-trajectory.js).
  function _trajectoryMenuItem(bodyId) {
    const _t = typeof I18n !== 'undefined' ? I18n.t.bind(I18n) : (k) => k;
    return {
      label: _t('sky.menu.trajectory'),
      onClick: function () {
        if (typeof BodyTrajectory !== 'undefined') BodyTrajectory.toggle(bodyId);
      },
    };
  }

  // Shows a planet/moon entry's altitude contour as the only active contour; calling it again for
  // the active entry toggles it off.
  function activateBodyMode(entry) {
    if (activeContourLayer === entry.contourLayer) {
      map.removeLayer(entry.contourLayer);
      activeContourLayer = null;
      if (toggleCtrl && toggleCtrl._update) toggleCtrl._update();
      return;
    }
    if (activeContourLayer) map.removeLayer(activeContourLayer);
    if (!map.hasLayer(entry.contourLayer)) map.addLayer(entry.contourLayer);
    activeContourLayer = entry.contourLayer;
    Planets.updateContours(map, planetEntries, TimeState.current);
    if (toggleCtrl && toggleCtrl._update) toggleCtrl._update();
  }

  // Sun "visible range": toggles the twilight contour group.
  function activateSunMode() {
    if (activeContourLayer === twilightContourGroup) {
      map.removeLayer(twilightContourGroup);
      activeContourLayer = null;
      if (toggleCtrl && toggleCtrl._update) toggleCtrl._update();
      return;
    }
    if (activeContourLayer) map.removeLayer(activeContourLayer);
    if (!map.hasLayer(twilightContourGroup)) map.addLayer(twilightContourGroup);
    rebuildSunVis(TimeState.current);
    activeContourLayer = twilightContourGroup;
    if (toggleCtrl && toggleCtrl._update) toggleCtrl._update();
  }

  // Shared groups reused for every generic body; only one is open at a time (activeContourLayer).
  // Added and removed by activateCelestialVis.
  const genericVisLineGroup = L.layerGroup();
  const genericVisFillGroup = L.layerGroup();
  const genericVisContourGroup = L.layerGroup([genericVisLineGroup, genericVisFillGroup]);

  // Which body's range is shown; a second right-click on it toggles it off.
  let _currentGenericVis = null;

  // Rebuild the generic vis overlay for the J2000 direction (ra, dec) at `date`.
  function _rebuildGenericVis(ra, dec, date) {
    const [raD, decD] = GeoUtils.ofDate(ra, dec, GeoUtils.skyFrame(date));
    const anti = antiCelestialPoint(raD, decD, _GAST(date));
    drawVisibilityRange(anti, { color: '#ffffff' }, 0, genericVisLineGroup, genericVisFillGroup, { fillOpacity: 0.04 });
  }

  // Toggles the 0° visibility range for a body at J2000 (ra, dec) degrees, under the same
  // activeContourLayer mutual exclusion as the Sun and planet overlays.
  function activateCelestialVis(ra, dec) {
    if (
      activeContourLayer === genericVisContourGroup &&
      _currentGenericVis &&
      _currentGenericVis.ra === ra &&
      _currentGenericVis.dec === dec
    ) {
      map.removeLayer(genericVisContourGroup);
      activeContourLayer = null;
      _currentGenericVis = null;
      if (toggleCtrl && toggleCtrl._update) toggleCtrl._update();
      return;
    }
    if (activeContourLayer) map.removeLayer(activeContourLayer);
    _rebuildGenericVis(ra, dec, TimeState.current);
    if (!map.hasLayer(genericVisContourGroup)) map.addLayer(genericVisContourGroup);
    activeContourLayer = genericVisContourGroup;
    _currentGenericVis = { ra, dec };
    if (toggleCtrl && toggleCtrl._update) toggleCtrl._update();
  }

  // Exposed on window for other js/ modules.
  window.activateCelestialVis = activateCelestialVis;
  window._showBodyContextMenu = _showBodyContextMenu;
  window.showCtxMenu = showCtxMenu;

  // Body left-click → open info popup, close active contour for other bodies.
  // When the observer compass is active, also toggle a great-circle line from
  // the observer to this body's ground point (no-op otherwise).
  function onBodyLeftClick(entry, ev) {
    _clearActiveContour(entry.contourLayer);
    const latlng = ev && ev.latlng ? ev.latlng : null;
    if (latlng) _showBodyInfoPopup(entry.config.id, latlng);
    if (typeof Observer !== 'undefined' && Observer.toggleGreatCircleTo) {
      Observer.toggleGreatCircleTo({ kind: 'body', id: entry.config.id });
    }
  }

  // Body right-click → context menu with "Visible range" + "Motion trajectory"
  function onBodyContextMenu(entry, ev) {
    if (!ev) return;
    _showBodyContextMenu(ev, () => activateBodyMode(entry), [_trajectoryMenuItem(entry.config.id)]);
  }

  // Sun left-click → info popup (+ great-circle toggle when compass active)
  function onSunLeftClick(ev) {
    _clearActiveContour(twilightContourGroup);
    const latlng = ev && ev.latlng ? ev.latlng : null;
    if (latlng) _showBodyInfoPopup('sun', latlng);
    if (typeof Observer !== 'undefined' && Observer.toggleGreatCircleTo) {
      Observer.toggleGreatCircleTo({ kind: 'body', id: 'sun' });
    }
  }

  // Sun right-click → context menu (visible range + motion trajectory)
  function onSunContextMenu(ev) {
    if (!ev) return;
    _showBodyContextMenu(ev, activateSunMode, [_trajectoryMenuItem('sun')]);
  }

  const planetEntries = Planets.init(map, now, onBodyLeftClick, onBodyContextMenu);

  // planets.js configures the Moon with the planets; the UI toggles it separately.
  const moonEntry = planetEntries.find((e) => e.config.id === 'moon') || null;
  const planetsOnlyEntries = planetEntries.filter((e) => e.config.id !== 'moon');

  if (typeof BodyTrajectory !== 'undefined') BodyTrajectory.init(map);

  Ecliptic.init(map);
  Ecliptic.update(now);
  if (typeof LunarPath !== 'undefined') {
    LunarPath.init(map);
    LunarPath.update(now);
  }
  if (typeof GalacticEquator !== 'undefined') {
    GalacticEquator.init(map);
    GalacticEquator.update(now);
  }

  // Celestial equator (Dec=0 is the geographic equator): twin rails with ticks, like the ecliptic.
  const _equatorGroup = L.layerGroup();
  let _equatorZoom = -1;

  // Labels are rebuilt each pass; strokes reuse their SVG paths through a pool, since playback
  // re-runs _rebuildEquator on every tick.
  const _equatorLabels = L.layerGroup().addTo(_equatorGroup);
  const _eqPool = GeoUtils.createPolylinePool(_equatorGroup);
  const _eqReveal = GeoUtils.createRevealTracker();

  const _EQ_COLOR = '#7682a0';
  const _EQ_COLOR_DAY = '#90a4cc';
  const _EQ_CASING = '#181d23';

  const _EQ_RAIL_HALF = 0.58;
  const _EQ_MICRO_HALF = 0.35;
  function _eqS(o) {
    return Object.assign({ pane: 'equator', smoothFactor: 0, noClip: true, interactive: false }, o);
  }
  const _EQ_RAIL_CASING = _eqS({ color: _EQ_CASING, weight: 2.8, opacity: 1.0 });
  const _EQ_RAIL_LINE = _eqS({ color: _EQ_COLOR, weight: 1.0, opacity: 0.9 });
  const _EQ_TICK_MAJOR_CASING = _eqS({ color: _EQ_CASING, weight: 2.4, opacity: 1.0 });
  const _EQ_TICK_MAJOR_LINE = _eqS({ color: _EQ_COLOR, weight: 1.1, opacity: 0.9 });
  const _EQ_TICK_MINOR_CASING = _eqS({ color: _EQ_CASING, weight: 1.8, opacity: 1.0 });
  const _EQ_TICK_MINOR_LINE = _eqS({ color: _EQ_COLOR, weight: 0.7, opacity: 0.9 });
  const _EQ_MICRO_TICK = _eqS({ color: _EQ_COLOR, weight: 0.4, opacity: 0.55 });

  // Sidereal time of _eqDate, evaluated once per rebuild for the hundreds of ticks.
  var _eqGmst = 0;

  function _eqRaToLng(raDeg, refLng) {
    var lng = GeoUtils.normLng(raDeg - _eqGmst);
    while (lng - refLng > 180) lng -= 360;
    while (lng - refLng < -180) lng += 360;
    return lng;
  }

  var _eqDate = now;

  function _eqVisibleOffsets(baseLngs) {
    var W = MAP_LNG_WEST,
      E = MAP_LNG_EAST;
    var lo = Infinity,
      hi = -Infinity;
    for (var i = 0; i < baseLngs.length; i++) {
      if (baseLngs[i] < lo) lo = baseLngs[i];
      if (baseLngs[i] > hi) hi = baseLngs[i];
    }
    var out = [];
    for (var w = -2; w <= 2; w++) {
      var off = w * 360;
      if (hi + off < W - 1 || lo + off > E + 1) continue;
      out.push(off);
    }
    return out;
  }

  var _lastEquatorKey = '';
  function _rebuildEquator(date) {
    var _eqz = map.getZoom();
    var _eqTier = _eqz <= 3 ? 0 : _eqz <= 4 ? 1 : 2;

    // Views under 90° wide MUST clip to the viewport ± one width on whole degrees, else z≥5 draws
    // every micro-tick of every world copy; a pan rebuilds once the window moves a degree. Wider
    // views draw all copies across the map range and ignore the view.
    var _eqB = map.getBounds();
    var _eqVw = _eqB.getEast() - _eqB.getWest();
    var _eqSpan = _eqVw < 90 ? [Math.floor(_eqB.getWest() - _eqVw), Math.ceil(_eqB.getEast() + _eqVw)] : null;

    // The key includes day-veil visibility (it gates the casings) and the dictionary version
    // (label text).
    var _eqDict = typeof I18n !== 'undefined' ? I18n.dictVersion() : 0;
    var _eqKey =
      _eqTier +
      '|' +
      (_eqSpan ? _eqSpan.join(',') : 'all') +
      '|' +
      (date || now).getTime() +
      '|' +
      (window._dayMaskVisible ? 1 : 0) +
      '|' +
      _eqDict;
    if (_eqKey === _lastEquatorKey) return;
    _lastEquatorKey = _eqKey;

    _equatorLabels.clearLayers();
    _eqPool.begin();
    _eqReveal.begin();
    _drawEquator(date, _eqSpan);
    _eqPool.end();

    // The rails run across exactly the span _drawEquator clamps to.
    _eqReveal.end(
      _eqSpan ? Math.max(MAP_LNG_WEST, _eqSpan[0]) : MAP_LNG_WEST,
      _eqSpan ? Math.min(MAP_LNG_EAST, _eqSpan[1]) : MAP_LNG_EAST
    );
  }

  // span: [west, east] longitude window to clip to, or null to draw the whole map range.
  function _drawEquator(date, span) {
    var W = span ? Math.max(MAP_LNG_WEST, span[0]) : MAP_LNG_WEST,
      E = span ? Math.min(MAP_LNG_EAST, span[1]) : MAP_LNG_EAST;
    function _inSpan(x) {
      return !span || (x >= span[0] && x <= span[1]);
    }

    var z = map.getZoom();
    _equatorZoom = z;
    _eqDate = date || now;
    _eqGmst = Astronomy.SiderealTime(_eqDate) * 15;

    // Cache the subsolar point once (getSubsolarLatLng is not memoised); _eqStrength uses an inline
    // altitude formula because z≥5 draws hundreds of micro-ticks.
    var _eqCasingDay = (window.C && C.casingDay) || '#484848';
    var _eqSS =
      window._dayMaskVisible && typeof GeoUtils !== 'undefined' && typeof window.getSubsolarLatLng === 'function'
        ? window.getSubsolarLatLng(_eqDate)
        : null;
    function _eqStrength(lat, lng) {
      if (!_eqSS) return 0;
      var D = Math.PI / 180;
      var sinAlt =
        Math.sin(lat * D) * Math.sin(_eqSS.lat * D) +
        Math.cos(lat * D) * Math.cos(_eqSS.lat * D) * Math.cos((lng - _eqSS.lng) * D);
      return GeoUtils.dayStrength(Math.asin(Math.max(-1, Math.min(1, sinAlt))) / D);
    }

    // Twin rails, densified along lng so day strength can vary, then split into runs. Two passes
    // keep both casings beneath both lines.
    var R = _EQ_RAIL_HALF;
    var EQ_RAIL_STEP = 3; // degrees of lng between densified rail vertices
    function _eqRailPts(lat) {
      var pts = [];
      for (var lng = W; lng < E; lng += EQ_RAIL_STEP) pts.push([lat, lng]);
      pts.push([lat, E]);
      return pts;
    }
    var _eqRailRuns = [
      GeoUtils.dayStrengthRuns(_eqRailPts(R), _eqDate),
      GeoUtils.dayStrengthRuns(_eqRailPts(-R), _eqDate),
    ];
    for (var rr = 0; rr < _eqRailRuns.length; rr++) {
      for (var rc = 0; rc < _eqRailRuns[rr].length; rc++) {
        var _run = _eqRailRuns[rr][rc];
        var _csStyle = Object.assign({}, _EQ_RAIL_CASING, {
          color: GeoUtils.lerpHex(_EQ_CASING, _eqCasingDay, _run.t),
        });
        _eqReveal.split(_run.pts).forEach(function (pc) {
          _eqReveal.piece(_eqPool.line(pc.pts, _csStyle), pc);
        });
      }
    }
    for (var rr2 = 0; rr2 < _eqRailRuns.length; rr2++) {
      for (var rc2 = 0; rc2 < _eqRailRuns[rr2].length; rc2++) {
        var _run2 = _eqRailRuns[rr2][rc2];
        var _lnStyle = Object.assign({}, _EQ_RAIL_LINE, { color: GeoUtils.lerpHex(_EQ_COLOR, _EQ_COLOR_DAY, _run2.t) });
        _eqReveal.split(_run2.pts).forEach(function (pc) {
          _eqReveal.piece(_eqPool.line(pc.pts, _lnStyle), pc);
        });
      }
    }

    // RA=0 reference lng; other RAs unwrap into a continuous range from it.
    var refLng = GeoUtils.subStellarPoint(0, 0, _eqDate).lng;

    var ticks = [];
    if (z <= 3) {
      for (var d = 0; d < 360; d += 90) ticks.push({ ra: d, isMajor: true });
    } else if (z === 4) {
      for (var d2 = 0; d2 < 360; d2 += 45) ticks.push({ ra: d2, isMajor: true });
    } else {
      for (var d3 = 0; d3 < 360; d3 += 15) ticks.push({ ra: d3, isMajor: d3 % 45 === 0 });
    }

    var tickLngs = [];
    for (var i = 0; i < ticks.length; i++) {
      tickLngs.push(_eqRaToLng(ticks[i].ra, refLng));
    }
    var offsets = _eqVisibleOffsets(tickLngs);
    if (offsets.length === 0) return;

    var showLabels = z >= 4;
    var _t =
      typeof I18n !== 'undefined'
        ? I18n.t.bind(I18n)
        : function (k) {
            return k;
          };

    for (var i2 = 0; i2 < ticks.length; i2++) {
      var t = ticks[i2];
      var lng = tickLngs[i2];
      var half = _EQ_RAIL_HALF;
      var cs = t.isMajor ? _EQ_TICK_MAJOR_CASING : _EQ_TICK_MINOR_CASING;
      var ln = t.isMajor ? _EQ_TICK_MAJOR_LINE : _EQ_TICK_MINOR_LINE;

      // Short tick → one day strength at lng (lat 0), shared by line + label.
      var _eqT = _eqStrength(0, lng);
      var csCol = Object.assign({}, cs, { color: GeoUtils.lerpHex(_EQ_CASING, _eqCasingDay, _eqT) });
      var lnCol = Object.assign({}, ln, { color: GeoUtils.lerpHex(_EQ_COLOR, _EQ_COLOR_DAY, _eqT) });
      for (var j = 0; j < offsets.length; j++) {
        var x = lng + offsets[j];
        if (!_inSpan(x)) continue;
        var _tickKey = 't' + t.ra + ':' + offsets[j];
        _eqReveal.mark(
          _tickKey,
          _eqPool.line(
            [
              [half, x],
              [-half, x],
            ],
            csCol
          )
        );
        _eqReveal.mark(
          _tickKey,
          _eqPool.line(
            [
              [half, x],
              [-half, x],
            ],
            lnCol
          )
        );
      }
      if (showLabels && t.ra !== 0 && t.ra !== 180) {
        var labelText = t.ra + '°';
        var tickHalo = GeoUtils.lerpHex(_EQ_CASING, _eqCasingDay, _eqT);
        var tickText = GeoUtils.lerpHex(_EQ_COLOR, _EQ_COLOR_DAY, _eqT);

        var eqTickFont = 'font-family:var(--font-map-num);font-size:12px;letter-spacing:0.05em;';
        var eqTickHalo = 'text-shadow:0 0 6px ' + tickHalo + ',0 0 3px ' + tickHalo + ',0 0 1.5px ' + tickHalo + ';';
        var html =
          '<span style="color:' +
          tickText +
          ';' +
          eqTickHalo +
          eqTickFont +
          'transform:translateX(8px);">' +
          labelText +
          '</span>';
        for (var j2 = 0; j2 < offsets.length; j2++) {
          if (!_inSpan(lng + offsets[j2])) continue;
          _eqReveal.mark(
            'd' + t.ra + ':' + offsets[j2],
            L.marker([0, lng + offsets[j2]], {
              pane: 'equator-labels',
              icon: L.divIcon({ className: 'equator-tick-label', html: html, iconSize: [0, 0], iconAnchor: [0, 0] }),
              interactive: false,
              keyboard: false,
            }).addTo(_equatorLabels)
          );
        }
      }
    }

    // 1° micro-ticks (z ≥ 5), skip every 15° (already drawn above)
    if (z >= 5) {
      for (var m = 0; m < 360; m++) {
        if (m % 15 === 0) continue;
        var mLng = _eqRaToLng(m, refLng);
        var mStyle = null;
        for (var j3 = 0; j3 < offsets.length; j3++) {
          var mx = mLng + offsets[j3];
          if (!_inSpan(mx)) continue;

          // Styled lazily: a culled view skips most micro-ticks entirely.
          if (!mStyle) {
            mStyle = Object.assign({}, _EQ_MICRO_TICK, {
              color: GeoUtils.lerpHex(_EQ_COLOR, _EQ_COLOR_DAY, _eqStrength(0, mLng)),
            });
          }
          _eqReveal.mark(
            'm' + m + ':' + offsets[j3],
            _eqPool.line(
              [
                [_EQ_MICRO_HALF, mx],
                [-_EQ_MICRO_HALF, mx],
              ],
              mStyle
            )
          );
        }
      }
    }

    // Name labels anchored at RA midpoints; the text comes from equator.label.
    var EQ_LABEL_RAS = [22.5, 112.5, 202.5, 292.5];
    var nameText = _t('equator.label');
    for (var k = 0; k < EQ_LABEL_RAS.length; k++) {
      var nLng = _eqRaToLng(EQ_LABEL_RAS[k], refLng);
      var _nT = _eqStrength(0, nLng);
      var nameHalo = GeoUtils.lerpHex(_EQ_CASING, _eqCasingDay, _nT);
      var nameColor = GeoUtils.lerpHex(_EQ_COLOR, _EQ_COLOR_DAY, _nT);
      var eqNameFont = 'font-family:var(--font-map);font-size:15px;letter-spacing:0.05em;';
      var eqNameHalo = 'text-shadow:0 0 6px ' + nameHalo + ',0 0 3px ' + nameHalo + ',0 0 1.5px ' + nameHalo + ';';
      var nHtml = '<span style="color:' + nameColor + ';' + eqNameHalo + eqNameFont + '">' + nameText + '</span>';
      for (var j4 = 0; j4 < offsets.length; j4++) {
        if (!_inSpan(nLng + offsets[j4])) continue;
        _eqReveal.mark(
          'n' + k + ':' + offsets[j4],
          L.marker([0, nLng + offsets[j4]], {
            pane: 'equator-labels',
            icon: L.divIcon({ className: 'equator-label', html: nHtml, iconSize: [80, 22], iconAnchor: [40, 11] }),
            interactive: false,
            keyboard: false,
          }).addTo(_equatorLabels)
        );
      }
    }
  }

  _rebuildEquator(now);

  // Hides overlapping labels across sources; the time-tick handler below also schedules it.
  if (typeof LabelCollider !== 'undefined') LabelCollider.init(map);

  const CelestialEquator = {
    addTo: function (m) {
      if (!m.hasLayer(_equatorGroup)) m.addLayer(_equatorGroup);
    },
    removeFrom: function (m) {
      if (m.hasLayer(_equatorGroup)) m.removeLayer(_equatorGroup);
    },
    isOn: function () {
      return map.hasLayer(_equatorGroup);
    },
  };

  // Set when an overlay is unchecked in the layer control, so auto-show does not re-enable it
  // until the parent layer is toggled off and on.
  let _eclipticUserOff = false;
  let _lunarPathUserOff = false;

  function _anyCelestialOn() {
    return (
      map.hasLayer(twilightGroup) ||
      (typeof Sky !== 'undefined' && Sky.getMode() !== 'off') ||
      (moonEntry && map.hasLayer(moonEntry.markerLayer)) ||
      (planetsOnlyEntries.length > 0 && map.hasLayer(planetsOnlyEntries[0].markerLayer))
    );
  }

  function refreshCelestialOverlays() {
    // Ecliptic: auto-on when sun or planets on (unless user manually unchecked)
    const wantEcl =
      map.hasLayer(twilightGroup) || (planetsOnlyEntries.length > 0 && map.hasLayer(planetsOnlyEntries[0].markerLayer));
    if (wantEcl && !_eclipticUserOff) {
      if (!Ecliptic.isOn()) {
        Ecliptic.update(TimeState.current);
        Ecliptic.addTo(map);
      }
    } else if (!wantEcl) {
      if (Ecliptic.isOn()) Ecliptic.removeFrom(map);
      _eclipticUserOff = false;
    }

    // Lunar path: auto-on when moon on (unless user manually unchecked)
    if (typeof LunarPath !== 'undefined') {
      const wantLunar = moonEntry && map.hasLayer(moonEntry.markerLayer);
      if (wantLunar && !_lunarPathUserOff) {
        if (!LunarPath.isOn()) {
          LunarPath.update(TimeState.current);
          LunarPath.addTo(map);
        }
      } else if (!wantLunar) {
        if (LunarPath.isOn()) LunarPath.removeFrom(map);
        _lunarPathUserOff = false;
      }
    }

    // Glow: day and moon masks are mutually exclusive, Sun side first. Sun on shows the day groups;
    // Sun off with Moon on shows moonMaskGroup; no body, glow off or an eclipse conflict: none.
    const _eclipseMasksActive = _conflictStash.has('eclipse-masks');
    const sunOn = map.hasLayer(twilightGroup);
    const moonOn = !!(moonEntry && map.hasLayer(moonEntry.markerLayer));
    const glowOn = _glowExplicitlyOn && !_eclipseMasksActive;

    const showDay = glowOn && sunOn;
    const showMoon = glowOn && !sunOn && moonOn;

    if (showDay) {
      rebuildDayMask(TimeState.current);
      if (!dayMaskGroup._map) dayMaskGroup.addTo(map);
      if (DAY_BRIGHTEN_ENABLED && !dayBrightenGroup._map) dayBrightenGroup.addTo(map);
    } else {
      if (dayMaskGroup._map) map.removeLayer(dayMaskGroup);
      if (dayBrightenGroup._map) map.removeLayer(dayBrightenGroup);
    }

    if (showMoon) {
      rebuildMoonMask(TimeState.current);
      if (!moonMaskGroup._map) moonMaskGroup.addTo(map);
    } else {
      if (moonMaskGroup._map) map.removeLayer(moonMaskGroup);
    }

    // syncLpClip refreshes _twilightActive, reapplies the LP clipPath and calls syncTwilightClips
    // (body labels, dim planet cores).
    syncLpClip();

    window._dayMaskVisible = !!dayMaskGroup._map;

    // Rebuild visible grids so label halos reflect mask visibility
    const _d = TimeState.current;
    if (Ecliptic.isOn()) Ecliptic.update(_d);
    if (typeof LunarPath !== 'undefined' && LunarPath.isOn()) LunarPath.update(_d);
    if (typeof GalacticEquator !== 'undefined' && GalacticEquator.isOn()) GalacticEquator.update(_d);
    if (CelestialEquator.isOn()) _rebuildEquator(_d);

    _syncOverlayCheckboxes();

    // A layer toggled off here detaches its group, so the canvas drops it on this redraw.
    if (_bodyCanvas) _bodyCanvas.redraw();
  }

  // Grid rebuilds after a zoom or pan settle; the grids fade in whatever their previous build had
  // not drawn.
  function _settleGrids(date) {
    GeoUtils.settling(function () {
      if (Ecliptic.isOn()) Ecliptic.update(date);
      if (typeof LunarPath !== 'undefined' && LunarPath.isOn()) LunarPath.update(date);
      if (typeof GalacticEquator !== 'undefined' && GalacticEquator.isOn()) GalacticEquator.update(date);
      if (CelestialEquator.isOn()) _rebuildEquator(date);
    });
  }

  // Set by each zoom and cleared by the moveend rebuild below. Leaflet fires moveend right after
  // zoomend, and that rebuild runs the same chain whenever the view key changed, which a zoom
  // nearly always does; the debounced pass then only covers a zoom the key did not notice.
  let _zoomRebuildPending = false;
  let _zoomEndTimer = null;
  map.on('zoomend', function () {
    _zoomRebuildPending = true;

    // Debounce the expensive chain (grids, veil, planet sizes) so a scroll-wheel zoom through N
    // levels rebuilds once.
    if (_zoomEndTimer) clearTimeout(_zoomEndTimer);
    _zoomEndTimer = setTimeout(function () {
      _zoomEndTimer = null;
      if (!_zoomRebuildPending) return;
      _zoomRebuildPending = false;
      const tStart = performance.now();
      Planets.updateMarkerSizes(map, planetEntries);

      // Rebuild sun marker (disk size depends on zoom via footprintPx)
      const date = typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date();
      placeSunMarker(date);

      // Ecliptic tick density & solar-term names are zoom-tiered.
      _settleGrids(date);
      if (typeof BodyTrajectory !== 'undefined') BodyTrajectory.onViewChange();
      refreshTimeMasks(date);
      Perf.fold('settle:zoomendRebuild', tStart);
    }, 150);
  });

  // These layers clip their wrap copies to the viewport, so panning into a new world copy must
  // re-run update(). viewportRebuildKey (wrap set + viewport bucket) skips pans that reveal nothing
  // new; the wrap set alone would miss intra-wrap pans that scroll clipped copies into view.
  let _lastWrapsKey = '';
  map.on('moveend', function () {
    const key = GeoUtils.viewportRebuildKey(map);
    if (key === _lastWrapsKey) return;
    _lastWrapsKey = key;
    _zoomRebuildPending = false;
    const tStart = performance.now();
    const d = typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date();
    _settleGrids(d);
    if (typeof BodyTrajectory !== 'undefined') BodyTrajectory.onViewChange();

    // Planets, sun and moon also place via placeWrappedLumBody, so their wrap copies depend on the
    // viewport and must be rebuilt after a cross-wrap pan.
    Planets.updateMarkers(map, planetEntries, d);
    placeSunMarker(d);
    refreshTimeMasks(d);
    Perf.fold('settle:moveendRebuild', tStart);
  });

  // At high zoom the veil cap is viewport-densified, so an intra-wrap pan that the handler above
  // skips must still recentre the dense arc; refreshTimeMasks' viewport bucket rate-limits it.
  map.on('moveend', function () {
    if (map.getZoom() < VEIL_DENSIFY_ZOOM) return;
    refreshTimeMasks(typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date());
  });

  // Arm LP night-side clipping (twilight is on by default).
  syncLpClip();

  // Sets the day-mode flag: body class (CSS screen blend on .star-glow / .star-glare), Planets, and
  // one redraw of sun and planets so the tinted halos apply immediately.
  function _setDayMode(active) {
    active = !!active;
    if (_dayModeActive === active) return;
    _dayModeActive = active;
    document.body.classList.toggle('day-mask-active', active);

    // dayMaskGroup and dayBrightenGroup are added by refreshCelestialOverlays, not here.
    if (typeof Planets !== 'undefined' && Planets.setDayMode) {
      Planets.setDayMode(active);
    }

    // Sky pane reads body.day-mask-active for star mag cutoff + line opacity;
    // it must re-apply now that the class flipped.
    if (typeof Sky !== 'undefined' && Sky.refreshDayMode) {
      Sky.refreshDayMode();
    }
    const date = TimeState.current;
    placeSunMarker(date);
    if (typeof Planets !== 'undefined') Planets.updateMarkers(map, planetEntries, date);
  }

  function _rebuildGridLabels() {
    var _d = typeof TimeState !== 'undefined' && TimeState.current ? TimeState.current : new Date();
    if (Ecliptic.isOn()) Ecliptic.update(_d);
    if (typeof LunarPath !== 'undefined' && LunarPath.isOn()) LunarPath.update(_d);
    if (typeof GalacticEquator !== 'undefined' && GalacticEquator.isOn()) GalacticEquator.update(_d);
    if (CelestialEquator.isOn()) _rebuildEquator(_d);
  }
  map.on('overlayadd', function (e) {
    if (e.layer === twilightGroup) {
      syncLpClip();
      _rebuildGridLabels();
    }
    if (e.layer === dayMaskGroup) _setDayMode(true);
  });
  map.on('overlayremove', function (e) {
    if (e.layer === twilightGroup) {
      syncLpClip();
      _rebuildGridLabels();
    }
    if (e.layer === dayMaskGroup) _setDayMode(false);
  });

  // Also track dayMaskGroup through layeradd/layerremove: refreshCelestialOverlays adds it straight
  // to the map.
  map.on('layeradd', function (e) {
    if (e.layer === dayMaskGroup) _setDayMode(true);
  });
  map.on('layerremove', function (e) {
    if (e.layer === dayMaskGroup) _setDayMode(false);
  });

  TimeState.subscribe((date) => {
    placeSunMarker(date);

    rebuildSunVis(date);

    // refreshTimeMasks also re-renders the moonlight mask, so it tracks time even when the day mask
    // is off.
    refreshTimeMasks(date);

    Planets.updateContours(map, planetEntries, date);
    Planets.updateMarkers(map, planetEntries, date);

    // Refresh generic celestial vis range (stars/DSOs/comets/meteors) if active.
    if (activeContourLayer === genericVisContourGroup && _currentGenericVis) {
      _rebuildGenericVis(_currentGenericVis.ra, _currentGenericVis.dec, date);
    }
    updateInnerBodyZOrder(date);
    if (Ecliptic.isOn()) Ecliptic.update(date);
    if (typeof LunarPath !== 'undefined' && LunarPath.isOn()) LunarPath.update(date);
    if (typeof GalacticEquator !== 'undefined' && GalacticEquator.isOn()) GalacticEquator.update(date);
    if (typeof BodyTrajectory !== 'undefined') BodyTrajectory.update(date);
    if (CelestialEquator.isOn()) _rebuildEquator(date);
    syncLpClip(); // also re-applies twilight clip-paths
    _refreshDimPlanetClips(); // re-evaluate dim-planet visibility after mag/illum changes
    if (typeof LabelCollider !== 'undefined') LabelCollider.schedule();
  });

  // The .lp-blend-screen class applies mix-blend-mode: screen, so city lights add over the basemap.
  let lpYear = LightPollution.yearFor(TimeState.current);
  const lpAttribution = (yr) =>
    `Light pollution: <a href="https://djlorenz.github.io/astronomy/lp/">D.J. Lorenz ${yr}</a> (VIIRS)`;
  const lpLayer = tiles(`${LORENZ_BASE}${lpYear}/tile_{z}_{x}_{y}.png`, {
    pane: 'lp',
    attribution: lpAttribution(lpYear),
    opacity: 0.65,
    minZoom: 2,
    maxNativeZoom: 8,
    maxZoom: 19,
    tileSize: 1024,
    zoomOffset: -2,
    className: 'lp-blend-screen',
    errorTileUrl: `${LORENZ_BASE}${lpYear}/black.png`,
  });

  // The layer paints the atlas year of the shown instant. A new year swaps the tile set and the
  // credit; the credit is swapped by hand because Leaflet reads it only when the layer is added.
  TimeState.subscribe((date) => {
    const yr = LightPollution.yearFor(date);
    if (yr === lpYear) return;
    if (map.attributionControl && map.hasLayer(lpLayer)) {
      map.attributionControl.removeAttribution(lpAttribution(lpYear)).addAttribution(lpAttribution(yr));
    }
    lpYear = yr;
    lpLayer.options.attribution = lpAttribution(yr);
    lpLayer.options.errorTileUrl = `${LORENZ_BASE}${yr}/black.png`;
    lpLayer.setUrl(`${LORENZ_BASE}${yr}/tile_{z}_{x}_{y}.png`);
    if (typeof Globe !== 'undefined') Globe.refresh();
  });

  // A 256px tile of the atlas for the globe, cut from the 1024px picture two levels up. Pictures
  // are cached because sixteen tiles share one; a missing one counts as unlit ground.
  const LP_PICTURES_KEPT = 24;
  const _lpPictures = new Map();

  function lpGlobeTile({ x, y, z }) {
    const url = L.Util.template(lpLayer._url, { z: z - 2, x: x >> 2, y: y >> 2 });
    if (!_lpPictures.has(url)) {
      if (_lpPictures.size >= LP_PICTURES_KEPT) _lpPictures.delete(_lpPictures.keys().next().value);
      _lpPictures.set(
        url,
        new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = url;
        })
      );
    }
    return _lpPictures.get(url).then((img) => {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 256;
      const ctx = tile.getContext('2d');
      ctx.fillRect(0, 0, 256, 256);
      if (img) ctx.drawImage(img, (x & 3) * 256, (y & 3) * 256, 256, 256, 0, 0, 256, 256);
      return tile;
    });
  }

  // One row per basemap, feeding the layer control and the permalink; the first row is the default.
  // `applyBasemapOverlays` dispatches on the display name, so the control's labels MUST come from
  // this table.
  const BASEMAPS = [
    { token: 'carto', name: 'CARTO Dark Matter', layer: baseDarkGroup },
    { token: 'stadia', name: 'Stadia Alidade Smooth Dark', layer: baseStadiaSmoothDark },
    { token: 'esri', name: 'Esri Dark Gray Canvas', layer: baseEsriDarkGroup },
    { token: 'openfreemap', name: 'OpenFreeMap Dark', layer: baseOpenFreeMapDark },
  ];

  const LocateControl = L.Control.extend({
    options: { position: 'topright' },
    onAdd: function () {
      const box = L.DomUtil.create('div', 'locate-control layer-toggle-control');
      const btn = L.DomUtil.create('button', 'layer-btn geo-locate-btn', box);
      btn.type = 'button';
      btn.dataset.i18nAria = 'map.here';
      btn.dataset.i18nTitle = 'map.here';
      btn.setAttribute('aria-label', I18n.t('map.here'));
      btn.dataset.tip = I18n.t('map.here');
      btn.innerHTML =
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<polygon points="3 11 22 2 13 21 11 13 3 11"/></svg>';
      btn.addEventListener('click', () => Sidebar.locate(btn));
      L.DomEvent.disableClickPropagation(box);
      return box;
    },
  });
  if (typeof Observer !== 'undefined') Observer.addHomeButton(map);
  new LocateControl().addTo(map);

  const layerControl = L.control
    .layers(Object.fromEntries(BASEMAPS.map((b) => [b.name, b.layer])), null, { position: 'topright' })
    .addTo(map);

  if (typeof AppState !== 'undefined') {
    AppState.registerParam('base', {
      get: () => {
        const active = BASEMAPS.find((b) => map.hasLayer(b.layer));

        // The default serializes as null so it stays out of the URL entirely.
        return active && active !== BASEMAPS[0] ? active.token : null;
      },
      set: (val) => {
        const next = BASEMAPS.find((b) => b.token === val) || BASEMAPS[0];
        for (const b of BASEMAPS) {
          if (b !== next) map.removeLayer(b.layer);
        }
        map.addLayer(next.layer);
        applyBasemapOverlays(next.name);
      },
    });
  }

  // Leaflet's native control titles render as white tooltips: swap them for data-tip chips
  // (js/glossary-tip.js). The layers toggle gets no tip; zoom tips follow the locale.
  (function themeLeafletControlTips() {
    const container = map.getContainer();

    container.querySelectorAll('.leaflet-control-layers-toggle').forEach((el) => {
      el.removeAttribute('title');
      delete el.dataset.tip;
    });

    // Leaflet never re-localizes its zoom titles, so re-apply on every locale change.
    function applyZoomTips() {
      for (const dir of ['in', 'out']) {
        const btn = container.querySelector('.leaflet-control-zoom-' + dir);
        if (!btn) continue;
        const label = I18n.t('map.zoom_' + dir);
        btn.dataset.tip = label;
        btn.setAttribute('aria-label', label);
        btn.removeAttribute('title');
      }
    }
    applyZoomTips();
    if (typeof I18n !== 'undefined' && I18n.subscribe) I18n.subscribe(applyZoomTips);

    // The attribution prefix is rebuilt on every _update(), so swap title for data-tip in the
    // stored prefix.
    const ac = map.attributionControl;
    const p = ac && ac.options && ac.options.prefix;
    if (ac && typeof ac.setPrefix === 'function' && typeof p === 'string' && /\stitle=/.test(p)) {
      ac.setPrefix(p.replace(/(\s)title=(["'])/, '$1data-tip=$2'));
    }
  })();

  // Delayed collapse lets the pointer cross the gap between toggle and list. The first toggle click
  // pins the panel open; the second unpins and collapses.
  (function () {
    const ctn = layerControl.getContainer();
    let collapseTimer = null;
    let pinned = false;

    ctn.addEventListener('mouseenter', function () {
      if (collapseTimer) {
        clearTimeout(collapseTimer);
        collapseTimer = null;
      }
    });
    ctn.addEventListener('mouseleave', function () {
      if (pinned) return;
      collapseTimer = setTimeout(function () {
        layerControl.collapse();
      }, 300);
    });

    L.DomEvent.off(ctn, 'mouseleave', layerControl.collapse, layerControl);
    L.DomEvent.off(ctn, 'mouseout', layerControl.collapse, layerControl);

    const toggle = ctn.querySelector('.leaflet-control-layers-toggle');
    if (toggle) {
      toggle.addEventListener('click', function () {
        if (pinned) {
          pinned = false;
          ctn.classList.remove('layers-pinned');
          if (collapseTimer) {
            clearTimeout(collapseTimer);
            collapseTimer = null;
          }
          layerControl.collapse();
        } else {
          pinned = true;
          ctn.classList.add('layers-pinned');
          layerControl.expand();
        }
      });
    }

    const list = ctn.querySelector('.leaflet-control-layers-list');
    if (list) {
      list.addEventListener('mouseenter', function () {
        if (collapseTimer) {
          clearTimeout(collapseTimer);
          collapseTimer = null;
        }
      });
    }
  })();

  let _overlaySection = null;
  let _lightingGroupEl = null;
  let _eclipticCb = null,
    _lunarPathCb = null,
    _equatorCb = null,
    _galacticEquatorCb = null;
  let _glowCb = null;
  let _overlaysConfig = null;

  // Section title shared by the base-map, overlay and cloud-source groups.
  function makeTitle(i18nKey) {
    const el = document.createElement('div');
    el.className = 'layer-section-title';
    el.dataset.i18nKey = i18nKey;
    el.textContent = _t(i18nKey);
    return el;
  }

  const _layerList = layerControl.getContainer().querySelector('.leaflet-control-layers-list');
  (function () {
    const list = _layerList;
    if (!list) return;
    const _t =
      typeof I18n !== 'undefined'
        ? I18n.t.bind(I18n)
        : function (k) {
            return k;
          };

    const baseDiv = list.querySelector('.leaflet-control-layers-base');
    if (baseDiv) {
      list.insertBefore(makeTitle('layerctrl.basemap'), baseDiv);
    }

    // Outer wrapper for all overlay groups; shown only while some celestial layer is on.
    const section = (_overlaySection = document.createElement('div'));
    section.className = 'celestial-overlays';
    section.style.display = 'none';

    const overlays = (_overlaysConfig = [
      { key: 'overlay.ecliptic', color: '#c9a86a', dash: false, group: 'grids' },
      { key: 'overlay.equator', color: '#7682a0', dash: false, group: 'grids' },
      { key: 'overlay.lunar_path', color: '#9fb4c4', dash: true, group: 'grids' },
      { key: 'overlay.galactic_equator', color: '#b09cc4', dash: true, group: 'grids' },
      {
        key: 'overlay.glow',
        dash: false,
        group: 'lighting',
        labelFn: () => _t('overlay.twilight_mask') + ' / ' + _t('overlay.moonlight_mask'),
        swatchStyle: 'linear-gradient(to right, #f5f2ee 0 50%, #eef2f5 50% 100%)',
      },
    ]);

    const groups = {
      grids: { titleKey: 'layerctrl.grids', el: document.createElement('div') },
      lighting: { titleKey: 'layerctrl.lighting', el: document.createElement('div') },
    };
    for (const g of Object.values(groups)) {
      g.el.className = 'celestial-overlays overlay-group';
      g.el.appendChild(makeTitle(g.titleKey));
      section.appendChild(g.el);
    }
    _lightingGroupEl = groups.lighting.el;

    const cbs = [];
    for (const o of overlays) {
      const row = document.createElement('div');
      row.className = 'celestial-overlay-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.overlayKey = o.key;
      const swatch = document.createElement('span');
      swatch.className = 'overlay-swatch';
      if (o.swatchStyle) {
        swatch.style.background = o.swatchStyle;
        swatch.style.height = '8px';
        swatch.style.borderRadius = '1px';
      } else {
        const sw = o.dash ? '2px dashed ' + o.color : '2px solid ' + o.color;
        swatch.style.borderBottom = sw;
      }
      const span = document.createElement('span');
      span.className = 'overlay-label-text';
      span.textContent = o.labelFn ? o.labelFn() : _t(o.key);
      row.appendChild(cb);
      row.appendChild(swatch);
      row.appendChild(span);
      row.addEventListener('click', function (e) {
        if (e.target !== cb) {
          cb.checked = !cb.checked;
          cb.dispatchEvent(new Event('change', { bubbles: true }));
        }
      });
      groups[o.group].el.appendChild(row);
      cbs.push(cb);
    }
    _eclipticCb = cbs[0];
    _equatorCb = cbs[1];
    _lunarPathCb = cbs[2];
    _galacticEquatorCb = cbs[3];
    _glowCb = cbs[4];

    _eclipticCb.addEventListener('change', function () {
      if (this.checked) {
        _eclipticUserOff = false;
        Ecliptic.update(TimeState.current);
        Ecliptic.addTo(map);
      } else {
        _eclipticUserOff = true;
        Ecliptic.removeFrom(map);
      }
    });
    _lunarPathCb.addEventListener('change', function () {
      if (typeof LunarPath === 'undefined') return;
      if (this.checked) {
        _lunarPathUserOff = false;
        LunarPath.update(TimeState.current);
        LunarPath.addTo(map);
      } else {
        _lunarPathUserOff = true;
        LunarPath.removeFrom(map);
      }
    });
    _equatorCb.addEventListener('change', function () {
      if (this.checked) {
        _rebuildEquator(TimeState.current);
        CelestialEquator.addTo(map);
      } else {
        CelestialEquator.removeFrom(map);
      }
    });
    _galacticEquatorCb.addEventListener('change', function () {
      if (typeof GalacticEquator === 'undefined') return;
      if (this.checked) {
        GalacticEquator.update(TimeState.current);
        GalacticEquator.addTo(map);
      } else {
        GalacticEquator.removeFrom(map);
      }
    });
    _glowCb.addEventListener('change', function () {
      _glowExplicitlyOn = this.checked;
      refreshCelestialOverlays();
    });

    list.appendChild(section);
    L.DomEvent.disableClickPropagation(section);
    section.addEventListener('change', function (e) {
      e.stopPropagation();
    });
  })();

  function _syncOverlayCheckboxes() {
    if (_eclipticCb) _eclipticCb.checked = Ecliptic.isOn();
    if (_lunarPathCb) _lunarPathCb.checked = typeof LunarPath !== 'undefined' && LunarPath.isOn();
    if (_equatorCb) _equatorCb.checked = CelestialEquator.isOn();
    if (_galacticEquatorCb)
      _galacticEquatorCb.checked = typeof GalacticEquator !== 'undefined' && GalacticEquator.isOn();
    if (_glowCb) _glowCb.checked = _glowExplicitlyOn;
    if (_overlaySection) {
      _overlaySection.style.display = _anyCelestialOn() ? '' : 'none';
    }
    if (_lightingGroupEl) {
      const sunOn = map.hasLayer(twilightGroup);
      const moonOn = !!(moonEntry && map.hasLayer(moonEntry.markerLayer));
      _lightingGroupEl.style.display = sunOn || moonOn ? '' : 'none';
    }
    if (typeof I18n !== 'undefined' && _overlaysConfig && _overlaySection) {
      const items = _overlaySection.querySelectorAll('.overlay-label-text');
      for (let i = 0; i < items.length && i < _overlaysConfig.length; i++) {
        const o = _overlaysConfig[i];
        items[i].textContent = o.labelFn ? o.labelFn() : I18n.t(o.key);
      }

      // Refresh section titles (basemap title lives outside _overlaySection). The list is held by
      // reference: on a phone it stands in the sheet, outside its control.
      const list = _layerList;
      if (list) {
        for (const el of list.querySelectorAll('.layer-section-title[data-i18n-key]')) {
          el.textContent = I18n.t(el.dataset.i18nKey);
        }
      }
    }
  }

  function applyBasemapOverlays(name) {
    const isStadiaDark = name.includes('Stadia') && name.includes('Dark');
    const isCartoDark = name.includes('CARTO Dark');
    mulTileEl.style.display = isStadiaDark ? '' : 'none';
    mulEl.style.display = isCartoDark ? '' : 'none';
  }
  applyBasemapOverlays('CARTO Dark Matter');
  map.on('baselayerchange', function (e) {
    applyBasemapOverlays(e.name);
  });

  const cloudsCtl = Clouds.init(map);
  PinPopup.init(map, _isLayerActive);

  if (typeof AppState !== 'undefined') {
    AppState.registerParam('cloud', {
      get: function () {
        const id = cloudsCtl.climSource();
        return id === CloudClim.SOURCES[0].id ? null : id;
      },
      set: function (val) {
        const next = CloudClim.SOURCES.find((s) => s.id === val) || CloudClim.SOURCES[0];
        cloudsCtl.setClimSource(next.id);
        if (toggleCtrl && toggleCtrl._update) toggleCtrl._update();
      },
    });
  }

  const eclipseCtl = typeof Eclipse !== 'undefined' ? Eclipse.init(map) : null;
  if (typeof PlanetEvents !== 'undefined') PlanetEvents.init(map);

  // Rules are implicit (no UI). When a trigger layer turns on, its victims are closed or
  // suppressed; 'hide-overlay' victims also lose their dropdown checkbox row.
  const LAYER_CONFLICTS = [
    // No 'eclipse-masks' rule: the glow masks stay on with Eclipses so the lunar-eclipse red veil
    // shows. TODO: the _conflictStash.has('eclipse-masks') checks are inert while it is absent.
    // Eclipse suppresses constellation/xingguan overlays (lines, bounds, labels)
    { id: 'eclipse-sky-ovl', trigger: 'eclipse', victims: ['constellation_overlays'], type: 'suppress' },
    // Stars, light pollution and cloud all repaint the same ground in the same
    // register, so any two of them on at once read as one unreadable wash.
    { id: 'sky-lp', trigger: 'sky', victims: ['lp', 'clouds'], type: 'mutual' },
    { id: 'lp-sky', trigger: 'lp', victims: ['sky', 'clouds'], type: 'mutual' },
    { id: 'clouds-sky-lp', trigger: 'clouds', victims: ['sky', 'lp'], type: 'mutual' },
  ];

  const _conflictStash = new Map();
  let _enforcingConflicts = false;

  // The Planets & Comets list serves the planets layer and the Moon layer (lunar phases). Call
  // after either one goes on or off; the panel closes once both are off.
  function syncPlanetEventList(on) {
    if (typeof Sidebar === 'undefined' || typeof PlanetEvents === 'undefined' || typeof AppState === 'undefined')
      return;
    if (on) {
      Sidebar.onLayerToggle('planet-events', true);
      PlanetEvents.ready(() => Sidebar.showPlanetEventList(PlanetEvents.makeListController(), null));
    } else if (!AppState.isLayerOn('planets') && !AppState.isLayerOn('moon')) {
      Sidebar.onLayerToggle('planet-events', false);
    }
  }

  function _isLayerActive(key) {
    if (key === 'eclipse')
      return eclipseCtl && (map.hasLayer(eclipseCtl.soloLayer) || map.hasLayer(eclipseCtl.eclipseListLayer));
    if (key === 'sky') return typeof Sky !== 'undefined' && Sky.getMode() !== 'off';
    if (key === 'lp') return map.hasLayer(lpLayer);
    if (key === 'clouds') return map.hasLayer(cloudsCtl.layer);
    if (key === 'glow')
      return _glowExplicitlyOn && (map.hasLayer(twilightGroup) || !!(moonEntry && map.hasLayer(moonEntry.markerLayer)));
    if (key === 'constellation_overlays') return typeof Sky !== 'undefined' && Sky.getMode() !== 'off';
    return false;
  }

  function _captureState(key) {
    if (key === 'glow') return { explicitlyOn: _glowExplicitlyOn };
    if (key === 'constellation_overlays') return {};
    if (key === 'lp') return { onMap: map.hasLayer(lpLayer) };
    if (key === 'clouds') return { onMap: map.hasLayer(cloudsCtl.layer) };
    if (key === 'sky') return { mode: typeof Sky !== 'undefined' ? Sky.getMode() : 'off' };
    return {};
  }

  function _deactivateLayer(key) {
    if (key === 'glow') {
      _glowExplicitlyOn = false;
      refreshCelestialOverlays();
    } else if (key === 'constellation_overlays') {
      if (typeof Sky !== 'undefined') Sky.suppressOverlays();
    } else if (key === 'lp') {
      if (map.hasLayer(lpLayer)) map.removeLayer(lpLayer);
    } else if (key === 'clouds') {
      if (map.hasLayer(cloudsCtl.layer)) map.removeLayer(cloudsCtl.layer);
    } else if (key === 'sky') {
      if (typeof Sky !== 'undefined') {
        Sky.setMode('off', { skipAnim: true });
        if (toggleCtrl && toggleCtrl._skyBtn) {
          toggleCtrl._skyBtn.dataset.skyState = 'off';
          toggleCtrl._skyBtn.setAttribute('aria-pressed', 'false');
          toggleCtrl._syncStepNames();
        }
        if (typeof Asterism !== 'undefined') Asterism.hide();
        refreshCelestialOverlays();
      }
    }
  }

  function _restoreLayer(key, saved) {
    if (key === 'glow') {
      _glowExplicitlyOn = saved.explicitlyOn;
      refreshCelestialOverlays();
    } else if (key === 'constellation_overlays') {
      if (typeof Sky !== 'undefined') Sky.restoreOverlays();
    }

    // 'lp', 'sky' and 'clouds' are mutual-exclude victims, not restored on trigger-off
  }

  function _getOverlayRow(victimKey) {
    if (!_overlaySection) return null;
    const overlayKey = 'overlay.' + victimKey;
    const cbs = _overlaySection.querySelectorAll('input[type="checkbox"]');
    for (const cb of cbs) {
      if (cb.dataset.overlayKey === overlayKey) return cb.closest('.celestial-overlay-item');
    }
    return null;
  }

  function enforceConflicts(changedKey, isNowOn) {
    if (_enforcingConflicts) return;
    _enforcingConflicts = true;
    try {
      for (const rule of LAYER_CONFLICTS) {
        if (rule.trigger !== changedKey) continue;
        if (isNowOn && !_conflictStash.has(rule.id)) {
          const saved = {};
          for (const victim of rule.victims) {
            saved[victim] = _captureState(victim);
            _deactivateLayer(victim);
            if (rule.type === 'hide-overlay') {
              const row = _getOverlayRow(victim);
              if (row) row.style.display = 'none';
            }
          }
          if (rule.type !== 'mutual') _conflictStash.set(rule.id, saved);
        } else if (!isNowOn && _conflictStash.has(rule.id)) {
          const saved = _conflictStash.get(rule.id);
          _conflictStash.delete(rule.id);
          for (const victim of rule.victims) {
            if (rule.type === 'hide-overlay') {
              const row = _getOverlayRow(victim);
              if (row) row.style.display = '';
            }
            _restoreLayer(victim, saved[victim]);
          }

          // Re-sync checkbox checked states after restoration (they may have
          // been set before the restore ran, leaving a stale false state)
          _syncOverlayCheckboxes();
        }
      }

      // Layers deactivated above need their button pressed state refreshed.
      if (isNowOn) toggleCtrl && toggleCtrl._update && toggleCtrl._update();
    } finally {
      _enforcingConflicts = false;
    }
  }

  // Icon-only button; data-tip (js/glossary-tip.js) and aria-label carry the translated layer name.
  function makeLayerBtn(opts) {
    const btn = L.DomUtil.create('button', 'layer-btn');
    btn.type = 'button';
    btn.dataset.layer = opts.id;
    btn.dataset.tip = opts.title;
    btn.setAttribute('aria-label', opts.ariaLabel || opts.title);
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = '<span class="layer-icon" aria-hidden="true">' + (opts.iconHtml || '') + '</span>';

    // A button that steps through several modes shows, on the phone sheet, one pip for each and
    // the name of the mode in use.
    for (let i = 0, pips = null; i < (opts.steps || 0); i++) {
      pips = pips || L.DomUtil.create('span', 'layer-pips', btn);
      L.DomUtil.create('i', '', pips);
    }
    if (opts.steps) L.DomUtil.create('span', 'layer-step', btn);
    return btn;
  }

  const SKY_MODES = ['stars', 'iau', 'cn'];

  // SVG icons in a 40-unit viewBox scaled by CSS; currentColor themes them. Each icon is shifted so
  // the midpoint of its ink-box centre and ink centroid sits on y=20.
  const SVG_SUN =
    '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" xmlns="http://www.w3.org/2000/svg"><circle cx="20" cy="20" r="14" stroke-width="3"/><circle cx="20" cy="20" r="3" fill="currentColor" stroke="none"/></svg>';

  // Crescent: outer circle r=16 at (24,20) minus inner circle r=14 at (32,20). Both arcs MUST bulge
  // left: the second arc runs bottom to top, so it needs sweep=1 where the first uses sweep=0.
  const SVG_MOON =
    '<svg viewBox="0 0 40 40" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M31.75 6 A16 16 0 1 0 31.75 34 A14 14 0 1 1 31.75 6 Z"/></svg>';

  // Satellite: an outlined body between two outlined wings, rotated 35° about the viewBox centre.
  // The assembly MUST stay point-symmetric about (20, 20); the wing tips run past the viewBox edge,
  // so the rail svg MUST NOT clip.
  const SVG_SAT =
    '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="3" xmlns="http://www.w3.org/2000/svg"><g transform="translate(1 1) rotate(35 20 20)"><rect x="1" y="13.3" width="11.2" height="13.4" rx="1"/><rect x="27.8" y="13.3" width="11.2" height="13.4" rx="1"/><rect x="13.3" y="4.3" width="13.4" height="31.4" rx="1"/></g></svg>';

  // The upper arch and the lower ribbon of an aurora curtain, each a closed chain of four cubics.
  // The arch is mirror-symmetric about x=20 with a corner at each tip; the ribbon is smooth.
  const SVG_AURORA =
    '<svg viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg"><path d="M20 4.3 C4 4.3 1.2 18.8 1.6 19.3 C4 18 11.7 11.1 20 11.1 C28.3 11.1 36 18 38.4 19.3 C38.8 18.8 36 4.3 20 4.3 Z M1.3 25.3 C1.4 25.3 -0.3 29.8 7.5 32.8 C18.2 36.8 39.4 33.7 38.9 26.4 C38.8 25.5 32.1 29.3 26.1 27 C21.1 25 5.7 21.9 1.3 25.3 Z" fill="currentColor" stroke="none"/></svg>';

  // Planet r=13 with a ring (a=21.67, b=5.78) tilted -15°. One elliptical arc traces only the
  // visible ring, from disc intersection (7.92, 15.21) via left tip, bottom and right tip to
  // (32.08, 15.21); the back of the ring is hidden behind the disc.
  const SVG_PLANETS =
    '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg"><g transform="translate(0 -0.4)"><circle cx="20" cy="20" r="13"/><g transform="rotate(-15 20 20)"><path d="M7.92 15.21 A21.67 5.78 0 1 0 32.08 15.21"/></g></g></svg>';

  // Eclipse: a filled r=13 disc at (15, 24) and an outlined r=11 ring at (25, 16), drawn last so
  // its stroke covers the disc.
  const SVG_ECLIPSE =
    '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg"><g transform="translate(0 -1)"><circle cx="15" cy="24" r="13" fill="currentColor" stroke="none"/><circle cx="25" cy="16" r="11"/></g></svg>';

  // Aries (♈) silhouette in a 568×540 source space, scaled by 0.0598591 and translated to center
  // it in the viewBox. evenodd keeps the inner horn-curl voids.
  const SVG_SKY =
    '<svg viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg"><g transform="translate(3.99 3.34) scale(0.0598591)" fill="currentColor" fill-rule="evenodd"><path d="M81.000 3.936 C 63.356 7.663,47.045 16.756,33.768 30.269 C 17.355 46.971,6.878 67.533,2.311 92.000 C -0.072 104.764,-0.054 131.693,2.345 145.000 C 6.282 166.837,12.047 183.915,23.527 207.750 L 30.872 223.000 53.467 223.000 C 73.643 223.000,76.131 222.821,76.703 221.332 C 77.055 220.414,76.533 218.276,75.542 216.582 C 61.371 192.333,51.148 164.819,47.953 142.324 C 46.142 129.573,47.196 103.458,49.944 93.000 C 57.837 62.960,77.108 44.972,101.355 45.012 C 113.869 45.033,123.779 48.865,136.727 58.692 C 172.613 85.927,209.906 166.509,231.506 263.491 C 250.473 348.647,261.000 439.522,261.000 518.100 L 261.000 538.038 283.750 537.769 L 306.500 537.500 306.702 520.500 C 307.150 482.759,309.727 436.088,313.023 406.000 C 322.216 322.086,337.086 246.975,356.181 188.003 C 374.218 132.302,402.566 80.387,427.000 58.313 C 457.057 31.159,494.639 37.342,511.367 72.192 C 518.130 86.281,520.155 95.471,520.740 114.736 C 521.293 132.907,520.351 141.577,515.980 158.559 C 512.070 173.749,506.228 188.897,497.817 205.654 C 493.608 214.038,490.962 220.458,491.325 221.404 C 491.860 222.798,494.710 223.000,513.897 223.000 C 532.070 223.000,536.115 222.742,537.355 221.502 C 541.460 217.397,554.961 185.792,560.018 168.449 C 576.747 111.076,566.303 59.696,531.262 26.971 C 513.266 10.165,491.927 2.000,466.000 2.000 C 425.880 2.000,391.461 24.183,361.271 69.500 C 320.633 130.498,294.760 221.195,285.461 335.250 C 285.114 339.512,284.450 343.000,283.987 343.000 C 283.136 343.000,282.915 341.427,280.965 321.500 C 271.207 221.792,247.575 137.810,212.869 79.500 C 190.889 42.572,163.397 16.818,136.014 7.505 C 119.202 1.787,97.761 0.396,81.000 3.936"/></g></svg>';

  // Lantern silhouette as one evenodd compound path.
  const SVG_LP =
    '<svg viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg"><g transform="translate(0 -2.1)"><path d="M15.040 4.452 C 14.377 5.251,13.988 6.713,14.176 7.702 C 14.651 10.211,21.922 10.827,23.622 8.502 C 24.725 6.994,25.077 6.988,27.883 8.439 C 32.481 10.817,33.097 12.869,32.784 24.748 L 32.500 35.500 29.089 26.000 C 24.708 13.800,23.287 11.000,21.474 11.000 C 19.735 11.000,19.660 11.436,20.998 13.764 C 21.547 14.719,23.552 19.887,25.455 25.250 L 28.914 35.000 18.614 35.000 L 8.315 35.000 11.650 25.250 C 13.484 19.887,15.438 14.719,15.992 13.764 C 17.341 11.439,17.267 11.000,15.526 11.000 C 13.712 11.000,12.259 13.864,8.039 25.750 C 5.145 33.902,4.473 35.000,2.377 35.000 L 0.000 35.000 L 0.000 38.000 L 40.000 38.000 L 40.000 35.000 L 38.000 35.000 C 36.117 35.000,36.000 34.333,36.000 23.577 C 36.000 12.834,35.850 11.975,33.486 9.166 C 29.335 4.233,17.691 1.257,15.040 4.452" fill="currentColor" stroke="none" fill-rule="evenodd"/></g></svg>';

  // A star behind a cloud: three lobes over a flat base, and a four-point star above them masked
  // 2 units clear of the cloud.
  const SVG_CLOUD =
    '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg"><g transform="translate(-1.6 -2.57) scale(1.08)" stroke-width="2.78"><mask id="layer-cloud-star-cut"><rect width="40" height="40" fill="#fff"/><path d="M9.75 34.5 A6.5 6.5 0 0 1 9.26 21.52 A9 9 0 0 1 26.74 24.04 A6 6 0 1 1 30.75 34.5 Z" fill="#000" stroke="#000" stroke-width="6.48"/></mask><path d="M29 0 Q29 11 40 11 Q29 11 29 22 Q29 11 18 11 Q29 11 29 0 Z" fill="currentColor" stroke="none" mask="url(#layer-cloud-star-cut)"/><path d="M9.75 34.5 A6.5 6.5 0 0 1 9.26 21.52 A9 9 0 0 1 26.74 24.04 A6 6 0 1 1 30.75 34.5 Z"/></g></svg>';

  // The search box at 220px, enough for its hint in every language, and the 16px between it and the
  // rail. In the narrowest windows the rail still keeps MIN_ICONS and the box gives way.
  const SEARCH_ROOM = 236;
  const MIN_ICONS = 3;

  const LayerToggleControl = L.Control.extend({
    options: { position: 'topleft' },

    onAdd: function () {
      const container = L.DomUtil.create('div', 'layer-toggle-control');

      const _t =
        typeof I18n !== 'undefined'
          ? I18n.t.bind(I18n)
          : function (k) {
              return k;
            };

      // The Sun button id MUST stay 'twilight': the i18n title map and the layer registry key on
      // it.
      const twBtn = (this._twBtn = makeLayerBtn({
        id: 'twilight',
        title: _t('layer.sun'),
        iconHtml: SVG_SUN,
      }));
      L.DomEvent.on(twBtn, 'click', function (e) {
        L.DomEvent.preventDefault(e);
        L.DomEvent.stopPropagation(e);
        if (map.hasLayer(twilightGroup)) {
          map.removeLayer(twilightGroup);

          if (map.hasLayer(twilightContourGroup)) map.removeLayer(twilightContourGroup);
          if (activeContourLayer === twilightContourGroup) activeContourLayer = null;
        } else {
          // Marker only; the contour is opt-in via a click on the Sun marker (activateSunMode).
          map.addLayer(twilightGroup);

          // OFF to ON: reset glow so daylight returns when the Sun layer reopens (skipped while an
          // 'eclipse-masks' stash exists).
          if (!_conflictStash.has('eclipse-masks')) _glowExplicitlyOn = true;
        }
        refreshCelestialOverlays();
      });

      if (moonEntry) {
        const moonBtn = (this._moonBtn = makeLayerBtn({
          id: 'moon',
          title: _t('layer.moon'),
          iconHtml: SVG_MOON,
        }));
        L.DomEvent.on(moonBtn, 'click', function (e) {
          L.DomEvent.preventDefault(e);
          L.DomEvent.stopPropagation(e);
          if (map.hasLayer(moonEntry.markerLayer)) {
            map.removeLayer(moonEntry.markerLayer);

            if (map.hasLayer(moonEntry.contourLayer)) map.removeLayer(moonEntry.contourLayer);
            if (activeContourLayer === moonEntry.contourLayer) activeContourLayer = null;

            syncPlanetEventList(false);
          } else {
            // Marker only; the contour is opt-in via a click on the Moon marker (activateBodyMode).
            map.addLayer(moonEntry.markerLayer);
            Planets.updateMarkers(map, planetEntries, TimeState.current);

            // OFF to ON: reset glow so moonlight (or daylight if the Sun is on) returns.
            if (!_conflictStash.has('eclipse-masks')) _glowExplicitlyOn = true;

            syncPlanetEventList(true);
          }

          // refreshCelestialOverlays() centrally manages moonMaskGroup
          // add/remove via the glow precedence logic.
          refreshCelestialOverlays();
        });
      }

      const planetsBtn = (this._planetsBtn = makeLayerBtn({
        id: 'planets',
        title: _t('layer.planets'),
        iconHtml: SVG_PLANETS,
      }));
      L.DomEvent.on(planetsBtn, 'click', function (e) {
        L.DomEvent.preventDefault(e);
        L.DomEvent.stopPropagation(e);
        const isOn = planetsOnlyEntries.length > 0 && map.hasLayer(planetsOnlyEntries[0].markerLayer);
        if (isOn) {
          for (var i = 0; i < planetsOnlyEntries.length; i++) {
            var ent = planetsOnlyEntries[i];
            if (map.hasLayer(ent.markerLayer)) map.removeLayer(ent.markerLayer);
            if (map.hasLayer(ent.contourLayer)) map.removeLayer(ent.contourLayer);
            if (activeContourLayer === ent.contourLayer) activeContourLayer = null;
          }

          // Jupiter/Saturn moons live in layer groups gated on the parent marker being on the map;
          // re-run the marker pass so they clear immediately.
          Planets.updateMarkers(map, planetEntries, TimeState.current);
          if (typeof Asteroids !== 'undefined') Asteroids.removeFrom(map);
          if (typeof Comet !== 'undefined') Comet.removeFrom(map);

          syncPlanetEventList(false);
        } else {
          for (var j = 0; j < planetsOnlyEntries.length; j++) {
            if (!map.hasLayer(planetsOnlyEntries[j].markerLayer)) map.addLayer(planetsOnlyEntries[j].markerLayer);
          }
          Planets.updateMarkers(map, planetEntries, TimeState.current);
          if (typeof Asteroids !== 'undefined') Asteroids.addTo(map);
          if (typeof Comet !== 'undefined') Comet.addTo(map);
          syncPlanetEventList(true);
        }
        refreshCelestialOverlays();
      });

      const self = this;
      const cloudBtn = (this._cloudBtn = makeLayerBtn({
        id: 'cloud',
        title: _t('layer.clouds'),
        iconHtml: SVG_CLOUD,
        steps: CloudClim.SOURCES.length,
      }));
      L.DomEvent.on(cloudBtn, 'click', function (e) {
        L.DomEvent.preventDefault(e);
        L.DomEvent.stopPropagation(e);

        // One step per climatology record, then off. The layer always comes back on with the
        // first record, as the eclipse button comes back in its first mode.
        const ids = CloudClim.SOURCES.map((s) => s.id);
        if (!map.hasLayer(cloudsCtl.layer)) {
          cloudsCtl.setClimSource(ids[0]);
          map.addLayer(cloudsCtl.layer);
          cloudsCtl.refresh();
        } else {
          const next = ids[ids.indexOf(cloudsCtl.climSource()) + 1];
          if (next) cloudsCtl.setClimSource(next);
          else map.removeLayer(cloudsCtl.layer);
        }
        self._update();
      });

      if (eclipseCtl) {
        const eclipseBtn = (this._eclipseBtn = makeLayerBtn({
          id: 'eclipse',
          title: _t('layer.eclipse'),
          iconHtml: SVG_ECLIPSE,
          steps: eclipseCtl.shadowModes.length,
        }));
        L.DomEvent.on(eclipseBtn, 'click', function (e) {
          L.DomEvent.preventDefault(e);
          L.DomEvent.stopPropagation(e);

          // Four-step cycle: hatched live shadow → contours only → no live shadow → off. The
          // layer always comes back on in the hatched mode.
          const isOn = map.hasLayer(eclipseCtl.eclipseListLayer) || map.hasLayer(eclipseCtl.soloLayer);
          const modes = eclipseCtl.shadowModes;
          const next = isOn ? modes[modes.indexOf(eclipseCtl.getShadowMode()) + 1] : modes[0];
          if (next) eclipseCtl.setShadowMode(next);
          if (isOn && !next) {
            if (map.hasLayer(eclipseCtl.soloLayer)) map.removeLayer(eclipseCtl.soloLayer);
            if (map.hasLayer(eclipseCtl.eclipseListLayer)) map.removeLayer(eclipseCtl.eclipseListLayer);
            Sidebar.onLayerToggle('eclipse-list', false);
          } else if (!isOn) {
            map.addLayer(eclipseCtl.soloLayer);
            map.addLayer(eclipseCtl.eclipseListLayer);
            Sidebar.onLayerToggle('eclipse-list', true);
          }
          self._update();
          if (typeof AppState !== 'undefined') AppState.touch();
        });
      }

      const skyBtn = (this._skyBtn = makeLayerBtn({
        id: 'sky',
        title: _t('layer.stars'),
        iconHtml: SVG_SKY,
        steps: SKY_MODES.length,
      }));
      skyBtn.dataset.skyState = 'off';
      L.DomEvent.on(skyBtn, 'click', function (e) {
        L.DomEvent.preventDefault(e);
        L.DomEvent.stopPropagation(e);
        if (typeof Sky === 'undefined') return;
        const next = Sky.cycleMode();
        skyBtn.dataset.skyState = next;
        if (typeof Asterism !== 'undefined') {
          if (next === 'off') Asterism.hide();
          else Asterism.show();
        }
        self._update();
        refreshCelestialOverlays();
        enforceConflicts('sky', next !== 'off');

        // If eclipse is active, re-suppress overlays for the newly entered sky mode
        if (next !== 'off' && _conflictStash.has('eclipse-sky-ovl') && typeof Sky !== 'undefined') {
          Sky.suppressOverlays();
        }
      });

      const lpBtn = (this._lpBtn = makeLayerBtn({
        id: 'lp',
        title: _t('layer.lp'),
        iconHtml: SVG_LP,
      }));
      L.DomEvent.on(lpBtn, 'click', function (e) {
        L.DomEvent.preventDefault(e);
        L.DomEvent.stopPropagation(e);
        map.hasLayer(lpLayer) ? map.removeLayer(lpLayer) : map.addLayer(lpLayer);
      });

      let auroraBtn = null;
      if (typeof Aurora !== 'undefined') {
        Aurora.init(map);
        auroraBtn = this._auroraBtn = makeLayerBtn({
          id: 'aurora',
          title: _t('layer.aurora'),
          iconHtml: SVG_AURORA,
        });
        L.DomEvent.on(auroraBtn, 'click', function (e) {
          L.DomEvent.preventDefault(e);
          L.DomEvent.stopPropagation(e);

          // Aurora.toggle drives its own LayerGroup (no map layeradd event), so
          // refresh the button's aria-pressed once the toggle settles.
          Promise.resolve(Aurora.toggle(map)).then(function () {
            self._update();
          });
        });
      }

      let satBtn = null;
      if (typeof Sat !== 'undefined') {
        Sat.init(map);
        satBtn = this._satBtn = makeLayerBtn({
          id: 'sat',
          title: _t('layer.sat'),
          iconHtml: SVG_SAT,
        });
        L.DomEvent.on(satBtn, 'click', function (e) {
          L.DomEvent.preventDefault(e);
          L.DomEvent.stopPropagation(e);

          // Sat.toggle is async (awaits TLE load) and drives its own LayerGroup, so refresh
          // aria-pressed once it settles.
          Promise.resolve(Sat.toggle(map)).then(function () {
            self._update();
          });
        });
      }

      const ordered = [skyBtn, twBtn];
      if (this._moonBtn) ordered.push(this._moonBtn);
      ordered.push(planetsBtn);
      if (eclipseCtl && this._eclipseBtn) ordered.push(this._eclipseBtn);
      if (satBtn) ordered.push(satBtn);
      ordered.push(lpBtn);
      ordered.push(cloudBtn);
      if (auroraBtn) ordered.push(auroraBtn);
      this._orderedBtns = ordered;
      for (var bi = 0; bi < ordered.length; bi++) container.appendChild(ordered[bi]);

      // The "more" toggle sits at the rail's right end with a flyout for icons that do not fit; it
      // stays hidden until _syncLayerOverflow() detects an overflow.
      const moreBtn = (this._moreBtn = L.DomUtil.create('button', 'layer-btn layer-more-btn', container));
      moreBtn.type = 'button';
      moreBtn.dataset.layer = 'more';
      moreBtn.style.display = 'none';
      moreBtn.dataset.tip = _t('layer.more');
      moreBtn.setAttribute('aria-label', _t('layer.more'));
      moreBtn.setAttribute('aria-haspopup', 'true');
      moreBtn.setAttribute('aria-expanded', 'false');

      // 2×3 dot grid; fill: currentColor inherits the .layer-btn color states.
      moreBtn.innerHTML =
        '<span class="layer-icon" aria-hidden="true">' +
        '<svg viewBox="0 0 8 12" xmlns="http://www.w3.org/2000/svg" fill="currentColor">' +
        '<circle cx="2" cy="2" r="1"/><circle cx="6" cy="2" r="1"/>' +
        '<circle cx="2" cy="6" r="1"/><circle cx="6" cy="6" r="1"/>' +
        '<circle cx="2" cy="10" r="1"/><circle cx="6" cy="10" r="1"/>' +
        '</svg></span>';

      // Root wrapper holds the rail + the (unclipped) flyout as siblings.
      const root = L.DomUtil.create('div', 'layer-toggle-root');
      root.appendChild(container);
      const panel = (this._overflowPanel = L.DomUtil.create('div', 'layer-overflow-panel', root));
      this._rail = container;

      L.DomEvent.on(moreBtn, 'click', function (e) {
        L.DomEvent.preventDefault(e);
        L.DomEvent.stopPropagation(e);
        const open = panel.classList.toggle('open');
        moreBtn.setAttribute('aria-expanded', String(open));
      });

      L.DomEvent.on(document, 'pointerdown', function (e) {
        if (!panel.classList.contains('open')) return;
        if (root.contains(e.target)) return;
        panel.classList.remove('open');
        moreBtn.setAttribute('aria-expanded', 'false');
      });

      L.DomEvent.disableClickPropagation(root);

      this._update();
      TimeState.subscribe(() => self._syncStepNames());
      return root;
    },

    // The width left for icons beside the right-hand controls and a search box wide enough to read.
    // The live width of the search box MUST stay out of it: that width follows from the icon count,
    // and the two would chase each other. The home button counts even while hidden, so that setting
    // a pin moves no icon.
    _railRoom: function (root) {
      const group = map.getContainer().querySelector('.leaflet-top.leaflet-right');
      const gap = parseFloat(getComputedStyle(group).columnGap) || 0;
      const HOME_W = 47;
      let taken = SEARCH_ROOM;
      for (const el of group.children) {
        if (el.matches('.places-search')) continue;
        const width = el.offsetWidth || (el.matches('.home-control') ? HOME_W : 0);
        if (width) taken += width + gap;
      }
      const BORDERS = 2;
      return group.getBoundingClientRect().right - root.getBoundingClientRect().left - taken - BORDERS;
    },

    // Keep as many icons on the rail as leave the search box its room; the rest go to the flyout.
    _syncLayerOverflow: function () {
      const btns = this._orderedBtns;
      if (!btns || !this._moreBtn) return;

      // On a phone every button stands in the sheet, where there is room for its name.
      if (typeof Sheet !== 'undefined' && Sheet.isOn()) {
        btns.forEach((btn) => Sheet.layerHost().appendChild(btn));
        return;
      }
      const more = this._moreBtn,
        rail = this._rail,
        panel = this._overflowPanel;
      const root = this._container || this.getContainer();
      if (!root) return;

      // Every icon goes on the rail to be measured, and those past its room move to the flyout.
      for (const btn of btns) rail.insertBefore(btn, more);
      const BTN = btns[0].offsetWidth || 45;
      const n = btns.length;
      const avail = this._railRoom(root);
      let visibleN = n;
      if (n * BTN > avail) {
        more.style.display = '';
        visibleN = Math.min(n, Math.max(MIN_ICONS, Math.floor((avail - more.offsetWidth) / BTN)));
      }
      panel.append(...btns.slice(visibleN));
      const overflowing = visibleN < btns.length;
      more.style.display = overflowing ? '' : 'none';
      if (!overflowing) {
        panel.classList.remove('open');
        more.setAttribute('aria-expanded', 'false');
      }

      // Size the flyout to its icons, at most 4 columns.
      const flyoutN = n - visibleN;
      panel.style.width = overflowing ? Math.min(flyoutN, 4) * BTN + 'px' : '';

      this._syncMoreActive();
    },

    // Light up the "more" toggle when any layer currently in the overflow flyout
    // is active, so an active-but-hidden layer is still discoverable. Called from
    // _update (layer toggled) and _syncLayerOverflow (buttons moved on resize).
    _syncMoreActive: function () {
      const more = this._moreBtn,
        panel = this._overflowPanel;
      if (!more || !panel) return;
      const anyOn = panel.querySelectorAll('.layer-btn[aria-pressed="true"]').length > 0;
      more.setAttribute('aria-pressed', String(anyOn));
    },

    _update: function () {
      function setPressed(btn, on) {
        if (btn) btn.setAttribute('aria-pressed', String(!!on));
      }

      // Lights the pip of the mode in use; -1 lights none.
      function setPips(btn, at) {
        if (btn) btn.querySelectorAll('.layer-pips i').forEach((pip, i) => pip.classList.toggle('is-on', i === at));
      }

      setPressed(this._twBtn, map.hasLayer(twilightGroup));
      const cloudOn = map.hasLayer(cloudsCtl.layer);
      setPressed(this._cloudBtn, cloudOn);
      if (this._cloudBtn) this._cloudBtn.dataset.cloudState = cloudOn ? cloudsCtl.climSource() : 'off';
      setPressed(this._lpBtn, map.hasLayer(lpLayer));
      if (this._auroraBtn) setPressed(this._auroraBtn, typeof Aurora !== 'undefined' && Aurora.isOn());
      if (this._satBtn) setPressed(this._satBtn, typeof Sat !== 'undefined' && Sat.isOn());
      if (this._skyBtn) {
        const skyOn = typeof Sky !== 'undefined' && Sky.getMode() !== 'off';
        setPressed(this._skyBtn, skyOn);
        this._skyBtn.dataset.skyState = typeof Sky !== 'undefined' ? Sky.getMode() : 'off';
      }
      if (eclipseCtl && this._eclipseBtn) {
        const eclOn = map.hasLayer(eclipseCtl.soloLayer) || map.hasLayer(eclipseCtl.eclipseListLayer);
        setPressed(this._eclipseBtn, eclOn);
        this._eclipseBtn.dataset.eclipseState = eclOn ? eclipseCtl.getShadowMode() : 'off';
      }
      if (this._planetsBtn) {
        const anyPlanetOn = planetsOnlyEntries.length > 0 && map.hasLayer(planetsOnlyEntries[0].markerLayer);
        setPressed(this._planetsBtn, anyPlanetOn);
      }
      if (this._moonBtn && moonEntry) {
        setPressed(this._moonBtn, map.hasLayer(moonEntry.markerLayer));
      }
      const skyOrder = typeof Sky !== 'undefined' ? Sky.cycleOrder() : SKY_MODES;
      setPips(this._skyBtn, skyOrder.indexOf(this._skyBtn && this._skyBtn.dataset.skyState));
      this._syncStepNames();
      setPips(this._cloudBtn, cloudOn ? CloudClim.SOURCES.findIndex((s) => s.id === cloudsCtl.climSource()) : -1);
      if (eclipseCtl) {
        setPips(
          this._eclipseBtn,
          eclipseCtl.shadowModes.indexOf(this._eclipseBtn && this._eclipseBtn.dataset.eclipseState)
        );
      }
      _syncOverlayCheckboxes();

      this._syncMoreActive();
    },

    // The cloud tile names the source on the map, which follows the clock.
    _syncStepNames: function () {
      const name = (btn, text) => {
        const line = btn && btn.querySelector('.layer-step');
        if (!line || line.textContent === text) return;
        line.textContent = text;
        if (text) btn.setAttribute('aria-description', text);
        else btn.removeAttribute('aria-description');
      };
      const step = (id) => _t('layer.step.' + id);

      const sky = this._skyBtn && this._skyBtn.dataset.skyState;
      name(this._skyBtn, sky && sky !== 'off' ? step(sky) : '');

      const ecl = this._eclipseBtn && this._eclipseBtn.dataset.eclipseState;
      name(this._eclipseBtn, ecl && ecl !== 'off' ? step('eclipse_' + ecl) : '');

      let cloud = '';
      if (map.hasLayer(cloudsCtl.layer)) {
        const tier = cloudsCtl.activeTier();
        const record = CloudClim.SOURCES.find((s) => s.id === cloudsCtl.climSource());
        cloud = tier === 'sat' || tier === 'fcst' ? step('cloud_' + tier) : record.label;
      }
      name(this._cloudBtn, cloud);
    },

    _refreshI18n: function () {
      const _t =
        typeof I18n !== 'undefined'
          ? I18n.t.bind(I18n)
          : function (k) {
              return k;
            };
      const titleMap = {
        twilight: 'layer.sun',
        moon: 'layer.moon',
        planets: 'layer.planets',
        cloud: 'layer.clouds',
        eclipse: 'layer.eclipse',
        sky: 'layer.stars',
        lp: 'layer.lp',
        aurora: 'layer.aurora',
        sat: 'layer.sat',
        more: 'layer.more',
      };

      var btns = this._orderedBtns.concat(this._moreBtn);
      for (var i = 0; i < btns.length; i++) {
        var key = titleMap[btns[i].dataset.layer];
        if (key) {
          btns[i].dataset.tip = _t(key);
          btns[i].setAttribute('aria-label', _t(key));
        }
      }
    },
  });

  toggleCtrl = new LayerToggleControl().addTo(map);

  // The toolbar's resize pass calls this first: the search box then takes the room the icons leave.
  window.__syncLayerOverflow = function () {
    if (toggleCtrl && toggleCtrl._syncLayerOverflow) toggleCtrl._syncLayerOverflow();
  };
  window.__syncLayerOverflow();

  if (typeof I18n !== 'undefined') {
    I18n.subscribe(function () {
      toggleCtrl._refreshI18n();
    });
    I18n.subscribe(function () {
      // The grids memoize on (view|time|dictionary), so these update() calls rebuild with the new
      // labels. Off layers pick up the language on their next rebuild.
      if (Ecliptic.isOn()) Ecliptic.update(TimeState.current);
      if (typeof LunarPath !== 'undefined' && LunarPath.isOn()) LunarPath.update(TimeState.current);
      if (typeof GalacticEquator !== 'undefined' && GalacticEquator.isOn()) GalacticEquator.update(TimeState.current);
      if (CelestialEquator.isOn()) _rebuildEquator(TimeState.current);
      if (typeof BodyTrajectory !== 'undefined') BodyTrajectory.refreshLocale();
      _syncOverlayCheckboxes();
    });

    // Body name labels are HTML inside Leaflet panes and stay stale until the marker is rebuilt
    // (the name getters never re-read), so re-run the marker pass on locale change.
    I18n.subscribe(function () {
      placeSunMarker(TimeState.current || new Date());
      if (typeof Planets !== 'undefined' && Planets.updateMarkers) {
        Planets.updateMarkers(map, planetEntries, TimeState.current || new Date());
      }
    });
  }

  // Star-map mode. Sky starts after a permalink is applied, so the link's mode waits here for it.
  let _skyWanted = null;
  let _skyStarted = false;

  if (typeof AppState !== 'undefined') {
    AppState.registerParam('stars', {
      get: function () {
        return _skyStarted ? Sky.getMode() : _skyWanted;
      },
      set: function (v) {
        if (['off', 'stars', 'iau', 'cn'].indexOf(v) !== -1) _skyWanted = v;
      },
    });
    AppState.registerLayer('twilight', {
      isOn: function () {
        return map.hasLayer(twilightGroup);
      },
      setOn: function (on) {
        on ? map.addLayer(twilightGroup) : map.removeLayer(twilightGroup);
      },
    });
    AppState.registerLayer('lp', {
      isOn: function () {
        return map.hasLayer(lpLayer);
      },
      setOn: function (on) {
        on ? map.addLayer(lpLayer) : map.removeLayer(lpLayer);
      },
    });
    AppState.registerLayer('clouds', {
      isOn: function () {
        return map.hasLayer(cloudsCtl.layer);
      },
      setOn: function (on) {
        on ? map.addLayer(cloudsCtl.layer) : map.removeLayer(cloudsCtl.layer);
      },
    });
    if (eclipseCtl) {
      // Live-shadow display mode; omitted from the URL in the default hatched mode and while the
      // eclipse layer is off.
      AppState.registerParam('shadow', {
        get: function () {
          const m = eclipseCtl.getShadowMode();
          const on = map.hasLayer(eclipseCtl.soloLayer) || map.hasLayer(eclipseCtl.eclipseListLayer);
          return !on || m === eclipseCtl.shadowModes[0] ? null : m;
        },
        set: function (v) {
          eclipseCtl.setShadowMode(v);
        },
      });
      AppState.registerLayer('eclipse', {
        isOn: function () {
          return map.hasLayer(eclipseCtl.soloLayer) || map.hasLayer(eclipseCtl.eclipseListLayer);
        },
        setOn: function (on) {
          if (on) {
            map.addLayer(eclipseCtl.soloLayer);
            map.addLayer(eclipseCtl.eclipseListLayer);
            Sidebar.onLayerToggle('eclipse-list', true);
          } else {
            if (map.hasLayer(eclipseCtl.soloLayer)) map.removeLayer(eclipseCtl.soloLayer);
            if (map.hasLayer(eclipseCtl.eclipseListLayer)) map.removeLayer(eclipseCtl.eclipseListLayer);
            Sidebar.onLayerToggle('eclipse-list', false);
          }
        },
      });
    }
    AppState.registerLayer('planets', {
      isOn: function () {
        return planetsOnlyEntries.length > 0 && map.hasLayer(planetsOnlyEntries[0].markerLayer);
      },
      setOn: function (on) {
        for (var i = 0; i < planetsOnlyEntries.length; i++) {
          on ? map.addLayer(planetsOnlyEntries[i].markerLayer) : map.removeLayer(planetsOnlyEntries[i].markerLayer);
        }
        Planets.updateMarkers(map, planetEntries, TimeState.current); // markers are built only while on the map
        if (typeof Asteroids !== 'undefined') {
          if (on) Asteroids.addTo(map);
          else Asteroids.removeFrom(map);
        }
        if (typeof Comet !== 'undefined') {
          if (on) Comet.addTo(map);
          else Comet.removeFrom(map);
        }
        syncPlanetEventList(on);
      },
    });
    if (moonEntry) {
      AppState.registerLayer('moon', {
        isOn: function () {
          return map.hasLayer(moonEntry.markerLayer);
        },
        setOn: function (on) {
          on ? map.addLayer(moonEntry.markerLayer) : map.removeLayer(moonEntry.markerLayer);
          Planets.updateMarkers(map, planetEntries, TimeState.current);
          syncPlanetEventList(on);
        },
      });
    }
    if (typeof Aurora !== 'undefined') {
      AppState.registerLayer('aurora', {
        isOn: function () {
          return Aurora.isOn();
        },
        setOn: function (on) {
          if (on && !Aurora.isOn()) Aurora.toggle(map);
          else if (!on && Aurora.isOn()) Aurora.toggle(map);
        },
      });
    }
    if (typeof Sat !== 'undefined') {
      AppState.registerLayer('sat', {
        isOn: function () {
          return Sat.isOn();
        },
        setOn: function (on) {
          if (on && !Sat.isOn()) Sat.toggle(map);
          else if (!on && Sat.isOn()) Sat.toggle(map);
        },
      });
    }
  }

  map.on('layeradd layerremove', function (e) {
    if (
      e.layer === twilightGroup ||
      e.layer === lpLayer ||
      e.layer === cloudsCtl.layer ||
      (eclipseCtl && (e.layer === eclipseCtl.soloLayer || e.layer === eclipseCtl.eclipseListLayer))
    )
      toggleCtrl._update();
    if (e.layer === twilightGroup) refreshCelestialOverlays();
    for (var m = 0; m < planetEntries.length; m++) {
      if (e.layer === planetEntries[m].markerLayer || e.layer === planetEntries[m].contourLayer) {
        toggleCtrl._update();
        if (e.layer === planetEntries[m].markerLayer) refreshCelestialOverlays();
        break;
      }
    }

    if (eclipseCtl && (e.layer === eclipseCtl.soloLayer || e.layer === eclipseCtl.eclipseListLayer)) {
      const eclipseOn = map.hasLayer(eclipseCtl.soloLayer) || map.hasLayer(eclipseCtl.eclipseListLayer);
      enforceConflicts('eclipse', eclipseOn);
    }
    if (e.layer === cloudsCtl.layer) {
      const cloudsOn = map.hasLayer(cloudsCtl.layer);
      enforceConflicts('clouds', cloudsOn);
    }
    if (e.layer === lpLayer) {
      _lpLayerActive = map.hasLayer(lpLayer);
      enforceConflicts('lp', _lpLayerActive);
      updateMaskOpacity();
    }

    // An open pin card gains or loses the tab of a layer that came or went.
    PinPopup.sync();
  });

  // Every one of these panes has pointer-events:none, so the map receives
  // mousemove. However many are active, one tooltip shows the merged readout.
  let _hoverTip = null,
    _hoverTipShown = false;

  function _hideHoverTip() {
    if (_hoverTipShown && _hoverTip) map.closeTooltip(_hoverTip);
    _hoverTipShown = false;
  }

  map.on('mousemove', (e) => {
    const _t = typeof I18n !== 'undefined' ? I18n.t.bind(I18n) : (k) => k;
    const lines = [];

    // Order the lines to match the layer stack, so the topmost layer reads
    // first: cloud above light pollution, light pollution above aurora.
    if (typeof Clouds !== 'undefined' && Clouds.sampleAt) {
      const cloud = Clouds.sampleAt(e.latlng.lat, e.latlng.lng);
      if (cloud) {
        // Infrared gives an index rather than an amount, so the two tiers get
        // different wording and only one of them carries a per-cent sign.
        const isIndex = cloud.tier === 'sat';
        const shown = isIndex ? String(cloud.value) : cloud.value + '%';
        lines.push(_t(isIndex ? 'tooltip.clouds.index' : 'tooltip.clouds.amount', { value: shown }));
      }
    }

    if (_lpLayerActive && typeof LightPollution !== 'undefined' && LightPollution.sampleAt) {
      const lpYr = LightPollution.yearFor(TimeState.current);
      const lp = LightPollution.sampleAt(e.latlng.lat, e.latlng.lng, lpYr);
      if (lp === null && LightPollution.isPending(e.latlng.lat, e.latlng.lng, lpYr)) {
        // Tile fetch in flight — wait for the next mouse-move that will hit the
        // cache, so LP and aurora appear together instead of one beat apart.
        _hideHoverTip();
        return;
      }
      if (lp && !lp.outOfBounds) {
        lines.push(_t('tooltip.lp.level', { zone: lp.zone }));
      }
    }

    const auroraOn = typeof Aurora !== 'undefined' && Aurora.isOn();
    // The nowcast says nothing about another date, when the overlay is greyed out.
    if (auroraOn && Aurora.isValid()) {
      const v = Aurora.sampleAt(e.latlng.lat, e.latlng.lng);
      if (v != null && v >= 1) {
        lines.push(_t('tooltip.aurora.prob', { prob: Math.round(v) + '%' }));
      }
    }

    if (!lines.length) {
      _hideHoverTip();
      return;
    }

    if (!_hoverTip) {
      _hoverTip = L.tooltip({
        direction: 'top',
        offset: [0, -4],
        opacity: 0.95,
        className: 'celestial-tooltip',
        sticky: true,
      });
    }
    _hoverTip.setContent(lines.join('<br>')).setLatLng(e.latlng);
    if (!_hoverTipShown) {
      map.openTooltip(_hoverTip);
      _hoverTipShown = true;
    }
  });
  map.on('mouseout', _hideHoverTip);

  // Distinct name avoids shadowing the script-level `function computeSubsolarPoint`:
  // assigning to `window.computeSubsolarPoint` would recurse into itself.
  const _origSubsolar = computeSubsolarPoint;
  window.getSubsolarLatLng = function (d) {
    const sub = _origSubsolar(d);
    let lng = sub.lng;
    if (lng > 180) lng -= 360;
    return { lat: sub.lat, lng: lng };
  };

  // onPlace clears any active altitude-contour layer; that state lives here.
  if (typeof Observer !== 'undefined') {
    Observer.init(map, {
      onPlace: (lat, lng) => {
        if (activeContourLayer && map.hasLayer(activeContourLayer)) {
          map.removeLayer(activeContourLayer);
          activeContourLayer = null;
          if (toggleCtrl && toggleCtrl._update) toggleCtrl._update();
        }

        // Reverse-geocode on every placement (click, dblclick, pin re-click, search-select,
        // deep-link restore): all of them route through Observer.place and then onPlace.
        if (typeof Places !== 'undefined' && Places.ensureLoaded) {
          Places.ensureLoaded()
            .then(() => Places.reverseAndRender(lat, lng))
            .catch(() => {});
        }

        // Keep the sidebar's rise/set times in step with the marker on every move, drag included.
        if (typeof Sidebar !== 'undefined' && Sidebar.setLocation) Sidebar.setLocation(lat, lng);

        // The card of charts for the data layers on expands from the pin.
        PinPopup.place(lat, lng);
      },
    });
  }

  // Read-only view of this module's state for the globe: what is on, where, and in which colours.
  function globeSource() {
    const bandsOf = (styles) => styles.map((s) => ({ alt: s.altThreshold, color: s.fillColor, alpha: s.fillOpacity }));
    const opposite = (p) => ({ lat: -p.lat, lng: p.lng + 180 });

    return {
      bodies: () => _bodyCanvas._bodies,

      // Pictures of a body for its sub-point and for the sky behind the globe; null for satellites,
      // which would merge with their planet out there.
      bodyArt: (id, date, lat) => {
        const zoom = map.getZoom();
        if (id !== 'sun') return Planets.globeArt(id, date, zoom, lat);
        const px = Math.round(Math.max(Lum.params.sunMinDiskPx, Lum.footprintPx(zoom, SUN_FOOTPRINT_KM, lat)));
        const src = px > 120 ? 'img/sun-xlarge.svg' : 'img/sun-large.svg';
        const html = '<img src="' + src + '" width="' + px + '" height="' + px + '" style="display:block">';
        return { icon: { html, size: px }, sky: { mag: SUN_MAG, name: null, disk: null } };
      },

      grids: () => ({
        ecliptic: Ecliptic.isOn(),
        equator: CelestialEquator.isOn(),
        lunarPath: typeof LunarPath !== 'undefined' && LunarPath.isOn(),
        galactic: typeof GalacticEquator !== 'undefined' && GalacticEquator.isOn(),
      }),

      veils: (date) => {
        const out = { day: null, moon: null };
        if (dayMaskGroup._map) {
          const h = sunHorizonDeg(date);
          out.day = Object.assign(opposite(antiSunPoint(date)), {
            bands: bandsOf(_withHorizon(dayMaskStyles, h)),
            brighten: bandsOf(_withHorizon(dayBrightenStyles, h)),
          });
        }
        if (moonMaskGroup._map) {
          const styles = moonVeilStyles(date);
          if (styles.length) out.moon = Object.assign(opposite(antiMoonPoint(date)), { bands: bandsOf(styles) });
        }
        return out;
      },

      ranges: (date) => {
        const out = [];
        for (const [group, spec] of _visRangeSpecs) {
          if (group._map) out.push(Object.assign({ weight: 3, opacity: 0.85 }, spec));
        }
        const lunar = typeof Eclipse !== 'undefined' && Eclipse.liveLunarRange(date);
        if (lunar) out.push(lunar);
        return out;
      },

      // The tiled layer over the basemap: light pollution or clouds, never both.
      overlayTiles: () => {
        if (!map.hasLayer(lpLayer)) return cloudsCtl.globeTiles();
        const { opacity, maxNativeZoom } = lpLayer.options;
        return { kind: 'lp', key: String(lpYear), opacity, onTop: false, maxLevel: maxNativeZoom, tile: lpGlobeTile };
      },

      // Layers that are one latitude-longitude picture each.
      overlayPictures: () => ({ aurora: Aurora.globePicture(), forecast: cloudsCtl.globePicture() }),

      // The basemap the globe cannot draw, and the one it shows instead.
      vectorBasemap: {
        name: BASEMAPS.find((b) => b.layer === baseOpenFreeMapDark).name,
        standIn: BASEMAPS[0].name,
        chosen: () => map.hasLayer(baseOpenFreeMapDark),
      },

      // Raster layers of the chosen basemap; OpenFreeMap is vector-only, so it falls back to the
      // default one.
      basemap: () => {
        const active = BASEMAPS.find((b) => map.hasLayer(b.layer));
        const rasters = (b) =>
          (b.layer.getLayers ? b.layer.getLayers() : [b.layer]).filter((l) => l instanceof L.TileLayer);
        const pick = active && rasters(active).length ? active : BASEMAPS[0];
        const [base, labels] = rasters(pick);
        return {
          key: pick.token,
          base,
          labels,
          baseTint: pick.token === 'stadia' ? '#808080' : null,
          labelTint: pick.token === 'carto' ? '#c0cbe0' : null,
        };
      },
    };
  }

  // Observer.init() owns click/dblclick/contextmenu and the marker. The click handler below defers
  // to a microtask so observer.js has already set window._observerSkipped (star click consumed) by
  // the time it reads it.
  map.on('click', (e) => {
    if (Observer.isLocked()) return;
    Promise.resolve().then(() => {
      if (window._observerSkipped) return;
      const { lat, lng } = e.latlng;

      // Reverse-geocode is funnelled through Observer.place → onPlace (above).
      Sidebar.show(lat, lng);
    });
  });
  map.on('dblclick', (e) => {
    const { lat, lng } = e.latlng;

    // Reverse-geocode is funnelled through Observer.place → onPlace (above).
    Sidebar.show(lat, lng);
  });

  // Star clicks open a popup at the star. Star detail MUST NOT go to the right sidebar, which is
  // reserved for observation-point summaries.
  if (typeof Sky !== 'undefined') {
    Sky.init(map)
      .then(async () => {
        // This promise settles after AppState.applyFromURL: use the link's mode, else stars on.
        // A layer the link opened that excludes the stars wins over both.
        const skyExcluded = _isLayerActive('lp') || _isLayerActive('clouds');
        const skyMode = skyExcluded ? 'off' : _skyWanted || 'iau';
        await Sky.setMode(skyMode, { skipAnim: true });
        _skyStarted = true;
        if (typeof AppState !== 'undefined') AppState.touch();

        // The Sun layer toggle can race with Sky.init, so re-apply day mode to pick up the latest
        // body.day-mask-active state.
        if (Sky.refreshDayMode) Sky.refreshDayMode();
        if (toggleCtrl && toggleCtrl._skyBtn) {
          toggleCtrl._skyBtn.dataset.skyState = skyMode;
          toggleCtrl._update();
        }
        TimeState.subscribe((date) => {
          Sky.step(date);
          if (typeof Asterism !== 'undefined') Asterism.step(date);
        });
        if (typeof Asterism !== 'undefined') {
          Asterism.init(map)
            .then(() => {
              if (Sky.getMode() !== 'off') Asterism.show();
            })
            .catch((err) => console.error('[asterism] init failed:', err));
        }
      })
      .catch((err) => console.error('[sky] init failed:', err));
  }

  if (typeof Globe !== 'undefined') Globe.init(map, globeSource());
  if (typeof Sheet !== 'undefined') Sheet.attach(map);

  // Debug handle on the Leaflet map for DevTools.
  window.__map = map;
  return map;
}
