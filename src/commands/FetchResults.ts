/**
 * JRAのレース結果ページを月単位で取得して保存するコマンド
 */

import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RESULT_FETCH_POLICY } from '@/constants/FetchConstants';
import { FetchHalt } from '@/utils/FetchHalt';
import { FetchLock } from '@/utils/FetchLock';
import { FetchLog } from '@/utils/FetchLog';
import { JRAFetcher } from '@/utils/JRAFetcher';
import { toJapanTime } from '@/utils/japanTime';
import { monthPageCname, type ResultPageLink, resultPageLinks, TOP_PAGE_CNAME } from '@/utils/JRAResultSearchPage';
import { PoliteSession, type ResultTransport, type TransportRequest } from '@/utils/PoliteSession';
import { parseRobotsTxt } from '@/utils/robotsTxt';

/** テストから差し替える外との境目 */
export interface FetchResultsDeps {
  transport?: ResultTransport;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  saveDir?: string;
}

interface Progress {
  fetched: number;
  alreadySaved: number;
  /** 一覧を読み終えるまで null */
  targets: number | null;
}

export class FetchResults {
  private readonly transport: ResultTransport;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly saveDir: string;

  constructor(deps: FetchResultsDeps = {}) {
    this.transport = deps.transport ?? sendByJRAFetcher;
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.saveDir = deps.saveDir ?? RESULT_FETCH_POLICY.saveDir;
  }

  /**
   * @param month YYYY-MM
   * @param limit この実行で送るリクエストの上限。1日の残りより多くは送らない
   */
  async execute(month: string, limit?: string): Promise<void> {
    const yearMonth = this.parseMonth(month);
    const maxRequests = parseLimit(limit);
    if (yearMonth === null || maxRequests === null) {
      process.exitCode = 1;
      return;
    }

    let lock: FetchLock;
    try {
      lock = FetchLock.acquire(`${this.saveDir}${RESULT_FETCH_POLICY.lockSuffix}`);
    } catch (error) {
      reportStop(error);
      return;
    }
    try {
      await this.fetchMonth(yearMonth, maxRequests);
    } finally {
      lock.release();
    }
  }

  /** 送信の記録を読み書きするので、ロックを持っている間だけ呼ぶ */
  private async fetchMonth(yearMonth: string, maxRequests: number): Promise<void> {
    const log = new FetchLog(join(this.saveDir, RESULT_FETCH_POLICY.logFileName));
    const session = new PoliteSession({
      transport: this.transport, now: this.now, sleep: this.sleep, log, maxRequests
    });
    const progress: Progress = { fetched: 0, alreadySaved: 0, targets: null };
    try {
      await this.obeyRobots(session);
      await this.savePages(session, await this.listPages(session, yearMonth), progress);
    } catch (error) {
      reportStop(error);
    }
    printSummary(progress, session.requestCount);
    printDailyUsage(log, this.now());
  }

  /** @returns YYYYMM。不正なら理由を表示して null */
  private parseMonth(month: string): string | null {
    const matched = month.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
    const yearMonth = matched ? `${matched[1]}${matched[2]}` : '';
    const thisMonth = toJapanTime(this.now()).date.slice(0, 6);
    if (!matched || Number(matched[1]) < RESULT_FETCH_POLICY.earliestYear || yearMonth > thisMonth) {
      console.error(
        `❌ 月は YYYY-MM の形で、${RESULT_FETCH_POLICY.earliestYear}年から今月までを指定してください: ${month}`
      );
      return null;
    }
    return yearMonth;
  }

  private async obeyRobots(session: PoliteSession): Promise<void> {
    const result = await session.send(RESULT_FETCH_POLICY.robotsUrl, 'utf-8');
    // 指定が無くなったので、前の実行で記録した長い間隔は引き継がない
    if (result.status === 404) return session.lengthenInterval(0);
    // HTML が返るのはエラー画面などで、制限の有無を確かめられていない
    if (!result.success || result.data === undefined || /<html/i.test(result.data)) {
      throw new FetchHalt(`robots.txt を確認できないため取得しません: ${result.error ?? '想定外の内容'}`);
    }

    const path = new URL(RESULT_FETCH_POLICY.accessUrl).pathname;
    const rules = parseRobotsTxt(result.data, path);
    if (rules.disallowed) throw new FetchHalt(`robots.txt が ${path} の取得を禁じています`);
    if (rules.crawlDelaySeconds === null) {
      throw new FetchHalt('robots.txt の Crawl-delay を読めず、間隔を確かめられないため取得しません');
    }
    session.lengthenInterval(rules.crawlDelaySeconds);
  }

