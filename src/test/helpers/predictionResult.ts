/** 表示と判定に使う項目だけを持つ予測結果 */

import type { PredictionResult } from '@/models/MachineLearningModel';

export function prediction(
  overrides: Partial<PredictionResult> = {},
  marketProbSource: PredictionResult['features']['marketProbSource'] = 'odds'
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
