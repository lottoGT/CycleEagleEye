import { useCallback, useState } from 'react';
import type { formatRiderLabel } from './board.js';
import { speedClass, speedTier } from './labelSpeed.js';
import './riderLabel.css';

interface RiderLabelProps {
  id: string;
  color: string;
  label: ReturnType<typeof formatRiderLabel>;
  nodes: Map<string, HTMLButtonElement>;
  onPick: (id: string) => void;
}

export function RiderLabel({ id, color, label, nodes, onPick }: RiderLabelProps) {
  const register = useCallback((node: HTMLButtonElement | null) => {
    if (node) nodes.set(id, node);
    else nodes.delete(id);
  }, [id, nodes]);

  // 每位車手獨立記住級距。只有跨級才更新，重播跳轉時由 key 重設。
  const [previous, setPrevious] = useState(() => speedTier(label.speedKph));
  const tier = speedTier(label.speedKph, previous);
  if (tier !== previous) setPrevious(tier);

  return (
    <button
      ref={register}
      type="button"
      className={`sp-rider-label ${speedClass[tier]}`}
      style={{ borderColor: color }}
      aria-label={label.text}
      onClick={() => onPick(id)}
    >
      <span className="sp-rider-name">{label.name}</span>
      {label.signal && <>
        <span className="sp-signal">{label.signal}</span>
        <span className="sp-rider-stats">— km/h · — W</span>
      </>}
      {label.metrics.length > 0 && (
        <span className="sp-rider-stats">
          {label.metrics.map(({ key, value, unit, estimated }, i) => (
            <span key={key} className={`sp-rider-${key}`}>
              {i > 0 && ' · '}
              {key === 'speed' && <span className="sp-rider-wind" aria-hidden="true"><i /><i /><i /></span>}
              <b>{value}</b> {unit}{estimated && ' 估'}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}
