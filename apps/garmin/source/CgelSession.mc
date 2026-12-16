import Toybox.Lang;
import Toybox.System;
import Toybox.Time;

//! Keep the position and its accuracy together (CIQ 3.x allows at most 9 arguments).
class CgelFix {
    public var lat as Double?;
    public var lng as Double?;
    public var accuracy as Number?;

    public function initialize(lat as Double?, lng as Double?, accuracy as Number?) {
        self.lat = lat;
        self.lng = lng;
        self.accuracy = accuracy;
    }
}

//! Core session state machine for pairing, sampling, queueing, and uploading.
//! Strictly decoupled from WatchUi / Graphics so future dashboard UI can swap views freely.
class CgelSession {

    public enum StatusKind {
        STATUS_NO_SERVER_URL,
        STATUS_UNPAIRED,
        STATUS_PAIRING,
        STATUS_PAIR_ERROR,
        STATUS_WAITING_START,
        STATUS_PHONE_DISCONNECTED,
        STATUS_UPLOADING,
        STATUS_RIDER_FINISHED,
        STATUS_REPAIR_REQUIRED,
        STATUS_ENDED
    }

    private var _store as CgelStorageInterface;
    private var _http as CgelHttpInterface;
    private var _clockMsFn as (Method() as Long)?;
    private var _phoneConnectedFn as (Method() as Boolean)?;
    private var _onStateChanged as (Method() as Void)?;
    private var _queue as TelemetryQueue;

    private var _configuredServerUrl as String?;
    private var _pairing as CgelLogic.PairingRecord?;
    private var _pairInFlight as Boolean = false;
    private var _pairRequestUrl as String?;
    private var _pairRequestCode as String?;
    private var _pendingPairUrl as String?;
    private var _pendingPairCode as String?;
    private var _pairError as Boolean = false;
    private var _authRejected as Boolean = false;
    private var _ended as Boolean = false;
    private var _riderFinished as Boolean = false;

    // Sampling & upload scheduling (using monotonic tickMs)
    private var _lastTickMs as Long = 0l;
    private var _nextSampleTickMs as Long?;
    private var _nextUploadTickMs as Long?;
    private var _notLiveUntilTickMs as Long?;
    private var _nextFinishProbeTickMs as Long?;
    private var _uploadInFlight as Boolean = false;
    private var _inFlightIsProbe as Boolean = false;
    private var _inFlightCount as Number = 0;
    private var _inFlightDroppedAtSend as Long = 0l;
    private var _inFlightEventId as String?;
    private var _consecutiveFailures as Number = 0;
    private var _lastUploadSuccessMs as Long?;

    // Dashboard polling state (shares single-flight HTTP restriction with uploads/pairing)
    private var _dash as CgelDashState;
    private var _dashInFlight as Boolean = false;
    private var _dashInFlightEventId as String?;
    private var _nextDashTickMs as Long?;

    public function initialize(
        store as CgelStorageInterface,
        http as CgelHttpInterface,
        clockMsFn as (Method() as Long)?,
        phoneConnectedFn as (Method() as Boolean)?,
        onStateChanged as (Method() as Void)?
    ) {
        _store = store;
        _http = http;
        _clockMsFn = clockMsFn;
        _phoneConnectedFn = phoneConnectedFn;
        _onStateChanged = onStateChanged;
        _queue = new TelemetryQueue(CgelLogic.QUEUE_CAPACITY);
        _dash = new CgelDashState();

        _pairing = _store.loadPairing();
        if (_pairing != null) {
            _configuredServerUrl = _pairing.serverUrl;
            evaluateEnded();
        }
    }

    public function supportsDashboard() as Boolean {
        return !_http.isBackgroundOnly();
    }

    public function getNowMs() as Long {
        if (_clockMsFn != null) {
            return _clockMsFn.invoke();
        }
        return CgelLogic.nowMsFromSec(Time.now().value());
    }

    public function isPhoneConnected() as Boolean {
        if (_phoneConnectedFn != null) {
            return _phoneConnectedFn.invoke();
        }
        return System.getDeviceSettings().phoneConnected;
    }

    public function getPairing() as CgelLogic.PairingRecord? {
        return _pairing;
    }

