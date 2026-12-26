/**
 * 穴馬候補の評価の記録を書き込むリポジトリ
 *
 * @remarks
 * 結果を取り込んだレースの記録を書き換えないようにするのは、呼び出し側の責務。
 */

import type { Database } from 'bun:sqlite';
import { queryBuilder, runStatement, selectRow } from '@/database/QueryRunner';

export interface LongshotRecordInput {
  horseId: number;
  popularity: number;
  topShare: number;
  isCandidate: boolean;
}

export class LongshotRecordAggregateRepository {
  constructor(private readonly db: Database) {}

  /** そのレースの記録を、渡したものに置き換える。同じレースに出走の無い馬は例外にする */
  replaceForRace(raceId: number, records: readonly LongshotRecordInput[], beforeResult: boolean): void {
    this.db.transaction(() => {
      this.deleteForRace(raceId);
      for (const record of records) this.insert(raceId, record, beforeResult);
    })();
  }

  private deleteForRace(raceId: number): void {
    runStatement(
      this.db,
      queryBuilder
        .deleteFrom('longshot_records')
        .where('entry_id', 'in', eb => eb.selectFrom('race_entries').select('id').where('race_id', '=', raceId))
        .compile()
    );
  }

  private insert(raceId: number, record: LongshotRecordInput, beforeResult: boolean): void {
    const entry = selectRow(
      this.db,
      queryBuilder
        .selectFrom('race_entries')
        .select('id')
        .where('race_id', '=', raceId)
        .where('horse_id', '=', record.horseId)
        .compile()
    );
    if (!entry) throw new Error(`レース ${raceId} に出走の無い馬です: ${record.horseId}`);
    runStatement(
      this.db,
      queryBuilder
        .insertInto('longshot_records')
        .values({
          entry_id: entry.id,
          popularity: record.popularity,
          top_share: record.topShare,
          is_candidate: Number(record.isCandidate),
          before_result: Number(beforeResult)
        })
        .compile()
    );
  }
}
