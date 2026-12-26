/**
 * レース単位の単勝モデル（学習と推論）
 *
 * @remarks
 * 「基準の確率」をオフセットに置き、特徴量はその補正だけを学ぶ。
 * L2 正則化を強くするほど基準へ縮む。予測でも学習と同じオフセットを足す。
 * 複勝は専用モデルを持たず、単勝確率から計算する（`ShowProbability`）。
 */

import type { LogisticModel, TrainingRace, TrainOptions } from './MachineLearningTypes';
import type { BasisRow, ModelBasis } from './ModelBasis';
import { linearScore, trainConditionalLogit, type ChoiceSet } from './ConditionalLogit';
import { clampProbability, softmax } from './MachineLearningMath';

export interface RaceModel {
  basis: ModelBasis;
  /** 条件付きロジット */
  win: LogisticModel;
}

/** 単勝の効用に足す基準（log 確率） */
function winOffsets(rows: BasisRow[], basis: ModelBasis): number[] {
  return basis.baseWinProbs(rows).map(p => Math.log(clampProbability(p)));
}

/** 単勝モデルを学習する（勝ち馬がいないレースは外す） */
export function fitWinModel(
  races: TrainingRace[],
  basis: ModelBasis,
  options: TrainOptions
): LogisticModel {
  const choiceSets: ChoiceSet[] = [];
  for (const race of races) {
    const winner = race.samples.findIndex(s => s.winLabel === 1);
    if (winner < 0) continue;
    choiceSets.push({
      rows: race.samples.map(s => basis.mask(s.vector)),
      offsets: winOffsets(race.samples, basis),
      winner
    });
  }
  return trainConditionalLogit(choiceSets, options);
}

/** 単勝の効用（基準 + 特徴量による補正） */
export function winUtilities(rows: BasisRow[], basis: ModelBasis, win: LogisticModel): number[] {
  const offsets = winOffsets(rows, basis);
  return rows.map((row, i) => offsets[i] + linearScore(win, basis.mask(row.vector)));
}

export function fitRaceModel(
  races: TrainingRace[],
  basis: ModelBasis,
  options: TrainOptions
): RaceModel {
  return { basis, win: fitWinModel(races, basis, options) };
}

/** 1レース分の単勝確率（合計1） */
export function raceWinProbabilities(rows: BasisRow[], model: RaceModel): number[] {
  return softmax(winUtilities(rows, model.basis, model.win));
}
