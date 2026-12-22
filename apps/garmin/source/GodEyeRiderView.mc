import Toybox.Activity;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.StringUtil;
import Toybox.System;
import Toybox.UserProfile;
import Toybox.WatchUi;

//! Field size and user preference affect rendering only.
class GodEyeRiderView extends WatchUi.DataField {
    private var _session as CgelSession;
    private var _layoutMode as Number;
    private var _screenH as Number;
    private var _powerMetrics as CgelPowerMetrics;
    private var _gradeEstimator as CgelGradeEstimator;

    // Latest live Activity.Info readings
    private var _hrBpm as Number?;
    private var _cadenceRpm as Number?;
    private var _elapsedDistM as Float?;
    private var _speedMps as Float?;
    private var _headingDeg as Float?;
    private var _profileFtpW as Number?;
    private var _settingsFtpW as Number?;
    private var _ftpOverrideW as Number?;
    private var _ftpOverrideSet as Boolean = false;

    // Per-frame cached theme & dimensions (keeps Connect IQ VM stack frame tiny)
    private var _isDark as Boolean = false;
    private var _bg as Graphics.ColorType = Graphics.COLOR_WHITE;
    private var _fg as Graphics.ColorType = 0x111111;
    private var _mutedFg as Graphics.ColorType = 0x555555;
    private var _subFg as Graphics.ColorType = 0x666666;
    private var _unitFg as Graphics.ColorType = 0x444444;
    private var _borderCol as Graphics.ColorType = 0x111111;
    private var _dashedCol as Graphics.ColorType = 0x666666;
    private var _axisCol as Graphics.ColorType = 0x333333;
    private var _frameFtpW as Number?;
    private var _frameBorderW as Number = 1;
    private var _frameLblFont as Graphics.FontType = Graphics.FONT_XTINY;
    private var _chatMetaFont as Graphics.FontType = Graphics.FONT_XTINY;
    private var _frameWind as CgelDashLogic.RelativeWindInfo?;
    // Chart geometry cached per-frame to keep Connect IQ VM call stack tiny
    private var _cPlotX as Number = 0;
    private var _cPlotW as Number = 100;
    private var _cPlotTop as Number = 0;
    private var _cPlotBot as Number = 50;
    private var _cPlotH as Number = 50;
    private var _cLinMax as Float = 100.0f;
    private var _zoomRange as CgelDashLogic.ZoomRange?;
    private var _zoomEndSec as Long = 0l;

    // Pre-blended 7-zone background band tints (CIQ 3.x setColor has no alpha channel)
    private var _bandLightWeak as Array<Number> = [
        0xF8F8F8, 0xEFF7FD, 0xF2F8F2, 0xFFFCEE, 0xFFF7ED, 0xFDF1F1, 0xF7F0F9
    ] as Array<Number>;
    private var _bandLightCur as Array<Number> = [
        0xEAEAEA, 0xCEE5F9, 0xD6EAD7, 0xFEF3CA, 0xFEE6C7, 0xF9D3D2, 0xE6CFEC
    ] as Array<Number>;
    private var _bandDarkWeak as Array<Number> = [
        0x131313, 0x04101B, 0x081309, 0x1E1802, 0x1E1100, 0x1B0706, 0x110414
    ] as Array<Number>;
    private var _bandDarkCur as Array<Number> = [
        0x323232, 0x0A2B49, 0x153317, 0x504004, 0x502D00, 0x491211, 0x2D0B36
    ] as Array<Number>;
    private var _numFonts as Array<Graphics.FontType> = [
        Graphics.FONT_NUMBER_THAI_HOT,
        Graphics.FONT_NUMBER_HOT,
        Graphics.FONT_NUMBER_MEDIUM,
        Graphics.FONT_NUMBER_MILD,
        Graphics.FONT_LARGE,
        Graphics.FONT_MEDIUM,
        Graphics.FONT_SMALL,
        Graphics.FONT_TINY,
        Graphics.FONT_XTINY
    ] as Array<Graphics.FontType>;
    private var _txtFonts as Array<Graphics.FontType> = [
        Graphics.FONT_LARGE,
        Graphics.FONT_MEDIUM,
        Graphics.FONT_SMALL,
        Graphics.FONT_TINY,
        Graphics.FONT_XTINY
    ] as Array<Graphics.FontType>;
    private var _arrowXs as Array<Double> = [0.0d, -9.0d, -3.5d, -3.5d, 3.5d, 3.5d, 9.0d] as Array<Double>;
    private var _arrowYs as Array<Double> = [-14.5d, -1.0d, -1.0d, 13.5d, 13.5d, -1.0d, -1.0d] as Array<Double>;

    public function initialize(session as CgelSession, layoutMode as Number) {
        DataField.initialize();
        _session = session;
        _layoutMode = layoutMode;
        _screenH = System.getDeviceSettings().screenHeight;
        _powerMetrics = new CgelPowerMetrics();
        _gradeEstimator = new CgelGradeEstimator();
        _profileFtpW = readUserProfileFtpW();
    }

    public function setLayoutMode(layoutMode as Number) as Void {
        _layoutMode = layoutMode;
    }

    public function setSettingsFtpW(ftpW as Number?) as Void {
        _settingsFtpW = (ftpW != null && (ftpW as Number) > 0) ? ftpW : null;
    }

    public function getPowerMetrics() as CgelPowerMetrics {
        return _powerMetrics;
    }

    public function onTimerLap() as Void {
        _powerMetrics.onTimerLap();
    }

    public function onTimerStart() as Void {
        _powerMetrics.onTimerStart();
    }

    public function onTimerReset() as Void {
        _powerMetrics.onTimerReset();
        _gradeEstimator.reset();
    }

    //! Populate live sensor fields directly (used by unit tests & simulator preview).
    public function setTestSensors(
        hrBpm as Number?,
        cadenceRpm as Number?,
        distM as Float?,
        speedMps as Float?,
        headingDeg as Float?,
        gradePct as Float?,
        ftpOverrideW as Number?
    ) as Void {
        _hrBpm = hrBpm;
        _cadenceRpm = cadenceRpm;
        _elapsedDistM = distM;
        _speedMps = speedMps;
        _headingDeg = headingDeg;
        _ftpOverrideW = ftpOverrideW;
        _ftpOverrideSet = true;
        _gradeEstimator.reset();
        if (gradePct != null) {
            var slope = gradePct / 100.0f;
            for (var i = 0; i <= 25; i++) {
                var d = (i * 10).toFloat();
                _gradeEstimator.addSample(d, 100.0f + (d * slope), 8.0f);
            }
        }
    }

    public function compute(info as Activity.Info) as Void {
        var tickMs = System.getTimer().toLong();
        var timerOn = (info.timerState != null && info.timerState == Activity.TIMER_STATE_ON);
        var lat = null as Double?;
        var lng = null as Double?;
        var loc = info.currentLocation;
        if (loc != null) {
            var deg = loc.toDegrees();
            if (deg.size() >= 2) {
                lat = deg[0];
                lng = deg[1];
            }
        }

        _hrBpm = CgelLogic.sanitizeIntRange(info.currentHeartRate, 20, 250);
        _cadenceRpm = CgelLogic.sanitizeIntRange(info.currentCadence, 0, 250);
        _elapsedDistM = info.elapsedDistance;
        _speedMps = CgelLogic.sanitizeSpeedMps(info.currentSpeed);
        _headingDeg = CgelLogic.radiansToHeadingDeg(info.currentHeading);
        _powerMetrics.addSample(info.currentPower, timerOn, info.timerTime, tickMs);
        _gradeEstimator.addSample(info.elapsedDistance, info.altitude, _speedMps);

        if (!_ftpOverrideSet && _profileFtpW == null) {
            _profileFtpW = readUserProfileFtpW();
        }

        var accuracy = (info.currentLocationAccuracy != null) ? (info.currentLocationAccuracy as Number) : null;
        _session.onComputeTick(
            tickMs,
            timerOn,
            new CgelFix(lat, lng, accuracy),
            info.altitude,
            info.currentSpeed,
            info.currentHeading,
            info.currentHeartRate,
            info.currentPower,
            info.currentCadence
        );
        _session.onDashTick(tickMs);
    }

    public function onUpdate(dc as Dc) as Void {
        renderDashboard(dc, dc.getWidth(), dc.getHeight(), _screenH, getBackgroundColor(), System.getTimer().toLong());
    }

