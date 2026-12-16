import Toybox.Application;
import Toybox.Application.Storage;
import Toybox.Background;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;

// CIQ 3.3 data fields cannot call Communications.makeWebRequest() in the foreground
// (raises uncatchable "Permission Required"). Every HTTP call crosses into a one-shot
// Background temporal event (minimum 5-minute interval, 32 KB background VM):
// - Foreground accumulates GPS fixes every 15s into TelemetryQueue (20 pts / 5 min)
//   and sends up to 25 points in one batched POST when the next 5-minute slot opens.
// - After a successful POST (pair or telemetry), the same background wake-up chains
//   GET /api/events/:eventId/dash and returns both results via Background.exit().
// - Always uses a one-shot Time.Moment (never a repeating Duration) and deletes any
//   pending temporal event on cancel / ride end / onStop.
class CgelBackgroundHttpClient extends CgelHttpInterface {
    private var _callback as (Method(code as Number, data as Dictionary or String or Null) as Void)?;
    private var _dashUrl as String?;
    private var _dashBase as String?;
    private var _dashAfter as String?;
    private var _dashCallback as (Method(code as Number, data as Dictionary or String or Null) as Void)?;
    private var _id as Long?;
    private var _deadline as Long?;

    public function initialize() {
        CgelHttpInterface.initialize();
        cancel();
    }

    public function isBackgroundOnly() as Boolean {
        return true;
    }

    public function ready(nowMs as Long) as Boolean {
        var last = Background.getLastTemporalEventTime();
        return last == null || nowMs >= (last.value().toLong() + 300l) * 1000l;
    }

    public function setNextDashFetch(
        url as String?,
        dashBase as String?,
        afterChatId as String?,
        callback as (Method(responseCode as Number, data as Dictionary or String or Null) as Void)?
    ) as Void {
        _dashUrl = url;
        _dashBase = dashBase;
        _dashAfter = afterChatId;
        _dashCallback = callback;
    }

    public function postJson(
        url as String,
        body as Dictionary<Object, Object>,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) as Void {
        var dashUrl = _dashUrl;
        var dashBase = _dashBase;
        var dashAfter = _dashAfter;
        var dashCb = _dashCallback;
        cancel();

        var nowMoment = Time.now();
        var nowSec = nowMoment.value().toLong();
        var nowMs = nowSec * 1000l;
        _id = nowMs + System.getTimer().toLong();
        _callback = callback;
        _dashCallback = dashCb;

        var last = Background.getLastTemporalEventTime();
        var eventTime = nowMoment;
        var targetSec = nowSec;
        if (last != null) {
            eventTime = last.add(new Time.Duration(300));
            targetSec = eventTime.value().toLong();
            if (targetSec < nowSec) {
                targetSec = nowSec;
            }
        }

        // Allow 45s after the scheduled trigger time for phone BLE + HTTPS round-trip.
        var expires = (targetSec * 1000l) + 45000l;
        if (bearerToken != null) {
            var pairing = new CgelAppStorage().loadPairing();
            if (pairing == null || !pairing.riderToken.equals(bearerToken) || nowMs >= pairing.endsAtMs) {
                finish(-1, null, null, null);
                return;
            }
            if (pairing.endsAtMs < expires) {
                expires = pairing.endsAtMs;
            }
        }
        _deadline = expires + 15000l;

        var payload = {
            "id" => _id,
            "url" => url,
            "body" => body,
            "expires" => expires
        } as Dictionary<Storage.KeyType, Storage.ValueType>;
        if (bearerToken != null) {
            payload["token"] = bearerToken;
        }
        if (dashUrl != null) {
            payload["dashUrl"] = dashUrl;
        }
        if (dashBase != null) {
            payload["dashBase"] = dashBase;
        }
        if (dashAfter != null) {
            payload["dashAfter"] = dashAfter;
        }

        try {
            Storage.setValue("cgel_post", payload);
            Background.registerForTemporalEvent(eventTime);
        } catch (e) {
            finish(-1, null, null, null);
        }
    }

    public function checkTimeout(nowMs as Long) as Void {
        if (_deadline != null && nowMs >= _deadline) {
            finish(-1, null, null, null);
        }
    }

    public function receive(data as Application.PersistableType) as Void {
        if (data instanceof Dictionary && _id != null && (data["id"] as Long) == _id && data["code"] instanceof Number) {
            var dict = data as Dictionary<Object, Object>;
            var code = dict["code"] as Number;
            var postData = dict["data"] as Dictionary or String or Null;
            var dashCodeObj = dict["dashCode"];
            var dashCode = (dashCodeObj instanceof Number) ? (dashCodeObj as Number) : null;
            var dashData = dict["dashData"] as Dictionary or String or Null;
            finish(code, postData, dashCode, dashData);
        }
    }

    private function finish(
        code as Number,
        data as Dictionary or String or Null,
        dashCode as Number?,
        dashData as Dictionary or String or Null
    ) as Void {
        var cb = _callback;
        var dashCb = _dashCallback;
        cancel();
        if (cb != null) {
            cb.invoke(code, data);
        }
        if (dashCb != null && dashCode != null) {
            dashCb.invoke(dashCode, dashData);
        }
    }

