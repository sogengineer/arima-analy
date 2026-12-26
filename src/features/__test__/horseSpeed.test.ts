/** 走破タイムから推定する速さの性質 */

import { describe, it, expect } from 'bun:test';
import { estimateHorseSpeeds, type FinishTimeRecord } from '@/features/horseSpeed';

/** 同じコースの1レース。時計（秒）の速い順に着順を付ける */
function race(raceId: number, raceDate: string, times: [number, number][]): FinishTimeRecord[] {
  return [...times]
    .sort((a, b) => a[1] - b[1])
    .map(([horseId, seconds], i) => ({
      raceId,
      raceDate,
      venueId: 1,
      raceType: '芝',
      distance: 2000,
      horseId,
      finishPosition: i + 1,
      finishTimeMs: Math.round(seconds * 1000)
    }));
}

function speedOf(speeds: Map<number, number>, horseId: number): number {
  return speeds.get(horseId) ?? 0;
}

describe('estimateHorseSpeeds', () => {
  it('同じ相手より速く走った馬が高い', () => {
    const speeds = estimateHorseSpeeds([
      ...race(1, '2024-01-06', [[1, 120], [2, 121], [3, 122]]),
      ...race(2, '2024-02-03', [[1, 119.5], [2, 120.5], [3, 121.5]])
    ]);

    expect(speedOf(speeds, 1)).toBeGreaterThan(speedOf(speeds, 2));
    expect(speedOf(speeds, 2)).toBeGreaterThan(speedOf(speeds, 3));
  });

  it('重い馬場の日の遅い時計は不利にならない', () => {
    // 馬1は良の日に、馬2は時計のかかる日に、それぞれ同じ相手を同じ差で負かす
    const records: FinishTimeRecord[] = [];
    // 馬場の効果は件数が多いほど縮まない
    for (let i = 0; i < 30; i++) {
      records.push(
        ...race(i * 2, '2024-01-06', [[1, 120], [100 + i, 121]]),
        ...race(i * 2 + 1, '2024-01-13', [[2, 125], [100 + i, 126]])
      );
    }
    const speeds = estimateHorseSpeeds(records);
    const rawGap = 1000 * Math.log(125 / 120);

    expect(Math.abs(speedOf(speeds, 1) - speedOf(speeds, 2))).toBeLessThan(rawGap / 4);
  });

  it('入力の順序を変えても同じ', () => {
    const records = [
      ...race(1, '2024-01-06', [[1, 120.3], [2, 121.1], [3, 122.7]]),
      ...race(2, '2024-02-03', [[3, 119.9], [2, 120.2], [4, 123.4]])
    ];

    expect(estimateHorseSpeeds([...records].reverse())).toEqual(estimateHorseSpeeds(records));
  });

  it('時計か距離が0以下の記録は、除いた場合と同じ結果になる', () => {
    const valid = race(1, '2024-01-06', [[1, 120], [2, 121], [3, 122]]);
    const [base] = valid;
    const invalid: FinishTimeRecord[] = [
      { ...base, horseId: 4, finishTimeMs: 0 },
      { ...base, horseId: 5, finishTimeMs: -1 },
      { ...base, horseId: 6, distance: 0 },
      { ...base, horseId: 7, distance: -2000 }
    ];

    expect(estimateHorseSpeeds([...invalid, ...valid])).toEqual(estimateHorseSpeeds(valid));
  });

  it('大敗は勝ち馬から4秒で打ち切る', () => {
    const speedsWith = (loser: number) =>
      estimateHorseSpeeds(race(1, '2024-01-06', [[1, 120], [2, 121], [3, loser]]));

    expect(speedsWith(150)).toEqual(speedsWith(124));
    expect(speedsWith(123)).not.toEqual(speedsWith(124));
  });

  it('記録の無い馬はキーを持たない（速さ0）', () => {
    expect(estimateHorseSpeeds([]).size).toBe(0);
    const speeds = estimateHorseSpeeds(race(1, '2024-01-06', [[1, 120], [2, 121]]));
    expect(speedOf(speeds, 99)).toBe(0);
  });
});
