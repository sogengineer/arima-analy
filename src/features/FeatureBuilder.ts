/**
 * ML 特徴量ビルダー
 *
 * @remarks
 * レース単位で、出走各馬の特徴量を「as-of（レース開催日より前のデータのみ）」で組み立てる。
 *
 * 設計方針:
 * 1. **生特徴量が一次**: 市場（オッズ・人気）、馬体重・斤量、通算成績、前走・近走情報、騎手・調教師の勝率、馬齢。
 * 2. **ルールベース10要素は二次の派生特徴**: `ruleScores` として同梱し、
 *    説明・ベースライン・特徴量の3役で使い続ける（廃止しない）。
 * 3. **レース内相対化**: 競馬の勝敗は絶対値ではなく同一レース内の相対評価で決まるため、
 *    z-score / 順位を明示的に特徴量に入れる。
 * 4. **リーク遮断**: 集計テーブル（horse_course_stats 等）は使わず、
 *    参照系リポジトリの as-of 集計のみを使う。
 *    当該レースの結果（着順・確定オッズ）は一切参照しない。
 * 5. **市場系は人気順位が主軸**: JRAの過去レース結果ページには全馬の事前単勝オッズが無い。
 *    単勝オッズは「同一レースの全出走馬に揃っている場合のみ」使い、
 *    1頭でも欠けているレースでは **全馬まとめて欠損扱い** にする
 *    （部分的な存在自体が「勝ち馬かどうか」の情報になるのを防ぐ）。
 *    人気順位は全馬ぶん取得できるため、こちらを主軸に据える。
 *
 * ## 市場系特徴量の扱い（重要）
 *
 * - 人気順位（`popularity`）・単勝オッズは締切時点で確定する **事前情報** であり、
 *   レース結果には依存しない。したがって「当日以降の情報の混入」という意味での
 *   look-ahead リークでは **ない**。
 * - 予測の主役は人気を使わないML（`ML_FEATURE_NAMES`）で、市場確率とは
 *   `models/FinalProbability` で混ぜる。人気もオッズも無いレースは ML だけで出す。
 *
 * @example
 * ```typescript
 * const builder = new FeatureBuilder(db);
 * const set = builder.buildForRace(raceId);
 * for (const row of set.rows) {
 *   console.log(row.horseName, row.vector);
 * }
 * ```
 */

import type { Database } from 'bun:sqlite';
import { ScoringOrchestrator } from '@/domain/services/ScoringOrchestrator';
import { HorseQueryRepository } from '@/repositories/queries/HorseQueryRepository';
import {
  RaceQueryRepository,
  type EntryWithDetailsRow
} from '@/repositories/queries/RaceQueryRepository';
import { JockeyQueryRepository } from '@/repositories/queries/JockeyQueryRepository';
import { FinishTimeQueryRepository } from '@/repositories/queries/FinishTimeQueryRepository';
import { estimateHorseSpeeds, speedWindowStart } from './horseSpeed';
import {
  ASSIGNED_WEIGHT_BASE,
  HORSE_WEIGHT_BASE,
  RECENT_RUNS_LIMIT,
  type RaceFeatureSet
} from './featureSpec';
import { mean, stdDev, zScores, normalizedRanks, raceHorseAges } from './featureMath';
import {
  hasCompleteOdds,
  raceMarketProbabilities,
  MIN_VALID_WIN_ODDS
} from './MarketProbability';
import { buildHorseFeatureRow, type RaceFeatureContext } from './horseFeatureRow';

export {
  hasCompleteOdds,
  marketImpliedProbabilities,
  popularityImpliedProbabilities,
  popularityWinRate,
  raceMarketProbabilities,
  POPULARITY_WIN_RATES,
  MIN_VALID_WIN_ODDS,
  type MarketProbSource,
  type MarketProbabilityResult
} from './MarketProbability';
export {
  FEATURE_NAMES,
  MARKET_FEATURE_NAMES,
  MARKET_FEATURE_INDICES,
  SMALL_MODEL_FEATURE_NAMES,
  SMALL_MODEL_FEATURE_INDICES,
  ML_FEATURE_NAMES,
  ML_FEATURE_INDICES,
  LONGSHOT_FEATURE_NAMES,
  LONGSHOT_FEATURE_INDICES,
  FEATURE_DIMENSION,
  toVector,
  type MLFeatures,
  type HorseFeatureRow,
  type RaceFeatureSet
} from './featureSpec';

