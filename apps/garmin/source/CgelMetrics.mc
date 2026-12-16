import Toybox.Lang;
import Toybox.Math;

//! 90-second power trace ring buffer (1 sample per second, zero per-frame heap allocation).
//! - Backed by a single 90-element Array<Number> with sentinel -1 for missing seconds (~450 B).
//! - Multiple samples in the same second are averaged; real 0 W coasting is preserved as 0.
//! - Missing seconds stay null (never filled with 0 or interpolated).
//! - Applies 1.5s jitter grace when render fires slightly ahead of the 1 Hz sensor callback.
class CgelPowerTraceBuffer {
    public const CAPACITY as Number = 90;
    private const MISSING as Number = -1;
    private const MAX_POWER_W as Number = 2500;
    private const JITTER_GRACE_MS as Long = 1500l;

    private var _vals as Array<Number>;
    private var _lastSec as Long?;
    private var _lastAtMs as Long = 0l;
    private var _curSecSum as Number = 0;
    private var _curSecCount as Number = 0;

    public function initialize() {
        _vals = new Array<Number>[CAPACITY];
        clear();
    }

    public function clear() as Void {
        for (var i = 0; i < CAPACITY; i++) {
            _vals[i] = MISSING;
        }
        _lastSec = null;
        _lastAtMs = 0l;
        _curSecSum = 0;
        _curSecCount = 0;
    }

    //! Record one power sample at timestamp atMs (milliseconds).
    //! Null or out-of-range watts are ignored so missing seconds stay blank.
    public function add(watts as Number?, atMs as Long) as Void {
        if (watts == null || watts < 0 || watts > MAX_POWER_W) {
            return;
        }
        var sec = floorDiv1000(atMs);
        var prev = _lastSec;
        if (prev == null) {
            setSlot(sec, watts);
            _lastSec = sec;
            _lastAtMs = atMs;
            _curSecSum = watts;
            _curSecCount = 1;
            return;
        }
        if (sec < prev) {
            clear();
            setSlot(sec, watts);
            _lastSec = sec;
            _lastAtMs = atMs;
            _curSecSum = watts;
            _curSecCount = 1;
            return;
        }
        if (sec == prev) {
            _curSecSum += watts;
            _curSecCount++;
            _lastAtMs = atMs;
            var avg = ((_curSecSum * 2) + _curSecCount) / (_curSecCount * 2);
            setSlot(sec, avg);
            return;
        }
        var gap = sec - prev;
        if (gap >= CAPACITY.toLong()) {
            for (var i = 0; i < CAPACITY; i++) {
                _vals[i] = MISSING;
            }
        } else {
            var gapN = gap.toNumber();
            for (var k = 1; k < gapN; k++) {
                setSlot(prev + k.toLong(), MISSING);
            }
        }
        setSlot(sec, watts);
        _lastSec = sec;
        _lastAtMs = atMs;
        _curSecSum = watts;
        _curSecCount = 1;
    }

    //! Resolve the rightmost second bucket for display at nowMs, with 1.5s jitter grace.
    public function resolveEndSec(nowMs as Long) as Long {
        var nowSec = floorDiv1000(nowMs);
        var last = _lastSec;
        if (last != null &&
            nowSec == (last + 1l) &&
            nowMs >= _lastAtMs &&
            (nowMs - _lastAtMs) < JITTER_GRACE_MS) {
            return last;
        }
        return nowSec;
    }

    //! Read sample at offset 0..(CAPACITY-1) where 0 is oldest (-89s) and CAPACITY-1 is endSec.
    //! Returns null for missing seconds (never interpolates or fills 0).
    public function getSampleAt(endSec as Long, indexFromOldest as Number) as Number? {
        var last = _lastSec;
        if (last == null || indexFromOldest < 0 || indexFromOldest >= CAPACITY) {
            return null;
        }
        var sec = endSec - (CAPACITY - 1).toLong() + indexFromOldest.toLong();
        if (sec > last || sec <= (last - CAPACITY.toLong())) {
            return null;
        }
        var idx = (sec % CAPACITY.toLong()).toNumber();
        if (idx < 0) {
            idx += CAPACITY;
        }
        var v = _vals[idx];
        return (v >= 0) ? v : null;
    }

    //! True if at least one valid sample exists in the visible 90s window ending at nowMs.
    public function hasAnySample(nowMs as Long) as Boolean {
        var endSec = resolveEndSec(nowMs);
        for (var i = CAPACITY - 1; i >= 0; i--) {
            if (getSampleAt(endSec, i) != null) {
                return true;
            }
        }
        return false;
    }

