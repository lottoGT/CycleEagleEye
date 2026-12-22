import Toybox.Lang;
import Toybox.Math;
import Toybox.Position;
import Toybox.Time;
import Toybox.Time.Gregorian;

//! Pure helper functions and data models for CycleEagleEye.
//! No WatchUi, Communications, or Application.Storage dependencies.
module CgelLogic {

    const TELEMETRY_WINDOW_BEFORE_START_MS as Long = 1800000l; // 30 minutes
    const SAMPLE_INTERVAL_MS as Long = 2500l;
    // CIQ 3.x background temporal events can fire at most every 5 minutes (300s).
    // Sampling every 15s yields 20 points per 5-minute window, leaving 5 points of
    // catch-up headroom in each 25-point batch after temporary disconnects.
    const CIQ3_SAMPLE_INTERVAL_MS as Long = 15000l;
    const UPLOAD_INTERVAL_MS as Long = 10000l;
    const QUEUE_CAPACITY as Number = 240;
    const MAX_BATCH_SIZE as Number = 50;
    // Server accepts 1..50; cap per-request batch at 25 to keep worst-case DataField peak heap well under 128 KB.
    const UPLOAD_BATCH_SIZE as Number = 25;
    const BACKOFF_BASE_MS as Long = 10000l;
    const BACKOFF_MAX_MS as Long = 60000l;
    const NOT_LIVE_RETRY_MS as Long = 60000l;
    const FINISH_PROBE_INTERVAL_MS as Long = 60000l;
    const TELEMETRY_SOURCE as String = "garmin";

    enum ConflictKind {
        CONFLICT_RIDE_ENDED,
        CONFLICT_RIDE_NOT_LIVE,
        CONFLICT_RIDER_FINISHED
    }

    //! Trim leading and trailing ASCII and full-width whitespace.
    function trimString(raw as String?) as String {
        if (raw == null) {
            return "";
        }
        var chars = raw.toCharArray();
        var len = chars.size();
        var start = 0;
        while (start < len && isWhitespace(chars[start])) {
            start++;
        }
        var end = len;
        while (end > start && isWhitespace(chars[end - 1])) {
            end--;
        }
        if (start == 0 && end == len) {
            return raw;
        }
        if (start >= end) {
            return "";
        }
        return joinChars(chars, start, end);
    }

    function joinChars(chars as Array<Char>, start as Number, end as Number) as String {
        var out = "";
        for (var i = start; i < end; i++) {
            out += chars[i].toString();
        }
        return out;
    }

    function isWhitespace(c as Char) as Boolean {
        return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c.toNumber() == 0x3000;
    }

    function isHashSeparator(c as Char) as Boolean {
        return c == '#' || c.toNumber() == 0xFF03;
    }

    function containsHash(raw as String?) as Boolean {
        if (raw == null) {
            return false;
        }
        var chars = raw.toCharArray();
        for (var i = 0; i < chars.size(); i++) {
            if (isHashSeparator(chars[i])) {
                return true;
            }
        }
        return false;
    }

    //! Normalize server URL: trim, strip trailing slashes, reject whitespace or '#', require http:// or https:// + host.
    function normalizeServerUrl(raw as String?) as String? {
        var s = trimString(raw);
        if (s.length() == 0) {
            return null;
        }
        var chars = s.toCharArray();
        var end = chars.size();
        while (end > 0 && chars[end - 1] == '/') {
            end--;
        }
        if (end == 0) {
            return null;
        }
        for (var i = 0; i < end; i++) {
            if (isWhitespace(chars[i]) || isHashSeparator(chars[i])) {
                return null;
            }
        }
        if (end < chars.size()) {
            s = joinChars(chars, 0, end);
        }
        if (s.length() <= 7) {
            return null;
        }
        var prefix8 = (s.length() >= 8) ? s.substring(0, 8) : null;
        var prefix7 = s.substring(0, 7);
        if (prefix8 != null && prefix8.toLower().equals("https://")) {
            return (s.length() > 8) ? s : null;
        }
        if (prefix7 != null && prefix7.toLower().equals("http://")) {
            return (s.length() > 7) ? s : null;
        }
        return null;
    }

