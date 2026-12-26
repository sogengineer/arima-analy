/** 学習・検証の下限しきい値 */

/** walk-forward と λ 選択の内側分割で学習に必要な最小出走行数 */
export const MIN_TRAINING_SAMPLES = 50;

/**
 * `trainModels` に必要な、勝ち馬の分かる最小レース数
 *
 * @remarks
 * これより少ないとML評価が横並びに近く、混ぜると市場だけの予測より悪くなる。
 */
export const MIN_TRAINING_RACES = 60;

/** walk-forward 検証に必要な最小レース数 */
export const MIN_WALK_FORWARD_RACES = 10;

/**
 * walk-forward の検証ブロックを開始するのに必要な最小学習レース数
 *
 * @remarks
 * 特徴量の多いモデルを数十レースで学習すると係数が安定せず、序盤ブロックの指標が
 * 「モデルの汎化性能」ではなく「学習データ不足の症状」になる。
 * これを下回るブロックはスキップして総合指標からも除外する。`--min-train` で変更できる。
 */
export const DEFAULT_MIN_TRAIN_RACES = 150;

/**
 * 既定の L2 強度
 *
 * @remarks
 * 学習関数を `l2` 指定なしで直接呼ぶときだけ使う。
 * `ml --validate` と `trainModels` は学習窓の内側分割で λ を選ぶ。
 */
export const DEFAULT_L2 = 100;
