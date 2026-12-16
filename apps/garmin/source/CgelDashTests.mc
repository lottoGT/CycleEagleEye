import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Position;
import Toybox.System;
import Toybox.Test;

//! Connect IQ (:test) unit tests for dashboard logic, 3s power, 90s power trace, lap NP,
//! lap time, grade estimation, relative wind, layout switching, alerts, riderDash polling, and worst-case memory.

(:test)
function testLayoutModeAndFormatting(logger as Test.Logger) as Boolean {
    // edge540 (246x322)
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_FULL, CgelDashLogic.determineLayoutMode(246, 322, 322), "edge540 full");
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_HALF, CgelDashLogic.determineLayoutMode(246, 160, 322), "edge540 half");
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_COMPACT, CgelDashLogic.determineLayoutMode(246, 106, 322), "edge540 3-field compact");
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_COMPACT, CgelDashLogic.determineLayoutMode(122, 63, 322), "edge540 small tile compact");

    // edge1040 (282x470)
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_FULL, CgelDashLogic.determineLayoutMode(282, 470, 470), "edge1040 full");
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_HALF, CgelDashLogic.determineLayoutMode(282, 234, 470), "edge1040 half");
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_COMPACT, CgelDashLogic.determineLayoutMode(282, 116, 470), "edge1040 compact");

    // edge1050 (480x800)
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_FULL, CgelDashLogic.determineLayoutMode(480, 800, 800), "edge1050 full");
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_HALF, CgelDashLogic.determineLayoutMode(480, 399, 800), "edge1050 half");
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_FULL, CgelDashLogic.determineLayoutMode(480, 600, 800), "exact 75% is full");
    Test.assertEqualMessage(CgelDashLogic.LAYOUT_HALF, CgelDashLogic.determineLayoutMode(480, 599, 800), "below 75% is half");

    // Formatting
    Test.assertEqualMessage("1:23:45", CgelDashLogic.formatTimerHms(5025000), "timer H:MM:SS");
    Test.assertEqualMessage("--:--", CgelDashLogic.formatTimerHms(null), "null timer");
    Test.assertEqualMessage("--", CgelDashLogic.formatLapTime(null), "null lap time");
    Test.assertEqualMessage("--", CgelDashLogic.formatLapTime(-1000), "negative lap time");
    Test.assertEqualMessage("00:00", CgelDashLogic.formatLapTime(0), "zero lap time");
    Test.assertEqualMessage("12:48", CgelDashLogic.formatLapTime(768000), "MM:SS lap time");
    Test.assertEqualMessage("1:05:12", CgelDashLogic.formatLapTime(3912000), "H:MM:SS lap time");

    Test.assertEqualMessage("42.15", CgelDashLogic.formatDistanceKm(42150.0f), "distance km 2 decimals");
    Test.assertEqualMessage("--", CgelDashLogic.formatDistanceKm(null), "null distance");
    Test.assertEqualMessage("42.7", CgelDashLogic.formatDistanceKm1(42700.0f), "distance km 1 decimal");
    Test.assertEqualMessage("--", CgelDashLogic.formatDistanceKm1(null), "null distance 1d");

    // 24-hour clock formatting (HH:MM)
    Test.assertEqualMessage("00:05", CgelDashLogic.formatClockHhMm(0, 5), "clock midnight");
    Test.assertEqualMessage("09:30", CgelDashLogic.formatClockHhMm(9, 30), "clock morning");
    Test.assertEqualMessage("14:08", CgelDashLogic.formatClockHhMm(14, 8), "clock afternoon");
    Test.assertEqualMessage("23:59", CgelDashLogic.formatClockHhMm(23, 59), "clock late night");
    Test.assertEqualMessage("--:--", CgelDashLogic.formatClockHhMm(null, 10), "clock null hour");
    Test.assertEqualMessage("--:--", CgelDashLogic.formatClockHhMm(10, null), "clock null min");
    Test.assertEqualMessage("--:--", CgelDashLogic.formatClockHhMm(-1, 0), "clock negative hour");
    Test.assertEqualMessage("--:--", CgelDashLogic.formatClockHhMm(24, 0), "clock hour 24 invalid");
    Test.assertEqualMessage("--:--", CgelDashLogic.formatClockHhMm(12, 60), "clock min 60 invalid");

    // FTP setting normalization & priority (UserProfile -> settings -> null)
    Test.assertMessage(CgelDashLogic.normalizeFtpSetting(0) == null, "ftp 0 -> unset");
    Test.assertMessage(CgelDashLogic.normalizeFtpSetting(-5) == null, "ftp negative -> unset");
    Test.assertMessage(CgelDashLogic.normalizeFtpSetting(601) == null, "ftp > 600 -> unset");
    Test.assertMessage(CgelDashLogic.normalizeFtpSetting(null) == null, "ftp null -> unset");
    Test.assertEqualMessage(250, CgelDashLogic.normalizeFtpSetting(250), "ftp int 250");
    Test.assertEqualMessage(265, CgelDashLogic.normalizeFtpSetting("265"), "ftp string 265");
    Test.assertEqualMessage(280, CgelDashLogic.resolveEffectiveFtpW(280, 250), "profile FTP wins over settings");
    Test.assertEqualMessage(250, CgelDashLogic.resolveEffectiveFtpW(null, 250), "settings FTP fallback when profile null");
    Test.assertEqualMessage(250, CgelDashLogic.resolveEffectiveFtpW(0, 250), "settings FTP fallback when profile 0");
    Test.assertMessage(CgelDashLogic.resolveEffectiveFtpW(null, null) == null, "both null -> no FTP");
    return true;
}

