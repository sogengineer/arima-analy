/**
 * 最終の単勝確率（人気を使わないMLと市場確率の混合）
 *
 * @remarks
 * p ∝ ML^(1-w) × 市場^w をレース内で合計1にする。
 */

import type { MarketProbSource } from '@/features/MarketProbability';
import { clampProbability, softmax } from './MachineLearningMath';

/** 混合で市場確率に置く重み。上げるほど的中率は人気に近づき、MLの意見は減る */
export const MARKET_BLEND_WEIGHT = 0.6;

const marketPercent = Math.round(MARKET_BLEND_WEIGHT * 100);

/** 画面に出す混合の割合。重みを変えたときに表示がずれないよう、ここで組み立てる */
export const BLEND_RATIO_LABEL = `ML ${100 - marketPercent}%・市場 ${marketPercent}%`;

/**
 * @param mlProbs - MLの単勝確率
 * @param marketProbs - 同じ並びの市場確率。合計1でなくてよい
 * @param source - 'uniform' は市場の情報が無いので ML のまま返す
 */
export function finalWinProbabilities(
  mlProbs: number[],
  marketProbs: number[],
  source: MarketProbSource
): number[] {
  if (source === 'uniform') return [...mlProbs];
  // log で足してから softmax に通すと、小さい確率の積でも桁落ちしない
  return softmax(
    mlProbs.map(
      (ml, i) =>
        (1 - MARKET_BLEND_WEIGHT) * Math.log(clampProbability(ml)) +
        MARKET_BLEND_WEIGHT * Math.log(clampProbability(marketProbs[i]))
    )
  );
}
