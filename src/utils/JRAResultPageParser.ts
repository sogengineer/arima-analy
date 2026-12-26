/**
 * JRA公式サイトのレース結果ページ（1開催日・1会場の全レース）のHTMLパーサ
 *
 * @remarks
 * 純粋な文字列処理。ファイルの読み込み・外部取得は行わない。
 */

import type { JRAResultPage, JRAResultRace, JRAResultRunner } from '@/types/JRAPage';
import type { ResultImportData } from '@/types/HorseData';
import { parseFinishTimeMs, parseRaceHeader, stripTags } from './JRAPageParser';
import { normalizeSex } from './HorseDataFields';

/** レース内の全馬に共通する値 */
interface RaceContext {
  winnerTimeMs?: number;
  /** 馬番 → 単勝の払戻から求めたオッズ（1着同着は2件） */
  winOddsByNumber: ReadonlyMap<number, number>;
  /** 馬番 → 複勝の払戻から求めたオッズ */
  placeOddsByNumber: ReadonlyMap<number, number>;
  /** 障害の同じ列は「平均1F」で、上がり3Fではない */
  hasLast3f: boolean;
}

const RACE_UNIT_SEPARATOR = /<div class="race_result_unit" id="race_result_\d+R">/;
const NOT_STARTED = /除外|取消/;

