import Toybox.Lang;
import Toybox.Math;

//! Pure dashboard layout, formatting, power zone, trace Y-axis, wind, and alert helpers.
//! No WatchUi, Graphics, or Communications dependencies so all logic is unit-testable.
module CgelDashLogic {

    enum LayoutMode {
        LAYOUT_FULL,
        LAYOUT_COMBINED,
        LAYOUT_CHAT,
        LAYOUT_HALF,
        LAYOUT_ZOOM_DASH,
        LAYOUT_COMPACT
    }

    const MODE_COMBINED as Number = 0;
    const MODE_CHAT as Number = 1;
    const MODE_DASHBOARD as Number = 2;
    const MODE_ZOOM_DASH as Number = 3;

    const MIN_GAUGE_HEIGHT_PX as Number = 120;
    const MIN_GAUGE_WIDTH_PX as Number = 160;
    const ZOOM_MIN_RIGHT_COL_W as Number = 210;
    const ZOOM_MIN_TWO_ROW_H as Number = 136;

    //! Polling interval for GET API.riderDash (matches packages/shared/src/api.ts DASH_POLL_MS).
    const DASH_POLL_MS as Long = 15000l;

    //! Stale upload thresholds for signal-loss alert banner.
    const STALE_UPLOAD_MS as Long = 30000l;
    //! CIQ 3.3 background batching runs every 5 min (300s); alert after >2 missed windows (11 min).
    const CIQ3_STALE_UPLOAD_MS as Long = 660000l;

    //! Trace Y-axis upper bound (200% FTP).
    const TRACE_MAX_RATIO as Float = 2.0f;

    //! Coggan 7-zone FTP ratio bounds (Z1..Z7, top capped at 200% FTP).
    var ZONE_RATIO_BOUNDS as Array<Float> = [0.0f, 0.55f, 0.75f, 0.90f, 1.05f, 1.20f, 1.50f, 2.00f] as Array<Float>;

    //! 7-zone colors aligned with Karoo & mockup-ecg.html:
    //! Z1 gray, Z2 blue, Z3 green, Z4 yellow, Z5 orange, Z6 red, Z7 purple.
    var ZONE_COLORS as Array<Number> = [
        0x9E9E9E,
        0x1E88E5,
        0x43A047,
        0xF9C80E,
        0xFB8C00,
        0xE53935,
        0x8E24AA
    ] as Array<Number>;

    var ZONE_CHIP_LABELS as Array<String> = [
        "Z1 REC",
        "Z2 END",
        "Z3 TMP",
        "Z4 THR",
        "Z5 VO2",
        "Z6 ANA",
        "Z7 SPR"
    ] as Array<String>;

    function buildRiderDashUrl(serverUrl as String, eventId as String) as String {
        return serverUrl + "/api/events/" + eventId + "/dash";
    }

    function resolveLayoutSetting(raw as Object?, legacy as Object?) as Number {
        if (raw == MODE_CHAT || raw == MODE_DASHBOARD || raw == MODE_ZOOM_DASH) {
            return raw as Number;
        }
        if (legacy == 1 || (legacy instanceof String && legacy.toLower().equals("blank"))) {
            return MODE_DASHBOARD;
        }
        return MODE_COMBINED;
    }

    // Height excludes any connection alert. Chat can use a single small tile.
    function determineLayoutMode(fieldW as Number, fieldH as Number, screenH as Number, setting as Number) as LayoutMode {
        if (setting == MODE_CHAT) {
            return LAYOUT_CHAT;
        }
        if (fieldH < MIN_GAUGE_HEIGHT_PX || fieldW < MIN_GAUGE_WIDTH_PX) {
            return LAYOUT_COMPACT;
        }
        if (setting == MODE_ZOOM_DASH) {
            return LAYOUT_ZOOM_DASH;
        }
        if (setting == MODE_COMBINED) {
            return fieldH >= 200 ? LAYOUT_COMBINED : LAYOUT_HALF;
        }
        if (screenH > 0 && fieldH * 4 >= screenH * 3) {
            return LAYOUT_FULL;
        }
        return LAYOUT_HALF;
    }

