/** `predict` の「買い目の判定」の欄 */

import {
  BET_ML_RANK_LIMIT,
  judgeBet,
  type BetVerdict,
  type UndecidedReason
} from '@/models/BetVerdict';
import type { PredictionResult } from '@/models/MachineLearningModel';
import { horseLabel, percent } from './display';

const UNDECIDED_TEXTS: Readonly<Record<UndecidedReason, string>> = {
  untrained: '学習データが足りず、ML評価がありません',
  noMarket: '人気・オッズが未発表のため、MLと市場を比べられません',
  partialPopularity: '人気の分からない馬がいます（最下位とみなした確率になるため）',
  tooFewRunners: '出走馬が5頭未満で、複勝が発売されません'
};

function verdictLines(verdict: BetVerdict): string[] {
  switch (verdict.kind) {
    case 'buy': {
      const { favorite, rival } = verdict;
      return [
        `買い: ◎と○が、どちらもMLの${BET_ML_RANK_LIMIT}位以内です`,
        // 複勝は7頭以下だと2着までしか当たらないので、当たる確率ではなく3着以内の確率と書く
        `複勝: ◎${horseLabel(favorite)}（3着以内${percent(favorite.showProbability)}）`,
        `ワイド: ◎${horseLabel(favorite)} - ○${horseLabel(rival)}`
      ];
    }
    case 'skip': {
      const horses = verdict.outside.map(
        ({ mark, horse, mlRank }) => `${mark}${horseLabel(horse)}（ML ${mlRank}位）`
      );
      return [`見送り: ${horses.join('、')}が、MLの${BET_ML_RANK_LIMIT}位以内ではありません`];
    }
    case 'undecided':
      return [`判定なし: ${UNDECIDED_TEXTS[verdict.reason]}`];
  }
}

export function printBetVerdict(predictions: PredictionResult[]): void {
  console.log('\n🎫 買い目の判定:');
  for (const line of verdictLines(judgeBet(predictions))) console.log(`  ${line}`);
  console.log('  ※ この基準は確かめている段階です。買えば得をするという意味ではありません。');
}
