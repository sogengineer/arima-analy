/**
 * レース単位の条件付きロジット（学習と線形スコア）
 *
 * @remarks
 * 予測は「線形スコアのレース内 softmax」なので、学習も同じ式の尤度で行う。
 * 各馬を独立した二値分類として学習すると、出走頭数や相手関係の差が係数に混ざり、
 * softmax に通したときの確率がずれる。
 *
 * ## 基準の確率
 *
 * 効用は `offset + w·z` で、`offset` に基準の勝率（一様または市場）の対数を入れる。
 * `w = 0` のとき予測は基準そのものになるため、L2 正則化は基準へ縮める向きに働く。
 *
 * 学習結果の型は {@link LogisticModel} を流用する。レース内で共通の値は softmax で
 * 打ち消えるため、`bias` は常に 0。
 */

import { CholeskyDecomposition, Matrix } from 'ml-matrix';
import type { LogisticModel, TrainOptions } from './MachineLearningTypes';
import { computeStandardization, softmax, standardize, sumOf } from './MachineLearningMath';
import { DEFAULT_L2 } from './MachineLearningConstants';

/** 1レース分の選択肢（行＝出走馬） */
export interface ChoiceSet {
  /** 各馬の特徴量 */
  rows: number[][];
  /** 各馬の効用に固定で足す値（基準の勝率の対数） */
  offsets: number[];
  /** 1着馬の添字 */
  winner: number;
}

/** 標準化済みの1レース */
interface StandardizedRace {
  z: number[][];
  offsets: number[];
  winner: number;
}

/** 目的関数の値と、ニュートン法に使う1階・2階微分 */
interface Objective {
  loss: number;
  gradient: number[];
  /** 正方行列を1本に並べたもの（下三角だけを集計する） */
  hessian: Float64Array;
}

/** ニュートン法の反復上限（凸なので通常は10回以内に収束する） */
const DEFAULT_MAX_ITERATIONS = 50;
/** 1レースあたり損失の改善がこれ未満なら収束とみなす */
const DEFAULT_TOLERANCE = 1e-9;
/** 直線探索でステップを半分にする回数の上限 */
const MAX_STEP_HALVINGS = 30;
/** λ=0 で定数列があっても分解できるよう、ヘッセ行列の対角へ足す微小値 */
const HESSIAN_JITTER = 1e-9;

/** 標準化空間での線形スコア（conditional logit の効用） */
export function linearScore(model: LogisticModel, x: number[]): number {
  const z = standardize(x, model.mean, model.std);
  let sum = model.bias;
  for (let j = 0; j < model.weights.length; j++) sum += model.weights[j] * (z[j] ?? 0);
  return Number.isFinite(sum) ? sum : 0;
}

/** 各馬の効用 `offset + w·z` */
function utilitiesOf(race: StandardizedRace, weights: number[]): number[] {
  return race.z.map((row, i) => {
    let utility = race.offsets[i];
    for (let j = 0; j < weights.length; j++) utility += weights[j] * row[j];
    return utility;
  });
}

/** 勝ち馬の負の対数尤度の総和 + (λ/2)|w|² */
function penalizedLoss(races: StandardizedRace[], weights: number[], l2: number): number {
  let loss = 0;
  for (const w of weights) loss += (l2 / 2) * w * w;
  for (const race of races) {
    const utilities = utilitiesOf(race, weights);
    // log(softmax) を直接計算し、確率が0に丸まって無限大になるのを避ける
    const max = Math.max(...utilities);
    const logSum = max + Math.log(sumOf(utilities.map(u => Math.exp(u - max))));
    loss += logSum - utilities[race.winner];
  }
  return loss;
}

/** 1レース分の勾配・ヘッセ行列（下三角）を加える */
function accumulateRace(objective: Objective, race: StandardizedRace, probs: number[]): void {
  const d = objective.gradient.length;
  const expected = new Array<number>(d).fill(0);
  for (let i = 0; i < probs.length; i++) {
    for (let j = 0; j < d; j++) expected[j] += probs[i] * race.z[i][j];
  }
  for (let j = 0; j < d; j++) {
    objective.gradient[j] += expected[j] - race.z[race.winner][j];
  }
  for (let i = 0; i < probs.length; i++) {
    const centered = race.z[i].map((v, j) => v - expected[j]);
    addWeightedOuter(objective.hessian, centered, probs[i]);
  }
}

/** 対称行列の下三角へ `weight * v vᵀ` を足す */
function addWeightedOuter(target: Float64Array, v: number[], weight: number): void {
  const d = v.length;
  for (let j = 0; j < d; j++) {
    const scaled = weight * v[j];
    if (scaled === 0) continue;
    for (let k = 0; k <= j; k++) target[j * d + k] += scaled * v[k];
  }
}

