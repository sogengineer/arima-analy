/**
 * 送ったリクエストの記録。実行をまたいで、送信の間隔と1日の件数を守る
 *
 * @remarks
 * 同時に読み書きするのは1つの実行だけ（FetchLock）。
 * 送る前に数えて書くので、途中で落ちても件数と間隔は残る。
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { RESULT_FETCH_POLICY } from '@/constants/FetchConstants';
import { FetchHalt } from './FetchHalt';
import { toJapanTime } from './japanTime';

interface LogState {
  /** count を数えている日（日本時間の YYYYMMDD） */
  date: string;
  /** その日に送ったリクエスト数。送る前に数えるので、失敗したものも含む */
  count: number;
  /** 次の間隔を数え始める時刻。送る予定、送った時刻、受け取り終えた時刻の順に書き直す（エポックミリ秒） */
  lastAt: number;
  /** 直前に従っていた間隔。robots.txt を読む前の1件目にも効かせる */
  intervalSeconds: number;
}

const EMPTY: LogState = { date: '', count: 0, lastAt: 0, intervalSeconds: 0 };

export class FetchLog {
  constructor(private readonly path: string) {}

  /** @throws FetchHalt 記録を読めない */
  todayCount(now: Date): number {
    return countOn(this.read(), toJapanTime(now).date);
  }

  /** @throws FetchHalt 1日の上限に達した・記録を読めない */
  assertRemaining(now: Date): void {
    const max = RESULT_FETCH_POLICY.maxRequestsPerDay;
    if (this.todayCount(now) >= max) {
      throw new FetchHalt(`本日の上限（${max}件）に達しました。続きは明日以降に実行してください`, false);
    }
  }

  /**
   * 次の1件を数え、送る予定の時刻を書き込む
   *
   * @param assertSendable 送れない時刻なら例外にする。その場合は何も記録しない
   * @returns 送ってよい時刻（エポックミリ秒）
   * @throws FetchHalt 上限・記録を読めない・記録の時刻が未来すぎる
   */
  reserve(now: Date, intervalSeconds: number, assertSendable: (sendAt: number) => void): number {
    this.assertRemaining(now);
    const state = this.read();
    const interval = Math.max(intervalSeconds, state.intervalSeconds);
    const sendAt = Math.max(now.getTime(), state.lastAt + interval * 1000);
    // 時計が戻ると、記録の時刻まで長く待ち続けることになる
    if (sendAt - now.getTime() > RESULT_FETCH_POLICY.maxCrawlDelaySeconds * 1000) {
      throw new FetchHalt(`記録の時刻が未来になっているため取得しません。時計と記録を確かめてください: ${this.path}`);
    }
    assertSendable(sendAt);

    const { date } = toJapanTime(new Date(sendAt));
    this.write({
      ...state,
      // 時計が戻っても件数を 0 に戻さない
      date: state.date > date ? state.date : date,
      count: countOn(state, date) + 1,
      lastAt: sendAt
    });
    return sendAt;
  }

  /** 待っている間に PC が休止すると、予定より後の時刻、時には翌日に送ることになる */
  recordSending(now: Date): void {
    const state = this.read();
    const { date } = toJapanTime(now);
    const movedToLaterDay = date > state.date;
    this.write({
      ...state,
      // 予約で数えた1件を、送った日へ移す
      date: movedToLaterDay ? date : state.date,
      count: movedToLaterDay ? 1 : state.count,
      lastAt: Math.max(state.lastAt, now.getTime())
    });
  }

  /** 時計が戻っても、間隔を数え始める時刻を早めない */
  recordReceived(now: Date): void {
    const state = this.read();
    this.write({ ...state, lastAt: Math.max(state.lastAt, now.getTime()) });
  }

  keepInterval(intervalSeconds: number): void {
    this.write({ ...this.read(), intervalSeconds });
  }

  private read(): LogState {
    try {
      const state: unknown = JSON.parse(readFileSync(this.path, 'utf-8'));
      if (isLogState(state)) return state;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return EMPTY;
    }
    throw new FetchHalt(`送信の記録を読めず、件数を確かめられないため取得しません: ${this.path}`);
  }

  /** 書きかけを壊れた記録にしないよう、別名で書いてから改名する */
  private write(state: LogState): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const part = `${this.path}.${process.pid}.part`;
    writeFileSync(part, JSON.stringify(state), 'utf-8');
    renameSync(part, this.path);
  }
}

/** 記録の日付が今日より後なら、時計が戻っただけかもしれないので引き継ぐ */
function countOn(state: LogState, date: string): number {
  return state.date >= date ? state.count : 0;
}

function isLogState(value: unknown): value is LogState {
  if (typeof value !== 'object' || value === null) return false;
  const { date, count, lastAt, intervalSeconds } = value as Partial<Record<keyof LogState, unknown>>;
  return typeof date === 'string' && /^\d{8}$/.test(date) &&
    isNonNegative(count) && Number.isInteger(count) && isNonNegative(lastAt) && isNonNegative(intervalSeconds);
}

function isNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