    class ZoomDashPlan {
        public var showRightCol as Boolean = true;
        public var leftW as Number = 0;
        public var rightW as Number = 0;
        public var chartH as Number = 0;
        public var gridRows as Number = 2;
    }

    //! Compute zoom-power dashboard partition and graceful degradation for narrow/short fields.
    //! - Normal: left ~3/4 (power chart + 2x2 speed/dist/grade/lapNP), right ~1/4 (wind/HR/cadence).
    //! - Narrow (< 210 px): drops right column so chart & 2x2 stay legible.
    //! - Short (< 136 px): keeps only row 1 (speed + dist) in the grid.
    function zoomDashLayout(w as Number, h as Number) as ZoomDashPlan {
        var plan = new ZoomDashPlan();
        if (w >= ZOOM_MIN_RIGHT_COL_W) {
            plan.showRightCol = true;
            var rw = (w * 26) / 100;
            if (rw < 54) {
                rw = 54;
            }
            plan.rightW = rw;
            plan.leftW = w - rw;
        } else {
            plan.showRightCol = false;
            plan.rightW = 0;
            plan.leftW = w;
        }
        if (h >= ZOOM_MIN_TWO_ROW_H) {
            plan.gridRows = 2;
            plan.chartH = (h >= 160) ? (h / 2) : ((h * 46) / 100);
        } else {
            plan.gridRows = 1;
            plan.chartH = (h * 56) / 100;
        }
        return plan;
    }

    function dashboardHeight(mode as LayoutMode, height as Number) as Number {
        if (mode == LAYOUT_CHAT) { return 0; }
        if (mode != LAYOUT_COMBINED) { return height; }
        var half = height / 2;
        return half < 120 ? 120 : half;
    }

    const CHAT_PADDING = 3;
    const CHAT_INSET = 12;

    // Indices into the view's measured text fonts, LARGE through XTINY.
    const CHAT_TINY = 3;
    const CHAT_XTINY = 4;

    class ChatLayout {
        var rows as Number = 0;
        var body as Number = CHAT_XTINY;
        var meta as Number = CHAT_XTINY;
        var overhead as Number = 0;
    }

    // Height already excludes the dashboard, alert and legacy refresh banner.
    // Reserve a header and one TINY or larger body line per message before wrapping.
    function chatLayout(w as Number, h as Number, chatOnly as Boolean, available as Number,
                        heights as Array<Number>, widths as Array<Number>) as ChatLayout {
        var plan = new ChatLayout();
        if (available <= 0 || h < heights[CHAT_XTINY]) { return plan; }
        var target = chatOnly ? (w >= 282 ? 6 : 4) : (w >= 282 ? 4 : 3);
        var capacity = h / (heights[CHAT_XTINY] + heights[CHAT_TINY] + CHAT_PADDING);
        plan.rows = capacity < target ? capacity : target;
        if (plan.rows > available) { plan.rows = available; }
        // A small tile may only fit the newest body, without a header.
        if (plan.rows == 0) { plan.rows = 1; }
        var slot = h / plan.rows;
        if (capacity > 0) { plan.overhead = heights[CHAT_XTINY] + CHAT_PADDING; }
        for (var i = 0; i < CHAT_XTINY; i++) {
            if (heights[i] + plan.overhead <= slot && widths[i] * 8 <= w - CHAT_INSET) {
                plan.body = i;
                break;
            }
        }
        if (plan.overhead > 0 && heights[CHAT_TINY] + CHAT_PADDING + heights[plan.body] <= slot) {
            plan.meta = CHAT_TINY;
            plan.overhead = heights[CHAT_TINY] + CHAT_PADDING;
        }
        return plan;
    }

    function chatLineLimit(extra as Number, line as Number, newest as Boolean) as Number {
        if (newest && extra >= 2 * line) { return 3; }
        return extra >= line ? 2 : 1;
    }

