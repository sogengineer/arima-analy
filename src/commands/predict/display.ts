/**
 * `predict` の予測表と、ML評価の内訳
 */

import { BLEND_RATIO_LABEL } from '@/models/FinalProbability';
import type { MlContribution, PredictionResult } from '@/models/MachineLearningModel';
import { padVisualEnd } from '@/utils/displayWidth';

/** 市場の情報が無いまま予測したことの断り */
export const NO_MARKET_NOTICE = '人気・オッズが未発表のため、MLだけで予測';

/** 人気もオッズも無いレースの予測か（市場の列は意味を持たない） */
export function lacksMarket(predictions: PredictionResult[]): boolean {
  return predictions[0]?.features.marketProbSource === 'uniform';
}

/** ML順位と人気の差がこれ以内なら「ほぼ一致」 */
const CLOSE_RANK_GAP = 2;
/** 内訳を出す頭数 */
const BREAKDOWN_HORSES = 3;
/** 内訳に挙げる倍率の下限（下げた点は逆数が上限） */
const NOTABLE_MULTIPLIER = 1.05;
/** 上げた点・下げた点それぞれに挙げる数 */
const LISTED_CONTRIBUTIONS = 3;

const LINE_WIDTH = 74;
/** 列の表示幅。判定は絵文字の幅が端末で揺れるため、必ず最後の列にする */
const COLUMN_WIDTHS = { horse: 28, win: 8, show: 8, mlRank: 9, popularity: 8 } as const;

/** MLが使う特徴量の呼び名 */
export const ML_FEATURE_LABELS: Readonly<Record<string, string>> = {
  騎手勝率: '騎手の勝率',
  調教師勝率: '調教師の勝率',
  近走着差平均: '近走の着差',
  近走人気評価: '過去走での人気',
  馬齢: '馬齢',
  前走有無: '過去走の記録',
  前走着順相対: '前走の着順',
  斤量相対: '斤量',
  log前走間隔: '前走からの間隔',
  走破タイム評価: '走破タイム'
};

export function agreementLabel(mlRank: number | null, popularity: number | null): string {
  if (mlRank === null || popularity === null) return '-';
  const gap = popularity - mlRank;
  if (gap === 0) return '✅ 一致';
  if (Math.abs(gap) <= CLOSE_RANK_GAP) return '✅ ほぼ一致';
  return gap > 0 ? '★ ML推し' : '⚠️ 人気先行';
}

function mlRankOf(prediction: PredictionResult, predictions: PredictionResult[]): number | null {
  const own = prediction.mlWinProbability;
  if (own === null) return null;
  return 1 + predictions.filter(p => (p.mlWinProbability ?? 0) > own).length;
}

function percent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function horseLabel(prediction: PredictionResult): string {
  const num = prediction.horseNumber?.toString().padStart(2) ?? '--';
  return `${num}番 ${prediction.horseName}`;
}

/** 値が無いときは「位」を付けず、「位」の幅だけ空ける */
function rankCell(rank: number | null, digits: number): string {
  return rank === null ? `${'-'.padStart(digits)}  ` : `${String(rank).padStart(digits)}位`;
}

function tableLine(cells: Record<keyof typeof COLUMN_WIDTHS, string>, verdict: string): string {
  const columns = [
    padVisualEnd(cells.horse, COLUMN_WIDTHS.horse),
    padVisualEnd(cells.win, COLUMN_WIDTHS.win),
    padVisualEnd(cells.show, COLUMN_WIDTHS.show),
    padVisualEnd(cells.mlRank, COLUMN_WIDTHS.mlRank),
    padVisualEnd(cells.popularity, COLUMN_WIDTHS.popularity)
  ];
  return `${columns.join('')}${verdict}`;
}

function predictionLine(
  prediction: PredictionResult,
  predictions: PredictionResult[]
): string {
  const mlRank = mlRankOf(prediction, predictions);
  const popularity = lacksMarket(predictions) ? null : prediction.popularity;
  return tableLine(
    {
      horse: horseLabel(prediction),
      win: percent(prediction.winProbability).padStart(5),
      show: percent(prediction.showProbability).padStart(5),
      mlRank: rankCell(mlRank, 3),
      popularity: rankCell(popularity, 2)
    },
    agreementLabel(mlRank, popularity)
  );
}