(:test)
function testPower3sLapNpAndZones(logger as Test.Logger) as Boolean {
    var pm = new CgelPowerMetrics();
    Test.assertMessage(pm.getPower3s() == null, "initial 3s power is null");
    Test.assertMessage(pm.getLapNp() == null, "initial lap NP is null");
    Test.assertMessage(pm.getLapElapsedMs() == null, "initial lap time is null");

    // No power meter: null samples must keep 3s power and NP null (never estimate)
    for (var k = 0; k < 35; k++) {
        pm.addSample(null, true, (k + 1) * 1000, ((k + 1) * 1000).toLong());
    }
    Test.assertMessage(pm.getPower3s() == null, "no power meter -> 3s null");
    Test.assertMessage(pm.getLapNp() == null, "no power meter -> NP null");
    Test.assertMessage(!pm.getTraceBuffer().hasAnySample(35000l), "no power meter -> trace empty");

    // 3s rolling average
    pm.onTimerReset();
    pm.addSample(200, true, 1000, 1000l);
    Test.assertEqualMessage(200, pm.getPower3s(), "1 sample = 200");
    pm.addSample(230, true, 2000, 2000l);
    Test.assertEqualMessage(215, pm.getPower3s(), "2 samples avg = 215");
    pm.addSample(260, true, 3000, 3000l);
    Test.assertEqualMessage(230, pm.getPower3s(), "3 samples avg = 230");
    pm.addSample(290, true, 4000, 4000l);
    Test.assertEqualMessage(260, pm.getPower3s(), "rolling 3s avg = (230+260+290)/3");

    // Constant 200W for 29s -> NP still null; at 30s -> NP == 200
    pm.onTimerReset();
    for (var i = 1; i <= 29; i++) {
        pm.addSample(200, true, i * 1000, (i * 1000).toLong());
    }
    Test.assertMessage(pm.getLapNp() == null, "NP null before 30s");
    pm.addSample(200, true, 30000, 30000l);
    Test.assertEqualMessage(200, pm.getLapNp(), "constant 200W -> NP 200");

    // Variable power: 30s @ 300W + 30s @ 100W -> NP > 200W average
    pm.onTimerLap();
    Test.assertMessage(pm.getLapNp() == null, "onTimerLap resets NP");
    for (var s = 1; s <= 30; s++) {
        pm.addSample(300, true, (30 + s) * 1000, ((30 + s) * 1000).toLong());
    }
    for (var s2 = 1; s2 <= 30; s2++) {
        pm.addSample(100, true, (60 + s2) * 1000, ((60 + s2) * 1000).toLong());
    }
    var varNp = pm.getLapNp();
    Test.assertMessage(varNp != null && varNp > 220 && varNp < 265, "variable power NP > avg (200W)");

    // onTimerReset clears NP and trace
    pm.onTimerReset();
    Test.assertMessage(pm.getLapNp() == null, "onTimerReset clears NP");

    // Power zones (FTP = 250), chip labels, range text, boundary watts
    Test.assertMessage(CgelDashLogic.powerZone(200, null) == null, "null FTP -> null zone");
    Test.assertMessage(CgelDashLogic.powerZone(null, 250) == null, "null power -> null zone");
    Test.assertMessage(CgelDashLogic.powerZone(-1, 250) == null, "negative power -> null zone");
    Test.assertEqualMessage(1, CgelDashLogic.powerZone(0, 250), "0W -> Z1");
    Test.assertEqualMessage(1, CgelDashLogic.powerZone(137, 250), "54.8% -> Z1");
    Test.assertEqualMessage(2, CgelDashLogic.powerZone(138, 250), "55.2% -> Z2");
    Test.assertEqualMessage(3, CgelDashLogic.powerZone(188, 250), "75.2% -> Z3");
    Test.assertEqualMessage(4, CgelDashLogic.powerZone(245, 250), "98% -> Z4");
    Test.assertEqualMessage(5, CgelDashLogic.powerZone(275, 250), "110% -> Z5");
    Test.assertEqualMessage(6, CgelDashLogic.powerZone(350, 250), "140% -> Z6");
    Test.assertEqualMessage(7, CgelDashLogic.powerZone(400, 250), "160% -> Z7");

    Test.assertEqualMessage("Z4 THR", CgelDashLogic.zoneChipLabel(4), "Z4 chip label");
    Test.assertEqualMessage("Z7 SPR", CgelDashLogic.zoneChipLabel(7), "Z7 chip label");
    Test.assertMessage(!CgelDashLogic.zoneUseLightChipText(4), "Z4 uses dark chip text");
    Test.assertMessage(CgelDashLogic.zoneUseLightChipText(7), "Z7 uses light chip text");
    Test.assertEqualMessage("225-263 W", CgelDashLogic.zoneRangeText(4, 250), "Z4 range text");
    Test.assertEqualMessage("375+ W", CgelDashLogic.zoneRangeText(7, 250), "Z7 range text");
    Test.assertMessage(CgelDashLogic.zoneRangeText(4, null) == null, "null FTP -> null range");
    Test.assertEqualMessage("Z1 0-138", CgelDashLogic.zoneCompactChipText(1, 250), "Z1 compact chip");
    Test.assertEqualMessage("Z4 225-263", CgelDashLogic.zoneCompactChipText(4, 250), "Z4 compact chip");
    Test.assertEqualMessage("Z6 300-375", CgelDashLogic.zoneCompactChipText(6, 250), "Z6 compact chip");
    Test.assertEqualMessage("Z7 375+", CgelDashLogic.zoneCompactChipText(7, 250), "Z7 compact chip");
    Test.assertMessage(CgelDashLogic.zoneCompactChipText(4, null) == null, "null FTP -> null compact chip");
    Test.assertMessage(CgelDashLogic.zoneCompactChipText(null, 250) == null, "null zone -> null compact chip");

    var bounds = CgelDashLogic.zoneBoundaryWatts(250);
    Test.assertMessage(bounds != null && bounds.size() == 6, "6 boundary watts");
    if (bounds != null) {
        Test.assertEqualMessage(138, bounds[0], "Z1/Z2 138W");
        Test.assertEqualMessage(188, bounds[1], "Z2/Z3 188W");
        Test.assertEqualMessage(225, bounds[2], "Z3/Z4 225W");
        Test.assertEqualMessage(263, bounds[3], "Z4/Z5 263W");
        Test.assertEqualMessage(300, bounds[4], "Z5/Z6 300W");
        Test.assertEqualMessage(375, bounds[5], "Z6/Z7 375W");
    }
    Test.assertMessage(CgelDashLogic.zoneBoundaryWatts(null) == null, "null FTP -> null bounds");

    // piecewiseFraction: 7 equal-height zones (1/7 each), capped at 200% FTP
    Test.assertMessage(CgelDashLogic.piecewiseFraction(null, 200) == null, "null watts -> null fraction");
    Test.assertMessage(CgelDashLogic.piecewiseFraction(200, null) == null, "null FTP -> null fraction");
    Test.assertMessage(CgelDashLogic.piecewiseFraction(200, 0) == null, "zero FTP -> null fraction");
    Test.assertMessage(CgelDashLogic.piecewiseFraction(-5, 200) == null, "negative watts -> null fraction");

    assertFloatNear(0.0f, CgelDashLogic.piecewiseFraction(0, 200), "0W -> 0/7");
    assertFloatNear(1.0f / 7.0f, CgelDashLogic.piecewiseFraction(110, 200), "55% FTP -> 1/7");
    assertFloatNear(2.0f / 7.0f, CgelDashLogic.piecewiseFraction(150, 200), "75% FTP -> 2/7");
    assertFloatNear(3.0f / 7.0f, CgelDashLogic.piecewiseFraction(180, 200), "90% FTP -> 3/7");
    assertFloatNear(4.0f / 7.0f, CgelDashLogic.piecewiseFraction(210, 200), "105% FTP -> 4/7");
    assertFloatNear(5.0f / 7.0f, CgelDashLogic.piecewiseFraction(240, 200), "120% FTP -> 5/7");
    assertFloatNear(6.0f / 7.0f, CgelDashLogic.piecewiseFraction(300, 200), "150% FTP -> 6/7");
    assertFloatNear(1.0f, CgelDashLogic.piecewiseFraction(400, 200), "200% FTP -> 1.0");
    assertFloatNear(1.0f, CgelDashLogic.piecewiseFraction(600, 200), "300% FTP -> clamped 1.0");
    assertFloatNear(1.5f / 7.0f, CgelDashLogic.piecewiseFraction(130, 200), "65% FTP -> midpoint of Z2 (1.5/7)");
    return true;
}

