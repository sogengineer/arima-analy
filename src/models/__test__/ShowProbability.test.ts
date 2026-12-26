/** 単勝確率から出す3着以内確率の性質 */

import { describe, it, expect } from 'bun:test';
import { showProbabilities } from '@/models/ShowProbability';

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

/** 偏りの強いレースも混ざるランダムな単勝確率（合計は1とは限らない） */
function randomCases(count: number): number[][] {
  const rand = mulberry32(11);
  return Array.from({ length: count }, () => {
    const horses = 1 + Math.floor(rand() * 18);
    const skew = 1 + rand() * 8;
    return Array.from({ length: horses }, () => rand() ** skew);
  });
}

function total(values: number[]): number {
  let sum = 0;
  for (const v of values) sum += v;
  return sum;
}

describe('showProbabilities', () => {
  const cases = randomCases(300);

  it('合計は min(3, 頭数) で、各値は0以上1以下', () => {
    for (const winProbs of cases) {
      const show = showProbabilities(winProbs);
      expect(total(show)).toBeCloseTo(Math.min(3, winProbs.length), 8);
      expect(show.every(p => p >= 0 && p <= 1)).toBe(true);
    }
  });

  it('単勝確率の順序を保つ', () => {
    for (const winProbs of cases) {
      const show = showProbabilities(winProbs);
      const order = winProbs.map((_, i) => i).sort((a, b) => winProbs[b] - winProbs[a]);
      for (let i = 1; i < order.length; i++) {
        expect(show[order[i - 1]]).toBeGreaterThanOrEqual(show[order[i]] - 1e-12);
      }
    }
  });

  it('3頭以下は全馬1', () => {
    expect(showProbabilities([])).toEqual([]);
    expect(showProbabilities([1])).toEqual([1]);
    expect(showProbabilities([0.7, 0.2, 0.1])).toEqual([1, 1, 1]);
  });

  it('確率0の馬が並んでも有限の値を返す', () => {
    const show = showProbabilities([1, 0, 0, 0, 0]);

    expect(show.every(p => Number.isFinite(p))).toBe(true);
    expect(total(show)).toBeCloseTo(3, 8);
  });
});