    //! Normalize optional FTP setting (0 = unset -> null; accepts 1..600 W).
    function normalizeFtpSetting(raw as Object?) as Number? {
        var val = null as Number?;
        if (raw instanceof Number) {
            val = raw as Number;
        } else if (raw instanceof Long) {
            val = (raw as Long).toNumber();
        } else if (raw instanceof Float) {
            val = Math.round(raw as Float).toNumber();
        } else if (raw instanceof Double) {
            val = Math.round(raw as Double).toNumber();
        } else if (raw instanceof String) {
            val = (raw as String).toNumber();
        }
        if (val != null && val > 0 && val <= 600) {
            return val;
        }
        return null;
    }

    //! Resolve effective FTP: device UserProfile first, then app settings fallback, else null (never fabricates).
    function resolveEffectiveFtpW(profileFtpW as Number?, settingsFtpW as Number?) as Number? {
        if (profileFtpW != null && profileFtpW > 0) {
            return profileFtpW;
        }
        if (settingsFtpW != null && settingsFtpW > 0) {
            return settingsFtpW;
        }
        return null;
    }

    //! Format activity timer milliseconds as H:MM:SS (or "--:--" if null).
    function formatTimerHms(timerMs as Number or Long or Null) as String {
        if (timerMs == null) {
            return "--:--";
        }
        var totalSec = (timerMs.toLong() / 1000l).toNumber();
        if (totalSec < 0) {
            totalSec = 0;
        }
        var hours = totalSec / 3600;
        var mins = (totalSec % 3600) / 60;
        var secs = totalSec % 60;
        return hours.toString() + ":" + mins.format("%02d") + ":" + secs.format("%02d");
    }

    //! Format lap elapsed time as MM:SS (or H:MM:SS when >= 1 hour); returns "--" when unavailable.
    function formatLapTime(lapElapsedMs as Number or Long or Null) as String {
        if (lapElapsedMs == null) {
            return "--";
        }
        var ms = lapElapsedMs.toLong();
        if (ms < 0l) {
            return "--";
        }
        var totalSec = (ms / 1000l).toNumber();
        var hours = totalSec / 3600;
        var mins = (totalSec % 3600) / 60;
        var secs = totalSec % 60;
        if (hours > 0) {
            return hours.toString() + ":" + mins.format("%02d") + ":" + secs.format("%02d");
        }
        return mins.format("%02d") + ":" + secs.format("%02d");
    }

    //! Format distance in meters as km with 2 decimal places (or "--" if null).
    function formatDistanceKm(distM as Float?) as String {
        if (distM == null || distM < 0.0f) {
            return "--";
        }
        return (distM / 1000.0f).format("%.2f");
    }

    //! Format distance in meters as km with 1 decimal place (or "--" if null), matching Karoo.
    function formatDistanceKm1(distM as Float?) as String {
        if (distM == null || distM < 0.0f) {
            return "--";
        }
        return (distM / 1000.0f).format("%.1f");
    }

    //! Format speed in m/s as km/h with 1 decimal place (or "--" if null).
    function formatSpeedKph(speedMps as Float?) as String {
        if (speedMps == null || speedMps < 0.0f) {
            return "--";
        }
        return (speedMps * 3.6f).format("%.1f");
    }

    //! Format grade percentage with 1 decimal place (without trailing '%').
    function formatGradeNum(gradePct as Float?) as String {
        if (gradePct == null) {
            return "--";
        }
        // Avoid "-0.0"
        var g = gradePct;
        if (g > -0.05f && g < 0.05f) {
            g = 0.0f;
        }
        return g.format("%.1f");
    }

    //! Format clock hour (0..23) and minute (0..59) as 24-hour "HH:MM" (or "--:--" if invalid).
    function formatClockHhMm(hour as Number?, min as Number?) as String {
        if (hour == null || min == null || hour < 0 || hour > 23 || min < 0 || min > 59) {
            return "--:--";
        }
        return hour.format("%02d") + ":" + min.format("%02d");
    }

    // ───────────────────────── Power Zones & Piecewise Trace Y-Axis ─────────────────────────

