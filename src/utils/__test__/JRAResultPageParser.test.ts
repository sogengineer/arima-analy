/**
 * `JRAResultPageParser` の抽出テスト
 *
 * @remarks
 * フィクスチャはレース結果ページの構造だけを再現した**合成HTML**。馬名・人名は架空。
 */

import { describe, expect, test } from 'bun:test';
import { parseResultPage } from '@/utils/JRAResultPageParser';
import { buildResultPage, type RunnerFixture } from '@/test/helpers/resultPageHtml';

const parseRunners = (runners: RunnerFixture[], payouts?: [number, string][]) =>
  parseResultPage(buildResultPage([{ number: 1, runners, payouts }])).races[0].runners;

describe('parseResultPage', () => {
  test('レース条件と出走馬・結果を抽出する', () => {
    const page = parseResultPage(buildResultPage([
      {
        number: 1,
        payouts: [[3, '250']],
        runners: [
          { number: 3, place: '1', time: '1:10.0' },
          { number: 5, place: '2', time: '1:10.4', margin: '２ 1/2', age: 'せん5' }
        ]
      },
      { number: 2, runners: [{ number: 1, place: '1' }] }
    ]));

    expect(page.skipped).toEqual([]);
    expect(page.races.map(r => r.header.raceNumber)).toEqual([1, 2]);
    expect(page.races[0].header).toMatchObject({
      date: '2025-04-06', venue: '中山', distance: 1200, courseType: 'ダート', trackCondition: '良'
    });
    const [winner, second] = page.races[0].runners;
    expect(winner).toMatchObject({
      sex: '牡',
      age: 3,
      trainerName: '架空 調教',
      entry: {
        horseName: 'テストホース3', jraHorseId: '2022000003', jockeyName: '架空 太郎',
        frameNumber: 2, horseNumber: 3, assignedWeight: 57, popularity: 1,
        horseWeight: 480, weightChange: -4
      },
      result: {
        finishPosition: 1, finishStatus: '完走', finishTime: '1:10.0', finishTimeMs: 70000,
        marginSeconds: 0, last3fTime: 36.1, cornerPositions: '2-3', finalWinOdds: 2.5
      }
    });
    expect(winner.entry.winOdds).toBeUndefined();
    expect(second.sex).toBe('騸');
    expect(second.result).toMatchObject({ margin: '２ 1/2', marginSeconds: 0.4 });
    expect(second.result.finalWinOdds).toBeUndefined();
  });

  test('除外・取消は返さず、中止・失格は着順なしで返す', () => {
    const runners = parseRunners([
      { number: 1, place: '1' },
      { number: 2, place: '中止', time: '' },
      { number: 3, place: '失格', time: '' },
      { number: 4, place: '除外', time: '' },
      { number: 5, place: '取消', time: '' }
    ]);

    expect(runners.map(r => [r.entry.horseNumber, r.result.finishStatus, r.result.finishPosition]))
      .toEqual([[1, '完走', 1], [2, '中止', undefined], [3, '失格', undefined]]);
    expect(runners[1].result.marginSeconds).toBeUndefined();
  });

  test('1着同着はそれぞれの払戻をオッズにする', () => {
    const runners = parseRunners(
      [{ number: 1, place: '1' }, { number: 2, place: '1' }, { number: 3, place: '3' }],
      [[1, '150'], [2, '1,230']]
    );

    expect(runners.map(r => r.result.finalWinOdds)).toEqual([1.5, 12.3, undefined]);
    expect(runners.map(r => r.result.marginSeconds)).toEqual([0, 0, 0]);
  });

  test('騎手名の減量記号を外し、空白は出馬表の抽出と同じくそのまま残す', () => {
    const [marked, inline, fullWidth] = parseRunners([
      { number: 1, place: '1', jockey: '<span title="3kg減量" class="mark jockey">▲</span><a href="#">架空 次郎</a>' },
      { number: 2, place: '2', jockey: '<a href="#">☆架空 三郎</a>' },
      { number: 3, place: '3', jockey: '\n<a href="#">架空　四郎</a>\n' }
    ]);

    expect(marked.entry.jockeyName).toBe('架空 次郎');
    expect(inline.entry.jockeyName).toBe('架空 三郎');
    expect(fullWidth.entry.jockeyName).toBe('架空　四郎');
  });

  test('勝ち馬の時計が無ければ着差は undefined', () => {
    const runners = parseRunners([{ number: 1, place: '1', time: '' }, { number: 2, place: '2' }]);

    expect(runners[0].result.finishTimeMs).toBeUndefined();
    expect(runners[1].result.finishTimeMs).toBeDefined();
    expect(runners[1].result.marginSeconds).toBeUndefined();
  });

  test('障害の「平均1F」は上がり3Fにしない', () => {
    const page = parseResultPage(buildResultPage([
      { number: 1, lapColumn: '平均1F', runners: [{ number: 1, place: '1' }] }
    ]));

    expect(page.races[0].runners[0].result.last3fTime).toBeUndefined();
  });

  test('読めない馬とレースは理由を返す', () => {
    const html = buildResultPage([
      { number: 1, runners: [{ number: 1, place: '1' }, { number: 2, place: '不明な表記' }] },
      { number: 2, runners: [] }
    ]).replace(/<caption class="sr-only">レース結果 2レース<\/caption>/, '');
    const page = parseResultPage(html);

    expect(page.races).toHaveLength(1);
    expect(page.races[0].unreadRunners).toBe(1);
    expect(page.skipped).toHaveLength(2);
  });

  test.each([
    ['行の目印が変わった', (html: string) => html.replaceAll('class="place"', 'class="place_num"')],
    ['全馬が読めない', (html: string) => html.replaceAll('class="num">1<', 'class="num"><')]
  ])('結果の表はあるのに1頭も拾えないレース（%s）は、races に含めず理由を返す', (_, broken) => {
    const page = parseResultPage(broken(buildResultPage([{ number: 1, runners: [{ number: 1, place: '1' }] }])));

    expect(page.races).toEqual([]);
    expect(page.skipped).toContain('1番目のレース: 出走馬を1頭も読めません');
  });

  test('結果ページでなければ何も返さない', () => {
    expect(parseResultPage('<html><body>出馬表</body></html>')).toEqual({ races: [], skipped: [] });
  });
});

describe('parseResultPage の複勝の払戻', () => {
  const runners: RunnerFixture[] = [1, 2, 3, 4].map(number => ({ number, place: String(5 - number) }));

  test('払戻のある馬番にだけ入る', () => {
    const page = parseResultPage(buildResultPage([
      { number: 1, runners, payouts: [[4, '380']], placePayouts: [[4, '120'], [3, '1,750'], [2, '3010']] }
    ]));
    const odds = page.races[0].runners.map(r => [r.entry.horseNumber, r.result.finalPlaceOdds]);

    expect(odds).toEqual([[1, undefined], [2, 30.1], [3, 17.5], [4, 1.2]]);
    expect(page.races[0].runners[3].result.finalWinOdds).toBe(3.8);
  });

  test('払戻の無いページでも読める', () => {
    const page = parseResultPage(buildResultPage([{ number: 1, runners }]));

    expect(page.races[0].runners.map(r => r.result.finalPlaceOdds)).toEqual([undefined, undefined, undefined, undefined]);
  });
});