    public function isEnded() as Boolean {
        return _ended;
    }

    public function isRiderFinished() as Boolean {
        return _riderFinished;
    }

    public function isPairInFlight() as Boolean {
        return _pairInFlight;
    }

    public function isUploadInFlight() as Boolean {
        return _uploadInFlight;
    }

    public function isDashInFlight() as Boolean {
        return _dashInFlight;
    }

    public function isHttpBusy() as Boolean {
        return _pairInFlight || _uploadInFlight || _dashInFlight;
    }

    public function getDashState() as CgelDashState {
        return _dash;
    }

    public function getQueuedCount() as Number {
        return _queue.size();
    }

    public function getDroppedCount() as Long {
        return _queue.getDroppedTotal();
    }

    public function getConsecutiveFailures() as Number {
        return _consecutiveFailures;
    }

    public function getLastUploadSuccessMs() as Long? {
        return _lastUploadSuccessMs;
    }

    //! Sync settings from Garmin Connect App (called on startup and onSettingsChanged).
    public function syncSettings(rawServerUrl as String?, rawPairingCode as String?) as Void {
        var normalizedUrl = CgelLogic.normalizeServerUrl(rawServerUrl);
        _configuredServerUrl = normalizedUrl;

        var trimmedCode = CgelLogic.trimString(rawPairingCode);
        if (trimmedCode.length() == 0) {
            _pairError = false;
            notifyChanged();
            return;
        }

        var normalizedCode = CgelLogic.normalizePairingCode(trimmedCode);
        if (normalizedCode == null) {
            // Non-empty but not a valid 6-digit code: show error, keep previous pairing.
            _pairError = true;
            notifyChanged();
            return;
        }

        if (normalizedUrl == null) {
            // No server URL configured yet; cannot pair.
            _pairError = false;
            notifyChanged();
            return;
        }

        // Already paired with this exact serverUrl + pairingCode (and not rejected).
        if (_pairing != null &&
            !_authRejected &&
            _pairing.serverUrl.equals(normalizedUrl) &&
            _pairing.pairingCode.equals(normalizedCode)) {
            _pairError = false;
            notifyChanged();
            return;
        }

        // Already pairing this exact serverUrl + pairingCode.
        if (_pairInFlight &&
            _pairRequestUrl != null && _pairRequestUrl.equals(normalizedUrl) &&
            _pairRequestCode != null && _pairRequestCode.equals(normalizedCode)) {
            return;
        }

        requestPair(normalizedUrl, normalizedCode);
    }

    private function requestPair(serverUrl as String, pairingCode as String) as Void {
        if (_pairInFlight) {
            _pendingPairUrl = serverUrl;
            _pendingPairCode = pairingCode;
            return;
        }
        _pairInFlight = true;
        _pairRequestUrl = serverUrl;
        _pairRequestCode = pairingCode;
        _pairError = false;
        notifyChanged();

        var url = CgelLogic.buildPairUrl(serverUrl);
        var body = {
            "pairingCode" => pairingCode
        } as Dictionary<Object, Object>;
        if (_http.isBackgroundOnly()) {
            _http.setNextDashFetch(null, serverUrl, null, method(:onBackgroundDashResponse));
        }
        _http.postJson(url, body, null, method(:onPairResponse));
    }

    public function onPairResponse(responseCode as Number, data as Dictionary or String or Null) as Void {
        var reqUrl = _pairRequestUrl;
        var reqCode = _pairRequestCode;
        _pairInFlight = false;
        _pairRequestUrl = null;
        _pairRequestCode = null;

        if (responseCode == 200 && reqUrl != null && reqCode != null) {
            var parsed = CgelLogic.parsePairResponse(data, reqUrl, reqCode);
            if (parsed != null) {
                _pairing = parsed;
                _store.savePairing(parsed);
                resetUploadState();
                _pairError = false;
                _authRejected = false;
                _ended = false;
                _riderFinished = hasFinishedAt(data);
                if (_riderFinished) {
                    _nextFinishProbeTickMs = _lastTickMs + CgelLogic.FINISH_PROBE_INTERVAL_MS;
                }
                evaluateEnded();
            } else {
                // Keep previous pairing if any
                _pairError = true;
            }
        } else {
            // Keep previous pairing if any
            _pairError = true;
        }

        notifyChanged();

        if (_pendingPairUrl != null && _pendingPairCode != null) {
            var nextUrl = _pendingPairUrl;
            var nextCode = _pendingPairCode;
            _pendingPairUrl = null;
            _pendingPairCode = null;
            requestPair(nextUrl, nextCode);
        }
    }

