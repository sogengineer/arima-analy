/**
 * モデルが使う特徴量と、基準にする勝率の組
 *
 * @remarks
 * 学習・λ 選択・予測が同じ組を受け取ることで、基準の取り違えを防ぐ。
 */

import type { MLFeatures } from './MachineLearningTypes';
import {
  maskToMarketFeatures,
  maskToMlFeatures,
  maskToSmallModelFeatures,
  sumOf
} from './MachineLearningMath';

/** ベクトルの変換（使わない特徴量をゼロにする） */
export type FeatureMask = (vector: number[]) => number[];

/** 基準の勝率を出すのに要る1頭分の情報（学習サンプルと予測行の共通部分） */
export interface BasisRow {
  vector: number[];
  features: MLFeatures;
}

export interface ModelBasis {
  mask: FeatureMask;
  /** 1レース分の基準の単勝確率（合計1） */
  baseWinProbs: (rows: BasisRow[]) => number[];
}

/** 基準にする情報が無いときの一様分布 */
function uniformProbabilities(rows: BasisRow[]): number[] {
  return rows.map(() => 1 / rows.length);
}

/** 市場の暗黙勝率（出走取りなどで合計が1からずれるので正規化し直す） */
function marketProbabilities(rows: BasisRow[]): number[] {
  const probs = rows.map(row => row.features.marketImpliedProb);
  const total = sumOf(probs);
  return total > 0 ? probs.map(p => p / total) : uniformProbabilities(rows);
}

/** 市場情報だけのモデル */
export const MARKET_ONLY_BASIS: ModelBasis = {
  mask: maskToMarketFeatures,
  baseWinProbs: marketProbabilities
};

/** 小モデル */
export const SMALL_MODEL_BASIS: ModelBasis = {
  mask: maskToSmallModelFeatures,
  baseWinProbs: marketProbabilities
};

/** 人気を使わないML（予測の主役） */
export const ML_BASIS: ModelBasis = {
  mask: maskToMlFeatures,
  baseWinProbs: uniformProbabilities
};