    //! Most recent non-null sample within the visible 90s window, or null.
    public function getLastNonNull(nowMs as Long) as Number? {
        var endSec = resolveEndSec(nowMs);
        for (var i = CAPACITY - 1; i >= 0; i--) {
            var v = getSampleAt(endSec, i);
            if (v != null) {
                return v;
            }
        }
        return null;
    }

    //! Maximum non-null sample within the visible 90s window (for no-FTP linear auto-scale), or null.
    public function getMaxSample(nowMs as Long) as Number? {
        var endSec = resolveEndSec(nowMs);
        var best = -1;
        for (var i = 0; i < CAPACITY; i++) {
            var v = getSampleAt(endSec, i);
            if (v != null && (v as Number) > best) {
                best = v as Number;
            }
        }
        return (best >= 0) ? best : null;
    }

    private function floorDiv1000(ms as Long) as Long {
        if (ms >= 0l) {
            return ms / 1000l;
        }
        return (ms - 999l) / 1000l;
    }

    private function slotIndex(sec as Long) as Number {
        var idx = (sec % CAPACITY.toLong()).toNumber();
        if (idx < 0) {
            idx += CAPACITY;
        }
        return idx;
    }

    private function setSlot(sec as Long, val as Number) as Void {
        _vals[slotIndex(sec)] = val;
    }
}

//! Real-time 3-second rolling power average, 90-second power trace, Lap Normalized Power (NP),
//! and Lap Elapsed Time.
//! No WatchUi or Graphics dependencies so all math is unit-testable.
//! Never estimates power when no power meter is present (returns null).
class CgelPowerMetrics {
    private const AVG3_WINDOW as Number = 3;
    private const NP_WINDOW as Number = 30;

    // 3-second rolling buffer (stores null when power meter absent/drops out)
    private var _p3Buf as Array<Number?>;
    private var _p3Idx as Number = 0;
    private var _p3Filled as Number = 0;

    // 90-second power trace ring buffer
    private var _trace as CgelPowerTraceBuffer;

    // Lap NP: 30-second rolling average -> mean of 4th powers -> 4th root
    private var _npBuf as Array<Number>;
    private var _npHead as Number = 0;
    private var _npCount as Number = 0;
    private var _npWinSum as Number = 0;
    private var _npPow4Sum as Double = 0.0d;
    private var _npPow4Count as Number = 0;

    // Lap time tracking via Activity.Info.timerTime and onTimerLap/Start/Reset events
    private var _lastTimerTimeMs as Number?;
    private var _lapStartTimerTimeMs as Number?;
    private var _lapElapsedMs as Number?;
    private var _lapPendingStart as Boolean = false;
    private var _timerWasReset as Boolean = true;

    public function initialize() {
        _p3Buf = new Array<Number?>[AVG3_WINDOW];
        _trace = new CgelPowerTraceBuffer();
        _npBuf = new Array<Number>[NP_WINDOW];
        for (var i = 0; i < NP_WINDOW; i++) {
            _npBuf[i] = 0;
        }
    }

    public function getTraceBuffer() as CgelPowerTraceBuffer {
        return _trace;
    }

