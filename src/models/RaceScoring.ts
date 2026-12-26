/**
 * レース1件に確率を付与する（学習済みモデルと固定のベースライン）
 */

import { FEATURE_NAMES, ML_FEATURE_INDICES, type RaceFeatureSet } from '@/features/FeatureBuilder';
import type { MarketProbSource } from '@/features/MarketProbability';
import type {
  MLFeatures,
  MlContribution,
  PredictionResult,
  ScoredRace,
  TrainingSample
} from './MachineLearningTypes';
import { calibrateShowProbabilities, softmax } from './MachineLearningMath';
import { raceWinProbabilities, winMultipliers, type RaceModel } from './RaceModel';
import { finalWinProbabilities } from './FinalProbability';
import { showProbabilities } from './ShowProbability';

/** モデル単体の確率を付与（比較表の ML評価・小モデル・市場のみモデル） */
export function scoreRace(samples: TrainingSample[], model: RaceModel): ScoredRace {
  const winProbs = raceWinProbabilities(samples, model);
  return { samples, winProbs, showProbs: showProbabilities(winProbs) };
}

/** 最終確率（MLと市場の混合）を付与 */
export function scoreRaceFinal(samples: TrainingSample[], ml: RaceModel): ScoredRace {
  const winProbs = blendWithMarket(samples, raceWinProbabilities(samples, ml));
  return { samples, winProbs, showProbs: showProbabilities(winProbs) };
}

/** レースの市場確率の算出元は全馬で同じ */
function blendWithMarket(rows: { features: MLFeatures }[], mlProbs: number[]): number[] {
  const source: MarketProbSource = rows[0]?.features.marketProbSource ?? 'uniform';
  return finalWinProbabilities(
    mlProbs,
    rows.map(row => row.features.marketImpliedProb),
    source
  );
}

/**
 * 人気別勝率テーブル・ベースライン（控除率補正済み暗黙確率）
 *
 * @remarks
 * `marketImpliedProb` は、全馬にオッズが揃っているレースではオッズから、
 * 揃っていないレースでは **人気別勝率の固定テーブル**（`POPULARITY_WIN_RATES`）から
 * 算出済み（`FeatureBuilder` 参照）。
 *
 * つまり実データ（事前オッズが無い）では、これは「市場」そのものではなく
 * **人気順位を教科書的な固定表で確率に直しただけのもの** である。
 * 最終確率はこの確率を混ぜて作るので、差には
 * 「MLが役に立ったか」以外の要素も混ざる。採用ゲートの判定には使わない
 * （ゲート①は `MARKET_ONLY_BASIS` で学習したモデルを使う）。
 */
export function scoreRaceByMarket(samples: TrainingSample[]): ScoredRace {
  const winProbs = samples.map(s => s.features.marketImpliedProb);
  return { samples, winProbs, showProbs: showProbabilities(winProbs) };
}

/**
 * ルールベース（10要素）のベースライン
 *
 * @remarks
 * 総合スコアのレース内 z-score を効用とみなして softmax に通す。
 * 順位付けは総合スコアそのものと一致するので top-1 比較に使える。
 */
export function scoreRaceByRule(samples: TrainingSample[]): ScoredRace {
  const winProbs = softmax(samples.map(s => s.features.ruleTotalZ));
  const showProbs = calibrateShowProbabilities(winProbs.map(p => Math.min(0.99, p * 3)));
  return { samples, winProbs, showProbs };
}

/** 特徴量寄与度（全頭で共有する説明用の並び） */
type FeatureImportance = { name: string; value: number }[];

/** 市場の暗黙確率をそのまま返す（モデル未学習時。確率は捏造しない） */
export function predictFromMarket(
  rows: RaceFeatureSet['rows'],
  importance: FeatureImportance
): PredictionResult[] {
  const winProbs = rows.map(row => row.features.marketImpliedProb);
  return toPredictions(rows, { winProbs, mlProbs: null, mlContributions: null }, importance);
}

/** 学習済みMLと市場を混ぜた最終確率を付け、単勝確率の降順で返す */
export function predictWithModel(
  rows: RaceFeatureSet['rows'],
  ml: RaceModel,
  importance: FeatureImportance
): PredictionResult[] {
  const mlProbs = raceWinProbabilities(rows, ml);
  const mlContributions = toContributions(winMultipliers(rows, ml));
  const winProbs = blendWithMarket(rows, mlProbs);
  return toPredictions(rows, { winProbs, mlProbs, mlContributions }, importance);
}

/** MLが使う特徴量の倍率だけを、名前を付けて取り出す */
function toContributions(multipliers: number[][]): MlContribution[][] {
  return multipliers.map(row =>
    ML_FEATURE_INDICES.map(i => ({ name: FEATURE_NAMES[i], multiplier: row[i] }))
  );
}

/** 行と同じ並びの確率を予測結果にする */
function toPredictions(
  rows: RaceFeatureSet['rows'],
  probs: {
    winProbs: number[];
    mlProbs: number[] | null;
    mlContributions: MlContribution[][] | null;
  },
  importance: FeatureImportance
): PredictionResult[] {
  const showProbs = showProbabilities(probs.winProbs);
  return rows
    .map((row, i) => ({
      horseId: row.horseId,
      horseName: row.horseName,
      horseNumber: row.horseNumber,
      winProbability: probs.winProbs[i],
      showProbability: showProbs[i],
      mlWinProbability: probs.mlProbs?.[i] ?? null,
      marketImpliedProb: row.features.marketImpliedProb,
      popularity: row.popularity,
      mlContributions: probs.mlContributions?.[i] ?? null,
      ruleTotalScore: row.features.ruleTotalScore * 100,
      features: row.features,
      featureImportance: importance
    }))
    .sort((a, b) => b.winProbability - a.winProbability);
}
