/**
 * 走破タイムから馬の速さを推定する（純粋関数）
 *
 * @remarks
 * コース・当日の馬場・レースの流れを差し引いた馬の速さを出す。
 * `y = 1000 * ln(時計秒 / 距離m)` を
 * `距離種別 + コース + 開催日の馬場 + レース + 馬 + 誤差` に分ける。
 * 各効果は「残差の合計 / (件数 + 縮め幅)」で順に更新する（backfitting）。
 */

import { MS_PER_DAY } from '@/constants/DistanceConstants';

/** 走破タイム1件 */
export interface FinishTimeRecord {
  raceId: number;
  raceDate: string;
  venueId: number;
  raceType: string | null;
  distance: number;
  horseId: number;
  finishPosition: number;
  finishTimeMs: number;
}

/** 推定に使う期間（日）。古い走りより今の力を見る */
export const SPEED_LOOKBACK_DAYS = 365;

/** 勝ち馬からの遅れの打ち切り（秒）。流した大敗を実力として数えない */
const MAX_LAG_SECONDS = 4;
/** 効果の最大変化がこれ未満なら反復を止める */
const TOLERANCE = 0.01;
/** 反復の上限。収束前にここで打ち切ることがある */
const MAX_ITERATIONS = 100;

/** 効果の定義。縮め幅が大きいほど、件数の少ない水準を0へ寄せる */
const EFFECT_SPECS: { keyOf: (r: FinishTimeRecord) => string; shrink: number }[] = [
  // 距離種別
  { keyOf: r => `${r.raceType}|${r.distance}`, shrink: 0.01 },
  // コース
  { keyOf: r => `${r.venueId}|${r.raceType}|${r.distance}`, shrink: 5 },
  // 開催日の馬場
  { keyOf: r => `${r.raceDate}|${r.venueId}|${r.raceType}`, shrink: 10 },
  // レースの流れ
  { keyOf: r => `${r.raceId}`, shrink: 40 },
  // 馬（最後に置く）
  { keyOf: r => `${r.horseId}`, shrink: 2 }
];

/** 1種類の効果。キーは連番に直して配列で引く */
interface Effect {
  /** 記録ごとの水準番号 */
  levels: number[];
  values: Float64Array;
  /** 水準ごとの件数 + 縮め幅 */
  weights: Float64Array;
}

/** 推定に使う期間の初日（YYYY-MM-DD） */
export function speedWindowStart(asOf: string): string {
  const start = new Date(asOf).getTime() - SPEED_LOOKBACK_DAYS * MS_PER_DAY;
  return new Date(start).toISOString().slice(0, 10);
}

/**
 * 馬ID → 速さ（大きいほど速い）
 *
 * @remarks
 * 記録の無い馬はキーを持たない（呼び出し側で0＝平均とする）。
 * 時計か距離が0以下の記録は使わない。
 */
export function estimateHorseSpeeds(records: FinishTimeRecord[]): Map<number, number> {
  // 浮動小数の加算順を固定し、入力の並びで結果が変わらないようにする
  // 0以下が1件でも混じると対数が発散し、全馬が NaN になる
  const sorted = records
    .filter(r => r.finishTimeMs > 0 && r.distance > 0)
    .sort((a, b) => a.raceId - b.raceId || a.horseId - b.horseId);
  const residuals = Float64Array.from(logPaces(sorted));
  const effects = EFFECT_SPECS.map(spec => newEffect(sorted.map(spec.keyOf), spec.shrink));

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    let largest = 0;
    for (const effect of effects) largest = Math.max(largest, updateEffect(effect, residuals));
    if (largest < TOLERANCE) break;
  }

  const horse = effects[effects.length - 1];
  return new Map(sorted.map((r, i) => [r.horseId, -horse.values[horse.levels[i]]]));
}

/** 距離あたりの時計の対数。勝ち馬の時計が分かるレースは大敗を打ち切る */
function logPaces(records: FinishTimeRecord[]): number[] {
  const winnerMs = new Map<number, number>();
  for (const r of records) {
    if (r.finishPosition === 1) winnerMs.set(r.raceId, r.finishTimeMs);
  }
  return records.map(r => {
    const limit = (winnerMs.get(r.raceId) ?? Number.POSITIVE_INFINITY) + MAX_LAG_SECONDS * 1000;
    return 1000 * Math.log(Math.min(r.finishTimeMs, limit) / 1000 / r.distance);
  });
}

function newEffect(keys: string[], shrink: number): Effect {
  const ids = new Map<string, number>();
  const levels = keys.map(key => {
    const id = ids.get(key) ?? ids.size;
    ids.set(key, id);
    return id;
  });
  const weights = new Float64Array(ids.size).fill(shrink);
  for (const level of levels) weights[level]++;
  return { levels, values: new Float64Array(ids.size), weights };
}

/** 他の効果を固定して1種類を解き直し、残差を更新して最大変化を返す */
function updateEffect(effect: Effect, residuals: Float64Array): number {
  const { levels, values, weights } = effect;
  const sums = new Float64Array(values.length);
  for (let i = 0; i < levels.length; i++) sums[levels[i]] += residuals[i] + values[levels[i]];

  const next = sums.map((total, k) => total / weights[k]);
  for (let i = 0; i < levels.length; i++) residuals[i] -= next[levels[i]] - values[levels[i]];

  let largest = 0;
  for (let k = 0; k < values.length; k++) {
    largest = Math.max(largest, Math.abs(next[k] - values[k]));
    values[k] = next[k];
  }
  return largest;
}
