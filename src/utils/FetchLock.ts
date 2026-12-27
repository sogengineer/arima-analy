/**
 * fetch-results を同時に1つだけ動かすためのロック
 *
 * @remarks
 * SQLite の排他ロックは、落ちた場合も OS が外す。存在で判定するロックファイルと違い、
 * 古いロックが残って動けなくなることが無い。
 * DatabaseConnection は開くだけで分析用のスキーマを作るので流用しない。
 */

import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { FetchHalt } from './FetchHalt';

export class FetchLock {
  private constructor(private readonly database: Database) {}

  /** 空くのを待たない。@throws FetchHalt 別の実行が持っている・ロックを作れない */
  static acquire(path: string): FetchLock {
    let database: Database | undefined;
    try {
      mkdirSync(dirname(path), { recursive: true });
      database = new Database(path);
      database.run('BEGIN EXCLUSIVE');
      return new FetchLock(database);
    } catch (error) {
      database?.close();
      if (error instanceof Error && 'code' in error && error.code === 'SQLITE_BUSY') {
        throw new FetchHalt('別の fetch-results が動いているため取得しません。終わってから実行してください');
      }
      throw new FetchHalt(`ロックを作れず、同時に動いていないことを確かめられないため取得しません: ${path}`);
    }
  }

  release(): void {
    this.database.close();
  }
}
