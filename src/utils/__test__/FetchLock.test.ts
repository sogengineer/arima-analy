/**
 * FetchLock のテスト。別の OS プロセスは本物を起こす（通信はしない）
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FetchHalt } from '@/utils/FetchHalt';
import { FetchLock } from '@/utils/FetchLock';

const HOLDER = join(import.meta.dir, '../../test/helpers/holdFetchLock.ts');

describe('FetchLock', () => {
  let dir: string;
  let path: string;
  let children: Bun.Subprocess[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fetch-lock-'));
    path = join(dir, 'results.lock.sqlite');
    children = [];
  });

  afterEach(async () => {
    for (const child of children) child.kill('SIGKILL');
    await Promise.all(children.map(child => child.exited));
    rmSync(dir, { recursive: true, force: true });
  });

  /** @returns 子が取れたと知らせるか、終了するまで待った結果 */
  async function spawnHolder() {
    const child = Bun.spawn([process.execPath, HOLDER, path], { stdout: 'pipe', stderr: 'pipe' });
    children.push(child);
    const { value } = await child.stdout.getReader().read();
    return { child, locked: new TextDecoder().decode(value).includes('locked') };
  }

  it('別のプロセスが持っている間は取れない', async () => {
    expect((await spawnHolder()).locked).toBe(true);

    expect(() => FetchLock.acquire(path)).toThrow('別の fetch-results が動いている');
  });

  it('持っているプロセスが落ちれば、すぐ取れる', async () => {
    const { child } = await spawnHolder();
    child.kill('SIGKILL');
    await child.exited;

    expect(() => FetchLock.acquire(path).release()).not.toThrow();
  });

  it('同じプロセスで取り損ねても、持っている側のロックは外れない', async () => {
    const lock = FetchLock.acquire(path);
    expect(() => FetchLock.acquire(path)).toThrow(FetchHalt);

    expect((await spawnHolder()).locked).toBe(false);
    lock.release();
    expect((await spawnHolder()).locked).toBe(true);
  });

  it('ロックを作れなければ、場所を示して中止する', () => {
    // ディレクトリはデータベースとして開けない
    expect(() => FetchLock.acquire(dir)).toThrow(`ロックを作れず、同時に動いていないことを確かめられないため取得しません: ${dir}`);
  });
});
