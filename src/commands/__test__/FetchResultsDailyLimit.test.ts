/**
 * fetch-results の、実行をまたぐ間隔と1日の上限のテスト（ネットワークには出ず、実際には待たない）
 */

import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FetchResults } from '@/commands/FetchResults';
import { failed, fakeSite, june, virtualClock, WEEKDAY } from '@/test/helpers/fakeResultSite';
import type { FetchResult } from '@/utils/JRAFetcher';
import type { ResultTransport } from '@/utils/PoliteSession';

const HOUR = 60 * 60 * 1000;

describe('FetchResults（実行をまたぐ決まり）', () => {
  let saveDir: string;
  let logs: string[];
  let clock: ReturnType<typeof virtualClock>;
  let start: number;
  /** 送った時刻 */
  let sentAt: number[];

  beforeEach(() => {
    saveDir = join(mkdtempSync(join(tmpdir(), 'fetch-daily-')), 'results');
    clock = virtualClock();
    start = Date.parse(WEEKDAY);
    sentAt = [];
    logs = [];
    const record = (...args: unknown[]) => { logs.push(args.join(' ')); };
    spyOn(console, 'log').mockImplementation(record);
    spyOn(console, 'error').mockImplementation(record);
    process.exitCode = 0;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(join(saveDir, '..'), { recursive: true, force: true });
    process.exitCode = 0;
  });

  const now = (): Date => new Date(start + clock.elapsed());
  const output = (): string => logs.join('\n');
  const logFile = (): string => join(saveDir, '.fetch-log.json');
  const loggedCount = (): number => JSON.parse(readFileSync(logFile(), 'utf-8')).count;

  /** 毎回新しい FetchResults を作り、別の実行にする */
  async function run(site = fakeSite(), limit?: string) {
    const transport: ResultTransport = request => {
      sentAt.push(now().getTime());
      return site.transport(request);
    };
    await new FetchResults({ transport, now, sleep: clock.sleep, saveDir }).execute('2026-06', limit);
    return site;
  }

  function writeLog(content: string): void {
    mkdirSync(saveDir, { recursive: true });
    writeFileSync(logFile(), content);
  }

  const gaps = (): number[] => sentAt.slice(1).map((at, i) => at - (sentAt[i] ?? 0));

  it('前の実行の直後でも10秒以上あける', async () => {
    await run(fakeSite(), '2');
    await run(fakeSite(), '2');

    expect(sentAt).toHaveLength(4);
    expect(gaps()).toEqual([10_000, 10_000, 10_000]);
  });

  it('30件送った日は、次の実行で1件も送らず正常に終える', async () => {
    await run(fakeSite({ dates: june(40) }));
    expect(output()).toContain('今日の合計: 30件 / 今日の残り: 0件');
    logs = [];

    const site = await run(fakeSite({ dates: june(40) }));

    expect(site.requests).toHaveLength(0);
    expect(output()).toContain('続きは明日以降に');
    expect(process.exitCode).toBe(0);
  });

  it('--limit は1日の残りより大きくならない', async () => {
    await run(fakeSite({ dates: june(40) }), '25');

    const site = await run(fakeSite({ dates: june(40) }), '20');

    expect(site.requests).toHaveLength(5);
    expect(output()).toContain('続きは明日以降に');
    expect(process.exitCode).toBe(0);
  });

  it('日本時間で日付が変われば0件に戻る', async () => {
    // UTC では同じ日のまま、日本時間だけ日付が変わる
    start = Date.parse('2026-12-23T23:00:00+09:00');
    await run(fakeSite({ dates: june(40) }));
    start = Date.parse('2026-12-24T00:00:00+09:00');

    const site = await run(fakeSite({ dates: june(40) }), '3');

    expect(site.requests).toHaveLength(3);
    expect(output()).toContain('今日の合計: 3件 / 今日の残り: 27件');
  });

  it.each([
    ['失敗の応答', (): FetchResult => failed(500)],
    ['拒否の応答', (): FetchResult => failed(429)],
    ['取得関数の例外', (): FetchResult => { throw new Error('boom'); }]
  ])('%sも数える', async (_, response) => {
    await run(fakeSite({ resultAt: { n: 1, response } }));

    expect(loggedCount()).toBe(4);
    expect(output()).toContain('今日の合計: 4件');
  });

  it('送る前に記録し、受け取り終えた時刻から間隔を数える', async () => {
    const counts: number[] = [];
    const site = fakeSite();
    const slow: ResultTransport = async request => {
      counts.push(loggedCount());
      sentAt.push(now().getTime());
      await clock.sleep(30_000);
      return site.transport(request);
    };

    await new FetchResults({ transport: slow, now, sleep: clock.sleep, saveDir }).execute('2026-06', '2');
    await run(fakeSite(), '1');

    expect(counts).toEqual([1, 2]);
    expect(gaps()).toEqual([40_000, 40_000]);
  });

  it.each([
    '', '{', 'null', '[]', '{"count":0}',
    '{"date":"20261223","count":-1,"lastAt":0,"intervalSeconds":10}',
    '{"date":"20261223","count":"3","lastAt":0,"intervalSeconds":10}'
  ])('記録が壊れていれば（%j）送らず、場所を示す', async content => {
    writeLog(content);

    const site = await run();

    expect(site.requests).toHaveLength(0);
    expect(output()).toContain(logFile());
    expect(process.exitCode).toBe(1);
  });

  it('記録の時刻が未来すぎれば、待たずに送らないで終える', async () => {
    writeLog(JSON.stringify({ date: '20261223', count: 1, lastAt: start + HOUR, intervalSeconds: 10 }));

    const site = await run();

    expect(site.requests).toHaveLength(0);
    expect(clock.elapsed()).toBe(0);
    expect(output()).toContain(logFile());
    expect(process.exitCode).toBe(1);
  });

  it('時計が前の日に戻っても、件数を0に戻さない', async () => {
    writeLog(JSON.stringify({ date: '20261224', count: 30, lastAt: 0, intervalSeconds: 10 }));

    const site = await run();

    expect(site.requests).toHaveLength(0);
  });

  it('同時に2つ動かしても、送信の間隔は10秒以上で、合計は30件まで', async () => {
    await Promise.all([run(fakeSite({ dates: june(40) })), run(fakeSite({ dates: june(40) }))]);

    expect(sentAt).toHaveLength(30);
    expect(Math.min(...gaps())).toBeGreaterThanOrEqual(10_000);
    expect(existsSync(logFile())).toBe(true);
  });
});
