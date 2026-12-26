/**
 * `ml --race` の予測表
 */

import { BLEND_RATIO_LABEL } from '@/models/FinalProbability';
import type { PredictionResult } from '@/models/MachineLearningModel';
import { lacksMarket, NO_MARKET_NOTICE } from '@/commands/predict/display';

/**
 * 順位に対応するメダル表記を返す（4位以降は空白）
 */
function rankMedal(rank: number): string {
  if (rank === 1) return '🥇';
  if (rank === 2) return '🥈';
  if (rank === 3) return '🥉';
  return '  ';
}

/** `ml --race` の予測表と注記 */
export function printMlPredictions(predictions: PredictionResult[], trained: boolean): void {
  const noMarket = lacksMarket(predictions);
  if (!trained) {
    console.log('⚠️  モデル未学習のため、市場オッズの暗黙確率をそのまま表示します\n');
  } else if (noMarket) {
    console.log(`ℹ️  ${NO_MARKET_NOTICE}\n`);
  }

  console.log('馬番 馬名              単勝    複勝    ML評価  市場    ルール');
  console.log('-'.repeat(70));

  predictions.forEach((p, i) => {
    const medal = rankMedal(i + 1);
    const num = p.horseNumber?.toString().padStart(2) || '--';
    const name = p.horseName.padEnd(14);
    const win = (p.winProbability * 100).toFixed(1).padStart(5);
    const show = (p.showProbability * 100).toFixed(1).padStart(5);
    const ml =
      p.mlWinProbability === null
        ? '-'.padStart(6)
        : `${(p.mlWinProbability * 100).toFixed(1).padStart(5)}%`;
    const market = noMarket
      ? '-'.padStart(6)
      : `${(p.marketImpliedProb * 100).toFixed(1).padStart(5)}%`;
    const rule = p.ruleTotalScore.toFixed(0).padStart(4);

    console.log(`${medal}${num} ${name} ${win}%  ${show}%  ${ml}  ${market}  ${rule}点`);
  });

  console.log('\n※ 単勝はレース内合計100%、複勝は合計300%（3着以内が3頭）');
  if (trained && !noMarket) {
    console.log(`※ 最終確率は、人気を使わないMLと市場確率を混ぜたもの（${BLEND_RATIO_LABEL}）`);
  }
  console.log('※ 確率の精度は `arima ml --validate` の採用ゲートで確認すること');
}
