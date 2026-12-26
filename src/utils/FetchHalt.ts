/** 以後1件も送らずに実行を終える */
export class FetchHalt extends Error {
  constructor(
    message: string,
    /** 上限に達しただけなら false */
    readonly abnormal = true
  ) {
    super(message);
  }
}