    private function hasFinishedAt(data as Object?) as Boolean {
        if (!(data instanceof Dictionary)) {
            return false;
        }
        var dict = data as Dictionary<Object, Object>;
        var riderObj = dict["rider"];
        if (riderObj instanceof Dictionary) {
            var riderDict = riderObj as Dictionary<Object, Object>;
            return riderDict["finishedAt"] != null;
        }
        return false;
    }

    //! Called once per second from DataField.compute(info) with extracted sensor readings.
    public function onComputeTick(
        tickMs as Long,
        timerOn as Boolean,
        fix as CgelFix,
        eleM as Float?,
        speedMps as Float?,
        headingRad as Float?,
        hrBpm as Number?,
        powerW as Number?,
        cadenceRpm as Number?
    ) as Void {
        _lastTickMs = tickMs;
        if (_http.isBackgroundOnly()) {
            _http.checkTimeout(getNowMs());
        }
        var p = _pairing;
        if (p == null || _authRejected || _ended) {
            return;
        }

        evaluateEnded();
        if (_ended) {
            return;
        }

        var nowMs = getNowMs();
        if (!CgelLogic.isWithinUploadWindow(nowMs, p.startsAtMs, p.endsAtMs)) {
            return;
        }

        // Wait out server-requested ride_not_live pause (60s) before retrying.
        var notLiveUntil = _notLiveUntilTickMs;
        if (notLiveUntil != null) {
            if (tickMs < notLiveUntil) {
                return;
            }
            _notLiveUntilTickMs = null;
            _nextSampleTickMs = null;
            _nextUploadTickMs = null;
        }

        var lat = fix.lat;
        var lng = fix.lng;
        var locationAccuracy = fix.accuracy;

        // Rider clicked "完成約騎": stop sampling & keep queue empty; probe with at most 1 latest point every 60s (or 5 min on CIQ 3.x).
        if (_riderFinished) {
            var nextProbe = _nextFinishProbeTickMs;
            if (timerOn &&
                !isHttpBusy() &&
                (nextProbe == null || tickMs >= nextProbe) &&
                isPhoneConnected() &&
                _http.ready(nowMs) &&
                CgelLogic.isLocationQualityAcceptable(locationAccuracy) &&
                CgelLogic.isValidLatLng(lat, lng)) {
                var probeReport = CgelLogic.buildTelemetryReportDict(
                    nowMs,
                    lat as Double,
                    lng as Double,
                    CgelLogic.sanitizeEleM(eleM),
                    CgelLogic.sanitizeSpeedMps(speedMps),
                    CgelLogic.radiansToHeadingDeg(headingRad),
                    CgelLogic.sanitizeIntRange(hrBpm, 20, 250),
                    CgelLogic.sanitizeIntRange(powerW, 0, 2500),
                    CgelLogic.sanitizeIntRange(cadenceRpm, 0, 250)
                );
                startProbeUpload(p, tickMs, probeReport);
            }
            return;
        }

        // Sample approximately every 2.5s (15s on CIQ 3.x) ONLY when activity timer is ON.
        var sampleInterval = _http.isBackgroundOnly() ? CgelLogic.CIQ3_SAMPLE_INTERVAL_MS : CgelLogic.SAMPLE_INTERVAL_MS;
        if (timerOn) {
            if (_nextSampleTickMs == null || tickMs >= _nextSampleTickMs) {
                if (CgelLogic.isLocationQualityAcceptable(locationAccuracy) &&
                    CgelLogic.isValidLatLng(lat, lng)) {
                    _queue.enqueue(
                        nowMs,
                        lat as Double,
                        lng as Double,
                        CgelLogic.sanitizeEleM(eleM),
                        CgelLogic.sanitizeSpeedMps(speedMps),
                        CgelLogic.radiansToHeadingDeg(headingRad),
                        CgelLogic.sanitizeIntRange(hrBpm, 20, 250),
                        CgelLogic.sanitizeIntRange(powerW, 0, 2500),
                        CgelLogic.sanitizeIntRange(cadenceRpm, 0, 250)
                    );
                    if (_nextSampleTickMs == null || (tickMs - _nextSampleTickMs) > (sampleInterval * 2l)) {
                        _nextSampleTickMs = tickMs + sampleInterval;
                    } else {
                        _nextSampleTickMs = _nextSampleTickMs + sampleInterval;
                    }
                }
            }
        }

        // Upload approximately every 10s (or every 5-min temporal slot on CIQ 3.x) when phone is connected and HTTP is idle.
        var nextUp = _nextUploadTickMs;
        if (_queue.size() > 0 &&
            !isHttpBusy() &&
            (nextUp == null || tickMs >= nextUp) &&
            isPhoneConnected() &&
            _http.ready(nowMs)) {
            startUpload(p, tickMs);
        }
    }

