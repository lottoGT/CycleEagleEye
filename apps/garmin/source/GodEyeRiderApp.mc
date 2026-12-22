import Toybox.Application;
import Toybox.Application.Properties;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

(:background, :typecheck(disableBackgroundCheck))
class GodEyeRiderApp extends Application.AppBase {
    private var _session as CgelSession?;
    private var _view as GodEyeRiderView?;
    private var _layoutMode as Number = 0;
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
        _view = new GodEyeRiderView(session, _layoutMode);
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
        _layoutMode = readLayoutModeProperty();
        _settingsFtpW = readFtpProperty();
        if (_view != null) {
            (_view as GodEyeRiderView).setLayoutMode(_layoutMode);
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

    private function readLayoutModeProperty() as Number {
        var mode = CgelDashLogic.MODE_COMBINED;
        try {
            var legacy = Properties.getValue("bottomMode");
            mode = CgelDashLogic.resolveLayoutSetting(Properties.getValue("layoutMode"), legacy);
            if (legacy instanceof Number && legacy == 1) {
                // Consume the old preference so a later selection of combined sticks.
                Properties.setValue("layoutMode", mode);
                Properties.setValue("bottomMode", 0);
            }
        } catch (e) {
            return mode;
        }
        return mode;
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
