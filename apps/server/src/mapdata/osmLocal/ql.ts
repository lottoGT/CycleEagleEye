/**
 * Overpass QL 的子集解析器：只支援這個專案實際會送出的查詢形式。
 *
 *   [out:json][timeout:N];
 *   ( nwr(around:R,lat,lng,...)["k"~"re"]["k2"="v"]; way["k"]["k2"](s,w,n,e); ... );
 *   out geom|center|bb|tags [(s,w,n,e)] qt;           // 可重複：每個 out 輸出前一個集合
 *
 * 另外 buildAreaQuery 用的 is_in／foreach／convert 由 parseAreaQuery 專門處理。
 * 看不懂的語法一律丟 QlError，不猜、不默默略過（呼叫端可以改走公用 Overpass）。
 */

export class QlError extends Error {}

export type ElementType = 'node' | 'way' | 'relation' | 'nwr';

export type TagFilter =
  | { key: string; op: 'exists' }
  | { key: string; op: '=' | '!='; value: string }
  | { key: string; op: '~' | '!~'; re: RegExp };

export interface BBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface Around {
  radiusM: number;
  /** 一點＝圓；多點＝折線（相鄰兩點成一段） */
  coords: { lat: number; lon: number }[];
  /** 相同字串的 around 共用候選結果 */
  key: string;
}

export interface Statement {
  type: ElementType;
  around: Around | null;
  bbox: BBox | null;
  tags: TagFilter[];
}

export interface OutSpec {
  mode: 'geom' | 'center' | 'bb' | 'tags';
  /** `out geom(s,w,n,e)`：框外的節點輸出 null */
  clip: BBox | null;
  /** 這個 out 輸出的集合（聯集內的敘述） */
  statements: Statement[];
}

export interface ParsedQuery {
  outs: OutSpec[];
}

/** 以頂層分號切開（略過引號、括號、方括號內的分號） */
function splitTop(src: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = false;
  let cur = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      cur += c;
      if (c === '\\') cur += src[++i] ?? '';
      else if (c === '"') quote = false;
      continue;
    }
    if (c === '"') {
      quote = true;
      cur += c;
    } else if (c === '(' || c === '[') {
      depth++;
      cur += c;
    } else if (c === ')' || c === ']') {
      depth--;
      cur += c;
    } else if (c === ';' && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function readQuoted(src: string, start: number): { text: string; end: number } {
  // src[start] === '"'
  let out = '';
  let i = start + 1;
  for (; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\') {
      out += src[++i] ?? '';
      continue;
    }
    if (c === '"') return { text: out, end: i + 1 };
    out += c;
  }
  throw new QlError('引號沒有結束');
}

function parseTagFilter(body: string): TagFilter {
  let i = 0;
  const readToken = (): string => {
    if (body[i] === '"') {
      const q = readQuoted(body, i);
      i = q.end;
      return q.text;
    }
    const m = /^[A-Za-z0-9_:\-.]+/.exec(body.slice(i));
    if (!m) throw new QlError(`看不懂的標籤條件：[${body}]`);
    i += m[0].length;
    return m[0];
  };
  const key = readToken();
  if (i >= body.length) return { key, op: 'exists' };
  const opMatch = /^(!~|~|!=|=)/.exec(body.slice(i));
  if (!opMatch) throw new QlError(`看不懂的標籤運算子：[${body}]`);
  const op = opMatch[1] as '!~' | '~' | '!=' | '=';
  i += op.length;
  const value = readToken();
  if (i !== body.length) throw new QlError(`標籤條件後面有多餘內容：[${body}]`);
  if (op === '~' || op === '!~') {
    try {
      return { key, op, re: new RegExp(value) };
    } catch {
      throw new QlError(`正規表示式無效：${value}`);
    }
  }
  return { key, op, value };
}

function parseAround(inner: string): Around {
  const m = /^around:\s*([\d.]+)\s*,(.*)$/s.exec(inner);
  if (!m) throw new QlError(`看不懂的 around：(${inner})`);
  const radiusM = Number(m[1]);
  const nums = m[2]!.split(',').map((s) => Number(s.trim()));
  if (!Number.isFinite(radiusM) || nums.length < 2 || nums.length % 2 !== 0 || nums.some((n) => !Number.isFinite(n))) {
    throw new QlError('around 的座標不成對或不是數字');
  }
  const coords: Around['coords'] = [];
  for (let i = 0; i < nums.length; i += 2) coords.push({ lat: nums[i]!, lon: nums[i + 1]! });
  return { radiusM, coords, key: `${radiusM}|${m[2]!.replace(/\s+/g, '')}` };
}

function parseBBox(inner: string): BBox | null {
  const nums = inner.split(',').map((s) => Number(s.trim()));
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return null;
  return { south: nums[0]!, west: nums[1]!, north: nums[2]!, east: nums[3]! };
}

