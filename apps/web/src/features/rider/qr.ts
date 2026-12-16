/**
 * 極簡 QR code 產生器：byte 模式、錯誤更正等級 M、版本 1–15（最多約 410 bytes）。
 * 只為了在引導頁顯示 Traccar 的設定網址 QR，不想為此多加一個相依套件。
 * 演算法依 QR Code Model 2 規格（ISO/IEC 18004）；表格與流程對照 Project Nayuki 的公開實作。
 */

const MAX_VERSION = 15;
// 錯誤更正等級 M，索引 = 版本
const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24];
const NUM_BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];

function rawDataModules(v: number): number {
  let n = (16 * v + 128) * v + 64;
  if (v >= 2) {
    const a = Math.floor(v / 7) + 2;
    n -= (25 * a - 10) * a - 55;
    if (v >= 7) n -= 36;
  }
  return n;
}
const dataCodewords = (v: number) =>
  Math.floor(rawDataModules(v) / 8) - ECC_PER_BLOCK[v]! * NUM_BLOCKS[v]!;

function alignPositions(v: number): number[] {
  if (v === 1) return [];
  const n = Math.floor(v / 7) + 2;
  const step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;
  const out = [6];
  for (let pos = v * 4 + 17 - 7; out.length < n; pos -= step) out.splice(1, 0, pos);
  return out;
}

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function rsDivisor(degree: number): number[] {
  const r = new Array<number>(degree).fill(0);
  r[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      r[j] = gfMul(r[j]!, root);
      if (j + 1 < degree) r[j]! ^= r[j + 1]!;
    }
    root = gfMul(root, 2);
  }
  return r;
}

function rsRemainder(data: number[], divisor: number[]): number[] {
  const r = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ r.shift()!;
    r.push(0);
    divisor.forEach((c, i) => (r[i]! ^= gfMul(c, factor)));
  }
  return r;
}

function bitsOf(value: number, length: number, out: number[]) {
  for (let i = length - 1; i >= 0; i--) out.push((value >>> i) & 1);
}

function encodeData(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  bitsOf(0b0100, 4, bits);
  bitsOf(bytes.length, version >= 10 ? 16 : 8, bits);
  for (const b of bytes) bitsOf(b, 8, bits);
  const capacityBits = dataCodewords(version) * 8;
  bitsOf(0, Math.min(4, capacityBits - bits.length), bits);
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) bitsOf(pad, 8, bits);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  return out;
}

function interleave(data: number[], version: number): number[] {
  const blocks = NUM_BLOCKS[version]!;
  const eccLen = ECC_PER_BLOCK[version]!;
  const rawCodewords = Math.floor(rawDataModules(version) / 8);
  const shortBlocks = blocks - (rawCodewords % blocks);
  const shortLen = Math.floor(rawCodewords / blocks) - eccLen;
  const divisor = rsDivisor(eccLen);
  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  for (let i = 0, k = 0; i < blocks; i++) {
    const len = shortLen + (i < shortBlocks ? 0 : 1);
    const d = data.slice(k, k + len);
    k += len;
    dataBlocks.push(d);
    eccBlocks.push(rsRemainder(d, divisor));
  }
  const out: number[] = [];
  for (let i = 0; i <= shortLen; i++) {
    dataBlocks.forEach((d, j) => {
      if (i !== shortLen || j >= shortBlocks) out.push(d[i]!);
    });
  }
  for (let i = 0; i < eccLen; i++) eccBlocks.forEach((e) => out.push(e[i]!));
  return out;
}

