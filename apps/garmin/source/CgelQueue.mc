import Toybox.Lang;

//! Fixed-capacity circular FIFO queue for telemetry samples using parallel arrays
//! (Struct-of-Arrays) to stay well within Garmin DataField 128 KB memory limits.
//! When full, the oldest sample is overwritten. No WatchUi dependencies.
class TelemetryQueue {
    private var _capacity as Number;
    private var _head as Number = 0;
    private var _count as Number = 0;
    private var _droppedTotal as Long = 0l;

    private var _tsMs as Array<Long?>;
    private var _lat as Array<Double?>;
    private var _lng as Array<Double?>;
    private var _eleM as Array<Float?>;
    private var _speedMps as Array<Float?>;
    private var _headingDeg as Array<Float?>;
    private var _hrBpm as Array<Number?>;
    private var _powerW as Array<Number?>;
    private var _cadenceRpm as Array<Number?>;

    public function initialize(capacity as Number) {
        _capacity = (capacity > 0) ? capacity : CgelLogic.QUEUE_CAPACITY;
        _tsMs = new Array<Long?>[_capacity];
        _lat = new Array<Double?>[_capacity];
        _lng = new Array<Double?>[_capacity];
        _eleM = new Array<Float?>[_capacity];
        _speedMps = new Array<Float?>[_capacity];
        _headingDeg = new Array<Float?>[_capacity];
        _hrBpm = new Array<Number?>[_capacity];
        _powerW = new Array<Number?>[_capacity];
        _cadenceRpm = new Array<Number?>[_capacity];
    }

    public function size() as Number {
        return _count;
    }

    public function capacity() as Number {
        return _capacity;
    }

    public function getDroppedTotal() as Long {
        return _droppedTotal;
    }

    public function enqueue(
        tsMs as Long,
        lat as Double,
        lng as Double,
        eleM as Float?,
        speedMps as Float?,
        headingDeg as Float?,
        hrBpm as Number?,
        powerW as Number?,
        cadenceRpm as Number?
    ) as Void {
        if (_count >= _capacity) {
            clearSlot(_head);
            _head = (_head + 1) % _capacity;
            _count--;
            _droppedTotal++;
        }
        var idx = (_head + _count) % _capacity;
        _tsMs[idx] = tsMs;
        _lat[idx] = lat;
        _lng[idx] = lng;
        _eleM[idx] = eleM;
        _speedMps[idx] = speedMps;
        _headingDeg[idx] = headingDeg;
        _hrBpm[idx] = hrBpm;
        _powerW[idx] = powerW;
        _cadenceRpm[idx] = cadenceRpm;
        _count++;
    }

    //! Peek up to maxCount oldest samples formatted as TelemetryReport JSON dictionaries.
    public function peekBatch(maxCount as Number) as Array<Dictionary<Object, Object>> {
        var n = _count;
        if (maxCount < n) {
            n = maxCount;
        }
        var out = [] as Array<Dictionary<Object, Object>>;
        for (var i = 0; i < n; i++) {
            var idx = (_head + i) % _capacity;
            var ts = _tsMs[idx];
            var lat = _lat[idx];
            var lng = _lng[idx];
            if (ts != null && lat != null && lng != null) {
                out.add(CgelLogic.buildTelemetryReportDict(
                    ts,
                    lat,
                    lng,
                    _eleM[idx],
                    _speedMps[idx],
                    _headingDeg[idx],
                    _hrBpm[idx],
                    _powerW[idx],
                    _cadenceRpm[idx]
                ));
            }
        }
        return out;
    }

    //! Remove previously peeked items after successful upload, accounting for any
    //! oldest items that were already evicted while the request was in flight.
    public function acknowledgeSent(sentCount as Number, droppedAtSend as Long) as Void {
        var alreadyDropped = (_droppedTotal - droppedAtSend).toNumber();
        var toRemove = sentCount - alreadyDropped;
        if (toRemove <= 0) {
            return;
        }
        if (toRemove > _count) {
            toRemove = _count;
        }
        for (var i = 0; i < toRemove; i++) {
            clearSlot(_head);
            _head = (_head + 1) % _capacity;
            _count--;
        }
    }

    public function clear() as Void {
        for (var i = 0; i < _count; i++) {
            var idx = (_head + i) % _capacity;
            clearSlot(idx);
        }
        _head = 0;
        _count = 0;
    }

    private function clearSlot(idx as Number) as Void {
        _tsMs[idx] = null;
        _lat[idx] = null;
        _lng[idx] = null;
        _eleM[idx] = null;
        _speedMps[idx] = null;
        _headingDeg[idx] = null;
        _hrBpm[idx] = null;
        _powerW[idx] = null;
        _cadenceRpm[idx] = null;
    }
}
