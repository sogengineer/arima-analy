/** 最終の単勝確率（MLと市場の混合）の性質 */

import { describe, it, expect } from 'bun:test';
import { finalWinProbabilities } from '@/models/FinalProbability';

function total(values: number[]): number {
  let sum = 0;
  for (const v of values) sum += v;
  return sum;
}

const ML = [0.6, 0.3, 0.1];
const MARKET = [0.1, 0.3, 0.6];

describe('finalWinProbabilities', () => {
  it('市場の合計が1でなくても、確率0があっても、合計は1', () => {
    expect(total(finalWinProbabilities(ML, MARKET, 'odds'))).toBeCloseTo(1, 12);
    const clamped = finalWinProbabilities([1, 0, 0], [0.5, 0.2, 0], 'popularity');
    expect(clamped.every(p => Number.isFinite(p))).toBe(true);
    expect(total(clamped)).toBeCloseTo(1, 12);
  });

  it('市場の情報が無ければ ML のまま', () => {
    expect(finalWinProbabilities(ML, [1 / 3, 1 / 3, 1 / 3], 'uniform')).toEqual(ML);
  });

  it('ML と市場が同じなら変わらない', () => {
    finalWinProbabilities(ML, ML, 'odds').forEach((p, i) => {
      expect(p).toBeCloseTo(ML[i], 12);
    });
  });

  it('意見が割れた馬は両者の間になる', () => {
    const [first, , last] = finalWinProbabilities(ML, MARKET, 'odds');

    expect(first).toBeGreaterThan(MARKET[0]);
    expect(first).toBeLessThan(ML[0]);
    expect(last).toBeGreaterThan(ML[2]);
    expect(last).toBeLessThan(MARKET[2]);
  });

  it('ML と市場の意見が正反対なら、市場の順に並ぶ', () => {
    const [first, , last] = finalWinProbabilities(ML, MARKET, 'odds');

    expect(last).toBeGreaterThan(first);
  });
});
