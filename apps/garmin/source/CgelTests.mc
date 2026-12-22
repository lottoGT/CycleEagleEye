import Toybox.Lang;
import Toybox.Math;
import Toybox.Position;
import Toybox.System;
import Toybox.Test;

//! Connect IQ (:test) unit test suite for pure logic, queue, memory budget, and session state machine.

(:test)
class MockStore extends CgelStorageInterface {
    public var pairing as CgelLogic.PairingRecord?;
    public var endedIds as Array<String> = [] as Array<String>;

    public function initialize() {
        CgelStorageInterface.initialize();
    }

    public function loadPairing() as CgelLogic.PairingRecord? {
        return pairing;
    }

    public function savePairing(record as CgelLogic.PairingRecord?) as Void {
        pairing = record;
    }

    public function isEventEnded(eventId as String) as Boolean {
        for (var i = 0; i < endedIds.size(); i++) {
            if (endedIds[i].equals(eventId)) {
                return true;
            }
        }
        return false;
    }

    public function markEventEnded(eventId as String) as Void {
        if (!isEventEnded(eventId)) {
            endedIds.add(eventId);
        }
    }
}

(:test)
class MockHttpRequest {
    public var method as String;
    public var url as String;
    public var body as Dictionary<Object, Object>;
    public var params as Dictionary<Object, Object>?;
    public var bearerToken as String?;
    public var callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void;

    public function initialize(
        url as String,
        body as Dictionary<Object, Object>,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) {
        self.method = "POST";
        self.url = url;
        self.body = body;
        self.params = null;
        self.bearerToken = bearerToken;
        self.callback = callback;
    }

    public static function makeGet(
        url as String,
        params as Dictionary<Object, Object>?,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) as MockHttpRequest {
        var req = new MockHttpRequest(url, {} as Dictionary<Object, Object>, bearerToken, callback);
        req.method = "GET";
        req.params = params;
        return req;
    }
}

(:test)
class MockHttpClient extends CgelHttpInterface {
    public var requests as Array<MockHttpRequest> = [] as Array<MockHttpRequest>;
    public var backgroundOnly as Boolean = false;
    public var lastDashBase as String? = null;

    public function initialize() {
        CgelHttpInterface.initialize();
    }

    public function isBackgroundOnly() as Boolean {
        return backgroundOnly;
    }

    public function setNextDashFetch(
        url as String?,
        dashBase as String?,
        afterChatId as String?,
        callback as (Method(responseCode as Number, data as Dictionary or String or Null) as Void)?
    ) as Void {
        lastDashBase = dashBase;
    }

    public function postJson(
        url as String,
        body as Dictionary<Object, Object>,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) as Void {
        requests.add(new MockHttpRequest(url, body, bearerToken, callback));
    }

    public function getJson(
        url as String,
        params as Dictionary<Object, Object>?,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) as Void {
        requests.add(MockHttpRequest.makeGet(url, params, bearerToken, callback));
    }

    public function respondLast(code as Number, data as Dictionary<Object, Object> or String or Null) as Void {
        var req = requests[requests.size() - 1];
        req.callback.invoke(code, data as Dictionary or String or Null);
    }
}

(:test)
class TestClock {
    public var nowMs as Long;
    public var phoneConnected as Boolean = true;

    public function initialize(startMs as Long) {
        nowMs = startMs;
    }

    public function getNowMs() as Long {
        return nowMs;
    }

    public function isPhoneConnected() as Boolean {
        return phoneConnected;
    }

    public static function makePairResponseDict(
        eventId as String,
        token as String,
        startsAtMs as Long,
        endsAtMs as Long,
        status as String
    ) as Dictionary<Object, Object> {
        return {
            "riderToken" => token,
            "eventId" => eventId,
            "rider" => {
                "id" => "r_1",
                "name" => "小明"
            },
            "event" => {
                "id" => eventId,
                "startsAt" => startsAtMs,
                "endsAt" => endsAtMs,
                "status" => status
            }
        } as Dictionary<Object, Object>;
    }
}

(:test)
function testUrlAndPairingCodeNormalization(logger as Test.Logger) as Boolean {
    Test.assertEqualMessage("https://ride.example.com", CgelLogic.normalizeServerUrl("  https://ride.example.com///  "), "https normalize");
    Test.assertEqualMessage("http://127.0.0.1:3350", CgelLogic.normalizeServerUrl("http://127.0.0.1:3350/"), "http normalize");
    Test.assertMessage(CgelLogic.normalizeServerUrl("") == null, "empty url");
    Test.assertMessage(CgelLogic.normalizeServerUrl("   ") == null, "blank url");
    Test.assertMessage(CgelLogic.normalizeServerUrl("ftp://example.com") == null, "non-http scheme");
    Test.assertMessage(CgelLogic.normalizeServerUrl("https://") == null, "bare https");

    Test.assertEqualMessage("012345", CgelLogic.normalizePairingCode(" 012345 "), "valid 6 digits with leading zero");
    Test.assertMessage(CgelLogic.normalizePairingCode("12345") == null, "5 digits rejected");
    Test.assertMessage(CgelLogic.normalizePairingCode("1234567") == null, "7 digits rejected");
    Test.assertMessage(CgelLogic.normalizePairingCode("12a456") == null, "non-digit rejected");

    Test.assertEqualMessage("https://ride.example.com/api/pair", CgelLogic.buildPairUrl("https://ride.example.com"), "pair url");
    Test.assertEqualMessage(
        "https://ride.example.com/api/events/evt_42/telemetry",
        CgelLogic.buildTelemetryUrl("https://ride.example.com", "evt_42"),
        "telemetry url"
    );
    return true;
}