    //! Poll GET API.riderDash every DASH_POLL_MS (15s), sharing single-flight HTTP limit with uploads/pairing.
    //! Called after onComputeTick() so telemetry uploads always have priority on the same tick.
    public function onDashTick(tickMs as Long) as Void {
        _lastTickMs = tickMs;
        var p = _pairing;
        if (!supportsDashboard() || p == null || _authRejected || _ended) {
            return;
        }
        evaluateEnded();
        if (_ended) {
            return;
        }
        var nowMs = getNowMs();
        if (!CgelLogic.isWithinUploadWindow(nowMs, p.startsAtMs, p.endsAtMs)) {
            return;
        }
        if (isHttpBusy() || !isPhoneConnected()) {
            return;
        }
        var nextDash = _nextDashTickMs;
        if (nextDash != null && tickMs < nextDash) {
            return;
        }
        startDashPoll(p, tickMs);
    }

    private function startDashPoll(p as CgelLogic.PairingRecord, tickMs as Long) as Void {
        _dashInFlight = true;
        _dashInFlightEventId = p.eventId;
        _nextDashTickMs = tickMs + CgelDashLogic.DASH_POLL_MS;

        var url = CgelDashLogic.buildRiderDashUrl(p.serverUrl, p.eventId);
        var lastChatId = _dash.getLastChatId();
        var params = (lastChatId != null)
            ? ({ "afterChatId" => lastChatId } as Dictionary<Object, Object>)
            : null;
        _http.getJson(url, params, p.riderToken, method(:onDashResponse));
    }

    public function onDashResponse(responseCode as Number, data as Dictionary or String or Null) as Void {
        var reqEventId = _dashInFlightEventId;
        _dashInFlight = false;
        _dashInFlightEventId = null;

        var p = _pairing;
        if (p == null || reqEventId == null || !p.eventId.equals(reqEventId)) {
            return;
        }
        applyDashHttpResponse(responseCode, data, p);
    }

    //! Apply a chained riderDash response piggybacked onto a CIQ 3.x background wake-up.
    public function onBackgroundDashResponse(responseCode as Number, data as Dictionary or String or Null) as Void {
        var p = _pairing;
        if (p == null || _authRejected || _ended) {
            return;
        }
        applyDashHttpResponse(responseCode, data, p);
    }

