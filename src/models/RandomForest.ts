/**
 * レース単位で標本を抜くランダムフォレスト（二値・確率）
 *
 * @remarks
 * npm の `ml-random-forest` は各木が多数決の結果（1着か否か）しか返さず、勝率が1割に満たない
 * 馬の間で差が付かないうえ、レース単位の抽出もできないので使わない。
 */

export interface ForestOptions {
  trees: number;
  /** 葉に残す最小の行数 */
  minLeaf: number;
  /** 分岐ごとに調べる特徴量の数 */
  featuresPerSplit: number;
  /** 1本の木に使うレースの割合 */
  raceFraction: number;
  /** 値を区切る数（256以下） */
  bins: number;
  seed: number;
}

export interface ForestData {
  /** 特徴量ごとの値の並び */
  columns: Float64Array[];
  /** 1 = 1着 */
  labels: Uint8Array;
  /** 行 → レースの通し番号（0始まり。同じレースの行は連続する） */
  raceOf: Int32Array;
}

export interface RandomForest {
  /** 1着の確率（葉の勝率の平均） */
  predict(row: ArrayLike<number>): number;
  /** その行のレースを使わずに育てた木だけでの予測。該当する木が無ければ NaN */
  outOfBag: Float64Array;
}

type TreeNode =
  | { value: number }
  | { feature: number; threshold: number; left: TreeNode; right: TreeNode };

/** 区間番号に直した特徴量1本 */
interface BinnedColumn {
  codes: Uint8Array;
  /** 区間 b と b+1 の境の値 */
  edges: number[];
}

interface Split {
  feature: number;
  bin: number;
  /** 左右の葉の不純度の下がり方を比べる値（大きいほど良い） */
  score: number;
}

/** 1本の木を育てる間、変わらない材料と作業領域 */
interface Growth {
  binned: BinnedColumn[];
  labels: Uint8Array;
  options: ForestOptions;
  random: () => number;
  /** この木が使う行。分岐のたびに左右へ並べ替える */
  rows: Int32Array;
  featureOrder: Int32Array;
}

/** 区間番号を Uint8Array に入れるための上限 */
const MAX_BINS = 256;
/** 木ごとの乱数の種を離すための奇数 */
const TREE_SEED_STEP = 0x9e3779b1;

/** mulberry32（決定論的PRNG） */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 値の種類が少なければ隣り合う値の中間、多ければ分位点を区切りにする */
function binEdges(values: Float64Array, bins: number): number[] {
  const sorted = Float64Array.from(values).sort();
  const unique = [...new Set(sorted)];
  if (unique.length <= bins) {
    return unique.slice(1).map((value, i) => (unique[i] + value) / 2);
  }

  const edges: number[] = [];
  for (let b = 1; b < bins; b++) {
    const at = Math.floor((b * sorted.length) / bins);
    const edge = (sorted[at - 1] + sorted[at]) / 2;
    if (edges.length === 0 || edge > edges[edges.length - 1]) edges.push(edge);
  }
  return edges;
}

/** 値以上になる最初の区切りの位置 */
function binIndex(edges: number[], value: number): number {
  let low = 0;
  let high = edges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (value <= edges[middle]) high = middle;
    else low = middle + 1;
  }
  return low;
}

function binColumn(values: Float64Array, bins: number): BinnedColumn {
  const edges = binEdges(values, bins);
  return { codes: Uint8Array.from(values, value => binIndex(edges, value)), edges };
}

/** 重複なしでレースを抜き、抜いたレースに 1 を立てる */
function sampleRaces(races: number, fraction: number, random: () => number): Uint8Array {
  const order = Int32Array.from({ length: races }, (_, race) => race);
  const inBag = new Uint8Array(races);
  const pick = Math.round(races * fraction);
  for (let i = 0; i < pick; i++) {
    const j = i + Math.floor(random() * (races - i));
    const race = order[j];
    order[j] = order[i];
    order[i] = race;
    inBag[race] = 1;
  }
  return inBag;
}

/** その特徴量で最も良い分け目。分けられる値が無ければ varies が false */
function scanFeature(
  growth: Growth,
  range: { start: number; end: number; wins: number },
  feature: number
): { varies: boolean; split: Split | null } {
  const { binned, labels, rows, options } = growth;
  const { codes, edges } = binned[feature];
  const size = edges.length + 1;
  const count = new Int32Array(size);
  const winSum = new Int32Array(size);
  for (let i = range.start; i < range.end; i++) {
    const code = codes[rows[i]];
    count[code]++;
    winSum[code] += labels[rows[i]];
  }

  const total = range.end - range.start;
  let split: Split | null = null;
  let leftCount = 0;
  let leftWins = 0;
  let filled = 0;
  for (let bin = 0; bin < size; bin++) {
    if (count[bin] === 0) continue;
    filled++;
    leftCount += count[bin];
    leftWins += winSum[bin];
    const rightCount = total - leftCount;
    if (leftCount < options.minLeaf || rightCount < options.minLeaf) continue;
    const rightWins = range.wins - leftWins;
    const score = (leftWins * leftWins) / leftCount + (rightWins * rightWins) / rightCount;
    if (score > (split?.score ?? 0)) split = { feature, bin, score };
  }
  return { varies: filled > 1, split };
}

