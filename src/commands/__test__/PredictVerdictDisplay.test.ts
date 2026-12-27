import { describe, it, expect, beforeEach, afterEach, spyOn, jest } from 'bun:test';
import { printBetVerdict } from '@/commands/predict/verdictDisplay';
import { prediction } from '@/test/helpers/predictionResult';

const DISCLAIMER = '  ※ この基準は確かめている段階です。買えば得をするという意味ではありません。';

/** ML確率を最終確率の順に並べた5頭（後ろの2頭はMLの低い馬） */
function race(mlProbs: (number | null)[]) {
  const names = ['アルファ', 'ベータ', 'ガンマ', 'デルタ', 'イプシロン'];
  return [...mlProbs, 0.01, 0.01].map((mlWinProbability, i) =>
    prediction({
      horseName: names[i],
      horseNumber: [1, 12, 3, 4, 5][i],
      showProbability: [0.61, 0.45, 0.3, 0.1, 0.1][i],
      mlWinProbability
    })
  );
}

describe('predict の買い目の判定の表示', () => {
  let lines: string[];

  beforeEach(() => {
    lines = [];
    spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.join(' '));
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('買いは、複勝◎とワイド◎-○を出す', () => {
    printBetVerdict(race([0.5, 0.3, 0.2]));

    expect(lines).toEqual([
      '\n🎫 買い目の判定:',
      '  買い: ◎と○が、どちらもMLの2位以内です',
      '  複勝: ◎ 1番 アルファ（3着以内61.0%）',
      '  ワイド: ◎ 1番 アルファ - ○12番 ベータ',
      DISCLAIMER
    ]);
  });

  it('見送りは、外れた馬を理由にして、馬券を出さない', () => {
    printBetVerdict(race([0.5, 0.2, 0.3]));

    expect(lines).toEqual([
      '\n🎫 買い目の判定:',
      '  見送り: ○12番 ベータ（ML 3位）が、MLの2位以内ではありません',
      DISCLAIMER
    ]);
  });

  it('判定なしは、理由を出して、馬券を出さない', () => {
    printBetVerdict(race([null, null, null]));

    expect(lines).toEqual([
      '\n🎫 買い目の判定:',
      '  判定なし: 学習データが足りず、ML評価がありません',
      DISCLAIMER
    ]);
  });
});