    //! Normalize pairing code: trim whitespace, require exactly 6 ASCII digits.
    function normalizePairingCode(raw as String?) as String? {
        var s = trimString(raw);
        var chars = s.toCharArray();
        if (chars.size() != 6) {
            return null;
        }
        for (var i = 0; i < 6; i++) {
            var c = chars[i];
            if (c < '0' || c > '9') {
                return null;
            }
        }
        return s;
    }

    //! Parsed Garmin setup code: "<serverUrl>#<6-digit pairingCode>".
    class SetupCode {
        public var serverUrl as String;
        public var pairingCode as String;

        public function initialize(serverUrl as String, pairingCode as String) {
            self.serverUrl = serverUrl;
            self.pairingCode = pairingCode;
        }
    }

    //! Resolved serverUrl + pairingCode from the two settings fields.
    class ResolvedSettings {
        public var serverUrl as String?;
        public var pairingCode as String?;
        public var hasInvalidInput as Boolean;

        public function initialize(
            serverUrl as String?,
            pairingCode as String?,
            hasInvalidInput as Boolean
        ) {
            self.serverUrl = serverUrl;
            self.pairingCode = pairingCode;
            self.hasInvalidInput = hasInvalidInput;
        }
    }

    //! Parse Garmin setup code "<origin>#<6-digit code>".
    //! Tolerates surrounding whitespace, trailing slash before '#', and full-width '＃'.
    function parseSetupCode(raw as String?) as SetupCode? {
        var s = trimString(raw);
        if (s.length() == 0) {
            return null;
        }
        var chars = s.toCharArray();
        var len = chars.size();
        var hashIdx = -1;
        for (var i = 0; i < len; i++) {
            if (isHashSeparator(chars[i])) {
                if (hashIdx != -1) {
                    return null;
                }
                hashIdx = i;
            }
        }
        if (hashIdx <= 0 || hashIdx >= len - 1) {
            return null;
        }
        var urlPart = joinChars(chars, 0, hashIdx);
        var codePart = joinChars(chars, hashIdx + 1, len);
        var serverUrl = normalizeServerUrl(urlPart);
        var pairingCode = normalizePairingCode(codePart);
        if (serverUrl == null || pairingCode == null) {
            return null;
        }
        return new SetupCode(serverUrl, pairingCode);
    }

    //! Resolve settings from serverUrl and pairingCode fields.
    //! Setup codes in either field take precedence over legacy separate values.
    function resolveSettings(rawServerUrl as String?, rawPairingCode as String?) as ResolvedSettings {
        var codeSetup = parseSetupCode(rawPairingCode);
        if (codeSetup != null) {
            return new ResolvedSettings(codeSetup.serverUrl, codeSetup.pairingCode, false);
        }

        var serverSetup = parseSetupCode(rawServerUrl);
        if (serverSetup != null) {
            return new ResolvedSettings(serverSetup.serverUrl, serverSetup.pairingCode, false);
        }

        var trimmedServer = trimString(rawServerUrl);
        var trimmedCode = trimString(rawPairingCode);
        var normalizedUrl = normalizeServerUrl(trimmedServer);
        var badServerSetup = containsHash(trimmedServer);

        if (trimmedCode.length() == 0) {
            return new ResolvedSettings(normalizedUrl, null, badServerSetup);
        }

        var normalizedCode = normalizePairingCode(trimmedCode);
        if (normalizedCode == null) {
            return new ResolvedSettings(normalizedUrl, null, true);
        }

        return new ResolvedSettings(normalizedUrl, normalizedCode, badServerSetup);
    }

