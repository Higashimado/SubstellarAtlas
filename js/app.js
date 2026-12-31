/**
 * app.js — bottom time-control rail (date/time fields, timeline, playback) and app boot.
 */

function bootTimeControl() {
  const tzAnchor = document.getElementById('tc-tz');
  const tzOffset = document.getElementById('tc-tz-offset');
  const fieldsBox = document.getElementById('tc-fields');

  // Six segmented inputs, keyed by unit. FIELD_ORDER fixes tab / auto-advance
  // order; FIELD_LEN drives the leading-zero pad and the maxlength auto-jump.
  const FIELD_ORDER = ['y', 'mo', 'd', 'h', 'mi', 's'];
  const FIELD_LEN = { y: 4, mo: 2, d: 2, h: 2, mi: 2, s: 2 };
  const F = {};
  FIELD_ORDER.forEach((k) => {
    F[k] = document.getElementById('tc-in-' + k);
  });
  const lunarEl = document.getElementById('tc-lunar');
  const phaseEl = document.getElementById('tc-phase');
  const moonEl = document.getElementById('tc-moon');
  const moonLabel = document.getElementById('tc-moon-label');
  const track = document.getElementById('tc-track');
  const cursor = document.getElementById('tc-cursor');

  const playBtn = document.getElementById('tc-play');
  const speedBox = document.getElementById('tc-speed');
  const nowBtn = document.getElementById('tc-now');
  const skipAnchor = document.getElementById('tc-skip');

  const scaleSunCurve = document.getElementById('tc-sun-curve');
  const scaleTicks = track.querySelector('.scale-ticks');
  const scaleLabels = document.getElementById('tc-labels');

  const langAnchor = document.getElementById('tc-lang');
  const langLabel = document.getElementById('tc-lang-label');

  // Keyboard-navigable dropdown for the bottom rail; the list opens upward (CSS bottom:100%).
  // getOptions() runs on every open because timezone labels are DST-dependent.
  function createRailSelect(anchor, opts) {
    const align = opts.align || 'left';
    let list = null,
      items = [],
      highlightIdx = -1;

    function close() {
      if (!list) return;
      list.remove();
      list = null;
      highlightIdx = -1;
      anchor.setAttribute('aria-expanded', 'false');
    }

    function setHighlight(i) {
      const lis = list.querySelectorAll('.rail-dropdown-item');
      if (highlightIdx >= 0 && lis[highlightIdx]) lis[highlightIdx].classList.remove('is-active');
      highlightIdx = i;
      if (i >= 0 && lis[i]) {
        lis[i].classList.add('is-active');
        lis[i].scrollIntoView({ block: 'nearest' });
      }
    }

    function choose(value) {
      close();
      anchor.focus();
      opts.onSelect(value);
    }

    function open() {
      if (list) return;
      items = opts.getOptions() || [];
      const current = opts.getCurrent();
      list = document.createElement('ul');
      list.className = 'rail-dropdown';
      list.setAttribute('role', 'listbox');
      let selIdx = -1;
      items.forEach((it, i) => {
        const li = document.createElement('li');
        li.className = 'rail-dropdown-item';
        li.setAttribute('role', 'option');
        li.textContent = it.label;
        if (it.value === current) {
          li.classList.add('is-selected');
          li.setAttribute('aria-selected', 'true');
          selIdx = i;
        }
        li.addEventListener('click', (e) => {
          e.stopPropagation();
          choose(it.value);
        });
        li.addEventListener('mouseenter', () => setHighlight(i));
        list.appendChild(li);
      });

      // Append to <body> (fixed-position) rather than inside the anchor: the rail
      // (#time-bar) clips overflow, which would hide an upward-opening child.
      const ar = anchor.getBoundingClientRect();
      list.style.minWidth = ar.width + 'px';
      document.body.appendChild(list);
      anchor.setAttribute('aria-expanded', 'true');

      const lw = list.offsetWidth,
        lh = list.offsetHeight;
      let top = ar.top - 6 - lh;
      if (top < 8) top = 8;
      let left = align === 'right' ? ar.right - lw : ar.left;
      left = Math.max(8, Math.min(left, window.innerWidth - lw - 8));
      list.style.top = Math.round(top) + 'px';
      list.style.left = Math.round(left) + 'px';
      if (selIdx >= 0) {
        setHighlight(selIdx);
        const sel = list.children[selIdx]; // centre the selection in the scroll area
        list.scrollTop = sel.offsetTop - list.clientHeight / 2 + sel.clientHeight / 2;
      }
    }

    anchor.addEventListener('click', (e) => {
      if (list && list.contains(e.target)) return; // item clicks handle themselves
      if (list) close();
      else open();
    });
    anchor.addEventListener('keydown', (e) => {
      if (!list) {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
          e.preventDefault();
          open();
          setHighlight(highlightIdx < 0 ? 0 : highlightIdx);
        }
        return;
      }
      const lis = list.querySelectorAll('.rail-dropdown-item');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlight(Math.min(highlightIdx + 1, lis.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlight(Math.max(highlightIdx - 1, 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (highlightIdx >= 0) choose(items[highlightIdx].value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        close();
        anchor.focus();
      }
    });
    document.addEventListener('mousedown', (e) => {
      if (list && !anchor.contains(e.target) && !list.contains(e.target)) close();
    });
    window.addEventListener('resize', close);
  }

  const LANG_NAMES = {
    'zh-Hans': '简体中文',
    'zh-Hant': '繁體中文',
    en: 'English',
    fr: 'Français',
    es: 'Español',
    it: 'Italiano',
    ja: '日本語',
  };

  function syncLangLabel() {
    const current = typeof I18n !== 'undefined' ? I18n.getLocale() : 'zh-Hans';
    langLabel.textContent = LANG_NAMES[current] || current;
  }
  if (typeof I18n !== 'undefined') {
    syncLangLabel();
    createRailSelect(langAnchor, {
      align: 'right',
      getOptions: () => I18n.SUPPORTED.map((loc) => ({ value: loc, label: LANG_NAMES[loc] || loc })),
      getCurrent: () => I18n.getLocale(),
      onSelect: (v) => {
        I18n.setLocale(v);
        syncLangLabel();
      },
    });
  }

  let currentSpeed = 60;
  function setSpeed(s) {
    currentSpeed = s;
    speedBox.querySelectorAll('.rail-rate').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.speed) === s);
    });
    if (TimeState.isPlaying()) TimeState.setPlaySpeed(s);
  }
  speedBox.addEventListener('click', (e) => {
    const b = e.target.closest('.rail-rate[data-speed]');
    if (!b) return;
    setSpeed(Number(b.dataset.speed));
  });

  // Rebuilt from TimeState.timezones on every open because labels are DST-dependent.
  createRailSelect(tzAnchor, {
    align: 'left',
    getOptions: () => TimeState.timezones,
    getCurrent: () => TimeState.timezone,
    onSelect: (v) => TimeState.setTimezone(v),
  });

  function tzPartsAt(date) {
    const parts = Intl.DateTimeFormat('en', {
      timeZone: TimeState.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const g = (t) => parts.find((p) => p.type === t).value;
    return {
      y: +g('year'),
      mo: +g('month'),
      d: +g('day'),
      h: +g('hour'),
      mi: +g('minute'),
      s: +g('second'),
    };
  }

  function tzOffsetLabel(date) {
    const parts = Intl.DateTimeFormat('en', {
      timeZone: TimeState.timezone,
      timeZoneName: 'shortOffset',
    }).formatToParts(date);
    const name = parts.find((p) => p.type === 'timeZoneName')?.value || 'UTC';

    // "GMT+8" → "UTC+8".
    return 'UTC' + (name.replace(/^(GMT|UTC)/, '') || '+0');
  }

  const _t =
    typeof I18n !== 'undefined'
      ? I18n.t.bind(I18n)
      : function (k) {
          return k;
        };

  const CN_NUMS = [
    '零',
    '一',
    '二',
    '三',
    '四',
    '五',
    '六',
    '七',
    '八',
    '九',
    '十',
    '十一',
    '十二',
    '十三',
    '十四',
    '十五',
    '十六',
    '十七',
    '十八',
    '十九',
    '二十',
    '廿一',
    '廿二',
    '廿三',
    '廿四',
    '廿五',
    '廿六',
    '廿七',
    '廿八',
    '廿九',
    '三十',
  ];

  function getCnMonths() {
    return Array.from({ length: 12 }, (_, i) => _t('lunar.month.' + (i + 1)));
  }

  // The phase follows the instant; only the lunar date beside it is the civil one.
  function phaseLabel_zh(phase) {
    const anchors = ['new_moon', 'first_quarter', 'full_moon', 'last_quarter'];
    const anchor = _t('lunar.anchor.' + anchors[phase.quarter]);
    return phase.days ? _t('lunar.day_after', { anchor, n: CN_NUMS[phase.days] }) : anchor;
  }

  function lunarLabels(date) {
    const p = tzPartsAt(date);
    const phase = moonPhaseAt(date);

    // Non-zh/ja locales: moon age in #tc-lunar and phase name in #tc-phase, so each has its own
    // hover target.
    if (typeof I18n !== 'undefined' && !I18n.isZhOrJa()) {
      const md = _t('time.moon_age', { days: Math.floor(phase.age) });
      return { md, short: md, phase: _t('moonphase.' + phase.key), phaseKey: phase.key };
    }

    try {
      if (!window.Lunar) return { md: '—', short: '—', phase: '—' };
      const solar = Solar.fromYmd(p.y, p.mo, p.d);
      const lunar = solar.getLunar();
      const stem = lunar.getYearInGanZhi();
      const cnMonths = getCnMonths();
      const month = cnMonths[lunar.getMonth() - 1] || lunar.getMonthInChinese() + '月';
      const day = lunar.getDayInChinese();
      const short = month + day;
      return { md: `${stem}年${short}`, short, phase: phaseLabel_zh(phase), phaseKey: phase.key };
    } catch (e) {
      return { md: '—', short: '—', phase: '—' };
    }
  }

  function renderTicksAndLabels() {
    const width = track.clientWidth;
    if (!width) return; // track hidden (collapsed drawer) — re-rendered on expand
    const intervals = [1, 2, 3, 4, 6, 12];
    const idealCount = Math.max(3, Math.round(width / 80));
    let bestInterval = 6;
    let bestDiff = Infinity;
    for (const iv of intervals) {
      const count = 24 / iv + 1;
      const diff = Math.abs(count - idealCount);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestInterval = iv;
      }
    }
    scaleLabels.innerHTML = '';
    scaleTicks.innerHTML = '';
    for (let h = 0; h <= 24; h += bestInterval) {
      const pct = (h / 24) * 100 + '%';
      const span = document.createElement('span');
      span.textContent = String(h).padStart(2, '0');
      span.style.left = pct;
      scaleLabels.appendChild(span);
      const tick = document.createElement('i');
      tick.style.left = pct;
      scaleTicks.appendChild(tick);
    }
  }
  renderTicksAndLabels();
  let _resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(_resizeTimer);
    _resizeTimer = setTimeout(renderTicksAndLabels, 150);
  });

  // ---- Sun Curve ----

  // The Sun's height through the shown day: over the horizon line by day, under it at night. The
  // needle's dot rides on it as the Sun.
  const HORIZON_Y = 16;
  const DAY_RISE = 14;
  const NIGHT_DROP = 10; // less than by day, to stay clear of the hour labels
  const SUNRISE_ALT = -0.833; // upper limb on the horizon, with refraction
  const CIVIL_ALT = -6; // the needle's candlelight has turned to moonlight here
  const DAY_MS = 86400000;
  const CURVE_STEP = 600000;
  let _lastScaleKey = '';

  function axisPlace() {
    return (
      window.currentObserverLatLng ||
      (window.appMap && window.appMap.getCenter && window.appMap.getCenter()) || { lat: 35, lng: 105 }
    );
  }

  const sunAlt = (ms, at) => (SunCalc.getPosition(new Date(ms), at.lat, at.lng).altitude * 180) / Math.PI;

  // By the sine of the altitude, so that a low winter Sun still rises visibly.
  function sunY(altDeg) {
    const s = Math.sin(((altDeg - SUNRISE_ALT) * Math.PI) / 180);
    return HORIZON_Y - s * (s > 0 ? DAY_RISE : NIGHT_DROP);
  }

  function pctOfLocalTime(date) {
    const p = tzPartsAt(date);
    return ((p.h * 3600 + p.mi * 60 + p.s) / 86400) * 100;
  }

  function renderScale(date) {
    if (!window.SunCalc) return;
    const at = axisPlace();
    const p = tzPartsAt(date);
    const key = [p.y, p.mo, p.d, TimeState.timezone, at.lat.toFixed(2), at.lng.toFixed(2)].join();
    if (key === _lastScaleKey) return;
    _lastScaleKey = key;

    const midnight = TimeState.parseISO(
      `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')} 00:00:00`
    );
    if (!midnight) return;
    const t0 = midnight.getTime();

    // A day with a clock change is 23 or 25 hours long; its instants then go by the clock, as the
    // needle does, and an hour that comes twice is drawn once.
    const after = tzPartsAt(new Date(t0 + DAY_MS));
    const plain = after.h === 0 && after.mi === 0;
    const pct = (ms) => (plain ? ((ms - t0) / DAY_MS) * 100 : pctOfLocalTime(new Date(ms)));
    const t1 = plain ? t0 + DAY_MS : t0 + DAY_MS + (after.h > 12 ? 24 - after.h : -after.h) * 3600000;

    const points = [];
    for (let ms = t0; ms <= t1; ms += CURVE_STEP) {
      const x = ms === t1 ? 100 : pct(ms);
      if (!points.length || x > points.at(-1).x) points.push({ x, alt: sunAlt(ms, at) });
    }
    renderSunCurve(points);
  }

  function renderSunCurve(points) {
    const isUp = (q) => q.alt > SUNRISE_ALT;
    const runs = [];
    points.forEach((q, i) => {
      const prev = points[i - 1];
      if (!prev || isUp(prev) !== isUp(q)) {
        const run = { day: isUp(q), points: [] };
        if (prev) {
          const x = prev.x + ((SUNRISE_ALT - prev.alt) / (q.alt - prev.alt)) * (q.x - prev.x);
          const crossing = { x, alt: SUNRISE_ALT };
          runs.at(-1).points.push(crossing);
          run.points.push(crossing);
        }
        runs.push(run);
      }
      runs.at(-1).points.push(q);
    });

    const line = (pts) => pts.map((q) => `${q.x.toFixed(2)},${sunY(q.alt).toFixed(2)}`).join(' L');
    let svg = '';
    for (const { day, points: pts } of runs) {
      const name = day ? 'day' : 'night';
      const ends = [pts[0].x, pts.at(-1).x].map((x) => x.toFixed(2));
      svg += `<path class="sun-fill-${name}" d="M${ends[0]},${HORIZON_Y} L${line(pts)} L${ends[1]},${HORIZON_Y} Z"/>`;
      svg += `<path class="sun-${name}" d="M${line(pts)}"/>`;
    }
    scaleSunCurve.innerHTML = svg;
  }

  // A candle on the horizon line: the stem runs from it to the Sun, up by day and down at night.
  // One SVG holds line and dot so both share the same x.
  function refreshCursor(date) {
    const p = tzPartsAt(date);
    const hhmm = String(p.h).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0');
    track.setAttribute('aria-valuenow', p.h * 60 + p.mi);
    track.setAttribute('aria-valuetext', hhmm);
    const x = pctOfLocalTime(date).toFixed(3) + '%';
    const alt = window.SunCalc ? sunAlt(date.getTime(), axisPlace()) : 90;
    const y = sunY(alt).toFixed(2);
    const dark = Math.min(1, Math.max(0, (SUNRISE_ALT - alt) / (SUNRISE_ALT - CIVIL_ALT)));
    cursor.style.setProperty('--moonlit', (dark * 100).toFixed(1) + '%');
    cursor.innerHTML =
      `<line x1="${x}" y1="${HORIZON_Y}" x2="${x}" y2="${y}"/>` + `<circle cx="${x}" cy="${y}" r="2.5"/>`;
  }

  function setTimeOfDay(totalSec) {
    const h = Math.floor(totalSec / 3600);
    const mi = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const p = tzPartsAt(TimeState.current);
    const iso =
      `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')} ` +
      `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    const utc = TimeState.parseISO(iso);
    if (utc) TimeState.setTime(utc);
  }

  function setTimeOfDayFromTrack(clientX) {
    const rect = track.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    setTimeOfDay(Math.min(86399, Math.round(f * 86400)));
  }

  // Arrows move a minute, Page keys an hour, Home and End reach the ends of the day.
  const TRACK_KEYS = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -60, PageUp: 60 };
  track.addEventListener('keydown', (e) => {
    if (!(e.key in TRACK_KEYS) && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    if (TimeState.isPlaying()) {
      TimeState.stopPlayback();
      syncPlayBtn(false);
    }
    const p = tzPartsAt(TimeState.current);
    let min = p.h * 60 + p.mi;
    if (e.key === 'Home') min = 0;
    else if (e.key === 'End') min = 1439;
    else min = Math.min(1439, Math.max(0, min + TRACK_KEYS[e.key]));
    setTimeOfDay(min * 60);
  });

  let dragging = false;
  track.addEventListener('pointerdown', (e) => {
    dragging = true;
    track.setPointerCapture(e.pointerId);
    setTimeOfDayFromTrack(e.clientX);
  });
  track.addEventListener('pointermove', (e) => {
    if (dragging) setTimeOfDayFromTrack(e.clientX);
  });
  track.addEventListener('pointerup', (e) => {
    dragging = false;
    try {
      track.releasePointerCapture(e.pointerId);
    } catch (_) {}
  });
  track.addEventListener('pointercancel', () => {
    dragging = false;
  });

  function syncPlayBtn(isPlaying) {
    playBtn.setAttribute('aria-pressed', String(isPlaying));
    const shape = playBtn.querySelector('.play-shape');
    if (shape) shape.setAttribute('d', isPlaying ? 'M3,2 H7 V14 H3 Z M9,2 H13 V14 H9 Z' : 'M3,2 L14,8 L3,14 Z');
    const _t =
      typeof I18n !== 'undefined'
        ? I18n.t.bind(I18n)
        : function (k) {
            return k;
          };
    playBtn.setAttribute('aria-label', isPlaying ? _t('time.pause') : _t('time.play'));
  }

  // The six field strings for `date`, zero-padded, keyed like F.
  function fieldTexts(date) {
    const p = tzPartsAt(date);
    return Object.fromEntries(FIELD_ORDER.map((k) => [k, String(p[k]).padStart(FIELD_LEN[k], '0')]));
  }

  // The disc that carries the lunar line on narrow screens; its name holds the words.
  function refreshMoon(date, lab) {
    const { d, turn } = Planets.moonLitShape(date, 8);
    const lit = moonEl.querySelector('path');
    lit.setAttribute('d', d);
    lit.setAttribute('transform', `rotate(${turn.toFixed(1)})`);

    const name = [lab.md, lab.phase].filter(Boolean).join(' · ');
    if (moonEl.dataset.tip === name) return;
    moonEl.dataset.tip = name;
    moonEl.setAttribute('aria-label', name);
    moonLabel.textContent = lab.short;
    GlossaryTip.refresh(moonEl);
  }

  function refreshDisplay(date) {
    const d = date || TimeState.current;

    // Repaint every field except the one being typed in, so the 1 Hz / playback
    // refresh keeps unfocused fields live without clobbering active input.
    const texts = fieldTexts(d);
    FIELD_ORDER.forEach((k) => {
      if (F[k] !== document.activeElement) F[k].value = texts[k];
    });
    tzOffset.textContent = tzOffsetLabel(d);
    const lab = lunarLabels(d);
    lunarEl.textContent = lab.md;
    phaseEl.textContent = lab.phase;

    // Moon-age hover for non-zh/ja locales only: zh/ja show a lunar-calendar label in #tc-lunar.
    // The definition rides on data-gloss (themed card, js/glossary-tip.js).
    if (lab.md && typeof I18n !== 'undefined' && !I18n.isZhOrJa()) {
      lunarEl.dataset.gloss = I18n.gloss('moon_age');
    } else {
      lunarEl.removeAttribute('data-gloss');
    }

    if (lab.phase && lab.phaseKey && typeof I18n !== 'undefined') {
      phaseEl.dataset.gloss = I18n.gloss('moonphase.' + lab.phaseKey);
    } else {
      phaseEl.removeAttribute('data-gloss');
    }
    const lunarDot = document.getElementById('tc-phase-dot');
    if (lunarDot) lunarDot.style.display = lab.phase ? '' : 'none';
    phaseEl.style.display = lab.phase ? '' : 'none';
    refreshMoon(d, lab);
    refreshCursor(d);
    renderScale(d);
  }
  TimeState.subscribe((date) => refreshDisplay(date || TimeState.current));
  TimeState.onTick(refreshDisplay);
  TimeState.onFollowChange((on) => nowBtn.setAttribute('aria-pressed', String(on)));

  // Seconds between map redraws while following: about the time the terminator takes to move a
  // pixel at the current zoom. Satellites cross pixels every second.
  TimeState.setFollowStep(() => {
    if (typeof AppState !== 'undefined' && AppState.isLayerOn('sat')) return 1;
    const zoom = window.appMap ? window.appMap.getZoom() : 4;
    const perPixel = 337.5 / Math.pow(2, zoom);
    return [15, 10, 5, 2].find((s) => s <= perPixel) || 1;
  });

  function showTimeToast(msg) {
    let toast = document.getElementById('time-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'time-toast';
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.classList.add('visible');
    clearTimeout(showTimeToast._t);
    showTimeToast._t = setTimeout(() => toast.classList.remove('visible'), 3500);
  }

  // Fired when any entry point clamps a date to the 2000–2099 window.
  TimeState.onRangeClamp(() => {
    showTimeToast(_t('time.range.limit'));
    syncPlayBtn(TimeState.isPlaying()); // playback may have auto-stopped at the edge
  });

  // Fire on pointerdown, then repeat every REPEAT_MS after HOLD_DELAY; fire(btn) returning false
  // suppresses the repeat. Keyboard clicks (detail 0) fire via click; pointer clicks are ignored
  // because pointerdown already fired.
  const HOLD_DELAY = 400,
    REPEAT_MS = 80;
  function attachHoldRepeat(container, selector, fire) {
    let timer = null,
      interval = null;
    const stop = () => {
      clearTimeout(timer);
      clearInterval(interval);
      timer = interval = null;
    };

    container.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest(selector);
      if (!btn || !container.contains(btn)) return;
      e.preventDefault(); // suppress text selection and the synthetic mouse click
      if (fire(btn) === false) return; // fire first (immediate feedback); one-shot → no repeat
      try {
        btn.setPointerCapture(e.pointerId);
      } catch (_) {
        // Ignore — capture is a nicety for tracking the hold, not required to fire
      }
      timer = setTimeout(() => {
        interval = setInterval(() => fire(btn), REPEAT_MS);
      }, HOLD_DELAY);
    });
    container.addEventListener('pointerup', (e) => {
      stop();
      e.target.closest(selector)?.blur();
    });
    container.addEventListener('pointercancel', stop);
    container.addEventListener('pointerleave', (e) => {
      if (e.target.closest(selector)) stop();
    });
    container.addEventListener('click', (e) => {
      const btn = e.target.closest(selector);
      if (btn && container.contains(btn) && e.detail === 0) fire(btn);
    });
  }

  // Returns false for the one-shot "Now" (and no-op) so attachHoldRepeat won't repeat it.
  function _railJump(jump) {
    if (jump === 'now') {
      TimeState.follow();
      syncPlayBtn(false);
      return false;
    }
    const m = jump.match(/^([+-])(\d+)(y|mo|w|d|h|min)$/);
    if (!m) return false;
    const sign = m[1] === '+' ? 1 : -1;
    const amount = parseInt(m[2], 10) * sign;
    switch (m[3]) {
      case 'y':
        TimeState.adjustYears(amount);
        break;
      case 'mo':
        TimeState.adjustMonths(amount);
        break;
      case 'w':
        TimeState.adjustDays(amount * 7);
        break;
      case 'd':
        TimeState.adjustDays(amount);
        break;
      case 'h':
        TimeState.adjustHours(amount);
        break;
      case 'min':
        TimeState.adjustMinutes(amount);
        break;
    }
  }

  // Unit letters are words of the interface language, so the labels are built here. Month and
  // minute may share a letter, told apart by their place in the row; the spoken name is in full.
  const UNIT_NAMES = { y: 'year', mo: 'month', d: 'day', h: 'hour', min: 'minute' };

  function _labelJumps() {
    document.querySelectorAll('.rail-jump[data-jump]').forEach((btn) => {
      const m = btn.dataset.jump.match(/^([+-])(\d+)(y|mo|d|h|min)$/);
      if (!m) return;
      const amount = (m[1] === '+' ? '+' : '−') + m[2];
      btn.textContent = amount + _t('time.unit.' + m[3]);
      btn.setAttribute('aria-label', amount + ' ' + _t('time.field.' + UNIT_NAMES[m[3]]));
    });
  }

  // ---- Quick Jumps ----

  function _stopForJump() {
    TimeState.stopPlayback();
    syncPlayBtn(false);
  }

  // Each jump goes to the first such event after the time on the clock.
  const SKIPS = {
    solar: () => {
      Eclipse.ready(() => {
        const after = TimeState.current.getTime() + 60000;
        const ev = Eclipse.getAllSorted().find((e) => e._kind === 'solar' && e._peakMs > after);
        if (!ev) return showTimeToast(_t('time.range.limit'));
        _stopForJump();
        Eclipse.openEvent(ev);
      });
    },
    full_moon: () => {
      const hit = Astronomy.SearchMoonPhase(180, new Date(TimeState.current.getTime() + 60000), 40);
      if (!hit) return;
      _stopForJump();
      TimeState.resetTo(hit.date);
    },
    meteor: async () => {
      const next = await Meteor.nextPeak(new Date(TimeState.current.getTime() + 60000));
      if (!next) return;
      await CelestialSearch.ensureLoaded();
      _stopForJump();
      TimeState.resetTo(next.date);

      // The search's own path wakes the sky layer, flies to the radiant and names the shower.
      CelestialSearch.select({ kind: 'meteor', refKey: next.shower.code }, window.appMap);
    },
  };

  createRailSelect(skipAnchor, {
    align: 'right',
    getOptions: () => Object.keys(SKIPS).map((k) => ({ value: k, label: _t('time.skip.' + k) })),
    getCurrent: () => null,
    onSelect: (k) => SKIPS[k](),
  });

  const railRow = document.querySelector('.rail-row2');
  if (railRow) attachHoldRepeat(railRow, '.rail-jump[data-jump]', (btn) => _railJump(btn.dataset.jump));

  // Narrow-screen drawer: css/style.css styles `.rail-expanded` only under max-width 768px.
  // State persists for the session.
  const RAIL_EXPAND_KEY = 'substellaratlas.railExpanded';
  const timeBar = document.getElementById('time-bar');
  const handleBtn = document.getElementById('tc-handle');
  function _setRailExpanded(expanded, persist) {
    if (!timeBar || (persist !== undefined && timeBar.classList.contains('rail-expanded') === expanded)) return;
    timeBar.classList.toggle('rail-expanded', expanded);
    if (handleBtn) handleBtn.setAttribute('aria-expanded', String(expanded));
    if (persist) {
      try {
        sessionStorage.setItem(RAIL_EXPAND_KEY, expanded ? '1' : '0');
      } catch (_) {}
    }

    // The track had zero width while collapsed: force a reflow, re-render the ticks, and resync
    // --rail-h. __syncRailHeight may not exist yet at the first boot call.
    if (timeBar) void timeBar.offsetWidth;
    renderTicksAndLabels();
    if (window.__syncRailHeight) window.__syncRailHeight();
    if (expanded && typeof Sheet !== 'undefined') Sheet.onRail(true);
  }
  window.__setRailExpanded = (expanded) => _setRailExpanded(expanded, true); // for js/sheet.js

  let _railInit = false;
  try {
    _railInit = sessionStorage.getItem(RAIL_EXPAND_KEY) === '1';
  } catch (_) {}
  _setRailExpanded(_railInit);
  if (handleBtn) {
    handleBtn.addEventListener('click', () => {
      _setRailExpanded(!timeBar.classList.contains('rail-expanded'), true);
    });
  }

  playBtn.addEventListener('click', () => {
    if (TimeState.isPlaying()) {
      TimeState.stopPlayback();
      syncPlayBtn(false);
    } else {
      TimeState.startPlayback(currentSpeed);
      syncPlayBtn(true);
    }
  });

  // Double-click loops tonight: jump to astronomical dusk and play.
  playBtn.addEventListener('dblclick', () => {
    try {
      const obs = window.currentObserverLatLng ||
        (window.appMap && window.appMap.getCenter && window.appMap.getCenter()) || { lat: 0, lng: 0 };
      const info = typeof getSunMoonInfo === 'function' ? getSunMoonInfo(obs.lat, obs.lng, TimeState.current) : null;
      if (info && info.astroDusk && info.astroDawn) {
        TimeState.resetTo(info.astroDusk);
        if (!TimeState.isPlaying()) {
          TimeState.startPlayback(currentSpeed);
          syncPlayBtn(true);
        }
      }
    } catch (_) {
      /* fail silent */
    }
  });

  // Assemble the six fields into a local ISO string and route it through parseISO → setTime →
  // clamp. Blank fields revert to the current value; out-of-range values are clamped (day to the
  // month length).
  function _commitFields() {
    // Fields that already show the current time must not move it: they carry no milliseconds.
    const shown = fieldTexts(TimeState.current);
    if (FIELD_ORDER.every((k) => F[k].value === shown[k])) return;
    const cur = tzPartsAt(TimeState.current);
    const read = (k, lo, hi) => {
      const raw = F[k].value.trim();
      if (raw === '') return { v: cur[k], raw: null };
      return { v: Math.max(lo, Math.min(hi, parseInt(raw, 10) || 0)), raw: parseInt(raw, 10) };
    };
    const yr = read('y', 2000, 2099);
    if (yr.raw != null && (yr.raw < 2000 || yr.raw > 2099)) showTimeToast(_t('time.range.limit'));
    const y = yr.v;
    const mo = read('mo', 1, 12).v;
    const maxD = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const d = read('d', 1, maxD).v;
    const h = read('h', 0, 23).v;
    const mi = read('mi', 0, 59).v;
    const s = read('s', 0, 59).v;
    const iso =
      `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')} ` +
      `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    const utc = TimeState.parseISO(iso);
    if (utc) TimeState.setTime(TimeState.clampDate(utc));
    else refreshDisplay();
  }

  // ---- System Pickers ----

  // On a touch screen a native date and time input lie over the fields, so that a tap opens the
  // system's picker. They take the clock's value as they are tapped, not on every tick, which would
  // move an open picker. A new value rebuilds the field's inside, so it waits until the finger is up:
  // given earlier, it would cut off a drag that began there, or the click of a tap.
  const pickDate = document.getElementById('tc-pick-date');
  const pickTime = document.getElementById('tc-pick-time');

  function _fillPickers() {
    const t = fieldTexts(TimeState.current);
    pickDate.value = `${t.y}-${t.mo}-${t.d}`;
    pickTime.value = `${t.h}:${t.mi}`;
  }

  function _commitPicked(input) {
    if (!input.value) return;
    const t = fieldTexts(TimeState.current);
    const day = input === pickDate ? input.value : `${t.y}-${t.mo}-${t.d}`;
    const clock = input === pickTime ? input.value.slice(0, 5) + ':00' : `${t.h}:${t.mi}:${t.s}`;
    const utc = TimeState.parseISO(day + ' ' + clock);
    if (!utc) return;
    if (TimeState.isPlaying()) {
      TimeState.stopPlayback();
      syncPlayBtn(false);
    }
    const year = +day.slice(0, 4);
    if (year < 2000 || year > 2099) showTimeToast(_t('time.range.limit'));
    TimeState.setTime(TimeState.clampDate(utc));
  }

  [pickDate, pickTime].forEach((input) => {
    input.addEventListener('touchend', _fillPickers);
    input.addEventListener('change', () => _commitPicked(input));
    input.addEventListener('click', () => {
      _fillPickers(); // a mouse sends no touch
      try {
        input.showPicker();
      } catch (_) {
        input.focus();
      }
    });
  });

  // Writes the clock into the focused field, which refreshDisplay leaves alone.
  function _repaintFocusedField() {
    const k = FIELD_ORDER.find((key) => F[key] === document.activeElement);
    if (!k) return;
    F[k].value = fieldTexts(TimeState.current)[k];
    F[k].select();
  }

  // Step one unit up/down, reusing the carry-correct TimeState adjusters.
  const _STEP = {
    y: (n) => TimeState.adjustYears(n),
    mo: (n) => TimeState.adjustMonths(n),
    d: (n) => TimeState.adjustDays(n),
    h: (n) => TimeState.adjustHours(n),
    mi: (n) => TimeState.adjustMinutes(n),
    s: (n) => TimeState.adjustSeconds(n),
  };
  function _step(unit, dir) {
    if (TimeState.isPlaying()) {
      TimeState.stopPlayback();
      syncPlayBtn(false);
    }
    _commitFields(); // a value typed but not yet committed is the one to step from
    if (_STEP[unit]) _STEP[unit](dir);
    _repaintFocusedField();
  }

  // First-digit can't be extended → auto-advance early (e.g. month "2", hour "3").
  const _MAX_FIRST = { mo: 1, d: 3, h: 2, mi: 5, s: 5 };
  function _focusField(k) {
    const el = F[k];
    if (el) {
      el.focus();
      el.select();
    }
  }

  FIELD_ORDER.forEach((k, idx) => {
    const el = F[k];
    el.addEventListener('focus', () => {
      if (TimeState.isPlaying()) {
        TimeState.stopPlayback();
        syncPlayBtn(false);
      }
      TimeState.stopFollowing(); // the clock must not move under a value being typed
      el.select();
    });
    el.addEventListener('blur', _commitFields);
    el.addEventListener('input', () => {
      const cleaned = el.value.replace(/\D/g, '').slice(0, FIELD_LEN[k]);
      if (cleaned !== el.value) el.value = cleaned;
      const next = FIELD_ORDER[idx + 1];
      const full = cleaned.length >= FIELD_LEN[k];
      const cap = cleaned.length === 1 && _MAX_FIRST[k] != null && +cleaned > _MAX_FIRST[k];
      if (next && (full || cap)) _focusField(next);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        el.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        _repaintFocusedField(); // discards the typed value, so blur commits nothing
        el.blur();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        _step(k, 1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        _step(k, -1);
      } else if (e.key === 'ArrowLeft' && el.selectionStart === 0 && el.selectionEnd === 0 && idx > 0) {
        e.preventDefault();
        _focusField(FIELD_ORDER[idx - 1]);
      } else if (
        e.key === 'ArrowRight' &&
        el.selectionStart === el.value.length &&
        el.selectionEnd === el.value.length &&
        FIELD_ORDER[idx + 1]
      ) {
        e.preventDefault();
        _focusField(FIELD_ORDER[idx + 1]);
      }
    });
  });

  attachHoldRepeat(fieldsBox, '.tc-step', (btn) => _step(btn.dataset.unit, parseInt(btn.dataset.dir, 10)));

  // Accessible labels for the fields + steppers (re-applied on locale change).
  const _FIELD_KEY = { y: 'year', mo: 'month', d: 'day', h: 'hour', mi: 'minute', s: 'second' };
  function _applyFieldAria() {
    pickDate.setAttribute('aria-label', _t('time.field.date'));
    pickTime.setAttribute('aria-label', _t('time.of_day'));
    FIELD_ORDER.forEach((k) => {
      const name = _t('time.field.' + _FIELD_KEY[k]);
      F[k].setAttribute('aria-label', name);
      const wrap = F[k].closest('.tc-field');
      const up = wrap && wrap.querySelector('.tc-step.up');
      const dn = wrap && wrap.querySelector('.tc-step.down');
      if (up) up.setAttribute('aria-label', _t('time.step.up', { unit: name }));
      if (dn) dn.setAttribute('aria-label', _t('time.step.down', { unit: name }));
    });
  }
  _applyFieldAria();
  if (typeof I18n !== 'undefined' && I18n.subscribe) I18n.subscribe(_applyFieldAria);

  // Boot order MUST stay: I18n.init(detectLocale) → initTimezone → applyDOM → initMap →
  // AppState.applyFromURL → startWatching.
  async function _boot() {
    if (typeof I18n !== 'undefined') {
      await I18n.init(I18n.detectLocale());
      TimeState.initTimezone(I18n.getLocale());
      I18n.applyDOM();
      Display.nameButton();
      _applyFieldAria();
      _labelJumps();
      syncLangLabel();
    }
    I18n.subscribe(function () {
      I18n.applyDOM();
      syncLangLabel();
      _labelJumps();
      refreshDisplay(TimeState.current);
      syncPlayBtn(TimeState.isPlaying());
      if (typeof Sky !== 'undefined') Sky.setLocale(I18n.getLocale());
    });

    window.appMap = initMap();
    setSpeed(60);
    syncPlayBtn(false);
    refreshDisplay(TimeState.current);

    // Without an observer the curve is that of the map's centre, also while the time stands still.
    window.appMap.on('moveend globeview', () => {
      if (window.currentObserverLatLng) return;
      refreshCursor(TimeState.current);
      renderScale(TimeState.current);
    });
    const root = document.documentElement;
    root.classList.add('is-restoring');
    if (typeof AppState !== 'undefined') {
      AppState.applyFromURL();

      // First visit only (empty query string, the bare-entry signal applyFromURL early-returns on):
      // default the planets layer on. Any permalink carries view/time params and is honoured as is.
      if (!new URLSearchParams(location.search).toString()) {
        AppState.setLayerOn('planets', true);

        // Keep the drawer that setLayerOn opens collapsed at every width; 'auto' leaves
        // manualOverride untouched so a later toggle still opens it.
        if (typeof Sidebar !== 'undefined') {
          Sidebar.setSidebar('left', false, 'auto');
        }

        // Phones start on the globe; without WebGL 2 the flat map stays.
        if (typeof Sheet !== 'undefined' && Sheet.isOn() && typeof Globe !== 'undefined') Globe.show(true);
      }

      // A link without a time opens on the present and stays with it.
      if (!new URLSearchParams(location.search).has('t')) TimeState.follow();
      AppState.startWatching();
    }

    function _syncRailHeight() {
      const rail = document.getElementById('time-bar');
      if (rail) document.documentElement.style.setProperty('--rail-h', `${rail.offsetHeight}px`);

      // Measure the layer-toggle group's bottom so the sidebars can keep an
      // equal gap above (below the toggle) and below (above the rail).
      const toggle = document.querySelector('.layer-toggle-control');
      if (toggle)
        document.documentElement.style.setProperty(
          '--toggle-bottom',
          `${Math.round(toggle.getBoundingClientRect().bottom)}px`
        );
      if (typeof Sheet !== 'undefined') Sheet.onRail(false);
    }
    _syncRailHeight();

    // Reading a size settles the styles above while transitions are off; only then may they run.
    void root.offsetHeight;
    root.classList.remove('is-restoring');
    window.__syncRailHeight = _syncRailHeight; // for the drawer toggle (_setRailExpanded)
    window.addEventListener('resize', _syncRailHeight);

    // The narrow bar wraps, so its height also changes with the webfont and the language.
    if (window.ResizeObserver) new ResizeObserver(_syncRailHeight).observe(document.getElementById('time-bar'));

    // Toolbar anti-collision: the search box narrows to a readable width, then layer icons move into
    // the flyout, and only with few icons left does the box shrink further.
    function _syncToolbarCompact() {
      // The rail runs first because its right edge is the reference the search
      // width below is derived from.
      if (window.__syncLayerOverflow) window.__syncLayerOverflow();

      // The search box is right-anchored, so its width only moves its LEFT edge; measure its right
      // edge. width = searchRight − (railRight + GAP), clamped to [MIN_W, MAX_W].
      const root = document.querySelector('.layer-toggle-root');
      const input = document.querySelector('.places-search input');
      if (!root || !input) return;
      const railRight = root.getBoundingClientRect().right;
      const searchRight = input.getBoundingClientRect().right; // right-anchored, stable
      const GAP = 16,
        MIN_W = 68,
        MAX_W = 420,
        FULL_W = 360;

      // Measure the LIVE rail edge so the search grows back to meet the rail as icons shed. MAX_W
      // stops the box ballooning on ultra-wide screens; at MIN_W it shows only the search glyph.
      const restW = Math.min(MAX_W, Math.max(MIN_W, Math.round(searchRight - railRight - GAP)));
      input.style.setProperty('--search-rest', restW + 'px');

      // Focus-expand width (compact mode): grow leftward until the box's left edge meets the
      // rail's left edge. Measured so it tracks rail inset changes.
      const railLeft = root.getBoundingClientRect().left;
      input.style.setProperty('--search-focus', Math.round(searchRight - railLeft) + 'px');

      // `.toolbar-compact` means the search is squeezed below full width; a focused one then grows
      // leftward over the rail.
      document.documentElement.classList.toggle('toolbar-compact', restW < FULL_W);
    }
    _syncToolbarCompact();
    window.__syncToolbar = _syncToolbarCompact; // for js/sheet.js, on leaving the phone layout
    window.addEventListener('resize', _syncToolbarCompact);

    // Attribution anti-crowding: drop the sister-project link when the row spans over 2/3 of the
    // viewport. MUST measure with the link shown (class cleared first); measuring the collapsed
    // row oscillates on every resize tick. On a phone the row may take the full width, and past that the
    // GitHub icon goes as well; the site guide always stays.
    function _syncAttrCompact() {
      const row = document.querySelector('.attr-row');
      if (!row) return;
      const root = document.documentElement;
      root.classList.remove('attr-crowded');
      const room = root.classList.contains('phone') ? window.innerWidth : (window.innerWidth * 2) / 3;
      root.classList.toggle('attr-crowded', row.getBoundingClientRect().width > room);
    }

    _syncAttrCompact();
    window.__syncAttr = _syncAttrCompact; // for js/sheet.js, on a change of layout
    window.addEventListener('resize', _syncAttrCompact);

    // Label widths are locale-dependent, so the threshold has to be re-tested on a
    // language switch, not just a resize.
    if (typeof I18n !== 'undefined' && I18n.subscribe) I18n.subscribe(_syncAttrCompact);
  }
  _boot();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootTimeControl);
} else {
  bootTimeControl();
}
