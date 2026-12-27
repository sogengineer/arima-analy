/** 別の OS プロセスとしてロックを取り、取れたかを stdout に出して持ち続ける */

import { FetchLock } from '@/utils/FetchLock';

const lock = FetchLock.acquire(process.argv[2] ?? '');
console.log('locked');
// 親のテストが途中で落ちても、残り続けない
setTimeout(() => lock.release(), 30_000);