function printTableNotes(): void {
  const farGap = CLOSE_RANK_GAP + 1;
  console.log(`※ 単勝は、人気を使わないMLと市場確率を混ぜた最終確率（${BLEND_RATIO_LABEL}）`);
  console.log(
    `※ 判定はML順位と人気の差。${CLOSE_RANK_GAP}以内は「ほぼ一致」、MLが${farGap}つ以上 上なら「ML推し」、人気が${farGap}つ以上 上なら「人気先行」`
  );
  console.log('   当たりやすさは判定ではなく、単勝で見てください');
  console.log('');
}

export function printPredictionTable(predictions: PredictionResult[], trained: boolean): void {
  console.log('🎯 予測結果（単勝はレース内合計100%、複勝は合計300%）');
  console.log('='.repeat(LINE_WIDTH));
  const header = { horse: '馬番 馬名', win: '単勝', show: '複勝', mlRank: 'ML順位', popularity: '人気' };
  console.log(tableLine(header, '判定'));
  console.log('-'.repeat(LINE_WIDTH));
  for (const prediction of predictions) console.log(predictionLine(prediction, predictions));
  console.log('');
  if (trained && !lacksMarket(predictions)) printTableNotes();
}

function contributionText(contribution: MlContribution, prediction: PredictionResult): string {
  const { name, multiplier } = contribution;
  // 値を添えるのは2つだけ。ほかは不明を平均などで埋めるので、実際の値のように見せない
  const rates: Record<string, number> = {
    騎手勝率: prediction.features.jockeyWinRate,
    調教師勝率: prediction.features.trainerWinRate
  };
  const value = name in rates ? percent(rates[name]) : '';
  return `${ML_FEATURE_LABELS[name] ?? name}${value} ×${multiplier.toFixed(2)}`;
}

function contributionList(contributions: MlContribution[], prediction: PredictionResult): string {
  if (contributions.length === 0) return 'なし';
  return contributions
    .slice(0, LISTED_CONTRIBUTIONS)
    .map(c => contributionText(c, prediction))
    .join(' / ');
}

function marketText(prediction: PredictionResult): string {
  const popularity = prediction.popularity === null ? '' : `（${prediction.popularity}番人気）`;
  return ` / 市場${percent(prediction.marketImpliedProb)}${popularity}`;
}

function printHorseBreakdown(prediction: PredictionResult, predictions: PredictionResult[]): void {
  const { mlContributions, mlWinProbability } = prediction;
  if (mlContributions === null || mlWinProbability === null) return;

  const market = lacksMarket(predictions) ? '' : marketText(prediction);
  console.log(
    `${horseLabel(prediction)}: ML評価${percent(mlWinProbability)}（${mlRankOf(prediction, predictions)}位）${market}`
  );
  const raised = mlContributions
    .filter(c => c.multiplier >= NOTABLE_MULTIPLIER)
    .sort((a, b) => b.multiplier - a.multiplier);
  const lowered = mlContributions
    .filter(c => c.multiplier <= 1 / NOTABLE_MULTIPLIER)
    .sort((a, b) => a.multiplier - b.multiplier);
  console.log(`   上げた点: ${contributionList(raised, prediction)}`);
  console.log(`   下げた点: ${contributionList(lowered, prediction)}`);
}

/** 上位の馬の、MLが評価した点。未学習なら何も出さない */
export function printMlBreakdown(predictions: PredictionResult[]): void {
  const top = predictions.slice(0, BREAKDOWN_HORSES);
  if (!top.some(p => p.mlContributions !== null)) return;

  console.log('📝 MLが評価した点（×は、このレースの平均的な馬と比べた勝ちやすさ）');
  console.log('='.repeat(LINE_WIDTH));
  for (const prediction of top) printHorseBreakdown(prediction, predictions);
  console.log('');
}
