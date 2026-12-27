/** fetch-results のテストで使う、偽の結果サイトと時計 */

import type { FetchResult } from '@/utils/JRAFetcher';
import type { ResultTransport, TransportRequest } from '@/utils/PoliteSession';

/** 2026-12-23（水）12:00 JST */
export const WEEKDAY = '2026-12-23T12:00:00+09:00';
export const RESULT_PAGE = '<html><div class="race_header"></div></html>';

/** 2026年6月の n 日ぶんの開催 */
export function june(days: number): string[] {
  return Array.from({ length: days }, (_, i) => `202606${String(i + 1).padStart(2, '0')}`);
}

export const keyOf = (date: string): string => `0520260301${date}`;

export function listPage(dates: string[]): string {
  const links = dates.map(date => `doAction('pw01srl10${keyOf(date)}/4F')`).join('\n');
  return `<html>objParam["2606"]="D1";objParam["2611"]="A0";objParam["2612"]="5F";\n${links}</html>`;
}

export const ok = (data: string): FetchResult => ({ success: true, data });
export const failed = (status: number, retryAfter?: string): FetchResult => ({
  success: false, status, retryAfter, error: `HTTPエラー: ${status}`
});

export interface Site {
  dates?: string[];
  robots?: FetchResult;
  /** 結果ページへの n 件目（1始まり）の応答を差し替える */
  resultAt?: { n: number; response: () => FetchResult };
}

export function fakeSite({ dates = june(2), robots = failed(404), resultAt }: Site = {}) {
  const requests: TransportRequest[] = [];
  let results = 0;
  const transport: ResultTransport = async request => {
    requests.push(request);
    const cname = request.form?.cname;
    if (cname === undefined) return robots;
    if (!cname.startsWith('pw01ses10')) return ok(listPage(dates));
    results++;
    return results === resultAt?.n ? resultAt.response() : ok(RESULT_PAGE);
  };
  return { transport, requests };
}

/** PC が休止している期間（時計の開始からのミリ秒） */
export interface Suspension {
  from: number;
  until: number;
}

/**
 * 待つ代わりに進む時計。同時に待つ処理があれば、早く起きるものから順に起こす
 *
 * @param suspensions 休止中はタイマーが起きず、戻った時刻にまとめて起きる（from の早い順に並べる）
 */
export function virtualClock(suspensions: readonly Suspension[] = []) {
  let elapsed = 0;
  const timers: { at: number; wake: () => void }[] = [];
  const fire = (): void => {
    timers.sort((a, b) => a.at - b.at);
    const next = timers.shift();
    if (!next) return;
    elapsed = Math.max(elapsed, next.at);
    next.wake();
  };
  const sleep = (ms: number): Promise<void> =>
    new Promise(wake => {
      let at = elapsed + ms;
      for (const { from, until } of suspensions) {
        if (at > from && at < until) at = until;
      }
      timers.push({ at, wake });
      setImmediate(fire);
    });
  return { elapsed: () => elapsed, sleep };
}
