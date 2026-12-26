/** 走破タイム評価の取得と as-of */

import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';
import { FeatureBuilder } from '@/features/FeatureBuilder';
import { FinishTimeQueryRepository } from '@/repositories/queries/FinishTimeQueryRepository';

const TARGET_DATE = '2024-06-01';

let testDb: TestDatabase;
let targetRaceId: number;

/** 2頭立てのレースを足す。時計を渡さなければ未確定 */
function addRace(raceDate: string, raceNumber: number, timesMs?: [number, number]): number {
  const race = testDb.raceRepo.insertRace({
    raceDate,
    venue: '中山',
    raceNumber,
    raceName: `時計${raceDate}-${raceNumber}`,
    raceType: '芝',
    distance: 2000,
    totalHorses: 2
  });
  ['時計馬A', '時計馬B'].forEach((horseName, i) => {
    const entry = testDb.raceRepo.insertRaceEntry(race.id, {
      horseName,
      sireName: '時計父',
      mareName: `時計母${i}`,
      jockeyName: `時計騎手${i}`,
      horseNumber: i + 1
    });
    if (!timesMs) return;
    testDb.raceRepo.insertRaceResult(entry.id, {
      finishPosition: timesMs[i] === Math.min(...timesMs) ? 1 : 2,
      finishStatus: '完走',
      finishTimeMs: timesMs[i]
    });
  });
  return race.id;
}

beforeAll(() => {
  testDb = createTestDb('speed-features');
  ['時計馬A', '時計馬B'].forEach((name, i) => {
    testDb.horseRepo.insertHorseWithBloodline({
      name,
      birthYear: 2020,
      sex: '牡',
      sire: '時計父',
      mare: `時計母${i}`
    });
  });
  // 期間より前の結果は逆の力関係にしておく
  addRace('2023-01-01', 1, [125000, 120000]);
  addRace('2024-01-06', 1, [120000, 121000]);
  addRace('2024-02-03', 1, [119000, 120500]);
  targetRaceId = addRace(TARGET_DATE, 1);
});

afterAll(() => {
  testDb.cleanup();
});

function snapshot() {
  return {
    times: new FinishTimeQueryRepository(testDb.db).getFinishTimesAsOf(TARGET_DATE, '2023-06-01'),
    ratings: new FeatureBuilder(testDb.db)
      .buildForRace(targetRaceId)
      ?.rows.map(r => r.features.speedRating)
  };
}

describe('走破タイム評価', () => {
  it('期間内の結果だけから、速い馬を高くする', () => {
    const { times, ratings } = snapshot();
    const [a, b] = ratings ?? [];

    expect(times).toHaveLength(4);
    expect(a).toBeGreaterThan(b);
  });

  it('同日と未来の走破タイムを足しても値は変わらない', () => {
    const before = snapshot();
    addRace(TARGET_DATE, 2, [130000, 118000]);
    addRace('2024-07-01', 1, [130000, 118000]);

    expect(snapshot()).toEqual(before);
  });

  it('海外の遅い過去走を足しても、全頭の値は変わらない', () => {
    const before = snapshot().ratings;
    const race = testDb.raceRepo.insertRace({
      raceDate: '2024-03-01',
      venue: '英',
      raceNumber: 1,
      raceName: '架空海外レース',
      raceType: '芝',
      distance: 2000
    });
    const entry = testDb.raceRepo.insertRaceEntry(race.id, {
      horseName: '時計馬A',
      sireName: '時計父',
      mareName: '時計母0',
      jockeyName: '時計騎手0',
      horseNumber: 1
    });
    testDb.raceRepo.insertRaceResult(entry.id, {
      finishPosition: 5,
      finishStatus: '完走',
      finishTimeMs: 180000
    });

    expect(snapshot().ratings).toEqual(before);
  });
});
