/**
 * 沿線圖層開關：路名、超商、加油站、其他補給、熱門補給點、CCTV、天氣。
 */
import { LAYER_KEYS, LAYER_LABEL, type LayerKey, type Layers } from './present.js';

const LAYER_DOT: Record<LayerKey, string> = {
  trails: '#a855f7',
  roads: '#10b981',
  traffic: '#22c55e',
  roadAlerts: '#ef4444',
  convenience: '#00843d',
  fuel: '#1d4ed8',
  supply: '#0891b2',
  favorite: '#db2777',
  cctv: '#38bdf8',
  weather: '#fbbf24',
};

interface Props {
  layers: Layers;
  onToggle: (key: LayerKey) => void;
  counts?: Partial<Record<LayerKey, number>>;
  /** 觀戰室顯示「車手軌跡」開關 */
  trailsAvailable?: boolean;
  /** 無路線活動時關閉沿線相關圖層，只留車手軌跡等非路線圖層 */
  routeLayersAvailable?: boolean;
  /** 只有路線至少有一段不是 no_data 時才顯示「即時車流」開關 */
  trafficAvailable?: boolean;
  /** 只有路線至少有一個可畫的道路管制／事件時才顯示「道路管制」開關 */
  roadAlertsAvailable?: boolean;
}

export function LayerToggles({
  layers,
  onToggle,
  counts,
  trailsAvailable = false,
  routeLayersAvailable = true,
  trafficAvailable = false,
  roadAlertsAvailable = false,
}: Props) {
  const keys = LAYER_KEYS.filter((k) => {
    if (k === 'trails') return trailsAvailable;
    if (!routeLayersAvailable) return false;
    if (k === 'traffic') return trafficAvailable;
    if (k === 'roadAlerts') return roadAlertsAvailable;
    return true;
  });
  return (
    <div className="md-layers" role="group" aria-label="地圖圖層">
      {keys.map((key) => {
        const count = counts?.[key];
        return (
          <button
            key={key}
            type="button"
            className="md-layer-btn"
            aria-pressed={layers[key]}
            onClick={() => onToggle(key)}
          >
            <span className="md-layer-dot" style={{ background: LAYER_DOT[key] }} aria-hidden="true" />
            <span>{LAYER_LABEL[key]}</span>
            {count !== undefined ? <span className="md-layer-count">{count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
