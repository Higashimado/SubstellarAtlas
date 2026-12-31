/** label-collider.js — Cross-source label overlap hider.
 *
 * One rAF sweep per map event reads every label's screen rect and adds `.label-occluded`
 * (visibility: hidden) to the lower-priority side of each collision. Producers never see it;
 * each sweep re-reads the DOM. Night-only labels touching daylight get `.label-veil-hidden`.
 */

(function () {
  'use strict';

  // ---- Priority Table ----

  // [class, priority]; higher wins. A dim/minor class overrides any base class present,
  // otherwise the first match in table order wins.
  const CLASS_PRIORITY = [
    ['body-symbol-label', 100],
    ['ecliptic-label', 55], // equinox and solstice labels
    ['sky-label-iau', 72], // constellation name, rank 1-2
    ['sky-label-iau-dim', 50], // rank 3 IAU
    ['sky-label-cn', 72], // xingguan, rank 1-2
    ['sky-label-cn-minor', 50], // rank 3 xingguan
    ['comet-label', 48], // comet names
    ['dso-label', 45], // deep-sky object names
    ['meteor-label', 42], // meteor shower names
    ['sky-label-star-iau', 55],
    ['sky-label-star-cn', 55],
    ['sky-label-star-stars', 55],
    ['sky-label-star-iau-dim', 38],
    ['sky-label-star-cn-dim', 38],
    ['lunar-path-label', 30],
    ['galactic-equator-label', 30],
    ['equator-label', 30],
    ['ecliptic-tick-label', 25],
    ['btraj-marker', 22], // trajectory date/time markers
    ['contour-label', 20],
    ['terminator-label', 15],
  ];

  // Returns -1 when no class matches.
  function priorityFor(el) {
    const cl = el.classList;
    let best = -1;
    let dimSeen = false;
    for (const [sel, prio] of CLASS_PRIORITY) {
      if (cl.contains(sel)) {
        if (sel.endsWith('-dim') || sel.endsWith('-minor')) {
          return prio;
        }
        if (best < 0) best = prio;
      }
    }
    return best;
  }

  const SELECTOR = CLASS_PRIORITY.map(([s]) => '.' + s).join(', ');

  // ---- Day-Veil Coverage ----

  // Night-only labels sit in panes clipped by a 0°-altitude SVG clip-path, which would slice a
  // label straddling the terminator, so the whole label is hidden instead. Grid, contour,
  // terminator and body labels sit above the veil and are excluded.
  const VEIL_HIDDEN_CLASS = 'label-veil-hidden';
  const NIGHT_ONLY = new Set([
    'sky-label-iau',
    'sky-label-iau-dim',
    'sky-label-cn',
    'sky-label-cn-minor',
    'comet-label',
    'dso-label',
    'meteor-label',
    'sky-label-star-iau',
    'sky-label-star-cn',
    'sky-label-star-stars',
    'sky-label-star-iau-dim',
    'sky-label-star-cn-dim',
  ]);
  function _isNightOnly(el) {
    const cl = el.classList;
    for (const c of NIGHT_ONLY) if (cl.contains(c)) return true;
    return false;
  }

  // ---- Keep-Outs ----

  // Text the colliding labels give way to but that is never hidden itself. It ranks just under
  // the body names, which stay with their discs.
  const KEEP_OUT_PRIORITY = 99;
  let _keepOutSel = '';

  function addKeepOut(selector) {
    _keepOutSel = _keepOutSel ? _keepOutSel + ', ' + selector : selector;
  }

  // ---- Screen Furniture ----

  // Controls and panels drawn over the map. A body name that would run into one, or off the right
  // edge, moves to the other side of its disc.
  const CHROME_SEL = '.leaflet-top > .leaflet-control, .attr-row, .time-bar, .sidebar, .sheet';
  const BODY_CLASS = 'body-symbol-label';

  function _intersects(a, b) {
    return !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
  }

  // Returns the rect the label ends up in, or null when neither side of the disc is clear.
  function _clearOfChrome(el, r, chrome) {
    const blocked = (q) => q.right > window.innerWidth || chrome.some((c) => _intersects(q, c));
    if (!blocked(r)) return r;

    // The left margin holds the disc radius plus gap, so this mirrors the label about the disc.
    const dx = -(2 * _measureSize(el).mx + r.width);
    const q = { left: r.left + dx, right: r.right + dx, top: r.top, bottom: r.bottom };
    if (q.left < 0 || blocked(q)) return null;
    el.style.translate = dx + 'px';
    return q;
  }

  // ---- Sweep ----

  let _pending = false;
  let _map = null;

  const HIDDEN_CLASS = 'label-occluded';
  const CELL = 64; // px — spatial grid cell

  // ---- Screen Rects ----

  // Rects avoid getBoundingClientRect's layout flush. Every priority class is a divIcon, so the
  // node is the marker root: _leaflet_pos, inline margin (iconAnchor) and a cached size give
  // the rect. The size cache is keyed by _sizeGen, bumped on every non-pan event.
  const _sizeCache = new WeakMap();
  let _sizeGen = 0;
  let _containerOx = 0;
  let _containerOy = 0;

  // Re-read in _runSweep, not in the synchronous invalidation handler.
  let _offsetDirty = true;

  function _refreshContainerOffset() {
    if (!_map) return;
    const cr = _map.getContainer().getBoundingClientRect();
    _containerOx = cr.left;
    _containerOy = cr.top;
  }

  // Runs on every event except a pure pan. Only flags state: a getBoundingClientRect here
  // would force a layout inside each layeradd/layerremove of a burst.
  function _invalidateSizes() {
    _sizeGen++;
    _offsetDirty = true;
  }

  function _measureSize(el) {
    const cached = _sizeCache.get(el);
    if (cached && cached.gen === _sizeGen) return cached;

    // iconSize:null divIcons auto-size to text, so offsetWidth/Height give the true box;
    // style.margin* holds Leaflet's iconAnchor.
    const sz = {
      w: el.offsetWidth,
      h: el.offsetHeight,
      mx: parseFloat(el.style.marginLeft) || 0,
      my: parseFloat(el.style.marginTop) || 0,
      gen: _sizeGen,
    };
    _sizeCache.set(el, sz);
    return sz;
  }

  function _auditRect(el, fast) {
    const t = el.getBoundingClientRect();
    const d = Math.max(
      Math.abs(t.left - fast.left),
      Math.abs(t.top - fast.top),
      Math.abs(t.right - fast.right),
      Math.abs(t.bottom - fast.bottom)
    );
    if (d > (window._labelColliderAuditMax || 0)) {
      window._labelColliderAuditMax = d;
      // eslint-disable-next-line no-console
      console.log('[LabelCollider audit] max rect delta', d.toFixed(2), 'px on', el.className);
    }
  }

  // Viewport rect {left,top,right,bottom,width,height}; the caller skips zero-area results.
  function _screenRect(el) {
    const pos = el._leaflet_pos;
    if (!pos) return el.getBoundingClientRect();

    // The rotated, absolutely positioned label leaves the icon root 0×0, and offsetWidth ignores
    // transforms. Measure the .btraj-time child; getBoundingClientRect is transform-aware.
    if (el.classList.contains('btraj-marker')) {
      const lbl = el.querySelector('.btraj-time');
      return lbl ? lbl.getBoundingClientRect() : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    const sz = _measureSize(el);
    const cp = _map.layerPointToContainerPoint(pos);

    // A drifting sky pane (GeoUtils.createSkyDrift) shifts its labels by a CSS offset that
    // _leaflet_pos does not include.
    const drift = (el.parentNode && el.parentNode._driftX) || 0;
    const left = _containerOx + cp.x + drift + sz.mx;
    const top = _containerOy + cp.y + sz.my;
    const r = { left, top, right: left + sz.w, bottom: top + sz.h, width: sz.w, height: sz.h };
    if (window._labelColliderAudit) _auditRect(el, r);
    return r;
  }

  function _runSweep() {
    _pending = false;
    if (!_map) return;

    // Once per sweep, after the event burst's DOM writes settle, and only when flagged dirty.
    if (_offsetDirty) {
      _refreshContainerOffset();
      _offsetDirty = false;
    }
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : 0;

    // The globe places its own names; a screen rect there says nothing about the flat map's daylight.
    const nodes = Array.from(document.querySelectorAll(SELECTOR)).filter((el) => !el.closest('.globe-mark'));
    if (nodes.length === 0) return;

    for (let i = 0; i < nodes.length; i++) {
      nodes[i].classList.remove(HIDDEN_CLASS, VEIL_HIDDEN_CLASS);
      nodes[i].style.translate = '';
    }

    // Subsolar point is computed once per sweep (getSubsolarLatLng is un-memoised). Daylight
    // means sunAlt > 0°, the twilight clip-path's contour; test sin(alt) > 0 to skip asin.
    let _veilOn = false,
      _veilSin = 0,
      _veilCos = 0,
      _veilLngR = 0;
    const _DEG = Math.PI / 180;
    if (
      window._twilightActive &&
      typeof GeoUtils !== 'undefined' &&
      typeof window.getSubsolarLatLng === 'function' &&
      typeof TimeState !== 'undefined'
    ) {
      const ss = window.getSubsolarLatLng(TimeState.current);
      if (ss) {
        _veilOn = true;
        _veilSin = Math.sin(ss.lat * _DEG);
        _veilCos = Math.cos(ss.lat * _DEG);
        _veilLngR = ss.lng * _DEG;
      }
    }
    function _covered(r) {
      const corners = [
        [r.left, r.top],
        [r.right, r.top],
        [r.left, r.bottom],
        [r.right, r.bottom],
      ];
      for (let c = 0; c < 4; c++) {
        const ll = _map.containerPointToLatLng(L.point(corners[c][0] - _containerOx, corners[c][1] - _containerOy));
        const sinAlt =
          Math.sin(ll.lat * _DEG) * _veilSin + Math.cos(ll.lat * _DEG) * _veilCos * Math.cos(ll.lng * _DEG - _veilLngR);
        if (sinAlt > 0) return true;
      }
      return false;
    }

    const VW = window.innerWidth;
    const VH = window.innerHeight;
    const chrome = Array.from(document.querySelectorAll(CHROME_SEL), (el) => el.getBoundingClientRect()).filter(
      (c) => c.width > 0 && c.height > 0
    );
    const items = [];
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      let r = _screenRect(el);
      if (r.width <= 0 || r.height <= 0) continue;

      // Wrap copies outside the viewport, on any side, contribute nothing.
      if (r.right < 0 || r.bottom < 0 || r.left > VW || r.top > VH) continue;

      // A night-only label touching daylight is hidden whole and excluded from collision.
      if (_veilOn && _isNightOnly(el) && _covered(r)) {
        el.classList.add(VEIL_HIDDEN_CLASS);
        continue;
      }
      const prio = priorityFor(el);
      if (prio < 0) continue;
      if (el.classList.contains(BODY_CLASS)) {
        r = _clearOfChrome(el, r, chrome);
        if (!r) {
          el.classList.add(HIDDEN_CLASS);
          continue;
        }
      }
      items.push({ el, r, prio });
    }
    if (items.length === 0) return;
    if (_keepOutSel) {
      document.querySelectorAll(_keepOutSel).forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) items.push({ el, r, prio: KEEP_OUT_PRIORITY, keepOut: true });
      });
    }

    // Highest priority is placed first; later overlapping items lose.
    items.sort((a, b) => b.prio - a.prio);

    // Each rect is tested only against placed items sharing a grid cell.
    const grid = new Map(); // key "x|y" → indices into `placed`
    const placed = [];
    const losers = [];

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const r = it.r;

      const x0 = Math.floor(r.left / CELL);
      const y0 = Math.floor(r.top / CELL);
      const x1 = Math.floor((r.right - 0.001) / CELL);
      const y1 = Math.floor((r.bottom - 0.001) / CELL);
      let hit = false;

      for (let gy = y0; gy <= y1 && !hit && !it.keepOut; gy++) {
        for (let gx = x0; gx <= x1 && !hit; gx++) {
          const key = gx + '|' + gy;
          const bucket = grid.get(key);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            if (_intersects(r, placed[bucket[k]].r)) {
              hit = true;
              break;
            }
          }
        }
      }
      if (hit) {
        losers.push(it.el);
      } else {
        const idx = placed.length;
        placed.push(it);
        for (let gy = y0; gy <= y1; gy++) {
          for (let gx = x0; gx <= x1; gx++) {
            const key = gx + '|' + gy;
            let bucket = grid.get(key);
            if (!bucket) {
              bucket = [];
              grid.set(key, bucket);
            }
            bucket.push(idx);
          }
        }
      }
    }

    for (let i = 0; i < losers.length; i++) {
      losers[i].classList.add(HIDDEN_CLASS);
    }

    if (t0 && performance.now() - t0 > 30) {
      if (!window._labelColliderWarned) {
        window._labelColliderWarned = true;
        // eslint-disable-next-line no-console
        console.warn(
          '[LabelCollider] sweep took',
          (performance.now() - t0).toFixed(1),
          'ms over',
          nodes.length,
          'nodes'
        );
      }
    }
  }

  function schedule() {
    if (_pending) return;
    _pending = true;

    // rAF coalesces all triggers within the next frame into one sweep.
    requestAnimationFrame(_runSweep);
  }

  function init(map) {
    if (_map) return;
    _map = map;
    map.on('moveend zoomend overlayadd overlayremove layeradd layerremove', schedule);

    // Everything except a pure pan can change label text or move the map element.
    map.on('zoomend resize overlayadd overlayremove layeradd layerremove', _invalidateSizes);
    // A panel or sheet that slides open or shut frees or covers names without moving the map.
    document.addEventListener('transitionend', (e) => {
      if (e.target.matches && e.target.matches(CHROME_SEL)) schedule();
    });
    _refreshContainerOffset();
    schedule();
  }

  // Viewport rects of every visible label. `extraSelector` adds nodes without a collider
  // class; `pad` inflates each rect on all sides. Occluded and off-screen nodes are skipped.
  function collectRects(extraSelector, pad) {
    pad = pad || 0;
    const sel = extraSelector ? SELECTOR + ',' + extraSelector : SELECTOR;
    const nodes = document.querySelectorAll(sel);
    const VW = window.innerWidth,
      VH = window.innerHeight;
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.classList.contains(HIDDEN_CLASS) || el.classList.contains(VEIL_HIDDEN_CLASS)) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (r.right < 0 || r.bottom < 0 || r.left > VW || r.top > VH) continue;
      out.push({ left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad });
    }
    return out;
  }

  // _runNow bypasses rAF, which is throttled in unfocused iframes; production code uses schedule().
  window.LabelCollider = { init, schedule, addKeepOut, _runNow: _runSweep, collectRects };
})();