type FormContext = Pick<
  RaceFeatureContext,
  'recentMap' | 'jockeyRecords' | 'trainerRecords' | 'ages' | 'speedMap'
>;

/** 出走馬に依らず基準日だけで決まる集計 */
type AsOfAggregates = Pick<FormContext, 'jockeyRecords' | 'trainerRecords' | 'speedMap'> & {
  asOf: string;
};

export class FeatureBuilder {
  private readonly orchestrator: ScoringOrchestrator;
  private readonly horseRepo: HorseQueryRepository;
  private readonly raceRepo: RaceQueryRepository;
  private readonly jockeyRepo: JockeyQueryRepository;
  private readonly finishTimeRepo: FinishTimeQueryRepository;
  /** 直近の基準日の全体集計（同じ日のレースで使い回す） */
  private asOfCache: AsOfAggregates | null = null;

  constructor(db: Database) {
    this.orchestrator = new ScoringOrchestrator(db);
    this.horseRepo = new HorseQueryRepository(db);
    this.raceRepo = new RaceQueryRepository(db);
    this.jockeyRepo = new JockeyQueryRepository(db);
    this.finishTimeRepo = new FinishTimeQueryRepository(db);
  }

  /**
   * レース1件分の特徴量を構築
   *
   * @param raceId - レースID
   * @param asOf - 評価基準日（省略時は当該レースの race_date）
   * @returns 特徴量セット。レースまたは出走馬が無い場合は null
   */
  buildForRace(raceId: number, asOf?: string): RaceFeatureSet | null {
    const race = this.raceRepo.getRaceWithVenue(raceId);
    if (!race) return null;

    const entries = this.raceRepo.getRaceEntries(raceId).filter(e => e.horse_id != null);
    if (entries.length === 0) return null;

    const cutoff = asOf ?? race.race_date;
    const context: RaceFeatureContext = {
      ...this.buildRaceContext(raceId, entries, race.total_horses ?? undefined, cutoff),
      ...this.buildFormContext(entries, race.race_date, cutoff)
    };

    return {
      raceId,
      raceName: race.race_name,
      raceDate: race.race_date,
      venue: race.venue_name,
      asOf: cutoff,
      marketProbSource: context.marketProbSource,
      fieldSize: context.fieldSize,
      rows: entries.map((entry, i) => buildHorseFeatureRow(entry, i, context))
    };
  }

