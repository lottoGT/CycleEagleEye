import Toybox.Communications;
import Toybox.Lang;

//! HTTP client abstraction so CgelSession is testable without network calls.
//! No WatchUi dependencies.
class CgelHttpInterface {
    public function isBackgroundOnly() as Boolean {
        return false;
    }

    public function ready(nowMs as Long) as Boolean {
        return true;
    }

    public function checkTimeout(nowMs as Long) as Void {
    }

    public function cancel() as Void {
    }

    public function setNextDashFetch(
        url as String?,
        dashBase as String?,
        afterChatId as String?,
        callback as (Method(responseCode as Number, data as Dictionary or String or Null) as Void)?
    ) as Void {
    }

    public function postJson(
        url as String,
        body as Dictionary<Object, Object>,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) as Void {
    }

    public function getJson(
        url as String,
        params as Dictionary<Object, Object>?,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) as Void {
    }
}

//! Production HTTP client using Toybox.Communications.makeWebRequest (API 5.0+ foreground datafield).
(:modern)
class CgelCommHttpClient extends CgelHttpInterface {
    public function initialize() {
        CgelHttpInterface.initialize();
    }

    public function postJson(
        url as String,
        body as Dictionary<Object, Object>,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) as Void {
        var headers = {
            "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON
        } as Dictionary<Object, Object>;
        if (bearerToken != null) {
            headers["Authorization"] = "Bearer " + bearerToken;
        }
        var options = {
            :method => Communications.HTTP_REQUEST_METHOD_POST,
            :headers => headers,
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
        };
        Communications.makeWebRequest(url, body, options, callback);
    }

    public function getJson(
        url as String,
        params as Dictionary<Object, Object>?,
        bearerToken as String?,
        callback as Method(responseCode as Number, data as Dictionary or String or Null) as Void
    ) as Void {
        var headers = {} as Dictionary<Object, Object>;
        if (bearerToken != null) {
            headers["Authorization"] = "Bearer " + bearerToken;
        }
        var options = {
            :method => Communications.HTTP_REQUEST_METHOD_GET,
            :headers => headers,
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
        };
        Communications.makeWebRequest(url, params, options, callback);
    }
}
