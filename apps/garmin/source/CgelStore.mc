import Toybox.Application.Storage;
import Toybox.Lang;

//! Storage abstraction for pairing info and ended event IDs.
//! No WatchUi dependencies.
class CgelStorageInterface {
    public function loadPairing() as CgelLogic.PairingRecord? {
        return null;
    }

    public function savePairing(record as CgelLogic.PairingRecord?) as Void {
    }

    public function isEventEnded(eventId as String) as Boolean {
        return false;
    }

    public function markEventEnded(eventId as String) as Void {
    }
}

//! Production storage backed by Toybox.Application.Storage.
class CgelAppStorage extends CgelStorageInterface {
    private const KEY_PAIRING as String = "cgel_pairing";
    private const KEY_ENDED_IDS as String = "cgel_ended_ids";
    private const MAX_ENDED_IDS as Number = 20;

    public function initialize() {
        CgelStorageInterface.initialize();
    }

    public function loadPairing() as CgelLogic.PairingRecord? {
        var raw = Storage.getValue(KEY_PAIRING);
        return CgelLogic.PairingRecord.fromStorageDict(raw);
    }

    public function savePairing(record as CgelLogic.PairingRecord?) as Void {
        if (record == null) {
            Storage.deleteValue(KEY_PAIRING);
        } else {
            Storage.setValue(KEY_PAIRING, record.toStorageDict() as Dictionary<Storage.KeyType, Storage.ValueType>);
        }
    }

    public function isEventEnded(eventId as String) as Boolean {
        var ids = loadEndedIds();
        for (var i = 0; i < ids.size(); i++) {
            if (ids[i].equals(eventId)) {
                return true;
            }
        }
        return false;
    }

    public function markEventEnded(eventId as String) as Void {
        var ids = loadEndedIds();
        for (var i = 0; i < ids.size(); i++) {
            if (ids[i].equals(eventId)) {
                return;
            }
        }
        ids.add(eventId);
        while (ids.size() > MAX_ENDED_IDS) {
            ids = ids.slice(1, null) as Array<String>;
        }
        Storage.setValue(KEY_ENDED_IDS, ids as Array<Storage.ValueType>);
    }

    private function loadEndedIds() as Array<String> {
        var raw = Storage.getValue(KEY_ENDED_IDS);
        var out = [] as Array<String>;
        if (raw instanceof Array) {
            var arr = raw as Array;
            for (var i = 0; i < arr.size(); i++) {
                if (arr[i] instanceof String) {
                    out.add(arr[i] as String);
                }
            }
        }
        return out;
    }
}