export function parseStatement(src: string): Statement {
  const head = /^(nwr|node|way|relation|rel)\b/.exec(src);
  if (!head) throw new QlError(`看不懂的敘述：${src.slice(0, 60)}`);
  const type = (head[1] === 'rel' ? 'relation' : head[1]) as ElementType;
  const st: Statement = { type, around: null, bbox: null, tags: [] };
  let i = head[0].length;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '(' || c === '[') {
      const close = c === '(' ? ')' : ']';
      // 找配對的結尾（略過引號）
      let j = i + 1;
      let depth = 1;
      while (j < src.length && depth > 0) {
        const d = src[j]!;
        if (d === '"') {
          j = readQuoted(src, j).end;
          continue;
        }
        if (d === c) depth++;
        else if (d === close) depth--;
        j++;
      }
      if (depth !== 0) throw new QlError('括號沒有結束');
      const inner = src.slice(i + 1, j - 1);
      if (c === '[') st.tags.push(parseTagFilter(inner.trim()));
      else if (/^\s*around:/.test(inner)) {
        if (st.around) throw new QlError('一個敘述只支援一個 around');
        st.around = parseAround(inner.trim());
      } else {
        const bb = parseBBox(inner);
        if (!bb) throw new QlError(`看不懂的範圍條件：(${inner.slice(0, 40)})`);
        if (st.bbox) throw new QlError('一個敘述只支援一個範圍');
        st.bbox = bb;
      }
      i = j;
    } else if (/\s/.test(c)) i++;
    else throw new QlError(`敘述後面有看不懂的內容：${src.slice(i, i + 30)}`);
  }
  if (!st.around && !st.bbox) throw new QlError('本機查詢需要 around 或範圍條件');
  return st;
}

function parseOut(src: string): { mode: OutSpec['mode']; clip: BBox | null } {
  const rest = src.replace(/^out\b/, '').trim();
  let clip: BBox | null = null;
  let flags = rest;
  const paren = /\(([^)]*)\)/.exec(rest);
  if (paren) {
    clip = parseBBox(paren[1]!);
    if (!clip) throw new QlError(`看不懂的 out 範圍：${rest}`);
    flags = rest.replace(paren[0], ' ');
  }
  const words = flags.split(/\s+/).filter(Boolean);
  const known = new Set(['geom', 'center', 'bb', 'tags', 'body', 'qt', 'asc', 'skel', 'meta']);
  for (const w of words) if (!known.has(w)) throw new QlError(`不支援的 out 選項：${w}`);
  const mode = words.includes('geom') ? 'geom' : words.includes('center') ? 'center' : words.includes('bb') ? 'bb' : 'tags';
  return { mode, clip };
}

/** 解析一般查詢（聯集加 out）。含 is_in 的行政區查詢請用 parseAreaQuery */
export function parseQuery(query: string): ParsedQuery {
  const stmts = splitTop(query);
  const outs: OutSpec[] = [];
  let current: Statement[] | null = null;
  for (const s of stmts) {
    if (s.startsWith('[')) continue; // [out:json][timeout:60]
    if (/^out\b/.test(s)) {
      if (!current) throw new QlError('out 前面沒有查詢集合');
      const { mode, clip } = parseOut(s);
      outs.push({ mode, clip, statements: current });
      continue;
    }
    if (s.startsWith('(')) {
      if (!s.endsWith(')')) throw new QlError('聯集括號沒有結束');
      current = splitTop(s.slice(1, -1)).map(parseStatement);
    } else {
      current = [parseStatement(s)];
    }
  }
  if (outs.length === 0) throw new QlError('查詢沒有 out');
  return { outs };
}

export interface AreaQuery {
  points: { idx: number; lat: number; lon: number; levels: Set<number> }[];
}

/**
 * 行政區查詢（roadLabels.buildAreaQuery）：
 *   is_in(lat,lng)->.aN;area.aN[boundary=administrative][admin_level~"^(4|7|8)$"]->.bN;
 *   foreach.bN(convert x ::id=id(),idx="N",al=t["admin_level"],name=t["name"];out;);
 */
export function parseAreaQuery(query: string): AreaQuery | null {
  if (!query.includes('is_in(')) return null;
  const stmts = splitTop(query).filter((s) => !s.startsWith('['));
  const points: AreaQuery['points'] = [];
  const pending = new Map<string, { lat: number; lon: number }>();
  const levelsOf = new Map<string, Set<number>>();
  for (const s of stmts) {
    let m = /^is_in\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)->\.(\w+)$/.exec(s);
    if (m) {
      pending.set(m[3]!, { lat: Number(m[1]), lon: Number(m[2]) });
      continue;
    }
    m = /^area\.(\w+)\[boundary=administrative\]\[admin_level~"([^"]*)"\]->\.(\w+)$/.exec(s);
    if (m) {
      if (!pending.has(m[1]!)) throw new QlError('area 引用了不存在的 is_in 集合');
      const re = new RegExp(m[2]!);
      const levels = new Set<number>();
      for (let lv = 1; lv <= 12; lv++) if (re.test(String(lv))) levels.add(lv);
      levelsOf.set(m[3]!, levels);
      pending.set(m[3]!, pending.get(m[1]!)!);
      continue;
    }
    m = /^foreach\.(\w+)\(convert x ::id=id\(\),idx="(\d+)",al=t\["admin_level"\],name=t\["name"\];out;\)$/.exec(s);
    if (m) {
      const pt = pending.get(m[1]!);
      const levels = levelsOf.get(m[1]!);
      if (!pt || !levels) throw new QlError('foreach 引用了不存在的集合');
      points.push({ idx: Number(m[2]), ...pt, levels });
      continue;
    }
    throw new QlError(`看不懂的行政區查詢敘述：${s.slice(0, 60)}`);
  }
  return { points };
}
