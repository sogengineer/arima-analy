import { describe, expect, it } from 'bun:test';
import { parseRobotsTxt } from '@/utils/robotsTxt';

const PATH = '/JRADB/accessS.html';

describe('parseRobotsTxt', () => {
  it('指定が無ければ制限なし', () => {
    expect(parseRobotsTxt('', PATH)).toEqual({ crawlDelaySeconds: 0, disallowed: false });
    expect(parseRobotsTxt('User-agent: *\nDisallow:\n', PATH).disallowed).toBe(false);
  });

  it('Crawl-delay を読む', () => {
    expect(parseRobotsTxt('User-agent: *\r\nCrawl-delay: 30 # 秒\r\n', PATH).crawlDelaySeconds).toBe(30);
  });

  it.each(['/', '/JRADB/', '/JRADB/accessS.html', '/*/accessS', '/*.html$'])('Disallow: %s は当たる', rule => {
    expect(parseRobotsTxt(`User-agent: *\nDisallow: ${rule}`, PATH).disallowed).toBe(true);
  });

  it.each(['/JRADB/accessD.html', '/keiba/', '/JRADB$'])('Disallow: %s は当たらない', rule => {
    expect(parseRobotsTxt(`User-agent: *\nDisallow: ${rule}`, PATH).disallowed).toBe(false);
  });

  it('別の User-agent 向けの記述は無視する', () => {
    const text = 'User-agent: OtherBot\nDisallow: /\nCrawl-delay: 99\n\nUser-agent: *\nDisallow: /private/';
    expect(parseRobotsTxt(text, PATH)).toEqual({ crawlDelaySeconds: 0, disallowed: false });
  });

  it('連続する User-agent 行は同じグループ', () => {
    const text = 'User-agent: *\nUser-agent: OtherBot\nDisallow: /JRADB/';
    expect(parseRobotsTxt(text, PATH).disallowed).toBe(true);
  });

  it.each(['personal-race-results-fetcher', 'Personal-Race-Results-Fetcher'])(
    '自分の製品名 %s を名指しした記述にも従う',
    name => {
      const text = `User-agent: ${name}\nDisallow: /\nCrawl-delay: 60\n\nUser-agent: *\nDisallow: /private/\nCrawl-delay: 20`;
      expect(parseRobotsTxt(text, PATH)).toEqual({ crawlDelaySeconds: 60, disallowed: true });
    }
  );

  it('名指しの記述があっても * の禁止と長い間隔に従う', () => {
    const text = 'User-agent: personal-race-results-fetcher\nCrawl-delay: 1\n\nUser-agent: *\nDisallow: /JRADB/\nCrawl-delay: 30';
    expect(parseRobotsTxt(text, PATH)).toEqual({ crawlDelaySeconds: 30, disallowed: true });
  });

  it.each(['', 'abc', '10秒', '-1', '1e3', '0x10', '30,0'])('読めない Crawl-delay（%j）は0とみなさない', value => {
    const text = `User-agent: *\nCrawl-delay: 30\nCrawl-delay: ${value}\nCrawl-delay: 5`;
    expect(parseRobotsTxt(text, PATH).crawlDelaySeconds).toBeNull();
  });

  it('小数の Crawl-delay は読む', () => {
    expect(parseRobotsTxt('User-agent: *\nCrawl-delay: 12.5', PATH).crawlDelaySeconds).toBe(12.5);
  });

  it.each(['personal-race-results-fetcher/1.0', 'Personal-Race-Results-Fetcher/2'])(
    'バージョン付きの名指し %s にも従う',
    name => {
      const text = `User-agent: ${name}\nDisallow: /JRADB/`;
      expect(parseRobotsTxt(text, PATH).disallowed).toBe(true);
    }
  );
});
