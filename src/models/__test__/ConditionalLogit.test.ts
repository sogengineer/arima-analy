/** 条件付きロジットの学習が満たす性質 */

import { describe, it, expect } from 'bun:test';
import { trainConditionalLogit, type ChoiceSet } from '@/models/ConditionalLogit';
import { linearScore } from '@/models/ConditionalLogit';
import { softmax, standardize } from '@/models/MachineLearningMath';

/** 決定論的PRNG */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 列0は効く特徴量、列1はノイズ、列2はレース内で一定、列3は全0 */
function buildRaces(count = 60, horses = 8, seed = 5): ChoiceSet[] {
  const rand = mulberry32(seed);
  return Array.from({ length: count }, () => {
    const shared = rand();
    const rows = Array.from({ length: horses }, () => [rand(), rand(), shared, 0]);
    const base = softmax(rows.map(() => rand()));
    const scores = rows.map((row, i) => Math.log(base[i]) + 3 * row[0] + rand());
    return { rows, offsets: base.map(Math.log), winner: scores.indexOf(Math.max(...scores)) };
  });
}

/** 正則化つき負の対数尤度の勾配（標準化空間） */
function gradientAt(races: ChoiceSet[], model: ReturnType<typeof trainConditionalLogit>, l2: number) {
  const gradient = model.weights.map(w => l2 * w);
  for (const race of races) {
    const z = race.rows.map(row => standardize(row, model.mean, model.std));
    const probs = softmax(race.rows.map((row, i) => race.offsets[i] + linearScore(model, row)));
    for (let i = 0; i < z.length; i++) {
      const error = probs[i] - (i === race.winner ? 1 : 0);
      for (let j = 0; j < gradient.length; j++) gradient[j] += error * z[i][j];
    }
  }
  return gradient;
}

describe('trainConditionalLogit', () => {
  const races = buildRaces();

  it('収束点では勾配が0に近い', () => {
    const model = trainConditionalLogit(races, { l2: 1, tolerance: 1e-14 });

    expect(model.converged).toBe(true);
    expect(model.weights[0]).toBeGreaterThan(0);
    for (const g of gradientAt(races, model, 1)) expect(Math.abs(g)).toBeLessThan(1e-4);
  });

  it('λ が極端に大きいと予測はオフセットの softmax に一致する', () => {
    const model = trainConditionalLogit(races, { l2: 1e12 });
    const race = races[0];
    const probs = softmax(race.rows.map((row, i) => race.offsets[i] + linearScore(model, row)));

    softmax(race.offsets).forEach((p, i) => {
      expect(probs[i]).toBeCloseTo(p, 8);
    });
  });

  it('レース内で一定の特徴量と全0の特徴量の係数は0', () => {
    const model = trainConditionalLogit(races, { l2: 1 });

    expect(model.weights[2]).toBeCloseTo(0, 10);
    expect(model.weights[3]).toBe(0);
  });

  it('全馬のオフセットに同じ値を足しても結果は変わらない', () => {
    const shifted = races.map(r => ({ ...r, offsets: r.offsets.map(o => o + 5) }));
    const a = trainConditionalLogit(races, { l2: 1 });
    const b = trainConditionalLogit(shifted, { l2: 1 });

    a.weights.forEach((w, j) => {
      expect(b.weights[j]).toBeCloseTo(w, 8);
    });
  });

  it('同じ入力なら同じ結果になる', () => {
    expect(trainConditionalLogit(races, { l2: 3 })).toEqual(trainConditionalLogit(races, { l2: 3 }));
  });
});
