import { describe, it, expect } from 'bun:test';
import { judgeBet } from '@/models/BetVerdict';
import type { PredictionResult } from '@/models/MachineLearningModel';
import { prediction } from '@/test/helpers/predictionResult';

type MarketSource = PredictionResult['features']['marketProbSource'];

/** 複勝が発売される最少の頭数 */
const ENOUGH_RUNNERS = 5;

/** ML確率を最終確率の順に並べた出走馬（馬番は並び順）。足りない頭数は、MLの低い馬で埋める */
function race(
  mlProbs: (number | null)[],
  source: MarketSource = 'odds',
  runners = ENOUGH_RUNNERS
): PredictionResult[] {
  const fillers = Array.from({ length: runners - mlProbs.length }, () => 0.01);
  return [...mlProbs, ...fillers].map((mlWinProbability, i) =>
    prediction({ horseNumber: i + 1, mlWinProbability, popularity: i + 1 }, source)
  );
}

/** 見送りになった印・馬番・ML順位 */
function outsideOf(predictions: PredictionResult[]) {
  const verdict = judgeBet(predictions);
  if (verdict.kind !== 'skip') return verdict.kind;
  return verdict.outside.map(o => [o.mark, o.horse.horseNumber, o.mlRank]);
}

describe('judgeBet', () => {
  it('◎と○がどちらもMLの2位以内なら買い', () => {
    const verdict = judgeBet(race([0.5, 0.3, 0.2]));

    expect(verdict.kind).toBe('buy');
    if (verdict.kind !== 'buy') return;
    expect([verdict.favorite.horseNumber, verdict.rival.horseNumber]).toEqual([1, 2]);
  });

  it('MLの順が逆でも、2頭とも2位以内なら買い', () => {
    expect(judgeBet(race([0.3, 0.5, 0.2])).kind).toBe('buy');
  });

  it('◎だけがMLの3位以下なら見送り', () => {
    expect(outsideOf(race([0.2, 0.5, 0.3]))).toEqual([['◎', 1, 3]]);
  });

  it('○だけがMLの3位以下なら見送り', () => {
    expect(outsideOf(race([0.5, 0.2, 0.3]))).toEqual([['○', 2, 3]]);
  });

  it('2頭とも外れたら、両方を理由にする', () => {
    expect(outsideOf(race([0.1, 0.2, 0.4, 0.3]))).toEqual([['◎', 1, 4], ['○', 2, 3]]);
  });

  it('MLが同率の馬は同じ順位で数える', () => {
    expect(judgeBet(race([0.4, 0.3, 0.3])).kind).toBe('buy');
    expect(outsideOf(race([0.3, 0.2, 0.25, 0.25]))).toEqual([['○', 2, 4]]);
  });

  it('未学習は判定なし', () => {
    expect(judgeBet(race([null, null, null]))).toEqual({ kind: 'undecided', reason: 'untrained' });
  });

  it('人気もオッズも無ければ判定なし', () => {
    expect(judgeBet(race([0.5, 0.3, 0.2], 'uniform'))).toEqual({ kind: 'undecided', reason: 'noMarket' });
  });

  it('人気順位から市場確率を作るレースで、人気の分からない馬がいれば判定なし', () => {
    const horses = race([0.5, 0.3, 0.2], 'popularity');
    horses[2].popularity = null;

    expect(judgeBet(horses)).toEqual({ kind: 'undecided', reason: 'partialPopularity' });
  });

  it('オッズから市場確率を作るレースは、人気が欠けていても判定する', () => {
    const horses = race([0.5, 0.3, 0.2], 'odds');
    horses[2].popularity = null;

    expect(judgeBet(horses).kind).toBe('buy');
  });

  it('出走馬が5頭未満なら判定なし、5頭なら判定する', () => {
    expect(judgeBet(race([0.6, 0.4], 'odds', 4))).toEqual({ kind: 'undecided', reason: 'tooFewRunners' });
    expect(judgeBet(race([0.6, 0.4], 'odds', 5)).kind).toBe('buy');
  });
});
