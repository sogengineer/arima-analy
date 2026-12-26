import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';
import { LongshotRecordAggregateRepository } from '@/repositories/aggregates/LongshotRecordAggregateRepository';
import { ResultReconcileRepository } from '@/repositories/aggregates/ResultReconcileRepository';

describe('ResultReconcileRepository と穴馬候補の記録', () => {
  let testDb: TestDatabase;
  let records: LongshotRecordAggregateRepository;
  let repository: ResultReconcileRepository;
  let horseId: number;
  beforeEach(() => {
    testDb = createTestDb('reconcile-longshot');
    records = new LongshotRecordAggregateRepository(testDb.db);
    repository = new ResultReconcileRepository(testDb.db);
    horseId = testDb.horseRepo.insertHorseWithBloodline({ name: '対象馬', sire: '父', mare: '母' }).id;
  });
  afterEach(() => { testDb.cleanup(); });

  function addRace(raceNumber: number): number {
    return testDb.raceRepo.insertRace({
      raceDate: '2025-12-01', venue: '中山', raceName: `レース${raceNumber}`,
      raceNumber, raceType: '芝', distance: 2000
    }).id;
  }

  function addEntry(raceId: number) {
    return testDb.raceRepo.insertRaceEntry(raceId, {
      horseName: '対象馬', sireName: '父', mareName: '母', jockeyName: '騎手', horseNumber: 1
    });
  }

  function addRecord(raceId: number, topShare: number): void {
    records.replaceForRace(raceId, [{ horseId, popularity: 8, topShare, isCandidate: false }], true);
  }

  const saved = () => testDb.db.query(
    `SELECT e.race_id, l.top_share FROM longshot_records l JOIN race_entries e ON e.id = l.entry_id`
  ).all();

  it('出走していない馬の出走を消すとき、記録も消す', () => {
    const raceId = addRace(1);
    testDb.raceRepo.insertRaceResult(addEntry(raceId).id, { finishPosition: 1 });
    addRecord(raceId, 0.5);

    repository.removeNonStarterResults(raceId, [horseId + 1]);

    expect(testDb.db.query('SELECT * FROM longshot_records').all()).toEqual([]);
  });

  it('消す出走の記録は、正しいレースの出走へ引き継ぐ', () => {
    const wrong = addRace(1);
    const right = addRace(2);
    addEntry(wrong);
    addEntry(right);
    addRecord(wrong, 0.2);

    repository.consolidateSameDayEntries(right, horseId);

    expect(saved()).toEqual([{ race_id: right, top_share: 0.2 }]);
  });

  it('正しいレースの出走にある記録は上書きしない', () => {
    const wrong = addRace(1);
    const right = addRace(2);
    addEntry(wrong);
    addEntry(right);
    addRecord(wrong, 0.2);
    addRecord(right, 0.7);

    repository.consolidateSameDayEntries(right, horseId);

    expect(saved()).toEqual([{ race_id: right, top_share: 0.7 }]);
  });

  it('出走を移したときは記録が残る', () => {
    const wrong = addRace(1);
    const right = addRace(2);
    addEntry(wrong);
    addRecord(wrong, 0.2);

    repository.consolidateSameDayEntries(right, horseId);

    expect(saved()).toEqual([{ race_id: right, top_share: 0.2 }]);
  });
});
