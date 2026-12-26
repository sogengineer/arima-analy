/**
 * 穴馬候補の記録と成績のコマンド
 *
 * @remarks
 * 結果を取り込み済みで未記録のレースを評価して記録に足してから、成績を表示する。
 * 評価は対象の日より前の結果だけで学習するので、取り込んだあとに計算しても結果は混ざらない。
 */

import { LONGSHOT_POLICY } from '@/constants/LongshotConstants';
import { DatabaseConnection } from '@/database/DatabaseConnection';
import { MachineLearningModel } from '@/models/MachineLearningModel';
import { LongshotRecordAggregateRepository } from '@/repositories/aggregates/LongshotRecordAggregateRepository';
import { LongshotRecordQueryRepository } from '@/repositories/queries/LongshotRecordQueryRepository';
import { displayLongshotReport, unavailableMessage } from './longshots/display';
import { summarizeLongshots } from './longshots/summary';

export class TrackLongshots {
  private readonly connection: DatabaseConnection | null;
  private readonly recordQuery: LongshotRecordQueryRepository;
  private readonly recordRepo: LongshotRecordAggregateRepository;
  private readonly ml: MachineLearningModel;

  constructor(externalDb?: ReturnType<DatabaseConnection['getConnection']>) {
    let db = externalDb;
    this.connection = null;
    if (!db) {
      this.connection = new DatabaseConnection();
      db = this.connection.getConnection();
    }
    this.recordQuery = new LongshotRecordQueryRepository(db);
    this.recordRepo = new LongshotRecordAggregateRepository(db);
    this.ml = new MachineLearningModel(db);
  }

  execute(): void {
    try {
      this.recordImportedRaces();
      displayLongshotReport(summarizeLongshots(this.recordQuery.getRecords()));
    } catch (error) {
      console.error('❌ 穴馬候補の成績の表示に失敗:', error);
    } finally {
      this.close();
    }
  }

  /** 失敗しても、記録済みの成績は表示する */
  private recordImportedRaces(): void {
    try {
      const races = this.recordQuery.getUnrecordedRaces(
        LONGSHOT_POLICY.recordStartDate,
        LONGSHOT_POLICY.minPopularity
      );
      if (races.length === 0) return;

      console.log(`📝 結果を取り込み済みのレース ${races.length} 件を評価して、記録に足しています...`);
      this.reportUnrated(races.map(race => this.recordRace(race.id)));
    } catch (error) {
      console.error('❌ 記録の追加に失敗:', error);
    }
  }

  /** @returns 評価できなかったときは、その理由 */
  private recordRace(raceId: number): string | null {
    const result = this.ml.rateLongshots(raceId);
    if (!result) return null;
    if (!result.available) return unavailableMessage(result);
    this.recordRepo.replaceForRace(raceId, result.ratings, false);
    return null;
  }

  private reportUnrated(reasons: readonly (string | null)[]): void {
    const counts = new Map<string, number>();
    for (const reason of reasons) {
      if (reason !== null) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    for (const [reason, count] of counts) {
      console.log(`⚠️  ${count} 件のレースは評価できませんでした: ${reason}`);
    }
  }

  close(): void {
    this.ml.close();
    this.connection?.close();
  }
}
