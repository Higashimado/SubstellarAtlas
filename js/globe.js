/**
 * globe.js — orthographic WebGL globe drawn over the flat map.
 *
 * Every value drawn comes from the flat-map modules through the source object passed to init().
 * Regions (daylight, visible ranges, eclipse shadow) are evaluated per pixel from a direction on
 * the unit sphere; text stays in the DOM so it can be selected.
 *
 * Public API (Globe): init, show, hide, toggle, isOn, project, unproject, horizonPose, mapZoomAt,
 * labelBoxes, bodyReachAt. project(lat, lng) gives container px and a depth, z > 0 facing us.
 */

const Globe = (() => {
  const RAD = Math.PI / 180;
  const DEG = 180 / Math.PI;
  const TWO_PI = 2 * Math.PI;

  // Globe zoom gz follows the Leaflet scale at the equator: radius = 256·2^gz / 2π CSS px.
  // MAP_FROM: lowest flat-map zoom that takes over from the globe.
  const MAP_FROM = 7;
  const TILE_LEVEL_MAX = 12;
  const GZ_BELOW_FIT = 0.9; // zoom levels the globe may shrink past the whole-disc view
  const TOOL_PX = 45; // height of the toolbar the globe is centred below
  const FIT_MARGIN_PX = 26;

  const FLIGHT_MS = 1100;
  const SHIFT_MS = 1500; // from the whole globe to the flat map, or back
  const LEVEL_MS = 90; // added per zoom level crossed, from the third to the eleventh
  const LAND_MS = 700; // between close views
  const COVER_MS = 160; // the drawn map fading in over the flat one, or out
  const TILE_WAIT_MS = 700;
  const SHIFT_REBUILD_MS = 300;
  const SYNC_DELAY_MS = 260;
  const INERTIA_MS = 320;

  // Below this depth (cosine of the angle to the view axis) text sits too close to the limb.
  const LABEL_MIN_DEPTH = 0.16;
  const MAP_LAT_MAX = 84; // northernmost centre given to the flat map, which ends at 85°

  let _map = null;
  let _src = null;
  let _gl = null;
  let _root = null;
  let _canvas = null;
  let _overlay = null;
  let _skyBodies = null; // hosts the bodies in space, under the globe's canvas
  let _backdrop = null; // the sky behind the globe
  let _instruments = null; // hosts the lent pin and compass panes
  let _lineHost = null; // hosts the lent pane of the locked direction line
  let _figures = null; // 2D canvas of the deep-sky symbols
  let _switch = null; // the button that changes views
  let _baseList = null; // the basemap radios of the layer menu
  let _on = false;
  let _closing = false;
  let _unavailable = false; // no WebGL 2 here
  let _lost = false; // the context is gone for now
  let _lostTimer = null;

  let _raf = null;
  let _dataDirty = true;
  let _syncTimer = null;
  let _syncing = false;

  // Camera: the point facing the viewer, the zoom, and flat, the progress to the flat map (0 globe,
  // 1 map). W, H, cx, cy, R, limb are CSS px. bendCamera() derives the rest from flat.
  const cam = { lat: 0, lng: 0, gz: 2, flat: 0, home: 2, W: 1, H: 1, cx: 0, cy: 0, R: 100, dpr: 1 };
  Object.assign(cam, { limb: 100, bend: 1, pull: 0, fan: 1, slack: 1, cut: 0 });
  let _view = null; // rows east, north, up: Earth-fixed direction → view
  let _flight = null;
  let _spin = null;
  let _zoomGoal = null; // { gz, x, y, anchor, t } while a wheel zoom eases
  let _shift = null; // change of view under way: { from, to, ms, t, last, … }
  let _cover = 0; // opacity of the drawn map over the flat one

  // Map zoom at show(), restored by hide() unless something zoomed in between.
  let _entryZoom = null;
  let _syncedZoom = null;

  // The flat map is on because the globe was zoomed into; zooming out returns to the globe.
  let _dived = false;

  // ---- Vectors and Matrices ----

  function dirOf(latDeg, lngDeg) {
    const c = Math.cos(latDeg * RAD);
    return [c * Math.cos(lngDeg * RAD), c * Math.sin(lngDeg * RAD), Math.sin(latDeg * RAD)];
  }

  // Row-major 3×3 product a·b.
  function mul(a, b) {
    const out = new Array(9);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[c + 3] + a[r * 3 + 2] * b[c + 6];
      }
    }
    return out;
  }

  function apply(m, v) {
    return [
      m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
      m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
      m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
    ];
  }

  const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const MERC_SIN = 0.99626; // sine of 85.05°

  function mix(a, b, t) {
    return a + (b - a) * t;
  }

  function ease(k) {
    return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  }

  // Direction on the equator of date → Earth-fixed direction (longitude = RA − sidereal time).
  function dateToEarth(gstDeg) {
    const c = Math.cos(gstDeg * RAD);
    const s = Math.sin(gstDeg * RAD);
    return [c, s, 0, -s, c, 0, 0, 0, 1];
  }

  // GeoUtils.skyFrame stores Astronomy Engine's column-first rotation; transpose it to row-major.
  function j2000ToDate(frame) {
    const m = frame.m;
    return [m[0][0], m[1][0], m[2][0], m[0][1], m[1][1], m[2][1], m[0][2], m[1][2], m[2][2]];
  }

  // ---- Camera ----

  function radiusAt(gz) {
    return (256 * Math.pow(2, gz)) / TWO_PI;
  }

  // Mercator magnifies the ground by sec φ, so matching the flat map's scale at the view centre
  // takes this much more zoom.
  function secZoom(latDeg) {
    return -Math.log2(Math.max(0.05, Math.cos(latDeg * RAD)));
  }

  function mapZoomOf(gz, latDeg) {
    return gz - secZoom(latDeg);
  }

  function railHeight() {
    const rail = document.getElementById('time-bar');
    return rail ? rail.offsetHeight : 0;
  }

  // Read on a resize only: once per frame it would force a layout. A cutout moves the toolbar down.
  let _toolbarEnd = 12 + TOOL_PX;

  function measureToolbar() {
    _toolbarEnd = document.querySelector('.leaflet-top.leaflet-right').offsetTop + TOOL_PX;
  }

  function fitZoom() {
    const free = Math.min(cam.W, cam.H - _toolbarEnd - railHeight()) - 2 * FIT_MARGIN_PX;
    return Math.log2((Math.max(120, free / 2) * TWO_PI) / 256);
  }

  // Two fingers may stretch the globe a little past the zoom where the flat map takes over, which
  // it does once they lift. Near the poles, which that map does not reach, the globe stays.
  function clampZoom(gz) {
    return Math.max(fitZoom() - GZ_BELOW_FIT, Math.min(MAP_FROM + 1 + secZoom(cam.lat), gz));
  }

  // The flat-map zoom that takes over from the globe at gz, or null while the globe goes on.
  function landingZoom(gz) {
    const zoom = mapZoomOf(gz, cam.lat);
    return zoom > MAP_FROM - 0.5 && Math.abs(cam.lat) < MAP_LAT_MAX ? Math.max(MAP_FROM, Math.round(zoom)) : null;
  }

  // The globe is centred between the toolbar and the time bar, the flat map in the window.
  function globeCentreY() {
    return (_toolbarEnd + cam.H - railHeight()) / 2;
  }

  function updateCamera() {
    const size = _map.getSize();
    cam.W = size.x;
    cam.H = size.y;
    cam.cx = size.x / 2;
    cam.cy = mix(globeCentreY(), size.y / 2, cam.flat);
    cam.R = radiusAt(cam.gz);
    cam.dpr = Math.min(window.devicePixelRatio || 1, 2);
    bendCamera();

    const sp = Math.sin(cam.lat * RAD);
    const cp = Math.cos(cam.lat * RAD);
    const sl = Math.sin(cam.lng * RAD);
    const cl = Math.cos(cam.lng * RAD);
    _view = [-sl, cl, 0, -sp * cl, -sp * sl, cp, cp * cl, cp * sl, sp];
  }

  // Share of the way to the globe at which the horizon passes the corners of the window. From there
  // it closes in at a steady rate, in step with the scale.
  const HORIZON_IN = 0.15;
  const HORIZON_LAG = 0.05; // softness of its approach from infinity before that
  const PULL_MAX = 1.5;
  const FAN_MIN = 1e-4; // keeps projectDir() finite at fan 0

  // Radians from the centre beyond which longitudes are compressed or stretched, so that the far
  // side closes behind the poles.
  const JOIN_FROM = 1.8;

  // Ground shape for cam.flat: limb = horizon radius in px, bend = curvature, pull = sphere radii
  // over viewer height (0 = infinitely far), fan = turn about the poles per degree of longitude
  // (0 Mercator, 1 globe), slack = stretch beyond JOIN_FROM, cut = opening opposite the viewer.
  function bendCamera() {
    Object.assign(cam, { limb: cam.R, bend: 1, pull: 0, fan: 1, slack: 1, cut: 0 });
    if (!cam.flat) return;
    const done = Math.max(1e-6, 1 - cam.flat);
    const home = radiusAt(cam.home);
    const corner = Math.max(Math.hypot(cam.W, cam.H) / 2, 1.3 * home);
    const lag = (at) => (1 - at) * (1 + HORIZON_LAG / at);
    const grip = cam.R / (home * Math.pow(corner / home, lag(done) / lag(HORIZON_IN)));
    cam.bend = Lum.clamp(1e-4, 1, grip);
    cam.pull = Lum.clamp(0, PULL_MAX, (grip * grip - 1) / 2);
    cam.limb = Math.min(1e6, cam.R / cam.bend / Math.sqrt(1 + 2 * cam.pull));
    cam.fan = Math.max(FAN_MIN, done);
    cam.cut = 1 - Lum.smoothstep(0.3, 0.6, cam.fan);
    cam.slack = mix((Math.PI / cam.fan - JOIN_FROM) / (Math.PI - JOIN_FROM), 1, cam.cut);
  }

  // Mercator ordinate for the sine of a latitude; the tiles end at ±85.05°.
  function mercator(sinLat) {
    return Math.atanh(Math.max(-MERC_SIN, Math.min(MERC_SIN, sinLat)));
  }

  // Screen place, depth (z > 0 this side of the horizon), opacity and turn about the poles from the
  // central meridian (radians, 0 on the plain sphere) of a ground direction:
  // Lagrange's conformal projection (fan 0 Mercator, fan 1 stereographic), laid on a sphere of
  // curvature bend. GLSL_PLACE MUST compute the same, and GLSL_GROUND the inverse.
  const SIN_POLE = 1 - 1e-7;
  function projectDir(d) {
    if (!cam.flat) {
      const v = apply(_view, d);
      return { x: cam.cx + cam.R * v[0], y: cam.cy - cam.R * v[1], z: v[2], shown: 1, turn: 0 };
    }
    const eye = eyeOf();
    const turn = GeoUtils.normLng(Math.atan2(d[1], d[0]) * DEG - cam.lng) * RAD;
    const over = Math.abs(turn) - JOIN_FROM;
    const wide = over > 0 ? Math.sign(turn) * (JOIN_FROM + over * cam.slack) : turn;
    const grow = cam.fan * (eye.ordinate - Math.atanh(Lum.clamp(-SIN_POLE, SIN_POLE, d[2])));
    const swing = cam.fan * wide;
    const ex = Math.expm1(grow) * Math.cos(swing) - 2 * Math.pow(Math.sin(swing / 2), 2);
    const ey = Math.exp(grow) * Math.sin(swing);
    const dx = 2 + (1 - eye.sin) * ex;
    const dy = (1 - eye.sin) * ey;
    const size = (2 * eye.cos) / cam.fan / Math.max(1e-12, dx * dx + dy * dy);
    const x = size * (ey * dx - ex * dy);
    const y = -size * (ex * dx + ey * dy);
    const r = Math.hypot(x, y);
    const arc = 2 * Math.atan((cam.bend * r) / 2);
    const drop = 1 - Math.cos(arc);
    const k = (cam.R * (r > 1e-9 ? Math.sin(arc) / (cam.bend * r) : 1)) / (1 + cam.pull * drop);
    return {
      x: cam.cx + k * x,
      y: cam.cy - k * y,
      z: 1 - (1 + cam.pull) * drop,
      shown: 1 - cam.cut * Lum.smoothstep(2.5, 3.05, Math.abs(turn)),
      turn,
    };
  }

  // Sine, cosine and Mercator ordinate of the centre's latitude, kept off the poles.
  function eyeOf() {
    const lat = Lum.clamp(-89, 89, cam.lat) * RAD;
    return { sin: Math.sin(lat), cos: Math.cos(lat), ordinate: Math.atanh(Math.sin(lat)) };
  }

  function project(lat, lng) {
    return projectDir(dirOf(lat, lng));
  }

  // Screen centre, depth and opacity of a disc in the horizon plane at this place, and the images
  // of its east and south unit axes as [ex, ey, sx, sy]. The disc keeps its size while the ground
  // flattens.
  function horizonPose(lat, lng) {
    const p = project(lat, lng);
    const east = dirOf(0, lng + 90);
    const south = dirOf(lat - 90, lng);
    const pose = (m) => ({ x: p.x, y: p.y, depth: p.z, shown: p.shown, m });
    if (!cam.flat) {
      const e = apply(_view, east);
      const s = apply(_view, south);
      return pose([e[0], -e[1], s[0], -s[1]]);
    }
    const d = dirOf(lat, lng);
    const axis = (u) => {
      const [a, b] = [1e-3, -1e-3].map((h) => projectDir(d.map((c, i) => c + h * u[i])));
      return [a.x - b.x, a.y - b.y];
    };
    const m = [...axis(east), ...axis(south)];
    const sum = m.reduce((acc, c) => acc + c * c, 0);
    const det = m[0] * m[3] - m[1] * m[2];
    const longest = Math.sqrt((sum + Math.sqrt(Math.max(0, sum * sum - 4 * det * det))) / 2);
    return pose(m.map((c) => c / Math.max(longest, 1e-9)));
  }

  // Flat-map zoom with the same ground scale at this latitude; on the map, its own zoom.
  function mapZoomAt(lat) {
    return Math.max(_map.getMinZoom(), mix(mapZoomOf(cam.gz, lat), mapZoomOf(cam.gz, cam.lat), cam.flat));
  }

  // Ground point under a container pixel, or null off the disc.
  function unproject(x, y) {
    const vx = (x - cam.cx) / cam.R;
    const vy = (cam.cy - y) / cam.R;
    const r2 = vx * vx + vy * vy;
    if (r2 >= 1) return null;
    const vz = Math.sqrt(1 - r2);
    const m = _view;
    const px = m[0] * vx + m[3] * vy + m[6] * vz;
    const py = m[1] * vx + m[4] * vy + m[7] * vz;
    const pz = m[2] * vx + m[5] * vy + m[8] * vz;
    return { lat: Math.asin(Math.max(-1, Math.min(1, pz))) * DEG, lng: Math.atan2(py, px) * DEG };
  }

  // Turns the globe so that ground point g lies under pixel (x, y) with north kept up. False when
  // no north-up attitude puts it there.
  function pinPoint(g, x, y) {
    const vx = (x - cam.cx) / cam.R;
    const vy = (cam.cy - y) / cam.R;
    const r2 = vx * vx + vy * vy;
    if (r2 >= 0.98) return false;
    const vz = Math.sqrt(1 - r2);
    const s = Math.sin(g.lat * RAD) / Math.hypot(vy, vz);
    if (Math.abs(s) > 1) return false;
    const base = Math.atan2(vz, vy);
    const swing = Math.acos(s);
    let best = null;
    for (const cand of [base - swing, base + swing]) {
      if (Math.abs(cand) > Math.PI / 2) continue;
      if (best == null || Math.abs(cand - cam.lat * RAD) < Math.abs(best - cam.lat * RAD)) best = cand;
    }
    if (best == null) return false;
    const dLng = Math.atan2(vx, vz * Math.cos(best) - vy * Math.sin(best));
    cam.lat = best * DEG;
    cam.lng = GeoUtils.normLng(g.lng - dLng * DEG);
    updateCamera();
    return true;
  }

  function turnBy(dx, dy) {
    cam.lat = Math.max(-90, Math.min(90, cam.lat + (dy / cam.R) * DEG));
    cam.lng = GeoUtils.normLng(cam.lng - ((dx / cam.R) * DEG) / Math.max(0.25, Math.cos(cam.lat * RAD)));
    updateCamera();
  }

  function reducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function flyTo(goal, ms = FLIGHT_MS) {
    _spin = null;
    _zoomGoal = null;
    _flight = Object.assign(journey(goal), { t0: performance.now(), ms: reducedMotion() ? 0 : ms });
    requestDraw();
  }

  // Between two zooms the centre moves in step with the scale, so that one place stays still on the
  // screen.
  function poseBetween(from, to, e) {
    const rise = to.gz - from.gz;
    const way = Math.abs(rise) < 0.01 ? e : (1 - Math.pow(2, -rise * e)) / (1 - Math.pow(2, -rise));
    cam.lat = mix(from.lat, to.lat, way);
    cam.lng = GeoUtils.normLng(mix(from.lng, to.lng, way));
    cam.gz = mix(from.gz, to.gz, e);
    cam.flat = mix(from.flat, to.flat, e);
    cam.home = mix(from.home, to.home, e);
    updateCamera();
  }

  // Start and goal of a flight or a change of view, the goal by the shorter way round. `home` is
  // the zoom at the globe's end of a change of view.
  function journey(goal) {
    const from = { lat: cam.lat, lng: cam.lng, gz: cam.gz, flat: cam.flat, home: cam.flat ? cam.home : cam.gz };
    const to = Object.assign({}, from, goal);
    to.lng = from.lng + GeoUtils.normLng(to.lng - from.lng);
    if (!to.flat) to.home = to.gz;
    if (from.flat === 1) from.home = to.home;
    return { from, to };
  }

  // Changes the view from wherever the camera is, so switching back half-way turns round smoothly.
  function startShift(goal, ms) {
    _flight = _spin = _zoomGoal = _drag = _pinch = null;
    _pointers.clear();
    hover(null);

    // Without motion the two views only cross-fade, so leaving the globe keeps its pose.
    const still = reducedMotion();
    const way = journey(still && _closing ? {} : goal);
    const share = Math.max(0.4, Math.abs(way.to.flat - way.from.flat));
    const far = LEVEL_MS * Lum.clamp(0, 9, Math.abs(way.to.gz - way.from.gz) - 2);
    _shift = Object.assign(way, { ms: still ? 0 : ms * share + far, t: 0, last: null, giveUp: 0, more: 0, at: null });
    requestDraw();
  }

  // Opening fades the drawn map in as it starts to curve; closing fades it out as it settles on the
  // flat one. Steps are capped, so a stall delays the motion instead of skipping part of it.
  function stepShift(now) {
    const s = _shift;
    if (s.last == null) {
      s.last = now;
      s.giveUp = now + TILE_WAIT_MS;
      return true; // the first frame uploads the scene and asks for tiles
    }
    const dt = Math.min(100, now - s.last);
    s.last = now;
    if (!_closing && !_cover && !firstFrameShown(now)) return true;
    s.t += dt;
    const k = s.ms ? Math.min(1, s.t / s.ms) : 1;
    poseBetween(s.from, s.to, Lum.smoothstep(0, 1, k));
    if (!_closing) _cover = Math.min(1, _cover + dt / COVER_MS);
    else if (k > 0.92) _cover = Math.max(0, _cover - dt / COVER_MS);
    if (k < 1 || _cover !== (_closing ? 0 : 1)) return true;
    _shift = null;
    if (_closing) finishHide();
    else scheduleSync(0);

    // The view that now has the screen goes on with the wheel turns made meanwhile.
    if (Math.abs(s.more) < 0.1) return false;
    if (_on) zoomBy(s.more, s.at.x, s.at.y);
    else _map.setZoomAround(L.point(s.at.x, s.at.y), _map.getZoom() + Math.round(s.more));
    return false;
  }

  // Whether the opening frame, with its tiles unless they are slow, has passed through the GPU. The
  // fade MUST wait for it, or the first upload stalls the fade.
  function firstFrameShown(now) {
    const s = _shift;
    const gl = _gl;
    if (s.fence) return gl.getSyncParameter(s.fence, gl.SYNC_STATUS) === gl.SIGNALED;
    if (now < s.giveUp && !tilesReady()) return false;
    s.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return false;
  }

  // Advances whatever is moving the camera; true while another frame is needed.
  function stepMotion(now) {
    if (_shift) return stepShift(now);
    if (_flight) {
      const f = _flight;
      const k = f.ms ? Math.max(0, Math.min(1, (now - f.t0) / f.ms)) : 1;
      poseBetween(f.from, f.to, ease(k));
      if (k < 1) return true;
      _flight = null;
      scheduleSync();
      return false;
    }

    let moving = false;
    if (_zoomGoal) {
      const g = _zoomGoal;
      const step = 1 - Math.exp(-Math.max(0, now - g.t) / 70);
      g.t = now;
      const left = g.gz - cam.gz;
      cam.gz = Math.abs(left) < 0.002 ? g.gz : cam.gz + left * step;
      updateCamera();
      if (g.anchor) pinPoint(g.anchor, g.x, g.y);
      if (cam.gz === g.gz) {
        _zoomGoal = null;
        scheduleSync();
      } else moving = true;
    }
    if (_spin) {
      const dt = Math.max(0, Math.min(50, now - _spin.t));
      _spin.t = now;
      turnBy(_spin.vx * dt, _spin.vy * dt);
      const decay = Math.exp(-dt / INERTIA_MS);
      _spin.vx *= decay;
      _spin.vy *= decay;
      if (Math.hypot(_spin.vx, _spin.vy) < 0.01) {
        _spin = null;
        scheduleSync();
      } else moving = true;
    }
    return moving;
  }

  // ---- Shaders ----

  const VS_SCREEN = `#version 300 es
    void main() {
      vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`;

  const GLSL_VIEW = `
    uniform float uBend, uPull, uFan, uSlack; // as in cam
    uniform vec4 uEye; // longitude of the centre, then sine, cosine and Mercator ordinate of its latitude
    const float JOIN_FROM = ${JOIN_FROM.toFixed(3)};
  `;

  // projectDir() in radii about the centre: place, depth and opacity of the ground at longitude
  // `turn` from the centre, with sine of latitude s.
  const GLSL_PLACE =
    GLSL_VIEW +
    `
    uniform float uCut;
    const float PI = 3.141592653589793;
    float wrapped(float a) { return a - 2.0 * PI * round(a / (2.0 * PI)); }
    float expm1(float x) {
      return abs(x) < 0.1 ? x * (1.0 + x * (0.5 + x * (1.0 / 6.0 + x / 24.0))) : exp(x) - 1.0;
    }
    vec4 place(float s, float turn) {
      s = clamp(s, -${(1 - 1e-7).toFixed(7)}, ${(1 - 1e-7).toFixed(7)});
      float over = abs(turn) - JOIN_FROM;
      float wide = over > 0.0 ? sign(turn) * (JOIN_FROM + over * uSlack) : turn;
      float grow = uFan * (uEye.w - 0.5 * log((1.0 + s) / (1.0 - s)));
      float swing = uFan * wide;
      float h = sin(0.5 * swing);
      vec2 e = vec2(expm1(grow) * cos(swing) - 2.0 * h * h, exp(grow) * sin(swing));
      vec2 d = vec2(2.0, 0.0) + (1.0 - uEye.y) * e;
      vec2 q = vec2(e.y * d.x - e.x * d.y, -dot(e, d)) * (2.0 * uEye.z / uFan / max(dot(d, d), 1e-12));
      float r = length(q);
      float arc = 2.0 * atan(0.5 * uBend * r);
      float drop = 1.0 - cos(arc);
      float k = (r > 1e-9 ? sin(arc) / (uBend * r) : 1.0) / (1.0 + uPull * drop);
      return vec4(q * k, 1.0 - (1.0 + uPull) * drop, 1.0 - uCut * smoothstep(2.5, 3.05, abs(turn)));
    }
  `;

  // Shared by the passes that paint ground, with edges antialiased by the change per pixel g of a
  // field. Take g outside loops: Direct3D has no derivatives in a loop that can break early, and
  // they read as zero there.
  const GLSL_PAINT = `#version 300 es
    precision highp float;
    uniform vec2 uCenter;
    uniform float uR;
    uniform float uDpr;
    uniform mat3 uToEarth;
    out vec4 outColor;
    float disc() { return length(gl_FragCoord.xy - uCenter); }
    float grad(float f) { return max(length(vec2(dFdx(f), dFdy(f))), 1e-7); }
    float above(float f, float g) { return clamp(f / g + 0.5, 0.0, 1.0); }
    float stroke(float f, float g, float px) {
      return clamp(px * uDpr * 0.5 + 0.5 - abs(f) / g, 0.0, 1.0);
    }
    void over(inout vec4 acc, vec3 c, float a) { acc = vec4(c * a, a) + acc * (1.0 - a); }
  `;

  // ground(): Earth-fixed direction under a fragment. facing(): cosine of the angle at which it is
  // seen. coverage(): share of the pixel the ground fills.
  const GLSL_GROUND =
    GLSL_PAINT +
    GLSL_VIEW +
    `
    uniform float uLimb; // radius of the horizon
    float slant(float r) { // sine of the angle at which the ground r radii from the centre is seen
      r *= uBend;
      return min(r * (1.0 + uPull) / sqrt(1.0 + r * r * uPull * uPull), 0.999995);
    }
    float log1p(float x) {
      float y = x / (2.0 + x);
      float y2 = y * y;
      return abs(y) < 0.2 ? 2.0 * y * (1.0 + y2 * (1.0 / 3.0 + y2 * (0.2 + y2 / 7.0))) : log(1.0 + x);
    }
    vec3 ground() {
      vec2 d = (gl_FragCoord.xy - uCenter) / uR;
      float r = max(length(d), 1e-7);
      float s = slant(r);
      if (uFan >= 1.0) {
        d *= s / r;
        return uToEarth * vec3(d, sqrt(1.0 - dot(d, d)));
      }
      float arc = atan(s, sqrt(1.0 - s * s)) - atan(r * uBend * uPull);
      vec2 z = vec2(-d.y, d.x) * (tan(0.5 * arc) / (uBend * r) * uFan / uEye.z);
      vec2 w = vec2(1.0, 0.0) - (1.0 - uEye.y) * z;
      vec2 e = 2.0 * vec2(dot(z, w), z.y * w.x - z.x * w.y) / max(dot(w, w), 1e-12);
      float turn = atan(e.y, 1.0 + e.x) / uFan;
      float over = abs(turn) - JOIN_FROM;
      if (over > 0.0) turn = sign(turn) * (JOIN_FROM + over / uSlack);
      float ordinate = clamp(uEye.w - 0.5 * log1p(2.0 * e.x + dot(e, e)) / uFan, -20.0, 20.0);
      float lng = uEye.x + turn;
      return vec3(vec2(cos(lng), sin(lng)) / cosh(ordinate), tanh(ordinate));
    }
    float facing() {
      float s = slant(disc() / uR);
      return sqrt(1.0 - s * s);
    }
    float coverage() { return clamp(uLimb - disc() + 0.5, 0.0, 1.0); }
    float rim() { return clamp(uDpr * 0.6 + 0.5 - abs(disc() - uLimb), 0.0, 1.0); }
  `;

  // Reads the tile windows and dims towards the limb, for the base map and the layers on it.
  const GLSL_TILES = `
    uniform sampler2D uTileA, uTileB, uTileC;
    uniform sampler2D uMaskA, uMaskB, uMaskC;
    uniform vec4 uWinA, uWinB, uWinC; // origin x, origin y, tiles per world edge, tiles per window edge
    uniform vec2 uWinShown; // opacity of windows A and B
    const float TAU = 6.283185307179586;

    float tileAt(sampler2D tex, sampler2D mask, vec4 win, vec2 m, vec2 dx, vec2 dy, out vec4 texel) {
      vec2 t = m * win.z;
      vec2 ti = floor(t);
      vec2 rel = vec2(mod(ti.x - win.x, max(win.z, 1.0)), ti.y - win.y);
      float ok = 0.0;
      if (win.z > 0.0 && rel.x < win.w && rel.y >= 0.0 && rel.y < win.w)
        ok = texelFetch(mask, ivec2(mod(ti, win.w)), 0).r;
      texel = textureGrad(tex, t / win.w, dx * win.z / win.w, dy * win.z / win.w);
      return ok;
    }

    // The finest tile at hand over the coarser ones, over what col already holds.
    vec4 tilesOver(vec4 col, vec3 p) {
      // Tiles end at ±85.05°. The polar caps repeat a row just inside that edge: the edge row itself
      // would blend with the opposite pole, because the tile window wraps vertically.
      float s = clamp(p.z, -0.99626, 0.99626);
      vec2 m = vec2(atan(p.y, p.x) / TAU + 0.5, 0.5 - atanh(s) / TAU);

      // The antimeridian jumps by one world in x; removing it keeps the mip level continuous.
      vec2 dx = dFdx(m), dy = dFdy(m);
      dx.x -= round(dx.x);
      dy.x -= round(dy.x);
      if (abs(p.z) > 0.9961) {
        m.y = p.z > 0.0 ? 0.004 : 0.996;
        dx = dy = vec2(0.0);
      }
      vec4 t;
      float ok = tileAt(uTileC, uMaskC, uWinC, m, dx, dy, t);
      col = mix(col, t, ok);
      ok = tileAt(uTileB, uMaskB, uWinB, m, dx, dy, t) * uWinShown.y;
      col = mix(col, t, ok);
      ok = tileAt(uTileA, uMaskA, uWinA, m, dx, dy, t) * uWinShown.x;
      return mix(col, t, ok);
    }
    float limbShade() { return 1.0 - 0.42 * (1.0 - smoothstep(0.0, 0.42, facing())); }
  `;

  // Base tiles, the daylight wash on them, integrated starlight and the limb.
  const FS_GROUND = `
    uniform vec3 uRim;
    uniform vec3 uSunDir, uBrightenTint;
    uniform vec4 uBrightenSin, uBrightenAlpha;
    uniform sampler2D uStarlight;
    uniform float uStarlightAlpha, uStarlightGst;
    vec3 softLight(vec3 b, vec3 s) {
      vec3 d = mix(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, step(b, vec3(0.25)));
      return mix(b + (2.0 * s - 1.0) * (d - b), b - (1.0 - 2.0 * s) * b * (1.0 - b), step(s, vec3(0.5)));
    }
    void main() {
      vec3 p = ground();

      vec3 col = tilesOver(vec4(0.075, 0.082, 0.094, 1.0), p).rgb;

      float h = dot(p, uSunDir);
      float hg = grad(h);
      float dark = 1.0;
      for (int i = 0; i < 4; i++) dark *= 1.0 - uBrightenAlpha[i] * above(h - uBrightenSin[i], hg);
      col = mix(col, softLight(col, uBrightenTint), 1.0 - dark);

      if (uStarlightAlpha > 0.0) {
        vec2 uv = vec2((atan(p.y, p.x) + uStarlightGst) / TAU, 0.5 - asin(clamp(p.z, -1.0, 1.0)) / (TAU * 0.5));
        col += textureLod(uStarlight, uv, 0.0).rgb * uStarlightAlpha;
      }

      col *= limbShade();
      col += vec3(0.12, 0.10, 0.07) * pow(1.0 - clamp(facing(), 0.0, 1.0), 3.0); // the glow of the limb
      vec4 acc = vec4(0.0);
      over(acc, col, coverage());
      over(acc, uRim, 0.85 * rim());
      outColor = acc;
    }`;

  // Light pollution, clouds and aurora. Tiled layers come through the tile windows, the two
  // latitude-longitude grids as one picture each. All texels are premultiplied.
  const FS_OVERLAY = `
    uniform float uTileAlpha;
    uniform bool uTilesOnTop; // clouds cover the aurora, light pollution lies under it
    uniform sampler2D uAurora, uForecast;
    uniform float uAuroraAlpha, uForecastAlpha;
    uniform vec4 uForecastBox; // west edge, width, north edge, height, in turns of longitude and latitude
    uniform bool uSoftEdge; // the tiles leave the poles empty, and every texel with data has some alpha
    vec4 lay(vec4 under, vec4 top) { return top + under * (1.0 - top.a); }

    // Share of the ground within 8 degrees of p that has data, from samples on a spiral. Level 0 is
    // read throughout: derivatives are not available inside the loop.
    float reach(vec3 p) {
      vec3 e = normalize(cross(vec3(1.0, 0.0, 0.0), p)), f = cross(p, e);
      float sum = 0.0;
      for (int i = 0; i < 32; i++) {
        float a = float(i) * 2.39996, r = 0.14 * sqrt((float(i) + 0.5) / 32.0);
        vec3 q = normalize(p + r * (cos(a) * e + sin(a) * f));
        float s = clamp(q.z, -0.99626, 0.99626);
        vec2 m = vec2(atan(q.y, q.x) / TAU + 0.5, 0.5 - atanh(s) / TAU);
        if (abs(q.z) > 0.9961) m.y = q.z > 0.0 ? 0.004 : 0.996;
        vec4 t, col = vec4(0.0);
        float ok = tileAt(uTileC, uMaskC, uWinC, m, vec2(0.0), vec2(0.0), t);
        col = mix(col, t, ok);
        ok = tileAt(uTileB, uMaskB, uWinB, m, vec2(0.0), vec2(0.0), t) * uWinShown.y;
        col = mix(col, t, ok);
        ok = tileAt(uTileA, uMaskA, uWinA, m, vec2(0.0), vec2(0.0), t) * uWinShown.x;
        sum += step(0.002, mix(col, t, ok).a);
      }
      return sum / 32.0;
    }
    void main() {
      vec3 p = ground();
      vec4 tiles = uTileAlpha > 0.0 ? tilesOver(vec4(0.0), p) * uTileAlpha : vec4(0.0);

      // Fade towards the hole, so that it has no hard outline.
      if (uSoftEdge && tiles.a > 0.0 && abs(p.z) > 0.85) tiles *= smoothstep(0.5, 1.0, reach(p));
      float lng = atan(p.y, p.x) / TAU;
      float colat = 0.25 - asin(clamp(p.z, -1.0, 1.0)) / TAU;

      // Level 0 is named because longitude jumps by a turn, which would pick a far too coarse one.
      vec4 aurora = textureLod(uAurora, vec2(lng, colat * 2.0), 0.0) * uAuroraAlpha;
      vec4 acc = uTilesOnTop ? lay(aurora, tiles) : lay(tiles, aurora);
      if (uForecastAlpha > 0.0) {
        vec2 q = vec2(fract(lng - uForecastBox.x) / uForecastBox.y, (colat - uForecastBox.z) / uForecastBox.w);
        if (q.x <= 1.0 && q.y >= 0.0 && q.y <= 1.0) acc = lay(acc, textureLod(uForecast, q, 0.0) * uForecastAlpha);
      }
      acc.rgb *= limbShade();
      outColor = acc * coverage();
    }`;

  // Light veils and visible ranges. Each region is one half-space test against a direction.
  // Four visible ranges of bodies, then one footprint for each satellite.
  const MAX_BODY_RANGES = 4;
  const MAX_RANGES = 8;

  const FS_VEIL = `
    uniform vec3 uDayDir, uDayTint, uMoonDir, uMoonTint;
    uniform vec4 uDaySin, uDayAlpha, uMoonSin, uMoonAlpha;
    uniform int uRangeCount;
    uniform vec4 uRangeDir[${MAX_RANGES}];   // xyz, sine of the altitude threshold
    uniform vec4 uRangeFill[${MAX_RANGES}];  // rgb, fill alpha
    uniform vec2 uRangeLine[${MAX_RANGES}];  // width in CSS px, alpha
    void main() {
      vec3 p = ground();
      vec3 px = dFdx(p), py = dFdy(p);
      vec4 acc = vec4(0.0);
      float hm = dot(p, uMoonDir), mg = grad(hm);
      float hs = dot(p, uDayDir), sg = grad(hs);
      for (int i = 0; i < 4; i++) over(acc, uMoonTint, uMoonAlpha[i] * above(hm - uMoonSin[i], mg));
      for (int i = 0; i < 4; i++) over(acc, uDayTint, uDayAlpha[i] * above(hs - uDaySin[i], sg));
      for (int i = 0; i < ${MAX_RANGES}; i++) {
        if (i >= uRangeCount) break;
        vec3 d = uRangeDir[i].xyz;
        float f = dot(p, d) - uRangeDir[i].w;
        float g = max(length(vec2(dot(px, d), dot(py, d))), 1e-7);
        over(acc, uRangeFill[i].rgb, uRangeFill[i].a * above(f, g));
        over(acc, uRangeFill[i].rgb, uRangeLine[i].y * stroke(f, g, uRangeLine[i].x));
      }
      outColor = acc * coverage();
    }`;

  // Live solar-eclipse shadow: the Besselian magnitude field at this ground point.
  const FS_SHADOW = `
    uniform vec3 uXi, uEta, uZeta;  // fundamental-plane axes in Earth-fixed coordinates
    uniform vec4 uAxis;             // x, y, l1, l2
    uniform vec2 uTanF;
    uniform float uHatch;
    const float F = 0.99664719; // polar over equatorial radius, as in BesselRT
    const vec3 INK = vec3(0.847, 0.812, 0.710);
    const vec3 GOLD = vec3(0.839, 0.667, 0.361);

    float ruled(float s, float period) {
      float u = s * uR / uDpr / period;
      float w = grad(u);
      float cov = clamp(uDpr * 0.5 + 0.5 - abs(fract(u + 0.5) - 0.5) / w, 0.0, 1.0);

      // Near the limb the ruling closes up; hand over to its mean tone before it aliases.
      return mix(cov, min(1.0, w * uDpr), smoothstep(0.22, 0.45, w));
    }
    void main() {
      vec3 p = ground();

      // BesselRT.geoToFundamental: p is the vertical at this place, g its position on the ellipsoid
      // in equatorial radii. A sphere would put a low-Sun umbra tens of kilometres off.
      vec3 g = vec3(p.xy, F * F * p.z) / length(vec3(p.xy, F * p.z));
      float xi = dot(g, uXi), eta = dot(g, uEta), zeta = dot(g, uZeta);
      float sun = dot(p, uZeta); // sine of the Sun's altitude
      float m = length(uAxis.xy - vec2(xi, eta));
      float L1 = uAxis.z - zeta * uTanF.x;
      float L2 = uAxis.w - zeta * uTanF.y;
      float mag = (L1 - m) / (L1 + L2);
      float edge1 = L1 - m, edge2 = abs(L2) - m;
      float g1 = grad(edge1), g2 = grad(edge2), gm = grad(mag), gs = grad(sun);
      float inUmbra = above(edge2, g2);
      float lit = above(sun, gs);
      float inside = above(edge1, g1) * lit;

      vec4 acc = vec4(0.0);
      if (uHatch > 0.5) {
        float band = clamp(floor(mag * 5.0), 0.0, 4.0);
        float period = band < 0.5 ? 20.0 : band < 1.5 ? 14.0 : band < 2.5 ? 11.0 : band < 3.5 ? 14.0 : 11.0;
        float line = ruled(xi + eta, period);
        if (band > 2.5) line = max(line, ruled(xi - eta, period));
        over(acc, INK, (0.05 + 0.42 * line) * inside);
      }
      for (int i = 1; i < 5; i++)
        over(acc, vec3(0.80, 0.77, 0.68), 0.7 * stroke(mag - 0.2 * float(i), gm, 0.8) * lit);
      over(acc, vec3(0.812, 0.839, 0.878), 0.9 * stroke(edge1, g1, 1.6) * lit);
      over(acc, vec3(0.812, 0.839, 0.878), 0.9 * stroke(sun, gs, 1.6) * above(edge1, g1));
      if (uHatch > 0.5) {
        float cross = max(ruled(xi + eta, 6.0), ruled(xi - eta, 6.0));
        over(acc, GOLD, (0.25 + 0.6 * cross) * inUmbra * lit);
      } else over(acc, vec3(0.102, 0.161, 0.322), 0.35 * inUmbra * lit);
      over(acc, vec3(0.714, 0.537, 0.243), stroke(edge2, g2, 1.2) * lit);
      outColor = acc * coverage();
    }`;

  // One instance per arc piece, widened in screen space.
  const VS_LINE = `#version 300 es
    precision highp float;
    ${GLSL_PLACE}
    layout(location = 0) in vec3 aFrom;
    layout(location = 1) in vec3 aTo;
    layout(location = 2) in vec2 aRun; // radians along the line at each end
    uniform mat3 uToView, uToGround;
    uniform vec2 uCenter, uSize;
    uniform float uR, uDpr, uWidth;
    out float vSide, vRun, vDepth, vShown;
    void main() {
      float t = float(gl_VertexID & 1);
      float side = float(gl_VertexID >> 1) * 2.0 - 1.0;
      vec4 a = vec4(uToView * aFrom, 1.0);
      vec4 b = vec4(uToView * aTo, 1.0);
      if (uFan < 1.0) {
        vec3 p = uToGround * aFrom;
        vec3 q = uToGround * aTo;
        float turn = wrapped(atan(p.y, p.x) - uEye.x);
        a = place(p.z, turn);
        b = place(q.z, turn + wrapped(atan(q.y, q.x) - uEye.x - turn));
      }
      vec2 d = (b.xy - a.xy) * uR;
      float len = length(d);
      vec2 n = len > 1e-4 ? vec2(-d.y, d.x) / len : vec2(0.0);
      float reach = uWidth * uDpr * 0.5 + 1.0;
      vec2 px = uCenter + mix(a.xy, b.xy, t) * uR + n * side * reach;
      vSide = side * reach;
      vRun = mix(aRun.x, aRun.y, t) * uR / uDpr;
      vDepth = mix(a.z, b.z, t);
      vShown = mix(a.w, b.w, t);
      gl_Position = vec4(px / uSize * 2.0 - 1.0, 0.0, 1.0);
    }`;

  const FS_LINE = `#version 300 es
    precision highp float;
    in float vSide, vRun, vDepth, vShown;
    uniform vec4 uColor;
    uniform vec2 uDash; // on, off in CSS px; off = 0 draws solid
    uniform float uDpr, uWidth;
    out vec4 outColor;
    void main() {
      if (vDepth < 0.0) discard;
      float a = clamp(uWidth * uDpr * 0.5 + 0.5 - abs(vSide), 0.0, 1.0) * uColor.a * vShown;
      if (uDash.y > 0.0) {
        float s = mod(vRun, uDash.x + uDash.y);
        a *= clamp(min(s, uDash.x - s) * uDpr + 0.5, 0.0, 1.0);
      }
      outColor = vec4(uColor.rgb * a, a);
    }`;

  // Radii in CSS px: core, glow, glare, spike.
  const VS_STAR = `#version 300 es
    precision highp float;
    ${GLSL_PLACE}
    layout(location = 0) in vec3 aDir;
    layout(location = 1) in vec4 aRadii;
    layout(location = 2) in vec3 aCore;
    layout(location = 3) in vec3 aTint;
    layout(location = 4) in vec2 aAlpha; // core, everything else
    uniform mat3 uToView, uToGround;
    uniform vec2 uCenter, uSize;
    uniform float uR, uDpr;
    out vec4 vRadii;
    out vec3 vCore, vTint;
    out vec2 vAlpha;
    out float vSpan;
    void main() {
      vec4 v = vec4(uToView * aDir, 1.0);
      if (uFan < 1.0) {
        vec3 p = uToGround * aDir;
        v = place(p.z, wrapped(atan(p.y, p.x) - uEye.x));
      }
      vRadii = aRadii;
      vCore = aCore;
      vTint = aTint;
      vAlpha = aAlpha * smoothstep(0.0, 0.06, v.z) * v.w;
      vSpan = 2.0 * max(max(aRadii.x, aRadii.y), max(aRadii.z, aRadii.w)) + 2.0;
      gl_PointSize = vSpan * uDpr;
      vec2 px = uCenter + v.xy * uR;
      gl_Position = v.z > 0.0 ? vec4(px / uSize * 2.0 - 1.0, 0.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
    }`;

  // Gradient stops MUST match the glow and glare sprites of the flat star canvas.
  const FS_STAR = `#version 300 es
    precision highp float;
    in vec4 vRadii;
    in vec3 vCore, vTint;
    in vec2 vAlpha;
    in float vSpan;
    uniform float uDpr, uSpikeWidth, uSpikeAlpha, uGlarePeak;
    out vec4 outColor;
    float ray(float along, float across) {
      return clamp((uSpikeWidth * 0.5 - abs(across)) * uDpr + 0.5, 0.0, 1.0) * max(0.0, 1.0 - abs(along) / vRadii.w);
    }
    void main() {
      vec2 d = (gl_PointCoord - 0.5) * vSpan;
      float r = length(d);
      vec3 c = vec3(0.0);
      if (vRadii.z > 0.0) {
        float t = r / vRadii.z;
        float g = t < 0.45 ? mix(1.0, 0.34, t / 0.45) : max(0.0, 0.34 * (1.0 - t) / 0.55);
        c += vTint * g * uGlarePeak * 0.6 * vAlpha.y;
      }
      if (vRadii.w > 1.0) c += vCore * (ray(d.x, d.y) + ray(d.y, d.x)) * uSpikeAlpha * vAlpha.y;
      if (vRadii.y > 0.0) {
        float t = r / vRadii.y;
        float g = t < 0.35 ? mix(1.0, 0.95, t / 0.35)
          : t < 0.55 ? mix(0.95, 0.55, (t - 0.35) / 0.2)
          : t < 0.78 ? mix(0.55, 0.18, (t - 0.55) / 0.23)
          : max(0.0, 0.18 * (1.0 - t) / 0.22);
        c += vTint * g * vAlpha.y;
      }
      c += vCore * clamp((vRadii.x - r) * uDpr + 0.5, 0.0, 1.0) * vAlpha.x;
      outColor = vec4(min(c, vec3(1.0)), 1.0);
    }`;

  // ---- GL Helpers ----

  // Shaders are handed to the driver all at once and read back only when done, so that compiling
  // does not block the page.
  const _programs = {};
  let _compiling = [];

  function startProgram(name, vs, fs) {
    const gl = _gl;
    const prog = gl.createProgram();
    const shaders = [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ].map(([type, text]) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, text);
      gl.compileShader(sh);
      gl.attachShader(prog, sh);
      return sh;
    });
    gl.linkProgram(prog);
    _compiling.push({ name, prog, shaders });
  }

  // True once every program is in use; throws if one does not build.
  function programsBuilt() {
    if (!_compiling.length) return true;
    const gl = _gl;
    const ext = gl.getExtension('KHR_parallel_shader_compile');
    if (ext && !_compiling.every((c) => gl.getProgramParameter(c.prog, ext.COMPLETION_STATUS_KHR))) return false;
    for (const { name, prog, shaders } of _compiling) {
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        const log = shaders.map((sh) => gl.getShaderInfoLog(sh)).join(' ') + gl.getProgramInfoLog(prog);
        throw new Error(name + ': ' + log);
      }
      const at = {};
      const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) {
        const id = gl.getActiveUniform(prog, i).name.replace('[0]', '');
        at[id] = gl.getUniformLocation(prog, id);
      }
      _programs[name] = { prog, at };
    }
    _compiling = [];
    return true;
  }

  function useProgram(name) {
    const p = _programs[name];
    _gl.useProgram(p.prog);
    return p.at;
  }

  // GL reads the array column by column, so a row-major rotation passed as is arrives transposed,
  // which is its inverse.
  function setInverse(at, m) {
    _gl.uniformMatrix3fv(at, false, m);
  }

  function setMatrix(at, m) {
    _gl.uniformMatrix3fv(at, false, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
  }

  function setFrame(at) {
    const gl = _gl;
    gl.uniform2f(at.uCenter, cam.cx * cam.dpr, (cam.H - cam.cy) * cam.dpr);
    gl.uniform1f(at.uR, cam.R * cam.dpr);
    gl.uniform1f(at.uDpr, cam.dpr);
    if (at.uSize) gl.uniform2f(at.uSize, _canvas.width, _canvas.height);
    for (const [name, value] of [
      ['uBend', cam.bend],
      ['uPull', cam.pull],
      ['uFan', cam.fan],
      ['uSlack', cam.slack],
      ['uCut', cam.cut],
      ['uLimb', cam.limb * cam.dpr],
    ])
      if (at[name]) gl.uniform1f(at[name], value);
    const eye = eyeOf();
    gl.uniform4f(at.uEye, cam.lng * RAD, eye.sin, eye.cos, eye.ordinate);
  }

  function rgb(hex) {
    return Lum._parseColor(hex);
  }

  // Sets up WebGL and hands over the shaders; false where the browser has no WebGL 2.
  function initGL() {
    if (_gl) return true;
    const gl = _canvas.getContext('webgl2', { alpha: true, antialias: false });
    if (!gl) {
      markUnavailable();
      return false;
    }
    _gl = gl;
    startPrograms();
    _backdrop = GlobeBackdrop.mount(_root, () => requestDraw());
    return true;
  }

  function startPrograms() {
    const gl = _gl;
    for (const [name, main] of [
      ['ground', GLSL_TILES + FS_GROUND],
      ['overlay', GLSL_TILES + FS_OVERLAY],
      ['veil', FS_VEIL],
      ['shadow', FS_SHADOW],
    ])
      startProgram(name, VS_SCREEN, GLSL_GROUND + main);
    startProgram('line', VS_LINE, FS_LINE);
    startProgram('star', VS_STAR, FS_STAR);
    gl.enable(gl.BLEND);
  }

  // Asks a throwaway canvas, so that a flat-map visit never holds a context for the globe.
  function probeGL() {
    if (_gl || _unavailable) return;
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) markUnavailable();
    else gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  function markUnavailable() {
    if (_unavailable) return;
    console.warn('[globe] WebGL 2 unavailable');
    _unavailable = true;
    syncSwitch();
  }

  // Drops every handle into the lost context; the next frame builds them again.
  function forgetGL() {
    for (const st of [_tiles, _over]) dropStack(st);
    for (const held of [_programs, _gridSets, _pictures]) for (const key of Object.keys(held)) delete held[key];
    _compiling = [];
    Object.assign(scene, {
      skyLines: {},
      starlight: null,
      stars: null,
      starCount: 0,
      curves: [],
      tracks: [],
      trails: [],
    });
    scene.curvesKey = null;
  }

  // A lost context usually comes back within a moment. Meanwhile nothing is drawn; if it stays
  // away, the flat map takes over and the next visit starts on a fresh canvas.
  const RESTORE_WAIT_MS = 4000;

  function onContextLost(e) {
    e.preventDefault(); // without this the context is never restored
    _lost = true;
    cancelAnimationFrame(_raf);
    _raf = null;
    _lostTimer = setTimeout(abandonContext, RESTORE_WAIT_MS);
  }

  function onContextRestored() {
    clearTimeout(_lostTimer);
    _lost = false;
    forgetGL();
    startPrograms();
    requestDraw(true);
  }

  function abandonContext() {
    if (_on) finishHide();
    _lost = false;
    forgetGL();
    _gl = null;
    _backdrop.remove();
    const fresh = _canvas.cloneNode();
    _canvas.replaceWith(fresh);
    _canvas = fresh;
    wireCanvas();
    syncSwitch();
  }

  // A stack holds one tiled layer: two 8×8 windows of tiles, addressed modulo 8 so a pan fetches
  // only the tiles it uncovers, and one small world-wide window underneath. A level change refills
  // the idle window while the other keeps showing the previous level.
  const WINDOW_TILES = 8;
  const TILE_PX = 256;
  const MAX_FETCH = 12;

  function makeStack(worldLevel, isBase) {
    return {
      worldLevel,
      isBase, // takes double-size tiles on a dense screen
      windows: [],
      world: null,
      front: 0,
      queue: [],
      busy: 0,
      kind: '', // which layer it holds
      key: '', // which picture of that layer
      src: null,
    };
  }

  const _tiles = makeStack(3, true); // the base map
  const _over = makeStack(2, false); // light pollution or clouds, which exclude each other

  function makeWindow(st, tiles, tilePx) {
    const gl = _gl;
    const px = tiles * tilePx;
    const w = { st, tiles, px: tilePx, tex: gl.createTexture(), mask: gl.createTexture(), z: -1, ox: 0, oy: 0 };
    w.held = [];
    w.stale = false;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, w.tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1 + Math.floor(Math.log2(px)), gl.RGBA8, px, px);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    gl.bindTexture(gl.TEXTURE_2D, w.mask);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, tiles, tiles);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    clearWindow(w);
    return w;
  }

  function clearWindow(w) {
    w.z = -1;
    w.held = new Array(w.tiles * w.tiles).fill('');
    uploadMask(w);
  }

  // held[slot] is '' (empty), '-z/x/y' (wanted), '+z/x/y' (painted) or '~z/x/y' (painted with an
  // earlier picture of the layer, shown until its successor arrives).
  const painted = (h) => h.startsWith('+') || h.startsWith('~');

  function wanted(q) {
    const h = q.w.held[q.slot];
    return h === '-' + q.id || h === '~' + q.id;
  }

  function uploadMask(w) {
    const gl = _gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, w.mask);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const data = Uint8Array.from(w.held, (h) => (painted(h) ? 255 : 0));
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w.tiles, w.tiles, gl.RED, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  }

  // Aims a window at tile origin (ox, oy) of level z and queues whatever it does not hold yet, the
  // tiles nearest (cx, cy) first; `late` puts the window behind the others.
  function aimWindow(w, z, ox, oy, cx, cy, late) {
    const st = w.st;
    if (w.z !== z) {
      clearWindow(w);
      w.z = z;
    }
    w.ox = ox;
    w.oy = oy;
    const n = Math.pow(2, z);
    let dropped = false;
    for (let j = 0; j < w.tiles; j++) {
      for (let i = 0; i < w.tiles; i++) {
        const x = (((ox + i) % n) + n) % n;
        const y = oy + j;
        if (y < 0 || y >= n) continue;
        const slot = (y % w.tiles) * w.tiles + (x % w.tiles);
        const id = z + '/' + x + '/' + y;
        if (w.held[slot].slice(1) === id) continue;
        dropped = dropped || painted(w.held[slot]);
        w.held[slot] = '-' + id;
        const far = Math.hypot(ox + i + 0.5 - cx, oy + j + 0.5 - cy) + (late || 0);
        st.queue.push({ w, slot, id, z, x, y, far, key: st.key });
      }
    }
    if (dropped) uploadMask(w);
    st.queue = st.queue.filter(wanted);
    st.queue.sort((a, b) => a.far - b.far);
    pumpTiles(st);
  }

  // Asks for every tile again after the layer's picture changed: another hour, month or year.
  function renewStack(st) {
    st.queue = [];
    [st.windows[st.front], st.windows[1 - st.front], st.world].forEach((w, rank) => {
      w.held.forEach((h, slot) => {
        if (!h) return;
        const id = h.slice(1);
        const [z, x, y] = id.split('/').map(Number);
        w.held[slot] = (painted(h) ? '~' : '-') + id;
        st.queue.push({ w, slot, id, z, x, y, far: rank, key: st.key });
      });
    });
    pumpTiles(st);
  }

  function dropStack(st) {
    for (const w of st.world ? [st.world, ...st.windows] : []) {
      _gl.deleteTexture(w.tex);
      _gl.deleteTexture(w.mask);
      w.held = []; // tiles still under way find no slot that wants them
    }
    Object.assign(st, { windows: [], world: null, front: 0, queue: [], kind: '', key: '', src: null });
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('tile failed: ' + url));
      img.src = url;
    });
  }

  function tileUrl(layer, q) {
    const c = { x: q.x, y: q.y, z: q.z, s: layer._getSubdomain(q), r: q.w.px > 256 ? '@2x' : '' };
    return L.Util.template(layer._url, Object.assign({}, layer.options, c));
  }

  // Paints img at px wide and multiplies it by tint, keeping its own transparency.
  function tinted(img, tint, px) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = px;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    if (tint) {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = tint;
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
    }
    return cv;
  }

  // One tile of the base map with its place names.
  function baseTile(q, style) {
    return Promise.all([
      loadImage(tileUrl(style.base, q)),
      style.labels ? loadImage(tileUrl(style.labels, q)).catch(() => null) : null,
    ]).then(([base, labels]) => {
      const cv = tinted(base, style.baseTint, q.w.px);
      if (labels) {
        const ctx = cv.getContext('2d');
        ctx.globalCompositeOperation = 'source-over';
        // The flat map's ramp is too faint on a sphere, which draws the names smaller.
        ctx.globalAlpha = Math.min(0.85, 0.7 + (q.z - 3) * 0.05);
        ctx.drawImage(tinted(labels, style.labelTint, q.w.px), 0, 0);
      }
      return cv;
    });
  }

  function paintTile(q, cv) {
    const gl = _gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, q.w.tex);
    const sx = (q.slot % q.w.tiles) * q.w.px;
    const sy = Math.floor(q.slot / q.w.tiles) * q.w.px;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, sx, sy, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    q.w.held[q.slot] = '+' + q.id;
    q.w.stale = true;
    uploadMask(q.w);
  }

  function pumpTiles(st) {
    while (st.busy < MAX_FETCH && st.queue.length) {
      const q = st.queue.shift();
      st.busy++;
      st.src
        .tile(q)
        .then((cv) => {
          if (q.key !== st.key || !wanted(q)) return;
          paintTile(q, cv);
          requestDraw();
        })
        .catch(() => {
          // Leave the slot unpainted: the coarser level shows through.
        })
        .finally(() => {
          st.busy--;
          pumpTiles(st);
        });
    }
  }

  // Tile level that matches the scale, as a fraction.
  function sharpness(pose) {
    return mapZoomOf(pose.gz, Math.min(75, Math.abs(pose.lat)));
  }

  function levelOf(pose) {
    return Math.max(3, Math.min(TILE_LEVEL_MAX, Math.round(sharpness(pose) + 0.2)));
  }

  // Centres a window on a pose at tile level z.
  function aimAt(w, z, pose, late) {
    const n = Math.pow(2, z);
    const tx = (GeoUtils.normLng(pose.lng) / 360 + 0.5) * n;
    const ty = (0.5 - mercator(Math.sin(pose.lat * RAD)) / TWO_PI) * n;
    const half = WINDOW_TILES / 2;
    const ox = n <= WINDOW_TILES ? 0 : Math.round(tx) - half;
    const oy = n <= WINDOW_TILES ? 0 : Math.max(0, Math.min(n - WINDOW_TILES, Math.round(ty) - half));
    if (w.z !== z || w.ox !== ox || w.oy !== oy) aimWindow(w, z, ox, oy, tx, ty, late);
  }

  // src: { kind, key, maxLevel, tile(q) → promise of a canvas }, or null while the layer is off.
  function updateStack(st, src) {
    if (!src) {
      dropStack(st);
      return;
    }
    if (!st.world) {
      const px = st.isBase && cam.dpr > 1 ? 2 * TILE_PX : TILE_PX;
      st.windows = [0, 1].map(() => makeWindow(st, WINDOW_TILES, px));
      st.world = makeWindow(st, Math.pow(2, st.worldLevel), TILE_PX);
    }
    const { kind, key } = st;
    Object.assign(st, { src, kind: src.kind, key: src.key });
    if (kind !== src.kind) {
      st.queue = [];
      [st.world, ...st.windows].forEach(clearWindow);
    } else if (key !== src.key) renewStack(st);

    // A change of view starts or ends on the flat map, which needs its own tile level at once. The
    // other window fills the edges of a screen wider than eight tiles, or holds a level half-way.
    if (_shift) {
      if (_shift.aimed) return;
      const map = [_shift.from, _shift.to].find((pose) => pose.flat === 1);
      if (!map) return;
      const z = Math.min(src.maxLevel, levelOf(map));
      if (_closing && st.windows[st.front].z !== z) st.front = 1 - st.front;
      aimAt(st.windows[st.front], z, map);
      const between = z > 6 ? Math.round((z + 3) / 2) : z - 1;
      if (!_closing && between > st.worldLevel) aimAt(st.windows[1 - st.front], between, map, 50);
    }

    // The coarse world comes last under the base map but first for a layer on it: some of those
    // servers draw only a few tiles a second.
    const mid = Math.pow(2, st.worldLevel - 1);
    if (st.world.z < 0) aimWindow(st.world, st.worldLevel, 0, 0, mid, mid, st.isBase ? 100 : -100);
    if (_shift) return;

    const z = Math.min(src.maxLevel, levelOf(cam));
    let w = st.windows[st.front];
    if (w.z !== z && w.z >= 0) {
      // A flight crosses several levels; only the one it lands on is worth fetching.
      if (_flight) return;
      st.front = 1 - st.front;
      w = st.windows[st.front];
    }
    aimAt(w, z, cam);
  }

  function updateTiles() {
    const style = _src.basemap();
    const tile = (q) => baseTile(q, style);
    updateStack(_tiles, { kind: style.key, key: style.key, maxLevel: TILE_LEVEL_MAX, tile });
    updateStack(_over, _src.overlayTiles());
    if (_shift) _shift.aimed = true;
  }

  // Whether the level in front has arrived, so the drawn map can take over from the flat one.
  function tilesReady() {
    return !_tiles.windows[_tiles.front].held.some((h) => h.startsWith('-'));
  }

  // ---- Line Sets ----

  // Appends arc a→b to `out`, split so no piece spans more than 2.5°. Returns the arc length.
  function pushArc(out, a, b, run) {
    const w = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
    if (!(w > 1e-9)) return 0;
    const n = Math.max(1, Math.ceil(w / (2.5 * RAD)));
    let p = a;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const k0 = Math.sin((1 - t) * w) / Math.sin(w);
      const k1 = Math.sin(t * w) / Math.sin(w);
      const q = i === n ? b : [k0 * a[0] + k1 * b[0], k0 * a[1] + k1 * b[1], k0 * a[2] + k1 * b[2]];
      out.push(p[0], p[1], p[2], q[0], q[1], q[2], run + ((i - 1) / n) * w, run + t * w);
      p = q;
    }
    return w;
  }

  function pushPath(out, dirs) {
    let run = 0;
    for (let i = 1; i < dirs.length; i++) run += pushArc(out, dirs[i - 1], dirs[i], run);
  }

  function makeLineSet() {
    const gl = _gl;
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    for (const [loc, size, off] of [
      [0, 3, 0],
      [1, 3, 12],
      [2, 2, 24],
    ]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 32, off);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);
    return { vao, buf, count: 0 };
  }

  function fillLineSet(set, data) {
    const gl = _gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, set.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
    set.count = data.length / 8;
    return set;
  }

  function drawLines(set, toEarth, style) {
    if (!set || !set.count || !(style.opacity > 0)) return;
    const gl = _gl;
    const at = useProgram('line');
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    setMatrix(at.uToView, mul(_view, toEarth));
    setFrame(at);
    const c = rgb(style.color);
    gl.uniform4f(at.uColor, c[0], c[1], c[2], style.opacity);
    gl.uniform1f(at.uWidth, style.weight);
    const dash = style.dash || [0, 0];
    gl.uniform2f(at.uDash, dash[0], dash[1]);
    gl.bindVertexArray(set.vao);
    setMatrix(at.uToGround, toEarth);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, set.count);
    gl.bindVertexArray(null);
  }

  // ---- Scene Data ----

  // Everything derived from the app state, rebuilt when the state changes and reused while only
  // the camera moves.
  const scene = {
    date: null,
    builtAt: 0,
    gst: 0,
    toEarth: IDENTITY, // J2000 → Earth-fixed
    dateToEarth: IDENTITY, // equator of date → Earth-fixed
    sky: null,
    dsos: null,
    asterisms: null,
    skyLines: {}, // 'iau' | 'cn' | 'bounds' → line set, built on first use
    starlight: null,
    pictures: {}, // aurora and cloud forecast: { picture, opacity, … } or null
    veils: null,
    ranges: [],
    shadow: null,
    grids: [],
    curves: [],
    curvesKey: null,
    tracks: [], // satellite ground tracks; spare line sets hold no segment
    trails: [], // ribbons of the open body trajectories
    footprints: [],
    stars: null,
    starCount: 0,
  };
  const _gridSets = {};

  function figureSet(kind, fc) {
    if (scene.skyLines[kind] || !fc) return scene.skyLines[kind];
    const data = [];
    for (const f of fc.features) {
      const g = f.geometry;
      if (kind !== 'bounds') {
        for (const line of g.coordinates) {
          pushPath(
            data,
            line.map(([ra, dec]) => dirOf(dec, ra))
          );
        }
        continue;
      }

      // Constellation borders follow parallels and hour circles: walk them in RA and Dec, never
      // along a great-circle arc. RA jumps by 360 at 12h, so each step MUST take the short way
      // round.
      for (const poly of g.type === 'Polygon' ? [g.coordinates] : g.coordinates) {
        for (const ring of poly) {
          const dirs = [];
          for (let i = 1; i < ring.length; i++) {
            const [r0, d0] = ring[i - 1];
            const [r1, d1] = ring[i];
            const dr = ((r1 - r0 + 540) % 360) - 180;
            const n = Math.max(1, Math.ceil(Math.max(Math.abs(dr) / 2, Math.abs(d1 - d0) / 4)));
            for (let k = 0; k < n; k++) dirs.push(dirOf(d0 + ((d1 - d0) * k) / n, r0 + (dr * k) / n));
          }
          const last = ring[ring.length - 1];
          dirs.push(dirOf(last[1], last[0]));
          pushPath(data, dirs);
        }
      }
    }
    scene.skyLines[kind] = fillLineSet(makeLineSet(), data);
    return scene.skyLines[kind];
  }

  // Twin-rail ruler around the great circle whose plane `basis` (row-major) carries to the parent
  // frame. Ticks: 15° minor, 45° major; half-heights in degrees.
  function rulerSet(key, basis, rail, minor, major) {
    if (_gridSets[key]) return _gridSets[key];
    const data = [];
    const at = (lon, lat) => apply(basis, dirOf(lat, lon));
    for (const lat of [rail, -rail]) {
      const dirs = [];
      for (let lon = 0; lon <= 360; lon += 2) dirs.push(at(lon, lat));
      pushPath(data, dirs);
    }
    for (let lon = 0; lon < 360; lon += 15) {
      const h = lon % 45 === 0 ? major : minor;
      pushPath(data, [at(lon, -h), at(lon, h)]);
    }
    _gridSets[key] = fillLineSet(makeLineSet(), data);
    return _gridSets[key];
  }

  // Basis whose third axis is the given pole: the great circle 90° from it is the XY plane.
  function basisFromPole([x, y, z]) {
    const h = Math.hypot(x, y) || 1e-9;
    const u = [-y / h, x / h, 0];
    const w = [y * u[2] - z * u[1], z * u[0] - x * u[2], x * u[1] - y * u[0]];
    return [u[0], w[0], x, u[1], w[1], y, u[2], w[2], z];
  }

  // Same obliquity constant as the flat ecliptic ruler, so both views agree.
  const COS_OBL = Math.cos(23.4393 * RAD);
  const SIN_OBL = Math.sin(23.4393 * RAD);
  const ECLIPTIC_BASIS = [1, 0, 0, 0, COS_OBL, -SIN_OBL, 0, SIN_OBL, COS_OBL];
  const GALACTIC_BASIS = basisFromPole(dirOf(27.12825, 192.85948));
  const CASING = '#181d23';

  // Pole of the Moon's instantaneous orbital plane, J2000.
  function lunarPole(date) {
    const r0 = Astronomy.GeoVector(Astronomy.Body.Moon, Astronomy.MakeTime(date), true);
    const r1 = Astronomy.GeoVector(Astronomy.Body.Moon, Astronomy.MakeTime(new Date(+date + 60000)), true);
    const n = [r0.y * r1.z - r0.z * r1.y, r0.z * r1.x - r0.x * r1.z, r0.x * r1.y - r0.y * r1.x];
    const len = Math.hypot(n[0], n[1], n[2]);
    return [n[0] / len, n[1] / len, n[2] / len];
  }

  function circleSet(key, basis) {
    const dirs = [];
    for (let lon = 0; lon <= 360; lon += 2) dirs.push(apply(basis, dirOf(0, lon)));
    const data = [];
    pushPath(data, dirs);
    _gridSets[key] = _gridSets[key] || makeLineSet();
    return fillLineSet(_gridSets[key], data);
  }

  function buildGrids(date) {
    const on = _src.grids();
    const grids = [];
    const add = (id, color, weight, dash, basis, toEarth, set) =>
      grids.push({ id, color, weight, dash, basis, toEarth, set });
    if (on.equator) {
      add('equator', '#7682a0', 0.9, null, IDENTITY, IDENTITY, rulerSet('equator', IDENTITY, 0.45, 0.9, 1.6));
    }
    if (on.galactic) {
      const set = _gridSets.galactic || circleSet('galactic', GALACTIC_BASIS);
      add('galactic_equator', '#b09cc4', 1.1, [6, 4], GALACTIC_BASIS, scene.toEarth, set);
    }
    if (on.lunarPath) {
      const basis = basisFromPole(lunarPole(date));
      add('lunar_path', '#9fb4c4', 1.1, [6, 4], basis, scene.toEarth, circleSet('lunar', basis));
    }
    if (on.ecliptic) {
      const set = rulerSet('ecliptic', ECLIPTIC_BASIS, 0.4, 0.9, 2.0);
      add('ecliptic', '#c9a86a', 1, null, ECLIPTIC_BASIS, scene.dateToEarth, set);
    }
    return grids;
  }

  function parseDash(text) {
    if (!text) return null;
    const p = String(text).replace(',', ' ').split(' ').filter(Boolean).map(Number);
    return [p[0], p.length > 1 ? p[1] : p[0]];
  }

  // Contact curves of the selected eclipse, one line set per stroke style.
  function buildCurves() {
    const event = typeof Eclipse !== 'undefined' ? Eclipse.selected() : null;
    const key = event
      ? [event._kind, event.date, event.p1, event.contactCurves ? 1 : 0, I18n.dictVersion(), Display.lineFactor()].join(
          '|'
        )
      : '';
    if (key === scene.curvesKey) return;
    scene.curvesKey = key;
    for (const c of scene.curves) {
      _gl.deleteBuffer(c.set.buf);
      _gl.deleteVertexArray(c.set.vao);
    }
    scene.curves = [];
    dropMarks('curve:');
    if (!event) return;

    const byStyle = new Map();
    const seen = new Set();
    for (const layer of Eclipse.detachedCurves(event)) {
      if (layer instanceof L.Polyline) {
        const o = layer.options;
        if (!(o.opacity > 0)) continue; // invisible hover casing
        const id = [o.color, o.weight, o.opacity, o.dashArray].join('|');
        if (!byStyle.has(id)) byStyle.set(id, { o, data: [] });
        pushPath(
          byStyle.get(id).data,
          layer.getLatLngs().map((p) => dirOf(p.lat, p.lng))
        );
      } else if (layer instanceof L.Marker) addIconMark('curve:', layer, seen, 40);
    }
    for (const { o, data } of byStyle.values()) {
      scene.curves.push({
        set: fillLineSet(makeLineSet(), data),
        style: { color: o.color, weight: o.weight, opacity: o.opacity, dash: parseDash(o.dashArray) },
      });
    }
  }

  // Ground tracks, footprints and markers of the satellites, built apart from the rest of the scene
  // so that hovering one restyles it without a full rebuild.
  function buildSatellites() {
    const list = typeof Sat !== 'undefined' ? Sat.globeShapes(scene.date, _hotSat) : [];
    scene.footprints = list.map((s) => s.footprint).filter(Boolean);

    const runs = list.flatMap((s) => s.track);
    while (scene.tracks.length < runs.length) scene.tracks.push({ set: makeLineSet(), style: null });
    scene.tracks.forEach((slot, i) => {
      const data = [];
      if (runs[i]) {
        pushPath(
          data,
          runs[i].pts.map(([lat, lng]) => dirOf(lat, lng))
        );
        slot.style = runs[i].style;
      }
      if (data.length || slot.set.count) fillLineSet(slot.set, data);
    });

    refreshMarks('sat:', () => {
      for (const s of list) {
        const id = 'sat:' + s.id;
        const body = { sat: s.id, lat: s.lat, lng: s.lng, zKey: -1, label: s.label, onClick: s.onClick };
        setMark(id, { dir: dirOf(s.lat, s.lng), html: s.html, z: 1001, reach: 9, body });
        _marks.get(id).el.firstElementChild.classList.toggle('sat-hover', s.hot);
      }
    });
  }

  // Ribbons and dated ticks of the open body trajectories. A tick stays where its date has no room.
  function buildTrails() {
    const list = typeof BodyTrajectory !== 'undefined' ? BodyTrajectory.globeShapes() : [];
    while (scene.trails.length < list.length) scene.trails.push({ set: makeLineSet(), color: null });
    scene.trails.forEach((slot, i) => {
      const data = [];
      if (list[i]) {
        pushPath(
          data,
          list[i].band.map((p) => dirOf(p.lat, p.lng))
        );
        slot.color = list[i].color;
      }
      if (data.length || slot.set.count) fillLineSet(slot.set, data);
    });

    refreshMarks('trail:', () => {
      for (const s of list) {
        for (const t of s.ticks) {
          setMark('trail:' + s.id + ':' + t.t, {
            dir: dirOf(t.lat, t.lng),
            tangent: dirOf(t.next.lat, t.next.lng),
            html: '<div class="btraj-marker">' + t.html + '</div>',
            prio: 90,
            drop: TRAIL_DATE_DROP,
            z: 3,
            onClick: t.onClick,
          });
        }
      }
    });
  }

  // Fundamental-plane axes at the elements' hour angle: BesselRT.geoToFundamental written as dot
  // products with the ground direction.
  function buildShadow(date) {
    const live = typeof Eclipse !== 'undefined' ? Eclipse.liveShadow(date) : null;
    if (!live) return null;
    const b = live.b;
    const sm = Math.sin(b.mu_rad);
    const cm = Math.cos(b.mu_rad);
    const sd = Math.sin(b.d_rad);
    const cd = Math.cos(b.d_rad);
    return {
      b,
      hatch: live.mode === 'fill',
      xi: [sm, cm, 0],
      eta: [-sd * cm, sd * sm, cd],
      zeta: [cd * cm, -cd * sm, sd],
    };
  }

  // ---- Stars ----

  const STAR_FLOATS = 15;
  const _starPaint = new WeakMap(); // sky entry → its paint at one zoom scale
  let _starArray = new Float32Array(0);

  function paintOf(entry, scale) {
    let paint = _starPaint.get(entry);
    if (paint && paint.scale === scale) return paint;
    const s = entry.star;
    const cr = Lum.coreRadiusEx(entry._lnB, scale);
    const glow = Lum.glowRadius(entry._lnB, scale);
    const glowR = glow > 0 ? (entry.visualR + glow) * scale : 0;
    paint = {
      scale,
      dir: dirOf(s.dec, s.ra),
      radii: [cr.r, glowR, (entry._glareR || 0) * scale, Lum.spikeRadius(entry._lnB) * scale],
      core: rgb(Lum.coreColor(entry._tint, s.mag, scale)),
      tint: rgb(entry._glowTint || entry._tint),
      op: Lum.coreOpacity(entry._lnB) * cr.alphaK,
    };
    _starPaint.set(entry, paint);
    return paint;
  }

  function makeStarBuffer() {
    const gl = _gl;
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    let off = 0;
    [3, 4, 3, 3, 2].forEach((size, loc) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STAR_FLOATS * 4, off);
      off += size * 4;
    });
    gl.bindVertexArray(null);
    return { vao, buf, scale: 1 };
  }

  // Quantised so an easing zoom does not recompute every star colour on each frame.
  function starScale() {
    return Lum.zoomScale(Math.round(Math.max(3, mapZoomOf(cam.gz, cam.lat)) * 4) / 4);
  }

  function buildStars() {
    if (!scene.stars) scene.stars = makeStarBuffer();
    scene.starCount = 0;
    const sky = scene.sky;
    if (!sky || sky.mode === 'off' || !Number.isFinite(sky.cutoff)) return;

    const scale = starScale();
    scene.stars.scale = scale;
    const edge = Lum.params.magEdge;

    // The hidden map holds the faint stars of its own zoom until it follows the globe. Cut them
    // here, or they crowd into a bright patch when seen from further out.
    const zoom = Math.max(3, mapZoomOf(cam.gz, cam.lat));
    const own = _map.getZoom();
    const cutoff = Math.min(sky.cutoff, sky.cutoffAt(zoom < own - 0.6 ? zoom : own));
    let n = 0;
    sky.eachStar((entry) => {
      const fade = 1 - Lum.smoothstep(cutoff - edge, cutoff, entry.star.mag);
      const adapt = entry._adaptAf != null ? entry._adaptAf : 1;
      if (fade <= 0 || adapt < 0.02) return;
      if ((n + 1) * STAR_FLOATS > _starArray.length) {
        const grown = new Float32Array(Math.max(8192 * STAR_FLOATS, _starArray.length * 2));
        grown.set(_starArray);
        _starArray = grown;
      }
      const paint = paintOf(entry, scale);
      const o = n * STAR_FLOATS;
      _starArray.set(paint.dir, o);
      _starArray.set(paint.radii, o + 3);
      _starArray.set(paint.core, o + 7);
      _starArray.set(paint.tint, o + 10);
      _starArray[o + 13] = paint.op * fade * adapt;
      _starArray[o + 14] = adapt;
      n++;
    });
    scene.starCount = n;
    const gl = _gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, scene.stars.buf);
    gl.bufferData(gl.ARRAY_BUFFER, _starArray.subarray(0, n * STAR_FLOATS), gl.DYNAMIC_DRAW);
  }

  function starlightTexture(canvas) {
    const gl = _gl;
    if (scene.starlight && scene.starlight.from === canvas) return scene.starlight.tex;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    scene.starlight = { from: canvas, tex };
    return tex;
  }

  // ---- DOM Marks ----
  // A mark is an absolutely placed element tied to a ground direction. `prio` orders the greedy
  // collision pass (lower wins); null opts out of it.
  const _marks = new Map();
  const MARK_DEFAULTS = {
    prio: null,
    dx: 0,
    z: 0,
    left: false, // text starts at the point instead of being centred on it
    night: false, // hidden under the daylight veil
    tangent: null, // second direction the text is turned towards
    onClick: null,
    body: null,
    reach: 0,
    drop: 0, // the dated label hangs this far below a tick that shows with or without it
    inSky: false, // stands in the sky behind the globe, off the ground
  };

  function setMark(id, spec) {
    let m = _marks.get(id);
    if (!m) {
      const el = document.createElement('div');
      el.className = 'globe-mark';
      (spec.inSky ? _skyBodies : _overlay).appendChild(el);
      m = { el, html: null, w: 0, h: 0, shown: null, at: null };
      _marks.set(id, m);
    }
    if (m.html !== spec.html) {
      m.el.innerHTML = spec.html;
      m.w = 0;
      m.nameW = 0;
    }
    Object.assign(m, MARK_DEFAULTS, spec, { seen: true });
    m.el.style.zIndex = String(m.z);
  }

  function dropMarks(prefix, onlyUnseen) {
    for (const [id, m] of _marks) {
      if (!id.startsWith(prefix) || (onlyUnseen && m.seen)) continue;
      m.el.remove();
      _marks.delete(id);
    }
  }

  // Runs fill() and removes the marks under prefix that it did not set again.
  function refreshMarks(prefix, fill) {
    for (const [id, m] of _marks) if (id.startsWith(prefix)) m.seen = false;
    fill();
    dropMarks(prefix, true);
  }

  // Copies a Leaflet divIcon marker onto the globe once, whatever its world copy.
  function addIconMark(prefix, marker, seen, prio) {
    const icon = marker.options.icon;
    const at = marker.getLatLng();
    if (!icon || !icon.options.html) return;
    const id = prefix + at.lat.toFixed(3) + ',' + GeoUtils.normLng(at.lng).toFixed(3) + icon.options.className;
    if (seen.has(id)) return;
    seen.add(id);
    setMark(id, {
      dir: dirOf(at.lat, at.lng),
      html: '<div class="globe-centred ' + icon.options.className + '">' + icon.options.html + '</div>',
      prio,
      z: 4,
    });
  }

  function markSky() {
    const sky = scene.sky;
    if (!sky || sky.mode === 'off') return;

    // While the globe opens, the names are already those of the zoom it opens at.
    const pose = _shift && !_closing ? _shift.to : cam;
    const zoom = Math.max(3, mapZoomOf(pose.gz, pose.lat));
    Sky.globeLabels(Math.round(zoom)).forEach((l, i) => {
      const star = l.kind === 'star';
      setMark('sky:' + l.id, {
        dir: apply(scene.toEarth, dirOf(l.dec, l.ra)),
        html:
          '<div class="' + (star ? 'globe-left ' : 'globe-centred ') + l.cls + '"><span>' + l.text + '</span></div>',
        prio: 100 + i,
        dx: l.gap,
        left: star,
        night: true,
        z: 2,
        onClick: star ? null : (latlng) => Sky.showConstellationPopup(sky.mode, l.key, latlng),
      });
    });
  }

  function markGrids() {
    const put = (g, toEarth, id, lat, lon, cls, text, prio) => {
      const spot = (at) => ({ dir: apply(toEarth, dirOf(at, lon)), tangent: apply(toEarth, dirOf(at, lon + 1)) });
      setMark('grid:' + id, {
        ...spot(lat),
        across: spot(-lat),
        html: '<div class="globe-centred globe-line-label' + cls + '" style="color:' + g.color + '">' + text + '</div>',
        prio,
        z: 3,
      });
    };
    for (const g of scene.grids) {
      const toEarth = mul(g.toEarth, g.basis);
      const name = I18n.t('overlay.' + g.id);
      for (const lon of [22.5, 112.5, 202.5, 292.5]) put(g, toEarth, g.id + lon, 2.6, lon, '', name, 60);
      if (g.id !== 'ecliptic') continue;
      for (let k = 0; k < 24; k += 3) {
        // Only zh and ja name the terms between equinox and solstice; I18n.t would fall back to
        // zh-Hans in the other locales.
        const named = k % 6 === 0 || I18n.isZhOrJa();
        const text = (named ? I18n.t('solar_term.' + k) + ' ' : '') + k * 15 + '°';
        put(g, toEarth, 'term' + k, 4, k * 15, ' globe-term', text, 70);
      }
    }
  }

  // A body has two marks, never both in view: an engraved icon at its sub-point, and the glowing
  // body in the sky behind the globe.
  function markBodies() {
    for (const [id, d] of _src.bodies()) {
      if (d.group && !d.group._map) continue;
      const art = _src.bodyArt(id, scene.date, d.lat);
      const at = { dir: dirOf(d.lat, d.lng), z: 1000 - Math.min(900, Math.round(d.zKey * 20)), body: d };
      const reach = art ? (art.icon.width || art.icon.size) / 2 : Math.max(d.hitR || 0, d.core ? d.core.r : 0, 6);
      setMark('body:' + id, Object.assign({ html: groundBodyHtml(d, art, reach), reach }, at));
      if (!art) continue;
      const sky = skyBodyHtml(id, art.sky);
      setMark('body:sky-' + id, Object.assign({ html: sky.html, reach: sky.reach, inSky: true }, at));
    }
  }

  // Comets, asteroids and shower radiants with their own module's symbol, name and actions. The
  // lower the order, the sooner a name claims its room and a click its symbol.
  function markSmallBodies() {
    const sources = [
      [typeof Comet !== 'undefined' ? Comet : null, 40],
      [typeof Asteroids !== 'undefined' ? Asteroids : null, 41],
      [typeof Meteor !== 'undefined' ? Meteor : null, 42],
    ];
    for (const [source, order] of sources) {
      if (source) for (const s of source.globeShapes(scene.date)) markSmallBody(s, order);
    }
  }

  function markSmallBody(s, order) {
    const dir = dirOf(s.lat, s.lng);
    const place = 'position:absolute;left:' + -s.anchor[0] + 'px;top:' + -s.anchor[1] + 'px';
    const symbol = '<div style="' + place + '">' + s.symbol + '</div>';
    const body = {
      lat: s.lat,
      lng: s.lng,
      zKey: order,
      onClick: (ev) => s.onClick(ev.latlng),
      onContextMenu: s.onContextMenu,
    };
    setMark('small:' + s.id, { dir, html: symbol, z: 100 - order, reach: s.reach, body });
    if (s.label) {
      const html = '<div class="globe-left ' + s.labelClass + '"><span>' + s.label + '</span></div>';

      // Clear of the symbol's own box, which the collision pass has taken already.
      const dx = Math.max(s.gap, Math.max(9, s.reach) + 2);
      setMark('small:name-' + s.id, { dir, html, prio: order + 40, dx, left: true, night: true, z: 3 });
    }

    // A comet or asteroid is a body in space, so over the far side it glows behind the globe.
    if (!s.glow) return;
    const halo = bodyHalo(s.color, s.mag);
    const name = s.label
      ? '<div class="' + s.labelClass + ' globe-body-name" style="--gap:' + s.gap + 'px">' + s.label + '</div>'
      : '';
    const html = roundDiv(halo.glowR, 'background:' + halo.css) + symbol + name;
    setMark('small:sky-' + s.id, { dir, html, z: 100 - order, reach: s.reach, body, inSky: true });
  }

  function buildMarks() {
    refreshMarks('sky:', markSky);
    refreshMarks('grid:', markGrids);
    refreshMarks('body:', markBodies);
    refreshMarks('small:', markSmallBodies);
    refreshMarks('dso:', markDSOs);
    refreshMarks('aster:', markAsterisms);
    refreshMarks('live:', () => {
      const seen = new Set();
      if (scene.shadow) for (const m of Eclipse.liveShadowMarkers()) addIconMark('live:', m, seen, 50);
    });
  }

  function centredDiv(w, h, css, inner) {
    const box = 'width:' + w + 'px;height:' + h + 'px;left:' + -w / 2 + 'px;top:' + -h / 2 + 'px;';
    return '<div style="position:absolute;' + box + css + '">' + (inner || '') + '</div>';
  }

  const roundDiv = (r, css) => centredDiv(2 * r, 2 * r, 'border-radius:50%;' + css);
  const diskDiv = (disk) => centredDiv(disk.width || disk.size, disk.height || disk.size, '', disk.html);
  const nameDiv = (x, name) =>
    '<div class="body-symbol-label globe-body-name" style="--gap:' + x.toFixed(1) + 'px">' + name + '</div>';

  function groundBodyHtml(d, art, reach) {
    let html = '';
    if (art) {
      html += diskDiv(art.icon);
    } else {
      if (d.core) html += roundDiv(d.core.r, 'opacity:' + d.core.alpha.toFixed(3) + ';background:' + d.core.color);
      if (d.disk) html += diskDiv(d.disk);
    }
    return d.label ? html + nameDiv(reach + 4, d.label) : html;
  }

  // Sizes in the sky do not follow the zoom, just as the star field does not.
  const SKY_SUN_R = 15;
  const SKY_SUN_GLOW_R = 120;
  const SKY_MOON_GLOW_R = 52;
  const SKY_SUN_GLOW =
    'radial-gradient(circle closest-side,rgba(255,240,208,.9) 12%,rgba(255,228,178,.5) 17%,rgba(255,216,158,.27) 26%,' +
    'rgba(250,200,136,.13) 42%,rgba(240,184,120,.045) 66%,rgba(240,184,120,0) 100%)';
  const SKY_SUN_DISC = 'radial-gradient(circle closest-side,#fff 0%,#fffdf6 78%,rgba(255,246,224,0) 100%)';

  function skyBodyHtml(id, look) {
    if (id === 'sun') {
      const glow = roundDiv(SKY_SUN_GLOW_R, 'background:' + SKY_SUN_GLOW);
      return { html: glow + roundDiv(SKY_SUN_R * 1.2, 'background:' + SKY_SUN_DISC), reach: SKY_SUN_R };
    }
    if (look.disk) {
      // Moonlight follows the phase: full strength at magnitude -12.7, faint near new moon.
      const a = 0.12 + 0.4 * Lum.smoothstep(4, 12.7, -look.mag);
      const stop = (k, at) => ',rgba(206,218,232,' + (a * k).toFixed(3) + ') ' + at + '%';
      const glow =
        'radial-gradient(circle closest-side' + stop(1, 28) + stop(0.42, 44) + stop(0.12, 68) + stop(0, 100) + ')';
      return { html: roundDiv(SKY_MOON_GLOW_R, 'background:' + glow) + diskDiv(look.disk), reach: look.disk.size / 2 };
    }

    const tint = Lum.BODY_COLORS[id.charAt(0).toUpperCase() + id.slice(1)].disk;
    const { css, core, glowR } = bodyHalo(tint, look.mag);
    const name = nameDiv(core * 2.3 + 5, look.name);
    return { html: roundDiv(glowR, 'background:' + css) + name, reach: Math.max(6, core * 2) };
  }

  // White core in a halo of the body colour, both growing with brightness. The floor keeps Uranus
  // and Neptune visible among the stars.
  function bodyHalo(tint, mag) {
    const power = Lum.smoothstep(-8, 5, -mag);
    const core = 1.6 + 2.6 * power;
    const glowR = 9 + 23 * power;
    const at = (r) => ' ' + ((100 * r) / glowR).toFixed(0) + '%';
    const css =
      'radial-gradient(circle closest-side,#fff 0%,#fff' +
      at(core * 0.7) +
      (',' + Lum._rgba(tint, 0.75) + at(core * 1.35)) +
      (',' + Lum._rgba(tint, 0.3) + at(core * 2.3)) +
      (',' + Lum._rgba(tint, 0.09) + at(core * 4)) +
      (',' + Lum._rgba(tint, 0) + ' 100%)');
    return { css, core, glowR };
  }

  const TRAIL_DATE_DROP = 9; // px from a trajectory tick to the top of its date, as in the stylesheet

  function measure(m) {
    if (m.w) return;
    m.el.style.display = '';
    m.shown = true;
    const box = (m.drop && m.el.querySelector('.btraj-time')) || m.el.firstElementChild;
    m.w = box.offsetWidth;
    m.h = box.offsetHeight;
  }

  // A body over the far side of the Earth is drawn in the sky behind the globe, whose canvas covers
  // it; null once its whole glow is out of sight. It fades in while the horizon draws in.
  function placeInSky(m) {
    const v = apply(_view, m.dir);
    if (v[2] >= 0) return null;
    const p = GlobeBackdrop.place(cam, v);
    const hidden = cam.limb - Math.hypot(p.x - cam.cx, p.y - cam.cy);
    const alpha = 1 - Lum.smoothstep(0.3, 0.75, cam.flat);
    return alpha > 0 && hidden < SKY_SUN_GLOW_R ? { x: p.x, y: p.y, z: v[2], alpha, hidden } : null;
  }

  // Where the sky behind the globe shows the body at this ground point, or null.
  function skyBodyAt(latlng) {
    const d = dirOf(latlng.lat, latlng.lng);
    for (const m of _marks.values()) {
      if (m.inSky && m.at && m.dir[0] * d[0] + m.dir[1] * d[1] + m.dir[2] * d[2] > 0.9999) return m.at;
    }
    return null;
  }

  function placeSkyMark(m) {
    const p = placeInSky(m);
    const pad = SKY_SUN_GLOW_R;
    const ok = !!p && p.x > -pad && p.x < cam.W + pad && p.y > -pad && p.y < cam.H + pad;
    if (m.shown !== ok) {
      m.el.style.display = ok ? '' : 'none';
      m.shown = ok;
    }

    // Only a body whose centre is clear of the globe answers the pointer.
    m.at = ok && p.hidden < 0 ? p : null;
    m.sky = ok ? p : null;
    if (!ok) return;
    m.el.style.transform = 'translate3d(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px,0)';
    m.el.style.opacity = p.alpha.toFixed(2);
  }

  // ---- Body Names ----

  const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  const symbolBox = (p, r) => [p.x - r, p.y - r, p.x + r, p.y + r];
  const offWindow = (b) => b[0] < 0 || b[1] < 0 || b[2] > cam.W || b[3] > cam.H;

  // Writes a body's name on the first side of its symbol that is free and uncut: right, left, below,
  // above. A body on screen with no free side inside the window goes without its name.
  function placeName(m, p, r, own, taken, isCut) {
    const name = m.el.querySelector('.globe-body-name');
    if (!name) return;
    if (!m.nameW) {
      m.nameW = name.offsetWidth;
      m.nameH = name.offsetHeight;
    }
    const w = m.nameW;
    const h = m.nameH;
    const gap = parseFloat(name.style.getPropertyValue('--gap')) || r;
    // Below and above, a name slides inward rather than run past the side of the window.
    const x = p.x >= 0 && p.x <= cam.W ? Lum.clamp(0, cam.W - w, p.x - w / 2) : p.x - w / 2;
    const corners = [
      [p.x + gap, p.y - 9],
      [p.x - gap - w, p.y - 9],
      [x, p.y + r],
      [x, p.y - r - h],
    ];
    const free = corners
      .map(([x, y]) => [x, y, x + w, y + h])
      .filter((box) => !taken.some((t) => t !== own && overlaps(box, t)));
    const onWindow = p.x >= 0 && p.x <= cam.W && p.y >= 0 && p.y <= cam.H;
    const box = free.find((b) => !isCut(b)) || free.find((b) => !offWindow(b)) || (onWindow ? undefined : free[0]);
    name.style.visibility = box ? '' : 'hidden';
    if (!box) return;
    name.style.left = (box[0] - p.x).toFixed(1) + 'px';
    name.style.top = (box[1] - p.y).toFixed(1) + 'px';
    taken.push(box);
  }

  // Names the bodies standing on the ground, the one drawn on top first.
  function nameGroundBodies(list, taken) {
    const named = [];
    for (const m of list) {
      if (!m.body || m.inSky) continue;
      const p = projectDir(m.dir);
      if (p.z <= 0 || p.shown <= 0 || offWindow(symbolBox(p, -40))) continue;
      const r = Math.max(9, m.reach);
      const own = symbolBox(p, r);

      // A symbol without a name, such as the Sun's disc, still keeps other names off itself.
      taken.push(own);
      if (!m.el.querySelector('.globe-body-name')) continue;
      m.el.style.display = '';
      m.shown = true;
      named.push({ m, p, r, own });
    }
    named.sort((a, b) => b.m.z - a.m.z);
    for (const n of named) placeName(n.m, n.p, n.r, n.own, taken, offWindow);
  }

  // The sky behind the globe has its own room: a name there also stays clear of the globe.
  function nameSkyBodies(list) {
    const shown = list.filter((m) => m.inSky && m.sky).sort((a, b) => b.z - a.z);
    const own = shown.map((m) => symbolBox(m.sky, m.reach));
    const taken = own.slice();
    const isCut = (b) => {
      const x = Lum.clamp(b[0], b[2], cam.cx);
      const y = Lum.clamp(b[1], b[3], cam.cy);
      return offWindow(b) || Math.hypot(x - cam.cx, y - cam.cy) < cam.R;
    };
    shown.forEach((m, i) => placeName(m, m.sky, m.reach, own[i], taken, isCut));
  }

  // Screen angle in degrees of a name written along a line, turned so that it reads upright.
  function slantOf(spot, p) {
    if (!spot.tangent) return 0;
    const q = projectDir(spot.tangent);
    const a = Math.atan2(q.y - p.y, q.x - p.x) * DEG;
    return a > 90 ? a - 180 : a < -90 ? a + 180 : a;
  }

  // Upright boxes covering the w × h name centred at (x, y): one if it is level, else a row of
  // near-square pieces along the slant.
  function nameBoxes(x, y, w, h, slant) {
    const n = slant ? Math.max(1, Math.round(w / h)) : 1;
    const c = Math.cos(slant * RAD);
    const s = Math.sin(slant * RAD);
    const hx = ((w / n) * c + h * Math.abs(s)) / 2 + 2;
    const hy = ((w / n) * Math.abs(s) + h * c) / 2 + 1;
    return Array.from({ length: n }, (_, i) => {
      const along = ((i + 0.5) / n - 0.5) * w;
      const px = x + along * c;
      const py = y + along * s;
      return [px - hx, py - hy, px + hx, py + hy];
    });
  }

  // Returns the test for a direction standing in the daylight the veil whitens.
  function daylight() {
    const day = scene.veils && scene.veils.day;
    if (!day) return () => false;
    const sun = dirOf(day.lat, day.lng);
    const min = Math.sin(day.bands[0].alt * RAD);
    return (dir) => dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2] >= min;
  }

  function placeMarks() {
    const taken = [];
    const isFree = (b) => !taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1]);
    const kept = typeof Observer !== 'undefined' ? Observer.footprint() : null;
    if (kept) taken.push([kept.x, kept.y, kept.x + kept.w, kept.y + kept.h]);
    const isDay = daylight();
    const order = (m) => (m.prio == null ? -1 : m.prio);
    const list = Array.from(_marks.values()).sort((a, b) => order(a) - order(b));

    // Names are hidden while the ground flattens, or they would collide anew on every frame.
    const settled = Math.max(1 - Lum.smoothstep(0, 0.15, cam.flat), Lum.smoothstep(0.9, 1, cam.flat));
    const icons = list.filter((m) => m.body && !m.inSky).map((m) => ({ m, p: projectDir(m.dir) }));
    nameGroundBodies(list, taken);
    for (const m of list) {
      if (m.inSky) {
        placeSkyMark(m);
        continue;
      }
      let p = projectDir(m.dir);
      let slant = 0;
      const text = m.prio != null && !m.drop;
      let ok = text ? settled > 0 && p.z > LABEL_MIN_DEPTH : p.z > 0 && p.shown > 0;
      ok = ok && p.x > -80 && p.x < cam.W + 80 && p.y > -40 && p.y < cam.H + 40;

      // Deep-sky names wash out under the daylight veil, as on the flat map.
      if (ok && m.night) ok = !isDay(m.dir);
      if (m.drop && ok) {
        measure(m);
        slant = slantOf(m, p);
        const off = m.drop + m.h / 2;
        const x = p.x - off * Math.sin(slant * RAD);
        const boxes = nameBoxes(x, p.y + off * Math.cos(slant * RAD), m.w, m.h, slant);
        const free = settled > 0 && p.z > LABEL_MIN_DEPTH && boxes.every(isFree);
        if (free) taken.push(...boxes);
        m.el.firstElementChild.classList.toggle('label-occluded', !free);
      }
      if (ok && text) {
        measure(m);

        // A name along a line crosses to the other side of it when this side is taken.
        for (const spot of m.across ? [m, m.across] : [m]) {
          const at = projectDir(spot.dir);

          // A name written beside its symbol changes sides where the window edge would cut it.
          const flip = m.left && at.x + m.dx + m.w > cam.W && at.x - m.dx - m.w >= 0;
          m.tx = m.left ? (flip ? -m.dx - m.w : m.dx) : 0;
          const x = m.left ? at.x + m.tx + m.w / 2 : at.x;
          slant = slantOf(spot, at);
          const boxes = nameBoxes(x, at.y, m.w, m.h, slant);
          ok = at.z > LABEL_MIN_DEPTH && boxes.every(isFree);
          if (!ok) continue;
          p = at;
          taken.push(...boxes);
          m.box = [x - m.w / 2 - 2, at.y - m.h / 2 - 1, x + m.w / 2 + 2, at.y + m.h / 2 + 1];
          break;
        }
      } else if (ok && m.body && !m.el.querySelector('.globe-body-name')) {
        const r = Math.max(9, m.reach);
        const wide = m.body.label ? 48 : 0;

        // The name moves to the left when another body's icon would cover it on the right.
        const covered = (side) =>
          icons.some((o) => {
            if (o.m === m || o.p.z <= 0 || Math.abs(o.p.y - p.y) > o.m.reach + 8) return false;
            const x = (o.p.x - p.x) * side;
            return x + o.m.reach > r && x - o.m.reach < r + wide;
          });
        const left = wide > 0 && covered(1) && !covered(-1);
        m.el.classList.toggle('is-named-left', left);
        taken.push([p.x - r - (left ? wide : 0), p.y - r, p.x + r + (left ? 0 : wide), p.y + r]);
      }
      if (m.shown !== ok) {
        m.el.style.display = ok ? '' : 'none';
        m.shown = ok;
      }
      m.at = ok ? p : null;
      if (!ok) continue;
      let tf =
        'translate3d(' + (p.x + (m.left ? (text ? m.tx : m.dx) : 0)).toFixed(1) + 'px,' + p.y.toFixed(1) + 'px,0)';
      if (m.tangent) tf += ' rotate(' + slant.toFixed(1) + 'deg)';
      m.el.style.transform = tf;
      m.alpha = text ? settled * Lum.smoothstep(LABEL_MIN_DEPTH, 0.4, p.z) : p.shown;
      m.el.style.opacity = m.alpha.toFixed(2);
    }
    nameSkyBodies(list);
  }

  // Container boxes of the names now shown, with their opacity; compass rays dim under them.
  function labelBoxes() {
    const out = [];
    for (const m of _marks.values()) {
      if (!m.shown || !m.box || m.prio == null) continue;
      const [x, y, right, bottom] = m.box;
      out.push({ x, y, w: right - x, h: bottom - y, opacity: m.alpha });
    }
    return out;
  }

  // Radius in CSS px of the body drawn at a container point, or 0.
  function bodyReachAt(x, y) {
    let r = 0;
    for (const m of _marks.values()) {
      if (m.body && !m.inSky && m.at && Math.hypot(m.at.x - x, m.at.y - y) < 8) r = Math.max(r, m.reach);
    }
    return r;
  }

  // The flat map's own pin and compass panes move into the globe while it is on, so every glyph,
  // hover ray and menu is the same object in both views.
  const LINE_PANE = 'observer-greatcircle';
  const INSTRUMENT_PANES = [
    'observer-pin',
    'observer-compass',
    'observer-compass-lines',
    'observer-compass-cardinals',
    'observer-compass-planet',
    'observer-compass-moon',
    'observer-compass-sun',
    'observer-compass-fx',
    'observer-card',
  ];

  function lendPanes(toGlobe) {
    for (const name of [LINE_PANE, ...INSTRUMENT_PANES]) {
      const pane = _map.getPane(name);
      if (!pane) continue;
      const host = name === LINE_PANE ? _lineHost : _instruments;
      (toGlobe ? host : _map.getPane('mapPane')).appendChild(pane);
    }
    if (typeof Observer !== 'undefined') Observer.refresh();
  }

  function placeInstruments() {
    if (typeof Observer === 'undefined') return;
    Observer.follow();
    const obs = window.currentObserverLatLng;
    const { z: depth, shown } = obs ? project(obs.lat, obs.lng) : { z: 0, shown: 0 };
    _instruments.classList.toggle('is-behind', depth <= 0);
    _instruments.style.opacity = (shown * Lum.smoothstep(0, 0.12, depth)).toFixed(2);

    // Rim letters fade out when the plate is seen nearly edge-on; the ring and traces stay.
    _instruments.style.setProperty('--lettering', Lum.smoothstep(0.3, 0.5, depth).toFixed(2));
  }

  // ---- Deep-Sky Symbols ----

  // The flat map's glyphs on a canvas of their own, placed and sized by the globe's projection.
  // What was drawn last is kept for the pointer.
  let _figureHits = [];
  const _dsoDirs = new WeakMap(); // object → J2000 direction
  const DSO_REACH = 12;
  const DSO_DAY_ALPHA = 0.4; // what the daylight veil leaves of a symbol on the flat map

  function drawDSOs(ctx) {
    const src = scene.dsos;
    if (!src) return;
    const isDay = daylight();

    // Dark outline keeps pale glyphs readable over bright tiles.
    ctx.shadowColor = 'rgba(0,0,0,0.9)';
    ctx.shadowBlur = 2;
    ctx.lineWidth = 1.3;
    for (const d of src.list) {
      let j2000 = _dsoDirs.get(d);
      if (!j2000) _dsoDirs.set(d, (j2000 = dirOf(d.dec, d.ra * 15)));
      const dir = apply(scene.toEarth, j2000);
      const p = projectDir(dir);
      if (p.z <= 0 || p.shown <= 0 || p.x < -40 || p.x > cam.W + 40 || p.y < -40 || p.y > cam.H + 40) continue;

      // A point a small step north gives both the true size on screen and the way north lies.
      const step = d.size > DsoRender.SCALE_MIN_ARCMIN ? d.size / 120 : 0.2;
      const north = projectDir(apply(scene.toEarth, dirOf(d.dec + step, d.ra * 15)));
      const opts = src.drawOpts(d, Math.hypot(north.x - p.x, north.y - p.y));
      if (DsoRender.isGalaxy(d.type)) opts.rotDeg += Math.atan2(north.y - p.y, north.x - p.x) * DEG + 90;

      const tint = DsoRender.color(d.type);
      const alpha = p.shown * Lum.smoothstep(0, 0.12, p.z) * (isDay(dir) ? DSO_DAY_ALPHA : 1);
      src.drawGlyph(ctx, d.type, p.x, p.y, opts, Lum._rgba(tint, alpha));
      _figureHits.push({ dso: d, x: p.x, y: p.y, r: Math.max(opts.r, 7) });
      const name = _marks.get('dso:' + d.id);
      if (name) name.dx = opts.r + DsoRender.LABEL_GAP;
    }
    ctx.shadowBlur = 0;
  }

  // ---- Asterisms ----

  // As on the flat map, a figure is drawn only while a pointer rests on it or after a tap.
  const ASTER_STEPS = 24; // samples along one segment
  const _asterOn = new Map(); // id → time revealed
  let _asterHits = []; // the figures that fit the view, as screen geometry
  let _asterHover = null;

  function drawAsterisms(ctx) {
    _asterHits = [];
    const src = scene.asterisms;
    if (!src) return;
    const near = mapZoomOf(cam.gz, cam.lat) > 5;
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--asterism').trim();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const a of src.list) {
      const dirs = a.stars.map((s) => apply(scene.toEarth, dirOf(s.dec, s.ra)));
      const verts = dirs.map((dir, i) => ({ ...projectDir(dir), ring: a.stars[i].ring }));

      // Close up, a figure counts only when the whole of it is on screen and large enough.
      const xs = verts.map((v) => v.x);
      const ys = verts.map((v) => v.y);
      const left = Math.min(...xs);
      const right = Math.max(...xs);
      const top = Math.min(...ys);
      const bottom = Math.max(...ys);
      const whole =
        verts.every((v) => v.z > 0) &&
        left >= 0 &&
        top >= 0 &&
        right <= cam.W &&
        bottom <= cam.H &&
        Math.hypot(right - left, bottom - top) >= src.minSpanPx;
      const fits = !near || whole;
      const label = _marks.get('aster:' + a.id);
      if (label) label.el.firstElementChild.classList.toggle('reveal', fits && _asterOn.has(a.id));
      if (!fits) {
        _asterOn.delete(a.id);
        continue;
      }

      const paths = a.segments.map(([i, j]) => {
        const pts = [];
        for (let k = 0; k <= ASTER_STEPS; k++) {
          const t = k / ASTER_STEPS;
          const d = [0, 1, 2].map((n) => dirs[i][n] * (1 - t) + dirs[j][n] * t);
          const len = Math.hypot(...d) || 1;
          pts.push(projectDir([d[0] / len, d[1] / len, d[2] / len]));
        }
        return pts;
      });
      _asterHits.push({ id: a.id, paths, verts });
      if (!_asterOn.has(a.id)) continue;

      ctx.lineWidth = 1.5;
      ctx.globalAlpha = 0.9;
      ctx.setLineDash([10, 7]);
      ctx.beginPath();
      for (const pts of paths) {
        pts.forEach((p, k) => {
          if (p.z <= 0) return;
          if (k && pts[k - 1].z > 0) ctx.lineTo(p.x, p.y);
          else ctx.moveTo(p.x, p.y);
        });
      }
      ctx.stroke();

      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([]);
      for (const v of verts) {
        if (v.z <= 0) continue;
        ctx.beginPath();
        ctx.arc(v.x, v.y, v.ring, 0, 2 * Math.PI);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  // Distance from a point to the segment between two projected samples.
  function segmentDistance(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  }

  function asterismAt(p) {
    const onLine = (pts) =>
      pts.some(
        (q, k) => k && q.z > 0 && pts[k - 1].z > 0 && segmentDistance(p, pts[k - 1], q) <= HitWidths.ASTERISM / 2
      );
    const hit = _asterHits.find(
      (a) =>
        a.verts.some((v) => v.z > 0 && Math.hypot(v.x - p.x, v.y - p.y) <= HitWidths.VERTEX) || a.paths.some(onLine)
    );
    return hit ? hit.id : null;
  }

  function revealAsterism(id, on) {
    if (on) _asterOn.set(id, Date.now());
    else _asterOn.delete(id);
    requestDraw();
  }

  function hoverAsterism(id) {
    if (id === _asterHover) return;
    if (_asterHover) revealAsterism(_asterHover, false);
    if (id) revealAsterism(id, true);
    _asterHover = id;
  }

  // A tap also sends a pointer move just before it, so only a tap well after the reveal hides it.
  function tapAsterism(p) {
    const id = asterismAt(p);
    if (id) revealAsterism(id, !_asterOn.has(id) || Date.now() - _asterOn.get(id) <= 600);
  }

  function markAsterisms() {
    const src = scene.asterisms;
    if (!src) return;
    for (const a of src.list) {
      setMark('aster:' + a.id, {
        dir: apply(scene.toEarth, dirOf(a.centre.dec, a.centre.ra)),
        html: '<div class="aster-label">' + a.text + '</div>',
        night: true,
        z: 2,
      });
    }
  }

  function drawFigures() {
    const w = Math.round(cam.W * cam.dpr);
    const h = Math.round(cam.H * cam.dpr);
    if (_figures.width !== w || _figures.height !== h) {
      _figures.width = w;
      _figures.height = h;
    }
    const ctx = _figures.getContext('2d');
    ctx.setTransform(cam.dpr, 0, 0, cam.dpr, 0, 0);
    ctx.clearRect(0, 0, cam.W, cam.H);
    _figureHits = [];
    drawDSOs(ctx);
    drawAsterisms(ctx);
  }

  // Nearest-to-the-catalogue-top object under a container point: ties go to the brightest.
  function dsoAt(p) {
    let best = null;
    for (const hit of _figureHits) {
      if (Math.hypot(hit.x - p.x, hit.y - p.y) > hit.r + DSO_REACH) continue;
      if (!best || hit.dso.mag < best.dso.mag) best = hit;
    }
    return best;
  }

  function dsoEvent(hit, p, e) {
    const g = unproject(hit.x, hit.y) || unproject(p.x, p.y);
    return g && mapEvent(p, e, g.lat, g.lng);
  }

  function markDSOs() {
    const src = scene.dsos;
    if (!src) return;
    for (const d of src.list) {
      if (d.mag != null && d.mag > src.labelMagMax) continue;
      setMark('dso:' + d.id, {
        dir: apply(scene.toEarth, dirOf(d.dec, d.ra * 15)),
        html: '<div class="globe-left dso-label"><span>' + src.label(d) + '</span></div>',
        prio: 83 + (d.mag == null ? 20 : d.mag) / 100,
        dx: DsoRender.GLYPH_R + DsoRender.LABEL_GAP,
        left: true,
        night: true,
        z: 2,
      });
    }
  }

  // ---- Frame ----

  function rebuildScene() {
    const date = TimeState.current;
    const frame = GeoUtils.skyFrame(date);
    const gst = Astronomy.SiderealTime(Astronomy.MakeTime(date)) * 15;
    scene.date = date;
    scene.dateToEarth = dateToEarth(gst);
    scene.toEarth = mul(scene.dateToEarth, j2000ToDate(frame));
    scene.gst = gst - frame.raShift;
    scene.sky = typeof Sky !== 'undefined' ? Sky.globeSource() : null;
    scene.dsos = typeof Sky !== 'undefined' ? Sky.globeDSOs() : null;
    scene.asterisms = typeof Asterism !== 'undefined' ? Asterism.globeFigures() : null;
    scene.pictures = _src.overlayPictures();
    scene.veils = _src.veils(date);
    scene.ranges = _src.ranges(date).slice(0, MAX_BODY_RANGES);
    scene.shadow = buildShadow(date);
    scene.grids = buildGrids(date);
    buildCurves();
    buildStars();
    buildSatellites();
    buildTrails();
    buildMarks();
  }

  const vec4Of = (list, fn, pad) => [0, 1, 2, 3].map((i) => (list && list[i] ? fn(list[i]) : pad));
  const sinAlt = (b) => Math.sin(b.alt * RAD);

  function drawPass(name, setUniforms) {
    const at = useProgram(name);
    setFrame(at);
    setInverse(at.uToEarth, _view);
    setUniforms(at);
    _gl.drawArrays(_gl.TRIANGLES, 0, 3);
  }

  function bindTexture(unit, at, tex) {
    _gl.activeTexture(_gl.TEXTURE0 + unit);
    _gl.bindTexture(_gl.TEXTURE_2D, tex);
    _gl.uniform1i(at, unit);
  }

  // Hands the three windows of a stack to a shader that reads tiles, on texture units 0 to 5.
  function bindStack(at, st) {
    const gl = _gl;
    [
      [st.windows[st.front], 'A'],
      [st.windows[1 - st.front], 'B'],
      [st.world, 'C'],
    ].forEach(([w, id], i) => {
      bindTexture(i * 2, at['uTile' + id], w ? w.tex : null);
      bindTexture(i * 2 + 1, at['uMask' + id], w ? w.mask : null);
      if (w) gl.uniform4f(at['uWin' + id], w.ox, w.oy, w.z < 0 ? 0 : Math.pow(2, w.z), w.tiles);
    });

    // Fade a window much finer than the scale, or it shrinks to a patch in the middle on zooming
    // out.
    const shown = (w) => (w ? 1 - Lum.smoothstep(1, 2.2, w.z - sharpness(cam)) : 0);
    gl.uniform2f(at.uWinShown, shown(st.windows[st.front]), shown(st.windows[1 - st.front]));
  }

  function refreshMips(st) {
    const gl = _gl;
    for (const w of st.world ? [st.world, ...st.windows] : []) {
      if (!w.stale) continue;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, w.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      w.stale = false;
    }
  }

  function drawGround() {
    const gl = _gl;
    refreshMips(_tiles);
    const light = scene.sky && scene.sky.mode !== 'off' ? scene.sky.starlight : null;
    const starlight = light ? starlightTexture(light.tex) : null;
    const day = scene.veils.day;
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    drawPass('ground', (at) => {
      bindStack(at, _tiles);
      bindTexture(6, at.uStarlight, starlight);
      gl.uniform1f(at.uStarlightAlpha, light ? light.alpha : 0);
      gl.uniform1f(at.uStarlightGst, scene.gst * RAD);
      gl.uniform3fv(at.uRim, rgb('#b39468'));
      gl.uniform3fv(at.uSunDir, day ? dirOf(day.lat, day.lng) : [0, 0, 1]);
      gl.uniform3fv(at.uBrightenTint, rgb(day ? day.brighten[0].color : '#ffffff'));
      gl.uniform4fv(at.uBrightenSin, vec4Of(day && day.brighten, sinAlt, 2));
      gl.uniform4fv(
        at.uBrightenAlpha,
        vec4Of(day && day.brighten, (b) => b.alpha, 0)
      );
    });
  }

  // Texture of a latitude-longitude picture, uploaded again when a new one replaces it.
  const _pictures = {};

  function pictureTexture(id, picture) {
    const held = _pictures[id];
    if (held && held.from === picture) return held.tex;
    const gl = _gl;
    if (held) gl.deleteTexture(held.tex);
    delete _pictures[id];
    if (!picture) return null;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    _pictures[id] = { from: picture, tex };
    return tex;
  }

  function drawOverlays() {
    const gl = _gl;
    const { aurora, forecast } = scene.pictures;
    const auroraTex = pictureTexture('aurora', aurora && aurora.picture);
    const forecastTex = pictureTexture('forecast', forecast && forecast.picture);
    if (!_over.src && !aurora && !forecast) return;
    refreshMips(_over);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    drawPass('overlay', (at) => {
      bindStack(at, _over);
      gl.uniform1f(at.uTileAlpha, _over.src ? _over.src.opacity : 0);
      gl.uniform1i(at.uTilesOnTop, _over.src && _over.src.onTop ? 1 : 0);
      gl.uniform1i(at.uSoftEdge, _over.src && _over.src.softEdge ? 1 : 0);
      bindTexture(6, at.uAurora, auroraTex);
      gl.uniform1f(at.uAuroraAlpha, aurora ? aurora.opacity : 0);
      bindTexture(7, at.uForecast, forecastTex);
      gl.uniform1f(at.uForecastAlpha, forecast ? forecast.opacity : 0);
      const { west, east, south, north } = forecast || { west: 0, east: 360, south: -90, north: 90 };
      gl.uniform4f(at.uForecastBox, west / 360, (east - west) / 360, (90 - north) / 360, (north - south) / 360);
    });
  }

  function drawSky() {
    const sky = scene.sky;
    if (!sky || sky.mode === 'off') return;
    const gl = _gl;
    const zoom = mapZoomOf(cam.gz, cam.lat);
    if (!sky.suppressed && (sky.mode === 'iau' || sky.mode === 'cn')) {
      if (sky.mode === 'iau') {
        drawLines(figureSet('bounds', sky.bounds), scene.toEarth, {
          color: '#9aa0b8',
          weight: 1.2,
          opacity: 0.7 * Lum.smoothstep(2.9, 4.2, zoom),
          dash: [1.5, 3.5],
        });
      }
      const set = figureSet(sky.mode, sky.lines);
      const op = 0.5 + 0.5 * Lum.smoothstep(3, 6, zoom);
      drawLines(set, scene.toEarth, { color: '#0e1014', weight: 2.2, opacity: 0.6 * op });
      drawLines(set, scene.toEarth, { color: '#dad6ca', weight: 1.1, opacity: 0.8 * op });
    }
    if (!scene.starCount) return;
    const at = useProgram('star');

    // Screen, as the flat star pane blends. Star quads are opaque, so they must not touch the
    // canvas alpha, or their corners would cover the backdrop beyond the limb.
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ZERO, gl.ONE);
    setMatrix(at.uToView, mul(_view, scene.toEarth));
    setFrame(at);
    gl.uniform1f(at.uSpikeWidth, Math.max(1, scene.stars.scale * 0.6));
    gl.uniform1f(at.uSpikeAlpha, Lum.params.spikeAlpha);
    gl.uniform1f(at.uGlarePeak, Lum.params.glareAlphaPeak);
    gl.bindVertexArray(scene.stars.vao);
    setMatrix(at.uToGround, scene.toEarth);
    gl.drawArrays(gl.POINTS, 0, scene.starCount);
    gl.bindVertexArray(null);
  }

  function drawVeils() {
    const { day, moon } = scene.veils;
    const ranges = scene.ranges.concat(scene.footprints).slice(0, MAX_RANGES);
    if (!day && !moon && !ranges.length) return;
    const gl = _gl;
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    drawPass('veil', (at) => {
      for (const [v, id] of [
        [day, 'Day'],
        [moon, 'Moon'],
      ]) {
        gl.uniform3fv(at['u' + id + 'Dir'], v ? dirOf(v.lat, v.lng) : [0, 0, 1]);
        gl.uniform3fv(at['u' + id + 'Tint'], rgb(v ? v.bands[0].color : '#ffffff'));
        gl.uniform4fv(at['u' + id + 'Sin'], vec4Of(v && v.bands, sinAlt, 2));
        gl.uniform4fv(
          at['u' + id + 'Alpha'],
          vec4Of(v && v.bands, (b) => b.alpha, 0)
        );
      }
      gl.uniform1i(at.uRangeCount, ranges.length);
      if (!ranges.length) return;
      gl.uniform4fv(
        at.uRangeDir,
        ranges.flatMap((r) => [...dirOf(r.lat, r.lng), Math.sin(r.alt * RAD)])
      );
      gl.uniform4fv(
        at.uRangeFill,
        ranges.flatMap((r) => [...rgb(r.color), r.fill])
      );
      gl.uniform2fv(
        at.uRangeLine,
        ranges.flatMap((r) => [r.weight, r.opacity])
      );
    });
  }

  function drawShadow() {
    const s = scene.shadow;
    if (!s) return;
    const gl = _gl;
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    drawPass('shadow', (at) => {
      gl.uniform3fv(at.uXi, s.xi);
      gl.uniform3fv(at.uEta, s.eta);
      gl.uniform3fv(at.uZeta, s.zeta);
      gl.uniform4f(at.uAxis, s.b.x, s.b.y, s.b.l1, s.b.l2);
      gl.uniform2f(at.uTanF, s.b.tan_f1, s.b.tan_f2);
      gl.uniform1f(at.uHatch, s.hatch ? 1 : 0);
    });
  }

  function requestDraw(dataChanged) {
    if (dataChanged) _dataDirty = true;
    if (!_on || _lost || _raf != null) return;
    _raf = requestAnimationFrame(frame);
  }

  function frame(now) {
    _raf = null;
    if (!_on) return;
    try {
      if (!programsBuilt()) {
        requestDraw();
        return;
      }
    } catch (err) {
      console.error('[globe]', err.message);
      finishHide();
      markUnavailable();
      return;
    }
    updateCamera();
    const moving = stepMotion(now);
    if (!_on) return; // the flat map has just taken over

    const w = Math.round(cam.W * cam.dpr);
    const h = Math.round(cam.H * cam.dpr);
    if (_canvas.width !== w || _canvas.height !== h) {
      _canvas.width = w;
      _canvas.height = h;
    }
    anchorRoot();
    showCover();
    if (_dataDirty && mayRebuild(now)) {
      _dataDirty = false;
      rebuildScene();
      scene.builtAt = now;
    } else if (_shift && starScale() !== scene.stars.scale) buildStars();
    updateTiles();
    const fading = GlobeBackdrop.draw(cam, _view, scene.toEarth);
    _gl.viewport(0, 0, w, h);
    _gl.clear(_gl.COLOR_BUFFER_BIT);
    drawGround();
    drawOverlays();
    drawSky();
    drawVeils();
    for (const g of scene.grids) {
      drawLines(g.set, g.toEarth, { color: CASING, weight: g.weight + 1.8, opacity: 0.85, dash: g.dash });
      drawLines(g.set, g.toEarth, { color: g.color, weight: g.weight, opacity: g.dash ? 0.6 : 0.9, dash: g.dash });
    }
    drawShadow();
    for (const c of scene.curves) drawLines(c.set, IDENTITY, c.style);
    for (const t of scene.tracks) if (t.set.count) drawLines(t.set, IDENTITY, t.style);
    for (const t of scene.trails) {
      if (!t.set.count) continue;
      drawLines(t.set, IDENTITY, { color: t.color, weight: 13, opacity: 0.09 });
      drawLines(t.set, IDENTITY, { color: t.color, weight: 1.2, opacity: 0.7 });
    }
    drawFigures();
    placeMarks();
    placeInstruments();
    refreshPopups();
    if (moving || fading) requestDraw();
  }

  // A rebuild costs a few frames, so during a change of view the sky stands still, or moves in
  // steps while time is running fast.
  function mayRebuild(now) {
    if (!_shift || !_shift.t) return true;
    return now - scene.builtAt > SHIFT_REBUILD_MS && Math.abs(TimeState.current - scene.date) > 4000;
  }

  // The sky shows only once the horizon is in the window, or it would darken the maps while they
  // fade into each other. The flat map paints during a closing but not while the globe is on.
  function showCover() {
    const sky = cam.limb < Math.hypot(cam.W, cam.H) ? _cover : 0;
    _canvas.style.opacity = _figures.style.opacity = _cover.toFixed(3);
    _overlay.style.opacity = _skyBodies.style.opacity = _cover.toFixed(3);
    _backdrop.style.opacity = sky.toFixed(3);
    _map.getContainer().classList.toggle('globe-on', _cover === 1 && !_closing);
  }

  // ---- Flat-Map Coupling ----

  // The globe's pane rides inside the map pane, below popups; undo that pane's pan offset.
  function anchorRoot() {
    const p = L.DomUtil.getPosition(_map._mapPane) || { x: 0, y: 0 };
    _root.style.width = cam.W + 'px';
    _root.style.height = cam.H + 'px';
    _root.style.transform = 'translate3d(' + -p.x + 'px,' + -p.y + 'px,0)';
  }

  function nearestMapZoom() {
    return Math.max(_map.getMinZoom(), Math.round(mapZoomOf(cam.gz, cam.lat)));
  }

  function moveMap(lat, lng, zoom) {
    // Of the world copies inside the map's bounds, take the one nearest their middle: a view whose
    // edge crosses the bounds would be pushed back to another longitude.
    const mid = _map.options.maxBounds ? L.latLngBounds(_map.options.maxBounds).getCenter().lng : 0;
    _syncing = true;
    _map.setView([Math.max(-MAP_LAT_MAX, Math.min(MAP_LAT_MAX, lat)), mid + GeoUtils.normLng(lng - mid)], zoom, {
      animate: false,
    });
    _syncing = false;
    _syncedZoom = _map.getZoom();
  }

  // The hidden map still decides star magnitudes, tile stars, body sizes and the permalink, so it
  // follows the globe once a movement ends.
  function scheduleSync(delay = SYNC_DELAY_MS) {
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(syncMap, delay);
  }

  function syncMap() {
    if (!_on || _closing) return;
    if (_shift || _flight || _spin || _zoomGoal || _drag || _pinch) {
      scheduleSync();
      return;
    }
    const zoom = landingZoom(cam.gz);
    if (zoom != null) {
      land(zoom, cam.cx, cam.cy);
      return;
    }
    moveMap(cam.lat, cam.lng, nearestMapZoom());
    requestDraw(true);
  }

  // Search, eclipse selection and links move the flat map: the globe turns with it, and hands over
  // to it at close zooms.
  function onMapMove() {
    if (!_on || _syncing) return;
    const c = _map.getCenter();
    const z = _map.getZoom();
    if (_shift) {
      Object.assign(_shift.to, { lat: c.lat, lng: cam.lng + GeoUtils.normLng(c.lng - cam.lng) });
      if (_closing) _shift.to.gz = z + secZoom(c.lat);
      return;
    }
    if (z !== _syncedZoom && z > MAP_FROM - 0.5) {
      _dived = true;
      flatten(LAND_MS);
      return;
    }
    _flight = _spin = _zoomGoal = null;
    cam.lat = c.lat;
    cam.lng = GeoUtils.normLng(c.lng);
    if (z !== _syncedZoom) {
      _entryZoom = null;
      if (z > _map.getMinZoom()) cam.gz = clampZoom(z + secZoom(c.lat));
    }
    requestDraw(true);
  }

  // Runs fn while the map projects points through the globe, so Leaflet places its own popups and
  // tooltips on the sphere.
  function withGlobeProjection(fn) {
    const toContainer = (ll) => {
      const at = L.latLng(ll);
      const p = skyBodyAt(at) || project(at.lat, at.lng);
      return L.point(p.x, p.y);
    };
    _map.latLngToContainerPoint = toContainer;
    _map.latLngToLayerPoint = (ll) => _map.containerPointToLayerPoint(toContainer(ll));
    try {
      return fn();
    } finally {
      delete _map.latLngToContainerPoint;
      delete _map.latLngToLayerPoint;
    }
  }

  for (const proto of [L.Popup.prototype, L.Tooltip.prototype]) {
    const place = proto._updatePosition;
    proto._updatePosition = function () {
      if (!_on || this._map !== _map || !this._latlng) return place.call(this);
      withGlobeProjection(() => place.call(this));
      if (this._container) {
        const seen = skyBodyAt(this._latlng) || project(this._latlng.lat, this._latlng.lng).z > 0;
        this._container.style.visibility = seen ? '' : 'hidden';
      }
    };
  }

  const panForPopup = L.Popup.prototype._adjustPan;
  L.Popup.prototype._adjustPan = function () {
    if (_on && this._map === _map) return;
    panForPopup.apply(this, arguments);
  };

  function refreshPopups() {
    const popup = _map._popup;
    if (popup && popup.isOpen()) popup._updatePosition();
    if (_tip && _map.hasLayer(_tip)) _tip._updatePosition();
  }

  // ---- Interaction ----

  let _drag = null;
  let _pinch = null;
  const _pointers = new Map();
  let _tip = null;
  let _hoverId = null;
  let _hotSat = null; // satellite under the pointer

  function localPoint(e) {
    const r = _root.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function zoomTo(gz, x, y) {
    const zoom = landingZoom(gz);
    if (zoom != null) {
      land(zoom, x, y);
      return;
    }
    _entryZoom = null;
    _flight = _spin = null;
    _zoomGoal = { gz: clampZoom(gz), x, y, anchor: unproject(x, y), t: performance.now() };
    requestDraw();
  }

  function zoomBy(delta, x, y) {
    zoomTo((_zoomGoal ? _zoomGoal.gz : cam.gz) + delta, x == null ? cam.cx : x, y == null ? cam.cy : y);
  }

  function pinchShape() {
    const [a, b] = Array.from(_pointers.values());
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  function onPointerDown(e) {
    if (_shift || (e.pointerType === 'mouse' && e.button !== 0)) return;

    // Capturing at once would take the click away from a compass target; a drag that starts on one
    // is captured when it moves.
    const onCompass = e.currentTarget !== _canvas;
    if (!onCompass) _canvas.setPointerCapture(e.pointerId);
    const p = localPoint(e);
    _pointers.set(e.pointerId, p);
    _flight = _spin = _zoomGoal = null;
    if (_pointers.size === 2) {
      const s = pinchShape();
      _pinch = { span: s.span, gz: cam.gz, grab: unproject(s.x, s.y) };
      _drag = null;
      return;
    }
    _drag = {
      grab: unproject(p.x, p.y),
      start: p,
      last: p,
      t: performance.now(),
      vx: 0,
      vy: 0,
      moved: false,
      onCompass,
    };
  }

  function onPointerMove(e) {
    const p = localPoint(e);
    if (!_pointers.has(e.pointerId)) {
      if (e.pointerType === 'mouse' && !_shift) hover(e.currentTarget === _canvas ? p : null);
      return;
    }
    _pointers.set(e.pointerId, p);
    if (_pinch && _pointers.size === 2) {
      const s = pinchShape();
      _entryZoom = null;
      cam.gz = clampZoom(_pinch.gz + Math.log2(s.span / _pinch.span));
      updateCamera();
      if (_pinch.grab) pinPoint(_pinch.grab, s.x, s.y);
      requestDraw();
      return;
    }
    if (!_drag) return;
    if (!_drag.moved && Math.hypot(p.x - _drag.start.x, p.y - _drag.start.y) < 4) return;
    if (!_drag.moved) {
      hover(null);
      if (_drag.onCompass) _canvas.setPointerCapture(e.pointerId);
    }
    _drag.moved = true;
    if (_drag.onCompass) getSelection().removeAllRanges(); // its names can be selected, but not by turning the globe
    const now = performance.now();
    const dt = Math.max(1, now - _drag.t);
    const dx = p.x - _drag.last.x;
    const dy = p.y - _drag.last.y;
    _drag.vx = 0.7 * _drag.vx + (0.3 * dx) / dt;
    _drag.vy = 0.7 * _drag.vy + (0.3 * dy) / dt;
    _drag.t = now;
    _drag.last = p;

    // Keep the grabbed ground point under the cursor; off the disc or past a pole, just turn.
    if (!_drag.grab || !pinPoint(_drag.grab, p.x, p.y)) {
      turnBy(dx, dy);
      _drag.grab = null;
    }
    requestDraw();
  }

  function onPointerUp(e) {
    if (!_pointers.delete(e.pointerId)) return;
    if (_pinch) {
      if (!_pointers.size) _pinch = null;
      _drag = null;
      scheduleSync();
      return;
    }
    const d = _drag;
    _drag = null;
    if (!d) return;
    if (!d.moved) {
      if (e.type === 'pointerup' && !d.onCompass && !Sheet.dismiss()) click(localPoint(e), e);
      return;
    }
    const still = performance.now() - d.t > 60;
    if (!still && !reducedMotion() && Math.hypot(d.vx, d.vy) > 0.05) {
      _spin = { vx: d.vx, vy: d.vy, t: performance.now() };
    }
    scheduleSync();
    requestDraw();
  }

  // Drawn body under the point; the closest to Earth wins, as on the flat map.
  function bodyAt(p) {
    let best = null;
    for (const m of _marks.values()) {
      if (!m.body || !m.at) continue;
      if (Math.hypot(m.at.x - p.x, m.at.y - p.y) > m.reach + 10) continue;
      if (!best || m.body.zKey < best.body.zKey) best = m;
    }
    return best;
  }

  // Scale the hit radius with the globe: at a fixed 12px the stars would cover most of a small disc
  // and leave no ground to set the pin on.
  function starAt(p) {
    const sky = scene.sky;
    if (!sky || sky.mode === 'off') return null;
    const reach = Math.max(5, Math.min(12, cam.R * 0.024));
    const toView = mul(_view, scene.toEarth);
    let best = null;
    sky.eachStar((entry) => {
      const mag = entry.star.mag;
      if (mag > sky.clickCutoff || (best && best.star.mag <= mag)) return;
      const paint = _starPaint.get(entry);
      if (!paint) return;
      const v = apply(toView, paint.dir);
      if (v[2] > 0 && Math.hypot(cam.cx + cam.R * v[0] - p.x, cam.cy - cam.R * v[1] - p.y) < reach) best = entry;
    });
    return best;
  }

  function mapEvent(p, e, lat, lng) {
    return { latlng: L.latLng(lat, lng), containerPoint: L.point(p.x, p.y), originalEvent: e };
  }

  function starEvent(entry, p, e) {
    const s = GeoUtils.subStellarPoint(entry.star.ra, entry.star.dec, scene.date);
    return mapEvent(p, e, s.lat, s.lng);
  }

  function click(p, e) {
    if (typeof Observer !== 'undefined' && Observer.clickPin(p)) return;
    tapAsterism(p);
    const hit = bodyAt(p);
    if (hit && hit.body.onClick) {
      hit.body.onClick(mapEvent(p, e, hit.body.lat, hit.body.lng));
      return;
    }
    const star = starAt(p);
    if (star) {
      scene.sky.onStarClick(star, starEvent(star, p, e));
      return;
    }
    const dso = dsoAt(p);
    if (dso && scene.dsos) {
      scene.dsos.onClick(dso.dso, dsoEvent(dso, p, e));
      return;
    }
    const g = unproject(p.x, p.y);
    if (!g || (typeof Observer !== 'undefined' && Observer.isLocked())) return;
    _map.closePopup();
    if (window.enterLocationMode) window.enterLocationMode(g.lat, g.lng);
    if (typeof Sidebar !== 'undefined') Sidebar.show(g.lat, g.lng);
    requestDraw(true);
  }

  // As on the flat map, a double click sets the pin down, locks it and opens the compass. The globe
  // then turns that place to the viewer, where the compass is undistorted.
  function onDoubleClick(e) {
    const p = localPoint(e);
    const g = unproject(p.x, p.y);
    if (_shift || !g || bodyAt(p) || starAt(p) || typeof Observer === 'undefined') return;
    Observer.place(g.lat, g.lng);
    Observer.lockAndShowCompass();
    if (typeof Sidebar !== 'undefined') Sidebar.show(g.lat, g.lng);
    flyTo({ lat: g.lat, lng: g.lng });
  }

  function onContextMenu(e) {
    e.preventDefault();
    if (_shift) return;
    const p = localPoint(e);
    if (typeof Observer !== 'undefined' && Observer.menuAt(L.point(p.x, p.y))) return;
    const hit = bodyAt(p);
    if (hit && hit.body.onContextMenu) {
      hit.body.onContextMenu(mapEvent(p, e, hit.body.lat, hit.body.lng));
      return;
    }
    const star = starAt(p);
    if (star) {
      scene.sky.onStarContextMenu(star, starEvent(star, p, e));
      return;
    }
    const dso = dsoAt(p);
    if (dso && scene.dsos) scene.dsos.onContextMenu(dso.dso, dsoEvent(dso, p, e));
  }

  function hover(p) {
    const m = p ? bodyAt(p) : null;
    const text = m ? m.body.tooltipText || null : null;
    const aster = p ? asterismAt(p) : null;
    hoverAsterism(aster);
    _canvas.style.cursor = m || aster || (p && (starAt(p) || dsoAt(p))) ? 'pointer' : '';
    const sat = (m && m.body.sat) || null;
    if (sat !== _hotSat) {
      _hotSat = sat;
      buildSatellites();
      requestDraw();
    }
    if (text === _hoverId) return;
    _hoverId = text;
    if (!text) {
      if (_tip) _map.closeTooltip(_tip);
      return;
    }
    if (!_tip) _tip = L.tooltip({ direction: 'top', offset: [0, -10], opacity: 0.92, className: 'celestial-tooltip' });
    _tip.setLatLng([m.body.lat, m.body.lng]).setContent(text);
    _map.openTooltip(_tip);
  }

  function onWheel(e) {
    e.preventDefault();
    const p = localPoint(e);
    const unit = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 300 : 1;
    const step = Math.max(-1, Math.min(1, (-e.deltaY * unit) / 260));
    if (_shift) Object.assign(_shift, { more: _shift.more + step, at: p });
    else zoomBy(step, p.x, p.y);
  }

  // ---- Keyboard ----

  const KEY_TURN_MS = 250; // the length of Leaflet's own keyboard pan
  const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

  // Leaflet's keys with Leaflet's steps, while the map itself has the focus. Left to Leaflet they
  // would move the hidden flat map, which cannot reach the poles or zoom out as far as the globe.
  function onKeyDown(e) {
    if (!_on || _closing || e.target !== _map.getContainer() || e.altKey || e.ctrlKey || e.metaKey) return;
    const arrow = ARROWS[e.key];
    const zoom = e.key === '+' || e.key === '=' ? 1 : e.key === '-' || e.key === '_' ? -1 : 0;
    if (!arrow && !zoom) return;
    e.preventDefault();
    e.stopPropagation(); // Leaflet listens on the document
    if (_shift) return;
    const times = e.shiftKey ? 3 : 1;
    if (zoom) {
      zoomBy(zoom * times * _map.options.zoomDelta);
      return;
    }

    // A repeated key adds to the turn still under way.
    const from = _flight ? _flight.to : cam;
    const turn = ((times * _map.options.keyboardPanDelta) / cam.R) * DEG;
    flyTo(
      {
        lat: Math.max(-90, Math.min(90, from.lat + arrow[1] * turn)),
        lng: GeoUtils.normLng(from.lng + (arrow[0] * turn) / Math.max(0.25, Math.cos(from.lat * RAD))),
      },
      KEY_TURN_MS
    );
  }

  // Leaflet and the flat canvases listen for these on the map container.
  const SWALLOWED = [
    'mousedown',
    'mousemove',
    'mouseover',
    'mouseout',
    'touchstart',
    'touchmove',
    'dblclick',
    'contextmenu',
    'wheel',
  ];

  // Without this the browser takes the end of a turn for a fling of the page and swallows the next
  // tap, wherever it lands.
  function onTouchMove(e) {
    if (e.cancelable && (_pinch || (_drag && _drag.moved))) e.preventDefault();
  }

  function wirePointer(el) {
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('touchmove', onTouchMove, { passive: false });
  }

  function wireCanvas() {
    wirePointer(_canvas);
    _canvas.addEventListener('pointerleave', () => hover(null));
    L.DomEvent.on(_canvas, 'dblclick', onDoubleClick); // also covers a double tap
    _canvas.addEventListener('webglcontextlost', onContextLost);
    _canvas.addEventListener('webglcontextrestored', onContextRestored);
  }

  function wireEvents() {
    wireCanvas();
    wirePointer(_instruments);
    _root.addEventListener('contextmenu', onContextMenu);
    _root.addEventListener('wheel', onWheel, { passive: false });
    _overlay.addEventListener('click', (e) => {
      const el = e.target.closest('.globe-mark');
      for (const m of _marks.values()) {
        if (m.el !== el || !m.onClick || !m.at) continue;
        const g = unproject(m.at.x, m.at.y);
        if (g) m.onClick(L.latLng(g.lat, g.lng));
        return;
      }
    });
    _map.getContainer().addEventListener('keydown', onKeyDown);
    L.DomEvent.disableClickPropagation(_root);
    for (const type of SWALLOWED) _root.addEventListener(type, (e) => e.stopPropagation());

    // The zoom buttons stop at the flat map's minimum, which is too close for a whole globe.
    const zoomBar = _map.getContainer().querySelector('.leaflet-control-zoom');
    if (!zoomBar) return;
    zoomBar.addEventListener(
      'click',
      (e) => {
        if (!_on) return;
        e.preventDefault();
        e.stopPropagation();
        if (!_shift) zoomBy(e.target.closest('.leaflet-control-zoom-in') ? 0.75 : -0.75);
      },
      true
    );
  }

  // ---- Lifecycle ----

  // Starts as the flat map with the same centre and scale and curves into the globe, seen whole
  // unless another zoom is given; size scales that radius. From a link the globe is there at once.
  function show(fromLink, gz, size = 1) {
    if (!_map || (_on && !_closing) || !initGL()) return;
    if (!_on) {
      measureToolbar();
      const c = _map.getCenter();
      Object.assign(cam, { lat: c.lat, lng: GeoUtils.normLng(c.lng), gz: _map.getZoom() + secZoom(c.lat), flat: 1 });
      updateCamera();
      _on = true;
      _cover = 0;
      if (gz == null) _map.closePopup();
      _root.style.display = '';
      lendPanes(true);
    }
    _closing = _dived = false;
    _entryZoom = _syncedZoom = _map.getZoom();
    const goal = { gz: clampZoom(gz == null ? fitZoom() + Math.log2(size) : gz), flat: 0 };
    if (fromLink) {
      Object.assign(cam, goal);
      updateCamera();
      _cover = 1;
      scheduleSync();
    } else startShift(goal, gz == null ? SHIFT_MS : LAND_MS);
    _map.fire('globeview');
    requestDraw(true);
    syncSwitch();
    if (typeof AppState !== 'undefined') AppState.touch();
  }

  function hide() {
    if (!_on || _closing) return;
    _dived = false;
    _map.closePopup();
    const facing = _flight ? _flight.to : cam;
    moveMap(facing.lat, facing.lng, _entryZoom != null ? _entryZoom : nearestMapZoom());
    flatten(SHIFT_MS);
  }

  // Hands over to the flat map at a whole zoom, with the ground under pixel (x, y) staying there.
  function land(zoom, x, y) {
    const g = unproject(x, y) || cam;
    const centre = _map.project([g.lat, g.lng], zoom).subtract([x - cam.W / 2, y - cam.H / 2]);
    const c = _map.unproject(centre, zoom);
    _dived = true;
    moveMap(c.lat, c.lng, zoom);
    flatten(LAND_MS);
  }

  // Flattens into the flat map as it stands. Move that map first, unseen, so that it has settled
  // and loaded its tiles when the drawn map fades out above it.
  function flatten(ms) {
    _closing = true;
    const c = _map.getCenter();
    startShift({ lat: c.lat, lng: c.lng, gz: _map.getZoom() + secZoom(c.lat), flat: 1 }, ms);
    requestDraw(true);
    syncSwitch();
    if (typeof AppState !== 'undefined') AppState.touch();
  }

  function finishHide() {
    _on = false;
    _closing = false;
    clearTimeout(_syncTimer);
    _map.getContainer().classList.remove('globe-on');
    _root.style.display = 'none';
    lendPanes(false);
    refreshPopups();
    _map.fire('globeview');
  }

  function onMapZoomed() {
    const zoom = _map.getZoom();
    if (_dived && !_on && zoom < MAP_FROM) show(false, zoom + secZoom(_map.getCenter().lat));
  }

  function toggle() {
    if (_on && !_closing) hide();
    else show();
  }

  // ---- View Switch ----
  // One button, showing the view a click leads to.
  const ICONS = {
    flat:
      '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M4 10.5 L14.7 6 L25.3 10.5 L36 6 V29.5 L25.3 34 L14.7 29.5 L4 34 Z M14.7 6 V29.5 M25.3 10.5 V34"/></svg>',
    globe:
      '<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.6" xmlns="http://www.w3.org/2000/svg">' +
      '<circle cx="20" cy="20" r="15"/><ellipse cx="20" cy="20" rx="6.4" ry="15"/>' +
      '<path d="M5 20 H35 M8 11.5 H32 M8 28.5 H32"/></svg>',
  };

  function syncSwitch() {
    syncBaseMenu();
    if (!_switch) return;
    const toFlat = _on && !_closing;
    const title = I18n.t(toFlat ? 'map.globe_off' : 'map.globe_on');
    const why = _unavailable ? I18n.t('map.globe_unavailable') : '';
    _switch.innerHTML = '<span class="layer-icon" aria-hidden="true">' + ICONS[toFlat ? 'flat' : 'globe'] + '</span>';
    _switch.setAttribute('aria-label', why ? title + ': ' + why : title);

    // aria-disabled, not disabled: a disabled button gets no pointer events and so shows no card.
    _switch.setAttribute('aria-disabled', String(_unavailable));
    if (why) {
      delete _switch.dataset.tip;
      _switch.dataset.gloss = why;
    } else _switch.dataset.tip = title;
    if (typeof GlossaryTip !== 'undefined') GlossaryTip.refresh(_switch);
  }

  // A vector basemap cannot be painted on the globe, so its menu entry is gone while the globe is on
  // and the map drawn in its place is the marked one. The choice itself stays, and the flat map comes
  // back with it.
  function syncBaseMenu() {
    if (!_baseList) return;
    const { name, standIn, chosen } = _src.vectorBasemap;
    const entry = (text) => [..._baseList.querySelectorAll('label')].find((l) => l.textContent.trim() === text);
    const own = entry(name);
    if (!own) return;

    own.hidden = _on && !_closing;
    if (chosen()) (own.hidden ? entry(standIn) : own).querySelector('input').checked = true;
  }

  const ViewSwitch = L.Control.extend({
    options: { position: 'topright' },
    onAdd: function () {
      const box = L.DomUtil.create('div', 'view-switch layer-toggle-control');
      _switch = L.DomUtil.create('button', 'layer-btn', box);
      _switch.type = 'button';

      // Stop the click here: toggle() redraws the icon, and Leaflet takes a click whose target has
      // left the page for one on the map.
      _switch.addEventListener('click', (e) => {
        e.stopPropagation();
        toggle();
      });
      _switch.addEventListener('pointerenter', initGL); // a head start on the shaders
      L.DomEvent.disableClickPropagation(box);
      return box;
    },
  });

  function init(map, source) {
    _map = map;
    _src = source;
    map.createPane('globe');
    map.getPane('globe').style.zIndex = '1900';
    _root = L.DomUtil.create('div', 'globe-root', map.getPane('globe'));
    _root.style.display = 'none';
    _skyBodies = L.DomUtil.create('div', 'globe-sky-bodies', _root);
    _canvas = L.DomUtil.create('canvas', 'globe-canvas', _root);
    _figures = L.DomUtil.create('canvas', 'globe-figures', _root);
    _lineHost = L.DomUtil.create('div', 'globe-line-host', _root);
    _overlay = L.DomUtil.create('div', 'globe-overlay', _root);
    _instruments = L.DomUtil.create('div', 'globe-instruments', _root);
    wireEvents();
    new ViewSwitch().addTo(map);

    // Leaflet refills the list whenever a layer comes or goes.
    _baseList = map.getContainer().querySelector('.leaflet-control-layers-base');
    if (_baseList) new MutationObserver(syncBaseMenu).observe(_baseList, { childList: true });
    syncSwitch();
    (window.requestIdleCallback || setTimeout)(probeGL);

    map.on('move', onMapMove);
    map.on('zoomend', onMapZoomed);
    map.on('resize', measureToolbar);
    map.on('resize layeradd layerremove', () => requestDraw(true));

    // A control may restyle a flat layer without adding or removing one.
    for (const type of ['click', 'change']) document.addEventListener(type, () => requestDraw(true), true);
    TimeState.subscribe(() => requestDraw(true));
    I18n.subscribe(() => {
      syncSwitch();
      requestDraw(true);
    });
    if (typeof AppState !== 'undefined') {
      // The value is the globe's radius over the radius that fills the window, so a link frames the
      // same view on any screen.
      AppState.registerParam('globe', {
        get: () => {
          if (_on && !_closing) return String(+Math.pow(2, cam.gz - fitZoom()).toFixed(2));
          return _dived ? '1' : null;
        },
        set: (v) => {
          const size = Number(v);
          if (!(size > 0)) return;
          if (_map.getZoom() < MAP_FROM) show(true, null, size);
          else _dived = true;
        },
      });
    }
  }

  return {
    init,
    // For loaders whose data lands without a layer being added: rebuild the drawn scene.
    refresh: () => requestDraw(true),
    show,
    hide,
    toggle,
    isOn: () => _on,
    centre: () => L.point(cam.cx, cam.cy),

    // Turns a place to the middle at the present zoom.
    turnTo: (lat, lng) => {
      if (!_shift) flyTo({ lat, lng });
    },
    project,
    unproject,
    horizonPose,
    mapZoomAt,
    labelBoxes,
    bodyReachAt,
  };
})();
