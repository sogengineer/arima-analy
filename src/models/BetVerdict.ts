/**
 * レースの買い目の判定（買い／見送り／判定なし）
 *
 * @remarks
 * 最終確率の上位2頭が、人気を使わないMLでも上位2頭のレースだけを「買い」にする。
 * 基準は確かめている段階で、得をするとは言えない。
 * 予測の表の `agreementLabel` は1頭ごとのML順位と人気の差で、レースを買うかを決めるこれとは別物。
 */

import type { PredictionResult } from './MachineLearningTypes';
import { mlRankOf } from './MlRank';

/** 本命と対抗が、MLの何位以内なら買うか */
export const BET_ML_RANK_LIMIT = 2;
/** 判定する最少の出走頭数。これより少ないと複勝が発売されない */
const MIN_RUNNERS = 5;

/** 判定できない理由 */
export type UndecidedReason = 'untrained' | 'noMarket' | 'partialPopularity' | 'tooFewRunners';

/** MLの上位に入っていない印の馬 */
export interface OutsideMlTop {
  mark: '◎' | '○';
  horse: PredictionResult;
  mlRank: number;
}

export type BetVerdict =
  | { kind: 'buy'; favorite: PredictionResult; rival: PredictionResult }
  | { kind: 'skip'; outside: OutsideMlTop[] }
  | { kind: 'undecided'; reason: UndecidedReason };

function undecidedReason(predictions: PredictionResult[]): UndecidedReason | null {
  if (predictions.some(p => p.mlWinProbability === null)) return 'untrained';
  const source = predictions[0]?.features.marketProbSource;
  // 市場が無いと最終確率がMLそのものになり、必ず一致してしまう
  if (source === 'uniform') return 'noMarket';
  // 人気順位から作った市場確率は、人気の無い馬を最下位とみなしている
  if (source === 'popularity' && predictions.some(p => p.popularity === null)) {
    return 'partialPopularity';
  }
  return predictions.length < MIN_RUNNERS ? 'tooFewRunners' : null;
}

/**
 * @param predictions - 最終の単勝確率が高い順（先頭2頭が ◎ と ○）
 */
export function judgeBet(predictions: PredictionResult[]): BetVerdict {
  const reason = undecidedReason(predictions);
  if (reason !== null) return { kind: 'undecided', reason };

  const [favorite, rival] = predictions;
  const marked = [
    { mark: '◎' as const, horse: favorite },
    { mark: '○' as const, horse: rival }
  ];
  const outside = marked.flatMap(({ mark, horse }) => {
    const mlRank = mlRankOf(horse, predictions);
    return mlRank !== null && mlRank > BET_ML_RANK_LIMIT ? [{ mark, horse, mlRank }] : [];
  });

  return outside.length === 0 ? { kind: 'buy', favorite, rival } : { kind: 'skip', outside };
}
