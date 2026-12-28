/**
 * app.js — bottom time-control rail (date/time fields, timeline, playback) and app boot.
 */

function bootTimeControl() {
  const tzAnchor = document.getElementById('tc-tz');
  const tzLabel = document.getElementById('tc-tz-label');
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
  const track = document.getElementById('tc-track');
  const cursor = document.getElementById('tc-cursor');

  const playBtn = document.getElementById('tc-play');
  const speedBox = document.getElementById('tc-speed');
  const nowBtn = document.getElementById('tc-now');

  const scaleWash = track.querySelector('.scale-wash');
  const scaleDaylight = track.querySelector('.scale-daylight');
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

    // Normalise "GMT+8" / "GMT-05:30" → "UTC+8" / "UTC-5:30"
    return name.replace(/^GMT/, 'UTC').replace(/^UTC$/, 'UTC+0');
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

  function getLunarPhaseLabel_zh(lunarDay) {
    const anchors = {
      1: _t('lunar.anchor.new_moon'),
      8: _t('lunar.anchor.first_quarter'),
      15: _t('lunar.anchor.full_moon'),
      23: _t('lunar.anchor.last_quarter'),
    };
    if (anchors[lunarDay]) return anchors[lunarDay];
    const anchorDays = [1, 8, 15, 23];
    let prev = anchorDays.filter((d) => d < lunarDay).pop();
    if (!prev) prev = 23;
    const diff = lunarDay - prev > 0 ? lunarDay - prev : lunarDay + 30 - prev;
    return _t('lunar.day_after', { anchor: anchors[prev], n: CN_NUMS[diff] || diff });
  }

  function lunarLabels(date) {
    const p = tzPartsAt(date);
    const useZhJa = typeof I18n !== 'undefined' && I18n.isZhOrJa();

    if (useZhJa) {
      try {
        if (!window.Lunar) return { md: '—', phase: '—' };
        const solar = Solar.fromYmd(p.y, p.mo, p.d);
        const lunar = solar.getLunar();
        const stem = lunar.getYearInGanZhi();
        const cnMonths = getCnMonths();
        const month = cnMonths[lunar.getMonth() - 1] || lunar.getMonthInChinese() + '月';
        const day = lunar.getDayInChinese();
        const md = `${stem}年${month}${day}`;
        const lunarDay = lunar.getDay();
        const phase = getLunarPhaseLabel_zh(lunarDay);
        const anchorKey = { 1: 'new', 8: 'first_quarter', 15: 'full', 23: 'last_quarter' };
        const phaseKey =
          anchorKey[lunarDay] ||
          (window.SunCalc && typeof moonPhaseKey === 'function'
            ? moonPhaseKey(SunCalc.getMoonIllumination(date).phase)
            : null);
        return { md, phase, phaseKey };
      } catch (e) {
        return { md: '—', phase: '—' };
      }
    }

    // Non-zh/ja locales: moon age in #tc-lunar and phase name in #tc-phase, so each has its own
    // hover target.
    if (!window.SunCalc) return { md: '—', phase: '—' };
    const illum = SunCalc.getMoonIllumination(date);
    const ageDays = Math.round(illum.phase * 29.53);
    const phaseName = typeof moonPhaseName === 'function' ? moonPhaseName(illum.phase) : '';
    const md = _t('time.moon_age', { days: ageDays });
    return { md, phase: phaseName };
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

  let _lastScaleKey = '';

  function pctOfLocalTime(date) {
    const p = tzPartsAt(date);
    return ((p.h * 3600 + p.mi * 60 + p.s) / 86400) * 100;
  }

  function renderScale(date) {
    const obs = window.currentObserverLatLng ||
      (window.appMap && window.appMap.getCenter && window.appMap.getCenter()) || { lat: 35, lng: 105 };
    if (!window.SunCalc) return;

    const p = tzPartsAt(date);
    const key = p.y + '-' + p.mo + '-' + p.d + '|' + obs.lat.toFixed(2) + ',' + obs.lng.toFixed(2);
    if (key === _lastScaleKey) return;
    _lastScaleKey = key;

    const midnightISO = `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')} 00:00:00`;
    const midnightUTC = TimeState.parseISO(midnightISO);
    if (!midnightUTC) return;

    const t = SunCalc.getTimes(midnightUTC, obs.lat, obs.lng);

    // Night wash: cool gradient over 0→nightEnd and night→100.
    if (t.nightEnd && !isNaN(t.nightEnd) && t.night && !isNaN(t.night)) {
      const a = pctOfLocalTime(t.nightEnd);
      const b = pctOfLocalTime(t.night);
      scaleWash.style.background = `linear-gradient(90deg,
           rgba(28,40,60,.20) 0%, rgba(40,56,82,.14) ${a.toFixed(1)}%, transparent ${a.toFixed(1)}%,
           transparent ${b.toFixed(1)}%, rgba(40,56,82,.14) ${b.toFixed(1)}%, rgba(28,40,60,.20) 100%)`;
    } else {
      const midAlt = SunCalc.getPosition(midnightUTC, obs.lat, obs.lng).altitude;
      scaleWash.style.background = midAlt < -0.314 ? 'rgba(28,40,60,.16)' : 'transparent';
    }

    const mid0 = midnightUTC.getTime();
    const stops = [];
    const altSamples = [];
    for (let i = 0; i <= 48; i++) {
      const sample = new Date(mid0 + (i / 48) * 86400000);
      const altDeg = (SunCalc.getPosition(sample, obs.lat, obs.lng).altitude * 180) / Math.PI;
      const frac = altDeg >= 0 ? 1 : altDeg <= -18 ? 0 : (altDeg + 18) / 18;
      stops.push(`rgba(231,227,218,${(0.06 * frac).toFixed(4)}) ${((i / 48) * 100).toFixed(1)}%`);
      altSamples.push({ pct: (i / 48) * 100, altDeg });
    }
    scaleDaylight.style.background = `linear-gradient(90deg, ${stops.join(', ')})`;
    renderSunCurve(altSamples);
  }

  function renderSunCurve(samples) {
    while (scaleSunCurve.firstChild) scaleSunCurve.removeChild(scaleSunCurve.firstChild);
    const segments = [];
    let cur = [];
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.altDeg > 0) {
        if (cur.length === 0 && i > 0) {
          const prev = samples[i - 1];
          const f = -prev.altDeg / (s.altDeg - prev.altDeg);
          cur.push({ pct: prev.pct + f * (s.pct - prev.pct), altDeg: 0 });
        }
        cur.push(s);
      } else if (cur.length > 0) {
        const prev = samples[i - 1];
        const f = prev.altDeg / (prev.altDeg - s.altDeg);
        cur.push({ pct: prev.pct + f * (s.pct - prev.pct), altDeg: 0 });
        segments.push(cur);
        cur = [];
      }
    }
    if (cur.length > 0) segments.push(cur);

    const NS = 'http://www.w3.org/2000/svg';
    for (const seg of segments) {
      const pts = seg.map((p) => {
        const y = 18 - (Math.min(p.altDeg, 90) / 90) * 13; // clamp peak to y=5, the band top
        return `${p.pct.toFixed(2)},${y.toFixed(2)}`;
      });
      const d = `M${pts.join(' L')}`;
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d);
      scaleSunCurve.appendChild(path);
    }
  }

  // One SVG holds line and dot so both share the same x.
  function refreshCursor(date) {
    const p = tzPartsAt(date);
    const frac = (p.h + p.mi / 60 + p.s / 3600) / 24;
    const W = track.clientWidth || 0;
    const H = track.clientHeight || 30;
    const xc = (frac * W).toFixed(2);
    cursor.setAttribute('width', W);
    cursor.setAttribute('height', H);
    cursor.innerHTML =
      `<line x1="${xc}" y1="2" x2="${xc}" y2="18" stroke="#b0946b" stroke-width="1.2" vector-effect="non-scaling-stroke" ` +
      `style="filter:drop-shadow(0 0 2px rgba(176,148,107,0.4))"/>` +
      `<circle cx="${xc}" cy="-0.5" r="2.5" fill="#b0946b" ` +
      `style="filter:drop-shadow(0 0 3px rgba(176,148,107,0.9)) drop-shadow(0 0 6px rgba(176,148,107,0.6)) drop-shadow(0 0 11px rgba(176,148,107,0.35))"/>`;
  }

  function setTimeOfDayFromTrack(clientX) {
    const rect = track.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const totalSec = Math.min(86399, Math.round(f * 86400));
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

  let dragging = false;
  track.addEventListener('pointerdown', (e) => {
    dragging = true;
    track.setPointerCapture(e.pointerId);
    scaleDaylight.style.opacity = '1';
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
    scaleDaylight.style.opacity = '0';
  });
  track.addEventListener('pointercancel', () => {
    dragging = false;
    scaleDaylight.style.opacity = '0';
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

  function refreshDisplay(date) {
    const d = date || TimeState.current;

    // Repaint every field except the one being typed in, so the 1 Hz / playback
    // refresh keeps unfocused fields live without clobbering active input.
    const texts = fieldTexts(d);
    FIELD_ORDER.forEach((k) => {
      if (F[k] !== document.activeElement) F[k].value = texts[k];
    });
    tzLabel.textContent = tzOffsetLabel(d);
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

    // For zh/ja the phase label follows lunar-calendar anchors (day 8 = 上弦 = first quarter), so the
    // glossary key MUST come from lab.phaseKey; re-deriving it from SunCalc diverges on boundary
    // days and mismatches name and definition.
    const _glossPhaseKey =
      lab.phaseKey ||
      (typeof SunCalc !== 'undefined' && SunCalc.getMoonIllumination && typeof moonPhaseKey === 'function'
        ? moonPhaseKey(SunCalc.getMoonIllumination(d).phase)
        : null);
    if (lab.phase && _glossPhaseKey && typeof I18n !== 'undefined') {
      phaseEl.dataset.gloss = I18n.gloss('moonphase.' + _glossPhaseKey);
    } else {
      phaseEl.removeAttribute('data-gloss');
    }
    const lunarDot = document.getElementById('tc-phase-dot');
    if (lunarDot) lunarDot.style.display = lab.phase ? '' : 'none';
    phaseEl.style.display = lab.phase ? '' : 'none';
    refreshCursor(d);
    renderScale(d);
  }
  TimeState.subscribe((date) => refreshDisplay(date || TimeState.current));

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
      TimeState.stopPlayback();
      syncPlayBtn(false);
      TimeState.now();
      return false;
    }
    const m = jump.match(/^([+-])(\d+)([ymwdh])$/);
    if (!m) return false;
    const sign = m[1] === '+' ? 1 : -1;
    const amount = parseInt(m[2], 10) * sign;
    switch (m[3]) {
      case 'y':
        TimeState.adjustYears(amount);
        break;
      case 'm':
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
    }
  }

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
      _applyFieldAria();
      syncLangLabel();
    }
    I18n.subscribe(function () {
      I18n.applyDOM();
      syncLangLabel();
      refreshDisplay(TimeState.current);
      syncPlayBtn(TimeState.isPlaying());
      if (typeof Sky !== 'undefined') Sky.setLocale(I18n.getLocale());
    });

    window.appMap = initMap();
    setSpeed(60);
    syncPlayBtn(false);
    refreshDisplay(TimeState.current);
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

    // Toolbar anti-collision: the search box yields first, layer icons last. The rail's Priority+
    // pass MUST measure against a CONSTANT reserve holding the search at its FLOOR width; a live
    // reading feeds the search's shrinking back into the icon count and oscillates.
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

      // `.toolbar-compact` means the search is squeezed below full width; it switches focus-expand
      // to a leftward map overlay.
      document.documentElement.classList.toggle('toolbar-compact', restW < FULL_W);
    }
    _syncToolbarCompact();
    window.__syncToolbar = _syncToolbarCompact; // for js/sheet.js, on leaving the phone layout
    window.addEventListener('resize', _syncToolbarCompact);

    // Attribution anti-crowding: drop the sister-project link when the row spans over 2/3 of the
    // viewport. MUST measure with the link shown (class cleared first); measuring the collapsed
    // row oscillates on every resize tick.
    function _syncAttrCompact() {
      const row = document.querySelector('.attr-row');
      if (!row) return;
      const root = document.documentElement;
      root.classList.remove('attr-crowded');
      const crowded = row.getBoundingClientRect().width > (window.innerWidth * 2) / 3;
      root.classList.toggle('attr-crowded', crowded);
    }

    _syncAttrCompact();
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