    private function applyDashHttpResponse(
        responseCode as Number,
        data as Dictionary or String or Null,
        p as CgelLogic.PairingRecord
    ) as Void {
        if (_ended) {
            return;
        }

        if (responseCode == 200 && (data instanceof Dictionary)) {
            var dict = data as Dictionary<Object, Object>;
            _nextDashTickMs = _lastTickMs + CgelDashLogic.DASH_POLL_MS;

            // Update pairing record if host changed startsAt, endsAt, or status
            var newStartsAt = CgelLogic.toLongValue(dict["startsAt"]);
            var newEndsAt = CgelLogic.toLongValue(dict["endsAt"]);
            var newStatusObj = dict["status"];
            var pairingChanged = false;
            if (newStartsAt != null && newStartsAt != p.startsAtMs) {
                p.startsAtMs = newStartsAt;
                _notLiveUntilTickMs = null;
                pairingChanged = true;
            }
            if (newEndsAt != null && newEndsAt != p.endsAtMs) {
                p.endsAtMs = newEndsAt;
                pairingChanged = true;
            }
            if (newStatusObj instanceof String) {
                var stStr = newStatusObj as String;
                if (!stStr.equals(p.eventStatus)) {
                    p.eventStatus = stStr;
                    pairingChanged = true;
                }
                if (stStr.equals("ended")) {
                    markEnded();
                }
            }
            if (pairingChanged) {
                _store.savePairing(p);
            }

            evaluateEnded();
            if (!_ended) {
                _dash.applyResponse(dict, getNowMs(), _lastTickMs);
            }
            notifyChanged();
        } else if (responseCode == 401 || responseCode == 404 || responseCode == 403 || responseCode == 410) {
            _authRejected = true;
            _riderFinished = false;
            _notLiveUntilTickMs = null;
            _nextFinishProbeTickMs = null;
            _queue.clear();
            notifyChanged();
        } else {
            _nextDashTickMs = _lastTickMs + CgelDashLogic.DASH_POLL_MS;
        }
    }

    private function startUpload(p as CgelLogic.PairingRecord, tickMs as Long) as Void {
        var batch = _queue.peekBatch(CgelLogic.UPLOAD_BATCH_SIZE);
        if (batch.size() == 0) {
            return;
        }
        _uploadInFlight = true;
        _inFlightIsProbe = false;
        _inFlightCount = batch.size();
        _inFlightDroppedAtSend = _queue.getDroppedTotal();
        _inFlightEventId = p.eventId;
        _nextUploadTickMs = tickMs + CgelLogic.UPLOAD_INTERVAL_MS;

        var url = CgelLogic.buildTelemetryUrl(p.serverUrl, p.eventId);
        var body = CgelLogic.buildTelemetryBatchBody(batch);
        if (_http.isBackgroundOnly()) {
            _http.setNextDashFetch(
                CgelDashLogic.buildRiderDashUrl(p.serverUrl, p.eventId),
                null,
                _dash.getLastChatId(),
                method(:onBackgroundDashResponse)
            );
        }
        _http.postJson(url, body, p.riderToken, method(:onUploadResponse));
    }

    private function startProbeUpload(
        p as CgelLogic.PairingRecord,
        tickMs as Long,
        report as Dictionary<Object, Object>
    ) as Void {
        _uploadInFlight = true;
        _inFlightIsProbe = true;
        _inFlightCount = 0;
        _inFlightDroppedAtSend = _queue.getDroppedTotal();
        _inFlightEventId = p.eventId;
        _nextFinishProbeTickMs = tickMs + CgelLogic.FINISH_PROBE_INTERVAL_MS;

        var url = CgelLogic.buildTelemetryUrl(p.serverUrl, p.eventId);
        var body = CgelLogic.buildTelemetryBatchBody([report] as Array<Dictionary<Object, Object>>);
        _http.postJson(url, body, p.riderToken, method(:onUploadResponse));
    }