/** 結果ページから全レースを抽出する。結果ページでなければ races も skipped も空 */
export function parseResultPage(html: string): JRAResultPage {
  const page: JRAResultPage = { races: [], skipped: [] };
  html.split(RACE_UNIT_SEPARATOR).slice(1).forEach((unit, index) => {
    const label = `${index + 1}番目のレース`;
    const header = parseRaceHeader(unit);
    const body = unit.match(/<caption class="sr-only">レース結果[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/)?.[1];
    if (!header?.venue || !body) {
      page.skipped.push(`${label}: レース条件か結果の表を読めません`);
      return;
    }
    const raceNumber = header.raceNumber || index + 1;
    const { race, skipped } = parseRunners(unit, body);
    page.skipped.push(...skipped.map(reason => `${label}: ${reason}`));
    // 表の形が変わったときに「誰も出走していない」と扱うと、登録済みの出走を消してしまう
    if (race.runners.length === 0) {
      page.skipped.push(`${label}: 出走馬を1頭も読めません`);
      return;
    }
    page.races.push({ header: { ...header, raceNumber }, ...race });
  });
  return page;
}

function parseRunners(
  unit: string,
  body: string
): { race: Pick<JRAResultRace, 'runners' | 'unreadRunners'>; skipped: string[] } {
  const rows = body.split(/<tr>/).slice(1).filter(row => row.includes('class="place"'));
  const starters = rows.filter(row => !NOT_STARTED.test(textOf(row, 'place')));
  const context = buildContext(unit, starters);

  const runners: JRAResultRunner[] = [];
  const skipped: string[] = [];
  for (const row of starters) {
    const runner = parseRunner(row, context);
    if (typeof runner === 'string') skipped.push(runner);
    else runners.push(runner);
  }
  return { race: { runners, unreadRunners: skipped.length }, skipped };
}

function buildContext(unit: string, starters: string[]): RaceContext {
  const winner = starters.find(row => textOf(row, 'place') === '1');
  return {
    winnerTimeMs: winner ? parseFinishTimeMs(textOf(winner, 'time')) : undefined,
    winOddsByNumber: parsePayoutOdds(unit, '単勝'),
    placeOddsByNumber: parsePayoutOdds(unit, '複勝'),
    hasLast3f: !unit.includes('class="f_time">平均1F<')
  };
}

/** 払戻は100円あたりの円なので、100で割るとオッズになる */
function parsePayoutOdds(unit: string, betType: '単勝' | '複勝'): ReadonlyMap<number, number> {
  const payouts = [...unit.matchAll(new RegExp(`aria-label="${betType}、(\\d+)番、([\\d,]+)円`, 'g'))];
  return new Map(payouts.map(m => [Number(m[1]), Number(m[2].replace(/,/g, '')) / 100]));
}

/** @returns 読めない行は理由の文字列 */
function parseRunner(row: string, context: RaceContext): JRAResultRunner | string {
  const horse = row.match(/pw01dud\d\d(\d{10})[^>]*>([^<]+)<\/a>/);
  const horseNumber = Number(textOf(row, 'num'));
  if (!horse || !horseNumber) return `馬名か馬番を読めません（馬番: ${textOf(row, 'num') || '不明'}）`;

  const place = textOf(row, 'place');
  const finish = parseFinish(place);
  if (!finish) return `${horse[2].trim()}: 着順の表記「${place}」を解釈できません`;

  const age = textOf(row, 'age').match(/(牡|牝|せん|セン|セ|騸)\s*(\d+)/);
  const bodyWeight = textOf(row, 'h_weight').match(/(\d+)(?:\(([+-]?\d+)\))?/);
  const popularity = Number(textOf(row, 'pop'));

  return {
    sex: age ? normalizeSex(age[1]) : undefined,
    age: age ? Number(age[2]) : undefined,
    trainerName: personName(cellOf(row, 'trainer')) || undefined,
    entry: {
      horseName: horse[2].trim(),
      jraHorseId: horse[1],
      jockeyName: personName(cellOf(row, 'jockey')),
      frameNumber: Number(cellOf(row, 'waku').match(/waku\/(\d)/)?.[1]) || undefined,
      horseNumber,
      assignedWeight: Number(textOf(row, 'weight').match(/[\d.]+/)?.[0]) || undefined,
      popularity: popularity >= 1 ? popularity : undefined,
      horseWeight: bodyWeight ? Number(bodyWeight[1]) : undefined,
      weightChange: bodyWeight?.[2] ? Number(bodyWeight[2]) : undefined
    },
    result: {
      ...finish,
      ...parseTimes(row, context),
      finalWinOdds: finish.finishPosition === 1 ? context.winOddsByNumber.get(horseNumber) : undefined,
      finalPlaceOdds: context.placeOddsByNumber.get(horseNumber)
    }
  };
}

function parseFinish(place: string): Pick<ResultImportData, 'finishPosition' | 'finishStatus'> | null {
  if (/^\d+$/.test(place)) return { finishPosition: Number(place), finishStatus: '完走' };
  if (place.includes('中止')) return { finishStatus: '中止' };
  if (place.includes('失格')) return { finishStatus: '失格' };
  return null;
}

function parseTimes(row: string, context: RaceContext): ResultImportData {
  const finishTime = textOf(row, 'time') || undefined;
  const finishTimeMs = parseFinishTimeMs(finishTime);
  const last3f = context.hasLast3f ? Number(textOf(row, 'f_time')) : 0;
  const corners = [...cellOf(row, 'corner').matchAll(/<li[^>]*>(\d+)<\/li>/g)].map(m => m[1]);
  const { winnerTimeMs } = context;

  return {
    finishTime,
    finishTimeMs,
    margin: textOf(row, 'margin') || undefined,
    marginSeconds:
      finishTimeMs != null && winnerTimeMs != null ? (finishTimeMs - winnerTimeMs) / 1000 : undefined,
    last3fTime: last3f > 0 ? last3f : undefined,
    cornerPositions: corners.join('-') || undefined
  };
}

function cellOf(row: string, className: string): string {
  return row.match(new RegExp(`<td class="${className}">([\\s\\S]*?)</td>`))?.[1] ?? '';
}

function textOf(row: string, className: string): string {
  return stripTags(cellOf(row, className));
}

/**
 * 騎手名・調教師名
 *
 * @remarks
 * 出馬表の抽出は前後の空白を落とすだけなので、`stripTags` のように空白をまとめない
 * （表記が違うと同じ人が別人として登録される）。先頭の減量記号は外す。
 */
function personName(cell: string): string {
  return cell
    .replace(/<span[^>]*class="mark[^"]*"[^>]*>[^<]*<\/span>/g, '')
    .replace(/<[^>]*>/g, '')
    .trim()
    .replace(/^[▲△☆◇★]\s*/, '');
}