(:test)
function testPowerTraceBuffer90s(logger as Test.Logger) as Boolean {
    var buf = new CgelPowerTraceBuffer();
    Test.assertMessage(!buf.hasAnySample(10000l), "empty buffer has no samples");

    // Push 90 consecutive 1 Hz samples (sec 10..99), including real 0W coasting at sec 20
    for (var s = 10; s < 100; s++) {
        var w = (s == 20) ? 0 : (100 + s);
        buf.add(w, s.toLong() * 1000l);
    }
    var endSec = buf.resolveEndSec(99000l);
    Test.assertEqualMessage(99l, endSec, "endSec matches latest sec");
    Test.assertEqualMessage(110, buf.getSampleAt(endSec, 0), "oldest slot 0 = sec 10");
    Test.assertEqualMessage(0, buf.getSampleAt(endSec, 10), "real 0W preserved at sec 20");
    Test.assertEqualMessage(199, buf.getSampleAt(endSec, 89), "newest slot 89 = sec 99");

    // Multiple samples in same second are averaged
    buf.add(241, 99400l); // (199 + 241) / 2 = 220
    Test.assertEqualMessage(220, buf.getSampleAt(endSec, 89), "same-second samples averaged");

    // Jitter grace (< 1.5s ahead of last sample stays aligned to lastSec)
    var gracedEnd = buf.resolveEndSec(100500l); // 100500 - 99400 = 1100ms < 1500ms
    Test.assertEqualMessage(99l, gracedEnd, "jitter grace keeps endSec=99");
    Test.assertEqualMessage(220, buf.getSampleAt(gracedEnd, 89), "jitter grace avoids rightmost blank");

    // After grace window (>= 1.5s), sec 100 becomes blank (null) and sec 99 shifts left to slot 88
    var expiredEnd = buf.resolveEndSec(100950l); // 100950 - 99400 = 1550ms >= 1500ms
    Test.assertEqualMessage(100l, expiredEnd, "after grace endSec advances to 100");
    Test.assertMessage(buf.getSampleAt(expiredEnd, 89) == null, "missing newest second is null");
    Test.assertEqualMessage(220, buf.getSampleAt(expiredEnd, 88), "previous second shifted to 88");

    // Dropout gap (sec 100..104 missing, resume at sec 105) leaves slots 100..104 null (never 0)
    buf.add(null, 102000l);
    buf.add(250, 105000l);
    var gapEnd = buf.resolveEndSec(105000l);
    Test.assertEqualMessage(250, buf.getSampleAt(gapEnd, 89), "sec 105 = 250W");
    for (var g = 84; g <= 88; g++) {
        Test.assertMessage(buf.getSampleAt(gapEnd, g) == null, "gap slot stays null");
    }
    Test.assertEqualMessage(220, buf.getSampleAt(gapEnd, 83), "sec 99 intact before gap");

    // Stale > 90s: all visible slots become null
    Test.assertMessage(!buf.hasAnySample(200000l), "stale > 90s -> hasAnySample false");

    // Backwards clock jump clears old data
    buf.add(180, 50000l);
    var backEnd = buf.resolveEndSec(50000l);
    Test.assertEqualMessage(180, buf.getSampleAt(backEnd, 89), "backwards jump keeps new sample");
    Test.assertMessage(buf.getSampleAt(backEnd, 88) == null, "backwards jump clears prior slots");
    return true;
}

