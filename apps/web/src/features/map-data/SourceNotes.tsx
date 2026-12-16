/**
 * 顯示沿線資料各外部來源的狀態（資料時間、部分失敗、失敗原因、未啟用）。
 */
import type { MapDataSourceStatus } from '@cgel/shared';
import { sourceLines } from './present.js';

interface Props {
  sources: readonly MapDataSourceStatus[];
  /** 只顯示有問題的來源（partial / error），隱藏正常的與未啟用的 */
  onlyProblems?: boolean;
  className?: string;
}

export function SourceNotes({ sources, onlyProblems = false, className }: Props) {
  const lines = sourceLines(sources).filter((l) => (onlyProblems ? l.tone === 'warn' || l.tone === 'error' : true));
  if (lines.length === 0) return null;
  return (
    <ul className={`md-sources ${className ?? ''}`}>
      {lines.map((l) => (
        <li key={l.source} className={`md-source md-source-${l.tone}`}>
          {l.text}
        </li>
      ))}
    </ul>
  );
}
