/**
 * import-results コマンドのテスト（実SQLite）
 */

import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ImportData } from '@/commands/ImportData';
import { ImportResults } from '@/commands/ImportResults';
import { LongshotRecordAggregateRepository } from '@/repositories/aggregates/LongshotRecordAggregateRepository';
import { ResultReconcileRepository } from '@/repositories/aggregates/ResultReconcileRepository';
import { LongshotRecordQueryRepository } from '@/repositories/queries/LongshotRecordQueryRepository';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';
import {
  buildResultPage,
  fixtureHorseId,
  fixtureHorseName,
  type RaceFixture
} from '@/test/helpers/resultPageHtml';
import type { ExtractedRaceData, HorseData, PreviousRaceResult } from '@/types/HorseData';

const DATE = '2025-04-06';

/** 同じ日・同じ会場の同名の2レース */
const RACES: RaceFixture[] = [
  {
    number: 1,
    payouts: [[1, '250']],
    runners: [
      { number: 1, horse: 1, place: '1', time: '1:10.0' },
      { number: 2, horse: 2, place: '2', time: '1:10.5' }
    ]
  },
  {
    number: 2,
    runners: [
      { number: 1, horse: 3, place: '1', time: '1:11.0' },
      { number: 2, horse: 4, place: '中止', time: '' }
    ]
  }
];

function previousRace(overrides: Partial<PreviousRaceResult> = {}): PreviousRaceResult {
  return {
    position: 'front', date: '2025年4月6日', track: '中山', raceName: '3歳未勝利', place: '1',
    totalHorses: 2, gateNumber: 1, popularity: 1, jockey: '架空 太郎', weight: 57,
    distance: '1200ダ', time: '1:11.0', trackCondition: '良', ...overrides
  };
}

function shutubaHorse(horse: number, previousRaces: PreviousRaceResult[] = []): HorseData {
  return {
    basicInfo: {
      name: fixtureHorseName(horse), jraHorseId: fixtureHorseId(horse), age: 3, sex: '牡',
      color: '', ownerName: '架空馬主', breederName: '架空牧場', trainerName: '架空 調教'
    },
    bloodline: { sire: `父${horse}`, mare: `母${horse}` },
    jockey: { name: '架空 太郎', weight: 57 },
    raceInfo: { frameNumber: 1, horseNumber: horse, assignedWeight: 57, winOdds: 4.5, popularity: 2 },
    record: { wins: 1, places: 0, shows: 0, runs: 3 },
    previousRaces
  };
}

