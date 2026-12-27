/** 迷惑をかけない決まりを守りながら、1回の実行ぶんのリクエストを送る */

import { RESULT_FETCH_POLICY } from '@/constants/FetchConstants';
import { FetchHalt } from './FetchHalt';
import type { FetchLog } from './FetchLog';
import { toJapanTime } from './japanTime';
import type { FetchResult } from './JRAFetcher';

export interface TransportRequest {
  url: string;
  /** あれば POST、なければ GET */
  form?: Record<string, string>;
  userAgent: string;
  encoding: string;
  minIntervalMs: number;
}

export type ResultTransport = (request: TransportRequest) => Promise<FetchResult>;

interface SessionOptions {
  transport: ResultTransport;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  log: FetchLog;
  maxRequests: number;
}

export class PoliteSession {
  private sent = 0;
  private intervalSeconds: number = RESULT_FETCH_POLICY.minIntervalSeconds;
  /** 開催があると分かった日（日本時間の YYYYMMDD） */
  private raceDay: string | null = null;

  constructor(private readonly options: SessionOptions) {}

  get requestCount(): number {
    return this.sent;
  }

  /** 相手が求める間隔が長ければ従う。短くはしない。次の実行の1件目にも効くよう記録する */
  lengthenInterval(seconds: number): void {
    if (seconds > RESULT_FETCH_POLICY.maxCrawlDelaySeconds) {
      throw new FetchHalt(`robots.txt の Crawl-delay が長すぎます（${seconds}秒）。取得しません`);
    }
    this.intervalSeconds = Math.max(this.intervalSeconds, seconds);
    this.options.log.keepInterval(this.intervalSeconds);
  }

  /**
   * 祝日などの平日の開催も、土日と同じく日中は送らない
   *
   * @throws FetchHalt 今が日中なら、次の送信を待たずに終える
   */
  observeRaceDay(date: string): void {
    this.raceDay = date;
    this.assertQuietHours();
  }

  /**
   * @returns 失敗もそのまま返す（404 の扱いは呼び出し側で決める）
   * @throws FetchHalt 上限・記録の異常・混雑する時間帯・拒否の応答
   */
  async send(url: string, encoding: string, form?: Record<string, string>): Promise<FetchResult> {
    this.assertQuietHours();
    await this.waitForTurn();
    const result = await this.transmit({
      url,
      form,
      encoding,
      userAgent: RESULT_FETCH_POLICY.userAgent,
      minIntervalMs: this.intervalSeconds * 1000
    });

    if (result.status !== undefined && RESULT_FETCH_POLICY.stopStatuses.includes(result.status)) {
      const retryAfter = result.retryAfter ? `（Retry-After: ${result.retryAfter}）` : '';
      throw new FetchHalt(`HTTP ${result.status} が返ったため中止します${retryAfter}`);
    }
    return result;
  }

  /** 送る予定の時刻を記録してから待ち、起きたら実際に送る時刻を記録する */
  private async waitForTurn(): Promise<void> {
    const { log, maxRequests, sleep } = this.options;
    // 1日の上限と両方に当たるときは、続きが明日になることを伝える
    log.assertRemaining(this.options.now());
    if (this.sent >= maxRequests) {
      throw new FetchHalt(`この実行の上限（${maxRequests}件）に達しました`, false);
    }
    const now = this.options.now();
    const sendAt = log.reserve(now, this.intervalSeconds, at => this.assertQuietHours(at));
    this.sent++;

    const wait = sendAt - now.getTime();
    if (wait > 0) await sleep(wait);
    // PC の休止などで、予定より大きく遅れて起きることがある
    this.assertQuietHours();
    log.recordSending(this.options.now());
  }

  private async transmit(request: TransportRequest): Promise<FetchResult> {
    try {
      return await this.options.transport(request);
    } finally {
      this.options.log.recordReceived(this.options.now());
    }
  }

  /** 待ってから送るので、送る時刻の側も確かめる */
  private assertQuietHours(sendAt?: number): void {
    const now = this.options.now().getTime();
    const { weekdays, startHour, endHour } = RESULT_FETCH_POLICY.busyHours;
    const busy = [now, sendAt ?? now, now + this.intervalSeconds * 1000]
      .map(instant => toJapanTime(new Date(instant)))
      .find(({ date, weekday, hour }) =>
        (weekdays.includes(weekday) || date === this.raceDay) && hour >= startHour && hour < endHour);
    if (busy) {
      const day = weekdays.includes(busy.weekday) ? '土日' : '開催日';
      throw new FetchHalt(`${day}の${startHour}:00〜${endHour - 1}:59（日本時間）は取得しません`);
    }
  }
}
