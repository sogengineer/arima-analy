/** 市場情報の有無が予測に反映されることの回帰テスト（合成データ） */

import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';
import { seedSyntheticRaces } from '@/test/helpers/syntheticRaces';
import { MachineLearningModel } from '@/models/MachineLearningModel';
import {
  FeatureBuilder,
  FEATURE_NAMES,
  ML_FEATURE_INDICES,
  ML_FEATURE_NAMES
} from '@/features/FeatureBuilder';
import { DEFAULT_L2 } from '@/models/MachineLearningConstants';
import { ML_BASIS } from '@/models/ModelBasis';
import { fitRaceModel } from '@/models/RaceModel';
import { predictWithModel, scoreRaceFinal } from '@/models/RaceScoring';

const FUTURE_DATE = '2030-01-05';

/** 既存の馬で未確定レースを1つ足す。オッズ省略時は人気もオッズも無い */
function addFutureRace(testDb: TestDatabase, raceNumber: number, odds?: number[]): number {
  const race = testDb.raceRepo.insertRace({
    raceDate: FUTURE_DATE,
    venue: '中山',
    raceNumber,
    raceName: `未来${raceNumber}`,
    raceClass: 'オープン',
    raceType: '芝',
    distance: 2000,
    trackCondition: '良',
    totalHorses: 6
  });
  for (let i = 0; i < 6; i++) {
    testDb.raceRepo.insertRaceEntry(race.id, {
      horseName: `合成馬${String(i + 1).padStart(3, '0')}`,
      sireName: `合成父${(i % 5) + 1}`,
      mareName: `合成母${i + 1}`,
      jockeyName: `合成騎手${i + 1}`,
      frameNumber: i + 1,
      horseNumber: i + 1,
      assignedWeight: 54 + (i % 3),
      winOdds: odds?.[i],
      popularity: odds ? i + 1 : undefined
    });
  }
  return race.id;
}

function total(values: number[]): number {
  let sum = 0;
  for (const v of values) sum += v;
  return sum;
}