(:test)
function testNowMsLongNoOverflow(logger as Test.Logger) as Boolean {
    // 2026-12-03T02:00:00Z = 1796263200s -> 1796263200000 ms (> 2^31 - 1)
    var ms = CgelLogic.nowMsFromSec(1796263200);
    Test.assertEqualMessage(1796263200000l, ms, "2026 epoch ms must not overflow 32-bit");
    Test.assertMessage(ms > 2147483647l, "must exceed 32-bit max");

    // Year 2035
    var ms2035 = CgelLogic.nowMsFromSec(2050000000);
    Test.assertEqualMessage(2050000000000l, ms2035, "2035 epoch ms must not overflow");
    return true;
}

(:test)
function testRadiansToHeadingDeg(logger as Test.Logger) as Boolean {
    Test.assertMessage(CgelLogic.radiansToHeadingDeg(null) == null, "null heading stays null");

    var h0 = CgelLogic.radiansToHeadingDeg(0.0f);
    Test.assertMessage(h0 != null && h0 >= 0.0f && h0 < 0.01f, "0 rad -> 0 deg");

    var h90 = CgelLogic.radiansToHeadingDeg((Math.PI / 2.0d).toFloat());
    Test.assertMessage(h90 != null && h90 > 89.9f && h90 < 90.1f, "pi/2 -> 90 deg");

    var h180 = CgelLogic.radiansToHeadingDeg(Math.PI.toFloat());
    Test.assertMessage(h180 != null && h180 > 179.9f && h180 < 180.1f, "pi -> 180 deg");

    var h270 = CgelLogic.radiansToHeadingDeg((-Math.PI / 2.0d).toFloat());
    Test.assertMessage(h270 != null && h270 > 269.9f && h270 < 270.1f, "-pi/2 -> 270 deg");

    var h360 = CgelLogic.radiansToHeadingDeg((Math.PI * 2.0d).toFloat());
    Test.assertMessage(h360 != null && (h360 < 0.01f || h360 > 359.99f), "2pi wraps to 0 deg");
    return true;
}

(:test)
function testUploadWindowAndBackoff(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l; // +2h

    Test.assertMessage(CgelLogic.isBeforeUploadWindow(startsAt - 1800001l, startsAt), "30m+1ms before is before window");
    Test.assertMessage(!CgelLogic.isWithinUploadWindow(startsAt - 1800001l, startsAt, endsAt), "outside before window");

    Test.assertMessage(!CgelLogic.isBeforeUploadWindow(startsAt - 1800000l, startsAt), "exact -30m opens window");
    Test.assertMessage(CgelLogic.isWithinUploadWindow(startsAt - 1800000l, startsAt, endsAt), "within at -30m");
    Test.assertMessage(CgelLogic.isWithinUploadWindow(startsAt + 1000l, startsAt, endsAt), "within during ride");

    Test.assertMessage(CgelLogic.isEventTimeEnded(endsAt, endsAt), "ended at endsAt");
    Test.assertMessage(!CgelLogic.isWithinUploadWindow(endsAt, startsAt, endsAt), "outside at endsAt");

    Test.assertEqualMessage(10000l, CgelLogic.nextBackoffMs(1), "backoff 1 = 10s");
    Test.assertEqualMessage(20000l, CgelLogic.nextBackoffMs(2), "backoff 2 = 20s");
    Test.assertEqualMessage(40000l, CgelLogic.nextBackoffMs(3), "backoff 3 = 40s");
    Test.assertEqualMessage(60000l, CgelLogic.nextBackoffMs(4), "backoff 4 = 60s cap");
    Test.assertEqualMessage(60000l, CgelLogic.nextBackoffMs(10), "backoff 10 = 60s cap");
    return true;
}

(:test)
function testTelemetryReportJsonOmitsNulls(logger as Test.Logger) as Boolean {
    var full = CgelLogic.buildTelemetryReportDict(
        1796263200000l,
        24.1477d,
        120.6736d,
        123.5f,
        8.5f,
        90.0f,
        152,
        240,
        88
    );
    Test.assertEqualMessage(1796263200000l, full["ts"], "ts");
    Test.assertEqualMessage("garmin", full["source"], "source");
    Test.assertEqualMessage(152, full["hrBpm"], "hrBpm");
    Test.assertEqualMessage(240, full["powerW"], "powerW");
    Test.assertEqualMessage(88, full["cadenceRpm"], "cadenceRpm");
    Test.assertMessage(!full.hasKey("accuracyM"), "accuracyM must be omitted");

    var minimal = CgelLogic.buildTelemetryReportDict(
        1796263200000l,
        24.1477d,
        120.6736d,
        null,
        null,
        null,
        null,
        null,
        null
    );
    Test.assertEqualMessage(4, minimal.size(), "minimal report must only contain ts, lat, lng, source");
    Test.assertMessage(!minimal.hasKey("hrBpm"), "missing hrBpm omitted");
    Test.assertMessage(!minimal.hasKey("powerW"), "missing powerW omitted");
    Test.assertMessage(!minimal.hasKey("cadenceRpm"), "missing cadenceRpm omitted");
    Test.assertMessage(!minimal.hasKey("eleM"), "missing eleM omitted");
    Test.assertMessage(!minimal.hasKey("speedMps"), "missing speedMps omitted");
    Test.assertMessage(!minimal.hasKey("headingDeg"), "missing headingDeg omitted");

    var batchBody = CgelLogic.buildTelemetryBatchBody([minimal] as Array<Dictionary<Object, Object>>);
    Test.assertMessage(batchBody.hasKey("reports"), "batch body has reports key");
    return true;
}