    //! Record one 1 Hz sample from Activity.Info with monotonic tickMs (ms).
    public function addSample(
        powerW as Number?,
        timerOn as Boolean,
        timerTimeMs as Number?,
        tickMs as Long
    ) as Void {
        // Detect timer restart (e.g. new ride or simulator replay loop)
        if (timerTimeMs != null && _lastTimerTimeMs != null && timerTimeMs < (_lastTimerTimeMs as Number)) {
            resetLapNp();
            _lapStartTimerTimeMs = (timerOn || timerTimeMs > 0) ? 0 : null;
            _lapPendingStart = false;
        }
        if (timerTimeMs != null) {
            _lastTimerTimeMs = timerTimeMs;
            if (timerTimeMs > 0) {
                _timerWasReset = false;
            }
            if (_lapPendingStart) {
                _lapStartTimerTimeMs = timerTimeMs;
                _lapPendingStart = false;
            } else if (_lapStartTimerTimeMs == null && (timerOn || timerTimeMs > 0)) {
                _lapStartTimerTimeMs = 0;
            }
            if (_lapStartTimerTimeMs != null) {
                var diff = timerTimeMs - (_lapStartTimerTimeMs as Number);
                _lapElapsedMs = (diff >= 0) ? diff : 0;
            }
        }

        var validP = CgelLogic.sanitizeIntRange(powerW, 0, 2500);

        // Always update 3s rolling window (null clears after 3s; never fabricates 0)
        _p3Buf[_p3Idx] = validP;
        _p3Idx = (_p3Idx + 1) % AVG3_WINDOW;
        if (_p3Filled < AVG3_WINDOW) {
            _p3Filled++;
        }

        // Update 90s power trace buffer (missing/null leaves blank gap)
        if (validP != null) {
            _trace.add(validP, tickMs);
        }

        // Accumulate Lap NP only while timer is running and real power is available
        if (!timerOn || validP == null) {
            return;
        }

        if (_npCount < NP_WINDOW) {
            _npBuf[_npCount] = validP;
            _npWinSum += validP;
            _npCount++;
        } else {
            _npWinSum -= _npBuf[_npHead];
            _npBuf[_npHead] = validP;
            _npWinSum += validP;
            _npHead = (_npHead + 1) % NP_WINDOW;
        }

        if (_npCount == NP_WINDOW) {
            var avg30 = _npWinSum.toDouble() / NP_WINDOW.toDouble();
            var p2 = avg30 * avg30;
            _npPow4Sum += (p2 * p2);
            _npPow4Count++;
        }
    }

    //! 3-second rolling average power in Watts, or null when no power meter data exists in the window.
    public function getPower3s() as Number? {
        if (_p3Filled == 0) {
            return null;
        }
        var sum = 0;
        var count = 0;
        for (var i = 0; i < _p3Filled; i++) {
            var v = _p3Buf[i];
            if (v != null) {
                sum += v;
                count++;
            }
        }
        if (count == 0) {
            return null;
        }
        return ((sum * 2) + count) / (count * 2);
    }

    //! Current Lap Normalized Power in Watts, or null until 30 valid seconds have accumulated.
    public function getLapNp() as Number? {
        if (_npPow4Count <= 0) {
            return null;
        }
        var meanPow4 = _npPow4Sum / _npPow4Count.toDouble();
        if (meanPow4 <= 0.0d) {
            return 0;
        }
        var np = Math.sqrt(Math.sqrt(meanPow4));
        return Math.round(np).toNumber();
    }

    //! Current lap elapsed active time in milliseconds, or null if timer hasn't started / unavailable.
    public function getLapElapsedMs() as Number? {
        return _lapElapsedMs;
    }

    public function onTimerLap() as Void {
        resetLapNp();
        if (_lastTimerTimeMs != null) {
            _lapStartTimerTimeMs = _lastTimerTimeMs;
            _lapElapsedMs = 0;
            _lapPendingStart = false;
        } else {
            _lapPendingStart = true;
            _lapElapsedMs = null;
        }
    }

    public function onTimerStart() as Void {
        if (_timerWasReset || _lastTimerTimeMs == null || (_lastTimerTimeMs as Number) == 0) {
            resetLapNp();
            _lapStartTimerTimeMs = 0;
            _lapElapsedMs = 0;
            _lapPendingStart = false;
            _timerWasReset = false;
        }
    }

    public function onTimerReset() as Void {
        resetLapNp();
        _trace.clear();
        _lastTimerTimeMs = null;
        _lapStartTimerTimeMs = null;
        _lapElapsedMs = null;
        _lapPendingStart = false;
        _timerWasReset = true;
    }

    public function resetLapNp() as Void {
        _npHead = 0;
        _npCount = 0;
        _npWinSum = 0;
        _npPow4Sum = 0.0d;
        _npPow4Count = 0;
    }
}

//! Smoothed road grade estimator using elevation change over the recent 50-100 m distance window.
//! Holds the previous value (or null) when speed < 2 km/h or distance change is insufficient.
//! No WatchUi or Graphics dependencies so all math is unit-testable.
class CgelGradeEstimator {
    private const CAPACITY as Number = 16;
    private const CHECKPOINT_STEP_M as Float = 10.0f;
    private const WINDOW_MIN_M as Float = 50.0f;
    private const WINDOW_TARGET_M as Float = 75.0f;
    private const WINDOW_MAX_M as Float = 110.0f;
    private const MIN_SPEED_MPS as Float = 0.555556f; // 2.0 km/h
    private const ALT_EMA_ALPHA as Float = 0.4f;
    private const GRADE_EMA_ALPHA as Float = 0.3f;
    private const MAX_ABS_GRADE_PCT as Float = 35.0f;