describe('市場情報の有無と予測', () => {
  let testDb: TestDatabase;
  let ml: MachineLearningModel;
  let logSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    testDb = createTestDb('ml-basis');
    logSpy = spyOn(console, 'log').mockImplementation(() => {});
    seedSyntheticRaces(testDb, {
      races: 60,
      horsesPerRace: 8,
      marketShape: 'resultPageOnly',
      seed: 31
    });
    ml = new MachineLearningModel(testDb.db);
  });

  afterEach(() => {
    logSpy.mockRestore();
    ml.close();
    testDb.cleanup();
  });

  it('オッズの偏りが違う2レースでは、本命の最終確率が違う', async () => {
    const skewed = addFutureRace(testDb, 1, [1.3, 12, 18, 25, 40, 60]);
    const flat = addFutureRace(testDb, 2, [4.0, 4.4, 4.8, 5.2, 5.6, 6.0]);
    const favouriteOf = async (raceId: number) => {
      const predictions = await ml.predict(raceId);
      return predictions.find(p => p.horseNumber === 1);
    };

    const skewedTop = await favouriteOf(skewed);
    const flatTop = await favouriteOf(flat);

    // ML評価はオッズを使わないので同じ。差は市場側から来る
    expect(skewedTop?.mlWinProbability).toBeCloseTo(flatTop?.mlWinProbability ?? 0, 10);
    expect((skewedTop?.winProbability ?? 0) - (flatTop?.winProbability ?? 0)).toBeGreaterThan(0.2);
  });

  it('対象レースの人気・オッズを変えても ML評価は変わらず、最終確率は変わる', async () => {
    const raceId = addFutureRace(testDb, 1, [1.3, 12, 18, 25, 40, 60]);
    const before = await ml.predict(raceId);
    // 人気とオッズの並びを逆にする
    testDb.db
      .prepare(
        `UPDATE race_entries SET popularity = 7 - horse_number,
           win_odds = (7 - horse_number) * 3.0 WHERE race_id = ?`
      )
      .run(raceId);
    const after = await ml.predict(raceId);

    for (const prediction of before) {
      const changed = after.find(p => p.horseId === prediction.horseId);
      expect(prediction.mlWinProbability).not.toBeNull();
      expect(changed?.mlWinProbability).toBe(prediction.mlWinProbability);
      expect(changed?.mlContributions).toEqual(prediction.mlContributions);
      expect(changed?.popularity).not.toBe(prediction.popularity);
      expect(changed?.winProbability).not.toBeCloseTo(prediction.winProbability, 3);
    }
  });

  it('内訳の倍率の積をレース内で合計1にすると、ML評価になる', async () => {
    const predictions = await ml.predict(addFutureRace(testDb, 1, [1.3, 12, 18, 25, 40, 60]));
    const products = predictions.map(p => {
      let product = 1;
      for (const c of p.mlContributions ?? []) product *= c.multiplier;
      return product;
    });
    const sum = total(products);

    predictions.forEach((prediction, i) => {
      expect(prediction.mlContributions?.map(c => c.name)).toEqual(
        ML_FEATURE_INDICES.map(index => FEATURE_NAMES[index])
      );
      expect(products[i] / sum).toBeCloseTo(prediction.mlWinProbability ?? Number.NaN, 10);
    });
  });

  it('内訳の倍率は、特徴量ごとにレース内で掛け合わせると 1 になる', async () => {
    const predictions = await ml.predict(addFutureRace(testDb, 1, [1.3, 12, 18, 25, 40, 60]));
    const logsOf = (index: number) =>
      predictions.map(p => Math.log(p.mlContributions?.[index].multiplier ?? Number.NaN));

    for (const index of ML_FEATURE_INDICES.keys()) expect(total(logsOf(index))).toBeCloseTo(0, 10);
    // 全部 1 のままでも上は通るので、差が付いている特徴量があることも見る
    expect(Math.max(...ML_FEATURE_INDICES.keys().map(i => Math.max(...logsOf(i))))).toBeGreaterThan(0.01);
  });

  it('同じモデル・同じレースなら、検証側と予測側の単勝・複勝確率が一致する', () => {
    const { races } = ml.prepareTrainingData();
    const model = fitRaceModel(races, ML_BASIS, { l2: DEFAULT_L2 });
    const race = races[races.length - 1];
    const rows = new FeatureBuilder(testDb.db).buildForRace(race.raceId, race.raceDate)?.rows ?? [];

    const validated = scoreRaceFinal(race.samples, model);
    const predicted = predictWithModel(rows, model, []);

    expect(predicted).toHaveLength(race.samples.length);
    race.samples.forEach((sample, i) => {
      const prediction = predicted.find(p => p.horseId === sample.horseId);
      expect(prediction?.winProbability).toBeCloseTo(validated.winProbs[i], 12);
      expect(prediction?.showProbability).toBeCloseTo(validated.showProbs[i], 12);
    });
  });

  it('人気もオッズも無いレースは最終確率 = ML評価で、横並びにならない', async () => {
    const predictions = await ml.predict(addFutureRace(testDb, 1));
    const wins = predictions.map(p => p.winProbability);

    expect(wins).toEqual(predictions.map(p => p.mlWinProbability ?? Number.NaN));
    expect(total(wins)).toBeCloseTo(1, 8);
    expect(total(predictions.map(p => p.showProbability))).toBeCloseTo(3, 5);
    expect(Math.max(...wins) - Math.min(...wins)).toBeGreaterThan(0.01);
    // MLは市場系を含む対象外の特徴量を使わない
    const unused = predictions[0].featureImportance.filter(
      f => !ML_FEATURE_NAMES.includes(f.name)
    );
    expect(unused).toHaveLength(FEATURE_NAMES.length - ML_FEATURE_NAMES.length);
    expect(unused.every(f => f.value === 0)).toBe(true);
  });
});
