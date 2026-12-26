/**
 * 走破タイムの取得リポジトリ
 */

import type { Database } from 'bun:sqlite';
import { queryBuilder, selectRows } from '@/database/QueryRunner';

/** 着順の確定した走破タイム1件 */
export interface FinishTimeRow {
  race_id: number;
  race_date: string;
  venue_id: number;
  race_type: string | null;
  distance: number;
  horse_id: number;
  finish_position: number;
  finish_time_ms: number;
}

function finishTimesQuery(sinceDate: string, beforeDate: string) {
  return queryBuilder
    .selectFrom('race_results')
    .innerJoin('race_entries', 'race_entries.id', 'race_results.entry_id')
    .innerJoin('races', 'races.id', 'race_entries.race_id')
    .innerJoin('venues', 'venues.id', 'races.venue_id')
    .select([
      'races.id as race_id',
      'races.race_date',
      'races.venue_id',
      'races.race_type',
      'races.distance',
      'race_entries.horse_id'
    ])
    .select(eb => [
      eb.ref('race_results.finish_position').$notNull().as('finish_position'),
      eb.ref('race_results.finish_time_ms').$notNull().as('finish_time_ms')
    ])
    // 海外・地方はコースも馬場も違い、出馬表の過去走からは一部の馬の時計しか入らないので、速さを比べられない
    .where('venues.region', 'is not', null)
    .where('race_results.finish_position', 'is not', null)
    .where('race_results.finish_time_ms', 'is not', null)
    .where('races.race_date', '>=', sinceDate)
    .where('races.race_date', '<', beforeDate)
    .compile();
}

export class FinishTimeQueryRepository {
  constructor(private readonly db: Database) {}

  /**
   * @param beforeDate - as-of カットオフ日。この日付より前の結果のみ返す（同日は含めない）
   * @param sinceDate - この日付以降の結果のみ返す
   */
  getFinishTimesAsOf(beforeDate: string, sinceDate: string): FinishTimeRow[] {
    return selectRows(this.db, finishTimesQuery(sinceDate, beforeDate));
  }
}
