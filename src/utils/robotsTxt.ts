/** robots.txt の `User-agent: *` と、自分を名指しした記述を読む */

import { RESULT_FETCH_POLICY } from '@/constants/FetchConstants';

const PRODUCT_NAME = RESULT_FETCH_POLICY.userAgent.split('/')[0].toLowerCase();

export interface RobotsRules {
  /** 指定が無ければ 0。数値として読めない指定があれば null */
  crawlDelaySeconds: number | null;
  /** 調べたパスが Disallow に当たるか */
  disallowed: boolean;
}

interface RobotsLine {
  key: string;
  value: string;
}

/**
 * @remarks
 * Allow は見ない。Disallow に当たれば取らない側に倒す。
 */
export function parseRobotsTxt(text: string, path: string): RobotsRules {
  let crawlDelaySeconds: number | null = 0;
  let disallowed = false;

  for (const { key, value } of linesForUs(text)) {
    if (key === 'disallow' && matchesPath(value, path)) disallowed = true;
    if (key === 'crawl-delay') crawlDelaySeconds = longerDelay(crawlDelaySeconds, value);
  }
  return { crawlDelaySeconds, disallowed };
}

/** 読めない値を 0 とみなすと短い間隔で送りうるので、null を引き継ぐ */
function longerDelay(current: number | null, value: string): number | null {
  if (current === null || !/^(\d+(\.\d*)?|\.\d+)$/.test(value)) return null;
  return Math.max(current, Number(value));
}

/**
 * `*` か自分の製品名を含むグループの規則行。連続する User-agent 行は1つのグループ
 *
 * @remarks
 * 名指しがあっても `*` を外さず、両方を合わせて厳しい側に従う。
 * バージョン付き（`製品名/1.0`）の名指しも、版を問わず自分宛てとする。
 */
function linesForUs(text: string): RobotsLine[] {
  const rules: RobotsLine[] = [];
  let applies = false;
  let readingAgents = false;

  for (const line of parseLines(text)) {
    if (line.key === 'user-agent') {
      const agent = line.value.toLowerCase().split('/')[0].trim();
      applies = (readingAgents && applies) || agent === '*' || agent === PRODUCT_NAME;
      readingAgents = true;
    } else if (line.key === 'disallow' || line.key === 'allow' || line.key === 'crawl-delay') {
      readingAgents = false;
      if (applies) rules.push(line);
    }
  }
  return rules;
}

function parseLines(text: string): RobotsLine[] {
  const lines: RobotsLine[] = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n|\r/)) {
    const [body = ''] = raw.split('#');
    const colon = body.indexOf(':');
    if (colon < 0) continue;
    lines.push({
      key: body.slice(0, colon).trim().toLowerCase(),
      value: body.slice(colon + 1).trim()
    });
  }
  return lines;
}

/** 前方一致。`*` は任意の文字列、末尾の `$` は終端 */
function matchesPath(rule: string, path: string): boolean {
  if (rule === '') return false;
  const anchored = rule.endsWith('$');
  const body = anchored ? rule.slice(0, -1) : rule;
  const pattern = body
    .split('*')
    .map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${pattern}${anchored ? '$' : ''}`).test(path);
}
