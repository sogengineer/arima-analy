import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { LONGSHOT_POLICY } from '@/constants/LongshotConstants';
import type { LongshotRecordRow } from '@/repositories/queries/LongshotRecordQueryRepository';
import { displayLongshotPicks, displayLongshotReport } from '@/commands/longshots/display';
import { summarizeLongshots } from '@/commands/longshots/summary';

function record(overrides: Partial<LongshotRecordRow> = {}): LongshotRecordRow {
  return {
    race_id: 1,
    race_date: '2026-12-27',
    venue_name: '中山',
    race_number: 11,
    race_name: 'テストレース',
    result_imported: 1,
    horse_name: 'テスト馬',
    horse_number: 7,
    popularity: 9,
    top_share: 0.02,
    is_candidate: 1,
    before_result: 1,
    finish_position: 4,
    finish_status: '完走',
    final_win_odds: null,
    final_place_odds: null,
    ...overrides
  };
}

describe('穴馬候補の表示', () => {
  let lines: string[];
  let logSpy: { mockRestore: () => void };

  beforeEach(() => {
    lines = [];
    logSpy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.join(' '));
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  const output = () => lines.join('\n');
  const report = (rows: LongshotRecordRow[]) => displayLongshotReport(summarizeLongshots(rows));

  it('学習データが足りないときは件数を出し、注記は出さない', () => {
    displayLongshotPicks({ available: false, reason: 'fewTrainingRaces', trainingRaces: 12 }, null);

    expect(output()).toContain(`12 件で、${LONGSHOT_POLICY.minTrainingRaces} 件に足りない`);
    expect(output()).not.toContain('bun start longshots');
  });

  it('記録が無ければ始め方を案内する', () => {
    report([]);

    expect(output()).toContain('bun start predict --race <id>');
    expect(output()).toContain('bun start import-results data/results');
    expect(output()).not.toContain('単勝回収率');
  });

  it('頭数が足りないうちは判断できないと出し、一覧に結果の欄を出す', () => {
    report([
      record({ finish_position: 1, final_win_odds: 35.2, final_place_odds: 8 }),
      record({ result_imported: 0, finish_position: null, finish_status: null }),
      record({ finish_position: null, finish_status: '中止' }),
      record({ finish_position: null, finish_status: '取消' })
    ]);

    expect(output()).toContain('まだ判断できません');
    expect(output()).toContain('（いま2頭）');
    expect(output()).toContain('500頭ほどたまった時点で、候補が候補以外の2倍近く');
    expect(output()).toContain('配当の高い3本を除くと、候補の単勝回収率は 0.0%');
    expect(output()).toContain('1着 単勝35.2倍');
    expect(output()).toContain('結果待ち');
    expect(output()).toContain('中止');
    expect(output()).toContain('出走せず');
    expect(output()).not.toContain('払戻の分からない');
  });

  it('候補がいない側の率は - になる', () => {
    report([record({ is_candidate: 0 })]);

    expect(lines.find(line => line.startsWith('候補  '))).toContain('-');
    expect(output()).toContain('まだありません');
  });

  it('払戻の分からない記録があれば取り込み直しを案内する', () => {
    report([record({ finish_position: 1 })]);

    expect(output()).toContain('払戻の分からない記録が 1 頭');
  });

  it('目安の頭数に達したら注意は消え、見方は残る', () => {
    report(Array.from({ length: LONGSHOT_POLICY.requiredCandidates }, () => record()));

    expect(output()).toContain('見方');
    expect(output()).toContain('配当の高い3本を除くと');
    expect(output()).not.toContain('まだ判断できません');
  });

  it('一覧は20頭まで', () => {
    report(Array.from({ length: 25 }, () => record()));

    expect(lines.filter(line => line.includes('7番 テスト馬'))).toHaveLength(20);
  });
});