    function buildPairUrl(serverUrl as String) as String {
        return serverUrl + "/api/pair";
    }

    function buildTelemetryUrl(serverUrl as String, eventId as String) as String {
        return serverUrl + "/api/events/" + eventId + "/telemetry";
    }

    //! Convert Unix epoch seconds to 64-bit Long epoch milliseconds (never 32-bit overflow).
    function nowMsFromSec(epochSec as Number or Long) as Long {
        return epochSec.toLong() * 1000l;
    }

    //! Convert Garmin heading in radians to [0.0, 360.0) degrees. Returns null on null/invalid input.
    function radiansToHeadingDeg(rad as Float or Double or Null) as Float? {
        if (rad == null) {
            return null;
        }
        var r = rad.toDouble();
        // Guard against NaN / Infinity / extreme values
        if (!(r >= -10000.0d && r <= 10000.0d)) {
            return null;
        }
        var deg = (r * 180.0d) / Math.PI;
        while (deg < 0.0d) {
            deg += 360.0d;
        }
        while (deg >= 360.0d) {
            deg -= 360.0d;
        }
        var result = deg.toFloat();
        if (result >= 360.0f || result < 0.0f) {
            result = 0.0f;
        }
        return result;
    }

    //! Accept 3-D GPS fixes (QUALITY_USABLE or QUALITY_GOOD). Reject null, NOT_AVAILABLE, LAST_KNOWN, POOR.
    function isLocationQualityAcceptable(accuracy as Number or Null) as Boolean {
        if (accuracy == null) {
            return false;
        }
        return accuracy >= Position.QUALITY_USABLE;
    }

    function isValidLatLng(lat as Double?, lng as Double?) as Boolean {
        if (lat == null || lng == null) {
            return false;
        }
        return (lat >= -90.0d && lat <= 90.0d && lng >= -180.0d && lng <= 180.0d);
    }

    function sanitizeEleM(eleM as Float?) as Float? {
        if (eleM == null) {
            return null;
        }
        if (eleM >= -500.0f && eleM <= 9000.0f) {
            return eleM;
        }
        return null;
    }

    function sanitizeSpeedMps(speedMps as Float?) as Float? {
        if (speedMps == null) {
            return null;
        }
        if (speedMps >= 0.0f && speedMps < 100.0f) {
            return speedMps;
        }
        return null;
    }

    function sanitizeIntRange(val as Number?, minVal as Number, maxVal as Number) as Number? {
        if (val == null) {
            return null;
        }
        if (val >= minVal && val <= maxVal) {
            return val;
        }
        return null;
    }

    //! Build a single TelemetryReport JSON dictionary matching packages/shared/src/schemas.ts.
    //! Missing optional fields are omitted (never filled with 0). accuracyM is omitted.
    function buildTelemetryReportDict(
        tsMs as Long,
        lat as Double,
        lng as Double,
        eleM as Float?,
        speedMps as Float?,
        headingDeg as Float?,
        hrBpm as Number?,
        powerW as Number?,
        cadenceRpm as Number?
    ) as Dictionary<Object, Object> {
        var report = {
            "ts" => tsMs,
            "lat" => lat,
            "lng" => lng,
            "source" => TELEMETRY_SOURCE
        } as Dictionary<Object, Object>;

        if (eleM != null) {
            report["eleM"] = eleM;
        }
        if (speedMps != null) {
            report["speedMps"] = speedMps;
        }
        if (headingDeg != null) {
            report["headingDeg"] = headingDeg;
        }
        if (hrBpm != null) {
            report["hrBpm"] = hrBpm;
        }
        if (powerW != null) {
            report["powerW"] = powerW;
        }
        if (cadenceRpm != null) {
            report["cadenceRpm"] = cadenceRpm;
        }
        return report;
    }

    //! Wrap report list into TelemetryBatchRequest: { reports: [...] }.
    function buildTelemetryBatchBody(reports as Array<Dictionary<Object, Object>>) as Dictionary<Object, Object> {
        return {
            "reports" => reports
        } as Dictionary<Object, Object>;
    }