(:test)
function testQueueCapacity240AndEvictionWhileInFlight(logger as Test.Logger) as Boolean {
    var q = new TelemetryQueue(240);
    for (var i = 1; i <= 250; i++) {
        q.enqueue(i.toLong() * 1000l, 24.0d, 120.0d, 100.0f, 8.0f, 90.0f, 150, 200, 85);
    }
    Test.assertEqualMessage(240, q.size(), "capped at 240");
    Test.assertEqualMessage(10l, q.getDroppedTotal(), "dropped 10 oldest");

    var droppedAtSend = q.getDroppedTotal();
    var batch = q.peekBatch(50);
    Test.assertEqualMessage(50, batch.size(), "batch capped at 50");
    Test.assertEqualMessage(11000l, batch[0]["ts"], "oldest remaining is #11");

    // Simulate 5 more arrivals while request is in flight (evicting #11..#15)
    for (var j = 251; j <= 255; j++) {
        q.enqueue(j.toLong() * 1000l, 24.0d, 120.0d, 100.0f, 8.0f, 90.0f, 150, 200, 85);
    }
    Test.assertEqualMessage(15l, q.getDroppedTotal(), "5 more evicted while in flight");

    // Acknowledge sent 50 -> should only drop remaining 45 (#16..#60)
    q.acknowledgeSent(50, droppedAtSend);
    Test.assertEqualMessage(195, q.size(), "240 - 45 = 195 remaining");
    var nextBatch = q.peekBatch(1);
    Test.assertEqualMessage(61000l, nextBatch[0]["ts"], "next oldest must be #61");
    return true;
}

(:test)
function testWorstCaseMemoryBudget(logger as Test.Logger) as Boolean {
    var before = System.getSystemStats().usedMemory;
    var q = new TelemetryQueue(240);
    var afterAlloc = System.getSystemStats().usedMemory;
    for (var i = 0; i < 240; i++) {
        q.enqueue(
            1796263200000l + (i.toLong() * 2500l),
            24.1477d + (i.toDouble() * 0.0001d),
            120.6736d + (i.toDouble() * 0.0001d),
            350.5f,
            9.2f,
            135.0f,
            162,
            245,
            92
        );
    }
    var afterFill = System.getSystemStats().usedMemory;
    var batch = q.peekBatch(CgelLogic.UPLOAD_BATCH_SIZE);
    var body = CgelLogic.buildTelemetryBatchBody(batch);
    var stats = System.getSystemStats();
    var queueBytes = afterFill - before;
    var batchBytes = stats.usedMemory - afterFill;
    logger.debug(
        "Memory delta: emptyQ=" + (afterAlloc - before).toString() +
        "B, full240Q=" + queueBytes.toString() +
        "B, batch25=" + batchBytes.toString() +
        "B, totalDelta=" + (stats.usedMemory - before).toString() +
        "B (testVmUsed=" + stats.usedMemory.toString() + ")"
    );
    Test.assertMessage(body.hasKey("reports"), "batch body built");
    // DataField limit is 128KB (131072B); full 240 queue + 25-item upload batch must stay well below 64KB
    Test.assertMessage((stats.usedMemory - before) < 65536, "queue+batch25 delta must stay under 64KB");
    return true;
}

(:test)
function testPairingSuccessAndFailurePreservesPrevious(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;
    var clock = new TestClock(startsAt + 60000l);
    var store = new MockStore();
    var http = new MockHttpClient();
    var session = new CgelSession(store, http, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);

    // No serverUrl
    session.syncSettings("", "");
    Test.assertEqualMessage("請設定伺服器網址", session.getStatusText(), "no serverUrl status");

    // Valid serverUrl, no pairing code
    session.syncSettings("https://ride.example.com/", "");
    Test.assertEqualMessage("未配對", session.getStatusText(), "unpaired status");

    // Enter valid 6-digit pairing code
    session.syncSettings("https://ride.example.com", "123456");
    Test.assertEqualMessage(1, http.requests.size(), "pair request sent");
    Test.assertEqualMessage("https://ride.example.com/api/pair", http.requests[0].url, "pair endpoint");
    Test.assertEqualMessage("123456", http.requests[0].body["pairingCode"], "pair code body");

    http.respondLast(200, TestClock.makePairResponseDict("evt_1", "tok_1", startsAt, endsAt, "live"));
    var pairedMem = session.getPairing();
    var pairedStore = store.pairing;
    Test.assertMessage(pairedMem != null, "paired in memory");
    Test.assertMessage(pairedStore != null, "paired in store");
    if (pairedStore != null) {
        Test.assertEqualMessage("evt_1", pairedStore.eventId, "eventId saved");
        Test.assertEqualMessage("tok_1", pairedStore.riderToken, "token saved");
    }

    // Enter wrong 6-digit code -> 404 -> shows error, preserves previous pairing!
    session.syncSettings("https://ride.example.com", "999999");
    Test.assertEqualMessage(2, http.requests.size(), "second pair request sent");
    http.respondLast(404, { "error" => "pairing_not_found" } as Dictionary<Object, Object>);
    Test.assertEqualMessage("配對碼錯誤", session.getStatusText(), "pair error status");
    var preservedMem = session.getPairing();
    var preservedStore = store.pairing;
    Test.assertMessage(preservedMem != null && preservedMem.eventId.equals("evt_1"), "previous pairing preserved in memory");
    Test.assertMessage(preservedStore != null && preservedStore.eventId.equals("evt_1"), "previous pairing preserved in store");

    // Reverting code back to already-paired code clears error without redundant POST
    session.syncSettings("https://ride.example.com", "123456");
    Test.assertEqualMessage(2, http.requests.size(), "no redundant pair request");
    Test.assertEqualMessage(CgelSession.STATUS_UPLOADING, session.getStatusKind(), "back to active");
    return true;
}

