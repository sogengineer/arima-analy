/**
 * JRA の結果ページ取得の決まり
 *
 * 一番の目的は相手のサイトの迷惑にならないこと。緩める向きの変更はしない。
 */

export const RESULT_FETCH_POLICY = {
  robotsUrl: 'https://www.jra.go.jp/robots.txt',
  accessUrl: 'https://www.jra.go.jp/JRADB/accessS.html',
  /** ブラウザを装わず、個人を特定する情報も入れない */
  userAgent: 'personal-race-results-fetcher/1.0',
  /** 人が画面を読みながら辿るより遅い間隔にする */
  minIntervalSeconds: 10,
  /** これより長い Crawl-delay は、待ち続けずに取得をやめる（タイマーの上限超えで即時送信になるのも防ぐ） */
  maxCrawlDelaySeconds: 600,
  /** 日本時間の1日の合計。robots.txt・一覧ページ・失敗も数える。実行を分けて大量に取れないようにするため */
  maxRequestsPerDay: 30,
  /** 開催日の日中はアクセスが集中するので取りに行かない（日本時間、終了時は含まない） */
  busyHours: { weekdays: [0, 6] as readonly number[], startHour: 9, endHour: 18 },
  /** 拒否・混雑の応答。再試行しない */
  stopStatuses: [403, 429, 503] as readonly number[],
  /** 検索画面で選べる最も古い年。下2桁の表を使うので、これより前は別の年と取り違える */
  earliestYear: 1986,
  /** 保存先は固定し、外からパスを受け取らない */
  saveDir: 'data/results',
  /** 送った記録。保存先に置き、実行をまたいで間隔と1日の上限を守る */
  logFileName: '.fetch-log.json',
  /** 同時に1つだけ動かすロックは、保存先の隣に `${saveDir}` + この接尾辞で置く（保存先はページと記録だけにする） */
  lockSuffix: '.lock.sqlite'
} as const;