    public function onUploadResponse(responseCode as Number, data as Dictionary or String or Null) as Void {
        var wasProbe = _inFlightIsProbe;
        var sentCount = _inFlightCount;
        var droppedAtSend = _inFlightDroppedAtSend;
        var reqEventId = _inFlightEventId;

        _uploadInFlight = false;
        _inFlightIsProbe = false;
        _inFlightCount = 0;
        _inFlightEventId = null;

        var p = _pairing;
        if (p == null || reqEventId == null || !p.eventId.equals(reqEventId)) {
            return;
        }
        if (_ended) {
            return;
        }

        if (responseCode == 200) {
            if (!wasProbe) {
                _queue.acknowledgeSent(sentCount, droppedAtSend);
            }
            _riderFinished = false;
            _nextFinishProbeTickMs = null;
            _notLiveUntilTickMs = null;
            _consecutiveFailures = 0;
            _lastUploadSuccessMs = getNowMs();
            _nextUploadTickMs = _lastTickMs + CgelLogic.UPLOAD_INTERVAL_MS;

            if (data instanceof Dictionary) {
                var dict = data as Dictionary<Object, Object>;
                var statusObj = dict["status"];
                if (statusObj instanceof String && (statusObj as String).equals("ended")) {
                    markEnded();
                }
            }
        } else if (responseCode == 409) {
            handle409(data, p);
        } else if (responseCode == 401 || responseCode == 404 || responseCode == 403 || responseCode == 410) {
            _authRejected = true;
            _riderFinished = false;
            _notLiveUntilTickMs = null;
            _nextFinishProbeTickMs = null;
            _queue.clear();
        } else if (wasProbe) {
            // Probe failed (network/5xx/400): stay in riderFinished and wait next 60s probe.
            _nextFinishProbeTickMs = _lastTickMs + CgelLogic.FINISH_PROBE_INTERVAL_MS;
        } else if (responseCode == 400) {
            // Drop malformed batch so queue cannot deadlock, then backoff.
            _queue.acknowledgeSent(sentCount, droppedAtSend);
            _consecutiveFailures++;
            _nextUploadTickMs = _lastTickMs + CgelLogic.nextBackoffMs(_consecutiveFailures);
        } else {
            // Network / BLE / 5xx error: keep points queued and apply exponential backoff (10s..60s).
            _consecutiveFailures++;
            _nextUploadTickMs = _lastTickMs + CgelLogic.nextBackoffMs(_consecutiveFailures);
        }

        notifyChanged();
    }

    private function handle409(data as Object?, p as CgelLogic.PairingRecord) as Void {
        var kind = CgelLogic.classify409(data, getNowMs(), p.startsAtMs, p.endsAtMs);
        if (kind == CgelLogic.CONFLICT_RIDE_ENDED) {
            markEnded();
        } else if (kind == CgelLogic.CONFLICT_RIDE_NOT_LIVE) {
            // Event not live yet (e.g. host postponed startsAt or watch clock skew):
            // clear pre-start points and retry in 60s; do NOT mark ended.
            _queue.clear();
            _riderFinished = false;
            _nextFinishProbeTickMs = null;
            _consecutiveFailures = 0;
            _notLiveUntilTickMs = _lastTickMs + CgelLogic.NOT_LIVE_RETRY_MS;
        } else {
            // CONFLICT_RIDER_FINISHED: rider finished on web; stop sampling & clear queue,
            // do NOT persist to Storage, probe with 1 point every 60s in case rider resumes.
            _queue.clear();
            _riderFinished = true;
            _notLiveUntilTickMs = null;
            _consecutiveFailures = 0;
            _nextFinishProbeTickMs = _lastTickMs + CgelLogic.FINISH_PROBE_INTERVAL_MS;
        }
    }

    private function resetUploadState() as Void {
        _queue.clear();
        _nextSampleTickMs = null;
        _nextUploadTickMs = null;
        _notLiveUntilTickMs = null;
        _nextFinishProbeTickMs = null;
        _riderFinished = false;
        _uploadInFlight = false;
        _inFlightIsProbe = false;
        _inFlightCount = 0;
        _inFlightDroppedAtSend = 0l;
        _inFlightEventId = null;
        _consecutiveFailures = 0;
        _lastUploadSuccessMs = null;
        _dash.reset();
        _dashInFlight = false;
        _dashInFlightEventId = null;
        _nextDashTickMs = null;
    }

    private function evaluateEnded() as Void {
        var p = _pairing;
        if (p == null || _ended) {
            return;
        }
        if (_store.isEventEnded(p.eventId) ||
            p.eventStatus.equals("ended") ||
            CgelLogic.isEventTimeEnded(getNowMs(), p.endsAtMs)) {
            markEnded();
        }
    }

    protected function markEnded() as Void {
        if (_uploadInFlight && !_pairInFlight) {
            _http.cancel();
            _uploadInFlight = false;
        }
        _ended = true;
        _riderFinished = false;
        _notLiveUntilTickMs = null;
        _nextFinishProbeTickMs = null;
        _queue.clear();
        if (_pairing != null) {
            _store.markEventEnded(_pairing.eventId);
        }
    }

