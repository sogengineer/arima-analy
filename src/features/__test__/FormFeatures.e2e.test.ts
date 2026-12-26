/** 近走・騎手・調教師・馬齢の特徴量（as-of） */

import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';
import { FeatureBuilder, popularityWinRate } from '@/features/FeatureBuilder';
import { raceHorseAges } from '@/features/featureMath';
import { HorseQueryRepository } from '@/repositories/queries/HorseQueryRepository';
import { JockeyQueryRepository } from '@/repositories/queries/JockeyQueryRepository';

const TARGET_DATE = '2024-06-01';

let testDb: TestDatabase;
let targetRaceId: number;
let horseIds: number[];

/** 2頭立てのレースを足す。結果を渡さなければ未確定 */
function addRace(
  raceDate: string,
  raceNumber: number,
  results?: { position: number; marginSeconds: number }[]
): number {
  const race = testDb.raceRepo.insertRace({
    raceDate,
    venue: '中山',
    raceNumber,
    raceName: `近走${raceDate}-${raceNumber}`,
    raceClass: 'オープン',
    raceType: '芝',
    distance: 2000,
    trackCondition: '良',
    totalHorses: 2
  });
  ['近走馬A', '近走馬B'].forEach((horseName, i) => {
    const entry = testDb.raceRepo.insertRaceEntry(race.id, {
      horseName,
      sireName: '近走父',
      mareName: `近走母${i}`,
      jockeyName: `近走騎手${i}`,
      frameNumber: i + 1,
      horseNumber: i + 1,
      assignedWeight: 55,
      popularity: i + 1
    });
    if (!results) return;
    testDb.raceRepo.insertRaceResult(entry.id, {
      finishPosition: results[i].position,
      finishStatus: '完走',
      marginSeconds: results[i].marginSeconds
    });
  });
  return race.id;
}

function idsOf(sql: string): number[] {
  return (testDb.db.prepare(sql).all() as { id: number }[]).map(r => r.id);
}

beforeAll(() => {
  testDb = createTestDb('form-features');
  ['近走馬A', '近走馬B'].forEach((name, i) => {
    testDb.horseRepo.insertHorseWithBloodline({
      name,
      birthYear: 2020,
      sex: '牡',
      sire: '近走父',
      mare: `近走母${i}`,
      trainer: `近走調教師${i}`
    });
  });
  const win = { position: 1, marginSeconds: 0 };
  addRace('2024-01-01', 1, [win, { position: 2, marginSeconds: 9 }]);
  addRace('2024-02-01', 1, [win, { position: 2, marginSeconds: 1 }]);
  targetRaceId = addRace(TARGET_DATE, 1);
  horseIds = idsOf('SELECT id FROM horses ORDER BY id');
});

afterAll(() => {
  testDb.cleanup();
});

function snapshot() {
  const horses = new HorseQueryRepository(testDb.db);
  const people = new JockeyQueryRepository(testDb.db);
  return {
    recent: horses.getRecentRacesAsOf(horseIds, TARGET_DATE, 3),
    jockeys: people.getJockeyWinRecordsAsOf(TARGET_DATE),
    trainers: people.getTrainerWinRecordsAsOf(TARGET_DATE)
  };
}

describe('近走・関係者の特徴量', () => {
  it('定義どおりに計算する', () => {
    const rows = new FeatureBuilder(testDb.db).buildForRace(targetRaceId)?.rows ?? [];
    const [a, b] = rows.map(r => r.features);
    const rates = [popularityWinRate(1), popularityWinRate(2)];

    expect(a.jockeyWinRate).toBeCloseTo((2 + 0.07 * 20) / 22, 10);
    expect(b.trainerWinRate).toBeCloseTo((0.07 * 20) / 22, 10);
    // 大敗は4秒で頭打ち
    expect(b.recentMarginMean).toBeCloseTo((4 + 1) / 2, 10);
    expect(a.recentMarketRating).toBeCloseTo(Math.log((rates[0] / (rates[0] + rates[1])) * 2), 10);
    expect(a.horseAge).toBe(4);
  });

  it('同日と未来の結果を足しても値は変わらない', () => {
    const before = snapshot();
    const results = [
      { position: 2, marginSeconds: 3 },
      { position: 1, marginSeconds: 0 }
    ];
    addRace(TARGET_DATE, 2, results);
    addRace('2024-07-01', 1, results);

    expect(before.jockeys.size).toBe(2);
    expect(before.trainers.size).toBe(2);
    expect(snapshot()).toEqual(before);
  });

  it('生年不明は分かる馬の平均、全馬不明は0', () => {
    expect(raceHorseAges('2024-06-01', [2020, null, 2018])).toEqual([4, 5, 6]);
    expect(raceHorseAges('2024-06-01', [null, null])).toEqual([0, 0]);
  });
});
