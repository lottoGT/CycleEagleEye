/**
 * 2D 路線編輯器側欄的「熱門補給點」區塊：切換地圖點選新增模式、列出並管理全部熱門補給點。
 */
import type { FavoritePoi } from '@cgel/shared';
import { Button } from '../../ui/index.js';
import type { EditorFavoriteItem } from './logic.js';
import { km } from './present.js';

interface Props {
  items: readonly EditorFavoriteItem[];
  loading: boolean;
  adding: boolean;
  onToggleAdd: () => void;
  onFocus: (fav: FavoritePoi) => void;
  onEdit: (fav: FavoritePoi) => void;
  onDelete: (fav: FavoritePoi) => void;
}

export function FavoritesSection({ items, loading, adding, onToggleAdd, onFocus, onEdit, onDelete }: Props) {
  return (
    <section className="rp-section">
      <div className="md-fav-head">
        <h2 className="rp-label">熱門補給點（{items.length}）</h2>
        <Button
          size="sm"
          variant={adding ? 'primary' : 'default'}
          aria-pressed={adding}
          onClick={onToggleAdd}
        >
          {adding ? '取消點選' : '點地圖新增'}
        </Button>
      </div>
      {adding ? <p className="rp-help">請在地圖上點一下要標記的補給點位置（Esc 取消）。</p> : null}
      {loading && items.length === 0 ? (
        <p className="md-muted">載入熱門補給點…</p>
      ) : items.length === 0 ? (
        <p className="md-muted">尚未新增任何熱門補給點</p>
      ) : (
        <ul className="md-fav-list">
          {items.map(({ favorite, corridor }) => (
            <li key={favorite.id} className="md-fav-item">
              <button type="button" className="md-fav-go" onClick={() => onFocus(favorite)}>
                <strong>{favorite.name}</strong>
                <small>
                  {corridor ? `里程 ${km(corridor.routeDistM)}` : '不在目前路線走廊內'}
                  {favorite.note ? ` · ${favorite.note}` : ''}
                </small>
              </button>
              <div className="md-fav-actions">
                <Button size="sm" variant="ghost" onClick={() => onEdit(favorite)}>
                  編輯
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onDelete(favorite)}>
                  刪除
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
