import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';
import { LongshotRecordAggregateRepository } from '@/repositories/aggregates/LongshotRecordAggregateRepository';
import { LongshotRecordQueryRepository } from '@/repositories/queries/LongshotRecordQueryRepository';
import type { ResultImportData } from '@/types/HorseData';

interface RunnerSeed {
  name: string;
  popularity: number;
  result?: ResultImportData;
}

describe('LongshotRecordQueryRepository', () => {
  let testDb: TestDatabase;
  let records: LongshotRecordAggregateRepository;
  let repository: LongshotRecordQueryRepository;
  beforeEach(() => {
    testDb = createTestDb('longshot-query');
    records = new LongshotRecordAggregateRepository(testDb.db);
    repository = new LongshotRecordQueryRepository(testDb.db);
  });
  afterEach(() => { testDb.cleanup(); });

  function addRace(
    { raceDate, raceNumber, imported = true }: { raceDate: string; raceNumber: number; imported?: boolean },
    runners: RunnerSeed[]
  ) {
    const race = testDb.raceRepo.insertRace({
      raceDate, venue: '中山', raceName: `レース${raceNumber}`, raceNumber, raceType: '芝', distance: 2000,
      kaisaiLabel: imported ? '5回中山1日' : undefined
    });
    const horseIds = runners.map((runner, index) => {
      const horse = testDb.horseRepo.insertHorseWithBloodline({ name: runner.name, sire: '父', mare: '母' });
      const entry = testDb.raceRepo.insertRaceEntry(race.id, {
        horseName: runner.name, sireName: '父', mareName: '母', jockeyName: '騎手',
        horseNumber: index + 1, popularity: runner.popularity
      });
      if (runner.result) testDb.raceRepo.insertRaceResult(entry.id, runner.result);
      return horse.id;
    });
    return { raceId: race.id, horseIds };
  }

  it('開始日より前・記録済み・結果ページ未取り込み・人気薄なしのレースは出さない', () => {
    addRace({ raceDate: '2025-11-30', raceNumber: 1 }, [{ name: '開始前', popularity: 8 }]);
    const recorded = addRace({ raceDate: '2025-12-01', raceNumber: 1 }, [{ name: '記録済み', popularity: 8 }]);
    records.replaceForRace(
      recorded.raceId, [{ horseId: recorded.horseIds[0], popularity: 8, topShare: 0.5, isCandidate: false }], true
    );
    addRace({ raceDate: '2025-12-01', raceNumber: 2, imported: false }, [{ name: '未取込', popularity: 8 }]);
    addRace({ raceDate: '2025-12-01', raceNumber: 3 }, [{ name: '人気馬', popularity: 5 }]);
    const later = addRace({ raceDate: '2025-12-08', raceNumber: 1 }, [{ name: '後日', popularity: 6 }]);
    const earlier = addRace({ raceDate: '2025-12-01', raceNumber: 4 }, [{ name: '対象', popularity: 6 }]);

    expect(repository.getUnrecordedRaces('2025-12-01', 6)).toEqual([
      { id: earlier.raceId, race_date: '2025-12-01' },
      { id: later.raceId, race_date: '2025-12-08' }
    ]);
  });

  it('結果待ち・結果の行なし・中止・1着の記録を、新しい順に返す', () => {
    const done = addRace({ raceDate: '2025-12-01', raceNumber: 2 }, [
      { name: '勝馬', popularity: 7, result: { finishPosition: 1, finalWinOdds: 35.2, finalPlaceOdds: 6.1 } },
      { name: '中止馬', popularity: 8, result: { finishStatus: '中止' } },
      { name: '取消馬', popularity: 9 }
    ]);
    const waiting = addRace({ raceDate: '2025-12-08', raceNumber: 1, imported: false }, [
      { name: '待ち馬', popularity: 10 }
    ]);
    records.replaceForRace(done.raceId, [
      { horseId: done.horseIds[0], popularity: 7, topShare: 0.3, isCandidate: false },
      { horseId: done.horseIds[1], popularity: 8, topShare: 0.2, isCandidate: false },
      { horseId: done.horseIds[2], popularity: 9, topShare: 0.04, isCandidate: true }
    ], false);
    records.replaceForRace(
      waiting.raceId, [{ horseId: waiting.horseIds[0], popularity: 10, topShare: 0.9, isCandidate: false }], true
    );

    const rows = repository.getRecords();

    expect(rows.map(row => row.horse_name)).toEqual(['待ち馬', '取消馬', '中止馬', '勝馬']);
    expect(rows[0]).toMatchObject({ result_imported: 0, before_result: 1, finish_status: null });
    expect(rows[1]).toMatchObject({ result_imported: 1, is_candidate: 1, finish_position: null, finish_status: null });
    expect(rows[2]).toMatchObject({ finish_position: null, finish_status: '中止' });
    expect(rows[3]).toEqual({
      race_id: done.raceId, race_date: '2025-12-01', venue_name: '中山', race_number: 2, race_name: 'レース2',
      result_imported: 1, total_horses: null, horse_name: '勝馬', horse_number: 1, popularity: 7, top_share: 0.3,
      is_candidate: 0, before_result: 0, finish_position: 1, finish_status: '完走',
      final_win_odds: 35.2, final_place_odds: 6.1
    });
  });
});
