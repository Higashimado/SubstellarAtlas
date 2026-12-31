/**
 * globe-backdrop.js — star field and limb glow behind the globe view.
 *
 * Shows the half of the sky that stands over the far side of the Earth, so a star appears either
 * on the globe or behind it. Bright stars are points; the light of fainter ones is a texture.
 *
 * Public API (GlobeBackdrop): mount(root, onLoad); draw(cam, view, toEarth), true while still
 * fading in; place(cam, v), container px of a view direction pointing away from the viewer.
 * Data sources: data/sky/backdrop-stars.bin and backdrop-milky.webp.
 */

const GlobeBackdrop = (() => {
  const STARS_URL = 'data/sky/backdrop-stars.bin?v=1';
  const MILKY_URL = 'data/sky/backdrop-milky.webp?v=1';
  const CELL = 0.02; // degrees between the grid places stars are stored at
  const ROWS = 9000;

  // The sky is drawn in stereographic projection, which keeps constellations in shape. The window
  // corners lie 82° from the middle, so only the far half of the sky shows.
  const CORNER = 2 * Math.tan((41 * Math.PI) / 180);

  const MAG_MAX = 10;
  const FULL_WINDOW_PX = 1900; // window diagonal that carries the stars down to MAG_MAX
  const FADE_MS = 700;

  let _gl = null;
  let _canvas = null;
  let _programs = null; // null until linked
  let _linking = null;
  let _stars = null; // { vao, upTo: star count by stored magnitude }
  let _milky = null;
  let _milkyAt = null;
  let _starsAt = null;
  let _loadStars = null; // set until the first frame has asked for the star points

  // ---- Shaders ----

  const VS_SCREEN = `#version 300 es
    void main() {
      vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
    }`;

  const FS_SKY = `#version 300 es
    precision highp float;
    uniform vec2 uCenter;
    uniform float uR, uDpr, uSlope, uShown;
    uniform mat3 uToSky; // view → J2000 equator
    uniform sampler2D uMilky;
    out vec4 outColor;
    const float PI = 3.141592653589793;
    const vec3 GALACTIC_CENTRE = vec3(-0.0549, -0.8734, -0.4838);
    const vec3 SPACE = vec3(0.047, 0.050, 0.056);
    const vec3 NEAR_GLOBE = vec3(0.082, 0.085, 0.094);
    const vec3 FAINT = vec3(0.61, 0.59, 0.57);
    const vec3 DENSE = vec3(0.88, 0.68, 0.49);
    const vec3 AIR = vec3(0.85, 0.73, 0.54);

    // Cubic B-spline from four bilinear reads: enlarged texels would show as squares.
    float smoothRead(vec2 uv) {
      vec2 size = vec2(textureSize(uMilky, 0));
      vec2 t = uv * size - 0.5;
      vec2 f = fract(t);
      t -= f;
      vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
      vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
      vec2 w3 = f * f * f / 6.0;
      vec2 w2 = 1.0 - w0 - w1 - w3;
      vec2 a = (t - 0.5 + w1 / (w0 + w1)) / size, b = (t + 1.5 + w3 / (w2 + w3)) / size;
      vec2 g = w2 + w3;
      return mix(
        mix(textureLod(uMilky, a, 0.0).r, textureLod(uMilky, vec2(b.x, a.y), 0.0).r, g.x),
        mix(textureLod(uMilky, vec2(a.x, b.y), 0.0).r, textureLod(uMilky, b, 0.0).r, g.x), g.y);
    }
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

    void main() {
      vec2 d = gl_FragCoord.xy - uCenter;
      vec2 p = d * uSlope;
      vec3 q = uToSky * vec3(4.0 * p, dot(p, p) - 4.0) / (4.0 + dot(p, p));
      float gap = max(length(d) - uR, 0.0);
      vec3 col = mix(SPACE, NEAR_GLOBE, exp(-gap / (uR * 1.2)));

      // Faint light stays grey and only dense light turns to brass.
      vec2 uv = vec2(atan(q.y, q.x) / (2.0 * PI), 0.5 - asin(clamp(q.z, -1.0, 1.0)) / PI);
      float light = pow(smoothRead(uv), 2.0);
      float inner = smoothstep(-0.1, 0.95, dot(q, GALACTIC_CENTRE));
      col += mix(FAINT, DENSE, inner * smoothstep(0.08, 0.6, light)) * light * mix(0.32, 0.46, inner) * uShown;

      // The glow around the limb: a bright skin and a wide faint skirt.
      float width = max(0.05 * uR, 3.0 * uDpr);
      float air = 0.75 * exp(-gap / (0.35 * width)) + 0.35 * exp(-gap / width) + 0.08 * exp(-gap / (4.0 * width));
      col = 1.0 - (1.0 - min(col, 1.0)) * (1.0 - AIR * 0.32 * air);

      col += (hash(gl_FragCoord.xy) + hash(gl_FragCoord.yx + 7.0) - 1.0) / 255.0; // hides banding
      outColor = vec4(col, 1.0);
    }`;

  const VS_STAR = `#version 300 es
    precision highp float;
    layout(location = 0) in vec2 aPlace; // cells of RA, rows from the north pole
    layout(location = 1) in vec2 aLight; // (magnitude + 1.5) · 10, colour index · 20
    uniform mat3 uToSky;
    uniform vec2 uCenter, uSize;
    uniform float uSlope, uDpr, uShown;
    out vec3 vColor;
    out float vRadius;
    void main() {
      vec2 at = radians((aPlace + 0.5) * ${CELL});
      vec3 v = vec3(sin(at.y) * cos(at.x), sin(at.y) * sin(at.x), cos(at.y)) * uToSky;
      vec2 px = uCenter + 2.0 * v.xy / (1.0 - v.z) / uSlope;
      gl_Position = v.z > 0.2 ? vec4(2.0) : vec4(px / uSize * 2.0 - 1.0, 0.0, 1.0);

      // Eyes compress brightness: bright stars grow, faint ones only dim.
      float mag = aLight.x / 10.0 - 1.5;
      float sigma = uDpr * clamp(0.5 + 0.34 * pow(10.0, -0.17 * (mag - 2.0)), 0.55, 1.7);
      vRadius = 3.2 * sigma;
      gl_PointSize = 2.0 * vRadius + 1.0;
      float peak = min(1.1 * pow(10.0, -0.165 * (mag - 2.4)), 1.2);
      float ci = clamp(aLight.y / 20.0, -0.3, 1.8);
      vec3 hue = ci < 0.4 ? mix(vec3(0.72, 0.81, 1.0), vec3(1.0, 0.98, 0.95), (ci + 0.3) / 0.7)
                          : mix(vec3(1.0, 0.98, 0.95), vec3(1.0, 0.72, 0.45), (ci - 0.4) / 1.4);
      vColor = mix(vec3(0.95, 0.94, 0.92), hue, 0.5) * peak * uShown;
    }`;

  const FS_STAR = `#version 300 es
    precision highp float;
    in vec3 vColor;
    in float vRadius;
    out vec4 outColor;
    void main() {
      vec2 d = (gl_PointCoord - 0.5) * (2.0 * vRadius + 1.0) * 3.2 / vRadius;
      outColor = vec4(vColor * exp(-0.5 * dot(d, d)), 0.0);
    }`;

  function startProgram(vs, fs) {
    const gl = _gl;
    const prog = gl.createProgram();
    for (const [type, text] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, text);
      gl.compileShader(sh);
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    return prog;
  }

  // Reading a program back waits for the driver, so it is left to the first frame.
  function finishProgram(prog) {
    const gl = _gl;
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getAttachedShaders(prog).map((sh) => gl.getShaderInfoLog(sh));
      console.error('[globe-backdrop]', log.join(' ') + gl.getProgramInfoLog(prog));
      return null;
    }
    const at = {};
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const id = gl.getActiveUniform(prog, i).name;
      at[id] = gl.getUniformLocation(prog, id);
    }
    return { prog, at };
  }

  // ---- Loading ----

  // Unpacks the star file, sorting by magnitude so that a small window can stop at brighter stars.
  function decodeStars(bytes) {
    const n = new Uint32Array(bytes.buffer, 0, 1)[0];
    const counts = new Uint16Array(bytes.buffer, 4, ROWS);
    const steps = new Uint16Array(bytes.buffer, 4 + 2 * ROWS, n);
    const mags = new Uint8Array(bytes.buffer, 4 + 2 * ROWS + 2 * n, n);
    const colours = new Int8Array(bytes.buffer, 4 + 2 * ROWS + 3 * n, n);

    const upTo = new Uint32Array(256);
    for (let i = 0; i < n; i++) upTo[mags[i]]++;
    for (let m = 1; m < 256; m++) upTo[m] += upTo[m - 1];
    const next = new Uint32Array(256);
    next.set(upTo.subarray(0, 255), 1);

    const place = new Int16Array(3 * n); // RA, row, then magnitude and colour in the last two bytes
    const light = new Int8Array(place.buffer);
    let i = 0;
    for (let row = 0; row < ROWS; row++) {
      let col = 0;
      for (let k = 0; k < counts[row]; k++, i++) {
        col += steps[i];
        const o = next[mags[i]]++;
        place[3 * o] = col;
        place[3 * o + 1] = row;
        light[6 * o + 4] = mags[i];
        light[6 * o + 5] = colours[i];
      }
    }
    return { place, upTo };
  }

  function uploadStars({ place, upTo }) {
    const gl = _gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, place, gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.SHORT, false, 6, 0);
    gl.vertexAttribPointer(1, 2, gl.BYTE, false, 6, 4);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.bindVertexArray(null);
    _stars = { vao, upTo };
  }

  function uploadMilky(img) {
    const gl = _gl;
    _milky = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, _milky);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  async function loadMilky(onLoad) {
    const img = new Image();
    img.src = MILKY_URL;
    try {
      await img.decode();
      uploadMilky(img);
    } catch (err) {
      console.error('[globe-backdrop]', err.message);
      return;
    }
    onLoad();
  }

  // The star points are the largest file of the globe view, so they are fetched only once a first
  // frame stands, and fade in over it.
  async function loadStars(onLoad) {
    try {
      const packed = await fetch(STARS_URL).then((r) =>
        r.ok ? r.arrayBuffer() : Promise.reject(new Error('HTTP ' + r.status))
      );
      uploadStars(decodeStars(pako.ungzip(new Uint8Array(packed)).slice()));
    } catch (err) {
      console.error('[globe-backdrop]', err.message);
      return;
    }
    onLoad();
  }

  function mount(root, onLoad) {
    _canvas = document.createElement('canvas');
    _canvas.className = 'globe-backdrop';
    root.prepend(_canvas);
    _gl = _canvas.getContext('webgl2', { alpha: false, antialias: false });
    if (_gl) start(onLoad);

    // Its own context is lost and restored apart from the globe's.
    _canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      _programs = _linking = _stars = _milky = _loadStars = null;
    });
    _canvas.addEventListener('webglcontextrestored', () => start(onLoad));
    return _canvas;
  }

  // Also after a loss, when nothing uploaded before is left.
  function start(onLoad) {
    _programs = _stars = _milky = _milkyAt = _starsAt = null;
    _linking = [startProgram(VS_SCREEN, FS_SKY), startProgram(VS_STAR, FS_STAR)];
    loadMilky(onLoad);
    _loadStars = () => loadStars(onLoad);
  }

  // ---- Drawing ----

  // Slope units per pixel for a window diagonal in any kind of pixel.
  function slopeOf(diagonal) {
    return (2 * CORNER) / diagonal;
  }

  // The projection of the star shader, for things drawn in the DOM.
  function place(cam, v) {
    const k = 2 / (1 - v[2]) / slopeOf(Math.hypot(cam.W, cam.H));
    return { x: cam.cx + k * v[0], y: cam.cy - k * v[1] };
  }

  // cam and view are the globe's; toEarth takes J2000 directions to the Earth-fixed frame.
  function draw(cam, view, toEarth) {
    const gl = _gl;
    if (!gl || gl.isContextLost()) return false;
    if (_linking) {
      const [sky, star] = _linking.map(finishProgram);
      _programs = sky && star ? { sky, star } : null;
      _linking = null;
    }
    if (!_programs) return false;

    const w = Math.round(cam.W * cam.dpr);
    const h = Math.round(cam.H * cam.dpr);
    if (_canvas.width !== w || _canvas.height !== h) {
      _canvas.width = w;
      _canvas.height = h;
    }
    gl.viewport(0, 0, w, h);

    // Run after this frame has reached the screen.
    if (_loadStars) {
      const start = _loadStars;
      _loadStars = null;
      requestAnimationFrame(() => setTimeout(start));
    }

    const now = performance.now();
    if (_milky && _milkyAt == null) _milkyAt = now;
    if (_stars && _starsAt == null) _starsAt = now;
    const fade = (since) => (since == null ? 0 : Math.min(1, (now - since) / FADE_MS));
    const milkyShown = fade(_milkyAt);
    const starsShown = fade(_starsAt);

    // Row-major J2000 → view. GL reads it column by column and so receives the inverse; the star
    // shader multiplies from the left to undo that.
    const toView = [0, 3, 6].flatMap((r) =>
      [0, 1, 2].map((c) => view[r] * toEarth[c] + view[r + 1] * toEarth[c + 3] + view[r + 2] * toEarth[c + 6])
    );
    const use = ({ prog, at }) => {
      gl.useProgram(prog);
      gl.uniform2f(at.uCenter, cam.cx * cam.dpr, (cam.H - cam.cy) * cam.dpr);
      gl.uniform1f(at.uDpr, cam.dpr);
      gl.uniform1f(at.uSlope, slopeOf(Math.hypot(w, h)));
      gl.uniformMatrix3fv(at.uToSky, false, toView);
      return at;
    };

    const sky = use(_programs.sky);
    gl.uniform1f(sky.uShown, milkyShown);
    gl.uniform1f(sky.uR, cam.limb * cam.dpr);
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, _milky);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const fading = (_milky != null && milkyShown < 1) || (_stars != null && starsShown < 1);
    if (!_stars) return fading;

    // A small window packs the same stars closer; drop the faintest to keep their density.
    const faintest = MAG_MAX + Math.min(0, 5 * Math.log10(Math.hypot(cam.W, cam.H) / FULL_WINDOW_PX));
    const star = use(_programs.star);
    gl.uniform1f(star.uShown, starsShown);
    gl.uniform2f(star.uSize, w, h);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(_stars.vao);
    gl.drawArrays(gl.POINTS, 0, _stars.upTo[Math.max(0, Math.round((faintest + 1.5) * 10))]);
    gl.bindVertexArray(null);
    return fading;
  }

  return { mount, draw, place };
})();
