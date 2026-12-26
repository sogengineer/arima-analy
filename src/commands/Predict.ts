/**
 * 予測コマンド
 *
 * @remarks
 * `MachineLearningModel` の確率予測をそのまま表示する。
 *
 * 旧実装は「馬の通算勝率をそのまま勝率とみなし、0.5 で頭打ちにする」という
 * レース文脈を無視した統計だったため廃止した。現在は:
 * - 単勝確率 = 人気を使わないMLと市場確率を混ぜた最終確率（**合計100%**）
 * - 複勝確率 = 単勝確率から Harville 式で計算（**合計300%**）
 * となり、推奨閾値もこの定義に合わせている。
 *
 * 人気もオッズも無いレースは ML だけで予測し、市場との比較は出さない。
 * 穴馬候補は印・買い目とは別の欄に出し、結果を取り込む前の評価を記録する。
 */

import { DatabaseConnection } from '@/database/DatabaseConnection';
import { RaceQueryRepository } from '@/repositories/queries/RaceQueryRepository';
import { MachineLearningModel, type PredictionResult } from '@/models/MachineLearningModel';
import { LongshotRecordAggregateRepository } from '@/repositories/aggregates/LongshotRecordAggregateRepository';
import { displayLongshotFailure, displayLongshotPicks } from './longshots/display';
import { recordPrediction } from './longshots/recording';
import {
  lacksMarket,
  NO_MARKET_NOTICE,
  printMlBreakdown,
  printPredictionTable
} from './predict/display';

/** 馬券推奨の閾値（レース内正規化済み確率に対する基準） */
export const RECOMMENDATION_THRESHOLDS = {
  /** 単勝を推奨する単勝確率 */
  win: 0.25,
  /** 市場より何ポイント高ければ「妙味あり」とみなすか */
  valueEdge: 0.03,
  /** 複勝を推奨する3着以内確率 */
  show: 0.5
} as const;

export interface PredictOptions {
  /** 対象レースID */
  race?: string;
}

export class Predict {
  private readonly connection: DatabaseConnection | null;
  private readonly raceRepo: RaceQueryRepository;
  private readonly ml: MachineLearningModel;
  private readonly recordRepo: LongshotRecordAggregateRepository;

  constructor(externalDb?: ReturnType<DatabaseConnection['getConnection']>) {
    if (externalDb) {
      this.connection = null;
      this.raceRepo = new RaceQueryRepository(externalDb);
      this.ml = new MachineLearningModel(externalDb);
      this.recordRepo = new LongshotRecordAggregateRepository(externalDb);
    } else {
      this.connection = new DatabaseConnection();
      const db = this.connection.getConnection();
      this.raceRepo = new RaceQueryRepository(db);
      this.ml = new MachineLearningModel(db);
      this.recordRepo = new LongshotRecordAggregateRepository(db);
    }
  }

  async execute(options: PredictOptions = {}): Promise<void> {
    try {
      if (!options.race) {
        this.displayRaceList();
        return;
      }

      const race = this.raceRepo.getRaceByIdOrName(options.race);
      if (!race) {
        console.log(`❌ レースが見つかりません: ${options.race}`);
        this.displayRaceList();
        return;
      }

      console.log(`🤖 ${race.race_name}（${race.race_date}）の確率を予測中...\n`);

      const predictions = await this.ml.predict(race.id);

      if (predictions.length === 0) {
        console.log('予測対象の出走馬がいません');
        console.log('\n📥 データ入力方法:');
        console.log('  arima fetch-and-extract <JRA URL>');
        return;
      }

      if (!this.ml.isTrained()) {
        console.log('⚠️  学習データが不足しているため、市場の暗黙確率を表示します（全馬オッズありならオッズ、無ければ人気順位、どちらも無ければ一様）');
        console.log('   （確率を捏造せず、素直に市場のベースラインを出しています）\n');
      } else if (lacksMarket(predictions)) {
        console.log(`ℹ️  ${NO_MARKET_NOTICE}\n`);
      }

      printPredictionTable(predictions, this.ml.isTrained());
      printMlBreakdown(predictions);
      this.suggestBettingStrategy(predictions);
      this.showLongshots(race);
    } catch (error) {
      console.error('❌ 予測に失敗:', error);
    } finally {
      this.close();
    }
  }

  /** 失敗しても、ここまでの予測の表示は残す */
  private showLongshots(race: { id: number; race_date: string }): void {
    try {
      const result = this.ml.rateLongshots(race.id);
      if (!result) return;
      const repositories = { raceRepo: this.raceRepo, recordRepo: this.recordRepo };
      const outcome = result.available
        ? recordPrediction(repositories, race, result.ratings)
        : null;
      displayLongshotPicks(result, outcome);
    } catch (error) {
      displayLongshotFailure(error);
    }
  }

  private displayRaceList(): void {
    console.log('⚠️  レースIDを指定してください: predict --race <id>');
    const races = this.raceRepo.getAllRaces().slice(0, 10);
    if (races.length === 0) {
      console.log('   登録されているレースがありません');
      return;
    }
    console.log('\n【登録済みレース（最新10件）】');
    for (const race of races) {
      console.log(`  ${race.id}: ${race.race_date} ${race.venue_name} ${race.race_name}`);
    }
  }

  private suggestBettingStrategy(predictions: PredictionResult[]): void {
    if (predictions.length === 0) return;

    console.log('💡 投資戦略提案:');
    console.log('='.repeat(50));

    const top = predictions[0];
    console.log('🥇 本命候補:');
    predictions.slice(0, 3).forEach((pred, index) => {
      console.log(
        `  ${index + 1}. ${pred.horseName}（単勝${(pred.winProbability * 100).toFixed(1)}%）`
      );
    });

    if (!lacksMarket(predictions)) this.displayValueHorses(predictions);

    console.log('\n🎫 推奨馬券:');
    if (top.winProbability >= RECOMMENDATION_THRESHOLDS.win) {
      console.log(`  単勝: ${top.horseName}（単勝${(top.winProbability * 100).toFixed(1)}%）`);
    }
    const showCandidates = predictions.filter(
      p => p.showProbability >= RECOMMENDATION_THRESHOLDS.show
    );
    if (showCandidates.length > 0) {
      console.log(`  複勝: ${showCandidates.map(p => p.horseName).join(' / ')}`);
    }
    if (predictions.length >= 3) {
      console.log(
        `  3連複: ${predictions.slice(0, 3).map(p => p.horseName).join(' - ')}`
      );
    }

    console.log('\n※ 確率の精度は `arima ml --validate` の採用ゲート（人気だけの予測との比較）で');
    console.log('   確認してください。');
  }

  private displayValueHorses(predictions: PredictionResult[]): void {
    // 妙味馬: モデル確率が市場の暗黙確率を上回る馬
    const valueHorses = predictions
      .filter(p => p.winProbability - p.marketImpliedProb >= RECOMMENDATION_THRESHOLDS.valueEdge)
      .slice(0, 3);

    if (valueHorses.length > 0) {
      console.log('\n🎲 市場より高く評価している馬:');
      valueHorses.forEach((pred, index) => {
        const edge = (pred.winProbability - pred.marketImpliedProb) * 100;
        console.log(`  ${index + 1}. ${pred.horseName}（市場比 +${edge.toFixed(1)}pt）`);
      });
    } else {
      console.log('\n🎲 市場を明確に上回る評価の馬はありません');
    }
  }

  close(): void {
    this.ml.close();
    if (this.connection) {
      this.connection.close();
    }
  }
}
