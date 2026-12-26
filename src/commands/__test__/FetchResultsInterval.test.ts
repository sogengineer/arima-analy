/**
 * 差し替えなしの既定の取得関数で、間隔の決まりが効くことのテスト
 *
 * @remarks
 * 通信（https.request）・時計（Date.now）・タイマー（setTimeout）を差し替え、
 * ネットワークには出ず、実際には待たない。
 */

import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { ClientRequest, IncomingMessage } from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { FetchResults } from '@/commands/FetchResults';
import { JRAFetcher } from '@/utils/JRAFetcher';

/** 応答にかかる時間。間隔より長くして、送信開始から数えると待たなくなるようにする */
const RESPONSE_MS = 30_000;
const PAGE = '<html>objParam["2606"]="D1"; pw01srl10052026030120260601/4F <div class="race_header"></div></html>';

interface Sent {
  method: string;
  /** 直前の応答を受け取り終えてから送るまで */
  gapMs: number;
}

describe('FetchResults（既定の取得関数）', () => {
  let dir: string;
  let clock: number;
  let startedAt: number;
  let receivedAt: number;
  let sent: Sent[];
  let robots: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fetch-interval-'));
    clock = Date.now();
    startedAt = clock;
    receivedAt = 0;
    sent = [];
    robots = '';
    Reflect.set(JRAFetcher, 'lastRequestAt', 0);
    spyOn(console, 'log').mockImplementation(() => {});
    spyOn(console, 'error').mockImplementation(() => {});
    spyOn(Date, 'now').mockImplementation(() => clock);
    spyOn(globalThis, 'setTimeout').mockImplementation(((done: () => void, ms = 0) => {
      clock += ms;
      queueMicrotask(done);
      return 0;
    }) as unknown as typeof setTimeout);
    spyOn(https, 'request').mockImplementation(fakeRequest as unknown as typeof https.request);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    // 進めた時計の値を他のテストに持ち越さない
    Reflect.set(JRAFetcher, 'lastRequestAt', 0);
    process.exitCode = 0;
    rmSync(dir, { recursive: true, force: true });
  });

  function respond(body: string): IncomingMessage {
    const status = body === '' ? 404 : 200;
    return Object.assign(Readable.from([Buffer.from(body)]), { statusCode: status, headers: {} }) as unknown as IncomingMessage;
  }

  function fakeRequest(url: string, options: { method: string }, onResponse: (r: IncomingMessage) => void): ClientRequest {
    const end = (): void => {
      sent.push({ method: options.method, gapMs: clock - receivedAt });
      clock += RESPONSE_MS;
      receivedAt = clock;
      onResponse(respond(url.endsWith('robots.txt') ? robots : PAGE));
    };
    return { on: () => {}, setTimeout: () => {}, destroy: () => {}, end } as unknown as ClientRequest;
  }

  /** 水曜の昼から、差し替えた時計と同じだけ進む */
  const run = (): Promise<void> => {
    const now = () => new Date(Date.parse('2026-12-23T12:00:00+09:00') + clock - startedAt);
    return new FetchResults({ now, saveDir: join(dir, 'results') }).execute('2026-06');
  };

  it('GET も POST も、直前の応答を受け取り終えてから10秒空けて送る', async () => {
    await run();

    expect(sent.map(s => s.method)).toEqual(['GET', 'POST', 'POST', 'POST']);
    expect(sent.slice(1).map(s => s.gapMs)).toEqual([10_000, 10_000, 10_000]);
  });

  it('robots.txt の取得の前にも、直前の応答から10秒空ける', async () => {
    Reflect.set(JRAFetcher, 'lastRequestAt', clock);
    receivedAt = clock;

    await run();

    expect(sent[0]).toEqual({ method: 'GET', gapMs: 10_000 });
  });

  it.each([['', 10_000], ['User-agent: *\nCrawl-delay: 45', 45_000]])(
    '続けて実行しても、前の実行の最後の応答から間隔を空けて送る（robots.txt: %j）',
    async (text, interval) => {
      robots = text;
      await run();
      const first = sent.length;
      // 別のプロセスには、取得関数が覚えている時刻は無い
      Reflect.set(JRAFetcher, 'lastRequestAt', 0);

      await run();

      expect(sent[first]).toEqual({ method: 'GET', gapMs: interval });
    }
  );

  it('Crawl-delay が長ければ、その間隔で待つ', async () => {
    robots = 'User-agent: *\nCrawl-delay: 45';

    await run();

    expect(sent.slice(1).map(s => s.gapMs)).toEqual([45_000, 45_000, 45_000]);
  });
});