    //! Upload window is [startsAt - 30 min, endsAt).
    function isBeforeUploadWindow(nowMs as Long, startsAtMs as Long) as Boolean {
        return nowMs < (startsAtMs - TELEMETRY_WINDOW_BEFORE_START_MS);
    }

    function isEventTimeEnded(nowMs as Long, endsAtMs as Long) as Boolean {
        return nowMs >= endsAtMs;
    }

    function isWithinUploadWindow(nowMs as Long, startsAtMs as Long, endsAtMs as Long) as Boolean {
        return !isBeforeUploadWindow(nowMs, startsAtMs) && !isEventTimeEnded(nowMs, endsAtMs);
    }

    //! Exponential backoff: 10s, 20s, 40s, capped at 60s.
    function nextBackoffMs(consecutiveFailures as Number) as Long {
        if (consecutiveFailures <= 1) {
            return BACKOFF_BASE_MS;
        }
        var shift = consecutiveFailures - 1;
        if (shift > 10) {
            shift = 10;
        }
        var delay = BACKOFF_BASE_MS << shift;
        if (delay > BACKOFF_MAX_MS || delay < BACKOFF_BASE_MS) {
            return BACKOFF_MAX_MS;
        }
        return delay;
    }

    //! Extract ApiError code from { "error" => { "code" => "...", "message" => "..." } }.
    function extractApiErrorCode(data as Object?) as String? {
        if (!(data instanceof Dictionary)) {
            return null;
        }
        var dict = data as Dictionary<Object, Object>;
        var errObj = dict["error"];
        if (errObj instanceof Dictionary) {
            var errDict = errObj as Dictionary<Object, Object>;
            var codeObj = errDict["code"];
            if (codeObj instanceof String) {
                return codeObj as String;
            }
        }
        return null;
    }

    //! Classify HTTP 409 response into ride_ended, ride_not_live, or rider_finished.
    //! Uses ApiError error.code when response body is present; falls back to local time when data is null.
    function classify409(
        data as Object?,
        nowMs as Long,
        startsAtMs as Long,
        endsAtMs as Long
    ) as ConflictKind {
        var code = extractApiErrorCode(data);
        if (code != null) {
            if (code.equals("ride_ended")) {
                return CONFLICT_RIDE_ENDED;
            }
            if (code.equals("ride_not_live")) {
                return CONFLICT_RIDE_NOT_LIVE;
            }
            if (code.equals("rider_finished")) {
                return CONFLICT_RIDER_FINISHED;
            }
        }
        if (isEventTimeEnded(nowMs, endsAtMs)) {
            return CONFLICT_RIDE_ENDED;
        }
        if (isBeforeUploadWindow(nowMs, startsAtMs)) {
            return CONFLICT_RIDE_NOT_LIVE;
        }
        return CONFLICT_RIDER_FINISHED;
    }

    //! Safely convert JSON numeric value (Number, Long, Float, Double) to 64-bit Long.
    function toLongValue(val as Object?) as Long? {
        if (val == null) {
            return null;
        }
        if (val instanceof Long) {
            return val as Long;
        }
        if (val instanceof Number) {
            return (val as Number).toLong();
        }
        if (val instanceof Double) {
            return (val as Double).toLong();
        }
        if (val instanceof Float) {
            return (val as Float).toLong();
        }
        return null;
    }

    //! Format epoch ms as local HH:MM (24-hour).
    function formatHhMm(epochMs as Long) as String {
        var sec = (epochMs / 1000l).toNumber();
        var moment = new Time.Moment(sec);
        var info = Gregorian.info(moment, Time.FORMAT_SHORT);
        return info.hour.format("%02d") + ":" + info.min.format("%02d");
    }

