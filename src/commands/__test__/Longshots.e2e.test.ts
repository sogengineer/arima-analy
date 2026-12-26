/**
 * 穴馬候補 E2E（合成データ・本物のモデル）
 *
 * @remarks
 * 学習に時間がかかるので DB の用意は1回だけにし、記録を積み上げる流れは1つのテストで通す。
 */

import { describe, it, expect, beforeAll, afterAll, spyOn, jest } from 'bun:test';
import { Predict } from '@/commands/Predict';
import { TrackLongshots } from '@/commands/TrackLongshots';
import { LONGSHOT_POLICY } from '@/constants/LongshotConstants';
import { LongshotRecordQueryRepository } from '@/repositories/queries/LongshotRecordQueryRepository';
import { seedSyntheticRaces } from '@/test/helpers/syntheticRaces';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';

const HORSES = 8;
const LONGSHOTS_PER_RACE = HORSES - LONGSHOT_POLICY.minPopularity + 1;
const RACES_PER_DAY = 12;
/** 開始日より前の開催日数。学習に要るレース数を超える最小の日数 */
const EARLY_DAYS = Math.ceil(LONGSHOT_POLICY.minTrainingRaces / RACES_PER_DAY) + 1;
const EARLY_RACES = EARLY_DAYS * RACES_PER_DAY;

/** 開始日から `days` 日ずらした日付 */
function fromStart(days: number): string {
  const date = new Date(`${LONGSHOT_POLICY.recordStartDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

describe('穴馬候補 E2E', () => {
  let testDb: TestDatabase;
  let lines: string[] = [];
  /** 開始日以降で、結果を取り込み済みのレース */
  let imported: number[];
  /** 発走前のレース */
  let upcoming: number;

  beforeAll(() => {
    testDb = createTestDb('longshots-e2e');
    const { raceIds } = seedSyntheticRaces(testDb, {
      races: EARLY_RACES + 3,
      horsesPerRace: HORSES,
      // 出走馬が少ないと1頭の戦績が長くなり、特徴量の計算が遅くなる
      horsePool: 400,
      racesPerDay: RACES_PER_DAY,
      marketShape: 'resultPageOnly',
      startDate: fromStart(-EARLY_DAYS),
      intervalDays: 1,
      resultRaces: EARLY_RACES + 2,
      seed: 31
    });
    imported = raceIds.slice(EARLY_RACES, EARLY_RACES + 2);
    upcoming = raceIds[EARLY_RACES + 2];
    // 結果ページの取り込み済みは開催表記の有無で決まる。開始日より前にも付ける
    testDb.db.run("UPDATE races SET kaisai_label = '1回中山1日' WHERE id <= ?", [imported[1]]);
    spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.join(' '));
    });
  });

  afterAll(() => {
    jest.restoreAllMocks();
    testDb.cleanup();
  });

  const records = () => new LongshotRecordQueryRepository(testDb.db).getRecords();
  const recordsOf = (raceId: number) => records().filter(r => r.race_id === raceId);

  function longshots(): string {
    lines = [];
    new TrackLongshots(testDb.db).execute();
    return lines.join('\n');
  }

  it('predict が発走前の人気薄を全頭記録し、longshots が取り込み済みのレースだけを1回足す', async () => {
    await new Predict(testDb.db).execute({ race: String(upcoming) });

    expect(lines.join('\n')).toContain('💎 穴馬候補');
    expect(recordsOf(upcoming)).toHaveLength(LONGSHOTS_PER_RACE);
    expect(recordsOf(upcoming).every(r => r.before_result === 1)).toBe(true);

    // longshots は開始日以降の取り込み済みレースだけを足し、predict の記録は上書きしない
    const predicted = recordsOf(upcoming);
    const output = longshots();

    expect(output).toContain('結果を取り込み済みのレース 2 件を評価して');
    expect(output).toContain('候補以外');
    expect(records()).toHaveLength(LONGSHOTS_PER_RACE * 3);
    expect(imported.flatMap(recordsOf).every(r => r.before_result === 0)).toBe(true);
    expect(recordsOf(upcoming)).toEqual(predicted);

    // 2回目は評価せず、記録も増えない
    const stored = records();
    const again = longshots();

    expect(again).not.toContain('評価して');
    expect(again).toContain('📒 穴馬候補の成績');
    expect(records()).toEqual(stored);
  }, 240_000);
});
