/**
 * 送る直前の記録（FetchLog.recordSending）のテスト
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FetchLog } from '@/utils/FetchLog';

const LAST_AT = Date.parse('2026-12-23T23:59:50+09:00');

describe('FetchLog.recordSending', () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fetch-log-'));
    path = join(dir, 'log.json');
    writeFileSync(path, JSON.stringify({ date: '20261223', count: 7, lastAt: LAST_AT, intervalSeconds: 10 }));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['予定より遅れて同じ日に送る', '2026-12-23T23:59:55+09:00', '20261223', 7, LAST_AT + 5_000],
    ['日付をまたいで送る', '2026-12-24T00:10:00+09:00', '20261224', 1, Date.parse('2026-12-24T00:10:00+09:00')],
    ['時計が前の日に戻っている', '2026-12-22T12:00:00+09:00', '20261223', 7, LAST_AT]
  ])('%sときの記録', (_, sentAt, date, count, lastAt) => {
    new FetchLog(path).recordSending(new Date(sentAt));

    expect(JSON.parse(readFileSync(path, 'utf-8'))).toEqual({ date, count, lastAt, intervalSeconds: 10 });
  });
});
