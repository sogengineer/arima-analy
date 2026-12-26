/**
 * 穴馬候補の評価を記録に残すかの判断と保存
 */

import { LONGSHOT_POLICY } from '@/constants/LongshotConstants';
import type { LongshotRating } from '@/models/MachineLearningModel';
import type { LongshotRecordAggregateRepository } from '@/repositories/aggregates/LongshotRecordAggregateRepository';
import type { RaceQueryRepository } from '@/repositories/queries/RaceQueryRepository';

export type RecordingOutcome =
  | { status: 'recorded' | 'beforeStartDate' | 'resultRegistered' | 'popularityMissing' }
  | { status: 'failed'; reason: string };

export interface RecordingRepositories {
  raceRepo: RaceQueryRepository;
  recordRepo: LongshotRecordAggregateRepository;
}

/**
 * `predict` の評価を、結果を取り込む前の記録として残す
 *
 * @remarks
 * 失敗は例外にせず返す。記録できなくても、選んだ候補は表示したいため。
 */
export function recordPrediction(
  { raceRepo, recordRepo }: RecordingRepositories,
  race: { id: number; race_date: string },
  ratings: readonly LongshotRating[]
): RecordingOutcome {
  if (race.race_date < LONGSHOT_POLICY.recordStartDate) return { status: 'beforeStartDate' };
  try {
    const resultRegistered = raceRepo
      .getRaceResults(race.id)
      .some(result => result.finish_position !== null);
    if (resultRegistered) return { status: 'resultRegistered' };
    // 一部の馬だけ記録するとレースが記録済みになり、残りの馬が後から足されない
    const popularityMissing = raceRepo.getRaceMarketData(race.id).some(entry => entry.popularity === null);
    if (popularityMissing) return { status: 'popularityMissing' };
    recordRepo.replaceForRace(race.id, ratings, true);
    return { status: 'recorded' };
  } catch (error) {
    return { status: 'failed', reason: error instanceof Error ? error.message : String(error) };
  }
}