    //! Power zone 1..7 from power and FTP using 55/75/90/105/120/150% boundaries.
    //! Returns null if power or FTP is unavailable, power < 0, or FTP <= 0.
    function powerZone(powerW as Number?, ftpW as Number?) as Number? {
        if (powerW == null || ftpW == null || ftpW <= 0 || powerW < 0) {
            return null;
        }
        var scaled = powerW * 100;
        if (scaled < ftpW * 55) {
            return 1;
        }
        if (scaled < ftpW * 75) {
            return 2;
        }
        if (scaled < ftpW * 90) {
            return 3;
        }
        if (scaled < ftpW * 105) {
            return 4;
        }
        if (scaled < ftpW * 120) {
            return 5;
        }
        if (scaled < ftpW * 150) {
            return 6;
        }
        return 7;
    }

    function zoneColor(zone as Number) as Number {
        if (zone < 1 || zone > 7) {
            return ZONE_COLORS[0];
        }
        return ZONE_COLORS[zone - 1];
    }

    function zoneChipLabel(zone as Number) as String {
        if (zone < 1 || zone > 7) {
            return "";
        }
        return ZONE_CHIP_LABELS[zone - 1];
    }

    //! Z7 purple badge uses white text for contrast; Z1..Z6 use dark text.
    function zoneUseLightChipText(zone as Number) as Boolean {
        return zone == 7;
    }

    //! Zone watt range text: e.g. "225-263 W", or "375+ W" for Z7. Null if invalid FTP/zone.
    function zoneRangeText(zone as Number?, ftpW as Number?) as String? {
        if (zone == null || ftpW == null || ftpW <= 0 || zone < 1 || zone > 7) {
            return null;
        }
        var f = ftpW.toFloat();
        var lo = Math.round(f * ZONE_RATIO_BOUNDS[zone - 1]).toNumber();
        if (zone == 7) {
            return lo.toString() + "+ W";
        }
        var hi = Math.round(f * ZONE_RATIO_BOUNDS[zone]).toNumber();
        return lo.toString() + "-" + hi.toString() + " W";
    }

    //! Single-line zone + watt range text for header chip: e.g. "Z4 225-263", or "Z7 375+" for Z7.
    function zoneCompactChipText(zone as Number?, ftpW as Number?) as String? {
        if (zone == null || ftpW == null || ftpW <= 0 || zone < 1 || zone > 7) {
            return null;
        }
        var f = ftpW.toFloat();
        var lo = Math.round(f * ZONE_RATIO_BOUNDS[zone - 1]).toNumber();
        var prefix = "Z" + zone.toString() + " ";
        if (zone == 7) {
            return prefix + lo.toString() + "+";
        }
        var hi = Math.round(f * ZONE_RATIO_BOUNDS[zone]).toNumber();
        return prefix + lo.toString() + "-" + hi.toString();
    }

    //! 6 internal zone boundary watt values (Z1/Z2 through Z6/Z7), or null if FTP invalid.
    function zoneBoundaryWatts(ftpW as Number?) as Array<Number>? {
        if (ftpW == null || ftpW <= 0) {
            return null;
        }
        var f = ftpW.toFloat();
        var out = new Array<Number>[6];
        for (var i = 0; i < 6; i++) {
            out[i] = Math.round(f * ZONE_RATIO_BOUNDS[i + 1]).toNumber();
        }
        return out;
    }

    //! Piecewise-linear trace Y-axis fraction in 0.0..1.0 where each of the 7 zones has equal height (1/7).
    //! 0.0 is bottom (0 W), 1.0 is top (>= 200% FTP). Returns null if watts or ftp is invalid.
    function piecewiseFraction(watts as Number or Float or Null, ftp as Number or Float or Null) as Float? {
        if (watts == null || ftp == null) {
            return null;
        }
        var w = watts.toFloat();
        var f = ftp.toFloat();
        if (f <= 0.0f || w < 0.0f) {
            return null;
        }
        var ratio = w / f;
        if (ratio >= TRACE_MAX_RATIO) {
            return 1.0f;
        }
        for (var i = 0; i < 7; i++) {
            var r0 = ZONE_RATIO_BOUNDS[i];
            var r1 = ZONE_RATIO_BOUNDS[i + 1];
            if (ratio < r1 || i == 6) {
                var within = (ratio - r0) / (r1 - r0);
                if (within < 0.0f) {
                    within = 0.0f;
                } else if (within > 1.0f) {
                    within = 1.0f;
                }
                var frac = (i.toFloat() + within) / 7.0f;
                if (frac < 0.0f) {
                    return 0.0f;
                }
                if (frac > 1.0f) {
                    return 1.0f;
                }
                return frac;
            }
        }
        return 1.0f;
    }

