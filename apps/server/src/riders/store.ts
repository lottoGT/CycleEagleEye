import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_RIDER_WEIGHT_KG,
  LETTER_AVATAR_ID,
  getAvatar,
  riderColorForIndex,
  type HostRider,
  type Rider,
  type UpdateRiderSettingsRequest,
} from '@cgel/shared';
import { migrate } from '../db.js';
import type { Clock } from '../events/store.js';
import { normalizeRiderName } from './password.js';

export class RiderNameTakenError extends Error {
  readonly code = 'name_taken' as const;
  constructor() {
    super('rider name already taken');
  }
}

export class EventFullError extends Error {
  readonly code = 'event_full' as const;
  constructor(readonly maxRiders: number) {
    super(`event full (max ${maxRiders})`);
  }
}

/** 依賴 events/001_init（外鍵），EventStore 必須先建立 */
const SCHEMA = `
CREATE TABLE riders (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  join_index INTEGER NOT NULL,
  name TEXT NOT NULL,
  avatar_id TEXT NOT NULL,
  color TEXT NOT NULL,
  weight_kg REAL NOT NULL,
  ftp_w REAL NOT NULL,
  share_metrics INTEGER NOT NULL,
  pairing_code TEXT NOT NULL UNIQUE,
  simulated INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  UNIQUE (event_id, join_index)
);
CREATE TABLE rider_tokens (
  token_hash TEXT PRIMARY KEY,
  rider_id TEXT NOT NULL REFERENCES riders(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE INDEX riders_event ON riders(event_id, join_index);
`;

const MIGRATION_002 = `
ALTER TABLE riders ADD COLUMN height_cm REAL;
ALTER TABLE riders ADD COLUMN share_hr INTEGER NOT NULL DEFAULT 1;
ALTER TABLE riders ADD COLUMN share_power INTEGER NOT NULL DEFAULT 1;
UPDATE riders SET share_hr = share_metrics, share_power = share_metrics;
`;

const MIGRATION_003 = `
ALTER TABLE riders ADD COLUMN tracker_id TEXT;
CREATE UNIQUE INDEX riders_tracker_id ON riders(tracker_id) WHERE tracker_id IS NOT NULL;
`;

const MIGRATION_004 = `
ALTER TABLE riders ADD COLUMN recovery_password_hash TEXT;
`;

const MIGRATION_005 = `
ALTER TABLE riders ADD COLUMN finished_at INTEGER;
`;

interface RiderRow {
  tracker_id: string | null;
  recovery_password_hash: string | null;
  finished_at: number | null;
  id: string;
  event_id: string;
  join_index: number;
  name: string;
  avatar_id: string;
  color: string;
  height_cm: number | null;
  weight_kg: number;
  ftp_w: number;
  share_metrics: number;
  share_hr: number;
  share_power: number;
  pairing_code: string;
  simulated: number;
  joined_at: number;
}

export interface NewRider {
  eventId: string;
  name: string;
  avatarId?: string;
  heightCm?: number | null;
  weightKg?: number;
  ftpW?: number;
  simulated?: boolean;
  shareHeartRate?: boolean;
  sharePower?: boolean;
  /** 舊版欄位：只有在上面兩個都沒給時才用，兩者都等於它 */
  shareMetrics?: boolean;
  /** 已雜湊的取回密碼（scrypt）；絕不存明文 */
  recoveryPasswordHash?: string | null;
}

export type RiderSettingsPatch = Omit<Partial<UpdateRiderSettingsRequest>, 'recoveryPassword'> & {
  recoveryPasswordHash?: string;
};

export interface RecoveryCandidate {
  rider: Rider;
  pairingCode: string;
  recoveryPasswordHash: string | null;
}

/** riderToken 只存 SHA-256；原值只在發出當下回給裝置一次 */
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function toRider(row: RiderRow): Rider {
  const shareHeartRate = row.share_hr === 1;
  const sharePower = row.share_power === 1;
  return {
    id: row.id,
    eventId: row.event_id,
    name: row.name,
    avatarId: row.avatar_id,
    color: row.color,
    heightCm: row.height_cm,
    weightKg: row.weight_kg,
    ftpW: row.ftp_w,
    shareHeartRate,
    sharePower,
    shareMetrics: shareHeartRate && sharePower,
    joinedAt: row.joined_at,
    finishedAt: row.finished_at ?? null,
  };
}

