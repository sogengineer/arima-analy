/**
 * fetch-results の、同時の実行・PC の休止・途中で落ちる場合のテスト（ネットワークには出ず、実際には待たない）
 */

import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FetchResults } from '@/commands/FetchResults';
import { failed, fakeSite, june, type Suspension, virtualClock, WEEKDAY } from '@/test/helpers/fakeResultSite';
import type { ResultTransport } from '@/utils/PoliteSession';
import { toJapanTime } from '@/utils/japanTime';

interface Sent {
  at: number;
  /** 応答を受け取った時刻。受け取る前に落ちたものは送った時刻のまま */
  doneAt: number;
}

interface World {
  start?: string;
  suspensions?: Suspension[];
  responseMs?: number;
}

/** 1つのサイト・時計・保存先を、何回もの実行で共有する */
function world({ start = WEEKDAY, suspensions = [], responseMs = 0 }: World = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fetch-concurrency-'));
  const saveDir = join(root, 'results');
  const logFile = join(saveDir, '.fetch-log.json');
  const clock = virtualClock(suspensions);
  const startAt = Date.parse(start);
  const now = (): Date => new Date(startAt + clock.elapsed());
  const site = fakeSite({ dates: june(40) });
  const sent: Sent[] = [];

  const transport: ResultTransport = async request => {
    const entry = { at: now().getTime(), doneAt: now().getTime() };
    sent.push(entry);
    if (responseMs > 0) await clock.sleep(responseMs);
    entry.doneAt = now().getTime();
    return site.transport(request);
  };
  const run = (limit?: string, deps: { transport?: ResultTransport; sleep?: (ms: number) => Promise<void> } = {}) =>
    new FetchResults({ transport, sleep: clock.sleep, ...deps, now, saveDir }).execute('2026-06', limit);

  return {
    clock, sent, transport, run, logFile,
    remove: () => rmSync(root, { recursive: true, force: true })
  };
}

/** 直前の応答から次の送信まで */
const gaps = (sent: Sent[]): number[] => sent.slice(1).map((s, i) => s.at - (sent[i]?.doneAt ?? 0));

function countByDay(sent: Sent[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { at } of sent) {
    const { date } = toJapanTime(new Date(at));
    counts.set(date, (counts.get(date) ?? 0) + 1);
  }
  return counts;
}

describe('FetchResults（同時の実行と中断）', () => {
  let logs: string[];
  let worlds: ReturnType<typeof world>[];

  beforeEach(() => {
    logs = [];
    worlds = [];
    const record = (...args: unknown[]) => { logs.push(args.join(' ')); };
    spyOn(console, 'log').mockImplementation(record);
    spyOn(console, 'error').mockImplementation(record);
    process.exitCode = 0;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const w of worlds) w.remove();
    process.exitCode = 0;
  });

  function open(options?: World) {
    const w = world(options);
    worlds.push(w);
    return w;
  }

  it('動いている間の2つ目は、1件も送らず記録も変えずに失敗で終える', async () => {
    const w = open();
    const second = fakeSite();
    const records: string[] = [];
    let exitCode: typeof process.exitCode;

    await w.run('1', {
      transport: async request => {
        records.push(readFileSync(w.logFile, 'utf-8'));
        await w.run('1', { transport: second.transport });
        records.push(readFileSync(w.logFile, 'utf-8'));
        exitCode = process.exitCode;
        return w.transport(request);
      }
    });

    expect(second.requests).toHaveLength(0);
    expect(records[1]).toBe(records[0] ?? '');
    expect(exitCode).toBe(1);
    expect(logs.join('\n')).toContain('別の fetch-results が動いているため取得しません');
  });

  it.each<[string, ResultTransport | undefined]>([
    ['正常に終わった', undefined],
    ['拒否の応答で止まった', async () => failed(429)],
    ['取得関数の例外で止まった', async () => { throw new Error('boom'); }]
  ])('%s後は、次の実行が送れる', async (_, transport) => {
    const w = open();
    await w.run('1', transport && { transport });
    const before = w.sent.length;

    await w.run('1');

    expect(w.sent).toHaveLength(before + 1);
  });

  it('例外がコマンドの外まで出ても、次の実行が送れる', async () => {
    const w = open();
    spyOn(console, 'log').mockImplementation(() => { throw new Error('出力できない'); });
    await expect(w.run('1')).rejects.toThrow('出力できない');
    spyOn(console, 'log').mockImplementation(() => {});

    await w.run('1');

    expect(w.sent).toHaveLength(2);
  });

  it('2つ動かして PC が休止から戻っても、10秒以上あけて送る', async () => {
    const w = open({ suspensions: [{ from: 5_000, until: 600_000 }] });

    await Promise.all([w.run('3'), w.run('3')]);

    expect(Math.min(...gaps(w.sent))).toBeGreaterThanOrEqual(10_000);
  });

  it('2つ動かして応答が10秒より遅くても、リクエストは重ならない', async () => {
    const w = open({ responseMs: 15_000 });

    await Promise.all([w.run('3'), w.run('3')]);

    expect(Math.min(...gaps(w.sent))).toBeGreaterThanOrEqual(10_000);
  });

  it('送信待ちの間に日付をまたいで休止しても、送った日は30件まで', async () => {
    const w = open({ start: '2026-12-23T23:59:45+09:00', suspensions: [{ from: 5_000, until: 60_000 }] });

    await w.run();
    await w.run();

    expect(countByDay(w.sent)).toEqual(new Map([['20261223', 1], ['20261224', 30]]));
  });

  it('休止明けの送信直後に落ちて実行し直しても、10秒以上あける', async () => {
    const w = open({ suspensions: [{ from: 5_000, until: 600_000 }] });
    let atCrash = '';
    await w.run(undefined, {
      transport: request => {
        if (w.sent.length === 0) return w.transport(request);
        atCrash = readFileSync(w.logFile, 'utf-8');
        w.sent.push({ at: Date.parse(WEEKDAY) + w.clock.elapsed(), doneAt: Date.parse(WEEKDAY) + w.clock.elapsed() });
        throw new Error('ここで落ちる');
      }
    });
    // 落ちた実行は、応答を受け取った記録を残せない
    writeFileSync(w.logFile, atCrash);

    await w.run('1');

    expect(w.sent).toHaveLength(3);
    expect(Math.min(...gaps(w.sent))).toBeGreaterThanOrEqual(10_000);
  });
});