    //! Auto-zoomed Y-axis range across zones actually present in the 90s power window.
    class ZoomRange {
        public var hasSamples as Boolean = false;
        public var hasZones as Boolean = false;
        public var minZone as Number? = null;
        public var maxZone as Number? = null;
        public var minWatts as Float = 0.0f;
        public var maxWatts as Float = 100.0f;
    }

    class ZoomedPowerTrace {
        public var range as ZoomRange;
        public var fractions as Array<Float?>;
        public var zones as Array<Number?>;

        public function initialize(
            range as ZoomRange,
            fractions as Array<Float?>,
            zones as Array<Number?>
        ) {
            self.range = range;
            self.fractions = fractions;
            self.zones = zones;
        }
    }

    //! Finalize a ZoomRange from scanned window bounds (shared by computeZoomedPowerTrace and zero-alloc view rendering).
    function buildZoomRange(
        ftpW as Number?,
        hasAny as Boolean,
        minZ as Number,
        maxZ as Number,
        maxSampleW as Number
    ) as ZoomRange {
        var r = new ZoomRange();
        var validFtp = (ftpW != null && (ftpW as Number) > 0);
        r.hasZones = validFtp;
        if (!hasAny) {
            r.hasSamples = false;
            return r;
        }
        r.hasSamples = true;
        if (validFtp && minZ >= 1 && maxZ >= minZ && maxZ <= 7) {
            var f = (ftpW as Number).toFloat();
            r.minZone = minZ;
            r.maxZone = maxZ;
            r.minWatts = f * ZONE_RATIO_BOUNDS[minZ - 1];
            r.maxWatts = f * ZONE_RATIO_BOUNDS[maxZ];
        } else {
            r.hasZones = false;
            r.minWatts = 0.0f;
            var linMax = maxSampleW.toFloat() * 1.15f;
            r.maxWatts = (linMax > 100.0f) ? linMax : 100.0f;
        }
        return r;
    }

    //! Map one sample to normalized Y fraction [0.0..1.0] within an auto-zoomed ZoomRange.
    //! Each displayed zone in [minZone..maxZone] occupies equal vertical height.
    //! Returns null for missing/invalid watts or an empty range.
    function zoomedFraction(watts as Number?, ftpW as Number?, range as ZoomRange) as Float? {
        if (watts == null || watts < 0 || !range.hasSamples) {
            return null;
        }
        if (range.hasZones && ftpW != null && (ftpW as Number) > 0 && range.minZone != null && range.maxZone != null) {
            var ratio = watts.toFloat() / (ftpW as Number).toFloat();
            var zi = 7;
            if (ratio < 0.55f) { zi = 1; }
            else if (ratio < 0.75f) { zi = 2; }
            else if (ratio < 0.90f) { zi = 3; }
            else if (ratio < 1.05f) { zi = 4; }
            else if (ratio < 1.20f) { zi = 5; }
            else if (ratio < 1.50f) { zi = 6; }
            var r0 = ZONE_RATIO_BOUNDS[zi - 1];
            var within = (ratio - r0) / (ZONE_RATIO_BOUNDS[zi] - r0);
            if (within < 0.0f) { within = 0.0f; }
            else if (within > 1.0f) { within = 1.0f; }
            var frac = ((zi - (range.minZone as Number)).toFloat() + within) / ((range.maxZone as Number) - (range.minZone as Number) + 1).toFloat();
            if (frac < 0.0f) { return 0.0f; }
            if (frac > 1.0f) { return 1.0f; }
            return frac;
        }
        var maxW = range.maxWatts;
        if (maxW <= 0.0f) { return 0.0f; }
        var f = watts.toFloat() / maxW;
        if (f < 0.0f) { return 0.0f; }
        if (f > 1.0f) { return 1.0f; }
        return f;
    }

