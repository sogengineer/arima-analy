/**
 * 穴馬候補（人気の割に評価が高い人気薄の馬）の選び出し
 *
 * @remarks
 * 印・買い目・最終確率には使わないので、`RaceModel` とは別に学習する。
 */

import { LONGSHOT_FOREST, LONGSHOT_POLICY } from '@/constants/LongshotConstants';
import { LONGSHOT_FEATURE_INDICES } from '@/features/featureSpec';
import { mean, stdDev, zScores } from '@/features/featureMath';
import { trainRandomForest, type ForestOptions, type RandomForest } from './RandomForest';
import type { TrainingRace } from './MachineLearningTypes';

export type LongshotUnavailableReason = 'noPopularity' | 'fewTrainingRaces';

/** 評価する馬。`HorseFeatureRow` と `TrainingSample` のどちらも渡せる */
export interface LongshotRunner {
  horseId: number;
  horseName: string;
  horseNumber?: number;
  popularity: number | null;
  vector: number[];
}

export interface LongshotRating {
  horseId: number;
  horseName: string;
  horseNumber?: number;
  popularity: number;
  /** 学習データの人気薄の中での位置。0.03 なら上位3%で、小さいほど人気の割に評価が高い */
  topShare: number;
  isCandidate: boolean;
}

export type LongshotResult =
  | { available: true; ratings: LongshotRating[] }
  | { available: false; reason: LongshotUnavailableReason; trainingRaces: number };

/** 1回の分岐で調べる特徴量の数はデータの列数から決めるので、ここでは指定しない */
export type ForestSize = Omit<ForestOptions, 'featuresPerSplit'>;

type LongshotRunnerWithPopularity = LongshotRunner & { popularity: number };

/** 人気薄の袋外予測の分布 */
interface Spread {
  mean: number;
  sd: number;
}

interface FittedLongshotModel {
  forest: RandomForest;
  /** 人気（下位はひとまとめ）ごとの分布 */
  byPopularity: Map<number, Spread>;
  overall: Spread;
  /** 学習側の人気薄の、標準化した評価 */
  trainingScores: number[];
}

function isLongshot<T extends LongshotRunner>(runner: T): runner is T & { popularity: number } {
  return runner.popularity != null && runner.popularity >= LONGSHOT_POLICY.minPopularity;
}

/** 1レース分の入力。値そのものと、レース内で比べた値を並べる */
function raceInputs(runners: readonly LongshotRunner[]): number[][] {
  const columns = LONGSHOT_FEATURE_INDICES.map(index => runners.map(r => r.vector[index]));
  const relative = columns.map(column => zScores(column));
  const all = [...columns, ...relative];
  return runners.map((_, row) => all.map(column => column[row]));
}

function popularityGroup(popularity: number): number {
  return Math.min(popularity, LONGSHOT_POLICY.pooledPopularity);
}

function spreadOf(values: number[]): Spread {
  return { mean: mean(values), sd: stdDev(values) };
}

/** 人気薄どうしでも人気が高いほど勝ちやすいので、同じ人気の中での高さに直す */
function standardizedScore(
  value: number,
  popularity: number,
  model: Pick<FittedLongshotModel, 'byPopularity' | 'overall'>
): number {
  const group = model.byPopularity.get(popularityGroup(popularity));
  const spread = group && group.sd > 0 ? group : model.overall;
  return spread.sd > 0 ? (value - spread.mean) / spread.sd : 0;
}

function fitForest(races: readonly TrainingRace[], size: ForestSize): RandomForest {
  const rows = races.flatMap(race => raceInputs(race.samples));
  const columns = rows[0].map((_, feature) => Float64Array.from(rows, row => row[feature]));
  const labels = Uint8Array.from(races.flatMap(race => race.samples.map(s => s.winLabel)));
  const raceOf = Int32Array.from(races.flatMap((race, index) => race.samples.map(() => index)));
  const featuresPerSplit = Math.floor(Math.sqrt(columns.length));
  return trainRandomForest({ columns, labels, raceOf }, { ...size, featuresPerSplit });
}

