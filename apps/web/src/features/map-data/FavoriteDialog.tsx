/**
 * 新增／編輯熱門補給點的對話框（名稱必填、說明選填）。
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Field, TextInput } from '../../ui/index.js';

export interface FavoriteDraft {
  id?: string;
  lat: number;
  lng: number;
  name: string;
  note: string;
}

interface Props {
  draft: FavoriteDraft | null;
  busy?: boolean;
  onCancel: () => void;
  onSubmit: (values: { name: string; note: string | null }) => void | Promise<void>;
}

export function FavoriteDialog({ draft, busy = false, onCancel, onSubmit }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    if (draft) {
      setName(draft.name);
      setNote(draft.note);
    }
  }, [draft]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (draft && !el.open) el.showModal();
    if (!draft && el.open) el.close();
  }, [draft]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const cleanedNote = note.trim();
    void onSubmit({ name: trimmed, note: cleanedNote ? cleanedNote : null });
  };

  return (
    <dialog
      ref={ref}
      className="ui-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
    >
      {draft ? (
        <form method="dialog" onSubmit={submit}>
          <h2>{draft.id ? '編輯熱門補給點' : '新增熱門補給點'}</h2>
          <p>
            位置 {draft.lat.toFixed(5)}, {draft.lng.toFixed(5)}
          </p>
          <Field label="名稱">
            <TextInput
              autoFocus
              value={name}
              placeholder="例如 神山愛玉、角板山水蜜桃冰沙"
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label="說明（營業時間、推薦品項等）">
            <textarea
              className="md-textarea"
              value={note}
              placeholder="選填"
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <div className="ui-dialog-actions">
            <Button variant="ghost" disabled={busy} onClick={onCancel}>
              取消
            </Button>
            <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
              {draft.id ? '儲存' : '新增'}
            </Button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}
