/**
 * `predict` の「穴馬候補」の欄と記録
 *
 * @remarks
 * 選び方そのものは差し替える。本物のモデルを通すテストは `Longshots.e2e.test.ts`。
 */

import { describe, it, expect, beforeEach, afterEach, spyOn, jest } from 'bun:test';
import { Predict } from '@/commands/Predict';
import { MachineLearningModel, type LongshotResult } from '@/models/MachineLearningModel';
import { LongshotRecordAggregateRepository } from '@/repositories/aggregates/LongshotRecordAggregateRepository';
import { LongshotRecordQueryRepository } from '@/repositories/queries/LongshotRecordQueryRepository';
import { seedSyntheticRaces } from '@/test/helpers/syntheticRaces';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';

describe('predict の穴馬候補', () => {
  let testDb: TestDatabase;
  let lines: string[];
  /** 発走前のレース（開始日以降） */
  let upcoming: number;
  /** 結果が登録済みのレース（開始日以降） */
  let finished: number;
  /** 開始日より前のレース */
  let early: number;

  beforeEach(() => {
    testDb = createTestDb('predict-longshots');
    const after = seedSyntheticRaces(testDb, {
      races: 4,
      horsesPerRace: 8,
      startDate: '2026-12-27',
      resultRaces: 3,
      seed: 3
    });
    [finished, upcoming] = [after.raceIds[2], after.raceIds[3]];
    early = after.raceIds[0];
    testDb.db.run("UPDATE races SET race_date = '2026-12-20' WHERE id = ?", [early]);
    lines = [];
    const capture = (...args: unknown[]) => {
      lines.push(args.join(' '));
    };
    spyOn(console, 'log').mockImplementation(capture);
    spyOn(console, 'error').mockImplementation(capture);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    testDb.cleanup();
  });

  /** そのレースの6〜8番人気を評価した結果を、選び方の代わりに返させる */
  function stubRatings(raceId: number, candidateShare: number): void {
    const rows = testDb.db
      .query<{ horse_id: number; horse_number: number; popularity: number }, [number]>(
        'SELECT horse_id, horse_number, popularity FROM race_entries WHERE race_id = ? AND popularity >= 6 ORDER BY popularity'
      )
      .all(raceId);
    const result: LongshotResult = {
      available: true,
      ratings: rows.map((row, i) => ({
        horseId: row.horse_id,
        horseName: `穴${row.horse_number}`,
        horseNumber: row.horse_number,
        popularity: row.popularity,
        topShare: i === 0 ? candidateShare : 0.5,
        isCandidate: i === 0 && candidateShare <= 0.05
      }))
    };
    spyOn(MachineLearningModel.prototype, 'rateLongshots').mockReturnValue(result);
  }

  async function predict(raceId: number): Promise<string> {
    lines = [];
    await new Predict(testDb.db).execute({ race: String(raceId) });
    return lines.join('\n');
  }

  const records = () => new LongshotRecordQueryRepository(testDb.db).getRecords();

  it('候補を出し、6番人気以下の全頭を記録して、再実行で置き換える', async () => {
    stubRatings(upcoming, 0.021);
    const first = await predict(upcoming);

    expect(first).toContain('番人気）: 評価は過去の人気薄の上位2.1%');
    expect(first).toContain('bun start longshots');
    expect(first).toContain('馬番 馬名');
    expect(records().map(r => [r.is_candidate, r.before_result])).toEqual([[1, 1], [0, 1], [0, 1]]);

    stubRatings(upcoming, 0.3);
    await predict(upcoming);

    expect(records()).toHaveLength(3);
    expect(records().every(r => r.is_candidate === 0)).toBe(true);
  });

  it('候補の有無で、印と買い目の表示は変わらない', async () => {
    const beforePicks = (text: string) => text.slice(0, text.indexOf('💎'));
    stubRatings(upcoming, 0.01);
    const withCandidate = await predict(upcoming);
    stubRatings(upcoming, 0.4);
    const without = await predict(upcoming);

    expect(without).toContain('該当なし');
    expect(beforePicks(without)).toContain('買い目の判定');
    expect(beforePicks(without)).toBe(beforePicks(withCandidate));
  });

  it('人気が無いなど選べないときは理由を出し、記録しない', async () => {
    spyOn(MachineLearningModel.prototype, 'rateLongshots').mockReturnValue({
      available: false,
      reason: 'noPopularity',
      trainingRaces: 0
    });

    expect(await predict(upcoming)).toContain('人気が出ていないため選べません');
    expect(records()).toHaveLength(0);
  });

  it('人気の分からない馬がいるレースは、候補を出して記録しない', async () => {
    stubRatings(upcoming, 0.021);
    testDb.db.run('UPDATE race_entries SET popularity = NULL WHERE race_id = ? AND popularity = 1', [upcoming]);
    const output = await predict(upcoming);

    expect(output).toContain('評価は過去の人気薄の上位2.1%');
    expect(output).toContain('人気の分からない馬がいるので、まだ記録には残しません');
    expect(records()).toHaveLength(0);
  });

  it('結果のあるレースと開始日より前のレースは記録せず、前の記録も変えない', async () => {
    const repo = new LongshotRecordAggregateRepository(testDb.db);
    for (const raceId of [finished, early]) {
      stubRatings(raceId, 0.01);
      const horse = testDb.db
        .query<{ horse_id: number }, [number]>('SELECT horse_id FROM race_entries WHERE race_id = ? LIMIT 1')
        .get(raceId);
      repo.replaceForRace(raceId, [{ horseId: horse!.horse_id, popularity: 9, topShare: 0.9, isCandidate: false }], true);
    }
    const stored = records();

    stubRatings(finished, 0.01);
    expect(await predict(finished)).toContain('結果が登録済みのレース');
    stubRatings(early, 0.01);
    const earlyOutput = await predict(early);

    expect(earlyOutput).toContain('2026-12-21 より前');
    expect(earlyOutput).not.toContain('結果が登録済み');
    expect(records()).toEqual(stored);
  });

  it('評価が例外を投げても、予測と買い目の表示は残る', async () => {
    spyOn(MachineLearningModel.prototype, 'rateLongshots').mockImplementation(() => {
      throw new Error('評価の失敗');
    });
    const output = await predict(upcoming);

    expect(output).toContain('買い目の判定');
    expect(output).toContain('評価できませんでした: 評価の失敗');
    expect(output).not.toContain('予測に失敗');
  });

  it('記録に失敗しても、候補は表示する', async () => {
    stubRatings(upcoming, 0.01);
    spyOn(LongshotRecordAggregateRepository.prototype, 'replaceForRace').mockImplementation(() => {
      throw new Error('書き込みの失敗');
    });
    const output = await predict(upcoming);

    expect(output).toContain('評価は過去の人気薄の上位1.0%');
    expect(output).toContain('記録に失敗しました: 書き込みの失敗');
  });
});
