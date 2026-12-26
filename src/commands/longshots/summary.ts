/**
 * 穴馬候補の記録の分類と集計
 *
 * @remarks
 * DB には触れず、記録の行だけを見る。
 */

import type { LongshotRecordRow } from '@/repositories/queries/LongshotRecordQueryRepository';

/** 単勝回収率を見直すときに除く、配当の高い的中の本数 */
export const EXCLUDED_TOP_PAYOUTS = 3;

// 複勝の払戻は8頭以上なら3着まで、7頭以下なら2着まで。
// 発売後の取消で7頭になったレースは3着にも払戻があるが、頭数だけでは見分けられないので数えない
const MIN_HORSES_FOR_THIRD_PLACE_PAYOUT = 8;

/** 記録1件の扱い。勝率や回収率に数えるのは counted だけ */
export type RecordOutcome = 'pending' | 'notRun' | 'counted';

export interface GroupStats {
  /** 集計の対象の頭数（率と回収率の分母） */
  runners: number;
  pending: number;
  notRun: number;
  wins: number;
  /** 3着以内の頭数 */
  shows: number;
  /** 以下の率は、頭数が0なら null */
  winRate: number | null;
  winReturn: number | null;
  /** 配当の高い的中を除いた単勝回収率。分母は全頭のまま */
  winReturnWithoutTop: number | null;
  placeReturn: number | null;
}

export interface LongshotSummary {
  candidates: GroupStats;
  others: GroupStats;
  /** 候補のうち、結果を取り込む前に記録したもの */
  candidatesBeforeResult: number;
  /** 払戻があるはずなのに分からない記録 */
  unknownPayouts: number;
  /** 候補の記録（渡した順） */
  candidateRows: LongshotRecordRow[];
}

export function classifyRecord(row: LongshotRecordRow): RecordOutcome {
  if (row.result_imported === 0) return 'pending';
  const withdrawn = row.finish_status === '取消' || row.finish_status === '除外';
  // 全頭を読めたレースで結果の行が無いのは、結果ページに載っていない馬（着順も状態も無い）
  const missing = row.finish_status === null && row.finish_position === null;
  return withdrawn || missing ? 'notRun' : 'counted';
}

/** 勝ち負けに数える着順。中止・失格は着順なしとして扱う */
export function finishingPosition(row: LongshotRecordRow): number | null {
  if (row.finish_status === '中止' || row.finish_status === '失格') return null;
  return row.finish_position;
}

function lacksPayout(row: LongshotRecordRow): boolean {
  if (classifyRecord(row) !== 'counted') return false;
  const position = finishingPosition(row);
  if (position === null) return false;
  if (position === 1 && row.final_win_odds === null) return true;
  const lastPaidPlace = (row.total_horses ?? 0) >= MIN_HORSES_FOR_THIRD_PLACE_PAYOUT ? 3 : 2;
  return position <= lastPaidPlace && row.final_place_odds === null;
}

function sumOf(values: readonly number[]): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

function summarizeGroup(rows: readonly LongshotRecordRow[]): GroupStats {
  const outcomes: Record<RecordOutcome, number> = { pending: 0, notRun: 0, counted: 0 };
  const winPayouts: number[] = [];
  let shows = 0;
  let placePayout = 0;

  for (const row of rows) {
    const outcome = classifyRecord(row);
    outcomes[outcome]++;
    const position = finishingPosition(row);
    if (outcome !== 'counted' || position === null) continue;
    if (position === 1) winPayouts.push(row.final_win_odds ?? 0);
    if (position <= 3) {
      shows++;
      placePayout += row.final_place_odds ?? 0;
    }
  }

  const runners = outcomes.counted;
  const perRunner = (total: number) => (runners > 0 ? total / runners : null);
  const wins = winPayouts.length;
  const fromHighest = [...winPayouts].sort((a, b) => b - a);
  return {
    runners,
    pending: outcomes.pending,
    notRun: outcomes.notRun,
    wins,
    shows,
    winRate: perRunner(wins),
    winReturn: perRunner(sumOf(fromHighest)),
    winReturnWithoutTop: perRunner(sumOf(fromHighest.slice(EXCLUDED_TOP_PAYOUTS))),
    placeReturn: perRunner(placePayout)
  };
}

export function summarizeLongshots(rows: readonly LongshotRecordRow[]): LongshotSummary {
  const candidateRows = rows.filter(row => row.is_candidate === 1);
  return {
    candidates: summarizeGroup(candidateRows),
    others: summarizeGroup(rows.filter(row => row.is_candidate !== 1)),
    candidatesBeforeResult: candidateRows.filter(row => row.before_result === 1).length,
    unknownPayouts: rows.filter(lacksPayout).length,
    candidateRows
  };
}
