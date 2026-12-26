import { describe, it, expect } from 'bun:test';
import { HorseDataExtractor } from '@/utils/HorseDataExtractor';

/**
 * HorseDataExtractor テスト
 *
 * ## 枠番の割当規則（JRA・8枠制）
 *
 * | 総頭数 | 割当 |
 * |-------|------|
 * | 〜8頭 | 馬番＝枠番 |
 * | 9〜16頭 | 大きい枠番から順に (総頭数−8) 枠が2頭、残りは1頭 |
 * | 17頭 | 8枠のみ3頭、1〜7枠は2頭 |
 * | 18頭 | 7・8枠が3頭、1〜6枠は2頭 |
 */

describe('HorseDataExtractor', () => {
  describe('calculateFrameNumber', () => {
    /** 馬番1〜総頭数の枠番リストが期待値と一致することを検証 */
    function expectFrames(totalHorses: number, expected: number[]): void {
      const actual = Array.from(
        { length: totalHorses },
        (_, i) => HorseDataExtractor.calculateFrameNumber(i + 1, totalHorses)
      );
      expect(actual).toEqual(expected);
    }

    it('8頭以下は馬番＝枠番', () => {
      expectFrames(8, [1, 2, 3, 4, 5, 6, 7, 8]);
      expectFrames(7, [1, 2, 3, 4, 5, 6, 7]);
      expectFrames(5, [1, 2, 3, 4, 5]);
      expectFrames(1, [1]);
    });

    it('9頭は8枠のみ2頭', () => {
      expectFrames(9, [1, 2, 3, 4, 5, 6, 7, 8, 8]);
    });

    it('12頭は5〜8枠が2頭', () => {
      expectFrames(12, [1, 2, 3, 4, 5, 5, 6, 6, 7, 7, 8, 8]);
    });

    it('14頭は3〜8枠が2頭', () => {
      expectFrames(14, [1, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8]);
    });

    it('16頭は全枠2頭', () => {
      expectFrames(16, [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8]);
    });

    it('17頭は8枠のみ3頭', () => {
      expectFrames(17, [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 8]);
    });

    it('18頭は7・8枠が3頭', () => {
      expectFrames(18, [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 7, 8, 8, 8]);
    });
  });

  describe('レース条件（出馬表）', () => {
    it('コース欄に「障」が無い障害レースも障害にする', () => {
      const html = `<html><body>
        <div class="cell date">2025年4月6日（日曜）3回中山8日</div>
        <div class="type">
          <div class="cell category">障害3歳以上</div>
          <div class="cell course"><span class="cap">コース：</span>3,000メートル<span class="detail">（芝&rarr;ダート）</span></div>
        </div>
        <ul class="prize"></ul>
      </body></html>`;

      expect(new HorseDataExtractor(html).extractAll().data?.raceInfo.courseType).toBe('障害');
    });
  });

  describe('extractAll（HTMLからの抽出）', () => {
    /** JRA出馬表のマークアップを模した馬1頭ぶんの行を生成 */
    function horseRow(
      num: number,
      name: string,
      sexAge: string,
      { horseCell = '', past = '' }: { horseCell?: string; past?: string } = {}
    ): string {
      return `<tr>
        <td class="waku"><img src="/waku/waku${num}.png" alt="枠"></td>
        <td class="num">${num}</td>
        <td class="horse">
          <div class="name"><a href="/horse/${num}">${name}</a></div>
          ${horseCell}
          <div class="odds"><span class="num"><strong>${num + 1}.5</strong></span>(${num}<span>番人気</span>)</div>
        </td>
        <td class="jockey">
          ${sexAge ? `<p class="age">${sexAge}</p>` : ''}
          <p class="weight">57.0<span>kg</span></p>
          <p class="jockey"><a href="/jockey/${num}">騎手${num}</a></p>
        </td>
        <td class="past p1">${past}</td>
      </tr>`;
    }

    function buildHtml(rows: string[]): string {
      return `<html><head><title>テストレース</title></head><body><table>${rows.join('\n')}</table></body></html>`;
    }

    it('18頭立ての枠番が割当規則どおりに計算される', () => {
      const rows = Array.from({ length: 18 }, (_, i) => horseRow(i + 1, `馬${i + 1}`, '牡3'));
      const extractor = new HorseDataExtractor(buildHtml(rows));

      const result = extractor.extractAll({ sortBy: 'horseNumber', includePreviousRaces: false });

      expect(result.success).toBe(true);
      const horses = result.data!.horses;
      expect(horses).toHaveLength(18);
      expect(horses.map(h => h.raceInfo.frameNumber)).toEqual(
        [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 7, 8, 8, 8]
      );
    });

    it('性別・年齢・斤量が抽出される', () => {
      const rows = [
        horseRow(1, 'テスト馬A', '牝4/鹿'),
        horseRow(2, 'テスト馬B', 'セ6/芦'),
        horseRow(3, 'テスト馬C', '牡3/黒鹿'),
        // 実際の出馬表・結果ページの騸馬の表記
        horseRow(4, 'テスト馬D', 'せん5/栗'),
      ];
      const extractor = new HorseDataExtractor(buildHtml(rows));

      const result = extractor.extractAll({ sortBy: 'horseNumber', includePreviousRaces: false });

      expect(result.success).toBe(true);
      const horses = result.data!.horses;
      expect(horses.map(h => h.basicInfo.sex)).toEqual(['牝', '騸', '牡', '騸']);
      expect(horses.map(h => h.basicInfo.age)).toEqual([4, 6, 3, 5]);
      expect(horses.map(h => h.raceInfo.assignedWeight)).toEqual([57, 57, 57, 57]);
      // 8頭以下なので枠番＝馬番
      expect(horses.map(h => h.raceInfo.frameNumber)).toEqual([1, 2, 3, 4]);
    });

    function extractOne(row: string) {
      return new HorseDataExtractor(buildHtml([row])).extractAll();
    }

    it('性別・馬齢が馬の欄にあるページでも読む', () => {
      const horseCell = '<p class="age">牝4/鹿</p>';

      const { basicInfo } = extractOne(horseRow(1, '馬欄の馬', '', { horseCell })).data!.horses[0];

      expect(basicInfo.sex).toBe('牝');
      expect(basicInfo.age).toBe(4);
    });

    it('性別・馬齢の欄が無いときは推測値で埋めず、警告を出す', () => {
      const result = extractOne(horseRow(1, '欄なし馬', ''));

      const { basicInfo } = result.data!.horses[0];
      expect(basicInfo.sex).toBeUndefined();
      expect(basicInfo.age).toBeUndefined();
      expect(result.warnings).toContain('欄なし馬: 性別・馬齢が取得できませんでした');
    });

    it('リンクの無い外国馬の調教師名を読み、所属は入れない', () => {
      const horseCell = '<p class="trainer">X.テストマン<span class="division">(本会外)</span></p>';

      const { basicInfo } = extractOne(horseRow(1, '外国馬', '牡4/鹿', { horseCell })).data!.horses[0];

      expect(basicInfo.trainerName).toBe('X.テストマン');
      expect(basicInfo.trainerDivision).toBeUndefined();
    });

    it('過去走の海外レース（リンク無し・人気なし）と、減量記号つきの騎手を読む', () => {
      const past = `
        <div class="date">2025年10月5日</div>
        <div class="rc">仏</div>
        <div class="name">架空大賞</div>
        <div class="num"><span class="max">16<span>頭</span></span></div>
        <div class="jockey"><span title="2kg減量" class="mark jockey">◇</span>架空 騎手</div>`;

      const [race] = extractOne(horseRow(1, '遠征馬', '牡4/鹿', { past })).data!.horses[0].previousRaces;

      expect(race.raceName).toBe('架空大賞');
      expect(race.popularity).toBeUndefined();
      expect(race.jockey).toBe('架空 騎手');
    });

    describe('欠損の表現（M4）', () => {
      /** オッズ・人気ブロックを持たない行 */
      function horseRowWithoutOdds(num: number, name: string): string {
        return `<tr>
          <td class="waku"><img src="/waku/waku${num}.png" alt="枠"></td>
          <td class="num">${num}</td>
          <td class="horse">
            <div class="name"><a href="/horse/${num}">${name}</a></div>
          </td>
          <td class="jockey">
            <p class="age">牡4/鹿</p>
            <p class="jockey"><a href="/jockey/${num}">騎手${num}</a></p>
            <p class="weight">57.0<span>kg</span></p>
          </td>
        </tr>`;
      }

      it('人気・オッズが取れないときは 0 ではなく undefined を返す', () => {
        const rows = [horseRowWithoutOdds(1, '欠損馬A'), horseRowWithoutOdds(2, '欠損馬B')];
        const extractor = new HorseDataExtractor(buildHtml(rows));

        const result = extractor.extractAll({ sortBy: 'horseNumber', includePreviousRaces: false });

        const horses = result.data!.horses;
        // 0 だと popularityNorm が「1番人気」相当に正規化され、
        // hasPopularity=1 のまま欠損が特徴量に紛れ込む
        expect(horses.map(h => h.raceInfo.popularity)).toEqual([undefined, undefined]);
        expect(horses.map(h => h.raceInfo.winOdds)).toEqual([undefined, undefined]);
      });

      it('人気・オッズが取れる行では数値が入る', () => {
        const extractor = new HorseDataExtractor(buildHtml([horseRow(1, '通常馬', '牡4')]));

        const result = extractor.extractAll({ sortBy: 'horseNumber', includePreviousRaces: false });

        const horse = result.data!.horses[0];
        expect(horse.raceInfo.popularity).toBe(1);
        expect(horse.raceInfo.winOdds).toBe(2.5);
      });
    });

    describe('通算成績の解析（M5）', () => {
      /** `(1着.2着.3着.着外)` の成績欄つきの行 */
      function horseRowWithRecord(num: number, name: string, record: string): string {
        return `<tr>
          <td class="waku"><img src="/waku/waku${num}.png" alt="枠"></td>
          <td class="num">${num}</td>
          <td class="horse">
            <div class="name"><a href="/horse/${num}">${name}</a></div>
            <div class="odds"><span class="num"><strong>3.5</strong></span>(1<span>番人気</span>)</div>
            <div class="cell result">(${record})</div>
          </td>
          <td class="jockey">
            <p class="age">牡4/鹿</p>
            <p class="jockey"><a href="/jockey/${num}">騎手${num}</a></p>
            <p class="weight">57.0<span>kg</span></p>
          </td>
        </tr>`;
      }

      it('runs は4項目の合計（出走数）。4項目めの着外回数をそのまま使わない', () => {
        // (3.2.1.6) = 1着3回 / 2着2回 / 3着1回 / 着外6回 → 出走12回
        const extractor = new HorseDataExtractor(
          buildHtml([horseRowWithRecord(1, '成績馬', '3.2.1.6')])
        );

        const result = extractor.extractAll({ sortBy: 'horseNumber', includePreviousRaces: false });

        const record = result.data!.horses[0].record;
        expect(record.wins).toBe(3);
        expect(record.places).toBe(2);
        expect(record.shows).toBe(1);
        // career_* 列と同じ意味（runs = 出走数）
        expect(record.runs).toBe(12);
        // 勝率の分母として整合する（wins <= runs）
        expect(record.wins).toBeLessThanOrEqual(record.runs);
      });

      it('未出走 (0.0.0.0) は全て0', () => {
        const extractor = new HorseDataExtractor(
          buildHtml([horseRowWithRecord(1, '新馬', '0.0.0.0')])
        );

        const record = extractor.extractAll({
          sortBy: 'horseNumber',
          includePreviousRaces: false
        }).data!.horses[0].record;

        expect(record).toMatchObject({ wins: 0, places: 0, shows: 0, runs: 0 });
      });

      it('成績欄が無ければ全て0（出走数を捏造しない）', () => {
        const extractor = new HorseDataExtractor(buildHtml([horseRow(1, '成績欄なし', '牡4')]));

        const record = extractor.extractAll({
          sortBy: 'horseNumber',
          includePreviousRaces: false
        }).data!.horses[0].record;

        expect(record).toMatchObject({ wins: 0, places: 0, shows: 0, runs: 0 });
      });
    });
  });
});
