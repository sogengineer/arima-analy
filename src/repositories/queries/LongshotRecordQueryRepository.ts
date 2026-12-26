/**
 * 穴馬候補の記録と、記録の対象になるレースを読むリポジトリ
 *
 * @remarks
 * 集計や分類は呼び出し側の責務で、ここは行をそのまま返す。
 * 開催表記（kaisai_label）を入れるのは、結果ページの全頭を読めた取り込みだけなので、
 * 取り込み済みかはこれで見分ける。
 */

import type { Database } from 'bun:sqlite';
import { queryBuilder, selectRows } from '@/database/QueryRunner';
import type { RaceResultsTable } from '@/database/schema';

export interface LongshotRecordRow {
  race_id: number;
  race_date: string;
  venue_name: string;
  race_number: number | null;
  race_name: string;
  result_imported: 0 | 1;
  total_horses: number | null;
  horse_name: string;
  horse_number: number;
  popularity: number;
  top_share: number;
  is_candidate: number;
  before_result: number;
  finish_position: number | null;
  finish_status: RaceResultsTable['finish_status'];
  final_win_odds: number | null;
  final_place_odds: number | null;
}

export class LongshotRecordQueryRepository {
  constructor(private readonly db: Database) {}

  /**
   * 結果ページを取り込み済みで、記録がまだ1件も無いレース（日付順、同日はID順）
   *
   * @remarks
   * 人気薄のいないレースは記録するものが無いので含めない。
   */
  getUnrecordedRaces(sinceDate: string, minPopularity: number): { id: number; race_date: string }[] {
    return selectRows(
      this.db,
      queryBuilder
        .selectFrom('races as r')
        .select(['r.id', 'r.race_date'])
        .where('r.kaisai_label', 'is not', null)
        .where('r.race_date', '>=', sinceDate)
        .where(eb =>
          eb.exists(
            eb
              .selectFrom('race_entries as re')
              .select('re.id')
              .whereRef('re.race_id', '=', 'r.id')
              .where('re.popularity', '>=', minPopularity)
          )
        )
        .where(eb =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('longshot_records as lr')
                .innerJoin('race_entries as re', 're.id', 'lr.entry_id')
                .select('lr.id')
                .whereRef('re.race_id', '=', 'r.id')
            )
          )
        )
        .orderBy('r.race_date')
        .orderBy('r.id')
        .compile()
    );
  }

  /** すべての記録と、そのレースの結果（新しい順）。結果の行が無い記録も返す */
  getRecords(): LongshotRecordRow[] {
    return selectRows(
      this.db,
      queryBuilder
        .selectFrom('longshot_records as lr')
        .innerJoin('race_entries as re', 're.id', 'lr.entry_id')
        .innerJoin('races as r', 'r.id', 're.race_id')
        .innerJoin('venues as v', 'v.id', 'r.venue_id')
        .innerJoin('horses as h', 'h.id', 're.horse_id')
        .leftJoin('race_results as rr', 'rr.entry_id', 're.id')
        .select(eb => [
          'r.id as race_id',
          'r.race_date',
          'v.name as venue_name',
          'r.race_number',
          'r.race_name',
          eb('r.kaisai_label', 'is not', null).$castTo<0 | 1>().as('result_imported'),
          'r.total_horses',
          'h.name as horse_name',
          're.horse_number',
          'lr.popularity',
          'lr.top_share',
          'lr.is_candidate',
          'lr.before_result',
          'rr.finish_position',
          'rr.finish_status',
          'rr.final_win_odds',
          'rr.final_place_odds'
        ])
        .orderBy('r.race_date', 'desc')
        .orderBy('v.name')
        .orderBy('r.race_number')
        .orderBy('lr.top_share')
        .compile()
    );
  }
}
