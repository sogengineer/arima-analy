/**
 * fetch-results コマンドのテスト（取得関数を差し替え、ネットワークには出ない）
 */

import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FetchResults } from '@/commands/FetchResults';
import { failed, fakeSite, june, keyOf, ok, WEEKDAY } from '@/test/helpers/fakeResultSite';
import type { FetchResult } from '@/utils/JRAFetcher';

describe('FetchResults', () => {
  let saveDir: string;
  let logs: string[];

  beforeEach(() => {
    saveDir = join(mkdtempSync(join(tmpdir(), 'fetch-results-')), 'results');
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

  async function run(site: ReturnType<typeof fakeSite>, month = '2026-06', limit?: string, now = WEEKDAY) {
    await start(site, () => new Date(now), month, limit);
  }

  /** 時刻はテストが決めるので、待ちは省く。待つ長さと進む時計は FetchResultsDailyLimit で確かめる */
  function start(site: ReturnType<typeof fakeSite>, now: () => Date, month: string, limit?: string) {
    return new FetchResults({ transport: site.transport, now, sleep: async () => {}, saveDir })
      .execute(month, limit);
  }

  /** 送信の記録も同じ場所にあるので除く */
  const saved = (): string[] =>
    existsSync(saveDir) ? readdirSync(saveDir).filter(name => name !== '.fetch-log.json').sort() : [];
  const output = (): string => logs.join('\n');

  it('新しい日から取得して保存し、10秒以上の間隔と一般的な User-Agent を指定する', async () => {
    const site = fakeSite();
    await run(site);

    expect(saved()).toEqual([`r${keyOf('20260601')}.html`, `r${keyOf('20260602')}.html`]);
    expect(site.requests.map(r => r.form?.cname ?? r.url)).toEqual([
      'https://www.jra.go.jp/robots.txt',
      'pw01skl00999999/B3',
      'pw01skl10202606/D1',
      `pw01ses10${keyOf('20260602')}/58`,
      `pw01ses10${keyOf('20260601')}/58`
    ]);
    for (const request of site.requests) {
      expect(request.minIntervalMs).toBe(10_000);
      expect(request.userAgent).toBe('personal-race-results-fetcher/1.0');
    }
    expect(output()).toContain('取得: 2件 / 保存済みで飛ばした: 0件 / 残り: 0件');
    expect(output()).toContain('bun start import-results data/results');
    expect(process.exitCode).toBe(0);
  });

  it('保存済みは取り直さない', async () => {
    await run(fakeSite());
    writeFileSync(join(saveDir, `r${keyOf('20260602')}.html`), '前回の内容');
    rmSync(join(saveDir, `r${keyOf('20260601')}.html`));
    const site = fakeSite();
    logs = [];

    await run(site);

    expect(site.requests.filter(r => r.form?.cname.startsWith('pw01ses10'))).toHaveLength(1);
    expect(output()).toContain('取得: 1件 / 保存済みで飛ばした: 1件 / 残り: 0件');
  });

  it('上限は robots.txt と一覧ページも数えて止まる', async () => {
    const site = fakeSite({ dates: june(5) });
    await run(site, '2026-06', '5');

    expect(site.requests).toHaveLength(5);
    expect(saved()).toHaveLength(2);
    expect(output()).toContain('残り: 3件');
    expect(process.exitCode).toBe(0);
  });

  it.each([undefined, '100'])('--limit %s は30件で止まる', async limit => {
    const site = fakeSite({ dates: june(30) });
    await run(site, '2026-06', limit);

    expect(site.requests).toHaveLength(30);
    expect(saved()).toHaveLength(27);
  });

  it.each(['0', '-1', 'abc', '1.5'])('不正な --limit %s は1件も送らない', async limit => {
    const site = fakeSite();
    await run(site, '2026-06', limit);

    expect(site.requests).toHaveLength(0);
    expect(process.exitCode).toBe(1);
  });

  it.each([403, 429, 503])('HTTP %i で止まり、以後1件も送らない', async status => {
    const site = fakeSite({ dates: june(4), resultAt: { n: 2, response: () => failed(status, '120') } });
    await run(site);

    expect(site.requests).toHaveLength(5);
    expect(saved()).toHaveLength(1);
    expect(output()).toContain('Retry-After: 120');
    expect(process.exitCode).toBe(1);
  });

  it.each([403, 429, 503])('robots.txt が HTTP %i なら何も取らない', async status => {
    const site = fakeSite({ robots: failed(status) });
    await run(site);

    expect(site.requests).toHaveLength(1);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    ['通信エラー', (): FetchResult => ({ success: false, error: 'リクエストエラー: ECONNRESET' })],
    ['取得関数の例外', (): FetchResult => { throw new Error('boom'); }],
    ['想定外の内容', () => ok('<html>メンテナンス中</html>')],
    ['途中で切れた本文', () => ok('<html><div class="race_header">')]
  ])('%sで止まり、取得済みは残す', async (_, response) => {
    const site = fakeSite({ dates: june(4), resultAt: { n: 2, response } });
    await run(site);

    expect(site.requests).toHaveLength(5);
    expect(saved()).toEqual([`r${keyOf('20260604')}.html`]);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    ['取得できない', failed(500)],
    ['HTML が返る', ok('<html>error</html>')],
    ['禁止している', ok('User-agent: *\nDisallow: /JRADB/')],
    ['間隔が長すぎる', ok('User-agent: *\nCrawl-delay: 86400')],
    ['間隔が読めない', ok('User-agent: *\nCrawl-delay: soon')]
  ])('robots.txt が%sなら取得しない', async (_, robots) => {
    const site = fakeSite({ robots });
    await run(site);

    expect(site.requests).toHaveLength(1);
    expect(process.exitCode).toBe(1);
  });

  it('Crawl-delay が10秒より長ければ従う', async () => {
    const site = fakeSite({ robots: ok('User-agent: *\nCrawl-delay: 30') });
    await run(site);

    expect(site.requests.slice(1).every(r => r.minIntervalMs === 30_000)).toBe(true);
  });

  it.each(['2026-12-26T09:00:00+09:00', '2026-12-27T17:59:59+09:00', '2026-12-26T08:59:55+09:00'])(
    '土日の日中（%s）は1件も送らない',
    async now => {
      const site = fakeSite();
      await run(site, '2026-06', undefined, now);

      expect(site.requests).toHaveLength(0);
      expect(output()).toContain('土日の9:00〜17:59');
      expect(process.exitCode).toBe(1);
    }
  );

  it.each(['2026-12-26T18:00:00+09:00', '2026-12-25T12:00:00+09:00'])('%s は取得する', async now => {
    const site = fakeSite();
    await run(site, '2026-06', undefined, now);

    expect(saved()).toHaveLength(2);
  });

  it('途中で土日の9時になったら止まる', async () => {
    const site = fakeSite();
    const now = () => new Date(site.requests.length < 4 ? '2026-12-26T08:00:00+09:00' : '2026-12-26T09:00:00+09:00');
    await start(site, now, '2026-06');

    expect(site.requests).toHaveLength(4);
    expect(saved()).toHaveLength(1);
  });

  /** 2026-11-23 は祝日の月曜 */
  it.each(['2026-11-23T09:00:00+09:00', '2026-11-23T17:59:59+09:00', '2026-11-23T08:59:55+09:00'])(
    '平日でも今日の開催日があれば、日中（%s）は一覧を見た後は送らない',
    async now => {
      const site = fakeSite({ dates: ['20261122', '20261123'] });
      await run(site, '2026-06', undefined, now);

      expect(site.requests.map(r => r.form?.cname ?? r.url)).toEqual([
        'https://www.jra.go.jp/robots.txt',
        'pw01skl00999999/B3'
      ]);
      expect(output()).toContain('開催日の9:00〜17:59');
      expect(process.exitCode).toBe(1);
    }
  );

  it.each(['2026-11-23T18:00:00+09:00', '2026-11-23T07:00:00+09:00'])(
    '今日の開催日があっても、日中でなければ（%s）取得する',
    async now => {
      const site = fakeSite({ dates: ['20261122', '20261123'] });
      await run(site, '2026-11', undefined, now);

      expect(saved()).toEqual([`r${keyOf('20261122')}.html`]);
      expect(process.exitCode).toBe(0);
    }
  );

  it('開催日の朝に始めても、9時になったら止まる', async () => {
    const site = fakeSite({ dates: ['20261121', '20261122', '20261123'] });
    const now = () => new Date(site.requests.length < 3 ? '2026-11-23T08:00:00+09:00' : '2026-11-23T09:00:00+09:00');
    await start(site, now, '2026-11');

    expect(site.requests).toHaveLength(3);
    expect(saved()).toHaveLength(1);
  });

  it('当日（日本時間）以降の開催日は取らず、今月はトップページを一覧に使う', async () => {
    const site = fakeSite({ dates: ['20261220', '20261223', '20261227'] });
    // UTC ではまだ 12/22
    await run(site, '2026-12', undefined, '2026-12-23T00:30:00+09:00');

    expect(saved()).toEqual([`r${keyOf('20261220')}.html`]);
    expect(site.requests).toHaveLength(3);
  });

  it.each(['2026-13', '2026-00', '2026-6', '202606', '2027-01', '1985-12', '../2026-06'])(
    '不正な月 %s は1件も送らない',
    async month => {
      const site = fakeSite();
      await run(site, month);

      expect(site.requests).toHaveLength(0);
      expect(process.exitCode).toBe(1);
    }
  );
});
