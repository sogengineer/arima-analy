import { describe, expect, it } from 'bun:test';
import { monthPageCname, resultPageLinks } from '@/utils/JRAResultSearchPage';

/** 実ページから必要な行だけを抜いた断片 */
const TOP = `var objParam = new Array();objParam["2601"]="CB";objParam["2606"]="D1";objParam["2612"]="5F";`;

function dayLink(cname: string): string {
  return `<a href="#" onclick="return doAction('/JRADB/accessS.html', '${cname}');">3回東京1日</a>`;
}

describe('monthPageCname', () => {
  it('表のチェック文字を付ける', () => {
    expect(monthPageCname(TOP, '202606')).toBe('pw01skl10202606/D1');
  });

  it('表に無い月は null', () => {
    expect(monthPageCname(TOP, '202001')).toBeNull();
  });
});

describe('resultPageLinks', () => {
  it('対象の月の開催日を新しい順に、結果ページの cname にする', () => {
    const page = [
      dayLink('pw01srl10052026030120260606/4F'),
      dayLink('pw01srl10092026030220260607/65'),
      dayLink('pw01srl10052026020120260530/11'),
      dayLink('pw01skl10202605/03')
    ].join('\n');

    expect(resultPageLinks(page, '202606')).toEqual([
      { key: '092026030220260607', date: '20260607', cname: 'pw01ses10092026030220260607/6E' },
      { key: '052026030120260606', date: '20260606', cname: 'pw01ses10052026030120260606/58' }
    ]);
  });

  it('チェック文字は256で折り返す', () => {
    const [link] = resultPageLinks(dayLink('pw01srl10052026030120260606/FC'), '202606');
    expect(link?.cname).toEndWith('/05');
  });

  it('数字でない key は拾わない', () => {
    expect(resultPageLinks(dayLink('pw01srl10../../../../20260606/4F'), '202606')).toEqual([]);
  });
});