(:test)
function testLapTimeTrackingAndAlertBanner(logger as Test.Logger) as Boolean {
    var pm = new CgelPowerMetrics();
    Test.assertMessage(pm.getLapElapsedMs() == null, "unstarted lap time is null");

    pm.onTimerStart();
    Test.assertEqualMessage(0, pm.getLapElapsedMs(), "onTimerStart sets lap time 0");

    pm.addSample(210, true, 65000, 65000l);
    Test.assertEqualMessage(65000, pm.getLapElapsedMs(), "lap 1 tracks timerTime");
    Test.assertEqualMessage("01:05", CgelDashLogic.formatLapTime(pm.getLapElapsedMs()), "lap 1 formats 01:05");

    pm.onTimerLap();
    Test.assertEqualMessage(0, pm.getLapElapsedMs(), "onTimerLap resets lap time to 0");
    pm.addSample(220, true, 80000, 80000l);
    Test.assertEqualMessage(15000, pm.getLapElapsedMs(), "lap 2 counts from lap start");
    Test.assertEqualMessage("00:15", CgelDashLogic.formatLapTime(pm.getLapElapsedMs()), "lap 2 formats 00:15");

    pm.onTimerReset();
    Test.assertMessage(pm.getLapElapsedMs() == null, "onTimerReset clears lap time to null");

    // Signal-loss alert banner logic
    var now = 1000000l;
    Test.assertMessage(
        CgelDashLogic.computeAlert(CgelSession.STATUS_UPLOADING, now - 5000l, now, 0, false) == null,
        "healthy modern upload -> no alert"
    );
    var staleModern = CgelDashLogic.computeAlert(CgelSession.STATUS_UPLOADING, now - 35000l, now, 0, false);
    Test.assertMessage(staleModern != null && staleModern.tone == CgelDashLogic.ALERT_WARN, "stale >= 30s modern -> warn alert");

    // CIQ 3.3 5-minute batch cadence must NOT false-alert at 4 minutes
    Test.assertMessage(
        CgelDashLogic.computeAlert(CgelSession.STATUS_UPLOADING, now - 240000l, now, 0, true) == null,
        "CIQ3 4-min normal interval -> no alert"
    );
    var staleCiq3 = CgelDashLogic.computeAlert(CgelSession.STATUS_UPLOADING, now - 700000l, now, 0, true);
    Test.assertMessage(staleCiq3 != null && staleCiq3.tone == CgelDashLogic.ALERT_WARN, "CIQ3 >11 min stale -> warn alert");

    var disc = CgelDashLogic.computeAlert(CgelSession.STATUS_PHONE_DISCONNECTED, null, now, 0, false);
    Test.assertMessage(disc != null && disc.tone == CgelDashLogic.ALERT_WARN, "phone disconnected -> warn");
    var repair = CgelDashLogic.computeAlert(CgelSession.STATUS_REPAIR_REQUIRED, null, now, 0, false);
    Test.assertMessage(repair != null && repair.tone == CgelDashLogic.ALERT_ERROR, "repair required -> error");
    Test.assertMessage(
        CgelDashLogic.computeAlert(CgelSession.STATUS_UNPAIRED, null, now, 0, false) == null,
        "unpaired -> no alert"
    );
    return true;
}

function assertFloatNear(expected as Float, actual as Float?, msg as String) as Void {
    Test.assertMessage(actual != null, msg + " (expected non-null)");
    if (actual != null) {
        var diff = actual - expected;
        if (diff < 0.0f) {
            diff = -diff;
        }
        Test.assertMessage(diff < 0.0005f, msg + " (expected=" + expected.toString() + ", actual=" + actual.toString() + ")");
    }
}

(:test)
function testGradeEstimatorFlatClimbNoiseAndSlowSpeed(logger as Test.Logger) as Boolean {
    // 1. Insufficient distance (< 50 m) -> null
    var ge = new CgelGradeEstimator();
    for (var i = 0; i <= 4; i++) {
        ge.addSample((i * 10).toFloat(), 100.0f, 8.0f);
    }
    Test.assertMessage(ge.getGradePct() == null, "grade null under 50m");

    // 2. Flat road -> 0.0%
    for (var i2 = 5; i2 <= 20; i2++) {
        ge.addSample((i2 * 10).toFloat(), 100.0f, 8.0f);
    }
    var flatG = ge.getGradePct();
    Test.assertMessage(flatG != null && flatG > -0.1f && flatG < 0.1f, "flat road grade ~0%");

    // 3. 5% climb -> converges near 5.0%
    ge.reset();
    for (var c = 0; c <= 40; c++) {
        var dist = (c * 5).toFloat(); // 5 m/s = 18 km/h
        ge.addSample(dist, 100.0f + (dist * 0.05f), 5.0f);
    }
    var climbG = ge.getGradePct();
    Test.assertMessage(climbG != null && climbG > 4.6f && climbG < 5.4f, "5% climb grade ~5.0%");

    // 4. Slow speed (< 2 km/h = 0.556 m/s) holds previous grade even with barometric drift
    ge.addSample(202.0f, 120.0f, 0.3f);
    var heldG = ge.getGradePct();
    Test.assertMessage(heldG != null && climbG != null && heldG == climbG, "slow speed holds previous grade");

    // 5. Altitude noise on flat road (+/- 0.8 m alternating) stays smoothed within +/- 1.2%
    ge.reset();
    for (var n = 0; n <= 35; n++) {
        var d = (n * 8).toFloat();
        var noise = ((n % 2) == 0) ? 0.8f : -0.8f;
        ge.addSample(d, 200.0f + noise, 8.0f);
    }
    var noisyG = ge.getGradePct();
    Test.assertMessage(noisyG != null && noisyG > -1.2f && noisyG < 1.2f, "altitude noise smoothed < 1.2%");
    return true;
}