describe('ImportResults', () => {
  let testDb: TestDatabase;
  let dir: string;

  beforeEach(() => {
    testDb = createTestDb('import-results');
    dir = mkdtempSync(join(tmpdir(), 'arima-results-'));
    spyOn(console, 'log').mockImplementation(() => {});
    spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    testDb.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  const dbPath = (): string => testDb.db.filename;

  function writePage(name: string, races: RaceFixture[], date?: string): string {
    const file = join(dir, name);
    writeFileSync(file, buildResultPage(races, date));
    return file;
  }

  async function importShutuba(horses: HorseData[], raceNumber = 2, date = DATE): Promise<void> {
    const data: ExtractedRaceData = {
      url: '', extractedAt: '', horseCount: horses.length, horses,
      raceInfo: {
        date, venue: '中山', raceNumber, raceName: '3歳未勝利', distance: 1200,
        trackCondition: '', courseType: 'ダート'
      }
    };
    const file = join(dir, 'shutuba.json');
    writeFileSync(file, JSON.stringify(data));
    await new ImportData(dbPath()).importExtractedJSON(file);
  }

  const rows = <T>(sql: string): T[] => testDb.db.prepare<T, []>(sql).all();

  /** [開催日, レース番号, 馬名] の一覧 */
  const entries = (): string[] =>
    rows<{ line: string }>(
      `SELECT r.race_date || ' ' || r.race_number || 'R ' || h.name AS line
         FROM race_entries e JOIN races r ON r.id = e.race_id JOIN horses h ON h.id = e.horse_id
        ORDER BY r.race_date, r.race_number, h.name`
    ).map(row => row.line);

  const expectedEntries = [
    `${DATE} 1R テストホース1`, `${DATE} 1R テストホース2`,
    `${DATE} 2R テストホース3`, `${DATE} 2R テストホース4`
  ];

  const counts = () =>
    rows<Record<string, number>>(
      `SELECT (SELECT count(*) FROM races) AS races, (SELECT count(*) FROM race_entries) AS entries,
              (SELECT count(*) FROM race_results) AS results,
              (SELECT total(runs) FROM horse_course_stats) AS courseRuns,
              (SELECT total(runs) FROM horse_track_stats) AS trackRuns`
    )[0];

  it('全レースの出走と着順・着差・払戻を取り込む', () => {
    new ImportResults(dbPath()).execute(writePage('a.html', RACES));

    expect(entries()).toEqual(expectedEntries);
    expect(counts()).toEqual({ races: 2, entries: 4, results: 4, courseRuns: 3, trackRuns: 3 });
    expect(
      rows(`SELECT finish_position AS pos, finish_status AS status, finish_time_ms AS ms,
                   margin_seconds AS margin, final_win_odds AS odds
              FROM race_results ORDER BY id LIMIT 2`)
    ).toEqual([
      { pos: 1, status: '完走', ms: 70000, margin: 0, odds: 2.5 },
      { pos: 2, status: '完走', ms: 70500, margin: 0.5, odds: null }
    ]);
    expect(rows('SELECT count(*) AS n FROM race_entries WHERE win_odds IS NOT NULL')).toEqual([{ n: 0 }]);
  });

  it('同じページを2回取り込んでも増えない', () => {
    const file = writePage('a.html', RACES);
    new ImportResults(dbPath()).execute(file);
    const first = counts();
    new ImportResults(dbPath()).execute(file);

    expect(counts()).toEqual(first);
  });

  it('ディレクトリは開催日の古い順に取り込み、結果ページでないファイルは飛ばして数える', () => {
    writePage('a.html', RACES, '2025年4月13日（日曜）');
    writePage('b.html', RACES);
    writeFileSync(join(dir, 'c.html'), '<html>出馬表</html>');
    const log = spyOn(console, 'log').mockImplementation(() => {});
    new ImportResults(dbPath()).execute(dir);

    expect(rows('SELECT race_date AS d FROM races ORDER BY id LIMIT 1')).toEqual([{ d: DATE }]);
    const output = log.mock.calls.flat().join('\n');
    expect(output).toContain('ページ: 2件 / レース: 4件 / 出走: 8件');
    expect(output).toContain('結果ページでないファイル 1件');
  });

  it('失敗したページは何も残さず、次のページへ進む', () => {
    const broken = RACES.map(race => ({ ...race, name: '失敗するレース' }));
    writePage('a.html', broken, '2025年3月30日（日曜）');
    writePage('b.html', RACES);
    testDb.db.exec(
      `CREATE TRIGGER fail_result BEFORE INSERT ON race_results
         WHEN (SELECT r.race_name FROM race_entries e JOIN races r ON r.id = e.race_id
                WHERE e.id = NEW.entry_id) = '失敗するレース'
       BEGIN SELECT RAISE(ABORT, 'テスト用の失敗'); END`
    );
    const error = spyOn(console, 'error').mockImplementation(() => {});

    new ImportResults(dbPath()).execute(dir);

    expect(error).toHaveBeenCalledTimes(1);
    expect(entries()).toEqual(expectedEntries);
    expect(counts()).toMatchObject({ races: 2, results: 4 });
  });

  it.each([
    ['着順の表記を読めない', '<td class="place">2</td>', '<td class="place">不明な表記</td>', 1],
    ['人気が分からない', '<td class="pop">1</td>', '<td class="pop"></td>', 2]
  ])('%s馬がいるレースは、読めるページを取り込み直すまで記録の対象にしない', (_, from, to, results) => {
    const file = writePage('a.html', RACES.slice(0, 1));
    const readable = buildResultPage(RACES.slice(0, 1));
    writeFileSync(file, readable.replace(from, to));
    const repository = new LongshotRecordQueryRepository(testDb.db);
    // 合成ページの人気は全馬1番人気なので、下限を1にする
    const unrecorded = () => repository.getUnrecordedRaces(DATE, 1);

    new ImportResults(dbPath()).execute(file);
    expect(counts()).toMatchObject({ races: 1, results });
    expect(unrecorded()).toEqual([]);

    writeFileSync(file, readable);
    new ImportResults(dbPath()).execute(file);
    expect(unrecorded()).toEqual([{ id: 1, race_date: DATE }]);
  });

  it('取り込み済みのレースは、出馬表や過去走をあとから取り込んでも取り込み済みのまま', async () => {
    new ImportResults(dbPath()).execute(writePage('a.html', RACES.slice(0, 1)));
    const [first] = rows<{ raceId: number; horseId: number }>(
      'SELECT race_id AS raceId, horse_id AS horseId FROM race_entries ORDER BY id LIMIT 1'
    );
    new LongshotRecordAggregateRepository(testDb.db).replaceForRace(
      first.raceId, [{ horseId: first.horseId, popularity: 1, topShare: 0.5, isCandidate: false }], false
    );
    const repository = new LongshotRecordQueryRepository(testDb.db);
    const imported = () => repository.getRecords().map(row => row.result_imported);
    expect(imported()).toEqual([1]);

    await importShutuba([shutubaHorse(1), shutubaHorse(2), shutubaHorse(9)], 1);
    expect(imported()).toEqual([1]);

    await importShutuba([shutubaHorse(8, [previousRace()])], 11, '2025-05-01');
    expect(imported()).toEqual([1]);
  });

  it('(a) 過去走が仮の番号で先に入っていても、結果ページの内容に直す', async () => {
    // テストホース3の過去走は仮の番号1（実際は2R）、ホース1は同名のためその行に混ざる
    const nextDate = '2025-05-01';
    await importShutuba(
      [shutubaHorse(3, [previousRace()]), shutubaHorse(1, [previousRace({ time: '1:10.0' })])],
      11,
      nextDate
    );
    testDb.db.prepare(
      `INSERT INTO horse_scores (horse_id, race_id)
       SELECT e.horse_id, e.race_id FROM race_entries e JOIN races r ON r.id = e.race_id
        WHERE r.race_date = ?`
    ).run(DATE);
    expect(entries().filter(line => line.startsWith(DATE))).toEqual([
      `${DATE} 1R テストホース1`, `${DATE} 1R テストホース3`
    ]);

    new ImportResults(dbPath()).execute(writePage('a.html', RACES));

    expect(entries().filter(line => line.startsWith(DATE))).toEqual(expectedEntries);
    expect(rows('SELECT count(*) AS n FROM race_results')).toEqual([{ n: 4 }]);
    expect(rows('PRAGMA foreign_key_check')).toEqual([]);
    // 別レースに付いていたスコアは残さない
    expect(
      rows(`SELECT count(*) AS n FROM horse_scores s
             WHERE NOT EXISTS (SELECT 1 FROM race_entries e
                                WHERE e.race_id = s.race_id AND e.horse_id = s.horse_id)`)
    ).toEqual([{ n: 0 }]);
  });

  it('(a) 空になった仮の番号の行は消し、出走が残る行は残す', async () => {
    testDb.raceRepo.insertRace({
      raceDate: DATE, venue: '中山', raceNumber: 20, raceName: '残る', distance: 1200
    });
    testDb.horseRepo.insertHorseWithBloodline({ name: '別の馬' });
    testDb.raceRepo.insertRaceEntry(1, { horseName: '別の馬', jockeyName: '架空 太郎', horseNumber: 1 });
    testDb.raceRepo.insertRace({
      raceDate: DATE, venue: '中山', raceNumber: 13, raceName: '空になる', distance: 1200
    });
    testDb.horseRepo.insertHorseWithBloodline({ name: fixtureHorseName(3), jraHorseId: fixtureHorseId(3) });
    testDb.raceRepo.insertRaceEntry(2, {
      horseName: fixtureHorseName(3), jraHorseId: fixtureHorseId(3), jockeyName: '架空 太郎', horseNumber: 1
    });

    new ImportResults(dbPath()).execute(writePage('a.html', RACES));

    expect(rows('SELECT race_number AS n FROM races ORDER BY n')).toEqual([{ n: 1 }, { n: 2 }, { n: 20 }]);
  });

  it('(a) 出馬表から登録した出走は更新し、オッズと通算成績、結果の無い除外馬を残す', async () => {
    await importShutuba([shutubaHorse(3), shutubaHorse(9)]);

    new ImportResults(dbPath()).execute(writePage('a.html', RACES));

    expect(entries()).toContain(`${DATE} 2R テストホース9`);
    expect(
      rows(`SELECT win_odds AS odds, career_runs AS runs FROM race_entries e
              JOIN horses h ON h.id = e.horse_id WHERE h.name = 'テストホース3'`)
    ).toEqual([{ odds: 4.5, runs: 3 }]);
    expect(rows(`SELECT count(*) AS n FROM horses WHERE name = 'テストホース3'`)).toEqual([{ n: 1 }]);
    expect(rows('SELECT count(*) AS n FROM jockeys')).toEqual([{ n: 1 }]);
  });

  it('(b) 結果が先に入っていれば、同じ日の過去走は取り込まない', async () => {
    new ImportResults(dbPath()).execute(writePage('a.html', RACES));
    const before = counts();

    await importShutuba([shutubaHorse(3, [previousRace()])], 11, '2025-05-01');

    expect(entries().filter(line => line.startsWith(DATE))).toEqual(expectedEntries);
    expect(counts()).toMatchObject({ results: before.results });
  });

  it('行を1頭も拾えないページを取り込み直しても、登録済みの出走と結果は消えない', () => {
    new ImportResults(dbPath()).execute(writePage('a.html', RACES));
    const before = counts();
    const broken = join(dir, 'b.html');
    writeFileSync(broken, buildResultPage(RACES).replaceAll('class="place"', 'class="place_num"'));

    new ImportResults(dbPath()).execute(broken);

    expect(entries()).toEqual(expectedEntries);
    expect(counts()).toEqual(before);
  });

  it('出走馬の一覧が空なら、結果つきの出走を消さない', () => {
    new ImportResults(dbPath()).execute(writePage('a.html', RACES));

    new ResultReconcileRepository(testDb.db).removeNonStarterResults(1, []);

    expect(counts()).toMatchObject({ entries: 4, results: 4 });
  });

  const addScores = (): void => {
    testDb.db.exec('INSERT INTO horse_scores (horse_id, race_id, total_score) SELECT horse_id, race_id, 50 FROM race_entries');
  };

  const card = (horse: number) =>
    rows(
      `SELECT r.race_number AS race, e.win_odds AS odds, e.career_runs AS runs,
              (SELECT total_score FROM horse_scores s WHERE s.horse_id = e.horse_id AND s.race_id = e.race_id) AS score
         FROM race_entries e JOIN races r ON r.id = e.race_id JOIN horses h ON h.id = e.horse_id
        WHERE h.name = '${fixtureHorseName(horse)}'`
    );

  const orphanScores = () =>
    rows(`SELECT count(*) AS n FROM horse_scores s
           WHERE NOT EXISTS (SELECT 1 FROM race_entries e WHERE e.race_id = s.race_id AND e.horse_id = s.horse_id)`);

  // 正しい番号が先に処理されるレースの場合と、後の場合
  it.each([[2, 1], [1, 3]])(
    '出馬表が%dRに入れた馬が実際は別のレースなら、オッズ・通算成績・スコアごと移す（馬%d）',
    async (wrong, horse) => {
      await importShutuba([shutubaHorse(horse)], wrong);
      addScores();
      const file = writePage('a.html', RACES);

      new ImportResults(dbPath()).execute(file);
      const first = counts();
      new ImportResults(dbPath()).execute(file);

      expect(card(horse)).toEqual([{ race: 3 - wrong, odds: 4.5, runs: 3, score: 50 }]);
      expect(entries()).toEqual(expectedEntries);
      expect(counts()).toEqual(first);
      expect(rows('SELECT count(*) AS n FROM horse_scores')).toEqual([{ n: 1 }]);
      expect(rows('PRAGMA foreign_key_check')).toEqual([]);
    }
  );

  it('移り先に出走の無いスコアだけがあっても、出走と一緒に移したスコアを残す', async () => {
    await importShutuba([shutubaHorse(3)], 1);
    addScores();
    testDb.raceRepo.insertRace({ raceDate: DATE, venue: '中山', raceNumber: 2, raceName: '3歳未勝利', distance: 1200 });
    testDb.db.exec('INSERT INTO horse_scores (horse_id, race_id, total_score) SELECT horse_id, race_id + 1, 10 FROM horse_scores');

    new ImportResults(dbPath()).execute(writePage('a.html', RACES));

    expect(card(3)).toEqual([{ race: 2, odds: 4.5, runs: 3, score: 50 }]);
    expect(orphanScores()).toEqual([{ n: 0 }]);
  });

  it('正しいレースに出走が既にあれば、別レースの余分な行は消す', async () => {
    new ImportResults(dbPath()).execute(writePage('a.html', RACES));
    testDb.db.exec(
      `INSERT INTO race_entries (race_id, horse_id, jockey_id, horse_number)
       SELECT 1, horse_id, jockey_id, 9 FROM race_entries e JOIN horses h ON h.id = e.horse_id
        WHERE h.name = 'テストホース3'`
    );
    addScores();

    new ImportResults(dbPath()).execute(writePage('a.html', RACES));

    expect(entries()).toEqual(expectedEntries);
    expect(orphanScores()).toEqual([{ n: 0 }]);
  });

  /** 結果ページの取り込み後に、馬3の出馬表が別の番号（1R）で入った状態 */
  async function importStrayCard(): Promise<string> {
    const file = writePage('a.html', RACES);
    new ImportResults(dbPath()).execute(file);
    await importShutuba([shutubaHorse(3)], 1);
    testDb.db.exec(
      `UPDATE race_entries SET total_prize_money = '100万円' WHERE career_runs IS NOT NULL;
       INSERT INTO horse_scores (horse_id, race_id, total_score)
       SELECT horse_id, race_id, 50 FROM race_entries WHERE career_runs IS NOT NULL`
    );
    return file;
  }

  const stray = () =>
    rows(`SELECT r.race_number AS race, e.win_odds AS odds, e.career_runs AS runs, e.career_wins AS wins,
                 e.total_prize_money AS prize, e.horse_number AS num, rr.final_win_odds AS final,
                 (SELECT total_score FROM horse_scores s WHERE s.horse_id = e.horse_id AND s.race_id = e.race_id) AS score
            FROM race_entries e JOIN races r ON r.id = e.race_id JOIN horses h ON h.id = e.horse_id
            LEFT JOIN race_results rr ON rr.entry_id = e.id
           WHERE h.name = '${fixtureHorseName(3)}'`);

  it('正しいレースに出走が既にあれば、別番号の出馬表の値とスコアを引き継いで消す', async () => {
    const file = await importStrayCard();

    new ImportResults(dbPath()).execute(file);

    // 馬番は結果ページの値のまま、確定オッズは出馬表の値で置き換わらない
    expect(stray()).toEqual([
      { race: 2, odds: 4.5, runs: 3, wins: 1, prize: '100万円', num: 1, final: null, score: 50 }
    ]);
    expect(entries()).toEqual(expectedEntries);
    expect(orphanScores()).toEqual([{ n: 0 }]);
    expect(rows('PRAGMA foreign_key_check')).toEqual([]);
  });

  it('正しいレース側にある値とスコアは、別番号の出馬表で上書きしない', async () => {
    const file = await importStrayCard();
    testDb.db.exec(
      `UPDATE race_entries SET win_odds = 9.9, career_runs = 8
        WHERE race_id = (SELECT id FROM races WHERE race_number = 2) AND horse_number = 1;
       INSERT INTO horse_scores (horse_id, race_id, total_score)
       SELECT e.horse_id, e.race_id, 70 FROM race_entries e JOIN races r ON r.id = e.race_id
        WHERE r.race_number = 2 AND e.horse_number = 1`
    );

    new ImportResults(dbPath()).execute(file);

    expect(stray()).toMatchObject([{ race: 2, odds: 9.9, runs: 8, wins: 1, score: 70 }]);
    expect(orphanScores()).toEqual([{ n: 0 }]);
  });

  it('別番号の過去走にある結果の確定オッズは、単勝オッズに入れない', () => {
    const file = writePage('a.html', RACES);
    new ImportResults(dbPath()).execute(file);
    testDb.db.prepare(
      `INSERT INTO race_entries (race_id, horse_id, jockey_id, horse_number)
       SELECT 1, horse_id, jockey_id, 9 FROM race_entries e JOIN horses h ON h.id = e.horse_id
        WHERE h.name = ?`
    ).run(fixtureHorseName(3));
    testDb.db.exec('INSERT INTO race_results (entry_id, final_win_odds) VALUES (last_insert_rowid(), 2.5)');

    new ImportResults(dbPath()).execute(file);

    expect(stray()).toMatchObject([{ race: 2, odds: null }]);
  });

  it('結果を持つ過去走の行が先に処理するレースにあっても、消さずに正しいレースへ移す', async () => {
    // テストホース3の過去走は仮の番号1（実際は2R）
    await importShutuba([shutubaHorse(3, [previousRace()])], 11, '2025-05-01');
    addScores();

    new ImportResults(dbPath()).execute(writePage('a.html', RACES));

    expect(
      rows(`SELECT r.race_number AS race FROM horse_scores s JOIN races r ON r.id = s.race_id
             WHERE r.race_date = '${DATE}'`)
    ).toEqual([{ race: 2 }]);
  });

  it('移した行に過去走の着順を残さない', async () => {
    // テストホース4は結果ページでは中止（着順なし）だが、過去走は1着で仮の番号に入っている
    await importShutuba([shutubaHorse(4, [previousRace()])], 11, '2025-05-01');

    new ImportResults(dbPath()).execute(writePage('a.html', RACES));

    expect(
      rows(`SELECT rr.finish_position AS pos, rr.finish_status AS status FROM race_results rr
              JOIN race_entries e ON e.id = rr.entry_id JOIN races r ON r.id = e.race_id
              JOIN horses h ON h.id = e.horse_id
             WHERE h.name = 'テストホース4' AND r.race_date = '${DATE}'`)
    ).toEqual([{ pos: null, status: '中止' }]);
  });
});