export class RiderStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly clock: Clock,
  ) {
    migrate(db, 'riders/001_init', SCHEMA);
    migrate(db, 'riders/002_profile_and_privacy', MIGRATION_002);
    migrate(db, 'riders/003_tracker_id', MIGRATION_003);
    migrate(db, 'riders/004_recovery_password', MIGRATION_004);
    migrate(db, 'riders/005_finished_at', MIGRATION_005);
  }

  /** 同一活動是否有其他車手已使用同名（前後空白去掉、不分大小寫） */
  isNameTaken(eventId: string, name: string, excludeRiderId?: string): boolean {
    const target = normalizeRiderName(name);
    const rows = this.db
      .prepare('SELECT id, name FROM riders WHERE event_id = ?')
      .all(eventId) as unknown as { id: string; name: string }[];
    return rows.some((r) => r.id !== excludeRiderId && normalizeRiderName(r.name) === target);
  }

  /**
   * 配對碼是 6 位數字。Karoo 配對時只送配對碼不送活動，所以在整個資料庫內唯一
   * （自然也滿足「活動內唯一」）。
   */
  private newPairingCode(): string {
    const exists = this.db.prepare('SELECT 1 FROM riders WHERE pairing_code = ?');
    for (let i = 0; i < 100; i++) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      if (!exists.get(code)) return code;
    }
    throw new Error('無法產生不重複的配對碼');
  }

  /** 加入活動；呼叫端負責驗證 avatarId 合法。 */
  create(input: NewRider): { rider: Rider; riderToken: string; pairingCode: string } {
    const avatarId = input.avatarId ?? LETTER_AVATAR_ID;
    const avatar = avatarId === LETTER_AVATAR_ID ? undefined : getAvatar(avatarId);
    const heightCm = input.heightCm ?? null;
    const weightKg = input.weightKg ?? avatar?.weightKg ?? DEFAULT_RIDER_WEIGHT_KG;
    const ftpW = input.ftpW ?? avatar?.defaultFtp ?? Math.round(weightKg * 3.5);
    const useLegacy =
      input.shareHeartRate === undefined &&
      input.sharePower === undefined &&
      input.shareMetrics !== undefined;
    const shareHeartRate = useLegacy ? Boolean(input.shareMetrics) : (input.shareHeartRate ?? true);
    const sharePower = useLegacy ? Boolean(input.shareMetrics) : (input.sharePower ?? true);
    const shareMetrics = shareHeartRate && sharePower;

    const name = input.name.trim();
    const id = randomUUID();
    const pairingCode = this.newPairingCode();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // 在同一個 SQLite 寫入交易內檢查人數上限與重名，防止併發加入超收
      if (!input.simulated) {
        const evRow = this.db
          .prepare('SELECT max_riders FROM events WHERE id = ?')
          .get(input.eventId) as { max_riders: number } | undefined;
        if (evRow) {
          const { count } = this.db
            .prepare('SELECT COUNT(*) AS count FROM riders WHERE event_id = ? AND simulated = 0')
            .get(input.eventId) as { count: number };
          if (count >= evRow.max_riders) {
            throw new EventFullError(evRow.max_riders);
          }
        }
        if (this.isNameTaken(input.eventId, name)) {
          throw new RiderNameTakenError();
        }
      }
      const { next } = this.db
        .prepare('SELECT COALESCE(MAX(join_index) + 1, 0) AS next FROM riders WHERE event_id = ?')
        .get(input.eventId) as { next: number };
      this.db
        .prepare(
          `INSERT INTO riders (id, event_id, join_index, name, avatar_id, color, height_cm, weight_kg, ftp_w,
             share_metrics, share_hr, share_power, pairing_code, simulated, joined_at, recovery_password_hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.eventId,
          next,
          name,
          avatarId,
          riderColorForIndex(next),
          heightCm,
          weightKg,
          ftpW,
          shareMetrics ? 1 : 0,
          shareHeartRate ? 1 : 0,
          sharePower ? 1 : 0,
          pairingCode,
          input.simulated ? 1 : 0,
          this.clock(),
          input.recoveryPasswordHash ?? null,
        );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    const riderToken = this.issueToken(id);
    return { rider: this.get(id) as Rider, riderToken, pairingCode };
  }

  /** Traccar Client 的裝置識別碼：第一次呼叫時產生（16 碼小寫英數），之後回同一個 */
  ensureTrackerId(riderId: string): string | null {
    const row = this.db.prepare('SELECT tracker_id FROM riders WHERE id = ?').get(riderId) as
      | { tracker_id: string | null }
      | undefined;
    if (!row) return null;
    if (row.tracker_id) return row.tracker_id;
    const id = randomBytes(10).toString('hex').slice(0, 16);
    // 只在還沒有時寫入，避免兩個同時進來的請求產生不同的 id
    this.db.prepare('UPDATE riders SET tracker_id = ? WHERE id = ? AND tracker_id IS NULL').run(id, riderId);
    const after = this.db.prepare('SELECT tracker_id FROM riders WHERE id = ?').get(riderId) as {
      tracker_id: string;
    };
    return after.tracker_id;
  }

  findByTrackerId(trackerId: string): Rider | null {
    const row = this.db.prepare('SELECT * FROM riders WHERE tracker_id = ?').get(trackerId) as
      | RiderRow
      | undefined;
    return row ? toRider(row) : null;
  }

  /** 發一個新的 riderToken（手機加入時一個、每次 Karoo 配對再一個，都同時有效） */
  issueToken(riderId: string): string {
    const token = randomBytes(32).toString('base64url');
    this.db
      .prepare('INSERT INTO rider_tokens (token_hash, rider_id, created_at) VALUES (?, ?, ?)')
      .run(hashToken(token), riderId, this.clock());
    return token;
  }

  get(id: string): Rider | null {
    const row = this.db.prepare('SELECT * FROM riders WHERE id = ?').get(id) as RiderRow | undefined;
    return row ? toRider(row) : null;
  }

  findByToken(token: string): Rider | null {
    const row = this.db
      .prepare('SELECT r.* FROM riders r JOIN rider_tokens t ON t.rider_id = r.id WHERE t.token_hash = ?')
      .get(hashToken(token)) as RiderRow | undefined;
    return row ? toRider(row) : null;
  }

  findByPairingCode(code: string): Rider | null {
    const row = this.db.prepare('SELECT * FROM riders WHERE pairing_code = ?').get(code) as
      | RiderRow
      | undefined;
    return row ? toRider(row) : null;
  }

  /** 每個活動已加入的車手人數；沒有車手的活動不會出現在 Map 裡 */
  countByEvent(): Map<string, number> {
    const rows = this.db
      .prepare('SELECT event_id, COUNT(*) AS n FROM riders GROUP BY event_id')
      .all() as unknown as { event_id: string; n: number }[];
    return new Map(rows.map((r) => [r.event_id, Number(r.n)]));
  }

  /** 該活動已加入的真人車手人數（不含模擬車手） */
  countForEvent(eventId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM riders WHERE event_id = ? AND simulated = 0')
      .get(eventId) as { n: number };
    return Number(row.n);
  }

  /** 依加入順序 */
  listByEvent(eventId: string): Rider[] {
    const rows = this.db
      .prepare('SELECT * FROM riders WHERE event_id = ? ORDER BY join_index')
      .all(eventId) as unknown as RiderRow[];
    return rows.map(toRider);
  }

  /** 主辦人後台用：多帶配對碼、是否有設取回密碼與是否為模擬車手 */
  listForHost(eventId: string): HostRider[] {
    const rows = this.db
      .prepare('SELECT * FROM riders WHERE event_id = ? ORDER BY join_index')
      .all(eventId) as unknown as RiderRow[];
    return rows.map((row) => ({
      ...toRider(row),
      pairingCode: row.pairing_code,
      hasRecoveryPassword: row.recovery_password_hash !== null,
      simulated: row.simulated === 1,
      trackerId: row.tracker_id,
    }));
  }

  /** 依活動與名字（前後空白去掉、不分大小寫）找出可比對取回密碼的車手 */
  findForRecovery(eventId: string, name: string): RecoveryCandidate[] {
    const target = normalizeRiderName(name);
    const rows = this.db
      .prepare('SELECT * FROM riders WHERE event_id = ? ORDER BY join_index')
      .all(eventId) as unknown as RiderRow[];
    return rows
      .filter((row) => normalizeRiderName(row.name) === target)
      .map((row) => ({
        rider: toRider(row),
        pairingCode: row.pairing_code,
        recoveryPasswordHash: row.recovery_password_hash,
      }));
  }

  listSimulated(eventId: string): Rider[] {
    const rows = this.db
      .prepare('SELECT * FROM riders WHERE event_id = ? AND simulated = 1 ORDER BY join_index')
      .all(eventId) as unknown as RiderRow[];
    return rows.map(toRider);
  }

  updateSettings(id: string, patch: RiderSettingsPatch): Rider | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT * FROM riders WHERE id = ?').get(id) as RiderRow | undefined;
      if (!row) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const current = toRider(row);
      let shareHeartRate = current.shareHeartRate;
      let sharePower = current.sharePower;
      if (patch.shareMetrics !== undefined) {
        shareHeartRate = patch.shareMetrics;
        sharePower = patch.shareMetrics;
      }
      if (patch.shareHeartRate !== undefined) shareHeartRate = patch.shareHeartRate;
      if (patch.sharePower !== undefined) sharePower = patch.sharePower;
      const shareMetrics = shareHeartRate && sharePower;
      const name = patch.name !== undefined ? patch.name.trim() : current.name;
      if (patch.name !== undefined && this.isNameTaken(current.eventId, name, id)) {
        throw new RiderNameTakenError();
      }
      const ftpW = patch.ftpW !== undefined ? patch.ftpW : current.ftpW;
      const heightCm = patch.heightCm !== undefined ? patch.heightCm : current.heightCm;
      const weightKg = patch.weightKg !== undefined ? patch.weightKg : current.weightKg;
      const recoveryPasswordHash =
        patch.recoveryPasswordHash !== undefined ? patch.recoveryPasswordHash : row.recovery_password_hash;
      this.db
        .prepare(
          `UPDATE riders
           SET name = ?, ftp_w = ?, height_cm = ?, weight_kg = ?, share_hr = ?, share_power = ?, share_metrics = ?,
               recovery_password_hash = ?
           WHERE id = ?`,
        )
        .run(
          name,
          ftpW,
          heightCm,
          weightKg,
          shareHeartRate ? 1 : 0,
          sharePower ? 1 : 0,
          shareMetrics ? 1 : 0,
          recoveryPasswordHash,
          id,
        );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return this.get(id);
  }

  finish(id: string): { rider: Rider; changed: boolean } | null {
    const row = this.db.prepare('SELECT * FROM riders WHERE id = ?').get(id) as RiderRow | undefined;
    if (!row) return null;
    if (row.finished_at !== null) return { rider: toRider(row), changed: false };
    this.db.prepare('UPDATE riders SET finished_at = ? WHERE id = ? AND finished_at IS NULL').run(this.clock(), id);
    return { rider: this.get(id) as Rider, changed: true };
  }

  unfinish(id: string): { rider: Rider; changed: boolean } | null {
    const row = this.db.prepare('SELECT * FROM riders WHERE id = ?').get(id) as RiderRow | undefined;
    if (!row) return null;
    if (row.finished_at === null) return { rider: toRider(row), changed: false };
    this.db.prepare('UPDATE riders SET finished_at = NULL WHERE id = ?').run(id);
    return { rider: this.get(id) as Rider, changed: true };
  }

  delete(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM riders WHERE id = ?').run(id).changes) > 0;
  }

  setShareMetrics(id: string, shareMetrics: boolean): Rider | null {
    return this.updateSettings(id, { shareMetrics });
  }

  deleteSimulated(eventId: string): string[] {
    const ids = this.listSimulated(eventId).map((r) => r.id);
    this.db.prepare('DELETE FROM riders WHERE event_id = ? AND simulated = 1').run(eventId);
    return ids;
  }
}