(:test)
function testSamplingSingleFlightOfflineAndBackoff(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;
    // Start 45 minutes before event -> outside upload window
    var clock = new TestClock(startsAt - 2700000l);
    var store = new MockStore();
    var http = new MockHttpClient();
    var session = new CgelSession(store, http, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);

    session.syncSettings("https://ride.example.com", "123456");
    http.respondLast(200, TestClock.makePairResponseDict("evt_2", "tok_2", startsAt, endsAt, "scheduled"));
    Test.assertEqualMessage(CgelSession.STATUS_WAITING_START, session.getStatusKind(), "before window = waiting start");
    Test.assertMessage(session.getStatusText().find("待開始 ") == 0, "waiting start text format");

    // Tick before window: must NOT sample or send
    session.onComputeTick(1000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 1.0f, 145, 220, 90);
    Test.assertEqualMessage(0, session.getQueuedCount(), "no sample before window");
    Test.assertEqualMessage(1, http.requests.size(), "no upload before window");

    // Enter upload window
    clock.nowMs = startsAt + 10000l;

    // Timer OFF -> must NOT sample
    session.onComputeTick(2000l, false, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 1.0f, 145, 220, 90);
    Test.assertEqualMessage(0, session.getQueuedCount(), "no sample when timer off");

    // Poor GPS accuracy -> must NOT sample
    session.onComputeTick(3000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_POOR), 100.0f, 8.0f, 1.0f, 145, 220, 90);
    Test.assertEqualMessage(0, session.getQueuedCount(), "no sample on poor GPS");

    // Phone disconnected -> accumulates samples, does NOT send HTTP
    clock.phoneConnected = false;
    Test.assertEqualMessage("手機未連線", session.getStatusText(), "phone disconnected status");
    session.onComputeTick(4000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 1.57f, 145, 220, 90);
    Test.assertEqualMessage(1, session.getQueuedCount(), "1st sample queued offline");
    // 1 second later (< 2.5s) -> does not sample yet
    session.onComputeTick(5000l, true, new CgelFix(24.11d, 120.61d, Position.QUALITY_GOOD), 101.0f, 8.1f, 1.57f, 146, 225, 91);
    Test.assertEqualMessage(1, session.getQueuedCount(), "not sampled at +1s");
    // 3 seconds later (>= 2.5s) -> samples 2nd point
    clock.nowMs += 3000l;
    session.onComputeTick(7000l, true, new CgelFix(24.12d, 120.62d, Position.QUALITY_GOOD), 102.0f, 8.2f, 1.57f, null, null, null);
    Test.assertEqualMessage(2, session.getQueuedCount(), "2nd sample queued at +3s");
    Test.assertEqualMessage(1, http.requests.size(), "still no upload while phone disconnected");

    // Phone reconnects -> sends 1 single-flight POST
    clock.phoneConnected = true;
    session.onComputeTick(8000l, true, new CgelFix(24.12d, 120.62d, Position.QUALITY_GOOD), 102.0f, 8.2f, 1.57f, 147, 230, 90);
    Test.assertEqualMessage(2, http.requests.size(), "upload started");
    Test.assertEqualMessage("Bearer tok_2", http.requests[1].bearerToken != null ? "Bearer " + http.requests[1].bearerToken : "", "bearer token passed");
    Test.assertMessage(session.isUploadInFlight(), "in-flight true");

    // Another tick 15s later while still in flight -> must NOT send concurrent request!
    clock.nowMs += 15000l;
    session.onComputeTick(23000l, true, new CgelFix(24.13d, 120.63d, Position.QUALITY_GOOD), 103.0f, 8.3f, 1.57f, 148, 235, 90);
    Test.assertEqualMessage(2, http.requests.size(), "single-flight prevents concurrent upload");
    Test.assertEqualMessage(3, session.getQueuedCount(), "3rd sample queued while in flight");

    // Simulate network error -> keeps all 3 queued, applies 10s backoff
    http.respondLast(-104, null);
    Test.assertEqualMessage(3, session.getQueuedCount(), "failed upload keeps queued points");
    Test.assertEqualMessage(1, session.getConsecutiveFailures(), "1 failure");

    // 5s later (< 10s backoff) -> must NOT retry yet
    session.onComputeTick(28000l, false, new CgelFix(null, null, null), null, null, null, null, null, null);
    Test.assertEqualMessage(2, http.requests.size(), "respects 10s backoff");

    // 11s later (>= 10s backoff) -> retries!
    session.onComputeTick(34000l, false, new CgelFix(null, null, null), null, null, null, null, null, null);
    Test.assertEqualMessage(3, http.requests.size(), "retried after 10s backoff");

    // Succeed -> drains queue, updates status text with elapsed seconds
    http.respondLast(200, { "accepted" => 3, "status" => "live" } as Dictionary<Object, Object>);
    Test.assertEqualMessage(0, session.getQueuedCount(), "queue drained after 200");
    Test.assertEqualMessage(0, session.getConsecutiveFailures(), "failures reset");
    clock.nowMs += 12000l;
    Test.assertEqualMessage("● 已上傳 12 秒前", session.getStatusText(), "status shows 12s ago");
    return true;
}

