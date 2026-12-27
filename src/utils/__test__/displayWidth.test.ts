import { describe, it, expect } from 'bun:test';
import { padVisualEnd, visualWidth } from '@/utils/displayWidth';

describe('表示幅', () => {
  it('全角は2桁、半角は1桁として数える', () => {
    expect(visualWidth('ML順位')).toBe(6);
    expect(visualWidth('クロワ 1番')).toBe(10);
    expect(visualWidth('')).toBe(0);
  });

  it('指定の表示幅まで空白を足す', () => {
    expect(padVisualEnd('人気', 8)).toBe('人気    ');
  });

  it('詰める幅が足りないときも、空白を1つは足す', () => {
    expect(padVisualEnd('クロワデュノール', 16)).toBe('クロワデュノール ');
    expect(padVisualEnd('abcdef', 3)).toBe('abcdef ');
  });
});
