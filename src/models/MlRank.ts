/** レース内のML順位（予測の表と買い目の判定で、数え方をそろえる） */

import type { PredictionResult } from './MachineLearningTypes';

/** ML評価が自分より高い馬の数 + 1（同率は同じ順位）。未学習なら null */
export function mlRankOf(
  prediction: PredictionResult,
  predictions: PredictionResult[]
): number | null {
  const own = prediction.mlWinProbability;
  if (own === null) return null;
  return 1 + predictions.filter(p => (p.mlWinProbability ?? 0) > own).length;
}