(:test)
function testRelativeWindClassificationAndArrow(logger as Test.Logger) as Boolean {
    // Null wind -> "--"
    var none = CgelDashLogic.computeRelativeWind(null, 90.0f, 0.0f, 8.0f);
    Test.assertEqualMessage(CgelDashLogic.WIND_NONE, none.category, "null wind");
    Test.assertEqualMessage("--", none.shortLabel, "null wind label");
    Test.assertMessage(none.arrowDeg == null, "null wind no arrow");

    // Speed < 3 km/h (0.833 m/s) -> speed only, no arrow
    var slow = CgelDashLogic.computeRelativeWind(4.2f, 0.0f, 0.0f, 0.5f);
    Test.assertEqualMessage(CgelDashLogic.WIND_UNKNOWN_DIR, slow.category, "slow speed unknown dir");
    Test.assertMessage(slow.arrowDeg == null, "slow speed no arrow");
    Test.assertEqualMessage("W 4.2", slow.shortLabel, "slow speed label");

    // Headwind from 20 deg right while riding North (0 deg) -> arrow = 200 deg
    var head = CgelDashLogic.computeRelativeWind(4.2f, 20.0f, 0.0f, 9.0f);
    var headDeg = head.arrowDeg;
    Test.assertEqualMessage(CgelDashLogic.WIND_HEAD, head.category, "headwind");
    Test.assertEqualMessage("H 4.2", head.shortLabel, "headwind label");
    Test.assertMessage(headDeg != null && headDeg > 199.9f && headDeg < 200.1f, "headwind arrow 200 deg");

    // Tailwind: riding North (0 deg), South wind (from 180 deg) -> arrow = 0 deg (UP)
    var tail = CgelDashLogic.computeRelativeWind(5.5f, 180.0f, 0.0f, 9.0f);
    var tailDeg = tail.arrowDeg;
    Test.assertEqualMessage(CgelDashLogic.WIND_TAIL, tail.category, "tailwind");
    Test.assertEqualMessage("T 5.5", tail.shortLabel, "tailwind label");
    Test.assertMessage(tailDeg != null && tailDeg < 0.1f, "tailwind arrow 0 deg");

    // Crosswind: riding East (90 deg), South wind (from 180 deg) -> rel = +90 -> arrow = 270 (LEFT)
    var cross = CgelDashLogic.computeRelativeWind(3.1f, 180.0f, 90.0f, 9.0f);
    var crossDeg = cross.arrowDeg;
    Test.assertEqualMessage(CgelDashLogic.WIND_CROSS, cross.category, "crosswind");
    Test.assertEqualMessage("C 3.1", cross.shortLabel, "crosswind label");
    Test.assertMessage(crossDeg != null && crossDeg > 269.9f && crossDeg < 270.1f, "crosswind arrow 270 deg");
    return true;
}