(:test)
function testStopOnEnd409StatusEndedTimeUpAndReboot(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;

    // --- Case A: Server returns 409 ride_ended (ApiError format) ---
    var clockA = new TestClock(startsAt + 10000l);
    var storeA = new MockStore();
    var httpA = new MockHttpClient();
    var sessionA = new CgelSession(storeA, httpA, clockA.method(:getNowMs), clockA.method(:isPhoneConnected), null);
    sessionA.syncSettings("https://ride.example.com", "111111");
    httpA.respondLast(200, TestClock.makePairResponseDict("evt_409", "tok_a", startsAt, endsAt, "live"));
    sessionA.onComputeTick(1000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(2, httpA.requests.size(), "upload sent before 409");
    httpA.respondLast(409, { "error" => { "code" => "ride_ended", "message" => "活動已結束" } } as Dictionary<Object, Object>);

    Test.assertMessage(sessionA.isEnded(), "ended on 409");
    Test.assertEqualMessage(0, sessionA.getQueuedCount(), "queue cleared on 409");
    Test.assertMessage(storeA.isEventEnded("evt_409"), "persisted ended in store");
    Test.assertEqualMessage("已結束", sessionA.getStatusText(), "status 已結束");

    // Subsequent ticks send zero requests
    sessionA.onComputeTick(20000l, true, new CgelFix(24.2d, 120.7d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(2, httpA.requests.size(), "no requests after 409");

    // Simulated reboot: brand new CgelSession with same store stays ended!
    var httpReboot = new MockHttpClient();
    var rebooted = new CgelSession(storeA, httpReboot, clockA.method(:getNowMs), clockA.method(:isPhoneConnected), null);
    Test.assertMessage(rebooted.isEnded(), "stays ended after reboot");
    Test.assertEqualMessage("已結束", rebooted.getStatusText(), "status 已結束 after reboot");
    rebooted.onComputeTick(1000l, true, new CgelFix(24.2d, 120.7d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(0, httpReboot.requests.size(), "zero requests after reboot");

    // --- Case B: 200 response with status: "ended" ---
    var clockB = new TestClock(startsAt + 10000l);
    var storeB = new MockStore();
    var httpB = new MockHttpClient();
    var sessionB = new CgelSession(storeB, httpB, clockB.method(:getNowMs), clockB.method(:isPhoneConnected), null);
    sessionB.syncSettings("https://ride.example.com", "222222");
    httpB.respondLast(200, TestClock.makePairResponseDict("evt_st", "tok_b", startsAt, endsAt, "live"));
    sessionB.onComputeTick(1000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    httpB.respondLast(200, { "accepted" => 1, "status" => "ended" } as Dictionary<Object, Object>);
    Test.assertMessage(sessionB.isEnded(), "ended on status=ended");
    Test.assertMessage(storeB.isEventEnded("evt_st"), "persisted ended for status=ended");

    // --- Case C: Watch clock passes endsAt offline ---
    var clockC = new TestClock(startsAt + 10000l);
    clockC.phoneConnected = false;
    var storeC = new MockStore();
    var httpC = new MockHttpClient();
    var sessionC = new CgelSession(storeC, httpC, clockC.method(:getNowMs), clockC.method(:isPhoneConnected), null);
    sessionC.syncSettings("https://ride.example.com", "333333");
    httpC.respondLast(200, TestClock.makePairResponseDict("evt_time", "tok_c", startsAt, endsAt, "live"));
    sessionC.onComputeTick(1000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(1, sessionC.getQueuedCount(), "1 sample buffered offline");

    clockC.nowMs = endsAt + 1000l;
    sessionC.onComputeTick(5000l, true, new CgelFix(24.2d, 120.7d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertMessage(sessionC.isEnded(), "ended by local clock offline");
    Test.assertEqualMessage(0, sessionC.getQueuedCount(), "queue cleared when time up");
    Test.assertMessage(storeC.isEventEnded("evt_time"), "persisted ended when time up");

    // Reconnecting phone after time up must NOT send anything
    clockC.phoneConnected = true;
    sessionC.onComputeTick(20000l, true, new CgelFix(24.3d, 120.8d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(1, httpC.requests.size(), "zero telemetry sent after time up");

    // --- Case D: 401 and 404 -> 請重新配對 ---
    var clockD = new TestClock(startsAt + 10000l);
    var storeD = new MockStore();
    var httpD = new MockHttpClient();
    var sessionD = new CgelSession(storeD, httpD, clockD.method(:getNowMs), clockD.method(:isPhoneConnected), null);
    sessionD.syncSettings("https://ride.example.com", "444444");
    httpD.respondLast(200, TestClock.makePairResponseDict("evt_401", "tok_d", startsAt, endsAt, "live"));
    sessionD.onComputeTick(1000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    httpD.respondLast(401, null);
    Test.assertEqualMessage("請重新配對", sessionD.getStatusText(), "401 shows 請重新配對");
    Test.assertEqualMessage(0, sessionD.getQueuedCount(), "401 clears queue");
    sessionD.onComputeTick(20000l, true, new CgelFix(24.2d, 120.7d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(2, httpD.requests.size(), "stops uploading after 401");

    // 404 also shows 請重新配對 and stops uploading
    var storeE = new MockStore();
    var httpE = new MockHttpClient();
    var sessionE = new CgelSession(storeE, httpE, clockD.method(:getNowMs), clockD.method(:isPhoneConnected), null);
    sessionE.syncSettings("https://ride.example.com", "555555");
    httpE.respondLast(200, TestClock.makePairResponseDict("evt_404", "tok_e", startsAt, endsAt, "live"));
    sessionE.onComputeTick(1000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    httpE.respondLast(404, null);
    Test.assertEqualMessage("請重新配對", sessionE.getStatusText(), "404 shows 請重新配對");
    Test.assertEqualMessage(0, sessionE.getQueuedCount(), "404 clears queue");
    sessionE.onComputeTick(20000l, true, new CgelFix(24.2d, 120.7d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(2, httpE.requests.size(), "stops uploading after 404");

    return true;
}

(:test)
function testClassify409BodyAndNullFallback(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;
    var inWindow = startsAt + 60000l;
    var beforeWindow = startsAt - 2400000l; // -40m
    var afterEnd = endsAt + 1000l;

    // ApiError body extraction
    var bodyEnded = { "error" => { "code" => "ride_ended", "message" => "ended" } } as Dictionary<Object, Object>;
    var bodyNotLive = { "error" => { "code" => "ride_not_live", "message" => "not live" } } as Dictionary<Object, Object>;
    var bodyFinished = { "error" => { "code" => "rider_finished", "message" => "finished" } } as Dictionary<Object, Object>;

    Test.assertEqualMessage("ride_ended", CgelLogic.extractApiErrorCode(bodyEnded), "extract ride_ended");
    Test.assertEqualMessage("ride_not_live", CgelLogic.extractApiErrorCode(bodyNotLive), "extract ride_not_live");
    Test.assertEqualMessage("rider_finished", CgelLogic.extractApiErrorCode(bodyFinished), "extract rider_finished");
    Test.assertMessage(CgelLogic.extractApiErrorCode(null) == null, "null body -> null code");

    // With response body: error.code takes precedence regardless of local clock
    Test.assertEqualMessage(CgelLogic.CONFLICT_RIDE_ENDED, CgelLogic.classify409(bodyEnded, inWindow, startsAt, endsAt), "body ride_ended");
    Test.assertEqualMessage(CgelLogic.CONFLICT_RIDE_NOT_LIVE, CgelLogic.classify409(bodyNotLive, inWindow, startsAt, endsAt), "body ride_not_live");
    Test.assertEqualMessage(CgelLogic.CONFLICT_RIDER_FINISHED, CgelLogic.classify409(bodyFinished, inWindow, startsAt, endsAt), "body rider_finished");

    // Without response body (data == null): infer from local clock
    Test.assertEqualMessage(CgelLogic.CONFLICT_RIDE_ENDED, CgelLogic.classify409(null, afterEnd, startsAt, endsAt), "null body + after end -> ended");
    Test.assertEqualMessage(CgelLogic.CONFLICT_RIDE_NOT_LIVE, CgelLogic.classify409(null, beforeWindow, startsAt, endsAt), "null body + before window -> not_live");
    Test.assertEqualMessage(CgelLogic.CONFLICT_RIDER_FINISHED, CgelLogic.classify409(null, inWindow, startsAt, endsAt), "null body + in window -> rider_finished");
    return true;
}

(:test)
function test409RideNotLiveClearsQueueAndRetriesAfter60s(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;
    var clock = new TestClock(startsAt + 10000l);
    var store = new MockStore();
    var http = new MockHttpClient();
    var session = new CgelSession(store, http, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);

    session.syncSettings("https://ride.example.com", "123456");
    http.respondLast(200, TestClock.makePairResponseDict("evt_nl", "tok_nl", startsAt, endsAt, "live"));

    // Send 1st upload, server replies 409 ride_not_live (e.g., host moved startsAt later)
    session.onComputeTick(1000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(2, http.requests.size(), "initial upload sent");
    http.respondLast(409, { "error" => { "code" => "ride_not_live", "message" => "not live" } } as Dictionary<Object, Object>);

    Test.assertMessage(!session.isEnded(), "ride_not_live must NOT mark ended");
    Test.assertMessage(!store.isEventEnded("evt_nl"), "ride_not_live must NOT write ended to Storage");
    Test.assertEqualMessage(0, session.getQueuedCount(), "ride_not_live clears queue");
    Test.assertEqualMessage(CgelSession.STATUS_WAITING_START, session.getStatusKind(), "shows waiting start");

    // 30s later (< 60s): no sampling, no upload
    clock.nowMs += 30000l;
    session.onComputeTick(31000l, true, new CgelFix(24.11d, 120.61d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(0, session.getQueuedCount(), "no sampling during 60s not_live pause");
    Test.assertEqualMessage(2, http.requests.size(), "no upload during 60s not_live pause");

    // 61s later (>= 60s): resumes sampling and sends retry upload
    clock.nowMs += 31000l;
    session.onComputeTick(62000l, true, new CgelFix(24.12d, 120.62d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(3, http.requests.size(), "retries upload after 60s");
    http.respondLast(200, { "accepted" => 1, "status" => "live" } as Dictionary<Object, Object>);
    Test.assertEqualMessage(CgelSession.STATUS_UPLOADING, session.getStatusKind(), "recovered to uploading");
    Test.assertEqualMessage(0, session.getQueuedCount(), "queue drained after recovery");
    return true;
}

(:test)
function test409RiderFinishedProbesEvery60sAndRecovers(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;
    var clock = new TestClock(startsAt + 10000l);
    var store = new MockStore();
    var http = new MockHttpClient();
    var session = new CgelSession(store, http, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);

    session.syncSettings("https://ride.example.com", "654321");
    http.respondLast(200, TestClock.makePairResponseDict("evt_fin", "tok_fin", startsAt, endsAt, "live"));

    // Send upload, server replies 409 rider_finished
    session.onComputeTick(1000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(2, http.requests.size(), "upload sent");
    http.respondLast(409, { "error" => { "code" => "rider_finished", "message" => "finished" } } as Dictionary<Object, Object>);

    Test.assertMessage(!session.isEnded(), "rider_finished must NOT mark ended");
    Test.assertMessage(session.isRiderFinished(), "riderFinished flag set");
    Test.assertMessage(!store.isEventEnded("evt_fin"), "rider_finished must NOT write ended to Storage");
    Test.assertEqualMessage(0, session.getQueuedCount(), "rider_finished clears queue");
    Test.assertEqualMessage("已完成約騎", session.getStatusText(), "status shows 已完成約騎");

    // Before 60s (+30s, +59s): must NOT sample or send
    clock.nowMs += 30000l;
    session.onComputeTick(31000l, true, new CgelFix(24.11d, 120.61d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    clock.nowMs += 29000l;
    session.onComputeTick(60000l, true, new CgelFix(24.12d, 120.62d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(0, session.getQueuedCount(), "queue stays 0 while rider_finished");
    Test.assertEqualMessage(2, http.requests.size(), "no probe before 60s");

    // At +61s: sends single-point probe (1 latest report)
    clock.nowMs += 2000l;
    session.onComputeTick(62000l, true, new CgelFix(24.13d, 120.63d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(3, http.requests.size(), "probe sent after 60s");
    Test.assertEqualMessage(0, session.getQueuedCount(), "probe does not enqueue");
    var probeReports = http.requests[2].body["reports"] as Array;
    Test.assertEqualMessage(1, probeReports.size(), "probe sends exactly 1 point");

    // Probe still gets 409 rider_finished -> remains finished
    http.respondLast(409, { "error" => { "code" => "rider_finished", "message" => "still finished" } } as Dictionary<Object, Object>);
    Test.assertMessage(session.isRiderFinished(), "stays finished after 409 probe");
    Test.assertEqualMessage("已完成約騎", session.getStatusText(), "still 已完成約騎");

    // Next probe 60s later gets 200 (rider clicked 繼續騎) -> recovers to normal uploading!
    clock.nowMs += 61000l;
    session.onComputeTick(123000l, true, new CgelFix(24.14d, 120.64d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(4, http.requests.size(), "2nd probe sent after next 60s");
    http.respondLast(200, { "accepted" => 1, "status" => "live" } as Dictionary<Object, Object>);
    Test.assertMessage(!session.isRiderFinished(), "recovered from rider_finished on 200");
    Test.assertEqualMessage(CgelSession.STATUS_UPLOADING, session.getStatusKind(), "back to uploading status");

    // Also test null-body 409 inside upload window -> falls back to rider_finished (not permanent ended!)
    clock.nowMs += 11000l;
    session.onComputeTick(134000l, true, new CgelFix(24.15d, 120.65d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 200, 90);
    Test.assertEqualMessage(5, http.requests.size(), "normal upload resumed after recovery");
    http.respondLast(409, null);
    Test.assertMessage(!session.isEnded(), "null-body 409 in window must NOT mark ended");
    Test.assertMessage(session.isRiderFinished(), "null-body 409 in window falls back to rider_finished");
    Test.assertMessage(!store.isEventEnded("evt_fin"), "null-body 409 in window must NOT persist ended");
    return true;
}

(:test)
function testSetupCodeParsingAndResolution(logger as Test.Logger) as Boolean {
    var std = CgelLogic.parseSetupCode("https://demo-mac.example.ts.net#071713");
    Test.assertMessage(std != null, "standard setup code parsed");
    if (std != null) {
        Test.assertEqualMessage("https://demo-mac.example.ts.net", std.serverUrl, "standard url");
        Test.assertEqualMessage("071713", std.pairingCode, "standard code");
    }

    var slashAndSpaces = CgelLogic.parseSetupCode("  https://host/#123456  ");
    Test.assertMessage(slashAndSpaces != null, "trailing slash and spaces parsed");
    if (slashAndSpaces != null) {
        Test.assertEqualMessage("https://host", slashAndSpaces.serverUrl, "trailing slash stripped");
        Test.assertEqualMessage("123456", slashAndSpaces.pairingCode, "code trimmed");
    }

    var fullWidth = CgelLogic.parseSetupCode("　https://demo-mac.example.ts.net＃000123　");
    Test.assertMessage(fullWidth != null, "full-width hash and spaces parsed");
    if (fullWidth != null) {
        Test.assertEqualMessage("https://demo-mac.example.ts.net", fullWidth.serverUrl, "full-width url");
        Test.assertEqualMessage("000123", fullWidth.pairingCode, "full-width leading zero code");
    }

    Test.assertMessage(CgelLogic.parseSetupCode("") == null, "empty rejected");
    Test.assertMessage(CgelLogic.parseSetupCode("071713") == null, "bare code rejected");
    Test.assertMessage(CgelLogic.parseSetupCode("https://host") == null, "bare url rejected");
    Test.assertMessage(CgelLogic.parseSetupCode("https://host#12345") == null, "5 digits rejected");
    Test.assertMessage(CgelLogic.parseSetupCode("https://host#1234567") == null, "7 digits rejected");
    Test.assertMessage(CgelLogic.parseSetupCode("https://host#12a456") == null, "alpha code rejected");
    Test.assertMessage(CgelLogic.parseSetupCode("ftp://host#123456") == null, "ftp rejected");
    Test.assertMessage(CgelLogic.parseSetupCode("https://#123456") == null, "empty host rejected");
    Test.assertMessage(CgelLogic.parseSetupCode("https://host#123#456") == null, "double hash rejected");

    // Setup code in pairingCode field (serverUrl empty)
    var r1 = CgelLogic.resolveSettings("", "https://a.example.ts.net#111222");
    Test.assertEqualMessage("https://a.example.ts.net", r1.serverUrl, "r1 url");
    Test.assertEqualMessage("111222", r1.pairingCode, "r1 code");
    Test.assertMessage(!r1.hasInvalidInput, "r1 valid");

    // Setup code in pairingCode field overrides old serverUrl
    var r2 = CgelLogic.resolveSettings("https://old.example.com", "https://new.example.ts.net/#222333");
    Test.assertEqualMessage("https://new.example.ts.net", r2.serverUrl, "r2 setup code wins over serverUrl");
    Test.assertEqualMessage("222333", r2.pairingCode, "r2 code");
    Test.assertMessage(!r2.hasInvalidInput, "r2 valid");

    // Setup code in serverUrl field overrides old pairingCode
    var r3 = CgelLogic.resolveSettings(" https://srv.example.ts.net＃333444 ", "999999");
    Test.assertEqualMessage("https://srv.example.ts.net", r3.serverUrl, "r3 url");
    Test.assertEqualMessage("333444", r3.pairingCode, "r3 setup code wins over pairingCode");
    Test.assertMessage(!r3.hasInvalidInput, "r3 valid");

    // Legacy separate serverUrl + 6-digit pairingCode
    var r4 = CgelLogic.resolveSettings("https://legacy.example.com/", "444555");
    Test.assertEqualMessage("https://legacy.example.com", r4.serverUrl, "r4 legacy url");
    Test.assertEqualMessage("444555", r4.pairingCode, "r4 legacy code");
    Test.assertMessage(!r4.hasInvalidInput, "r4 valid");

    // Malformed setup code in serverUrl flags invalid input
    var r5 = CgelLogic.resolveSettings("https://bad.example.com#12345", "");
    Test.assertMessage(r5.hasInvalidInput, "r5 malformed setup code in serverUrl flagged");
    return true;
}

(:test)
function testSessionPairingWithSetupCodeAndCiq3Background(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;
    var clock = new TestClock(startsAt + 60000l);
    var store = new MockStore();
    var http = new MockHttpClient();
    var session = new CgelSession(store, http, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);

    // 1. Setup code pasted into pairingCode field, serverUrl blank
    session.syncSettings("", "https://demo-mac.example.ts.net#071713");
    Test.assertEqualMessage(1, http.requests.size(), "pair sent from pairingCode setup code");
    Test.assertEqualMessage("https://demo-mac.example.ts.net/api/pair", http.requests[0].url, "pair url from setup code");
    Test.assertEqualMessage("071713", http.requests[0].body["pairingCode"], "pair code from setup code");
    http.respondLast(200, TestClock.makePairResponseDict("evt_sc1", "tok_sc1", startsAt, endsAt, "live"));

    // 2. Setup code pasted into serverUrl field with full-width hash, overriding old pairingCode
    session.syncSettings("  https://srv-mac.example.ts.net/＃654321  ", "071713");
    Test.assertEqualMessage(2, http.requests.size(), "pair sent from serverUrl setup code");
    Test.assertEqualMessage("https://srv-mac.example.ts.net/api/pair", http.requests[1].url, "pair url from serverUrl setup code");
    Test.assertEqualMessage("654321", http.requests[1].body["pairingCode"], "pair code from serverUrl setup code");
    http.respondLast(200, TestClock.makePairResponseDict("evt_sc2", "tok_sc2", startsAt, endsAt, "live"));

    // 3. Malformed setup code in serverUrl preserves previous pairing and reports error
    session.syncSettings("https://srv-mac.example.ts.net#12345", "");
    Test.assertEqualMessage(2, http.requests.size(), "malformed setup code does not send request");
    Test.assertEqualMessage("配對碼錯誤", session.getStatusText(), "malformed setup code shows error");
    var kept = session.getPairing();
    Test.assertMessage(kept != null && kept.eventId.equals("evt_sc2"), "previous pairing preserved");

    // 4. CIQ 3.3 background-only mode receives resolved serverUrl for both pair POST and dashBase
    var storeCiq3 = new MockStore();
    var httpCiq3 = new MockHttpClient();
    httpCiq3.backgroundOnly = true;
    var sessionCiq3 = new CgelSession(storeCiq3, httpCiq3, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);
    sessionCiq3.syncSettings("", "https://ciq3.example.ts.net/#071713");
    Test.assertEqualMessage(1, httpCiq3.requests.size(), "ciq3 pair sent");
    Test.assertEqualMessage("https://ciq3.example.ts.net/api/pair", httpCiq3.requests[0].url, "ciq3 pair url");
    Test.assertEqualMessage("071713", httpCiq3.requests[0].body["pairingCode"], "ciq3 pair code");
    Test.assertEqualMessage("https://ciq3.example.ts.net", httpCiq3.lastDashBase, "ciq3 dashBase resolved from setup code");
    return true;
}