/** シードから同じ並びを作る擬似乱数（Park-Miller） */
function randomFrom(seed: number) {
  let state = seed;
  return (max: number): number => {
    state = (state * 48_271) % 2_147_483_647;
    return Math.floor((state / 2_147_483_647) * (max + 1));
  };
}

/** 落ちる場所。送信待ちの間か、送った直後 */
interface Crash {
  during: 'wait' | 'send';
  /** 何回目で落ちるか（0始まり） */
  nth: number;
}

async function runUntilCrash(w: ReturnType<typeof world>, limit: string, { during, nth }: Crash): Promise<void> {
  let calls = 0;
  let atCrash: string | null = null;
  const die = (): never => {
    atCrash = readFileSync(w.logFile, 'utf-8');
    throw new Error('crash');
  };
  await w.run(limit, during === 'wait'
    ? { sleep: async ms => { await w.clock.sleep(ms); if (calls++ === nth) die(); } }
    : {
      transport: async request => {
        if (calls++ !== nth) return w.transport(request);
        const sentBefore = w.sent.length;
        await w.transport(request);
        // 応答は受け取れなかったことにする
        const last = w.sent[sentBefore];
        if (last) last.doneAt = last.at;
        return die();
      }
    });
  // 落ちた後に書かれた分は、無かったことにする
  if (atCrash !== null) writeFileSync(w.logFile, atCrash);
}

/** @returns 決まりを破った内容。守れていれば空 */
async function playScenario(seed: number): Promise<string[]> {
  const random = randomFrom(seed);
  const nearMidnight = random(1) === 0;
  const suspensions: Suspension[] = [];
  let from = 0;
  for (let i = random(2); i > 0; i--) {
    from += random(60_000);
    const until = from + 1 + random(random(3) === 0 ? 3_600_000 : 60_000);
    suspensions.push({ from, until });
    from = until;
  }
  const w = world({
    start: nearMidnight ? `2026-12-23T23:59:${String(random(59)).padStart(2, '0')}+09:00` : WEEKDAY,
    suspensions,
    responseMs: random(2) === 0 ? random(30_000) : 0
  });
  try {
    // たまに上限いっぱいまで取り、翌日の件数も確かめる
    const limit = (): string => String(random(19) === 0 ? 30 : 1 + random(4));
    const start = async (delay: number, crash: Crash | null): Promise<void> => {
      if (delay > 0) await w.clock.sleep(delay);
      const max = limit();
      await (crash ? runUntilCrash(w, max, crash) : w.run(max));
    };
    const crash = (): Crash | null =>
      random(2) === 0 ? { during: random(1) === 0 ? 'wait' : 'send', nth: random(3) } : null;

    await Promise.all([start(0, crash()), start(random(40_000), null)]);
    await start(random(1) * random(20_000), crash());
    await start(random(1) * random(20_000), null);

    const short = gaps(w.sent).filter(gap => gap < 10_000).map(gap => `seed ${seed}: 間隔 ${gap}ms`);
    const over = [...countByDay(w.sent)].filter(([, count]) => count > 30)
      .map(([date, count]) => `seed ${seed}: ${date} に ${count}件`);
    return [...short, ...over];
  } finally {
    w.remove();
  }
}

describe('FetchResults（ランダムな組み合わせ）', () => {
  beforeEach(() => {
    spyOn(console, 'log').mockImplementation(() => {});
    spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.exitCode = 0;
  });

  it('遅い応答・休止・開始のずれ・中断が重なっても、10秒以上あけて1日30件まで', async () => {
    const violations: string[] = [];
    for (let seed = 1; seed <= 400; seed++) violations.push(...await playScenario(seed));

    expect(violations).toEqual([]);
  }, 30_000);
});