    public function cancel() as Void {
        Background.deleteTemporalEvent();
        Storage.deleteValue("cgel_post");
        _callback = null;
        _dashUrl = null;
        _dashBase = null;
        _dashAfter = null;
        _dashCallback = null;
        _id = null;
        _deadline = null;
    }
}

(:background)
class CgelPostService extends System.ServiceDelegate {
    private var _id as Long?;
    private var _token as String?;
    private var _dashUrl as String?;
    private var _dashBase as String?;
    private var _dashAfter as String?;
    private var _postCode as Number = -1;
    private var _postData as Dictionary or String or Null = null;

    public function initialize() {
        ServiceDelegate.initialize();
    }

    public function onTemporalEvent() as Void {
        var req = Storage.getValue("cgel_post");
        Storage.deleteValue("cgel_post");
        if (!(req instanceof Dictionary)) {
            Background.exit(null);
            return;
        }
        var dict = req as Dictionary<Object, Object>;
        _id = dict["id"] as Long;
        var expires = dict["expires"] as Long;
        if (Time.now().value().toLong() * 1000l >= expires) {
            exitSafely(-1, null, null, null);
            return;
        }

        var url = dict["url"] as String;
        var body = dict["body"] as Dictionary<Object, Object>;
        var tokenObj = dict["token"];
        _token = (tokenObj instanceof String) ? (tokenObj as String) : null;
        var dashUrlObj = dict["dashUrl"];
        _dashUrl = (dashUrlObj instanceof String) ? (dashUrlObj as String) : null;
        var dashBaseObj = dict["dashBase"];
        _dashBase = (dashBaseObj instanceof String) ? (dashBaseObj as String) : null;
        var dashAfterObj = dict["dashAfter"];
        _dashAfter = (dashAfterObj instanceof String) ? (dashAfterObj as String) : null;
        dict = null;
        req = null;

        var headers = {
            "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON
        } as Dictionary<Object, Object>;
        if (_token != null) {
            headers["Authorization"] = "Bearer " + (_token as String);
        }
        Communications.makeWebRequest(url, body, {
            :method => Communications.HTTP_REQUEST_METHOD_POST,
            :headers => headers,
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
        }, method(:onPostResponse));
    }

    public function onPostResponse(code as Number, data as Dictionary or String or Null) as Void {
        _postCode = code;
        _postData = data;
        if (code == 200) {
            var nextDashUrl = resolveNextDashUrl(data);
            if (nextDashUrl != null && _token != null) {
                var headers = {
                    "Authorization" => "Bearer " + (_token as String)
                } as Dictionary<Object, Object>;
                var params = (_dashAfter != null)
                    ? ({ "afterChatId" => _dashAfter } as Dictionary<Object, Object>)
                    : null;
                Communications.makeWebRequest(nextDashUrl, params, {
                    :method => Communications.HTTP_REQUEST_METHOD_GET,
                    :headers => headers,
                    :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
                }, method(:onDashResponse));
                return;
            }
        }
        exitSafely(code, data, null, null);
    }

    public function onDashResponse(dashCode as Number, dashData as Dictionary or String or Null) as Void {
        exitSafely(_postCode, _postData, dashCode, dashData);
    }

    private function resolveNextDashUrl(data as Dictionary or String or Null) as String? {
        if (data instanceof Dictionary) {
            var d = data as Dictionary<Object, Object>;
            var st = d["status"];
            if (st instanceof String && (st as String).equals("ended")) {
                return null;
            }
            // Pair response: extract freshly issued riderToken + eventId so FTP/dash populates immediately.
            if (_dashUrl == null && _dashBase != null) {
                var tok = d["riderToken"];
                var eid = d["eventId"];
                var ev = d["event"];
                var evEnded = false;
                if (ev instanceof Dictionary) {
                    var evSt = (ev as Dictionary<Object, Object>)["status"];
                    if (evSt instanceof String && (evSt as String).equals("ended")) {
                        evEnded = true;
                    }
                }
                if (!evEnded && tok instanceof String && eid instanceof String) {
                    _token = tok as String;
                    return (_dashBase as String) + "/api/events/" + (eid as String) + "/dash";
                }
            }
        }
        return _dashUrl;
    }

    private function exitSafely(
        code as Number,
        data as Dictionary or String or Null,
        dashCode as Number?,
        dashData as Dictionary or String or Null
    ) as Void {
        var result = {
            "id" => _id,
            "code" => code,
            "data" => data as Storage.ValueType
        } as Dictionary<Storage.KeyType, Storage.ValueType>;
        if (dashCode != null) {
            result["dashCode"] = dashCode;
            result["dashData"] = dashData as Storage.ValueType;
        }
        try {
            Background.exit(result);
        } catch (e) {
            // Fallback without dashData if combined payload ever exceeds ~8 KB exit limit.
            try {
                Background.exit({
                    "id" => _id,
                    "code" => code,
                    "data" => data as Storage.ValueType
                } as Dictionary<Storage.KeyType, Storage.ValueType>);
            } catch (e2) {
                Background.exit({
                    "id" => _id,
                    "code" => code
                } as Dictionary<Storage.KeyType, Storage.ValueType>);
            }
        }
    }
}
