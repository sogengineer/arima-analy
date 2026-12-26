import { afterEach, describe, expect, it, jest, spyOn } from 'bun:test';
import http from 'node:http';
import https from 'node:https';
import { JRAFetcher } from '@/utils/JRAFetcher';

describe('JRAFetcher', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    'https://example.com/JRADB/accessS.html',
    'https://jra.go.jp.example.com/',
    'file:///etc/hosts'
  ])('許可していない宛先への POST は送る前に拒む: %s', async url => {
    const httpsRequest = spyOn(https, 'request');
    const httpRequest = spyOn(http, 'request');

    const result = await new JRAFetcher().postForm(url, { cname: 'x' });

    expect(result.success).toBe(false);
    expect(httpsRequest).not.toHaveBeenCalled();
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('指定した間隔から経過時間を引いて待つ', () => {
    expect(JRAFetcher.waitMs(100_000, 103_000, 10_000)).toBe(7000);
    expect(JRAFetcher.waitMs(100_000, 111_000, 10_000)).toBeLessThanOrEqual(0);
  });

  it('指定が無いか短いときは2秒空ける', () => {
    expect(JRAFetcher.waitMs(100_000, 100_000)).toBe(2000);
    expect(JRAFetcher.waitMs(100_000, 100_000, 500)).toBe(2000);
  });
});
