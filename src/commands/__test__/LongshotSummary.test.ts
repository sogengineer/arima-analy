import { describe, it, expect } from 'bun:test';
import type { LongshotRecordRow } from '@/repositories/queries/LongshotRecordQueryRepository';
import { classifyRecord, summarizeLongshots, type GroupStats } from '@/commands/longshots/summary';

function record(overrides: Partial<LongshotRecordRow> = {}): LongshotRecordRow {
  return {
    race_id: 1,
    race_date: '2026-12-27',
    venue_name: '中山',
    race_number: 11,
    race_name: 'テストレース',
    result_imported: 1,
    total_horses: 16,
    horse_name: 'テスト馬',
    horse_number: 7,
    popularity: 9,
    top_share: 0.02,
    is_candidate: 1,
    before_result: 1,
    finish_position: 5,
    finish_status: '完走',
    final_win_odds: null,
    final_place_odds: null,
    ...overrides
  };
}

/** 種で決まる乱数（線形合同法） */
function randomSource(seed: number): <T>(values: readonly T[]) => T {
  let state = seed;
  return values => {
    state = (state * 48271) % 2147483647;
    return values[state % values.length];
  };
}

function randomRecords(seed: number): LongshotRecordRow[] {
  const pick = randomSource(seed);
  const length = pick([0, 1, 5, 30, 200]);
  return Array.from({ length }, () =>
    record({
      result_imported: pick([0, 1] as const),
      total_horses: pick([null, 5, 7, 8, 16]),
      is_candidate: pick([0, 1]),
      before_result: pick([0, 1]),
      finish_position: pick([null, 1, 2, 3, 4, 12]),
      finish_status: pick([null, '完走', '取消', '除外', '中止', '失格', '降着'] as const),
      final_win_odds: pick([null, 12.5]),
      final_place_odds: pick([null, 3.2])
    })
  );
}

const totalOf = (g: GroupStats) => g.runners + g.pending + g.notRun;

describe('classifyRecord', () => {
  it('結果待ち・出走せず・集計の対象に分ける', () => {
    expect(classifyRecord(record({ result_imported: 0 }))).toBe('pending');
    expect(classifyRecord(record({ finish_status: null, finish_position: null }))).toBe('notRun');
    expect(classifyRecord(record({ finish_status: '取消', finish_position: null }))).toBe('notRun');
    expect(classifyRecord(record({ finish_status: '除外', finish_position: null }))).toBe('notRun');
    expect(classifyRecord(record({ finish_status: '中止', finish_position: null }))).toBe('counted');
    expect(classifyRecord(record({ finish_status: '失格', finish_position: null }))).toBe('counted');
  });
});

describe('summarizeLongshots', () => {
  it('どんな記録でも3分類の合計が総数と一致する', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rows = randomRecords(seed);
      const { candidates, others } = summarizeLongshots(rows);

      expect(totalOf(candidates) + totalOf(others)).toBe(rows.length);
      expect(totalOf(candidates)).toBe(rows.filter(r => r.is_candidate === 1).length);
      expect(candidates.wins).toBeLessThanOrEqual(candidates.shows);
      expect(candidates.shows).toBeLessThanOrEqual(candidates.runners);
    }
  });

  it('勝率と回収率を、集計の対象の頭数で割る', () => {
    const { candidates, others, unknownPayouts } = summarizeLongshots([
      record({ finish_position: 1, final_win_odds: 20, final_place_odds: 5 }),
      record({ finish_position: 3, final_place_odds: 3 }),
      record({ finish_position: 8 }),
      record({ finish_position: null, finish_status: '中止' }),
      record({ result_imported: 0, finish_position: null, finish_status: null }),
      record({ finish_position: null, finish_status: '取消' })
    ]);

    expect(candidates).toEqual({
      runners: 4,
      pending: 1,
      notRun: 1,
      wins: 1,
      shows: 2,
      winRate: 0.25,
      winReturn: 5,
      winReturnWithoutTop: 0,
      placeReturn: 2
    });
    expect(others.runners).toBe(0);
    expect(unknownPayouts).toBe(0);
  });

  it('配当の高い3本を除いた単勝回収率は、分母を全頭のままにする', () => {
    const wins = [3, 40, 5, 20, 7].map(odds =>
      record({ finish_position: 1, final_win_odds: odds, final_place_odds: 2 })
    );
    const losses = Array.from({ length: 5 }, () => record({ finish_position: 9 }));
    const { candidates } = summarizeLongshots([...wins, ...losses]);

    expect(candidates.winReturn).toBe(7.5);
    expect(candidates.winReturnWithoutTop).toBe(0.8);
  });

  it('払戻があるはずの着順で分からないものを数える', () => {
    const { unknownPayouts } = summarizeLongshots([
      record({ finish_position: 1, final_place_odds: 2 }),
      record({ finish_position: 2 }),
      record({ finish_position: 1, is_candidate: 0 })
    ]);

    expect(unknownPayouts).toBe(3);
  });

  it('3着の払戻は8頭以上なら数え、7頭以下と頭数不明では数えない', () => {
    const unknownOf = (totalHorses: number | null) =>
      summarizeLongshots([record({ finish_position: 3, total_horses: totalHorses })]).unknownPayouts;

    expect([8, 16].map(unknownOf)).toEqual([1, 1]);
    expect([7, null].map(unknownOf)).toEqual([0, 0]);
  });

  it('頭数が0なら率は null', () => {
    const { candidates } = summarizeLongshots([]);

    expect(candidates.winRate).toBeNull();
    expect(candidates.winReturn).toBeNull();
    expect(candidates.winReturnWithoutTop).toBeNull();
    expect(candidates.placeReturn).toBeNull();
  });
});