    public function getStatusKind() as StatusKind {
        var p = _pairing;
        if (_pairInFlight) {
            return STATUS_PAIRING;
        }
        if (_pairError) {
            return STATUS_PAIR_ERROR;
        }
        if (_configuredServerUrl == null && p == null) {
            return STATUS_NO_SERVER_URL;
        }
        if (p == null) {
            return STATUS_UNPAIRED;
        }
        evaluateEnded();
        if (_ended) {
            return STATUS_ENDED;
        }
        if (_authRejected) {
            return STATUS_REPAIR_REQUIRED;
        }
        if (_riderFinished) {
            return STATUS_RIDER_FINISHED;
        }
        var nowMs = getNowMs();
        var notLiveUntil = _notLiveUntilTickMs;
        if (CgelLogic.isBeforeUploadWindow(nowMs, p.startsAtMs) ||
            (notLiveUntil != null && _lastTickMs < notLiveUntil)) {
            return STATUS_WAITING_START;
        }
        if (!isPhoneConnected()) {
            return STATUS_PHONE_DISCONNECTED;
        }
        return STATUS_UPLOADING;
    }

    public function getStatusText() as String {
        var kind = getStatusKind();
        if (kind == STATUS_NO_SERVER_URL) {
            return "請設定伺服器網址";
        }
        if (kind == STATUS_UNPAIRED) {
            return "未配對";
        }
        if (kind == STATUS_PAIRING) {
            return "配對中…";
        }
        if (kind == STATUS_PAIR_ERROR) {
            return "配對碼錯誤";
        }
        if (kind == STATUS_ENDED) {
            return "已結束";
        }
        if (kind == STATUS_RIDER_FINISHED) {
            return "已完成約騎";
        }
        if (kind == STATUS_REPAIR_REQUIRED) {
            return "請重新配對";
        }
        if (kind == STATUS_WAITING_START) {
            var p = _pairing;
            if (p != null && CgelLogic.isBeforeUploadWindow(getNowMs(), p.startsAtMs)) {
                return "待開始 " + CgelLogic.formatHhMm(p.startsAtMs);
            }
            return "待開始";
        }
        if (kind == STATUS_PHONE_DISCONNECTED) {
            return "手機未連線";
        }
        // STATUS_UPLOADING
        var lastOk = _lastUploadSuccessMs;
        if (lastOk != null) {
            var ageSec = ((getNowMs() - lastOk) / 1000l).toNumber();
            if (ageSec < 0) {
                ageSec = 0;
            }
            if (ageSec >= 60) {
                return "● 已上傳 " + (ageSec / 60).toString() + " 分前";
            }
            return "● 已上傳 " + ageSec.toString() + " 秒前";
        }
        return "● 等待上傳";
    }

    //! Short status text for narrow half-page status bar (without leading dot).
    public function getCompactStatusText() as String {
        var kind = getStatusKind();
        if (kind == STATUS_NO_SERVER_URL) {
            return "無網址";
        }
        if (kind == STATUS_UNPAIRED) {
            return "未配對";
        }
        if (kind == STATUS_PAIRING) {
            return "配對中";
        }
        if (kind == STATUS_PAIR_ERROR) {
            return "配對錯";
        }
        if (kind == STATUS_ENDED) {
            return "已結束";
        }
        if (kind == STATUS_RIDER_FINISHED) {
            return "已完成";
        }
        if (kind == STATUS_REPAIR_REQUIRED) {
            return "重配對";
        }
        if (kind == STATUS_WAITING_START) {
            var p = _pairing;
            if (p != null && CgelLogic.isBeforeUploadWindow(getNowMs(), p.startsAtMs)) {
                return "待" + CgelLogic.formatHhMm(p.startsAtMs);
            }
            return "待開始";
        }
        if (kind == STATUS_PHONE_DISCONNECTED) {
            return "未連線";
        }
        // STATUS_UPLOADING
        var lastOk = _lastUploadSuccessMs;
        if (lastOk != null) {
            var ageSec = ((getNowMs() - lastOk) / 1000l).toNumber();
            if (ageSec < 0) {
                ageSec = 0;
            }
            if (ageSec >= 60) {
                return (ageSec / 60).toString() + "分前";
            }
            return ageSec.toString() + "秒前";
        }
        return "等待";
    }

    protected function notifyChanged() as Void {
        if (_onStateChanged != null) {
            _onStateChanged.invoke();
        }
    }
}