class Grid {
  readonly size: number;
  readonly cells: boolean[][];
  readonly fixed: boolean[][];
  readonly version: number;
  constructor(version: number) {
    this.version = version;
    this.size = version * 4 + 17;
    this.cells = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.fixed = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.drawFunctionPatterns();
  }
  private set(x: number, y: number, dark: boolean) {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    this.cells[y]![x] = dark;
    this.fixed[y]![x] = true;
  }
  private finder(cx: number, cy: number) {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        this.set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
  }
  private align(cx: number, cy: number) {
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) this.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  private drawFunctionPatterns() {
    const n = this.size;
    for (let i = 0; i < n; i++) {
      this.set(6, i, i % 2 === 0);
      this.set(i, 6, i % 2 === 0);
    }
    this.finder(3, 3);
    this.finder(n - 4, 3);
    this.finder(3, n - 4);
    const pos = alignPositions(this.version);
    pos.forEach((x, i) =>
      pos.forEach((y, j) => {
        const corner = (i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0);
        if (!corner) this.align(x, y);
      }),
    );
    this.drawFormat(0);
    this.drawVersion();
  }
  drawFormat(mask: number) {
    const n = this.size;
    // 錯誤更正等級 M 的格式位元是 00
    let rem = mask;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((mask << 10) | rem) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i++) this.set(8, i, bit(i));
    this.set(8, 7, bit(6));
    this.set(8, 8, bit(7));
    this.set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) this.set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.set(8, n - 15 + i, bit(i));
    this.set(8, n - 8, true);
  }
  private drawVersion() {
    if (this.version < 7) return;
    let rem = this.version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (this.version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.set(a, b, dark);
      this.set(b, a, dark);
    }
  }
  placeData(codewords: number[]) {
    const n = this.size;
    let i = 0;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert++)
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? n - 1 - vert : vert;
          if (!this.fixed[y]![x] && i < codewords.length * 8) {
            this.cells[y]![x] = ((codewords[i >>> 3]! >>> (7 - (i & 7))) & 1) !== 0;
            i++;
          }
        }
    }
  }
  applyMask(mask: number) {
    const f = [
      (x: number, y: number) => (x + y) % 2 === 0,
      (_x: number, y: number) => y % 2 === 0,
      (x: number) => x % 3 === 0,
      (x: number, y: number) => (x + y) % 3 === 0,
      (x: number, y: number) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
      (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
      (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
      (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
    ][mask]!;
    for (let y = 0; y < this.size; y++)
      for (let x = 0; x < this.size; x++) if (!this.fixed[y]![x] && f(x, y)) this.cells[y]![x] = !this.cells[y]![x];
  }
  penalty(): number {
    const n = this.size;
    let score = 0;
    const lineScore = (get: (i: number) => boolean) => {
      let run = 1;
      let s = 0;
      for (let i = 1; i < n; i++) {
        if (get(i) === get(i - 1)) {
          run++;
          if (run === 5) s += 3;
          else if (run > 5) s++;
        } else run = 1;
      }
      // 類似 1:1:3:1:1 的圖樣
      const bitsStr = Array.from({ length: n }, (_, i) => (get(i) ? '1' : '0')).join('');
      for (const re of [/10111010000/g, /00001011101/g]) s += 40 * (bitsStr.match(re)?.length ?? 0);
      return s;
    };
    for (let y = 0; y < n; y++) score += lineScore((i) => this.cells[y]![i]!);
    for (let x = 0; x < n; x++) score += lineScore((i) => this.cells[i]![x]!);
    let dark = 0;
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        if (this.cells[y]![x]) dark++;
        if (x + 1 < n && y + 1 < n) {
          const c = this.cells[y]![x];
          if (c === this.cells[y]![x + 1] && c === this.cells[y + 1]![x] && c === this.cells[y + 1]![x + 1]) score += 3;
        }
      }
    const total = n * n;
    score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return score;
  }
}

/** 回傳 QR 的黑白格（true = 黑），不含安靜區。內容太長（超過版本 15）時丟錯 */
export function qrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  const capacity = (v: number) => Math.floor((dataCodewords(v) * 8 - 4 - (v >= 10 ? 16 : 8)) / 8);
  while (version <= MAX_VERSION && bytes.length > capacity(version)) version++;
  if (version > MAX_VERSION) throw new Error('QR 內容太長');
  const codewords = interleave(encodeData(bytes, version), version);

  let best: Grid | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const g = new Grid(version);
    g.placeData(codewords);
    g.applyMask(mask);
    g.drawFormat(mask);
    const s = g.penalty();
    if (s < bestScore) {
      best = g;
      bestScore = s;
    }
  }
  return best!.cells;
}