    //! Pure auto-zoom calculation for a 90s power sequence + optional FTP.
    //! Returns the zoomed Y range (in zones & watts) and normalized Y position [0..1] for each sample.
    function computeZoomedPowerTrace(samples as Array<Number?>, ftpW as Number?) as ZoomedPowerTrace {
        var n = samples.size();
        var validFtp = (ftpW != null && (ftpW as Number) > 0);
        var hasAny = false;
        var minZ = 8;
        var maxZ = 0;
        var maxS = 0;
        for (var i = 0; i < n; i++) {
            var v = samples[i];
            if (v == null || (v as Number) < 0) {
                continue;
            }
            var wv = v as Number;
            hasAny = true;
            if (wv > maxS) {
                maxS = wv;
            }
            if (validFtp) {
                var z = powerZone(wv, ftpW);
                if (z != null) {
                    var zi = z as Number;
                    if (zi < minZ) {
                        minZ = zi;
                    }
                    if (zi > maxZ) {
                        maxZ = zi;
                    }
                }
            }
        }
        var range = buildZoomRange(ftpW, hasAny, (hasAny && validFtp) ? minZ : 0, maxZ, maxS);
        var fractions = new Array<Float?>[n];
        var zones = new Array<Number?>[n];
        for (var j = 0; j < n; j++) {
            var vj = samples[j];
            if (vj == null || (vj as Number) < 0) {
                fractions[j] = null;
                zones[j] = null;
            } else {
                fractions[j] = zoomedFraction(vj, ftpW, range);
                zones[j] = range.hasZones ? powerZone(vj, ftpW) : null;
            }
        }
        return new ZoomedPowerTrace(range, fractions, zones);
    }

    // ───────────────────────── Signal-Loss Alert Banner ─────────────────────────

    enum AlertTone {
        ALERT_WARN,
        ALERT_ERROR
    }

    class DashAlertInfo {
        public var tone as AlertTone;
        public var text as String;

        public function initialize(tone as AlertTone, text as String) {
            self.tone = tone;
            self.text = text;
        }
    }

    //! Return bottom alert banner when connection/pairing is disrupted, or null when healthy/idle.
    function computeAlert(
        statusKind as CgelSession.StatusKind,
        lastUploadSuccessMs as Long?,
        nowMs as Long,
        consecutiveFailures as Number,
        isBackgroundOnly as Boolean
    ) as DashAlertInfo? {
        if (statusKind == CgelSession.STATUS_REPAIR_REQUIRED) {
            return new DashAlertInfo(ALERT_ERROR, "Re-pair required");
        }
        if (statusKind == CgelSession.STATUS_PAIR_ERROR) {
            return new DashAlertInfo(ALERT_ERROR, "Invalid pair code");
        }
        if (statusKind == CgelSession.STATUS_ENDED) {
            return new DashAlertInfo(ALERT_WARN, "Ride ended");
        }
        if (statusKind == CgelSession.STATUS_PHONE_DISCONNECTED) {
            return new DashAlertInfo(ALERT_WARN, "Phone offline");
        }
        if (statusKind == CgelSession.STATUS_UPLOADING) {
            var staleThreshold = isBackgroundOnly ? CIQ3_STALE_UPLOAD_MS : STALE_UPLOAD_MS;
            if (lastUploadSuccessMs != null) {
                var ageMs = nowMs - lastUploadSuccessMs;
                if (ageMs >= staleThreshold) {
                    var ageSec = (ageMs / 1000l).toNumber();
                    if (ageSec >= 60) {
                        return new DashAlertInfo(ALERT_WARN, "No signal (" + (ageSec / 60).toString() + "m)");
                    }
                    return new DashAlertInfo(ALERT_WARN, "No signal (" + ageSec.toString() + "s)");
                }
            }
            if (consecutiveFailures >= 2) {
                return new DashAlertInfo(ALERT_WARN, "Offline - queued");
            }
        }
        return null;
    }