    private var _dists as Array<Float>;
    private var _alts as Array<Float>;
    private var _head as Number = 0;
    private var _count as Number = 0;

    private var _lastDistM as Float?;
    private var _altFiltered as Float?;
    private var _smoothedGradePct as Float?;

    public function initialize() {
        _dists = new Array<Float>[CAPACITY];
        _alts = new Array<Float>[CAPACITY];
        for (var i = 0; i < CAPACITY; i++) {
            _dists[i] = 0.0f;
            _alts[i] = 0.0f;
        }
    }

    public function reset() as Void {
        _head = 0;
        _count = 0;
        _lastDistM = null;
        _altFiltered = null;
        _smoothedGradePct = null;
    }

    public function getGradePct() as Float? {
        return _smoothedGradePct;
    }

    //! Record one 1 Hz sample of elapsedDistance (m), altitude (m), and currentSpeed (m/s).
    public function addSample(distM as Float?, altM as Float?, speedMps as Float?) as Void {
        var validAlt = CgelLogic.sanitizeEleM(altM);
        if (distM == null || distM < 0.0f || validAlt == null) {
            return;
        }

        // Detect activity reset / distance jump backwards
        if (_lastDistM != null && distM < ((_lastDistM as Float) - 5.0f)) {
            reset();
        }
        _lastDistM = distM;

        // Speed < 2 km/h: hold previous grade and avoid polluting checkpoints with stationary barometric drift
        if (speedMps != null && speedMps < MIN_SPEED_MPS) {
            return;
        }

        // Light EMA on altitude cancels out constant steady-state lag on slopes while suppressing noise
        var altF = validAlt as Float;
        if (_altFiltered == null) {
            _altFiltered = altF;
        } else {
            _altFiltered = ((_altFiltered as Float) * (1.0f - ALT_EMA_ALPHA)) + (altF * ALT_EMA_ALPHA);
        }
        var curAlt = _altFiltered as Float;

        // Push distance-spaced checkpoint every ~10m so the buffer always spans 50-100m across all cycling speeds
        if (_count == 0) {
            pushCheckpoint(distM, curAlt);
            return;
        }
        var newestIdx = (_head + _count - 1) % CAPACITY;
        if ((distM - _dists[newestIdx]) >= CHECKPOINT_STEP_M) {
            pushCheckpoint(distM, curAlt);
        }

        // Find anchor checkpoint in [50m, 110m] (preferring closest to >= 75m)
        var anchorIdx = -1;
        var bestDist = 0.0f;
        for (var offset = _count - 1; offset >= 0; offset--) {
            var idx = (_head + offset) % CAPACITY;
            var d = distM - _dists[idx];
            if (d >= WINDOW_MIN_M && d <= WINDOW_MAX_M) {
                if (d >= WINDOW_TARGET_M) {
                    anchorIdx = idx;
                    bestDist = d;
                    break;
                }
                if (d > bestDist) {
                    anchorIdx = idx;
                    bestDist = d;
                }
            } else if (d > WINDOW_MAX_M) {
                break;
            }
        }

        if (anchorIdx < 0 || bestDist < WINDOW_MIN_M) {
            // Distance change still insufficient -> keep previous grade (or null)
            return;
        }

        var rawGrade = ((curAlt - _alts[anchorIdx]) / bestDist) * 100.0f;
        if (rawGrade > MAX_ABS_GRADE_PCT) {
            rawGrade = MAX_ABS_GRADE_PCT;
        } else if (rawGrade < -MAX_ABS_GRADE_PCT) {
            rawGrade = -MAX_ABS_GRADE_PCT;
        }

        if (_smoothedGradePct == null) {
            _smoothedGradePct = rawGrade;
        } else {
            _smoothedGradePct = ((_smoothedGradePct as Float) * (1.0f - GRADE_EMA_ALPHA)) + (rawGrade * GRADE_EMA_ALPHA);
        }
    }

    private function pushCheckpoint(distM as Float, altM as Float) as Void {
        if (_count >= CAPACITY) {
            _dists[_head] = distM;
            _alts[_head] = altM;
            _head = (_head + 1) % CAPACITY;
        } else {
            var idx = (_head + _count) % CAPACITY;
            _dists[idx] = distM;
            _alts[idx] = altM;
            _count++;
        }
    }
}
