import Toybox.Application;
import Toybox.Application.Properties;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

(:background, :typecheck(disableBackgroundCheck))
class GodEyeRiderApp extends Application.AppBase {
    private var _session as CgelSession?;
    private var _view as GodEyeRiderView?;
    private var _bottomMode as Number = 0;
    private var _settingsFtpW as Number?;

    public function initialize() {
        AppBase.initialize();
    }

    // Kept empty so launching the 32 KB CIQ 3.x background process never loads foreground classes.
    public function onStart(state as Dictionary?) as Void {
    }

    (:ciq3)
    private var _client as CgelBackgroundHttpClient?;

    (:ciq3)
    public function getServiceDelegate() as [System.ServiceDelegate] {
        return [new CgelPostService()];
    }

    (:ciq3)
    public function onBackgroundData(data as Application.PersistableType) as Void {
        if (_client != null) {
            _client.receive(data);
        }
    }

    (:ciq3)
    private function makeClient() as CgelHttpInterface {
        _client = new CgelBackgroundHttpClient();
        return _client as CgelBackgroundHttpClient;
    }

    (:modern)
    private function makeClient() as CgelHttpInterface {
        return new CgelCommHttpClient();
    }

    (:ciq3)
    public function onStop(state as Dictionary?) as Void {
        if (_client != null) {
            _client.cancel();
        }
    }

    public function onSettingsChanged() as Void {
        ensureSession();
        syncProperties();
        WatchUi.requestUpdate();
    }

    public function getInitialView() as [Views] or [Views, InputDelegates] {
        var session = ensureSession();
        syncProperties();
        _view = new GodEyeRiderView(session, _bottomMode);
        (_view as GodEyeRiderView).setSettingsFtpW(_settingsFtpW);
        return [ _view as GodEyeRiderView ];
    }

    public function onSessionStateChanged() as Void {
        WatchUi.requestUpdate();
    }

    private function ensureSession() as CgelSession {
        if (_session == null) {
            _session = new CgelSession(
                new CgelAppStorage(),
                makeClient(),
                null,
                null,
                method(:onSessionStateChanged)
            );
        }
        return _session as CgelSession;
    }

    private function syncProperties() as Void {
        var session = ensureSession();
        var serverUrl = readStringProperty("serverUrl");
        var pairingCode = readStringProperty("pairingCode");
        _bottomMode = readBottomModeProperty();
        _settingsFtpW = readFtpProperty();
        if (_view != null) {
            (_view as GodEyeRiderView).setBottomMode(_bottomMode);
            (_view as GodEyeRiderView).setSettingsFtpW(_settingsFtpW);
        }
        session.syncSettings(serverUrl, pairingCode);
    }

    private function readStringProperty(key as String) as String? {
        try {
            var val = Properties.getValue(key);
            if (val instanceof String) {
                return val as String;
            }
        } catch (e) {
            return null;
        }
        return null;
    }

    private function readBottomModeProperty() as Number {
        try {
            var val = Properties.getValue("bottomMode");
            return CgelDashLogic.normalizeBottomMode(val);
        } catch (e) {
            return CgelDashLogic.BOTTOM_MODE_CHAT;
        }
    }

    private function readFtpProperty() as Number? {
        try {
            var val = Properties.getValue("ftpW");
            return CgelDashLogic.normalizeFtpSetting(val);
        } catch (e) {
            return null;
        }
    }
}
