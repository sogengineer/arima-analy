/**
 * 単勝確率から3着以内確率を出す（Harville 式）
 *
 * @remarks
 * 1着が決まった残りの馬で2着を、その残りで3着を、単勝確率の比で選ぶと考える。
 * そのままの比だと2着・3着でも人気馬に寄りすぎるので、確率をべき乗して平らにする。
 */

import { clampProbability, sumOf } from './MachineLearningMath';

/** 2着を選ぶときに確率へ掛ける指数（9〜11月の実データの学習窓で選んだ値） */
export const SECOND_PLACE_EXPONENT = 0.8;
/** 3着を選ぶときに確率へ掛ける指数（9〜11月の実データの学習窓で選んだ値） */
export const THIRD_PLACE_EXPONENT = 0.8;

/** 3着以内に入る頭数 */
const SHOW_PLACES = 3;

/** 除いた馬以外の合計（引き算だと1頭に偏ったとき桁落ちするので足し直す） */
function sumExcept(values: number[], first: number, second = -1): number {
  let total = 0;
  for (let i = 0; i < values.length; i++) {
    if (i !== first && i !== second) total += values[i];
  }
  return total;
}

/** 1着・2着がこの2頭である確率を、残りの馬の3着へ配る */
function addThirdPlace(
  result: number[],
  third: number[],
  top2: { first: number; second: number; probability: number }
): void {
  const { first, second, probability } = top2;
  const denominator = sumExcept(third, first, second);
  for (let k = 0; k < third.length; k++) {
    if (k !== first && k !== second) result[k] += (probability * third[k]) / denominator;
  }
}

/**
 * 各馬が3着以内に入る確率
 *
 * @param winProbs - 単勝確率。合計1でなくても内部で正規化する（競走中止馬が抜けるため）
 * @returns 合計が min(3, 頭数) の確率。3頭以下は全馬1
 */
export function showProbabilities(winProbs: number[]): number[] {
  const n = winProbs.length;
  if (n <= SHOW_PLACES) return winProbs.map(() => 1);

  // 確率0の馬が並ぶと分母が0になるため下限を置く
  const positive = winProbs.map(p => clampProbability(p));
  const total = sumOf(positive);
  const first = positive.map(p => p / total);
  const second = first.map(p => p ** SECOND_PLACE_EXPONENT);
  const third = first.map(p => p ** THIRD_PLACE_EXPONENT);

  const result = [...first];
  for (let i = 0; i < n; i++) {
    const denominator = sumExcept(second, i);
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const probability = (first[i] * second[j]) / denominator;
      result[j] += probability;
      addThirdPlace(result, third, { first: i, second: j, probability });
    }
  }
  return result.map(p => Math.min(1, p));
}
