import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';
import { LongshotRecordAggregateRepository } from '@/repositories/aggregates/LongshotRecordAggregateRepository';

describe('LongshotRecordAggregateRepository.replaceForRace', () => {
  let testDb: TestDatabase;
  let repository: LongshotRecordAggregateRepository;
  beforeEach(() => {
    testDb = createTestDb('longshot-record');
    repository = new LongshotRecordAggregateRepository(testDb.db);
  });
  afterEach(() => { testDb.cleanup(); });

  function addRace(raceNumber: number, names: string[]) {
    const race = testDb.raceRepo.insertRace({
      raceDate: '2025-12-01', venue: '中山', raceName: '対象レース',
      raceNumber, raceType: '芝', distance: 2000
    });
    const horseIds = names.map((name, index) => {
      const horse = testDb.horseRepo.insertHorseWithBloodline({ name, sire: '父', mare: '母' });
      testDb.raceRepo.insertRaceEntry(race.id, {
        horseName: name, sireName: '父', mareName: '母', jockeyName: '騎手', horseNumber: index + 1
      });
      return horse.id;
    });
    return { raceId: race.id, horseIds };
  }

  const record = (horseId: number, topShare = 0.5) => ({ horseId, popularity: 7, topShare, isCandidate: false });
  const saved = () => testDb.db.query(
    `SELECT e.race_id, e.horse_id, l.popularity, l.top_share, l.is_candidate, l.before_result
     FROM longshot_records l JOIN race_entries e ON e.id = l.entry_id ORDER BY e.race_id, e.horse_id`
  ).all();

  it('渡した内容を保存する', () => {
    const { raceId, horseIds } = addRace(1, ['馬A']);
    repository.replaceForRace(raceId, [{ horseId: horseIds[0], popularity: 8, topShare: 0.03, isCandidate: true }], true);

    expect(saved()).toEqual([
      { race_id: raceId, horse_id: horseIds[0], popularity: 8, top_share: 0.03, is_candidate: 1, before_result: 1 }
    ]);
  });

  it('同じレースの記録を置き換え、別のレースの記録は変えない', () => {
    const first = addRace(1, ['馬A', '馬B']);
    const second = addRace(2, ['馬C']);
    repository.replaceForRace(first.raceId, first.horseIds.map(id => record(id)), true);
    repository.replaceForRace(second.raceId, [record(second.horseIds[0])], true);

    repository.replaceForRace(first.raceId, [record(first.horseIds[1], 0.1)], false);

    expect(saved()).toMatchObject([
      { race_id: first.raceId, horse_id: first.horseIds[1], top_share: 0.1, before_result: 0 },
      { race_id: second.raceId, horse_id: second.horseIds[0], top_share: 0.5, before_result: 1 }
    ]);
  });

  it('そのレースに出走の無い馬は例外にし、元の記録を残す', () => {
    const first = addRace(1, ['馬A']);
    const second = addRace(2, ['馬B']);
    repository.replaceForRace(first.raceId, [record(first.horseIds[0])], true);
    const before = saved();

    expect(() => repository.replaceForRace(
      first.raceId, [record(first.horseIds[0], 0.1), record(second.horseIds[0])], true
    )).toThrow('出走の無い馬');
    expect(saved()).toEqual(before);
  });

  it('保存の途中で失敗したら元の記録を残す', () => {
    const { raceId, horseIds } = addRace(1, ['馬A']);
    repository.replaceForRace(raceId, [record(horseIds[0])], true);
    const before = saved();

    expect(() => repository.replaceForRace(raceId, [record(horseIds[0], 0)], true)).toThrow();
    expect(saved()).toEqual(before);
  });
});