    //! Core render entry point (flat call stack & minimal locals for CIQ VM).
    public function renderDashboard(
        dc as Dc,
        w as Number,
        h as Number,
        screenH as Number,
        bg as Graphics.ColorType,
        nowTickMs as Long
    ) as Void {
        _isDark = (bg == Graphics.COLOR_BLACK);
        _bg = _isDark ? Graphics.COLOR_BLACK : Graphics.COLOR_WHITE;
        _fg = _isDark ? Graphics.COLOR_WHITE : 0x111111;
        _mutedFg = _isDark ? 0xAAAAAA : 0x555555;
        _subFg = _isDark ? 0xAAAAAA : 0x666666;
        _unitFg = _isDark ? 0xBBBBBB : 0x444444;
        _borderCol = _isDark ? 0x555555 : 0x111111;
        _dashedCol = _isDark ? 0x888888 : 0x666666;
        _axisCol = _isDark ? 0xDDDDDD : 0x333333;
        _frameFtpW = _ftpOverrideSet
            ? ((_ftpOverrideW != null && (_ftpOverrideW as Number) > 0) ? _ftpOverrideW : null)
            : CgelDashLogic.resolveEffectiveFtpW(_profileFtpW, _settingsFtpW);
        _frameBorderW = (w >= 400) ? 3 : ((w >= 260) ? 2 : 1);
        _frameLblFont = (w >= 400) ? Graphics.FONT_TINY : Graphics.FONT_XTINY;
        var dash = _session.getDashState();
        _frameWind = CgelDashLogic.computeRelativeWind(dash.windSpeedMps, dash.windFromDeg, _headingDeg, _speedMps);

        dc.setColor(_fg, _bg);
        dc.clear();
        if (dc has :setAntiAlias) {
            dc.setAntiAlias(true);
        }

        var alert = CgelDashLogic.computeAlert(
            _session.getStatusKind(),
            _session.getLastUploadSuccessMs(),
            _session.getNowMs(),
            _session.getConsecutiveFailures(),
            !_session.supportsDashboard()
        );
        var alertH = (alert != null) ? (dc.getFontHeight(_frameLblFont) + ((h >= 400) ? 8 : 4)) : 0;
        var availH = h - alertH;
        var mode = CgelDashLogic.determineLayoutMode(w, availH, screenH, _layoutMode);
        var dashH = CgelDashLogic.dashboardHeight(mode, availH);

        if (mode == CgelDashLogic.LAYOUT_COMPACT) {
            drawCompact(dc, w, dashH);
        } else if (mode == CgelDashLogic.LAYOUT_ZOOM_DASH) {
            renderZoomDash(dc, w, dashH, nowTickMs);
            drawZoomWindOverlay(dc, w, dashH);
        } else if (mode == CgelDashLogic.LAYOUT_HALF || mode == CgelDashLogic.LAYOUT_COMBINED) {
            var head = dashH * 36 / 100;
            drawPanelPower(dc, w * 36 / 100, head);
            drawPowerTraceChart(dc, w, 0, head, nowTickMs, true);
            drawFullSpeedHeader(dc, (w * 42 / 100) * 2, head, dashH - head);
            drawPanel(dc, w, dashH, head);
        } else if (mode == CgelDashLogic.LAYOUT_FULL) {
            var s1 = (availH * 19) / 100;
            var s2 = (availH * 27) / 100;
            var s3 = (availH * 35) / 100;
            drawHeader(dc, w, 0, s1, false);
            drawPowerTraceChart(dc, w, s1, s2, nowTickMs, false);
            drawFullTiles(dc, w, s1 + s2, s3);
            drawFullSpeedHeader(dc, w, s1 + s2, s3);
            drawFullBottomBar(dc, w, s1 + s2 + s3, availH - s1 - s2 - s3);
        }
        if (dashH < availH) {
            drawChatArea(dc, w, dashH, availH - dashH, nowTickMs);
        }

        if (alert != null && alertH > 0) {
            drawAlertStrip(dc, w, availH, alertH, alert, _frameLblFont);
        }
    }

    //! Read FTP from Garmin UserProfile (API 5.2.2+); returns null when unavailable (never fabricates).
    private function readUserProfileFtpW() as Number? {
        if (UserProfile has :getFunctionalThresholdPower) {
            try {
                var ftp = UserProfile.getFunctionalThresholdPower(Activity.SPORT_CYCLING);
                if (ftp != null && ftp > 0) {
                    return ftp;
                }
            } catch (e) {
                return null;
            }
        }
        return null;
    }

    // ───────────────────────── Zoom Power Dashboard (T-20261222-02) ─────────────────────────

    private function renderZoomDash(dc as Dc, w as Number, h as Number, nowTickMs as Long) as Void {
        var zp = CgelDashLogic.zoomDashLayout(w, h);
        prepareZoomChart(dc, zp.leftW, zp.chartH, nowTickMs);
        if (_zoomRange != null && (_zoomRange as CgelDashLogic.ZoomRange).hasSamples) {
            drawZoomBands(dc, zp.leftW - _frameBorderW);
            drawZoomBars(dc);
            drawZoomPolyline(dc, zp.leftW);
        } else {
            drawZoomNoPower(dc, zp.leftW - _frameBorderW, zp.chartH);
        }
        drawZoomPowerOverlay(dc, zp.leftW - _frameBorderW, zp.chartH);

        var colW = zp.leftW / 2;
        var gridH = h - zp.chartH;
        var rowH = (zp.gridRows == 2) ? (gridH / 2) : gridH;
        drawZoomCell(dc, 0, colW, zp.chartH, rowH, "SPD", "km/h", CgelDashLogic.formatSpeedKph(_speedMps));
        drawZoomCell(dc, colW + _frameBorderW, zp.leftW - colW - _frameBorderW, zp.chartH, rowH, "DIST", "km", CgelDashLogic.formatDistanceKm1(_elapsedDistM));
        if (zp.gridRows == 2) {
            var np = _powerMetrics.getLapNp();
            drawZoomCell(dc, 0, colW, zp.chartH + rowH + _frameBorderW, gridH - rowH - _frameBorderW, "GRADE", "%", CgelDashLogic.formatGradeNum(_gradeEstimator.getGradePct()));
            drawZoomCell(dc, colW + _frameBorderW, zp.leftW - colW - _frameBorderW, zp.chartH + rowH + _frameBorderW, gridH - rowH - _frameBorderW, (colW >= 96) ? "Lap NP" : "LapNP", "W", (np != null) ? (np as Number).toString() : "--");
        }
        if (zp.showRightCol) {
            var h0 = (h * 36) / 100;
            var h1 = (h - h0) / 2;
            drawZoomRightStat(dc, zp.leftW + _frameBorderW, zp.rightW - _frameBorderW, h0, h1, "HR", (_hrBpm != null) ? (_hrBpm as Number).toString() : "--");
            drawZoomRightStat(dc, zp.leftW + _frameBorderW, zp.rightW - _frameBorderW, h0 + h1, h - h0 - h1, "CAD", (_cadenceRpm != null) ? (_cadenceRpm as Number).toString() : "--");
        }
        drawZoomBorders(dc, w, h, zp);
    }

    private function prepareZoomChart(dc as Dc, chartW as Number, chartH as Number, nowTickMs as Long) as Void {
        var trace = _powerMetrics.getTraceBuffer();
        _zoomEndSec = trace.resolveEndSec(nowTickMs);
        var hasAny = false;
        var minZ = 8;
        var maxZ = 0;
        var maxS = 0;
        for (var i = 0; i < trace.CAPACITY; i++) {
            var v = trace.getSampleAt(_zoomEndSec, i);
            if (v != null && (v as Number) >= 0) {
                hasAny = true;
                if ((v as Number) > maxS) { maxS = v as Number; }
                var z = CgelDashLogic.powerZone(v, _frameFtpW);
                if (z != null) {
                    if ((z as Number) < minZ) { minZ = z as Number; }
                    if ((z as Number) > maxZ) { maxZ = z as Number; }
                }
            }
        }
        var range = CgelDashLogic.buildZoomRange(_frameFtpW, hasAny, (minZ <= 7) ? minZ : 0, maxZ, maxS);
        _zoomRange = range;

        var rightEdge = chartW - _frameBorderW;
        var lblFont = (chartW >= 300) ? Graphics.FONT_TINY : Graphics.FONT_XTINY;
        var gutterW = (range.hasZones && range.hasSamples) ? (dc.getTextWidthInPixels("Z7", lblFont) + ((chartW >= 300) ? 10 : 8)) : 2;
        _cPlotX = 0;
        _cPlotW = rightEdge - gutterW;
        if (_cPlotW < 40) {
            _cPlotW = rightEdge;
        }
        _cPlotTop = 2;
        _cPlotBot = chartH - _frameBorderW - 1;
        if (_cPlotBot < _cPlotTop + 16) {
            _cPlotBot = _cPlotTop + 16;
        }
        _cPlotH = _cPlotBot - _cPlotTop;
    }