/**
 * 無作為に選んだ特徴量の中から最も良い分け目を探す。
 * 選んだ特徴量がどれも定数なら、値の分かれる特徴量が出るまで調べ続ける
 */
function findSplit(
  growth: Growth,
  range: { start: number; end: number; wins: number }
): Split | null {
  const { featureOrder, random, options } = growth;
  const features = featureOrder.length;
  let best: Split | null = null;
  let visited = 0;
  let usable = 0;
  while (visited < features && (visited < options.featuresPerSplit || usable === 0)) {
    const j = visited + Math.floor(random() * (features - visited));
    const feature = featureOrder[j];
    featureOrder[j] = featureOrder[visited];
    featureOrder[visited] = feature;
    visited++;
    const { varies, split } = scanFeature(growth, range, feature);
    if (varies) usable++;
    if (split && split.score > (best?.score ?? 0)) best = split;
  }
  return best;
}

/** 分け目以下の行を前に寄せ（順序は保つ）、右側の開始位置を返す */
function partitionRows(growth: Growth, start: number, end: number, split: Split): number {
  const { rows } = growth;
  const { codes } = growth.binned[split.feature];
  const right: number[] = [];
  let next = start;
  for (let i = start; i < end; i++) {
    if (codes[rows[i]] <= split.bin) rows[next++] = rows[i];
    else right.push(rows[i]);
  }
  rows.set(right, next);
  return next;
}

function growNode(growth: Growth, start: number, end: number): TreeNode {
  let wins = 0;
  for (let i = start; i < end; i++) wins += growth.labels[growth.rows[i]];
  const total = end - start;
  const leaf = { value: wins / total };
  if (total < 2 * growth.options.minLeaf || wins === 0 || wins === total) return leaf;

  const split = findSplit(growth, { start, end, wins });
  if (!split) return leaf;

  const middle = partitionRows(growth, start, end, split);
  return {
    feature: split.feature,
    threshold: growth.binned[split.feature].edges[split.bin],
    left: growNode(growth, start, middle),
    right: growNode(growth, middle, end)
  };
}

function predictTree(tree: TreeNode, featureValue: (feature: number) => number): number {
  let node = tree;
  while ('feature' in node) {
    node = featureValue(node.feature) <= node.threshold ? node.left : node.right;
  }
  return node.value;
}

/** 木の乱数は種と木の番号だけで決める。ある行の結果が、その行を使わない木を変えないようにするため */
function growTree(
  data: ForestData,
  binned: BinnedColumn[],
  options: ForestOptions,
  treeIndex: number
): { tree: TreeNode; inBag: Uint8Array } {
  const random = createRandom(options.seed + treeIndex * TREE_SEED_STEP);
  const races = data.raceOf[data.raceOf.length - 1] + 1;
  const inBag = sampleRaces(races, options.raceFraction, random);
  const rows: number[] = [];
  for (let i = 0; i < data.raceOf.length; i++) {
    if (inBag[data.raceOf[i]] === 1) rows.push(i);
  }

  const growth: Growth = {
    binned,
    labels: data.labels,
    options,
    random,
    rows: Int32Array.from(rows),
    featureOrder: Int32Array.from(binned, (_, feature) => feature)
  };
  return { tree: growNode(growth, 0, rows.length), inBag };
}

export function trainRandomForest(data: ForestData, options: ForestOptions): RandomForest {
  if (options.bins > MAX_BINS) {
    throw new Error(`bins は ${MAX_BINS} 以下にしてください: ${options.bins}`);
  }

  const size = data.labels.length;
  const binned = data.columns.map(column => binColumn(column, options.bins));
  const outOfBagSum = new Float64Array(size);
  const outOfBagCount = new Int32Array(size);
  const trees: TreeNode[] = [];

  for (let t = 0; t < options.trees; t++) {
    const { tree, inBag } = growTree(data, binned, options, t);
    trees.push(tree);
    for (let i = 0; i < size; i++) {
      if (inBag[data.raceOf[i]] === 1) continue;
      outOfBagSum[i] += predictTree(tree, feature => data.columns[feature][i]);
      outOfBagCount[i]++;
    }
  }

  return {
    predict(row) {
      let sum = 0;
      for (const tree of trees) sum += predictTree(tree, feature => row[feature]);
      return sum / trees.length;
    },
    outOfBag: outOfBagSum.map((sum, i) =>
      outOfBagCount[i] > 0 ? sum / outOfBagCount[i] : Number.NaN
    )
  };
}
