import Toybox.Lang;

//! Compact in-memory state populated by GET API.riderDash(eventId).
//! Keep six across polls even though each dash response carries at most five.
//! No WatchUi, Graphics, or Communications dependencies.
class CgelDashChatItem {
    public var id as String;
    public var sentAtMs as Long;
    public var highlightUntilTickMs as Long;
    public var kind as String;
    public var senderLabel as String;
    public var text as String;
    public var isMechanical as Boolean;

    public function initialize(
        id as String,
        sentAtMs as Long,
        highlightUntilTickMs as Long,
        kind as String,
        senderLabel as String,
        text as String,
        isMechanical as Boolean
    ) {
        self.id = id;
        self.sentAtMs = sentAtMs;
        self.highlightUntilTickMs = highlightUntilTickMs;
        self.kind = kind;
        self.senderLabel = senderLabel;
        self.text = text;
        self.isMechanical = isMechanical;
    }

    public function isHighlighted(nowTickMs as Long) as Boolean {
        return highlightUntilTickMs >= 0l && nowTickMs <= highlightUntilTickMs;
    }
}

class CgelDashState {
    public const MAX_CHAT_ITEMS as Number = 6;
    public const CHAT_HIGHLIGHT_MS as Long = 30000l;
    private const INITIAL_RECENT_WINDOW_MS as Long = 60000l;

    public var ftpW as Number?;
    public var rank as Number?;
    public var rankedCount as Number = 0;
    public var gapTo as String?;
    public var gapMeters as Float?;
    public var gapName as String?;
    public var windSpeedMps as Float?;
    public var windFromDeg as Float?;
    public var finished as Boolean = false;
    public var hasData as Boolean = false;

    private var _chat as Array<CgelDashChatItem>;
    private var _lastChatId as String?;
    private var _hasPolledOnce as Boolean = false;

    public function initialize() {
        _chat = [] as Array<CgelDashChatItem>;
    }

    public function reset() as Void {
        ftpW = null;
        rank = null;
        rankedCount = 0;
        gapTo = null;
        gapMeters = null;
        gapName = null;
        windSpeedMps = null;
        windFromDeg = null;
        finished = false;
        hasData = false;
        _chat = [] as Array<CgelDashChatItem>;
        _lastChatId = null;
        _hasPolledOnce = false;
    }

    public function getLastChatId() as String? {
        return _lastChatId;
    }

    public function getChatCount() as Number {
        return _chat.size();
    }

    //! Returns chat items ordered oldest -> newest.
    public function getChatMessages() as Array<CgelDashChatItem> {
        return _chat;
    }

    //! Apply a parsed RiderDashResponse JSON dictionary.
    //! Returns true if the response dictionary had valid basic structure.
    public function applyResponse(
        data as Dictionary<Object, Object>,
        nowMs as Long,
        nowTickMs as Long
    ) as Boolean {
        var ftpNum = toIntValue(data["ftpW"]);
        if (ftpNum != null && ftpNum > 0) {
            ftpW = ftpNum;
        }

        rank = toIntValue(data["rank"]);
        var rc = toIntValue(data["rankedCount"]);
        rankedCount = (rc != null && rc >= 0) ? rc : 0;

        var finObj = data["finished"];
        if (finObj instanceof Boolean) {
            finished = finObj as Boolean;
        }

        // Gap
        var gapObj = data["gap"];
        if (gapObj instanceof Dictionary) {
            var gapDict = gapObj as Dictionary<Object, Object>;
            var toObj = gapDict["to"];
            var metersObj = toFloatValue(gapDict["meters"]);
            var nameObj = gapDict["name"];
            if (toObj instanceof String && metersObj != null) {
                gapTo = toObj as String;
                gapMeters = metersObj;
                gapName = (nameObj instanceof String) ? (nameObj as String) : "";
            } else {
                gapTo = null;
                gapMeters = null;
                gapName = null;
            }
        } else {
            gapTo = null;
            gapMeters = null;
            gapName = null;
        }

        // Wind (missing fields stay null, never fabricated as 0)
        var windObj = data["wind"];
        if (windObj instanceof Dictionary) {
            var windDict = windObj as Dictionary<Object, Object>;
            windSpeedMps = toFloatValue(windDict["speedMps"]);
            windFromDeg = toFloatValue(windDict["fromDeg"]);
        } else {
            windSpeedMps = null;
            windFromDeg = null;
        }

        // Chat messages (server sends oldest -> newest)
        var chatObj = data["chat"];
        if (chatObj instanceof Array) {
            var chatArr = chatObj as Array;
            for (var i = 0; i < chatArr.size(); i++) {
                var itemObj = chatArr[i];
                if (!(itemObj instanceof Dictionary)) {
                    continue;
                }
                var itemDict = itemObj as Dictionary<Object, Object>;
                var idObj = itemDict["id"];
                var sentAtMs = CgelLogic.toLongValue(itemDict["sentAt"]);
                var nickObj = itemDict["nickname"];
                var textObj = itemDict["text"];
                if (!(idObj instanceof String) || sentAtMs == null || !(nickObj instanceof String) || !(textObj instanceof String)) {
                    continue;
                }
                var idStr = idObj as String;
                _lastChatId = idStr;
                if (hasChatId(idStr)) {
                    continue;
                }

                var kindObj = itemDict["kind"];
                var nickStr = nickObj as String;
                var senderLabel = nickStr;
                if (kindObj instanceof String && (kindObj as String).equals("spectator")) {
                    senderLabel = nickStr + "（觀戰）";
                }

                var quickObj = itemDict["quickId"];
                var isMech = (quickObj instanceof String && (quickObj as String).equals("mechanical"));

                var highlightUntil = -1l;
                if (_hasPolledOnce || (nowMs - sentAtMs) <= INITIAL_RECENT_WINDOW_MS) {
                    highlightUntil = nowTickMs + CHAT_HIGHLIGHT_MS;
                }

                _chat.add(new CgelDashChatItem(
                    idStr,
                    sentAtMs,
                    highlightUntil,
                    kindObj instanceof String ? kindObj : "",
                    senderLabel,
                    textObj as String,
                    isMech
                ));
            }
            while (_chat.size() > MAX_CHAT_ITEMS) {
                _chat = _chat.slice(1, null) as Array<CgelDashChatItem>;
            }
        }

        _hasPolledOnce = true;
        hasData = true;
        return true;
    }

    private function hasChatId(id as String) as Boolean {
        for (var i = 0; i < _chat.size(); i++) {
            if (_chat[i].id.equals(id)) {
                return true;
            }
        }
        return false;
    }

    private function toIntValue(val as Object?) as Number? {
        if (val == null) {
            return null;
        }
        if (val instanceof Number) {
            return val as Number;
        }
        if (val instanceof Long) {
            return (val as Long).toNumber();
        }
        if (val instanceof Float) {
            return (val as Float).toNumber();
        }
        if (val instanceof Double) {
            return (val as Double).toNumber();
        }
        return null;
    }

    private function toFloatValue(val as Object?) as Float? {
        if (val == null) {
            return null;
        }
        if (val instanceof Float) {
            return val as Float;
        }
        if (val instanceof Double) {
            return (val as Double).toFloat();
        }
        if (val instanceof Number) {
            return (val as Number).toFloat();
        }
        if (val instanceof Long) {
            return (val as Long).toFloat();
        }
        return null;
    }
}
