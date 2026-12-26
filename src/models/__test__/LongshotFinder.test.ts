import { describe, it, expect } from 'bun:test';
import { LONGSHOT_POLICY } from '@/constants/LongshotConstants';
import { FEATURE_DIMENSION, LONGSHOT_FEATURE_INDICES } from '@/features/featureSpec';
import { LongshotFinder, type ForestSize, type LongshotRunner } from '@/models/LongshotFinder';
import type { TrainingRace, TrainingSample } from '@/models/MachineLearningTypes';

const HORSES = 12;
const RACES = LONGSHOT_POLICY.minTrainingRaces + 10;
const TARGET_DATE = '2030-01-01';
const FOREST: ForestSize = { trees: 40, minLeaf: 20, raceFraction: 0.632, bins: 32, seed: 1 };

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

function dateOf(index: number): string {
  const date = new Date('2020-01-04T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + index);
  return date.toISOString().slice(0, 10);
}

/** 能力が着順と人気の両方に効くレース。人気は能力をずれて見た順 */
function buildRace(raceId: number, raceDate: string, rand: () => number): TrainingRace {
  const field = Array.from({ length: HORSES }, (_, i) => {
    const ability = rand();
    return { i, ability, result: ability + rand() * 0.6, market: ability + rand() * 0.6 };
  });
  const finish = [...field].sort((a, b) => b.result - a.result).map(h => h.i);
  const market = [...field].sort((a, b) => b.market - a.market).map(h => h.i);
  const samples: TrainingSample[] = field.map(({ i, ability }) => {
    const vector = new Array<number>(FEATURE_DIMENSION).fill(0);
    vector[LONGSHOT_FEATURE_INDICES[0]] = ability;
    vector[LONGSHOT_FEATURE_INDICES[1]] = rand();
    const position = finish.indexOf(i) + 1;
    return {
      raceId,
      raceDate,
      horseId: raceId * 100 + i,
      horseName: `馬${i}`,
      vector,
      features: {} as never,
      winLabel: position === 1 ? 1 : 0,
      showLabel: position <= 3 ? 1 : 0,
      finishPosition: position,
      payoutWinOdds: null,
      popularity: market.indexOf(i) + 1
    };
  });
  return {
    raceId,
    raceDate,
    raceName: `合成${raceId}`,
    marketProbSource: 'popularity',
    fieldSize: HORSES,
    samples
  };
}

function buildRaces(count: number, seed = 11): TrainingRace[] {
  const rand = mulberry32(seed);
  return Array.from({ length: count }, (_, i) => buildRace(i + 1, dateOf(i), rand));
}

function targetRows(seed = 99): LongshotRunner[] {
  return buildRace(9000, TARGET_DATE, mulberry32(seed)).samples;
}

function rate(races: TrainingRace[], rows: LongshotRunner[] = targetRows()) {
  return new LongshotFinder(races, FOREST).rate({ raceDate: TARGET_DATE, rows });
}

describe('LongshotFinder', () => {
  it('対象の日以降のレースを足しても・結果を変えても評価が変わらない', () => {
    const past = buildRaces(RACES);
    const rand = mulberry32(5);
    const later = [TARGET_DATE, '2030-01-02', '2031-06-01'].map((date, i) =>
      buildRace(5000 + i, date, rand)
    );
    const flipped = later.map(race => ({
      ...race,
      samples: race.samples.map(s => ({ ...s, winLabel: 1 - s.winLabel }))
    }));

    const expected = rate(past);

    expect(expected.available).toBe(true);
    expect(rate([...past, ...later])).toEqual(expected);
    expect(rate([...past, ...flipped])).toEqual(expected);
  });

  it('6番人気以下だけを、評価の高い順に返す', () => {
    const result = rate(buildRaces(RACES));
    if (!result.available) throw new Error('評価できるはず');

    expect(result.ratings.map(r => r.popularity).sort((a, b) => a - b)).toEqual([
      6, 7, 8, 9, 10, 11, 12
    ]);
    const shares = result.ratings.map(r => r.topShare);
    expect(shares).toEqual([...shares].sort((a, b) => a - b));
    expect(shares.every(share => share > 0 && share <= 1)).toBe(true);
    expect(
      result.ratings.every(r => r.isCandidate === r.topShare <= LONGSHOT_POLICY.candidateShare)
    ).toBe(true);
  });

  it('人気の分かる馬がいなければ noPopularity', () => {
    const rows = targetRows().map(r => ({ ...r, popularity: null }));

    expect(rate([], rows)).toEqual({ available: false, reason: 'noPopularity', trainingRaces: 0 });
  });

  it('人気薄がいなければ、学習データが無くても空の評価を返す', () => {
    const rows = targetRows().filter(r => (r.popularity ?? 0) < LONGSHOT_POLICY.minPopularity);

    expect(rate([], rows)).toEqual({ available: true, ratings: [] });
  });

  it('学習に使えるレースが足りなければ fewTrainingRaces とその数', () => {
    const count = LONGSHOT_POLICY.minTrainingRaces - 1;

    expect(rate(buildRaces(count))).toEqual({
      available: false,
      reason: 'fewTrainingRaces',
      trainingRaces: count
    });
  });

  it('着順の分かる馬が足りないレースと、勝ち馬のいないレースは数えない', () => {
    const usable = LONGSHOT_POLICY.minTrainingRaces - 1;
    const races = buildRaces(RACES).map((race, i) => {
      if (i < usable) return race;
      if (i % 2 === 0) return { ...race, samples: race.samples.slice(0, 9) };
      return { ...race, samples: race.samples.map(s => ({ ...s, winLabel: 0 })) };
    });

    expect(rate(races)).toEqual({
      available: false,
      reason: 'fewTrainingRaces',
      trainingRaces: usable
    });
  });

  it('学習データと同じ分布の馬なら、候補はおよそ candidateShare の割合', () => {
    const finder = new LongshotFinder(buildRaces(RACES), FOREST);
    const rand = mulberry32(1234);
    let longshots = 0;
    let candidates = 0;
    for (let i = 0; i < 300; i++) {
      const rows = buildRace(7000 + i, TARGET_DATE, rand).samples;
      const result = finder.rate({ raceDate: TARGET_DATE, rows });
      if (!result.available) throw new Error('評価できるはず');
      longshots += result.ratings.length;
      candidates += result.ratings.filter(r => r.isCandidate).length;
    }

    const share = candidates / longshots;
    expect(share).toBeGreaterThan(LONGSHOT_POLICY.candidateShare / 2);
    expect(share).toBeLessThan(LONGSHOT_POLICY.candidateShare * 2);
  });

  it('同じ日のレースは学習し直さない', () => {
    const races = buildRaces(RACES);
    const finder = new LongshotFinder(races, FOREST);
    finder.rate({ raceDate: TARGET_DATE, rows: targetRows(1) });
    // 学習し直すなら、ここで学習データ不足になる
    races.length = 0;

    expect(finder.rate({ raceDate: TARGET_DATE, rows: targetRows(2) }).available).toBe(true);
    expect(finder.rate({ raceDate: '2030-01-02', rows: targetRows(2) }).available).toBe(false);
  });
});
