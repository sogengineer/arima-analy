/**
 * 過去レース結果検索の画面（トップ → 月 → 開催日・会場）を辿るための解析
 *
 * 画面の移動は cname（`種類 + キー / チェック文字2桁`）の POST で行う。
 */

export const TOP_PAGE_CNAME = 'pw01skl00999999/B3';

export interface ResultPageLink {
  /** 会場・年・回・日・開催日の数字列。末尾8桁が YYYYMMDD */
  key: string;
  date: string;
  cname: string;
}

/** 開催日のリンクのチェック文字と、結果ページのチェック文字の差 */
const RESULT_CHECK_OFFSET = 9;

/**
 * @param topPage トップページ。月ごとのチェック文字の表 `objParam["YYMM"]` を持つ
 * @param yearMonth YYYYMM
 * @returns 表に無い月は null
 */
export function monthPageCname(topPage: string, yearMonth: string): string | null {
  const table = new Map<string, string>();
  for (const [, month = '', check = ''] of topPage.matchAll(/objParam\["(\d{4})"\]="([0-9A-F]{2})"/g)) {
    table.set(month, check);
  }
  const check = table.get(yearMonth.slice(2));
  return check ? `pw01skl10${yearMonth}/${check}` : null;
}

/**
 * @param monthPage 月の一覧ページ
 * @param yearMonth YYYYMM。ページには前後の月へのリンクも混ざりうる
 * @returns 開催日の新しい順
 */
export function resultPageLinks(monthPage: string, yearMonth: string): ResultPageLink[] {
  const links = new Map<string, ResultPageLink>();
  // key は保存するファイル名になるので数字だけを受け付ける
  for (const [, key = '', check = ''] of monthPage.matchAll(/pw01srl10(\d{16,20})\/([0-9A-F]{2})/g)) {
    const date = key.slice(-8);
    if (!date.startsWith(yearMonth)) continue;
    links.set(key, { key, date, cname: `pw01ses10${key}/${shiftCheck(check, RESULT_CHECK_OFFSET)}` });
  }
  return [...links.values()].sort((a, b) => b.date.localeCompare(a.date));
}

/** 16進2桁に加算し、256で折り返す */
function shiftCheck(check: string, offset: number): string {
  return ((Number.parseInt(check, 16) + offset) % 256).toString(16).toUpperCase().padStart(2, '0');
}
