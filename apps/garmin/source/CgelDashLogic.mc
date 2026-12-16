import Toybox.Lang;
import Toybox.Math;

//! Pure dashboard layout, formatting, power zone, trace Y-axis, wind, and alert helpers.
//! No WatchUi, Graphics, or Communications dependencies so all logic is unit-testable.
module CgelDashLogic {

    enum LayoutMode {
        LAYOUT_FULL,
        LAYOUT_HALF,
        LAYOUT_COMPACT
    }

    const BOTTOM_MODE_CHAT as Number = 0;
    const BOTTOM_MODE_BLANK as Number = 1;

    const MIN_GAUGE_HEIGHT_PX as Number = 120;
    const MIN_GAUGE_WIDTH_PX as Number = 160;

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

    //! Choose layout mode from field dimensions and device screen height:
    //! - height < 120 px (or width < 160 px): COMPACT (power + zone color)
    //! - height >= 75% of screenHeight: FULL (header + 90s trace + 2x2 tiles + bottom bar)
    //! - otherwise: HALF (compact header + 90s trace + 2 metric rows, for map-page split)
    function determineLayoutMode(fieldW as Number, fieldH as Number, screenH as Number) as LayoutMode {
        if (fieldH < MIN_GAUGE_HEIGHT_PX || fieldW < MIN_GAUGE_WIDTH_PX) {
            return LAYOUT_COMPACT;
        }
        if (screenH > 0 && (fieldH * 4) >= (screenH * 3)) {
            return LAYOUT_FULL;
        }
        return LAYOUT_HALF;
    }

    //! Normalize bottomMode property value (0 = chat, 1 = blank/metrics; default chat).
    function normalizeBottomMode(raw as Object?) as Number {
        if (raw instanceof Number) {
            return ((raw as Number) == BOTTOM_MODE_BLANK) ? BOTTOM_MODE_BLANK : BOTTOM_MODE_CHAT;
        }
        if (raw instanceof String) {
            if ((raw as String).toLower().equals("blank")) {
                return BOTTOM_MODE_BLANK;
            }
        }
        return BOTTOM_MODE_CHAT;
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
