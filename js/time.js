/** time.js — TimeState: current time, timezone and playback, with pub/sub. */

const TimeState = (() => {
  let baseline = new Date();
  let offsetMinutes = 0;
  let _timezone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch (_) {
      return 'UTC';
    }
  })();
  const subscribers = [];

  function _compute() {
    return new Date(baseline.getTime() + offsetMinutes * 60000);
  }

  function _notify(date) {
    subscribers.forEach((fn) => fn(date));
  }

  // Fired only by jumpTo(), never by slider scrub, playback or setTime.
  const _jumpSubs = [];

  function _notifyJump() {
    _jumpSubs.forEach((fn) => fn());
  }

  const _tzListeners = [];

  function _notifyTzChange() {
    _tzListeners.forEach((fn) => fn());
  }

  // ---- Following Real Time ----

  // While following, the clock is the real clock: it is advanced every second, but subscribers
  // redraw the whole map only every _followStep() seconds (a divisor of 60, so minute readouts
  // stay right). The seconds between reach the tick listeners alone.
  let _following = false;
  let _followTimer = null;
  let _followStep = () => 1;
  const _followSubs = [];
  const _tickSubs = [];

  function _setFollowing(on) {
    if (on === _following) return;
    _following = on;
    if (on) _scheduleFollow();
    else clearTimeout(_followTimer);
    _followSubs.forEach((fn) => fn(on));
  }

  // Fires just after each whole second; nothing runs while the page is hidden.
  function _scheduleFollow() {
    clearTimeout(_followTimer);
    if (!_following || document.hidden) return;
    _followTimer = setTimeout(() => _followNow(false), 1005 - (Date.now() % 1000));
  }

  function _followNow(forceFull) {
    const now = Date.now();
    baseline = _clampWithFlag(new Date(now)).date;
    offsetMinutes = 0;
    if (forceFull || Math.floor(now / 1000) % _followStep() === 0) _notify(_compute());
    else _tickSubs.forEach((fn) => fn(_compute()));
    _scheduleFollow();
  }

  document.addEventListener('visibilitychange', () => {
    if (!_following) return;
    if (document.hidden) clearTimeout(_followTimer);
    else _followNow(true);
  });

  // ---- Valid Range ----

  // Every date mutation MUST go through _clampWithFlag; the supported window is
  // 2000-01-01 – 2099-12-31 UTC.
  const _RANGE_MIN = Date.UTC(2000, 0, 1, 0, 0, 0);
  const _RANGE_MAX = Date.UTC(2099, 11, 31, 23, 59, 59);
  const _rangeSubs = [];

  // Clamps `date` to the valid range and reports whether it changed.
  function _clampWithFlag(date) {
    const t = date.getTime();
    if (t < _RANGE_MIN) return { date: new Date(_RANGE_MIN), clamped: true };
    if (t > _RANGE_MAX) return { date: new Date(_RANGE_MAX), clamped: true };
    return { date: date, clamped: false };
  }

  function _notifyRange() {
    _rangeSubs.forEach((fn) => fn());
  }

  // Sets a new baseline with slider offset 0; notifies range subscribers if clamped.
  function _commitBaseline(date) {
    const r = _clampWithFlag(date);
    _setFollowing(false);
    baseline = r.date;
    offsetMinutes = 0;
    _notify(_compute());
    if (r.clamped) _notifyRange();
  }

  // ---- Timezone Offset ----

  // UTC offset in minutes of timezone `tz` at the given UTC date.
  function _tzOffset(utcDate, tz) {
    const parts = Intl.DateTimeFormat('en', {
      timeZone: tz,
      timeZoneName: 'longOffset',
    }).formatToParts(utcDate);
    const name = parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT';
    const m = name.match(/GMT([+-]\d{2}):?(\d{2})/);
    if (!m) return 0;
    const h = parseInt(m[1], 10);
    const sign = h < 0 ? -1 : 1;
    return h * 60 + sign * parseInt(m[2], 10);
  }

  // Converts local (y, mo, d, h, mi, s) in `tz` to a UTC Date; two passes settle DST edges.
  function _localToUTC(y, mo, d, h, mi, s, tz) {
    const naive = Date.UTC(y, mo, d, h, mi, s);
    let offset = _tzOffset(new Date(naive), tz);
    let utc = naive - offset * 60000;
    offset = _tzOffset(new Date(utc), tz);
    utc = naive - offset * 60000;
    return new Date(utc);
  }

  // Moves `date` along the calendar of `tz`, keeping its wall-clock time. A month or year step
  // that lands past the end of a month falls back to that month's last day.
  function _shiftCalendar(date, tz, years, months, days) {
    const parts = Intl.DateTimeFormat('en', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (t) => parseInt(parts.find((p) => p.type === t).value, 10);

    const first = new Date(Date.UTC(get('year') + years, get('month') - 1 + months, 1));
    const y = first.getUTCFullYear();
    const mo = first.getUTCMonth();
    const d = Math.min(get('day'), new Date(Date.UTC(y, mo + 1, 0)).getUTCDate()) + days;
    const utc = _localToUTC(y, mo, d, get('hour'), get('minute'), get('second'), tz);
    return new Date(utc.getTime() + date.getUTCMilliseconds());
  }

  function _isTimezone(tz) {
    try {
      Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch (_) {
      return false;
    }
  }

  // ---- Timezone List ----

  // stdOffsetMin is the standard-time UTC offset in minutes; a larger current offset means DST.
  const _TZ_OFFSETS = [
    { stdOffsetMin: -720, value: 'Etc/GMT+12' },
    { stdOffsetMin: -660, value: 'Pacific/Pago_Pago' },
    { stdOffsetMin: -600, value: 'Pacific/Honolulu' },
    { stdOffsetMin: -570, value: 'Pacific/Marquesas' },
    { stdOffsetMin: -540, value: 'Pacific/Gambier' },
    { stdOffsetMin: -480, value: 'America/Los_Angeles' },
    { stdOffsetMin: -420, value: 'America/Denver' },
    { stdOffsetMin: -420, value: 'America/Phoenix' },
    { stdOffsetMin: -360, value: 'America/Chicago' },
    { stdOffsetMin: -360, value: 'America/Mexico_City' },
    { stdOffsetMin: -300, value: 'America/New_York' },
    { stdOffsetMin: -300, value: 'America/Lima' },
    { stdOffsetMin: -240, value: 'America/Santiago' },
    { stdOffsetMin: -240, value: 'America/Caracas' },
    { stdOffsetMin: -180, value: 'America/Sao_Paulo' },
    { stdOffsetMin: -120, value: 'Atlantic/South_Georgia' },
    { stdOffsetMin: -60, value: 'Atlantic/Azores' },
    { stdOffsetMin: -60, value: 'Atlantic/Cape_Verde' },
    { stdOffsetMin: 0, value: 'Europe/London' },
    { stdOffsetMin: 60, value: 'Africa/Casablanca' },
    { stdOffsetMin: 60, value: 'Europe/Paris' },
    { stdOffsetMin: 120, value: 'Europe/Athens' },
    { stdOffsetMin: 120, value: 'Africa/Cairo' },
    { stdOffsetMin: 180, value: 'Europe/Moscow' },
    { stdOffsetMin: 210, value: 'Asia/Tehran' },
    { stdOffsetMin: 240, value: 'Asia/Dubai' },
    { stdOffsetMin: 270, value: 'Asia/Kabul' },
    { stdOffsetMin: 300, value: 'Asia/Karachi' },
    { stdOffsetMin: 330, value: 'Asia/Kolkata' },
    { stdOffsetMin: 345, value: 'Asia/Kathmandu' },
    { stdOffsetMin: 360, value: 'Asia/Dhaka' },
    { stdOffsetMin: 390, value: 'Asia/Yangon' },
    { stdOffsetMin: 420, value: 'Asia/Bangkok' },
    { stdOffsetMin: 480, value: 'Asia/Shanghai' },
    { stdOffsetMin: 525, value: 'Australia/Eucla' },
    { stdOffsetMin: 540, value: 'Asia/Tokyo' },
    { stdOffsetMin: 570, value: 'Australia/Adelaide' },
    { stdOffsetMin: 570, value: 'Australia/Darwin' },
    { stdOffsetMin: 600, value: 'Australia/Sydney' },
    { stdOffsetMin: 600, value: 'Australia/Brisbane' },
    { stdOffsetMin: 630, value: 'Australia/Lord_Howe' },
    { stdOffsetMin: 660, value: 'Pacific/Noumea' },
    { stdOffsetMin: 720, value: 'Pacific/Auckland' },
    { stdOffsetMin: 720, value: 'Pacific/Fiji' },
    { stdOffsetMin: 780, value: 'Pacific/Apia' },
    { stdOffsetMin: 840, value: 'Pacific/Kiritimati' },
  ];

  function _formatOffset(minutes) {
    const sign = minutes >= 0 ? '+' : '−';
    const abs = Math.abs(minutes);
    const h = String(Math.floor(abs / 60)).padStart(2, '0');
    const m = String(abs % 60).padStart(2, '0');
    return 'UTC' + sign + h + ':' + m;
  }

  function _tzLabel(tz) {
    const _t =
      typeof I18n !== 'undefined'
        ? I18n.t.bind(I18n)
        : function (k) {
            return k;
          };
    const currentOffset = _tzOffset(_compute(), tz.value);
    const offsetStr = _formatOffset(currentOffset);

    const cities = _t('tz.' + tz.value);
    const cityStr = cities.startsWith('tz.') ? tz.value.split('/').pop().replace(/_/g, ' ') : cities;

    const isDST = currentOffset > tz.stdOffsetMin;
    const dstSuffix = isDST ? ' (' + _t('tz.dst') + ')' : '';
    return offsetStr + '  ' + cityStr + dstSuffix;
  }

  function _buildTimezones() {
    return _TZ_OFFSETS
      .map((tz) => ({
        value: tz.value,
        get label() {
          return _tzLabel(tz);
        },
        _sortKey: _tzOffset(_compute(), tz.value),
      }))
      .sort((a, b) => a._sortKey - b._sortKey);
  }

  const _LANG_DEFAULT_TZ = {
    'zh-Hans': 'Asia/Shanghai',
    'zh-Hant': 'Asia/Shanghai',
    en: 'America/New_York',
    fr: 'Europe/Paris',
    es: 'Europe/Paris',
    it: 'Europe/Rome',
    ja: 'Asia/Tokyo',
  };

  // ---- Public API ----

  return {
    get current() {
      return _compute();
    },

    setTime(date) {
      // Keep the baseline unchanged: moving it would break locked-range slider centering.
      const r = _clampWithFlag(date);

      // Re-setting the instant already shown is a redraw request and keeps the clock following.
      if (Math.abs(r.date - _compute()) >= 1) _setFollowing(false);
      offsetMinutes = (r.date.getTime() - baseline.getTime()) / 60000;
      _notify(_compute());
      if (r.clamped) _notifyRange();
    },

    setOffset(minutes) {
      const r = _clampWithFlag(new Date(baseline.getTime() + minutes * 60000));
      _setFollowing(false);
      offsetMinutes = (r.date.getTime() - baseline.getTime()) / 60000;
      _notify(_compute());
      if (r.clamped) _notifyRange();
    },

    getBaseline() {
      return baseline;
    },

    subscribe(fn) {
      subscribers.push(fn);
    },

    /** Registers a callback fired only on jumpTo. */
    subscribeJump(fn) {
      _jumpSubs.push(fn);
    },

    /** Discrete jump: jump listeners run before setTime notifies regular subscribers. */
    jumpTo(date) {
      _notifyJump();
      this.setTime(date);
    },

    /** Registers a callback fired whenever a date is clamped. */
    onRangeClamp(fn) {
      _rangeSubs.push(fn);
    },

    /** Resets baseline to `date` and clears the slider offset. */
    resetTo(date) {
      _commitBaseline(new Date(date));
    },

    /** Sets the clock to the real time and keeps it there until it is moved. */
    follow() {
      this.stopPlayback();
      _commitBaseline(new Date());
      _setFollowing(true);
    },

    stopFollowing() {
      _setFollowing(false);
    },

    isFollowing() {
      return _following;
    },

    /** `fn()` returns the seconds between full redraws while following. */
    setFollowStep(fn) {
      _followStep = fn;
    },

    onFollowChange(fn) {
      _followSubs.push(fn);
    },

    /** Registers a callback for the followed seconds that skip the full redraw. */
    onTick(fn) {
      _tickSubs.push(fn);
    },

    // ---- Timezone ----

    get timezone() {
      return _timezone;
    },

    /** Ignores a name the browser does not know, e.g. from a mistyped link. */
    setTimezone(tz) {
      if (tz !== _timezone && _isTimezone(tz)) {
        _timezone = tz;
        _notify(_compute());
        _notifyTzChange();
      }
    },

    onTzChange(fn) {
      _tzListeners.push(fn);
    },

    get timezones() {
      return _buildTimezones();
    },

    initTimezone(locale) {
      if (_timezone === 'UTC' && locale && _LANG_DEFAULT_TZ[locale]) {
        _timezone = _LANG_DEFAULT_TZ[locale];
      }
    },

    // ---- Preset Jumps ----

    adjustYears(years) {
      _commitBaseline(_shiftCalendar(_compute(), _timezone, years, 0, 0));
    },

    adjustMonths(months) {
      _commitBaseline(_shiftCalendar(_compute(), _timezone, 0, months, 0));
    },

    adjustDays(days) {
      _commitBaseline(_shiftCalendar(_compute(), _timezone, 0, 0, days));
    },

    adjustHours(hours) {
      _commitBaseline(new Date(_compute().getTime() + hours * 3600000));
    },

    adjustMinutes(mins) {
      _commitBaseline(new Date(_compute().getTime() + mins * 60000));
    },

    adjustSeconds(secs) {
      _commitBaseline(new Date(_compute().getTime() + secs * 1000));
    },

    adjustWeeks(weeks) {
      this.adjustDays(weeks * 7);
    },

    // ---- Playback ----

    // _playSpeed is the simulated-to-real time ratio: 1 is realtime, 60 is one
    // simulated minute per real second.
    _playTimer: null,
    _playSpeed: 1,

    isPlaying() {
      return this._playTimer !== null;
    },

    setPlaySpeed(s) {
      this._playSpeed = s;
    },

    startPlayback(speed) {
      if (typeof speed === 'number') this._playSpeed = speed;
      if (this._playTimer) return;
      _setFollowing(false);

      // Target frame period. A frame that outruns it is followed by an idle gap at least as
      // long as the frame itself.
      const frameMs = 50;

      // Longest real-time gap one frame may cover; a throttled background tab or a resumed laptop
      // would otherwise land one huge jump.
      const maxGapMs = 1000;
      const self = this;
      let last = performance.now();
      const step = function () {
        const handle = self._playTimer;
        const start = performance.now();

        // Advance by the real time elapsed, so slower frames keep the chosen speed.
        const elapsed = Math.min(start - last, maxGapMs);
        last = start;
        const r = _clampWithFlag(new Date(_compute().getTime() + self._playSpeed * elapsed));
        self.setTime(r.date);

        // Stop at the boundary: pinning there would re-fire the range event every frame.
        if (r.clamped) {
          self.stopPlayback();
          _notifyRange();
          return;
        }

        // A subscriber may have stopped or restarted playback.
        if (self._playTimer !== handle) return;
        const cost = performance.now() - start;
        self._playTimer = setTimeout(step, Math.max(frameMs - cost, cost));
      };
      this._playTimer = setTimeout(step, frameMs);
    },

    stopPlayback() {
      if (this._playTimer) {
        clearTimeout(this._playTimer);
        this._playTimer = null;
      }
    },

    // ---- Formatting ----

    /** Formats a Date as `YYYY-MM-DD HH:MM:SS` in the configured timezone. */
    formatISO(date) {
      const fmt = Intl.DateTimeFormat('en', {
        timeZone: _timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
      const parts = fmt.formatToParts(date);
      const g = (t) => parts.find((p) => p.type === t).value;
      return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`;
    },

    /** Parses `YYYY-MM-DD HH:MM:SS` in the configured timezone to a UTC Date, or null. */
    parseISO(str) {
      const m = str.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/);
      if (!m) return null;
      const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
      if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
      return _localToUTC(y, mo - 1, d, h, mi, s, _timezone);
    },

    /** Formats a Date as HH:MM:SS (seconds optional) in the configured timezone. */
    formatTime(date, showSeconds) {
      if (!date || isNaN(date.getTime())) return '—';
      const opts = {
        timeZone: _timezone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      };
      if (showSeconds !== false) opts.second = '2-digit';
      const parts = Intl.DateTimeFormat('en', opts).formatToParts(date);
      const h = parts.find((p) => p.type === 'hour').value;
      const mi = parts.find((p) => p.type === 'minute').value;
      if (showSeconds === false) return `${h}:${mi}`;
      const s = parts.find((p) => p.type === 'second').value;
      return `${h}:${mi}:${s}`;
    },

    /** Formats a Date as HH:MM rounded to `stepMin` minutes in the configured timezone. */
    formatTimeRounded(date, stepMin = 10) {
      if (!date || isNaN(date.getTime())) return '—';
      const parts = Intl.DateTimeFormat('en', {
        timeZone: _timezone,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).formatToParts(date);
      const g = (t) => +parts.find((p) => p.type === t).value;
      let mins = g('hour') * 60 + g('minute') + g('second') / 60;
      mins = Math.round(mins / stepMin) * stepMin;
      mins = ((mins % 1440) + 1440) % 1440; // wrap to [0,1440)
      const h = String(Math.floor(mins / 60)).padStart(2, '0');
      const m = String(mins % 60).padStart(2, '0');
      return `${h}:${m}`;
    },

    /** Clamps a Date to the valid range. */
    clampDate(date) {
      return _clampWithFlag(date).date;
    },

    // ---- Range Lock ----

    // While locked, the slider range narrows to the window; read `lockedRange` to size controls.
    _lockedRange: null,
    get lockedRange() {
      return this._lockedRange;
    },
    lockRange(from, to, anchor) {
      if (!(from instanceof Date) || !(to instanceof Date)) return;
      if (to <= from) return;
      this._lockedRange = { from: new Date(from), to: new Date(to) };
      _setFollowing(false);

      // Anchor at the caller's event peak, never the window midpoint: an eclipse is
      // asymmetric about greatest eclipse, so the midpoint shifts the live umbra off its ✶.
      const mid = (from.getTime() + to.getTime()) / 2;
      const at = anchor instanceof Date ? anchor.getTime() : mid;
      baseline = new Date(Math.min(to.getTime(), Math.max(from.getTime(), at)));
      offsetMinutes = 0;
      _notify(_compute());
    },
    unlockRange() {
      if (this._lockedRange) {
        this._lockedRange = null;
        _notify(_compute());
      }
    },

    /** Valid range boundaries; MUST equal _RANGE_MIN and _RANGE_MAX. */
    get VALID_MIN() {
      return '2000-01-01 00:00:00';
    },
    get VALID_MAX() {
      return '2099-12-31 23:59:59';
    },

    // First year after the supported range, derived from _RANGE_MAX.
    get RANGE_END_YEAR_EXCLUSIVE() {
      return new Date(_RANGE_MAX).getUTCFullYear() + 1;
    },
  };
})();
