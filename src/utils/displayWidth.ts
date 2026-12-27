/**
 * 端末に表を出すときの表示幅
 */

/** 日本語（全角）を2桁として数えた表示幅 */
export function visualWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 0xff ? 2 : 1;
  }
  return width;
}

/** 表示幅が `width` になるまで右に空白を足す。足りなくても次の列と付かないよう1つは空ける */
export function padVisualEnd(text: string, width: number): string {
  return text + ' '.repeat(Math.max(1, width - visualWidth(text)));
}
