import { useState } from 'react';
import { Button } from '../../ui/index.js';
import { addRules, moveItem, RULE_TEMPLATES } from './ruleTemplates.js';

/** 規則與免責條款：逐條編輯、排序、刪除，並可從常用範本勾選加入 */
export function RulesEditor({ rules, onChange }: { rules: string[]; onChange: (rules: string[]) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const present = new Set(rules.map((r) => r.trim()));
  const available = RULE_TEMPLATES.filter((t) => !present.has(t));

  const update = (i: number, text: string) => onChange(rules.map((r, k) => (k === i ? text : r)));
  const remove = (i: number) => onChange(rules.filter((_, k) => k !== i));
  const togglePick = (t: string) => setPicked((p) => (p.includes(t) ? p.filter((x) => x !== t) : [...p, t]));
  const addPicked = () => {
    onChange(addRules(rules, RULE_TEMPLATES.filter((t) => picked.includes(t))));
    setPicked([]);
  };

  return (
    <div className="host-rules">
      {rules.length === 0 ? (
        <p className="host-muted host-rules-empty">還沒有條款。可以從下方範本勾選，或自己新增。</p>
      ) : (
        <ol className="host-rule-list">
          {rules.map((rule, i) => (
            <li key={i} className="host-rule">
              <span className="host-rule-no">{i + 1}</span>
              <textarea
                className="ui-input host-textarea host-rule-text"
                rows={2}
                value={rule}
                aria-label={`第 ${i + 1} 條`}
                placeholder="條款內容"
                onChange={(e) => update(i, e.target.value)}
              />
              <span className="host-rule-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  icon
                  aria-label="上移"
                  title="上移"
                  disabled={i === 0}
                  onClick={() => onChange(moveItem(rules, i, i - 1))}
                >
                  ↑
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon
                  aria-label="下移"
                  title="下移"
                  disabled={i === rules.length - 1}
                  onClick={() => onChange(moveItem(rules, i, i + 1))}
                >
                  ↓
                </Button>
                <Button size="sm" variant="ghost" icon aria-label="刪除" title="刪除" onClick={() => remove(i)}>
                  ✕
                </Button>
              </span>
            </li>
          ))}
        </ol>
      )}
      <Button size="sm" onClick={() => onChange([...rules, ''])}>
        新增一條
      </Button>

      {available.length > 0 ? (
        <div className="host-templates">
          <p className="host-templates-title">常用條款</p>
          <ul>
            {available.map((t) => (
              <li key={t}>
                <label className="host-check">
                  <input type="checkbox" checked={picked.includes(t)} onChange={() => togglePick(t)} />
                  <span>{t}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="host-templates-actions">
            <Button size="sm" variant="ghost" onClick={() => setPicked(available.slice())}>
              全選
            </Button>
            <Button size="sm" variant="primary" disabled={picked.length === 0} onClick={addPicked}>
              {picked.length ? `加入勾選的 ${picked.length} 條` : '加入勾選的條款'}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
