/**
 * 穴馬候補の表示（`predict` の欄と、`longshots` の成績表）
 */

import { RESULT_FETCH_POLICY } from '@/constants/FetchConstants';
import { LONGSHOT_POLICY } from '@/constants/LongshotConstants';
import type { LongshotResult } from '@/models/MachineLearningModel';
import type { LongshotRecordRow } from '@/repositories/queries/LongshotRecordQueryRepository';
import type { RecordingOutcome } from './recording';
import {
  classifyRecord,
  EXCLUDED_TOP_PAYOUTS,
  finishingPosition,
  type GroupStats,
  type LongshotSummary
} from './summary';

const LONGSHOT_DEFINITION = `（${LONGSHOT_POLICY.minPopularity}番人気以下で、人気の割に評価が高い馬）`;

/** 成績表の下に並べる候補の数 */
const LISTED_CANDIDATES = 20;

export type UnavailableLongshots = Extract<LongshotResult, { available: false }>;

export function unavailableMessage(result: UnavailableLongshots): string {
  if (result.reason === 'noPopularity') return '人気が出ていないため選べません';
  return `学習に使えるレースが ${result.trainingRaces} 件で、${LONGSHOT_POLICY.minTrainingRaces} 件に足りないため選べません`;
}

function printPicksHeading(): void {
  console.log(`\n💎 穴馬候補${LONGSHOT_DEFINITION}`);
  console.log('='.repeat(50));
}

function recordingNote(outcome: RecordingOutcome): string | null {
  switch (outcome.status) {
    case 'recorded':
      return null;
    case 'beforeStartDate':
      return `※ 選び方を決めるのに使った期間（${LONGSHOT_POLICY.recordStartDate} より前）のレースなので、記録には残しません`;
    case 'resultRegistered':
      return '※ 結果が登録済みのレースなので、記録には残しません';
    case 'popularityMissing':
      return '※ 人気の分からない馬がいるので、まだ記録には残しません（結果を取り込んだあと、`bun start longshots` で記録されます）';
    case 'failed':
      return `⚠️  記録に失敗しました: ${outcome.reason}`;
  }
}

/** @param outcome - 記録の結果。評価できなかったときは記録しないので null */
export function displayLongshotPicks(result: LongshotResult, outcome: RecordingOutcome | null): void {
  printPicksHeading();
  if (!result.available) {
    console.log(`  ${unavailableMessage(result)}`);
    return;
  }

  const candidates = result.ratings.filter(rating => rating.isCandidate);
  if (candidates.length === 0) console.log('  該当なし（候補がいるのは、4レースに1レースほどです）');
  for (const c of candidates) {
    console.log(
      `  ${c.horseNumber ?? '--'}番 ${c.horseName}（${c.popularity}番人気）: 評価は過去の人気薄の上位${(c.topShare * 100).toFixed(1)}%`
    );
  }

  console.log('\n※ 当たるかどうかを、記録を取って確かめている段階です。印と買い目には使っていません。');
  console.log('   これまでの成績は `bun start longshots` で見られます。');
  const note = outcome && recordingNote(outcome);
  if (note) console.log(note);
}

export function displayLongshotFailure(error: unknown): void {
  printPicksHeading();
  console.log(`  ⚠️  評価できませんでした: ${error instanceof Error ? error.message : String(error)}`);
}

function percent(rate: number | null): string {
  return rate === null ? '-' : `${(rate * 100).toFixed(1)}%`;
}

function statsLine(label: string, stats: GroupStats): string {
  return [
    label,
    String(stats.runners).padStart(4),
    String(stats.wins).padStart(7),
    percent(stats.winRate).padStart(8),
    String(stats.shows).padStart(10),
    percent(stats.winReturn).padStart(13),
    percent(stats.placeReturn).padStart(13)
  ].join('');
}

function resultLabel(row: LongshotRecordRow): string {
  const outcome = classifyRecord(row);
  if (outcome === 'pending') return '結果待ち';
  if (outcome === 'notRun') return '出走せず';
  const position = finishingPosition(row);
  if (position === null) return row.finish_status ?? '着順なし';
  if (position === 1 && row.final_win_odds !== null) return `1着 単勝${row.final_win_odds.toFixed(1)}倍`;
  return `${position}着`;
}

function printCaution(candidates: GroupStats): void {
  if (candidates.runners < LONGSHOT_POLICY.requiredCandidates) {
    console.log(
      `⚠️ まだ判断できません。買うかどうかの判断には使わず、候補が${LONGSHOT_POLICY.requiredCandidates}頭ほどたまってから見てください（いま${candidates.runners}頭）。\n`
    );
  }
  console.log('見方');
  console.log(
    `  勝率: ${LONGSHOT_POLICY.requiredCandidates}頭ほどたまった時点で、候補が候補以外の2倍近くあれば、偶然とは考えにくい`
  );
  console.log(
    `  回収率: 大きな配当1本で大きく動く。配当の高い${EXCLUDED_TOP_PAYOUTS}本を除くと、候補の単勝回収率は ${percent(candidates.winReturnWithoutTop)}`
  );
}

function printCandidateList(rows: readonly LongshotRecordRow[]): void {
  console.log(`\n候補の一覧（新しい順、${LISTED_CANDIDATES}頭まで）`);
  if (rows.length === 0) console.log('  まだありません');
  for (const row of rows.slice(0, LISTED_CANDIDATES)) {
    const raceNumber = row.race_number === null ? '' : `${row.race_number}R`;
    console.log(
      `  ${row.race_date} ${row.venue_name}${raceNumber} ${row.race_name}  ${row.horse_number}番 ${row.horse_name}（${row.popularity}番人気） ${resultLabel(row)}`
    );
  }
}

function printNoRecords(): void {
  console.log(`記録はまだありません。${LONGSHOT_POLICY.recordStartDate} 以降のレースについて、`);
  console.log(
    `発走前に \`bun start predict --race <id>\` を実行するか、\`bun start import-results ${RESULT_FETCH_POLICY.saveDir}\` で結果を取り込むと記録が始まります。`
  );
}

export function displayLongshotReport(summary: LongshotSummary): void {
  const { candidates, others } = summary;
  console.log(`📒 穴馬候補の成績${LONGSHOT_DEFINITION}\n`);

  const total = [candidates, others].map(g => g.runners + g.pending + g.notRun);
  if (total[0] + total[1] === 0) {
    printNoRecords();
    return;
  }

  console.log('              頭数   勝ち    勝率   3着以内   単勝回収率   複勝回収率');
  console.log(statsLine('候補          ', candidates));
  console.log(statsLine('候補以外      ', others));
  console.log(
    `\n候補の内訳: 集計 ${candidates.runners}頭 / 結果待ち ${candidates.pending}頭 / 出走せず ${candidates.notRun}頭（うち結果を取り込む前の記録 ${summary.candidatesBeforeResult}頭）`
  );
  if (summary.unknownPayouts > 0) {
    console.log(
      `\n⚠️ 払戻の分からない記録が ${summary.unknownPayouts} 頭あり、回収率は低めに出ています。結果ページを取り込み直すと直ります: bun start import-results ${RESULT_FETCH_POLICY.saveDir}`
    );
  }
  console.log('');
  printCaution(candidates);
  printCandidateList(summary.candidateRows);
}