(:test)
function testRiderDashPollingSingleFlightChatAndTimeUpdate(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;
    var clock = new TestClock(startsAt + 10000l);
    var store = new MockStore();
    var http = new MockHttpClient();
    var session = new CgelSession(store, http, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);

    session.syncSettings("https://ride.example.com", "123456");
    http.respondLast(200, TestClock.makePairResponseDict("evt_d", "tok_d", startsAt, endsAt, "live"));
    Test.assertEqualMessage(1, http.requests.size(), "pair done");

    // 1. Upload starts -> dash MUST NOT fire concurrently (shared single-flight)
    session.onComputeTick(1000l, true, new CgelFix(24.1d, 120.6d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 220, 90);
    session.onDashTick(1000l);
    Test.assertEqualMessage(2, http.requests.size(), "only telemetry POST in flight");
    Test.assertEqualMessage("POST", http.requests[1].method, "req 1 is POST");
    http.respondLast(200, { "accepted" => 1, "status" => "live" } as Dictionary<Object, Object>);

    // 2. Now HTTP idle -> onDashTick sends GET /api/events/evt_d/dash (no afterChatId initially)
    session.onDashTick(2000l);
    Test.assertEqualMessage(3, http.requests.size(), "dash GET sent");
    Test.assertEqualMessage("GET", http.requests[2].method, "req 2 is GET");
    Test.assertEqualMessage("https://ride.example.com/api/events/evt_d/dash", http.requests[2].url, "dash url");
    Test.assertMessage(http.requests[2].params == null, "no afterChatId on first poll");

    // While dash GET is in flight, telemetry upload MUST NOT fire concurrently
    session.onComputeTick(15000l, true, new CgelFix(24.11d, 120.61d, Position.QUALITY_GOOD), 100.0f, 8.0f, 0.0f, 150, 220, 90);
    Test.assertEqualMessage(3, http.requests.size(), "upload blocked while dash GET in flight");

    // Respond with FTP, gap, wind, and 2 chat messages
    http.respondLast(200, {
        "serverTime" => clock.nowMs,
        "status" => "live",
        "startsAt" => startsAt,
        "endsAt" => endsAt,
        "finished" => false,
        "ftpW" => 260,
        "rankingMode" => "route",
        "rank" => 2,
        "rankedCount" => 5,
        "gap" => { "to" => "leader", "meters" => 1200, "name" => "阿明" },
        "wind" => { "speedMps" => 4.2f, "gustMps" => 6.0f, "fromDeg" => 20.0f, "time" => clock.nowMs, "kind" => "observation" },
        "chat" => [
            { "id" => "c1", "sentAt" => clock.nowMs - 5000l, "kind" => "host", "nickname" => "主辦人", "text" => "小心下坡", "quickId" => null },
            { "id" => "c2", "sentAt" => clock.nowMs - 1000l, "kind" => "spectator", "nickname" => "小美", "text" => "加油", "quickId" => null }
        ]
    } as Dictionary<Object, Object>);

    var dash = session.getDashState();
    Test.assertEqualMessage(260, dash.ftpW, "ftpW from riderDash");
    Test.assertEqualMessage("leader", dash.gapTo, "gapTo leader");
    Test.assertEqualMessage(2, dash.getChatCount(), "2 chat items");
    Test.assertEqualMessage("小美（觀戰）", dash.getChatMessages()[1].senderLabel, "spectator label");
    Test.assertMessage(dash.getChatMessages()[1].isHighlighted(44000l), "highlighted within 30s");
    Test.assertMessage(!dash.getChatMessages()[1].isHighlighted(46000l), "highlight expires after 30s");

    // 3. Before 15s elapsed (tick 25000 < 15000 + 15000 = 30000): no dash poll yet
    session.onDashTick(25000l);
    Test.assertEqualMessage(3, http.requests.size(), "respects 15s DASH_POLL_MS");

    // 4. At tick 31000: sends GET with afterChatId=c2; host moves startsAt +2h later!
    session.onDashTick(31000l);
    Test.assertEqualMessage(4, http.requests.size(), "2nd dash GET sent");
    var p2 = http.requests[3].params;
    Test.assertMessage(p2 != null && "c2".equals(p2["afterChatId"]), "passes afterChatId=c2");

    var newStartsAt = clock.nowMs + 7200000l;
    var newEndsAt = newStartsAt + 7200000l;
    http.respondLast(200, {
        "serverTime" => clock.nowMs,
        "status" => "scheduled",
        "startsAt" => newStartsAt,
        "endsAt" => newEndsAt,
        "finished" => false,
        "ftpW" => 260,
        "rankingMode" => "route",
        "rank" => 1,
        "rankedCount" => 5,
        "gap" => { "to" => "second", "meters" => 300, "name" => "小華" },
        "wind" => null,
        "chat" => [
            { "id" => "c3", "sentAt" => clock.nowMs, "kind" => "rider", "nickname" => "阿明", "text" => "m3", "quickId" => null },
            { "id" => "c4", "sentAt" => clock.nowMs, "kind" => "rider", "nickname" => "阿明", "text" => "m4", "quickId" => null },
            { "id" => "c5", "sentAt" => clock.nowMs, "kind" => "rider", "nickname" => "阿明", "text" => "m5", "quickId" => null },
            { "id" => "c6", "sentAt" => clock.nowMs, "kind" => "rider", "nickname" => "阿明", "text" => "機械故障了", "quickId" => "mechanical" }
        ]
    } as Dictionary<Object, Object>);

    // Chat capped at 5 (c2..c6), pairing startsAt updated & persisted, status becomes waiting start
    Test.assertEqualMessage(5, dash.getChatCount(), "chat capped at 5");
    Test.assertEqualMessage("c2", dash.getChatMessages()[0].id, "oldest retained is c2");
    Test.assertMessage(dash.getChatMessages()[4].isMechanical, "mechanical flagged");
    var savedPairing = store.pairing;
    Test.assertMessage(savedPairing != null && savedPairing.startsAtMs == newStartsAt, "startsAt persisted");
    Test.assertEqualMessage(CgelSession.STATUS_WAITING_START, session.getStatusKind(), "status updated to waiting start");

    // 5. 401 and 404 from riderDash -> 請重新配對
    clock.nowMs = newStartsAt + 10000l;
    session.onDashTick(50000l);
    Test.assertEqualMessage(5, http.requests.size(), "dash resumes in new window");
    http.respondLast(401, null);
    Test.assertEqualMessage("請重新配對", session.getStatusText(), "dash 401 -> 請重新配對");

    var store404 = new MockStore();
    var http404 = new MockHttpClient();
    var s404 = new CgelSession(store404, http404, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);
    s404.syncSettings("https://ride.example.com", "123456");
    http404.respondLast(200, TestClock.makePairResponseDict("evt_d404", "tok_d404", newStartsAt, newEndsAt, "live"));
    s404.onDashTick(1000l);
    http404.respondLast(404, null);
    Test.assertEqualMessage("請重新配對", s404.getStatusText(), "dash 404 -> 請重新配對");
    return true;
}

(:test)
function testDashboardWorstCaseMemoryAndRender(logger as Test.Logger) as Boolean {
    var before = System.getSystemStats().usedMemory;
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;
    var clock = new TestClock(startsAt + 60000l);
    var store = new MockStore();
    var http = new MockHttpClient();
    var session = new CgelSession(store, http, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);
    session.syncSettings("https://ride.example.com", "123456");
    http.respondLast(200, TestClock.makePairResponseDict("evt_mem", "tok_mem", startsAt, endsAt, "live"));

    // Populate 5 max-length (60-char) chat messages + full dash state
    var longMsg = "這是一則六十個字元的測試聊天訊息用來驗證車錶儀表板在最壞情況下的記憶體用量是否維持在安全範圍內喔喔喔喔喔喔喔喔喔喔喔喔";
    session.onDashTick(1000l);
    http.respondLast(200, {
        "serverTime" => clock.nowMs,
        "status" => "live",
        "startsAt" => startsAt,
        "endsAt" => endsAt,
        "finished" => false,
        "ftpW" => 250,
        "rankingMode" => "route",
        "rank" => 2,
        "rankedCount" => 12,
        "gap" => { "to" => "leader", "meters" => 1234, "name" => "領先者阿明" },
        "wind" => { "speedMps" => 4.2f, "gustMps" => 7.5f, "fromDeg" => 25.0f, "time" => clock.nowMs, "kind" => "observation" },
        "chat" => [
            { "id" => "m1", "sentAt" => clock.nowMs, "kind" => "rider", "nickname" => "車手一號", "text" => longMsg, "quickId" => null },
            { "id" => "m2", "sentAt" => clock.nowMs, "kind" => "spectator", "nickname" => "觀戰親友二號", "text" => longMsg, "quickId" => null },
            { "id" => "m3", "sentAt" => clock.nowMs, "kind" => "host", "nickname" => "主辦人", "text" => longMsg, "quickId" => null },
            { "id" => "m4", "sentAt" => clock.nowMs, "kind" => "rider", "nickname" => "車手四號", "text" => longMsg, "quickId" => null },
            { "id" => "m5", "sentAt" => clock.nowMs, "kind" => "rider", "nickname" => "車手五號", "text" => longMsg, "quickId" => "mechanical" }
        ]
    } as Dictionary<Object, Object>);

    // Fill queue to 240 points offline
    clock.phoneConnected = false;
    for (var i = 0; i < 240; i++) {
        session.onComputeTick(
            10000l + (i.toLong() * 3000l),
            true,
            new CgelFix(24.1477d + (i.toDouble() * 0.0001d), 120.6736d + (i.toDouble() * 0.0001d), Position.QUALITY_GOOD),
            350.0f + (i.toFloat() * 0.2f),
            8.5f,
            1.2f,
            155,
            245,
            88
        );
    }
    Test.assertEqualMessage(240, session.getQueuedCount(), "queue full at 240");

    // Trigger 1 upload batch (25 items) in flight while queue is at 240
    clock.phoneConnected = true;
    session.onComputeTick(800000l, true, new CgelFix(24.17d, 120.69d, Position.QUALITY_GOOD), 400.0f, 8.5f, 1.2f, 155, 245, 88);

    // Instantiate real view with 90s power trace populated + measure runtime delta
    var view = new GodEyeRiderView(session, CgelDashLogic.BOTTOM_MODE_CHAT);
    view.setTestSensors(162, 88, 42700.0f, 28.4f / 3.6f, 0.0f, 6.5f, 250);
    var pm = view.getPowerMetrics();
    pm.onTimerStart();
    for (var t = 0; t < 90; t++) {
        var pw = 180 + ((t * 3) % 120);
        pm.addSample(pw, true, (t + 1) * 1000, ((t + 1) * 1000).toLong());
    }

    var stats = System.getSystemStats();
    var heapDelta = stats.usedMemory - before;
    logger.debug(
        "Dashboard worst-case heapDelta=" + heapDelta.toString() +
        "B (testVmUsed=" + stats.usedMemory.toString() + "B)"
    );

    // Exercise all layouts (full light/dark, half, compact, blank bottom, no-FTP, no-power)
    var ds = System.getDeviceSettings();
    var sw = ds.screenWidth;
    var sh = ds.screenHeight;
    DashboardRenderTest.draw(view, sw, sh, sh, 90000l);
    DashboardRenderTest.draw(view, sw, (sh / 2) - 1, sh, 90000l);
    DashboardRenderTest.draw(view, sw, 79, sh, 90000l);
    view.setBottomMode(CgelDashLogic.BOTTOM_MODE_BLANK);
    DashboardRenderTest.draw(view, sw, sh, sh, 90000l);
    // No FTP (no zones)
    view.setTestSensors(162, 88, 42700.0f, 28.4f / 3.6f, 0.0f, 6.5f, null);
    DashboardRenderTest.draw(view, sw, sh, sh, 90000l);
    // No power (power disconnected)
    pm.onTimerReset();
    view.setTestSensors(162, 88, 42700.0f, 28.4f / 3.6f, 0.0f, 6.5f, 250);
    DashboardRenderTest.draw(view, sw, sh, sh, 90000l);

    // Heap delta of full session + 240 queue + 25-item upload batch + 5x60-char chats + 90s trace + view must stay under 64 KB
    Test.assertMessage(heapDelta < 65536, "worst-case runtime heap delta must stay under 64KB");
    return true;
}

(:test)
class MockBackgroundHttpClient extends CgelHttpInterface {
    public var requests as Array<MockHttpRequest> = [] as Array<MockHttpRequest>;
    public var lastDashUrl as String?;
    public var lastDashBase as String?;
    public var lastDashAfter as String?;
    public var lastDashCallback as (Method(responseCode as Number, data as Dictionary or String or Null) as Void)?;
    public var readyFlag as Boolean = true;
    public var cancelCount as Number = 0;

    public function initialize() {
        CgelHttpInterface.initialize();
    }

    public function isBackgroundOnly() as Boolean {
        return true;
    }

    public function ready(nowMs as Long) as Boolean {
        return readyFlag;
    }

    public function cancel() as Void {
        cancelCount++;
    }

    public function setNextDashFetch(
        url as String?,
        dashBase as String?,
        afterChatId as String?,
        callback as (Method(responseCode as Number, data as Dictionary or String or Null) as Void)?
    ) as Void {
        lastDashUrl = url;
        lastDashBase = dashBase;
        lastDashAfter = afterChatId;
        lastDashCallback = callback;
    }

    public function postJson(
        url as String,
        body as Dictionary<Object, Object>,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) as Void {
        requests.add(new MockHttpRequest(url, body, bearerToken, callback));
    }

    public function respondLast(
        code as Number,
        data as Dictionary<Object, Object> or String or Null,
        dashCode as Number?,
        dashData as Dictionary<Object, Object> or String or Null
    ) as Void {
        var req = requests[requests.size() - 1];
        var dcb = lastDashCallback;
        lastDashCallback = null;
        req.callback.invoke(code, data as Dictionary or String or Null);
        if (dcb != null && dashCode != null) {
            dcb.invoke(dashCode, dashData as Dictionary or String or Null);
        }
    }
}

(:test)
function testCiq3BackgroundBatchUploadAndChainedDash(logger as Test.Logger) as Boolean {
    var startsAt = 1796263200000l;
    var endsAt = startsAt + 7200000l;
    var clock = new TestClock(startsAt + 10000l);
    var store = new MockStore();
    var http = new MockBackgroundHttpClient();
    var session = new CgelSession(store, http, clock.method(:getNowMs), clock.method(:isPhoneConnected), null);

    Test.assertMessage(!session.supportsDashboard(), "CIQ3 disables independent 15s foreground dash polling");

    // 1. Pair with chained dash fetch -> immediately populates FTP & wind on t=0!
    session.syncSettings("https://ride.example.com", "123456");
    Test.assertEqualMessage(1, http.requests.size(), "pair POST sent");
    Test.assertEqualMessage("https://ride.example.com", http.lastDashBase, "pair sets dashBase");
    http.respondLast(
        200,
        TestClock.makePairResponseDict("evt_bg", "tok_bg", startsAt, endsAt, "live"),
        200,
        {
            "serverTime" => clock.nowMs,
            "status" => "live",
            "startsAt" => startsAt,
            "endsAt" => endsAt,
            "finished" => false,
            "ftpW" => 270,
            "rankingMode" => "route",
            "rank" => 1,
            "rankedCount" => 3,
            "gap" => { "to" => "second", "meters" => 400, "name" => "小華" },
            "wind" => { "speedMps" => 3.5f, "gustMps" => 5.0f, "fromDeg" => 90.0f, "time" => clock.nowMs, "kind" => "observation" },
            "chat" => []
        } as Dictionary<Object, Object>
    );
    Test.assertEqualMessage(270, session.getDashState().ftpW, "FTP populated right after pairing");

    // 2. Next 5-minute cooldown: readyFlag=false -> samples every 15s into queue, does NOT send yet
    http.readyFlag = false;
    for (var s = 0; s < 300; s++) {
        clock.nowMs = startsAt + 10000l + (s.toLong() * 1000l);
        var tickMs = (s.toLong() + 1l) * 1000l;
        session.onComputeTick(
            tickMs,
            true,
            new CgelFix(24.1477d + (s.toDouble() * 0.00005d), 120.6736d + (s.toDouble() * 0.00005d), Position.QUALITY_GOOD),
            120.0f,
            8.5f,
            0.5f,
            150,
            230,
            88
        );
        session.onDashTick(tickMs);
    }
    Test.assertEqualMessage(20, session.getQueuedCount(), "5 minutes at 15s interval accumulates 20 points");
    Test.assertEqualMessage(1, http.requests.size(), "no HTTP sent while temporal slot cooling down");

    // 3. 5-minute slot opens: readyFlag=true -> uploads all 20 accumulated points in 1 batch + chains dash!
    http.readyFlag = true;
    clock.nowMs = startsAt + 310000l;
    session.onComputeTick(
        301000l,
        true,
        new CgelFix(24.1650d, 120.6900d, Position.QUALITY_GOOD),
        125.0f,
        8.6f,
        0.5f,
        152,
        240,
        90
    );
    Test.assertEqualMessage(2, http.requests.size(), "batched telemetry POST sent");
    var sentReports = http.requests[1].body["reports"] as Array;
    Test.assertEqualMessage(21, sentReports.size(), "batch carries all 21 accumulated points");
    Test.assertEqualMessage("https://ride.example.com/api/events/evt_bg/dash", http.lastDashUrl, "telemetry chains dashUrl");

    http.respondLast(
        200,
        { "accepted" => 21, "status" => "live" } as Dictionary<Object, Object>,
        200,
        {
            "serverTime" => clock.nowMs,
            "status" => "live",
            "startsAt" => startsAt,
            "endsAt" => endsAt,
            "finished" => false,
            "ftpW" => 270,
            "rankingMode" => "route",
            "rank" => 2,
            "rankedCount" => 3,
            "gap" => { "to" => "leader", "meters" => 250, "name" => "阿明" },
            "wind" => { "speedMps" => 4.0f, "gustMps" => 6.0f, "fromDeg" => 180.0f, "time" => clock.nowMs, "kind" => "observation" },
            "chat" => [
                { "id" => "bg_c1", "sentAt" => clock.nowMs - 2000l, "kind" => "host", "nickname" => "主辦人", "text" => "前面補給站", "quickId" => null }
            ]
        } as Dictionary<Object, Object>
    );
    Test.assertEqualMessage(0, session.getQueuedCount(), "queue drained after batched 200 OK");
    Test.assertEqualMessage("leader", session.getDashState().gapTo, "gap updated from chained dash");
    Test.assertEqualMessage(1, session.getDashState().getChatCount(), "chat updated from chained dash");

    // 4. Status text switches to minutes after >= 60s
    clock.nowMs += 185000l;
    Test.assertEqualMessage("● 已上傳 3 分前", session.getStatusText(), "status shows 3 min ago");
    Test.assertEqualMessage("3分前", session.getCompactStatusText(), "compact status shows 3m ago");

    // 5. Ending ride while a background upload is in flight cancels pending temporal event
    session.onComputeTick(490000l, true, new CgelFix(24.1700d, 120.6950d, Position.QUALITY_GOOD), 126.0f, 8.6f, 0.5f, 152, 240, 90);
    Test.assertMessage(session.isUploadInFlight(), "upload in flight");
    var cancelsBefore = http.cancelCount;
    clock.nowMs = endsAt + 1000l;
    session.onComputeTick(500000l, true, new CgelFix(24.1710d, 120.6960d, Position.QUALITY_GOOD), 126.0f, 8.6f, 0.5f, 152, 240, 90);
    Test.assertMessage(session.isEnded(), "ride ended at endsAt");
    Test.assertMessage(http.cancelCount > cancelsBefore, "ending ride cancels in-flight background event");
    Test.assertEqualMessage(0, session.getQueuedCount(), "queue cleared on end");
    return true;
}

(:test)
class DashboardRenderTest {
    (:modern)
    static function bitmap(w as Number, h as Number) as Graphics.BufferedBitmap {
        var ref = Graphics.createBufferedBitmap({ :width => w, :height => h });
        return ref.get() as Graphics.BufferedBitmap;
    }

    (:ciq3)
    static function bitmap(w as Number, h as Number) as Graphics.BufferedBitmap {
        return new Graphics.BufferedBitmap({
            :width => w, :height => h
        });
    }

    static function draw(view as GodEyeRiderView, w as Number, h as Number, sh as Number, tickMs as Long) as Void {
        var bb = bitmap(w, h);
        var dc = bb.getDc();
        view.renderDashboard(dc, w, h, sh, Graphics.COLOR_WHITE, tickMs);
        view.renderDashboard(dc, w, h, sh, Graphics.COLOR_BLACK, tickMs);
        System.println("Rendered " + w + "x" + h + " light/dark");
    }
}
