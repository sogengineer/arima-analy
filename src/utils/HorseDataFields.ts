import type { HorseBasicInfo, PreviousRaceResult } from '@/types/HorseData';

const PREVIOUS_RACE_POSITIONS: PreviousRaceResult['position'][] = [
  'front',
  'second',
  'third',
  'fourth'
];

/**
 * JRA表記の性別文字を正規化する
 *
 * @remarks
 * 「せん」「セン」「セ」「騸」はいずれも騸馬（結果ページは「せん」）。それ以外は '牡' なので、読めなかった値は渡さない。
 */
export function normalizeSex(raw: string | undefined): '牡' | '牝' | '騸' {
  if (raw === '牝') return '牝';
  if (raw === 'せん' || raw === 'セン' || raw === 'セ' || raw === '騸') return '騸';
  return '牡';
}

/** 出馬表の `<p class="age">牡4/青鹿</p>`。読めなければどちらも undefined */
export function parseSexAge(html: string): Pick<HorseBasicInfo, 'sex' | 'age'> {
  const block = html.match(/<p class="age">(.*?)<\/p>/)?.[1];
  const match = block?.match(/(牡|牝|せん|セン|セ|騸)\s*(\d{1,2})/);
  if (!match) return { sex: undefined, age: undefined };
  return { sex: normalizeSex(match[1]), age: Number(match[2]) };
}

/** 外国の調教師にはリンクが無いので、所属の表記を除いた残り全部を名前にする */
export function parseTrainerName(html: string): string {
  const block = html.match(/<p class="trainer">(.*?)<\/p>/)?.[1] ?? '';
  return block
    .replace(/<span class="division">.*?<\/span>/g, '')
    .replace(/<[^>]*>/g, '')
    .trim();
}

/**
 * 騎手名・調教師名
 *
 * @remarks
 * 出馬表の抽出は前後の空白を落とすだけなので、`stripTags` のように空白をまとめない
 * （表記が違うと同じ人が別人として登録される）。先頭の減量記号は外す。
 */
export function personName(cell: string): string {
  return cell
    .replace(/<span[^>]*class="mark[^"]*"[^>]*>[^<]*<\/span>/g, '')
    .replace(/<[^>]*>/g, '')
    .trim()
    .replace(/^[▲△☆◇★]\s*/, '');
}

const trimmed = (match: RegExpMatchArray | null): string => (match ? match[1].trim() : '');

const toInt = (match: RegExpMatchArray | null, fallback: number): number =>
  match ? Number.parseInt(match[1], 10) : fallback;

/**
 * 前走セル1件分のHTMLを1レコードに組み立てる
 *
 * @returns 日付が読めないセルは前走として扱わないため null
 */
function parsePreviousRace(
  pastData: string,
  position: PreviousRaceResult['position']
): PreviousRaceResult | null {
  const dateMatch = pastData.match(/<div class="date">(.*?)<\/div>/);
  if (!dateMatch) return null;

  const jockeyRawMatch = pastData.match(/<div class="jockey">(.*?)<\/div>/);
  const jockey = personName(jockeyRawMatch?.[1] ?? '');

  const placeMatch = pastData.match(/<div class="place">(\d+)<span>/);
  const weightMatch = pastData.match(/<div class="weight">\s*([\d.]+)<span>kg<\/span>/);
  const timeMatch = pastData.match(/<p class="time">(.*?)<\/p>/);
  const horseWeightMatch = pastData.match(/<p class="h_weight">(\d+)<span>kg<\/span>/);
  const winnerMatch = pastData.match(/<p class="fin">(.*?)<span/);
  const popularityMatch = pastData.match(/<span class="pop">(\d+)<span>番人気<\/span>/);
  // 海外のレース名にはリンクが無い
  const raceName = pastData.match(/<div class="name">(.*?)<\/div>/s)?.[1] ?? '';

  return {
    position,
    date: dateMatch[1].trim(),
    track: trimmed(pastData.match(/<div class="rc">(.*?)<\/div>/)),
    raceName: raceName.replace(/<[^>]*>/g, '').trim(),
    place: placeMatch ? placeMatch[1] : '',
    totalHorses: toInt(pastData.match(/<span class="max">(\d+)<span>頭<\/span>/), 0),
    gateNumber: toInt(pastData.match(/<span class="gate">(\d+)<span>番<\/span>/), 0),
    popularity: popularityMatch ? Number(popularityMatch[1]) : undefined,
    jockey,
    weight: weightMatch ? Number.parseFloat(weightMatch[1]) : 0,
    distance: trimmed(pastData.match(/<span class="dist">(.*?)<\/span>/)),
    trackCondition: trimmed(pastData.match(/<span class="condition">(.*?)<\/span>/)),
    time: timeMatch ? timeMatch[1].trim() : undefined,
    horseWeight: horseWeightMatch ? Number.parseInt(horseWeightMatch[1], 10) : undefined,
    winner: winnerMatch ? winnerMatch[1].trim() : undefined
  };
}

/**
 * 出走馬行の前走セル（p1=前走, p2=前々走, p3=3走前, p4=4走前）を解析する
 */
export function parsePreviousRaces(
  pastRacesHtml: string,
  maxRaces: number
): PreviousRaceResult[] {
  const races: PreviousRaceResult[] = [];
  const pastMatches = pastRacesHtml.matchAll(/<td class="past p(\d+)[^"]*"[^>]*>([\s\S]*?)<\/td>/g);

  for (const match of pastMatches) {
    const raceIndex = Number.parseInt(match[1], 10) - 1;
    if (raceIndex >= maxRaces) continue;

    const pastData = match[2];
    if (!pastData.trim()) continue;

    const race = parsePreviousRace(pastData, PREVIOUS_RACE_POSITIONS[raceIndex] || 'fourth');
    if (race) races.push(race);
  }

  // position順にソート
  return races.sort(
    (a, b) => PREVIOUS_RACE_POSITIONS.indexOf(a.position) - PREVIOUS_RACE_POSITIONS.indexOf(b.position)
  );
}
