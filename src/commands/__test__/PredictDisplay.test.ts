import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import {
  agreementLabel,
  ML_FEATURE_LABELS,
  printMlBreakdown,
  printPredictionTable
} from '@/commands/predict/display';
import { ML_FEATURE_NAMES } from '@/features/FeatureBuilder';
import type { MlContribution, PredictionResult } from '@/models/MachineLearningModel';
import { visualWidth } from '@/utils/displayWidth';

type MarketSource = PredictionResult['features']['marketProbSource'];

/** 表示に使う項目だけを持つ予測結果 */
function prediction(
  overrides: Partial<PredictionResult> = {},
  marketProbSource: MarketSource = 'odds'
): PredictionResult {
  return {
    horseId: 1,
    horseName: 'テスト馬',
    horseNumber: 1,
    winProbability: 0.173,
    showProbability: 0.4336,
    mlWinProbability: 0.144,
    marketImpliedProb: 0.181,
    popularity: 1,
    mlContributions: [],
    ruleTotalScore: 50,
    // 勝率は、値があっても画面に出ないことを確かめるために入れておく
    features: { marketProbSource, jockeyWinRate: 0.333, trainerWinRate: 0.222 } as PredictionResult['features'],
    featureImportance: [],
    ...overrides
  };
}

/** 未学習の予測結果 */
const untrained = { mlWinProbability: null, mlContributions: null };

function contributions(values: Record<string, number>): MlContribution[] {
  return Object.keys(values).map(name => ({ name, multiplier: values[name] }));
}

describe('predict の表示', () => {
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
  const rowOf = (name: string) => lines.find(line => line.includes(name)) ?? '';

  it('判定は、ML順位と人気の差で決まる', () => {
    expect(agreementLabel(3, 3)).toBe('✅ 一致');
    expect(agreementLabel(1, 3)).toBe('✅ ほぼ一致');
    expect(agreementLabel(1, 4)).toBe('★ ML推し');
    expect(agreementLabel(3, 1)).toBe('✅ ほぼ一致');
    expect(agreementLabel(4, 1)).toBe('⚠️ 人気先行');
    expect(agreementLabel(null, 1)).toBe('-');
    expect(agreementLabel(1, null)).toBe('-');
  });

  it('MLが使う特徴量のすべてに呼び名がある', () => {
    expect(ML_FEATURE_NAMES.filter(name => !ML_FEATURE_LABELS[name])).toEqual([]);
  });

  it('全行で、判定の開始位置が見出しとそろう', () => {
    printPredictionTable(
      [
        prediction({ horseName: 'クロワデュノール', mlWinProbability: 0.144, popularity: 1 }),
        prediction({ horseName: 'マスカレードボール', horseNumber: 10, mlWinProbability: 0.2, popularity: 4 }),
        prediction({ horseName: 'アドマイヤ', horseNumber: undefined, winProbability: 0.074, mlWinProbability: 0.01, popularity: null })
      ],
      true
    );
    const columnOf = (line: string, verdict: string) => visualWidth(line.slice(0, line.indexOf(verdict)));
    const expected = columnOf(rowOf('馬番 馬名'), '判定');

    expect(expected).toBe(61);
    expect(columnOf(rowOf('クロワデュノール'), '✅')).toBe(expected);
    expect(columnOf(rowOf('マスカレードボール'), '★')).toBe(expected);
    expect(visualWidth(rowOf('アドマイヤ').slice(0, -1))).toBe(expected);
    expect(rowOf('クロワデュノール')).toBe(
      ' 1番 クロワデュノール       17.3%   43.4%     2位     1位    ✅ ほぼ一致'
    );
    expect(rowOf('アドマイヤ')).toStartWith('--番 アドマイヤ');
    expect(rowOf('アドマイヤ')).toContain(' 7.4%   43.4%     3位     -      -');
    expect(output()).toContain('※ 単勝は、人気を使わないMLと市場確率を混ぜた最終確率');
    expect(output()).toContain('（0は一致、1〜2はほぼ一致、MLが3つ以上 上ならML推し、人気が3つ以上 上なら人気先行）');
  });

  it('市場が無いレースは、人気と判定を出さず、注記も出さない', () => {
    printPredictionTable([prediction({ popularity: 1 }, 'uniform')], true);

    expect(rowOf('テスト馬')).toEndWith('  1位     -      -');
    expect(output()).not.toContain('※');
  });

  it('未学習のときは、ML順位と判定を出さず、注記も出さない', () => {
    printPredictionTable([prediction(untrained)], false);

    expect(rowOf('テスト馬')).toContain('43.4%     -       1位    -');
    expect(output()).not.toContain('※');
  });

  it('内訳は、倍率の目立つものを上下3つまで、値を添えずに出す', () => {
    printMlBreakdown([
      prediction({
        mlContributions: contributions({
          近走人気評価: 1.39,
          走破タイム評価: 1.24,
          騎手勝率: 1.42,
          近走着差平均: 1.05,
          馬齢: 1.04,
          調教師勝率: 0.5,
          斤量相対: 0.9,
          前走着順相対: 0.7,
          log前走間隔: 0.95
        })
      })
    ]);

    expect(output()).toContain(' 1番 テスト馬: ML評価14.4%（1位） / 市場18.1%（1番人気）');
    expect(output()).toContain('   上げた点: 騎手の勝率 ×1.42 / 過去走での人気 ×1.39 / 走破タイム ×1.24\n');
    expect(output()).toContain('   下げた点: 調教師の勝率 ×0.50 / 前走の着順 ×0.70 / 斤量 ×0.90\n');
  });

  it('内訳は上位3頭だけで、挙げるものが無ければ「なし」', () => {
    printMlBreakdown(
      [1, 2, 3, 4].map(n => prediction({ horseName: `馬${n}`, mlContributions: contributions({ 馬齢: 1 }) }))
    );

    expect(output()).toContain('馬3');
    expect(output()).not.toContain('馬4');
    expect(output()).toContain('上げた点: なし');
    expect(output()).toContain('下げた点: なし');
  });

  it('市場が無いレースは市場を、人気が分からない馬は人気を省く', () => {
    printMlBreakdown([prediction({}, 'uniform')]);
    expect(output()).toContain('（1位）\n');
    expect(output()).not.toContain('市場');

    lines = [];
    printMlBreakdown([prediction({ popularity: null })]);
    expect(output()).toContain('/ 市場18.1%\n');
    expect(output()).not.toContain('番人気');
  });

  it('未学習のときは、内訳を出さない', () => {
    printMlBreakdown([prediction(untrained)]);

    expect(lines).toEqual([]);
  });
});
