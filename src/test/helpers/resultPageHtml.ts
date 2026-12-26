/**
 * レース結果ページの合成HTML（構造だけを再現し、馬名・人名は架空）
 */

export interface RunnerFixture {
  number: number;
  place: string;
  /** 血統登録番号の下4桁と馬名の元（省略時は馬番） */
  horse?: number;
  time?: string;
  margin?: string;
  age?: string;
  /** 騎手セルの中身 */
  jockey?: string;
}

export interface RaceFixture {
  number: number;
  runners: RunnerFixture[];
  name?: string;
  /** 単勝の払戻 [馬番, 円] */
  payouts?: [number, string][];
  /** 複勝の払戻 [馬番, 円] */
  placePayouts?: [number, string][];
  lapColumn?: string;
  /** 年齢条件の欄 */
  category?: string;
  /** コース欄の括弧内 */
  courseDetail?: string;
}

export const fixtureHorseName = (horse: number): string => `テストホース${horse}`;
export const fixtureHorseId = (horse: number): string => `202200${String(horse).padStart(4, '0')}`;

function buildRow(runner: RunnerFixture): string {
  const horse = runner.horse ?? runner.number;
  return `<tr>
    <td class="place">${runner.place}</td>
    <td class="waku"><img src="/JRADB/img/waku/2.png" alt="枠2" /></td>
    <td class="num">${runner.number}</td>
    <td class="horse">
      <a href="/JRADB/accessU.html?CNAME=pw01dud10${fixtureHorseId(horse)}/0B">${fixtureHorseName(horse)}</a></td>
    <td class="age">${runner.age ?? '牡3'}</td>
    <td class="weight">57.0</td>
    <td class="jockey">${runner.jockey ?? '<a href="#">架空 太郎</a>'}</td>
    <td class="time">${runner.time ?? '1:10.0'}</td>
    <td class="margin">
    ${runner.margin ?? ''}</td>
    <td class="corner"><ul><li title="3コーナー">2</li><li title="4コーナー">3</li></ul></td>
    <td class="f_time">36.1</td>
    <td class="h_weight">480<span>(-4)</span></td>
    <td class="trainer"><a href="#">架空 調教</a></td>
    <td class="pop">1</td>
  </tr>`;
}

function buildPayouts(betType: string, payouts: [number, string][] = []): string[] {
  return payouts.map(([num, yen]) => `<div aria-label="${betType}、${num}番、${yen}円"></div>`);
}

function buildRace(race: RaceFixture, date: string): string {
  const payouts = [
    ...buildPayouts('単勝', race.payouts),
    ...buildPayouts('複勝', race.placePayouts)
  ].join('');
  return `<div class="race_result_unit" id="race_result_${race.number}R">
    <div class="cell date">${date} 3回中山8日</div>
    <div class="cell baba"><span class="cap">ダート</span><span class="txt">良</span></div>
    <div class="race_number"><img src="/n.png" alt="${race.number}レース"></div>
    <span class="race_name">${race.name ?? '3歳未勝利'}</span>
    <div class="type">
      <div class="cell category">${race.category ?? '3歳'}</div>
      <div class="cell course"><span class="cap">コース：</span>1,200メートル<span class="detail">（${race.courseDetail ?? 'ダート・右'}）</span></div>
    </div>
    <ul class="prize"></ul>
    <table><caption class="sr-only">レース結果 ${race.number}レース</caption>
      <thead><tr><th scope="col" class="f_time">${race.lapColumn ?? '推定上り'}</th></tr></thead>
      <tbody>${race.runners.map(buildRow).join('\n')}</tbody>
    </table>
    ${payouts}
  </div>`;
}

export function buildResultPage(races: RaceFixture[], date = '2025年4月6日（日曜）'): string {
  return `<html><body>${races.map(race => buildRace(race, date)).join('\n')}</body></html>`;
}