    //! Pairing record persisted in Application.Storage.
    class PairingRecord {
        public var serverUrl as String;
        public var pairingCode as String;
        public var riderToken as String;
        public var eventId as String;
        public var startsAtMs as Long;
        public var endsAtMs as Long;
        public var riderName as String;
        public var eventStatus as String;

        public function initialize(
            serverUrl as String,
            pairingCode as String,
            riderToken as String,
            eventId as String,
            startsAtMs as Long,
            endsAtMs as Long,
            riderName as String,
            eventStatus as String
        ) {
            self.serverUrl = serverUrl;
            self.pairingCode = pairingCode;
            self.riderToken = riderToken;
            self.eventId = eventId;
            self.startsAtMs = startsAtMs;
            self.endsAtMs = endsAtMs;
            self.riderName = riderName;
            self.eventStatus = eventStatus;
        }

        public function toStorageDict() as Dictionary<String, String or Long> {
            return {
                "serverUrl" => serverUrl,
                "pairingCode" => pairingCode,
                "riderToken" => riderToken,
                "eventId" => eventId,
                "startsAtMs" => startsAtMs,
                "endsAtMs" => endsAtMs,
                "riderName" => riderName,
                "eventStatus" => eventStatus
            };
        }

        public static function fromStorageDict(raw as Object?) as PairingRecord? {
            if (!(raw instanceof Dictionary)) {
                return null;
            }
            var dict = raw as Dictionary<Object, Object>;
            var serverUrl = dict["serverUrl"];
            var pairingCode = dict["pairingCode"];
            var riderToken = dict["riderToken"];
            var eventId = dict["eventId"];
            var startsAtMs = CgelLogic.toLongValue(dict["startsAtMs"]);
            var endsAtMs = CgelLogic.toLongValue(dict["endsAtMs"]);
            var riderName = dict["riderName"];
            var eventStatus = dict["eventStatus"];

            if (!(serverUrl instanceof String) ||
                !(pairingCode instanceof String) ||
                !(riderToken instanceof String) ||
                !(eventId instanceof String) ||
                startsAtMs == null ||
                endsAtMs == null ||
                !(riderName instanceof String)) {
                return null;
            }
            var statusStr = (eventStatus instanceof String) ? (eventStatus as String) : "scheduled";
            return new PairingRecord(
                serverUrl as String,
                pairingCode as String,
                riderToken as String,
                eventId as String,
                startsAtMs,
                endsAtMs,
                riderName as String,
                statusStr
            );
        }
    }

    //! Parse PairDeviceResponse JSON dictionary into PairingRecord.
    function parsePairResponse(
        data as Object?,
        serverUrl as String,
        pairingCode as String
    ) as PairingRecord? {
        if (!(data instanceof Dictionary)) {
            return null;
        }
        var dict = data as Dictionary<Object, Object>;
        var riderToken = dict["riderToken"];
        var eventId = dict["eventId"];
        var eventObj = dict["event"];
        var riderObj = dict["rider"];

        if (!(riderToken instanceof String) ||
            !(eventId instanceof String) ||
            !(eventObj instanceof Dictionary) ||
            !(riderObj instanceof Dictionary)) {
            return null;
        }

        var eventDict = eventObj as Dictionary<Object, Object>;
        var riderDict = riderObj as Dictionary<Object, Object>;
        var startsAtMs = toLongValue(eventDict["startsAt"]);
        var endsAtMs = toLongValue(eventDict["endsAt"]);
        var riderName = riderDict["name"];
        var statusObj = eventDict["status"];

        if (startsAtMs == null || endsAtMs == null || !(riderName instanceof String)) {
            return null;
        }
        var statusStr = (statusObj instanceof String) ? (statusObj as String) : "scheduled";
        return new PairingRecord(
            serverUrl,
            pairingCode,
            riderToken as String,
            eventId as String,
            startsAtMs,
            endsAtMs,
            riderName as String,
            statusStr
        );
    }
}
