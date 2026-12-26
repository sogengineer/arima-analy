/** 日本時間の暦。実行環境のタイムゾーンに左右されないよう UTC にずらして読む */

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export interface JapanTime {
  /** YYYYMMDD */
  date: string;
  /** 0 = 日曜 */
  weekday: number;
  hour: number;
}

export function toJapanTime(instant: Date): JapanTime {
  const shifted = new Date(instant.getTime() + JST_OFFSET_MS);
  return {
    date: shifted.toISOString().slice(0, 10).replaceAll('-', ''),
    weekday: shifted.getUTCDay(),
    hour: shifted.getUTCHours()
  };
}
