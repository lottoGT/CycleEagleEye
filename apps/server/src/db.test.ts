import { describe, expect, it } from 'vitest';
import { migrate, openDb } from './db.js';

describe('db', () => {
  it('applies a named migration only once', () => {
    const db = openDb(':memory:');
    migrate(db, 'demo/001', 'CREATE TABLE demo (id INTEGER PRIMARY KEY)');
    // 第二次同名：若再執行會因為資料表已存在而丟錯
    migrate(db, 'demo/001', 'CREATE TABLE demo (id INTEGER PRIMARY KEY)');
    expect(db.prepare('SELECT COUNT(*) AS n FROM _migrations').get()).toEqual({ n: 1 });
  });

  it('rolls back a failing migration so it can be retried', () => {
    const db = openDb(':memory:');
    expect(() => migrate(db, 'bad/001', 'CREATE TABLE ok (id INTEGER); NOT SQL;')).toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM _migrations').get()).toEqual({ n: 0 });
    migrate(db, 'bad/001', 'CREATE TABLE ok (id INTEGER)');
  });
});