/** 目的関数と微分をまとめて評価する */
function evaluateObjective(races: StandardizedRace[], weights: number[], l2: number): Objective {
  const objective: Objective = {
    loss: penalizedLoss(races, weights, l2),
    gradient: weights.map(w => l2 * w),
    hessian: new Float64Array(weights.length * weights.length)
  };
  for (const race of races) accumulateRace(objective, race, softmax(utilitiesOf(race, weights)));
  return objective;
}

/** 下三角の集計値に正則化項を足して、対称行列にする */
function toSymmetricMatrix(lower: Float64Array, d: number, ridge: number): Matrix {
  const rows = Array.from({ length: d }, (_, j) =>
    Array.from({ length: d }, (_, k) => (j >= k ? lower[j * d + k] : lower[k * d + j]))
  );
  for (let j = 0; j < d; j++) rows[j][j] += ridge;
  return new Matrix(rows);
}

/** 損失が下がるまでステップを半分にしながら係数を更新する（下がらなければ null） */
function takeNewtonStep(
  races: StandardizedRace[],
  weights: number[],
  objective: Objective,
  l2: number
): { weights: number[]; loss: number } | null {
  const hessian = toSymmetricMatrix(objective.hessian, weights.length, l2 + HESSIAN_JITTER);
  const step = new CholeskyDecomposition(hessian)
    .solve(Matrix.columnVector(objective.gradient))
    .to1DArray();
  let scale = 1;
  for (let i = 0; i < MAX_STEP_HALVINGS; i++) {
    const next = weights.map((w, j) => w - scale * step[j]);
    const loss = penalizedLoss(races, next, l2);
    if (loss < objective.loss) return { weights: next, loss };
    scale /= 2;
  }
  return null;
}

/**
 * 値が動く列の添字
 *
 * @remarks
 * 全0の列（マスク済み・定数）は勾配が常に0で係数が動かないので、行列から外して計算量を減らす。
 */
function activeColumns(z: number[][], dimension: number): number[] {
  const columns = Array.from({ length: dimension }, (_, j) => j);
  return columns.filter(j => z.some(row => row[j] !== 0));
}

/** 凸な目的関数をニュートン法で最小化する */
function minimize(
  races: StandardizedRace[],
  dimension: number,
  options: TrainOptions
): Pick<LogisticModel, 'weights' | 'iterations' | 'converged' | 'finalLoss'> {
  const l2 = options.l2 ?? DEFAULT_L2;
  const tolerance = (options.tolerance ?? DEFAULT_TOLERANCE) * races.length;
  const maxIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;

  let weights = new Array<number>(dimension).fill(0);
  let loss = penalizedLoss(races, weights, l2);
  let iterations = 0;
  let converged = dimension === 0;
  while (iterations < maxIterations && !converged) {
    iterations++;
    const objective = evaluateObjective(races, weights, l2);
    const next = takeNewtonStep(races, weights, objective, l2);
    converged = next == null || objective.loss - next.loss < tolerance;
    if (next) {
      weights = next.weights;
      loss = next.loss;
    }
  }

  return { weights, iterations, converged, finalLoss: loss / races.length };
}

/**
 * 条件付きロジットを学習する（L2 正則化・ニュートン法）
 *
 * @param races - 学習レース。`winner` が範囲外のレースは渡さないこと
 * @param options - `l2` / `maxIterations` / `tolerance` を使う
 *
 * @remarks
 * `finalLoss` は正則化項を含む1レースあたりの損失。
 */
export function trainConditionalLogit(
  races: ChoiceSet[],
  options: TrainOptions = {}
): LogisticModel {
  const rows = races.flatMap(r => r.rows);
  const { mean, std } = computeStandardization(rows);
  const weights = new Array<number>(mean.length).fill(0);
  if (races.length === 0) {
    return { weights, bias: 0, mean, std, iterations: 0, converged: true, finalLoss: 0 };
  }

  const z = rows.map(row => standardize(row, mean, std));
  const active = activeColumns(z, mean.length);
  const standardized = races.map(r => ({
    z: r.rows.map(row => {
      const full = standardize(row, mean, std);
      return active.map(j => full[j]);
    }),
    offsets: r.offsets,
    winner: r.winner
  }));

  const fitted = minimize(standardized, active.length, options);
  for (let k = 0; k < active.length; k++) weights[active[k]] = fitted.weights[k];

  return { ...fitted, weights, bias: 0, mean, std };
}
