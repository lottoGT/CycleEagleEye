/** 常用的規則與免責條款，主辦人可勾選後一鍵加入，再自行修改 */
export const RULE_TEMPLATES: readonly string[] = [
  '全程配戴安全帽。',
  '遵守交通規則與號誌，靠右騎乘，不併排、不闖紅燈。',
  '本活動為自主參加的非營利約騎，不是比賽，也沒有收費。',
  '參加者自行負責自身安全與保險，主辦人不負任何賠償責任。',
  '天候不佳或道路狀況不適合騎乘時，主辦人得取消或改期。',
  '夜間或隧道路段請開啟前後車燈。',
  '出發前請自行檢查車況，並攜帶補胎工具與飲水。',
  '活動結束後各自解散，回程請注意安全。',
];

/** 加入範本時略過已經有的條款（忽略前後空白） */
export function addRules(current: string[], picked: string[]): string[] {
  const have = new Set(current.map((r) => r.trim()));
  return [...current, ...picked.filter((r) => !have.has(r.trim()))];
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}