    // ───────────────────────── Relative Wind ─────────────────────────

    enum WindCategory {
        WIND_NONE,
        WIND_UNKNOWN_DIR,
        WIND_HEAD,
        WIND_TAIL,
        WIND_CROSS
    }

    //! Minimum riding speed (3 km/h = 0.8333 m/s) for reliable heading-based wind direction.
    const MIN_WIND_HEADING_SPEED_MPS as Float = 0.833333f;

    class RelativeWindInfo {
        public var category as WindCategory;
        public var speedMps as Float?;
        public var arrowDeg as Float?;
        public var shortLabel as String;
        public var compactLabel as String;

        public function initialize(
            category as WindCategory,
            speedMps as Float?,
            arrowDeg as Float?,
            shortLabel as String,
            compactLabel as String
        ) {
            self.category = category;
            self.speedMps = speedMps;
            self.arrowDeg = arrowDeg;
            self.shortLabel = shortLabel;
            self.compactLabel = compactLabel;
        }
    }

    //! Normalize angle to (-180.0, 180.0].
    function normalizeSignedDeg(deg as Float) as Float {
        var d = deg;
        while (d <= -180.0f) {
            d += 360.0f;
        }
        while (d > 180.0f) {
            d -= 360.0f;
        }
        return d;
    }

    //! Normalize angle to [0.0, 360.0).
    function normalizeDeg360(deg as Float) as Float {
        var d = deg;
        while (d < 0.0f) {
            d += 360.0f;
        }
        while (d >= 360.0f) {
            d -= 360.0f;
        }
        return d;
    }

    //! Compute relative wind classification and arrow rotation (0=UP/front, 90=RIGHT, 180=DOWN/into rider, 270=LEFT).
    //! - rel = windFromDeg - headingDeg in (-180, 180]
    //! - |rel| <= 45 -> headwind (red, "逆")
    //! - |rel| >= 135 -> tailwind (green, "順")
    //! - otherwise -> crosswind (orange, "側")
    //! - speed < 3 km/h or missing heading/fromDeg -> speed only, no arrow
    //! - windSpeedMps == null -> "--"
    function computeRelativeWind(
        windSpeedMps as Float?,
        windFromDeg as Float?,
        headingDeg as Float?,
        bikeSpeedMps as Float?
    ) as RelativeWindInfo {
        if (windSpeedMps == null || windSpeedMps < 0.0f) {
            return new RelativeWindInfo(WIND_NONE, null, null, "--", "--");
        }
        var spdStr = windSpeedMps.format("%.1f");
        if (windFromDeg == null ||
            headingDeg == null ||
            bikeSpeedMps == null ||
            bikeSpeedMps < MIN_WIND_HEADING_SPEED_MPS) {
            return new RelativeWindInfo(WIND_UNKNOWN_DIR, windSpeedMps, null, "W " + spdStr, "W" + spdStr);
        }

        var rel = normalizeSignedDeg(windFromDeg - headingDeg);
        var absRel = (rel < 0.0f) ? -rel : rel;
        // Arrow points where wind is blowing relative to bike nose UP (headwind rel=0 -> arrow=180 DOWN).
        var arrowDeg = normalizeDeg360(rel + 180.0f);

        if (absRel <= 45.0f) {
            return new RelativeWindInfo(WIND_HEAD, windSpeedMps, arrowDeg, "H " + spdStr, "H" + spdStr);
        }
        if (absRel >= 135.0f) {
            return new RelativeWindInfo(WIND_TAIL, windSpeedMps, arrowDeg, "T " + spdStr, "T" + spdStr);
        }
        return new RelativeWindInfo(WIND_CROSS, windSpeedMps, arrowDeg, "C " + spdStr, "C" + spdStr);
    }
}