  /** @returns 今日より前の開催日の結果ページ（新しい順） */
  private async listPages(session: PoliteSession, yearMonth: string): Promise<ResultPageLink[]> {
    const top = await this.open(session, TOP_PAGE_CNAME, html => html.includes('objParam'));
    const today = toJapanTime(this.now()).date;
    if (resultPageLinks(top, today.slice(0, 6)).some(link => link.date === today)) {
      session.observeRaceDay(today);
    }

    // トップページは今月の一覧を兼ねる
    let monthPage = top;
    if (yearMonth !== today.slice(0, 6)) {
      const cname = monthPageCname(top, yearMonth);
      if (cname === null) throw new FetchHalt(`検索できない月です: ${yearMonth}`);
      monthPage = await this.open(session, cname, html => html.includes('pw01srl10'));
    }
    // 当日分は結果が出そろっておらず、保存すると二度と取り直さないので除く
    return resultPageLinks(monthPage, yearMonth).filter(link => link.date < today);
  }

  private async savePages(session: PoliteSession, links: ResultPageLink[], progress: Progress): Promise<void> {
    const missing = links.filter(link => !existsSync(this.pathOf(link)));
    progress.targets = links.length;
    progress.alreadySaved = links.length - missing.length;

    for (const link of missing) {
      const html = await this.open(session, link.cname, isWholeResultPage);
      this.save(this.pathOf(link), html);
      progress.fetched++;
    }
  }

  /** @throws FetchHalt 失敗・想定外の内容。再試行はしない */
  private async open(
    session: PoliteSession,
    cname: string,
    isExpected: (html: string) => boolean
  ): Promise<string> {
    const result = await session.send(RESULT_FETCH_POLICY.accessUrl, 'shift_jis', { cname });
    if (!result.success || result.data === undefined) {
      throw new FetchHalt(`取得に失敗しました（${cname}）: ${result.error ?? '本文がありません'}`);
    }
    if (!isExpected(result.data)) throw new FetchHalt(`想定外の内容が返りました（${cname}）`);
    return result.data;
  }

  private pathOf(link: ResultPageLink): string {
    return join(this.saveDir, `r${link.key}.html`);
  }

  /** 書きかけを保存済みと扱わないよう、別名で書いてから改名する */
  private save(path: string, html: string): void {
    mkdirSync(this.saveDir, { recursive: true });
    writeFileSync(`${path}.part`, html, 'utf-8');
    renameSync(`${path}.part`, path);
    console.log(`💾 保存: ${path}`);
  }
}

const sendByJRAFetcher: ResultTransport = ({ url, form, ...options }: TransportRequest) => {
  const fetcher = new JRAFetcher();
  return form ? fetcher.postForm(url, form, options) : fetcher.fetchHTML(url, options);
};

/** 途中で切れた本文を保存しないよう、閉じタグまで確かめる */
function isWholeResultPage(html: string): boolean {
  return html.includes('class="race_header"') && html.includes('</html>');
}

/** @returns 不正なら理由を表示して null */
function parseLimit(limit: string | undefined): number | null {
  const max = RESULT_FETCH_POLICY.maxRequestsPerDay;
  if (limit === undefined) return max;
  if (!/^[1-9]\d*$/.test(limit)) {
    console.error(`❌ --limit は1以上の整数で指定してください: ${limit}`);
    return null;
  }
  if (Number(limit) > max) console.log(`ℹ️  --limit は1日の上限の${max}件までです`);
  return Math.min(Number(limit), max);
}

function reportStop(error: unknown): void {
  const abnormal = !(error instanceof FetchHalt) || error.abnormal;
  if (abnormal) process.exitCode = 1;
  console.error(error instanceof FetchHalt ? `${abnormal ? '❌' : '⏸️ '} ${error.message}` : error);
}

function printSummary({ fetched, alreadySaved, targets }: Progress, requests: number): void {
  const remaining = targets === null ? '不明（一覧を読み終えていません）' : `${targets - alreadySaved - fetched}件`;
  console.log(`\n📄 取得: ${fetched}件 / 保存済みで飛ばした: ${alreadySaved}件 / 残り: ${remaining}`);
  console.log(`🌐 送ったリクエスト: ${requests}件`);
  console.log(`次の手順: bun start import-results ${RESULT_FETCH_POLICY.saveDir}`);
}

function printDailyUsage(log: FetchLog, now: Date): void {
  try {
    const count = log.todayCount(now);
    const remaining = Math.max(0, RESULT_FETCH_POLICY.maxRequestsPerDay - count);
    console.log(`📅 今日の合計: ${count}件 / 今日の残り: ${remaining}件`);
  } catch (error) {
    // 記録を読めないことは、送らずに終えるときに表示している
    if (!(error instanceof FetchHalt)) throw error;
  }
}
