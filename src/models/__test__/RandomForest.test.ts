import { describe, it, expect } from 'bun:test';
import { trainRandomForest, type ForestData, type ForestOptions } from '@/models/RandomForest';

const RACES = 60;
const RUNNERS = 8;

const OPTIONS: ForestOptions = {
  trees: 30,
  minLeaf: 5,
  featuresPerSplit: 2,
  raceFraction: 0.632,
  bins: 64,
  seed: 1
};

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

/** 列0の値がレース内で最大の行が1着。列1・2はノイズ */
function buildData(seed = 3): ForestData {
  const rand = mulberry32(seed);
  const size = RACES * RUNNERS;
  const columns = Array.from({ length: 3 }, () => Float64Array.from({ length: size }, rand));
  const raceOf = Int32Array.from({ length: size }, (_, i) => Math.floor(i / RUNNERS));
  const labels = new Uint8Array(size);
  for (let race = 0; race < RACES; race++) {
    const values = columns[0].subarray(race * RUNNERS, (race + 1) * RUNNERS);
    labels[race * RUNNERS + values.indexOf(Math.max(...values))] = 1;
  }
  return { columns, labels, raceOf };
}

function rowOf(data: ForestData, index: number): number[] {
  return data.columns.map(column => column[index]);
}

function predictAll(data: ForestData, options: ForestOptions): number[] {
  const forest = trainRandomForest(data, options);
  return Array.from(data.labels, (_, i) => forest.predict(rowOf(data, i)));
}

describe('trainRandomForest', () => {
  it('同じ種なら同じ結果になる', () => {
    const data = buildData();
    const a = trainRandomForest(data, OPTIONS);
    const b = trainRandomForest(data, OPTIONS);

    expect(b.outOfBag).toEqual(a.outOfBag);
    expect(predictAll(data, OPTIONS)).toEqual(predictAll(data, OPTIONS));
  });

  it('当たりを決める列の値が高い行ほど確率が高い', () => {
    const forest = trainRandomForest(buildData(), OPTIONS);

    expect(forest.predict([0.98, 0.5, 0.5])).toBeGreaterThan(forest.predict([0.2, 0.5, 0.5]) + 0.2);
  });

  it('予測は0以上1以下', () => {
    const data = buildData();
    const forest = trainRandomForest(data, OPTIONS);
    const values = [...predictAll(data, OPTIONS), ...forest.outOfBag.filter(v => !Number.isNaN(v))];

    expect(values.every(v => v >= 0 && v <= 1)).toBe(true);
  });

  it('minLeaf が大きければ分岐せず、全行が同じ値になる', () => {
    const predictions = predictAll(buildData(), { ...OPTIONS, minLeaf: RACES * RUNNERS });

    expect(new Set(predictions).size).toBe(1);
  });

  it.each([1, 2, 3, 4, 5])(
    'あるレースのラベルを全部ひっくり返しても、そのレースの袋外予測は変わらない（種%i）',
    seed => {
      const data = buildData();
      const target = 7;
      const flipped = data.labels.map((label, i) => (data.raceOf[i] === target ? 1 - label : label));
      const before = trainRandomForest(data, { ...OPTIONS, seed }).outOfBag;
      const after = trainRandomForest({ ...data, labels: flipped }, { ...OPTIONS, seed }).outOfBag;

      const own = (_: number, i: number): boolean => data.raceOf[i] === target;
      expect(after.filter(own)).toEqual(before.filter(own));
      // ラベルの変更が他の行には効いていること（何も変わらないから一致した、ではない）
      expect(after).not.toEqual(before);
    }
  );

  it('定数の列しか無くても落ちず、葉の勝率を返す', () => {
    const data = buildData();
    const columns = [new Float64Array(data.labels.length).fill(1)];
    const forest = trainRandomForest({ ...data, columns }, OPTIONS);

    expect(forest.predict([1])).toBeCloseTo(1 / RUNNERS, 10);
  });

  it('bins が256を超えたら例外', () => {
    expect(() => trainRandomForest(buildData(), { ...OPTIONS, bins: 257 })).toThrow('256');
  });

  it('bins の上限では値の種類が多くても学習できる', () => {
    const forest = trainRandomForest(buildData(), { ...OPTIONS, bins: 256 });

    expect(forest.predict([0.98, 0.5, 0.5])).toBeGreaterThan(forest.predict([0.2, 0.5, 0.5]));
  });
});