  /**
   * レース単位で各馬に共通の材料を先に計算する
   *
   * @param raceId - レースID
   * @param entries - 出走エントリ（以降の配列はこの並びに対応する）
   * @param totalHorses - レースの登録頭数（無ければ出走エントリ数で代用）
   * @param cutoff - as-of 基準日
   */
  private buildRaceContext(
    raceId: number,
    entries: EntryWithDetailsRow[],
    totalHorses: number | undefined,
    cutoff: string
  ): Omit<RaceFeatureContext, keyof FormContext> {
    // ルールベース10要素（同じ as-of で計算）
    const ruleResults = this.orchestrator.calculateScoresForRace(raceId, cutoff);
    const ruleMap = new Map(ruleResults.map(r => [r.horseId, r.scores]));

    // ---- 市場系（オッズは全馬揃っているレースでのみ使う） ----
    const rawOdds = entries.map(e =>
      e.win_odds != null && e.win_odds >= MIN_VALID_WIN_ODDS ? e.win_odds : null
    );
    // 人気順位は 1 以上のみ有効。0 や負値は「取得できなかった」の意味であり、
    // そのまま使うと 0 が「1番人気」と同値に正規化されてしまう（MarketProbability と同じ条件）
    const popularities = entries.map(e =>
      e.popularity != null && e.popularity >= 1 ? e.popularity : null
    );
    const oddsUsable = hasCompleteOdds(rawOdds);
    // 1頭でも欠けているレースはオッズ由来の特徴量を全馬まとめて捨てる
    const oddsList: (number | null)[] = oddsUsable ? rawOdds : entries.map(() => null);
    const market = raceMarketProbabilities(rawOdds, popularities);
    const oddsRanks = oddsUsable
      ? normalizedRanks(oddsList.map(o => o ?? 0), false)
      : entries.map(() => 0.5);

    const horseWeights = entries.map(e => e.horse_weight ?? null);
    const knownWeights = horseWeights.filter((w): w is number => w != null);

    const assignedWeights = entries.map(e => e.assigned_weight ?? ASSIGNED_WEIGHT_BASE);
    const ruleTotals = entries.map(e => ruleMap.get(e.horse_id)?.calculateTotalScore() ?? 0);

    const fieldSize = totalHorses ?? entries.length;

    return {
      ruleMap,
      // 払戻用の確定オッズ（特徴量には使わない）
      payoutOddsMap: this.getPayoutOdds(raceId),
      oddsList,
      popularities,
      impliedProbs: market.probabilities,
      oddsRanks,
      oddsUsable,
      marketProbSource: market.source,
      weightMean: knownWeights.length > 0 ? mean(knownWeights) : HORSE_WEIGHT_BASE,
      weightSd: knownWeights.length > 1 ? stdDev(knownWeights) : 0,
      assignedZ: zScores(assignedWeights),
      ruleTotals,
      ruleZ: zScores(ruleTotals),
      ruleRanks: normalizedRanks(ruleTotals, true),
      fieldSize,
      fieldSizeLog: Math.log(Math.max(2, fieldSize)),
      cutoffTime: new Date(cutoff).getTime()
    };
  }

  /** 近走・騎手・調教師・走破タイム評価（as-of）と馬齢 */
  private buildFormContext(
    entries: EntryWithDetailsRow[],
    raceDate: string,
    cutoff: string
  ): FormContext {
    const horseIds = entries.map(e => e.horse_id);
    const { jockeyRecords, trainerRecords, speedMap } = this.getAsOfAggregates(cutoff);
    return {
      recentMap: this.horseRepo.getRecentRacesAsOf(horseIds, cutoff, RECENT_RUNS_LIMIT),
      jockeyRecords,
      trainerRecords,
      ages: raceHorseAges(raceDate, entries.map(e => e.birth_year)),
      speedMap
    };
  }

  private getAsOfAggregates(cutoff: string): AsOfAggregates {
    if (this.asOfCache?.asOf === cutoff) return this.asOfCache;

    this.asOfCache = {
      asOf: cutoff,
      jockeyRecords: this.jockeyRepo.getJockeyWinRecordsAsOf(cutoff),
      trainerRecords: this.jockeyRepo.getTrainerWinRecordsAsOf(cutoff),
      speedMap: this.estimateSpeedsAsOf(cutoff)
    };
    return this.asOfCache;
  }

  /** 基準日より前の走破タイムから推定した馬の速さ */
  private estimateSpeedsAsOf(cutoff: string): Map<number, number> {
    const rows = this.finishTimeRepo.getFinishTimesAsOf(cutoff, speedWindowStart(cutoff));
    return estimateHorseSpeeds(
      rows.map(row => ({
        raceId: row.race_id,
        raceDate: row.race_date,
        venueId: row.venue_id,
        raceType: row.race_type,
        distance: row.distance,
        horseId: row.horse_id,
        finishPosition: row.finish_position,
        finishTimeMs: row.finish_time_ms
      }))
    );
  }

  /**
   * 払戻計算用の確定単勝オッズを取得
   *
   * @remarks
   * レース後にしか分からない値なので **特徴量には絶対に使わない**。
   * バックテストの回収率シミュレーションでのみ使用する。
   */
  private getPayoutOdds(raceId: number): Map<number, number> {
    const odds = new Map<number, number>();
    for (const row of this.raceRepo.getRacePayoutOdds(raceId)) {
      // クエリ側で NULL を除いているが、列の型が nullable なのでここでも絞り込む
      if (row.final_win_odds !== null) {
        odds.set(row.horse_id, row.final_win_odds);
      }
    }
    return odds;
  }
}