    private function drawZoomNoPower(dc as Dc, w as Number, h as Number) as Void {
        var f = (w >= 300) ? Graphics.FONT_SMALL : Graphics.FONT_XTINY;
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, (h * 68) / 100, f, "No Power", Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    private function drawZoomBands(dc as Dc, rightEdge as Number) as Void {
        var range = _zoomRange;
        var lblFont = (rightEdge >= 300) ? Graphics.FONT_TINY : Graphics.FONT_XTINY;
        if (range == null || !range.hasZones || range.minZone == null || range.maxZone == null) {
            dc.setColor(_subFg, Graphics.COLOR_TRANSPARENT);
            dc.drawText(rightEdge - 3, _cPlotTop + 1, lblFont, "No FTP", Graphics.TEXT_JUSTIFY_RIGHT);
            return;
        }
        var minZ = range.minZone as Number;
        var span = (range.maxZone as Number) - minZ + 1;
        var curZone = CgelDashLogic.powerZone(_powerMetrics.getPower3s(), _frameFtpW);
        var barW = (rightEdge >= 300) ? 5 : 3;
        var lblH = dc.getFontHeight(lblFont);
        var showAll = ((_cPlotH / span) >= lblH - 3);
        var dashLen = (rightEdge >= 300) ? 6 : 4;
        var step = dashLen + ((rightEdge >= 300) ? 5 : 3);

        for (var idx = 0; idx < span; idx++) {
            var z = minZ + idx;
            var yTop = _cPlotBot - ((_cPlotH * (idx + 1)) / span);
            var yBot = _cPlotBot - ((_cPlotH * idx) / span);
            var useCur = (span == 1) || (curZone != null && z == (curZone as Number));
            var bgCol = _isDark
                ? (useCur ? _bandDarkCur[z - 1] : _bandDarkWeak[z - 1])
                : (useCur ? _bandLightCur[z - 1] : _bandLightWeak[z - 1]);
            dc.setColor(bgCol, bgCol);
            dc.fillRectangle(0, yTop, rightEdge, yBot - yTop);

            dc.setColor(CgelDashLogic.zoneColor(z), CgelDashLogic.zoneColor(z));
            dc.fillRectangle(rightEdge - barW, yTop, barW, yBot - yTop);

            if (idx < span - 1) {
                dc.setColor(_dashedCol, Graphics.COLOR_TRANSPARENT);
                dc.setPenWidth(1);
                for (var x = 0; x < rightEdge - barW; x += step) {
                    var xe = (x + dashLen > rightEdge - barW) ? (rightEdge - barW) : (x + dashLen);
                    dc.drawLine(x, yTop, xe, yTop);
                }
            }

            if (showAll || idx == 0 || idx == span - 1) {
                var ly = (yTop + yBot) / 2;
                if (ly < _cPlotTop + (lblH / 2)) {
                    ly = _cPlotTop + (lblH / 2);
                } else if (ly > _cPlotBot - (lblH / 2)) {
                    ly = _cPlotBot - (lblH / 2);
                }
                dc.setColor(_axisCol, Graphics.COLOR_TRANSPARENT);
                dc.drawText(rightEdge - barW - 2, ly, lblFont, "Z" + z.toString(), Graphics.TEXT_JUSTIFY_RIGHT | Graphics.TEXT_JUSTIFY_VCENTER);
            }
        }
    }

    private function drawZoomBars(dc as Dc) as Void {
        var range = _zoomRange;
        if (range == null) { return; }
        var trace = _powerMetrics.getTraceBuffer();
        var n = trace.CAPACITY;
        for (var i = 0; i < n; i++) {
            var v = trace.getSampleAt(_zoomEndSec, i);
            if (v == null) { continue; }
            var frac = CgelDashLogic.zoomedFraction(v, _frameFtpW, range);
            if (frac == null) { continue; }
            var barY = _cPlotBot - Math.round(_cPlotH.toFloat() * (frac as Float)).toNumber();
            var barH = _cPlotBot - barY;
            if (barH < 2) {
                barH = 2;
                barY = _cPlotBot - 2;
            }
            var bx = (i * _cPlotW) / n;
            var bw = (((i + 1) * _cPlotW) / n) - bx;
            if (bw < 1) { bw = 1; }
            var bz = range.hasZones ? CgelDashLogic.powerZone(v, _frameFtpW) : null;
            var bc = (bz != null) ? CgelDashLogic.zoneColor(bz as Number) : _fg;
            dc.setColor(bc, bc);
            dc.fillRectangle(_cPlotX + bx, barY, bw, barH);
        }
    }

    private function drawZoomPolyline(dc as Dc, chartW as Number) as Void {
        var range = _zoomRange;
        if (range == null) { return; }
        var trace = _powerMetrics.getTraceBuffer();
        var n = trace.CAPACITY;
        dc.setColor(_fg, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth((chartW >= 300) ? 2 : 1);
        var hasPrev = false;
        var prevX = 0;
        var prevY = 0;
        var v = null as Number?;
        var f = null as Float?;
        var cy = 0;
        for (var j = 0; j < n; j++) {
            v = trace.getSampleAt(_zoomEndSec, j);
            if (v == null) {
                hasPrev = false;
                continue;
            }
            f = CgelDashLogic.zoomedFraction(v, _frameFtpW, range);
            if (f == null) {
                hasPrev = false;
                continue;
            }
            var cx = _cPlotX + (((j * 2) + 1) * _cPlotW) / (n * 2);
            cy = _cPlotBot - Math.round(_cPlotH.toFloat() * (f as Float)).toNumber();
            if (hasPrev) {
                dc.drawLine(prevX, prevY, cx, cy);
            }
            prevX = cx;
            prevY = cy;
            hasPrev = true;
        }
        dc.setPenWidth(1);

        v = trace.getSampleAt(_zoomEndSec, n - 1);
        if (v != null) {
            f = CgelDashLogic.zoomedFraction(v, _frameFtpW, range);
            if (f != null) {
                prevX = (chartW >= 300) ? 4 : 3;
                cy = _cPlotBot - Math.round(_cPlotH.toFloat() * (f as Float)).toNumber();
                if (cy < _cPlotTop + prevX) { cy = _cPlotTop + prevX; }
                else if (cy > _cPlotBot - prevX) { cy = _cPlotBot - prevX; }
                var dz = range.hasZones ? CgelDashLogic.powerZone(v, _frameFtpW) : null;
                dc.setColor((dz != null) ? CgelDashLogic.zoneColor(dz as Number) : _fg, Graphics.COLOR_TRANSPARENT);
                dc.fillCircle(_cPlotX + _cPlotW - prevX - 1, cy, prevX);
                dc.setColor(_fg, Graphics.COLOR_TRANSPARENT);
                dc.drawCircle(_cPlotX + _cPlotW - prevX - 1, cy, prevX);
            }
        }
    }

    private function drawZoomPowerOverlay(dc as Dc, chartW as Number, chartH as Number) as Void {
        var p3 = _powerMetrics.getPower3s();
        var pStr = (p3 != null) ? (p3 as Number).toString() : "--";
        var zone = CgelDashLogic.powerZone(p3, _frameFtpW);
        var uFont = (chartW >= 300) ? Graphics.FONT_TINY : Graphics.FONT_XTINY;
        var uW = dc.getTextWidthInPixels("W", uFont);
        var accentW = (zone != null) ? ((chartW >= 300) ? 5 : 4) : 0;
        var padX = (chartW >= 300) ? 6 : 3;
        var padY = (chartW >= 300) ? 3 : 2;
        var maxNumW = ((chartW * 46) / 100) - accentW - (padX * 2) - uW - 2;
        if (maxNumW < 28) { maxNumW = 28; }
        var maxNumH = (chartH * 48) / 100;
        if (maxNumH < 20) { maxNumH = 20; }
        var pFont = chooseFittingNumericFont(dc, pStr, maxNumW, maxNumH);
        var numW = dc.getTextWidthInPixels(pStr, pFont);
        var asc = Graphics.getFontAscent(pFont);
        var boxW = accentW + padX + numW + 2 + uW + padX;
        var boxH = asc + (padY * 2) + 2;

        dc.setColor(_bg, _bg);
        dc.fillRectangle(2, 2, boxW, boxH);
        if (zone != null) {
            var zCol = CgelDashLogic.zoneColor(zone as Number);
            dc.setColor(zCol, zCol);
            dc.fillRectangle(2, 2, accentW, boxH);
            dc.setColor(zCol, Graphics.COLOR_TRANSPARENT);
            dc.drawRectangle(2, 2, boxW, boxH);
        } else {
            dc.setColor(_borderCol, Graphics.COLOR_TRANSPARENT);
            dc.drawRectangle(2, 2, boxW, boxH);
        }

        var tx = 2 + accentW + padX;
        dc.setColor((p3 != null) ? _fg : _mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(tx, 2 + padY - (asc / 14), pFont, pStr, Graphics.TEXT_JUSTIFY_LEFT);
        var uy = 2 + padY + asc - Graphics.getFontAscent(uFont) - 2;
        if (uy < 3) { uy = 3; }
        dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(tx + numW + 2, uy, uFont, "W", Graphics.TEXT_JUSTIFY_LEFT);
    }

    private function drawZoomCell(
        dc as Dc,
        x as Number,
        w as Number,
        y as Number,
        h as Number,
        label as String,
        unit as String,
        value as String
    ) as Void {
        var padX = (w >= 140) ? 7 : 3;
        var padTop = (h >= 70) ? 3 : 1;
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x + padX, y + padTop, _frameLblFont, label, Graphics.TEXT_JUSTIFY_LEFT);
        if (dc.getTextWidthInPixels(label, _frameLblFont) + dc.getTextWidthInPixels(unit, _frameLblFont) + (padX * 2) + 4 <= w) {
            dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
            dc.drawText(x + w - padX, y + padTop, _frameLblFont, unit, Graphics.TEXT_JUSTIFY_RIGHT);
        }
        var valTop = y + padTop + Graphics.getFontAscent(_frameLblFont) + 1;
        var valH = (y + h) - valTop - 1;
        if (valH < 12) { valH = 12; }
        var f = chooseFittingNumericFont(dc, value, w - (padX * 2), valH + 1);
        var asc = Graphics.getFontAscent(f);
        dc.setColor(value.equals("--") ? _mutedFg : _fg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x + padX, valTop + (valH / 2) - (asc / 2) - (asc / 9) - 1, f, fitTextToWidth(dc, value, f, w - (padX * 2)), Graphics.TEXT_JUSTIFY_LEFT);
    }

    //! Sibling of renderZoomDash so drawWindArrowBadge stays shallow on CIQ VM stack.
    private function drawZoomWindOverlay(dc as Dc, w as Number, h as Number) as Void {
        if (w < CgelDashLogic.ZOOM_MIN_RIGHT_COL_W) { return; }
        var rw = (w * 26) / 100;
        if (rw < 54) { rw = 54; }
        var x = w - rw + _frameBorderW;
        var cw = rw - _frameBorderW;
        var ch = (h * 36) / 100;
        var wind = _frameWind;
        if (wind == null || wind.category == CgelDashLogic.WIND_NONE) {
            drawZoomRightStat(dc, x, cw, 0, ch, "WIND", "--");
            return;
        }
        var spdStr = (wind.speedMps != null) ? (wind.speedMps as Float).format("%.1f") : "--";
        if (wind.arrowDeg == null) {
            drawZoomRightStat(dc, x, cw, 0, ch, "WIND", spdStr);
            return;
        }
        var wCol = windColor(wind.category);
        var arrowR = (((ch * 52) / 100) / 2) - 2;
        if (arrowR > (cw / 2) - 4) { arrowR = (cw / 2) - 4; }
        if (arrowR < 7) { arrowR = 7; }
        drawWindArrowBadge(dc, x + (cw / 2), 2 + arrowR, arrowR, wind.arrowDeg as Float, wind.category, wCol);

        var spdTop = 4 + (arrowR * 2);
        var spdH = ch - spdTop - 2;
        if (spdH < 12) { spdH = 12; }
        var sf = chooseFittingNumericFont(dc, spdStr, cw - 4, spdH + 2);
        var asc = Graphics.getFontAscent(sf);
        dc.setColor(wCol, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x + (cw / 2), spdTop + (spdH / 2) - (asc / 2) - (asc / 14), sf, fitTextToWidth(dc, spdStr, sf, cw - 4), Graphics.TEXT_JUSTIFY_CENTER);
    }

    private function drawZoomRightStat(dc as Dc, x as Number, w as Number, y as Number, h as Number, label as String, value as String) as Void {
        var cx = x + (w / 2);
        var padTop = (h >= 70) ? 3 : 1;
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(cx, y + padTop, _frameLblFont, label, Graphics.TEXT_JUSTIFY_CENTER);
        var valTop = y + padTop + Graphics.getFontAscent(_frameLblFont) + 1;
        var valH = (y + h) - valTop - 1;
        if (valH < 12) { valH = 12; }
        var f = chooseFittingNumericFont(dc, value, w - 4, valH + 2);
        var asc = Graphics.getFontAscent(f);
        dc.setColor(value.equals("--") ? _mutedFg : _fg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(cx, valTop + (valH / 2) - (asc / 2) - (asc / 14), f, fitTextToWidth(dc, value, f, w - 4), Graphics.TEXT_JUSTIFY_CENTER);
    }

    private function drawZoomBorders(dc as Dc, w as Number, h as Number, zp as CgelDashLogic.ZoomDashPlan) as Void {
        dc.setColor(_borderCol, _borderCol);
        dc.fillRectangle(0, zp.chartH - _frameBorderW, zp.leftW, _frameBorderW);
        dc.fillRectangle(zp.leftW / 2, zp.chartH, _frameBorderW, h - zp.chartH);
        if (zp.gridRows == 2) {
            var row2Y = zp.chartH + ((h - zp.chartH) / 2);
            dc.fillRectangle(0, row2Y, zp.leftW, _frameBorderW);
        }
        if (zp.showRightCol) {
            dc.fillRectangle(zp.leftW, 0, _frameBorderW, h);
            var h0 = (h * 36) / 100;
            var h1 = (h - h0) / 2;
            dc.setColor(_dashedCol, _dashedCol);
            dc.fillRectangle(zp.leftW + _frameBorderW, h0, zp.rightW - _frameBorderW, 1);
            dc.fillRectangle(zp.leftW + _frameBorderW, h0 + h1, zp.rightW - _frameBorderW, 1);
        }
    }

    // ───────────────────────── Compact (< 120px height or < 160px width) ─────────────────────────

    private function drawCompact(dc as Dc, w as Number, h as Number) as Void {
        var p3 = _powerMetrics.getPower3s();
        var zone = CgelDashLogic.powerZone(p3, _frameFtpW);
        var accentW = 0;
        if (zone != null) {
            accentW = (w >= 200) ? 8 : 6;
            dc.setColor(CgelDashLogic.zoneColor(zone), CgelDashLogic.zoneColor(zone));
            dc.fillRectangle(0, 0, accentW, h);
        }

        var padX = (w >= 160) ? 6 : 4;
        var leftX = accentW + padX;
        var availW = w - leftX - padX;
        var pStr = (p3 != null) ? (p3 as Number).toString() : "--";
        var unitFont = (h >= 70 && w >= 200) ? Graphics.FONT_SMALL : Graphics.FONT_XTINY;
        var unitW = dc.getTextWidthInPixels("W", unitFont);
        var f = Graphics.FONT_XTINY;

        if (zone != null && w >= 190 && h >= 44) {
            var chipFont = (h >= 75) ? Graphics.FONT_TINY : Graphics.FONT_XTINY;
            var chipLabel = CgelDashLogic.zoneChipLabel(zone);
            var chipW = dc.getTextWidthInPixels(chipLabel, chipFont) + 10;
            if (chipW < availW / 2) {
                var chipH = dc.getFontHeight(chipFont) + 4;
                dc.setColor(CgelDashLogic.zoneColor(zone), Graphics.COLOR_TRANSPARENT);
                dc.fillRoundedRectangle(w - padX - chipW, (h - chipH) / 2, chipW, chipH, 4);
                dc.setColor(CgelDashLogic.zoneUseLightChipText(zone) ? Graphics.COLOR_WHITE : 0x111111, Graphics.COLOR_TRANSPARENT);
                dc.drawText(w - padX - (chipW / 2), h / 2, chipFont, chipLabel, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);

                f = chooseFittingFont(dc, pStr, (w - padX - chipW - leftX - 4) - unitW - 2, h - 4, p3 != null);
                dc.setColor((p3 != null) ? _fg : _mutedFg, Graphics.COLOR_TRANSPARENT);
                dc.drawText(leftX, h / 2, f, pStr, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
                dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
                dc.drawText(leftX + dc.getTextWidthInPixels(pStr, f) + 2, h / 2, unitFont, "W", Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
                return;
            }
        }

        f = chooseFittingFont(dc, pStr, availW - unitW - 2, h - 4, p3 != null);
        var numW = dc.getTextWidthInPixels(pStr, f);
        var startX = leftX + ((availW - numW - 2 - unitW) / 2);
        if (startX < leftX) {
            startX = leftX;
        }
        dc.setColor((p3 != null) ? _fg : _mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(startX, h / 2, f, pStr, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
        dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(startX + numW + 2, h / 2, unitFont, "W", Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    // ───────────────────────── Header (Full & Half shared, compact locals) ─────────────────────────

    private function drawHeader(dc as Dc, w as Number, topY as Number, height as Number, compact as Boolean) as Void {
        var padX = (w >= 400) ? 12 : ((w >= 270) ? 6 : 5);
        var p3 = _powerMetrics.getPower3s();
        var pwrStr = (p3 != null) ? (p3 as Number).toString() : "--";
        var uFont = (w >= 400) ? (compact ? Graphics.FONT_TINY : Graphics.FONT_SMALL) : Graphics.FONT_XTINY;
        var uW = dc.getTextWidthInPixels("W", uFont);
        var uGap = (w >= 400) ? 4 : 2;
        var innerH = height - _frameBorderW;
        var maxPW = ((w * 56) / 100) - padX - uW - uGap;
        var pFont = chooseFittingNumericFont(dc, pwrStr, maxPW, innerH - 2);
        var pwrW = dc.getTextWidthInPixels(pwrStr, pFont);
        var pAsc = Graphics.getFontAscent(pFont);
        var cy = topY + (innerH / 2);
        var pTop = cy - (pAsc / 2) - (pAsc / 10);

        dc.setColor((p3 != null) ? _fg : _mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(padX, pTop, pFont, pwrStr, Graphics.TEXT_JUSTIFY_LEFT);

        var uy = (p3 != null)
            ? (pTop + pAsc - Graphics.getFontAscent(uFont))
            : (cy - (dc.getFontHeight(uFont) / 2));
        if (uy < topY + 2) {
            uy = cy - (dc.getFontHeight(uFont) / 2);
        }
        dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(padX + pwrW + uGap, uy, uFont, "W", Graphics.TEXT_JUSTIFY_LEFT);

        // Right side: single-line zone + watt range chip (e.g. "Z4 225-263"), no "3s avg"
        var rightX = w - padX;
        var maxRW = rightX - (padX + pwrW + uGap + uW) - ((w >= 400) ? 8 : 4);
        if (maxRW < 40) {
            maxRW = (w * 40) / 100;
        }
        var zone = CgelDashLogic.powerZone(p3, _frameFtpW);
        var chipText = CgelDashLogic.zoneCompactChipText(zone, _frameFtpW);
        var subFont = (w >= 400) ? Graphics.FONT_TINY : Graphics.FONT_XTINY;

        if (zone != null && chipText != null) {
            var chipPadX = (w >= 400) ? 14 : 6;
            var chipPadY = (w >= 400) ? 8 : (compact ? 2 : 4);
            var cFont = chooseHeaderChipFont(dc, chipText, maxRW - (chipPadX * 2), innerH - (chipPadY * 2) - 2, w >= 400, compact);
            var fitted = fitTextToWidth(dc, chipText, cFont, maxRW - (chipPadX * 2));
            var chipW = dc.getTextWidthInPixels(fitted, cFont) + (chipPadX * 2);
            if (chipW > maxRW) {
                chipW = maxRW;
            }
            var chipH = dc.getFontHeight(cFont) + (chipPadY * 2);
            if (chipH > innerH - 4) {
                chipH = innerH - 4;
            }
            var chipY = cy - (chipH / 2);
            dc.setColor(CgelDashLogic.zoneColor(zone), Graphics.COLOR_TRANSPARENT);
            dc.fillRoundedRectangle(rightX - chipW, chipY, chipW, chipH, (w >= 400) ? 8 : 5);
            dc.setColor(CgelDashLogic.zoneUseLightChipText(zone) ? Graphics.COLOR_WHITE : 0x111111, Graphics.COLOR_TRANSPARENT);
            dc.drawText(rightX - (chipW / 2), chipY + (chipH / 2), cFont, fitted, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
        } else if (_frameFtpW == null) {
            dc.setColor(_subFg, Graphics.COLOR_TRANSPARENT);
            var hint = "Set FTP in app settings";
            if (dc.getTextWidthInPixels(hint, subFont) <= maxRW) {
                dc.drawText(rightX, cy, subFont, hint, Graphics.TEXT_JUSTIFY_RIGHT | Graphics.TEXT_JUSTIFY_VCENTER);
            } else {
                var sh = dc.getFontHeight(subFont);
                var hy = topY + ((innerH - (sh * 2)) / 2);
                if (hy < topY + 1) {
                    hy = topY + 1;
                }
                dc.drawText(rightX, hy, subFont, fitTextToWidth(dc, "Set FTP in", subFont, maxRW), Graphics.TEXT_JUSTIFY_RIGHT);
                dc.drawText(rightX, hy + sh, subFont, fitTextToWidth(dc, "app settings", subFont, maxRW), Graphics.TEXT_JUSTIFY_RIGHT);
            }
        }

        dc.setColor(_borderCol, _borderCol);
        dc.fillRectangle(0, topY + height - _frameBorderW, w, _frameBorderW);
    }

    private function chooseHeaderChipFont(
        dc as Dc,
        text as String,
        maxW as Number,
        maxH as Number,
        isLargeScreen as Boolean,
        compact as Boolean
    ) as Graphics.FontType {
        var startIdx = isLargeScreen ? (compact ? 2 : 1) : (compact ? 3 : 2);
        for (var i = startIdx; i < _txtFonts.size(); i++) {
            var f = _txtFonts[i];
            if (dc.getTextWidthInPixels(text, f) <= maxW && dc.getFontHeight(f) <= maxH) {
                return f;
            }
        }
        return Graphics.FONT_XTINY;
    }

    // ───────────────────────── 90-Second Power Trace Chart ─────────────────────────

    private function drawPowerTraceChart(dc as Dc, w as Number, topY as Number, height as Number, nowTickMs as Long, compact as Boolean) as Void {
        var hasZones = (_frameFtpW != null && (_frameFtpW as Number) > 0);
        var axisFont = (w >= 400) ? Graphics.FONT_TINY : Graphics.FONT_XTINY;
        var timeH = compact ? 0 : dc.getFontHeight(axisFont);
        var barW = (w >= 400) ? 8 : 5;
        _cPlotX = compact ? (w * 36 / 100 + _frameBorderW) : 0;
        _cPlotW = w - _cPlotX - (hasZones ? (compact ? 0 : barW + 4 + dc.getTextWidthInPixels("375", axisFont) + ((w >= 400) ? 8 : 4)) : 4);
        if (_cPlotW < 60) {
            _cPlotW = 60;
        }
        _cPlotTop = topY + ((height >= 120) ? 5 : 2);
        _cPlotBot = (topY + height) - _frameBorderW - timeH - 1;
        if (_cPlotBot < _cPlotTop + 21) {
            _cPlotBot = _cPlotTop + 21;
        }
        _cPlotH = _cPlotBot - _cPlotTop;
        var trace = _powerMetrics.getTraceBuffer();

        if (!trace.hasAnySample(nowTickMs)) {
            if (hasZones && !compact) {
                drawZoneGridAndLabels(dc, w, compact, axisFont);
            }
            drawNoPowerPill(dc, w, (_cPlotTop + _cPlotBot) / 2, compact);
            drawChartAxis(dc, w, topY + height - _frameBorderW, compact);
            return;
        }

        var endSec = trace.resolveEndSec(nowTickMs);
        var curZone = CgelDashLogic.powerZone((_powerMetrics.getPower3s() != null) ? _powerMetrics.getPower3s() : trace.getLastNonNull(nowTickMs), _frameFtpW);
        _cLinMax = 100.0f;
        if (!hasZones) {
            var maxS = trace.getMaxSample(nowTickMs);
            if (maxS != null && ((maxS as Number).toFloat() * 1.15f) > _cLinMax) {
                _cLinMax = (maxS as Number).toFloat() * 1.15f;
            }
        }

        if (hasZones) {
            drawChartBands(dc, curZone);
        }
        drawChartBars(dc, trace, endSec, hasZones);
        drawChartPolyline(dc, trace, endSec, w, hasZones);
        if (hasZones && !compact) {
            drawZoneGridAndLabels(dc, w, compact, axisFont);
            if (curZone != null) {
                drawChartCurZone(dc, w, curZone as Number, barW);
            }
        }
        drawChartLatestDot(dc, trace.getSampleAt(endSec, trace.CAPACITY - 1), hasZones, (w >= 400) ? (compact ? 5 : 6) : (compact ? 3 : 4));

        drawChartAxis(dc, w, topY + height - _frameBorderW, compact);
    }

    private function drawChartAxis(dc as Dc, w as Number, y as Number, compact as Boolean) as Void {
        if (!compact) {
            dc.setColor(_subFg, Graphics.COLOR_TRANSPARENT);
            dc.drawText(3, y - dc.getFontHeight(_frameLblFont), _frameLblFont, "-90s", Graphics.TEXT_JUSTIFY_LEFT);
            dc.drawText(_cPlotW, y - dc.getFontHeight(_frameLblFont), _frameLblFont, "now", Graphics.TEXT_JUSTIFY_RIGHT);
        }
        dc.setColor(_borderCol, _borderCol);
        dc.fillRectangle(0, y, w, _frameBorderW);
    }

    private function drawNoPowerPill(dc as Dc, w as Number, midY as Number, compact as Boolean) as Void {
        var mFont = compact ? ((w >= 400) ? Graphics.FONT_SMALL : Graphics.FONT_TINY) : ((w >= 400) ? Graphics.FONT_MEDIUM : Graphics.FONT_SMALL);
        var mw = dc.getTextWidthInPixels("No Power", mFont);
        var mh = dc.getFontHeight(mFont);
        var px = (w >= 400) ? 14 : 8;
        var py = (w >= 400) ? 6 : 3;
        dc.setColor(_bg, _bg);
        dc.fillRoundedRectangle(_cPlotX + (_cPlotW / 2) - (mw / 2) - px, midY - (mh / 2) - py, mw + (px * 2), mh + (py * 2), 6);
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(_cPlotX + _cPlotW / 2, midY, mFont, "No Power", Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    private function drawChartBands(dc as Dc, curZone as Number?) as Void {
        var weakArr = _isDark ? _bandDarkWeak : _bandLightWeak;
        var curArr = _isDark ? _bandDarkCur : _bandLightCur;
        for (var z = 0; z < 7; z++) {
            var y0 = _cPlotBot - ((_cPlotH * (z + 1)) / 7);
            var y1 = _cPlotBot - ((_cPlotH * z) / 7);
            var bc = (curZone != null && (z + 1) == (curZone as Number)) ? curArr[z] : weakArr[z];
            dc.setColor(bc, bc);
            dc.fillRectangle(_cPlotX, y0, _cPlotW, y1 - y0);
        }
    }

    private function drawChartBars(dc as Dc, trace as CgelPowerTraceBuffer, endSec as Long, hasZones as Boolean) as Void {
        var n = trace.CAPACITY;
        for (var i = 0; i < n; i++) {
            var v = trace.getSampleAt(endSec, i);
            if (v == null) {
                continue;
            }
            var frac = hasZones ? CgelDashLogic.piecewiseFraction(v, _frameFtpW) : ((v as Number).toFloat() / _cLinMax);
            var ff = (frac != null) ? (frac as Float) : 0.0f;
            if (ff > 1.0f) {
                ff = 1.0f;
            }
            var barY = _cPlotBot - Math.round(_cPlotH.toFloat() * ff).toNumber();
            if (_cPlotBot - barY > 0) {
                var bx = (i * _cPlotW) / n;
                var bw = (((i + 1) * _cPlotW) / n) - bx;
                if (bw < 1) {
                    bw = 1;
                }
                var bz = hasZones ? CgelDashLogic.powerZone(v, _frameFtpW) : null;
                var bc = (bz != null) ? CgelDashLogic.zoneColor(bz as Number) : _fg;
                dc.setColor(bc, bc);
                dc.fillRectangle(_cPlotX + bx, barY, bw, _cPlotBot - barY);
            }
        }
    }

    private function drawChartPolyline(dc as Dc, trace as CgelPowerTraceBuffer, endSec as Long, w as Number, hasZones as Boolean) as Void {
        var n = trace.CAPACITY;
        dc.setColor(_fg, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth((w >= 400) ? 2 : 1);
        var hasPrev = false;
        var prevX = 0;
        var prevY = 0;
        for (var j = 0; j < n; j++) {
            var vj = trace.getSampleAt(endSec, j);
            if (vj == null) {
                hasPrev = false;
                continue;
            }
            var fj = hasZones ? CgelDashLogic.piecewiseFraction(vj, _frameFtpW) : ((vj as Number).toFloat() / _cLinMax);
            var ffj = (fj != null) ? (fj as Float) : 0.0f;
            if (ffj > 1.0f) {
                ffj = 1.0f;
            }
            var cx = _cPlotX + (((j * 2) + 1) * _cPlotW) / (n * 2);
            var cy = _cPlotBot - Math.round(_cPlotH.toFloat() * ffj).toNumber();
            if (hasPrev) {
                dc.drawLine(prevX, prevY, cx, cy);
            }
            prevX = cx;
            prevY = cy;
            hasPrev = true;
        }
        dc.setPenWidth(1);
    }

    private function drawChartCurZone(dc as Dc, w as Number, curZone as Number, barW as Number) as Void {
        var zi = curZone - 1;
        dc.setColor(_fg, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth((w >= 400) ? 3 : 2);
        if (zi > 0) {
            dc.drawLine(0, _cPlotBot - ((_cPlotH * zi) / 7), _cPlotW, _cPlotBot - ((_cPlotH * zi) / 7));
        }
        if (zi < 6) {
            dc.drawLine(0, _cPlotBot - ((_cPlotH * (zi + 1)) / 7), _cPlotW, _cPlotBot - ((_cPlotH * (zi + 1)) / 7));
        }
        dc.setPenWidth(1);
        var zt = _cPlotBot - ((_cPlotH * (zi + 1)) / 7);
        var zh = (_cPlotBot - ((_cPlotH * zi) / 7)) - zt;
        if (zh < 2) {
            zh = 2;
        }
        dc.setColor(CgelDashLogic.zoneColor(curZone), Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(_cPlotW + 2, zt, barW, zh);
        dc.setColor(_fg, Graphics.COLOR_TRANSPARENT);
        dc.drawRectangle(_cPlotW + 2, zt, barW, zh);
    }

    private function drawChartLatestDot(dc as Dc, latest as Number?, hasZones as Boolean, dotR as Number) as Void {
        if (latest == null) {
            return;
        }
        var fl = hasZones ? CgelDashLogic.piecewiseFraction(latest, _frameFtpW) : ((latest as Number).toFloat() / _cLinMax);
        var ffl = (fl != null) ? (fl as Float) : 0.0f;
        if (ffl > 1.0f) {
            ffl = 1.0f;
        }
        var dotCy = _cPlotBot - Math.round(_cPlotH.toFloat() * ffl).toNumber();
        if (dotCy < _cPlotTop + dotR) {
            dotCy = _cPlotTop + dotR;
        } else if (dotCy > _cPlotBot - dotR) {
            dotCy = _cPlotBot - dotR;
        }
        var dz = hasZones ? CgelDashLogic.powerZone(latest, _frameFtpW) : null;
        dc.setColor((dz != null) ? CgelDashLogic.zoneColor(dz as Number) : _fg, Graphics.COLOR_TRANSPARENT);
        dc.fillCircle(_cPlotX + _cPlotW - dotR - 1, dotCy, dotR);
        dc.setColor(_fg, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth((dotR >= 5) ? 2 : 1);
        dc.drawCircle(_cPlotX + _cPlotW - dotR - 1, dotCy, dotR);
        dc.setPenWidth(1);
    }

    private function drawZoneGridAndLabels(dc as Dc, w as Number, compact as Boolean, axisFont as Graphics.FontType) as Void {
        var bounds = CgelDashLogic.zoneBoundaryWatts(_frameFtpW);
        var dashLen = (w >= 400) ? 6 : 4;
        var step = dashLen + ((w >= 400) ? 5 : 3);
        var labelStep = ((_cPlotH / 7) * 10 >= dc.getFontHeight(axisFont) * 7) ? 1 : 2;
        var rightPad = (w >= 400) ? 6 : 3;

        for (var z = 1; z <= 6; z++) {
            var yy = _cPlotBot - ((_cPlotH * z) / 7);
            dc.setColor(_dashedCol, Graphics.COLOR_TRANSPARENT);
            dc.setPenWidth(1);
            for (var x = 0; x < _cPlotW; x += step) {
                var xe = (x + dashLen > _cPlotW) ? _cPlotW : (x + dashLen);
                dc.drawLine(x, yy, xe, yy);
            }
            if (!compact && bounds != null && ((z - 1) % labelStep == 0) && yy >= _cPlotTop && yy <= _cPlotBot) {
                dc.setColor(_axisCol, Graphics.COLOR_TRANSPARENT);
                dc.drawText(w - rightPad, yy, axisFont, bounds[z - 1].toString(), Graphics.TEXT_JUSTIFY_RIGHT | Graphics.TEXT_JUSTIFY_VCENTER);
            }
        }
    }

    // ───────────────────────── Full Page 2x2 Tiles (minimal stack, zero per-frame arrays) ─────────────────────────

    private function drawFullTiles(dc as Dc, w as Number, topY as Number, height as Number) as Void {
        var hw = w / 2;
        var rh = (height - _frameBorderW) / 2;
        var padX = (hw >= 200) ? 10 : 4;
        var padTop = (rh >= 100) ? 4 : ((rh >= 70) ? 2 : 1);
        var valTop = padTop + Graphics.getFontAscent(_frameLblFont) + 1;
        var vH = rh - valTop - 1;
        if (vH < 14) {
            vH = 14;
        }
        var row1Cy = topY + valTop + (vH / 2);
        var row2Top = topY + rh + _frameBorderW;
        var row2Cy = row2Top + valTop + (vH / 2);

        // Top-left: Speed value (header & wind drawn by sibling drawFullSpeedHeader to keep VM stack flat)
        drawBigNumeric(dc, CgelDashLogic.formatSpeedKph(_speedMps), padX, row1Cy, hw - (padX * 2), vH + 2, false);

        // Top-right: Cadence
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(hw + _frameBorderW + padX, topY + padTop, _frameLblFont, "CAD", Graphics.TEXT_JUSTIFY_LEFT);
        dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w - padX, topY + padTop, _frameLblFont, "rpm", Graphics.TEXT_JUSTIFY_RIGHT);
        drawBigNumeric(dc, (_cadenceRpm != null) ? (_cadenceRpm as Number).toString() : "--", hw + _frameBorderW + padX, row1Cy, (w - hw - _frameBorderW) - (padX * 2), vH + 2, false);

        // Bottom-left: Heart Rate
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(padX, row2Top + padTop, _frameLblFont, "HR", Graphics.TEXT_JUSTIFY_LEFT);
        dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(hw - padX, row2Top + padTop, _frameLblFont, "bpm", Graphics.TEXT_JUSTIFY_RIGHT);
        drawBigNumeric(dc, (_hrBpm != null) ? (_hrBpm as Number).toString() : "--", padX, row2Cy, hw - (padX * 2), vH + 2, false);

        // Bottom-right: Grade
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(hw + _frameBorderW + padX, row2Top + padTop, _frameLblFont, "GRADE", Graphics.TEXT_JUSTIFY_LEFT);
        dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w - padX, row2Top + padTop, _frameLblFont, "%", Graphics.TEXT_JUSTIFY_RIGHT);
        drawBigNumeric(dc, CgelDashLogic.formatGradeNum(_gradeEstimator.getGradePct()), hw + _frameBorderW + padX, row2Cy, (w - hw - _frameBorderW) - (padX * 2), vH + 2, false);

        dc.setColor(_borderCol, _borderCol);
        dc.fillRectangle(hw, topY, _frameBorderW, height - _frameBorderW);
        dc.fillRectangle(0, topY + rh, w, _frameBorderW);
        dc.fillRectangle(0, topY + height - _frameBorderW, w, _frameBorderW);
    }

    //! Sibling of drawFullTiles so drawWindArrowBadge stays shallow on CIQ VM stack.
    private function drawFullSpeedHeader(dc as Dc, w as Number, topY as Number, height as Number) as Void {
        var hw = w / 2;
        var padX = (hw >= 200) ? 10 : 4;
        var rh = (height - _frameBorderW) / 2;
        var lblY = topY + ((rh >= 100) ? 4 : ((rh >= 70) ? 2 : 1));
        var rightEdge = hw - padX;
        var wind = _frameWind;
        if (wind == null || wind.category == CgelDashLogic.WIND_NONE) {
            dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
            dc.drawText(padX, lblY, _frameLblFont, "SPD", Graphics.TEXT_JUSTIFY_LEFT);
            dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
            dc.drawText(rightEdge, lblY, _frameLblFont, "km/h", Graphics.TEXT_JUSTIFY_RIGHT);
            return;
        }
        var arrowR = (hw >= 200) ? 10 : 5;
        var arrowSpace = (wind.arrowDeg != null) ? ((arrowR * 2) + 3) : 0;
        var leftLbl = (padX + dc.getTextWidthInPixels("SPD km/h", _frameLblFont) + 4 + dc.getTextWidthInPixels(wind.shortLabel, _frameLblFont) + arrowSpace <= rightEdge) ? "SPD km/h" : "SPD";
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(padX, lblY, _frameLblFont, leftLbl, Graphics.TEXT_JUSTIFY_LEFT);
        var availW = rightEdge - (padX + dc.getTextWidthInPixels(leftLbl, _frameLblFont) + 3) - arrowSpace;
        if (availW <= 12) {
            return;
        }
        var wCol = windColor(wind.category);
        var fitted = fitTextToWidth(dc, wind.shortLabel, _frameLblFont, availW);
        dc.setColor(wCol, Graphics.COLOR_TRANSPARENT);
        dc.drawText(rightEdge, lblY, _frameLblFont, fitted, Graphics.TEXT_JUSTIFY_RIGHT);
        if (wind.arrowDeg != null) {
            drawWindArrowBadge(
                dc,
                rightEdge - dc.getTextWidthInPixels(fitted, _frameLblFont) - 3 - arrowR,
                lblY + (Graphics.getFontAscent(_frameLblFont) / 2) + 1,
                arrowR,
                wind.arrowDeg as Float,
                wind.category,
                wCol
            );
        }
    }

    // ───────────────────────── Full Page Bottom Bar (3 columns: Lap NP | DIST | TIME) ─────────────────────────

    private function drawFullBottomBar(dc as Dc, w as Number, topY as Number, height as Number) as Void {
        var padX = (w >= 400) ? 10 : 5;
        var x1 = (w * 29) / 100;
        var x2 = (w * 60) / 100;
        var lblH = dc.getFontHeight(_frameLblFont);
        var lblY = topY + ((height >= 90) ? 4 : 2);
        var lapY = topY + height - lblH - ((height >= 90) ? 3 : 0);
        var valTop = lblY + Graphics.getFontAscent(_frameLblFont) + 1;
        var valH = lapY - valTop;
        if (valH < 14) {
            valH = 14;
        }
        var valCy = valTop + (valH / 2);

        // Col 1: Lap NP + Lap Time
        var col1W = x1 - (padX * 2);
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(padX, lblY, _frameLblFont, fitTextToWidth(dc, "Lap NP W", _frameLblFont, col1W), Graphics.TEXT_JUSTIFY_LEFT);
        var lapNp = _powerMetrics.getLapNp();
        drawBigNumeric(dc, (lapNp != null) ? (lapNp as Number).toString() : "--", padX, valCy, col1W, valH + 1, false);

        var iconR = (w >= 400) ? 6 : 4;
        var iconGap = (w >= 400) ? 4 : 2;
        drawStopwatchIcon(dc, padX + iconR, lapY + (lblH / 2), iconR, _unitFg);
        dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(
            padX + (iconR * 2) + iconGap,
            lapY,
            _frameLblFont,
            fitTextToWidth(dc, CgelDashLogic.formatLapTime(_powerMetrics.getLapElapsedMs()), _frameLblFont, col1W - (iconR * 2) - iconGap),
            Graphics.TEXT_JUSTIFY_LEFT
        );

        // Col 2: Total Distance (aligned to same baseline as Col 1)
        var col2X = x1 + _frameBorderW + padX;
        var col2W = (x2 - x1 - _frameBorderW) - (padX * 2);
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(col2X, lblY, _frameLblFont, fitTextToWidth(dc, "DIST km", _frameLblFont, col2W), Graphics.TEXT_JUSTIFY_LEFT);
        drawBigNumeric(dc, CgelDashLogic.formatDistanceKm1(_elapsedDistM), col2X, valCy, col2W, valH + 1, false);

        // Col 3: Current 24-hour Clock Time (HH:MM)
        var col3W = (w - x2 - _frameBorderW) - (padX * 2);
        var ct = System.getClockTime();
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w - padX, lblY, _frameLblFont, fitTextToWidth(dc, "TIME", _frameLblFont, col3W), Graphics.TEXT_JUSTIFY_RIGHT);
        drawBigNumeric(dc, CgelDashLogic.formatClockHhMm(ct.hour, ct.min), w - padX, valCy, col3W, valH + 1, true);

        // Clean vertical dividers between the 3 bottom columns
        dc.setColor(_borderCol, _borderCol);
        dc.fillRectangle(x1, topY, _frameBorderW, height);
        dc.fillRectangle(x2, topY, _frameBorderW, height);
    }

    // Shared upper panel for the combined view and a standalone half page.
    private function drawPanel(dc as Dc, w as Number, h as Number, head as Number) as Void {
        var row = (h - head) / 2;
        var left = w * 42 / 100;
        var mid = w * 67 / 100;
        var split = w * 36 / 100;
        drawPanelCell(dc, 0, left, head, row, "", CgelDashLogic.formatSpeedKph(_speedMps));
        drawPanelCell(dc, left, mid, head, row, "CAD", _cadenceRpm == null ? "--" : _cadenceRpm.toString());
        drawPanelCell(dc, mid, w, head, row, "HR", _hrBpm == null ? "--" : _hrBpm.toString());
        var y = head + row;
        var grade = CgelDashLogic.formatGradeNum(_gradeEstimator.getGradePct());
        drawPanelCell(dc, 0, left, y, h - y, "km", CgelDashLogic.formatDistanceKm1(_elapsedDistM));
        dc.setColor(_fg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(left - 3, y + 1, _frameLblFont, grade + "%", Graphics.TEXT_JUSTIFY_RIGHT);
        var np = _powerMetrics.getLapNp();
        drawPanelCell(dc, left, mid, y, h - y, "NP", np == null ? "--" : np.toString());
        drawPanelCell(dc, mid, w, y, h - y, "LAP", CgelDashLogic.formatLapTime(_powerMetrics.getLapElapsedMs()));

        dc.setColor(_borderCol, Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(split, 0, _frameBorderW, head);
        dc.fillRectangle(left, head, _frameBorderW, h - head);
        dc.fillRectangle(mid, head, _frameBorderW, h - head);
        dc.fillRectangle(0, y - _frameBorderW, w, _frameBorderW);
        dc.fillRectangle(0, h - _frameBorderW, w, _frameBorderW);
    }

    private function drawPanelPower(dc as Dc, w as Number, h as Number) as Void {
        var p = _powerMetrics.getPower3s();
        var zone = CgelDashLogic.powerZone(p, _frameFtpW);
        var chip = CgelDashLogic.zoneCompactChipText(zone, _frameFtpW);
        var f = _frameLblFont;
        var top = h - dc.getFontHeight(f) - 3;
        var unitW = dc.getTextWidthInPixels("W", f);
        drawBigNumeric(dc, p == null ? "--" : p.toString(), 3, top / 2, w - unitW - 8, top - 2, false);
        dc.setColor(_unitFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w - 3, top / 2, f, "W", Graphics.TEXT_JUSTIFY_RIGHT | Graphics.TEXT_JUSTIFY_VCENTER);
        if (zone != null && chip != null) {
            if (dc.getTextWidthInPixels(chip, f) > w - 4) { chip = "Z" + zone.toString(); }
            dc.setColor(CgelDashLogic.zoneColor(zone), Graphics.COLOR_TRANSPARENT);
            dc.fillRectangle(0, top, w, h - top);
            dc.setColor(CgelDashLogic.zoneUseLightChipText(zone) ? Graphics.COLOR_WHITE : Graphics.COLOR_BLACK, Graphics.COLOR_TRANSPARENT);
            dc.drawText(w / 2, top, f, chip, Graphics.TEXT_JUSTIFY_CENTER);
        } else {
            dc.drawText(w / 2, top, f, "3s", Graphics.TEXT_JUSTIFY_CENTER);
        }
    }

    private function drawPanelCell(dc as Dc, x as Number, right as Number, y as Number, h as Number, label as String, value as String) as Void {
        var top = dc.getFontHeight(_frameLblFont) + 1;
        dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x + 4, y + 1, _frameLblFont, label, Graphics.TEXT_JUSTIFY_LEFT);
        var f = chooseFittingNumericFont(dc, value, right - x - 7, h - top - 2);
        dc.setColor(value.equals("--") ? _mutedFg : _fg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x + 4, y + top + (h - top) / 2, f, value, Graphics.TEXT_JUSTIFY_LEFT | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    // Walk the oldest-first cache backwards. Only spend spare height on
    // wrapping after every visible message has its own row.
    private function drawChatArea(dc as Dc, w as Number, y as Number, h as Number, now as Long) as Void {
        _chatMetaFont = _frameLblFont;
        var meta = dc.getFontHeight(_chatMetaFont);
        if (!_session.supportsDashboard()) {
            var title = "每 5 分鐘更新";
            if (dc.getTextWidthInPixels(title, _chatMetaFont) > w - 4) { title = "5 min"; }
            dc.setColor(_fg, Graphics.COLOR_TRANSPARENT);
            dc.fillRectangle(0, y, w, meta + 3);
            dc.setColor(_bg, Graphics.COLOR_TRANSPARENT);
            dc.drawText(w / 2, y + 1, _chatMetaFont, title, Graphics.TEXT_JUSTIFY_CENTER);
            y += meta + 3;
            h -= meta + 3;
        }
        if (h <= 0) { return; }
        var msgs = _session.getDashState().getChatMessages();
        if (msgs.size() == 0) {
            dc.setColor(_mutedFg, Graphics.COLOR_TRANSPARENT);
            dc.drawText(w / 2, y + h / 2, _chatMetaFont, "尚無訊息", Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
            return;
        }
        var plan = measureChat(dc, w, h, msgs.size());
        _chatMetaFont = _txtFonts[plan.meta];
        var font = _txtFonts[plan.body];
        var line = dc.getFontHeight(font);
        var extra = h - plan.rows * (plan.overhead + line);
        for (var i = 0; i < plan.rows; i++) {
            var msg = msgs[msgs.size() - 1 - i];
            var limit = CgelDashLogic.chatLineLimit(extra, line, i == 0);
            var lines = wrapChat(dc, msg.text, font, w - CgelDashLogic.CHAT_INSET, limit);
            extra -= (lines.size() - 1) * line;
            var pad = extra / (plan.rows - i);
            var rowH = plan.overhead + lines.size() * line + pad;
            drawChatRow(dc, msg, lines, w, y, rowH, font, now);
            y += rowH;
            extra -= pad;
        }
    }

    private function measureChat(dc as Dc, w as Number, h as Number, count as Number) as CgelDashLogic.ChatLayout {
        var heights = [] as Array<Number>;
        var widths = [] as Array<Number>;
        for (var i = 0; i < _txtFonts.size(); i++) {
            heights.add(dc.getFontHeight(_txtFonts[i]));
            widths.add(dc.getTextWidthInPixels("車", _txtFonts[i]));
        }
        return CgelDashLogic.chatLayout(w, h, _layoutMode == CgelDashLogic.MODE_CHAT, count, heights, widths);
    }

    private function chatColor(msg as CgelDashChatItem) as Graphics.ColorType {
        if (msg.isMechanical) { return _isDark ? 0x550000 : 0xFFCCCC; }
        if (msg.kind.equals("host")) { return _isDark ? 0x553300 : 0xFFEECC; }
        if (msg.kind.equals("support")) { return _isDark ? 0x003322 : 0xCCFFDD; }
        if (msg.kind.equals("rider")) { return _isDark ? 0x002244 : 0xDDEEFF; }
        return _bg;
    }

    private function drawChatRow(dc as Dc, msg as CgelDashChatItem, lines as Array<String>, w as Number, y as Number,
                                 h as Number, font as Graphics.FontType, now as Long) as Void {
        dc.setColor(chatColor(msg), Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(0, y, w, h);
        if (msg.isHighlighted(now)) {
            dc.setColor(0xFFCC00, Graphics.COLOR_TRANSPARENT);
            dc.fillRectangle(0, y, 5, h);
        }
        dc.setColor(_borderCol, Graphics.COLOR_TRANSPARENT);
        dc.drawLine(0, y + h - 1, w - 1, y + h - 1);

        var meta = dc.getFontHeight(_chatMetaFont);
        var line = dc.getFontHeight(font);
        var gap = h - line * lines.size();
        if (gap >= meta + CgelDashLogic.CHAT_PADDING) {
            y += (gap - meta) / 2;
            var time = CgelLogic.formatHhMm(msg.sentAtMs);
            var name = (msg.isMechanical ? "[故障] " : "") + msg.senderLabel;
            dc.setColor(_fg, Graphics.COLOR_TRANSPARENT);
            dc.drawText(w - 4, y, _chatMetaFont, time, Graphics.TEXT_JUSTIFY_RIGHT);
            name = fitTextToWidth(dc, name, _chatMetaFont, w - 16 - dc.getTextWidthInPixels(time, _chatMetaFont));
            dc.drawText(8, y, _chatMetaFont, name, Graphics.TEXT_JUSTIFY_LEFT);
            y += meta;
        } else {
            y += gap / 2;
        }
        dc.setColor(msg.isMechanical ? (_isDark ? 0xFF8888 : 0x990000) : _fg, Graphics.COLOR_TRANSPARENT);
        for (var i = 0; i < lines.size(); i++) {
            dc.drawText(8, y + i * line, font, lines[i], Graphics.TEXT_JUSTIFY_LEFT);
        }
    }

    private function wrapChat(dc as Dc, text as String, font as Graphics.FontType, width as Number, limit as Number) as Array<String> {
        var lines = [] as Array<String>;
        var chars = text.toCharArray();
        var start = 0;
        while (lines.size() < limit) {
            var rest = StringUtil.charArrayToString(chars.slice(start, null) as Array<Char>);
            if (dc.getTextWidthInPixels(rest, font) <= width) {
                lines.add(rest);
                break;
            }
            var suffix = lines.size() == limit - 1 ? ".." : "";
            var lo = start;
            var hi = chars.size();
            while (hi - lo > 1) {
                var mid = (lo + hi) / 2;
                var part = StringUtil.charArrayToString(chars.slice(start, mid) as Array<Char>);
                if (dc.getTextWidthInPixels(part + suffix, font) <= width) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            if (lo == start) {
                lines.add("..");
                break;
            }
            lines.add(StringUtil.charArrayToString(chars.slice(start, lo) as Array<Char>) + suffix);
            start = lo;
        }
        return lines;
    }

    // ───────────────────────── Signal-Loss Alert Strip ─────────────────────────

    private function drawAlertStrip(
        dc as Dc,
        w as Number,
        topY as Number,
        height as Number,
        alert as CgelDashLogic.DashAlertInfo,
        font as Graphics.FontType
    ) as Void {
        var bgCol = (alert.tone == CgelDashLogic.ALERT_ERROR) ? 0xDC2626 : 0xF59E0B;
        var fgCol = (alert.tone == CgelDashLogic.ALERT_ERROR) ? Graphics.COLOR_WHITE : 0x111111;
        dc.setColor(bgCol, bgCol);
        dc.fillRectangle(0, topY, w, height);
        dc.setColor(fgCol, Graphics.COLOR_TRANSPARENT);
        dc.drawText(w / 2, topY + (height / 2), font, fitTextToWidth(dc, alert.text, font, w - 8), Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    // ───────────────────────── Icons & Colors ─────────────────────────

    private function windColor(cat as CgelDashLogic.WindCategory) as Graphics.ColorType {
        if (cat == CgelDashLogic.WIND_HEAD) {
            return _isDark ? 0xFF5252 : 0xD32F2F;
        }
        if (cat == CgelDashLogic.WIND_TAIL) {
            return _isDark ? 0x69F0AE : 0x16A34A;
        }
        if (cat == CgelDashLogic.WIND_CROSS) {
            return _isDark ? 0xFFB74D : 0xD97706;
        }
        return _mutedFg;
    }

    private function windRingColor(cat as CgelDashLogic.WindCategory) as Graphics.ColorType {
        if (cat == CgelDashLogic.WIND_HEAD) {
            return _isDark ? 0x6E2020 : 0xF0B2B2;
        }
        if (cat == CgelDashLogic.WIND_TAIL) {
            return _isDark ? 0x1A522A : 0xAEDDB8;
        }
        if (cat == CgelDashLogic.WIND_CROSS) {
            return _isDark ? 0x6B4514 : 0xF2CFA2;
        }
        return _mutedFg;
    }

    private function drawWindArrowBadge(
        dc as Dc,
        cx as Number,
        cy as Number,
        radius as Number,
        rotDeg as Float,
        cat as CgelDashLogic.WindCategory,
        col as Graphics.ColorType
    ) as Void {
        dc.setColor(windRingColor(cat), Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth(1);
        dc.drawCircle(cx, cy, radius);

        var rad = (rotDeg.toDouble() * Math.PI) / 180.0d;
        var cosA = Math.cos(rad);
        var sinA = Math.sin(rad);
        var u = radius.toDouble() / 20.0d;
        var pts = new Array<Graphics.Point2D>[7];
        for (var i = 0; i < 7; i++) {
            pts[i] = [
                Math.round(cx.toDouble() + ((_arrowXs[i] * u) * cosA) - ((_arrowYs[i] * u) * sinA)).toNumber(),
                Math.round(cy.toDouble() + ((_arrowXs[i] * u) * sinA) + ((_arrowYs[i] * u) * cosA)).toNumber()
            ] as Graphics.Point2D;
        }
        dc.setColor(col, Graphics.COLOR_TRANSPARENT);
        dc.fillPolygon(pts);
    }

    private function drawStopwatchIcon(dc as Dc, cx as Number, cy as Number, r as Number, col as Graphics.ColorType) as Void {
        dc.setColor(col, Graphics.COLOR_TRANSPARENT);
        dc.setPenWidth(1);
        var bodyR = (r > 3) ? (r - 1) : r;
        dc.drawCircle(cx, cy + 1, bodyR);
        dc.drawLine(cx - 2, cy - r, cx + 2, cy - r);
        dc.drawLine(cx, cy + 1, cx, (cy + 1) - (bodyR / 2) - 1);
        dc.drawLine(cx, cy + 1, cx + (bodyR / 2) + 1, cy + 1);
    }

    // ───────────────────────── Typography & Layout Helpers ─────────────────────────

    //! Draw a large numeric/clock/dash value visually centered around cy using font ascent (digits have no descender).
    private function drawBigNumeric(
        dc as Dc,
        value as String,
        xAnchor as Number,
        cy as Number,
        maxW as Number,
        maxAscent as Number,
        alignRight as Boolean
    ) as Void {
        var f = chooseFittingNumericFont(dc, value, maxW, maxAscent);
        var fitted = fitTextToWidth(dc, value, f, maxW);
        var asc = Graphics.getFontAscent(f);
        var drawY = cy - (asc / 2) - (asc / 14);
        dc.setColor(value.equals("--") ? _mutedFg : _fg, Graphics.COLOR_TRANSPARENT);
        dc.drawText(xAnchor, drawY, f, fitted, alignRight ? Graphics.TEXT_JUSTIFY_RIGHT : Graphics.TEXT_JUSTIFY_LEFT);
    }

    //! Pick the font with the largest ascent that fits width <= maxW and ascent <= maxAscent.
    private function chooseFittingNumericFont(
        dc as Dc,
        text as String,
        maxW as Number,
        maxAscent as Number
    ) as Graphics.FontType {
        var bestFont = Graphics.FONT_XTINY;
        var bestAsc = -1;
        for (var i = 0; i < _numFonts.size(); i++) {
            var f = _numFonts[i];
            var asc = Graphics.getFontAscent(f);
            if (asc > bestAsc && asc <= maxAscent && dc.getTextWidthInPixels(text, f) <= maxW) {
                bestAsc = asc;
                bestFont = f;
            }
        }
        return bestFont;
    }

    private function chooseFittingFont(
        dc as Dc,
        text as String,
        maxW as Number,
        maxH as Number,
        numeric as Boolean
    ) as Graphics.FontType {
        var fonts = numeric ? _numFonts : _txtFonts;
        for (var i = 0; i < fonts.size(); i++) {
            var f = fonts[i];
            if (dc.getTextWidthInPixels(text, f) <= maxW && dc.getFontHeight(f) <= maxH) {
                return f;
            }
        }
        return Graphics.FONT_XTINY;
    }

    private function fitTextToWidth(dc as Dc, text as String, font as Graphics.FontType, maxW as Number) as String {
        if (maxW <= 4) {
            return "";
        }
        if (dc.getTextWidthInPixels(text, font) <= maxW) {
            return text;
        }
        var chars = text.toCharArray();
        var n = chars.size();
        while (n > 1) {
            n--;
            var candidate = StringUtil.charArrayToString(chars.slice(0, n) as Array<Char>) + "..";
            if (dc.getTextWidthInPixels(candidate, font) <= maxW) {
                return candidate;
            }
        }
        return "..";
    }
}