function spreadByPopularity(
  scored: readonly { value: number; popularity: number }[]
): Map<number, Spread> {
  const values = new Map<number, number[]>();
  for (const { value, popularity } of scored) {
    const group = popularityGroup(popularity);
    const members = values.get(group);
    if (members) members.push(value);
    else values.set(group, [value]);
  }
  const spreads = new Map<number, Spread>();
  for (const [group, members] of values) spreads.set(group, spreadOf(members));
  return spreads;
}

/** 全馬で学習し、人気薄の袋外予測から比べる基準を作る */
function fitModel(races: readonly TrainingRace[], size: ForestSize): FittedLongshotModel {
  const forest = fitForest(races, size);
  const scored: { value: number; popularity: number }[] = [];
  const samples = races.flatMap(race => race.samples);
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    const value = forest.outOfBag[i];
    if (!isLongshot(sample) || Number.isNaN(value)) continue;
    scored.push({ value, popularity: sample.popularity });
  }

  const distribution = {
    byPopularity: spreadByPopularity(scored),
    overall: spreadOf(scored.map(s => s.value))
  };

  return {
    forest,
    ...distribution,
    trainingScores: scored.map(s => standardizedScore(s.value, s.popularity, distribution))
  };
}

function rateRunner(
  runner: LongshotRunnerWithPopularity,
  inputs: number[],
  model: FittedLongshotModel
): LongshotRating {
  const score = standardizedScore(model.forest.predict(inputs), runner.popularity, model);
  let atLeast = 0;
  for (const trained of model.trainingScores) {
    if (trained >= score) atLeast++;
  }
  // 森の確率は人気薄では実際より高めに出るので、勝率としては返さず順位の位置だけを返す
  const topShare = (atLeast + 1) / (model.trainingScores.length + 1);
  return {
    horseId: runner.horseId,
    horseName: runner.horseName,
    horseNumber: runner.horseNumber,
    popularity: runner.popularity,
    topShare,
    isCandidate: topShare <= LONGSHOT_POLICY.candidateShare
  };
}

export class LongshotFinder {
  /** 直近の開催日の学習結果（同じ日のレースで使い回す） */
  private cache: { raceDate: string; model: FittedLongshotModel } | null = null;

  constructor(
    private readonly races: readonly TrainingRace[],
    private readonly forest: ForestSize = LONGSHOT_FOREST
  ) {}

  rate(race: { raceDate: string; rows: readonly LongshotRunner[] }): LongshotResult {
    if (race.rows.every(row => row.popularity == null)) {
      return { available: false, reason: 'noPopularity', trainingRaces: 0 };
    }
    if (!race.rows.some(isLongshot)) return { available: true, ratings: [] };

    let model = this.cache?.raceDate === race.raceDate ? this.cache.model : null;
    if (!model) {
      const usable = this.trainingRacesBefore(race.raceDate);
      if (usable.length < LONGSHOT_POLICY.minTrainingRaces) {
        return { available: false, reason: 'fewTrainingRaces', trainingRaces: usable.length };
      }
      model = fitModel(usable, this.forest);
      this.cache = { raceDate: race.raceDate, model };
    }

    const inputs = raceInputs(race.rows);
    const ratings: LongshotRating[] = [];
    for (let i = 0; i < race.rows.length; i++) {
      const runner = race.rows[i];
      if (isLongshot(runner)) ratings.push(rateRunner(runner, inputs[i], model));
    }
    return { available: true, ratings: ratings.sort((a, b) => a.topShare - b.topShare) };
  }

  /** 対象の日より前で、勝ち馬がいて、大半の馬の着順が分かるレース */
  private trainingRacesBefore(raceDate: string): TrainingRace[] {
    return this.races.filter(
      race =>
        race.raceDate < raceDate &&
        race.samples.some(s => s.winLabel === 1) &&
        race.samples.length >= race.fieldSize * LONGSHOT_POLICY.minFinisherShare
    );
  }
}
