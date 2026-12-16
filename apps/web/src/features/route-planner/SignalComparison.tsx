import type { SignalRouteCandidate } from '@cgel/shared';
import { Button } from '../../ui/index.js';

export const SIGNAL_COLORS = ['#3064b0', '#b85809', '#137866', '#823fa0'];

interface Props {
  candidates: SignalRouteCandidate[] | null;
  selected: number;
  disabled: boolean;
  comparing: boolean;
  error: string | null;
  onCompare(): void;
  onSelect(index: number): void;
  onApply(): void;
  onClose(): void;
}

const labels: Record<string, string> = {
  fastbike: '基準', fastbike_fewsignals_low: '少繞', fastbike_fewsignals: '適中', fastbike_fewsignals_high: '少燈',
};

export function SignalComparison(props: Props) {
  const { candidates, selected } = props;
  const current = candidates?.[selected];
  return (
    <section className="rp-section rp-signal" aria-label="少停腳路線">
      {candidates ? (
        <>
          <h2 className="rp-label">少停腳路線</h2>
          <p>選一條預覽。少繞、適中、盡量少燈的繞路上限分別是 5%、10%、20%。</p>
          <table aria-label="候選路線比較">
            <thead><tr>
              <th scope="col">路線</th><th scope="col">距離<br />km</th><th scope="col">爬升<br />m</th>
              <th scope="col">燈數</th><th scope="col">燈／km</th><th scope="col">多繞</th>
            </tr></thead>
            <tbody>{candidates.map(({ plan, signals, detourPct }, i) => (
              <tr key={plan.profile} className={i === selected ? 'rp-signal-selected' : ''}>
                <th scope="row">
                  <label>
                    <input type="radio" name="signal-route" checked={i === selected} onChange={() => props.onSelect(i)}
                      style={{ accentColor: SIGNAL_COLORS[i] }} />
                    <span style={{ borderColor: SIGNAL_COLORS[i] }}>{labels[plan.profile]}</span>
                  </label>
                </th>
                <td>{(plan.distanceM / 1000).toFixed(2)}</td><td>{plan.maxEleM === null ? '—' : plan.ascentM}</td>
                <td>{signals?.count ?? '—'}</td><td>{signals?.perKm?.toFixed(1) ?? '—'}</td>
                <td>{detourPct === null ? '—' : `${detourPct > 0 ? '+' : ''}${detourPct.toFixed(1)}%`}</td>
              </tr>
            ))}</tbody>
          </table>
          {candidates.length === 1 && <p>這組圖釘只有基準路線可供比較。</p>}
          {current?.signals === null && <p role="status">無法計算紅綠燈（未安裝離線地圖資料）</p>}
          {current?.signals?.warning && <p role="status">沿線號誌標註稀少，燈數可能偏低。</p>}
          <div className="rp-toolbar">
            <Button size="sm" variant="primary" disabled={props.disabled} onClick={props.onApply}>套用這條</Button>
            <Button size="sm" onClick={props.onClose}>關閉比較</Button>
          </div>
        </>
      ) : (
        <Button size="sm" busy={props.comparing} disabled={props.disabled} onClick={props.onCompare}>少停腳路線</Button>
      )}
      {props.error && <p role="alert">{props.error}</p>}
      <p>紅綠燈資料來自 OpenStreetMap，可能有漏標；燈數少不代表不用停車（沒有號誌時相資料）</p>
    </section>
  );
}
