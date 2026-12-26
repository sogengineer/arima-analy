/**
 * 機械学習モデルの CLI 表示
 *
 * @remarks
 * 数値は呼び出し側で確定済み。ここでは整形して console へ出すだけ。
 */

import { BLEND_RATIO_LABEL } from './FinalProbability';
import type {
  AdoptionGate,
  CalibrationBin,
  EvaluationMetrics,
  ModelStats,
  PredictionResult,
  SkippedBlock,
  WalkForwardBlock,
  WalkForwardResult
} from './MachineLearningTypes';
import {
  MARKET_FEATURE_NAMES,
  ML_FEATURE_NAMES,
  SMALL_MODEL_FEATURE_NAMES
} from '@/features/FeatureBuilder';

/** 小モデルが市場系に足している特徴量の一覧（表示用） */
const SMALL_MODEL_EXTRA_FEATURES = SMALL_MODEL_FEATURE_NAMES.filter(
  n => !MARKET_FEATURE_NAMES.includes(n)
).join('・');

/** 重み差の方向を表す矢印 */
function weightDiffArrow(diff: number): string {
  if (diff > 0.02) return '↑';
  if (diff < -0.02) return '↓';
  return ' ';
}

export function printTrainingResults(stats: ModelStats | null): void {
  if (!stats?.win) return;

  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('📈 モデル訓練結果');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  if (stats.lambda !== null) {
    console.log('【L2強度 λ（学習データの内側分割で選択）】');
    console.log(`  ${formatLambda(stats.lambda)}\n`);
  }

  console.log('【収束】');
  console.log(
    `  単勝モデル: ${stats.win.iterations}反復 / ${stats.win.converged ? '収束' : '打ち切り'} / loss ${stats.win.finalLoss.toFixed(4)}\n`
  );

  if (stats.inSample) {
    console.log('【in-sample 参考値】※ 汎化性能ではない。ml --validate を参照');
    console.log(`  勝ち馬 log loss: ${stats.inSample.logLoss.toFixed(4)}`);
    console.log(`  top-1 的中率:    ${(stats.inSample.top1Accuracy * 100).toFixed(1)}%\n`);
  }

  console.log('【ML評価の特徴量寄与度（標準化係数）】');
  // MLが使わない特徴量は常に0なので並べない
  const used = stats.featureImportance.filter(f => ML_FEATURE_NAMES.includes(f.name));
  used.forEach((f, i) => {
    const bar = '█'.repeat(Math.max(0, Math.round(f.value * 60)));
    console.log(
      `  ${(i + 1).toString().padStart(2)}. ${f.name.padEnd(14)} ${bar} ${(f.value * 100).toFixed(1)}%`
    );
  });
  console.log('');
}

/** walk-forward の結果を表示 */
export function printWalkForward(result: WalkForwardResult): void {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('🧪 walk-forward 検証（時系列ブロック・シャッフルなし）');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  if (result.insufficientReason) {
    console.log(`⚠️  ${result.insufficientReason}`);
    return;
  }

  displayBlockTable(result.blocks);
  displaySkippedBlocks(result.skippedBlocks, result.minTrainRaces);
  displayBaselineComparison(result);
  displayCalibrationTable(result.calibration);
  printGate(result.gate);
}

/** ブロック別の指標を表示（選ばれた λ つき） */
function displayBlockTable(blocks: WalkForwardBlock[]): void {
  console.log('【ブロック別】');
  console.log('ブロック  期間                    学習  検証  logloss  top1       λ  内側fold');
  console.log('-'.repeat(84));
  for (const b of blocks) {
    console.log(
      `  ${b.block.toString().padStart(2)}    ${b.from}〜${b.to}  ${b.trainRaces
        .toString()
        .padStart(4)}  ${b.testRaces.toString().padStart(4)}  ${b.metrics.logLoss
        .toFixed(4)
        .padStart(7)}  ${(b.metrics.top1Accuracy * 100).toFixed(1).padStart(5)}%  ${formatLambda(
        b.lambda
      ).padStart(6)}  ${b.innerFolds.toString().padStart(6)}`
    );
  }
  console.log('  ※ λ は **各ブロックの学習窓の内側分割だけ** で選択（検証ブロックは使わない）');
  console.log('  ※ 内側fold=0 は学習窓が短く選択できず既定値へフォールバックしたブロック');
}

/** λ を読みやすく整形 */
function formatLambda(lambda: number): string {
  return lambda >= 1 ? lambda.toString() : lambda.toFixed(2);
}

/** 学習データ不足でスキップしたブロックを表示 */
function displaySkippedBlocks(skipped: SkippedBlock[], minTrainRaces: number): void {
  if (skipped.length === 0) return;
  console.log(`\n【スキップしたブロック】最小学習レース数 ${minTrainRaces}（--min-train で変更）`);
  for (const b of skipped) {
    console.log(
      `  ${b.block.toString().padStart(2)}    ${b.from}〜${b.to}  検証 ${b.testRaces
        .toString()
        .padStart(4)} レース  → ${b.reason}`
    );
  }
  console.log('  ※ スキップしたブロックは総合指標にも較正テーブルにも含めていない');
}

/** 総合指標とベースラインの比較表を表示 */
function displayBaselineComparison(result: WalkForwardResult): void {
  console.log('\n【総合 vs ベースライン】');
  const src = result.marketSourceCounts;
  console.log(
    `  ※ 人気別勝率テーブルの算出元: 単勝オッズ ${src.odds} レース / 人気順位 ${src.popularity} レース`
    + (src.uniform > 0 ? ` / 一様分布 ${src.uniform} レース` : '')
  );
  console.log('指標              最終確率    ML評価    小モデル  市場のみモデル  人気別勝率表  ルールベース');
  console.log('-'.repeat(92));
  const columns = [
    result.overall,
    result.mlOnly,
    result.smallModelBaseline,
    result.marketModelBaseline,
    result.marketBaseline,
    result.ruleBaseline
  ];
  const row = (name: string, pick: (m: EvaluationMetrics) => number, digits = 4) =>
    console.log(
      `${name.padEnd(16)}${columns.map(m => pick(m).toFixed(digits).padStart(12)).join('')}`
    );
  row('log loss(勝馬)', m => m.logLoss);
  row('Brier', m => m.brier);
  row('複勝 log loss', m => m.showLogLoss);
  row('top-1 的中率', m => m.top1Accuracy, 3);
  row('top-3 再現率', m => m.top3Recall, 3);
  row('Spearman', m => m.spearman, 3);
  row('単勝回収率', m => m.winRoi, 3);
  console.log(`\n  ※ 最終確率 = ML評価と市場確率の混合（${BLEND_RATIO_LABEL}）`);
  console.log('  ※ ML評価 = 人気・オッズを使わない');
  console.log(
    `  ※ 「小モデル」= 市場系 + ${SMALL_MODEL_EXTRA_FEATURES} の計 ${SMALL_MODEL_FEATURE_NAMES.length} 次元だけで同じ手続きで学習した同型モデル`
  );
  console.log(
    '  ※ 「市場のみモデル」= 人気・オッズ系特徴量だけを使って同じ手続きで学習した同型モデル'
  );
  console.log(
    '     「人気別勝率表」= 人気順位を固定テーブルで確率化したもの（全馬オッズありならオッズ）'
  );
  if (result.overall.roiRaces === 0) {
    console.log(
      '  ※ 回収率は **算出不能**（全馬に事前オッズが揃うレースが0件）。表の回収率0は「0%」ではない'
    );
    return;
  }
  console.log(
    `  ※ 回収率は全馬に事前オッズが揃う ${result.overall.roiRaces} レースのみで算出（固定オッズ仮定は使わない）`
  );
}

/** 単勝確率の較正テーブルを表示 */
function displayCalibrationTable(calibration: CalibrationBin[]): void {
  console.log('\n【較正テーブル（単勝確率）】');
  console.log('予測区間        件数   平均予測   実績勝率');
  console.log('-'.repeat(46));
  for (const bin of calibration) {
    if (bin.count === 0) continue;
    console.log(
      `${bin.from.toFixed(1)}〜${bin.to.toFixed(1)}    ${bin.count
        .toString()
        .padStart(6)}   ${(bin.avgPredicted * 100).toFixed(1).padStart(7)}%  ${(
        bin.actualRate * 100
      )
        .toFixed(1)
        .padStart(8)}%`
    );
  }
}

/** 採用ゲートの判定を表示 */
export function printGate(gate: AdoptionGate): void {
  console.log('\n【採用ゲート】');
  console.log(
    `  ① log loss < 市場特徴量のみモデル: ${gate.beatsMarketLogLoss ? '✅' : '❌'} (最終確率 ${gate.finalLogLoss.toFixed(4)} vs 市場のみモデル ${gate.marketLogLoss.toFixed(4)})`
  );
  console.log(
    `     ※ 参考: 人気別勝率テーブル ${gate.popularityTableLogLoss.toFixed(4)}（固定表なので判定には使わない）`
  );
  console.log(
    `  ② top-1 ≧ 市場のみモデル または Brier ≦ 市場のみモデル: ${gate.beatsMarketRanking ? '✅' : '❌'}`
  );
  console.log(
    `     top-1  最終確率 ${(gate.finalTop1 * 100).toFixed(1)}% vs 市場のみモデル ${(gate.marketTop1 * 100).toFixed(1)}%`
    + ` / Brier  最終確率 ${gate.finalBrier.toFixed(4)} vs 市場のみモデル ${gate.marketBrier.toFixed(4)}`
  );
  console.log(
    `     ※ 参考: ルールベース top-1 ${(gate.ruleTop1 * 100).toFixed(1)}%（現データではほぼランダムなので判定には使わない）`
  );
  if (gate.passed) {
    console.log('\n  ✅ 判定: 人気だけの予測より確率の精度が高い');
  } else {
    console.log('\n  ❌ 判定: 人気だけの予測より確率の精度は低い');
    console.log('     → 印は最終確率で付け、ML評価は人気との違いを見る材料にする');
  }
}

/** 射影結果を表示 */
export function printProjectionResults(
  comparison: { name: string; current: number; optimized: number; diff: number }[],
  improvement: number
): void {
  console.log('【重み比較（説明用）】');
  console.log('要素          現在    射影     変化');
  console.log('-'.repeat(45));

  for (const c of comparison) {
    const current = (c.current * 100).toFixed(1).padStart(5);
    const optimized = (c.optimized * 100).toFixed(1).padStart(5);
    const sign = c.diff >= 0 ? '+' : '';
    const arrow = weightDiffArrow(c.diff);
    console.log(
      `${c.name.padEnd(10)} ${current}%  ${optimized}%  ${arrow} ${sign}${(c.diff * 100).toFixed(1)}%`
    );
  }

  console.log(`\n📈 in-sample 誤差改善率: ${improvement.toFixed(1)}%`);
  console.log('※ in-sample の値なので、この数字を根拠に重みを差し替えないこと。');
}

/** スコアリング結果と ML 予測のクロスチェックを表示 */
export function printCrossCheck(
  mlPredictions: PredictionResult[],
  scoringResults: { horseId: number; totalScore: number }[]
): void {

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('🔍 スコアリング × 機械学習 クロスチェック');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  console.log('馬名              スコア順  ML順位  単勝確率  判定');
  console.log('-'.repeat(60));

  const scoreRanking = [...scoringResults]
    .sort((a, b) => b.totalScore - a.totalScore)
    .map((s, i) => ({ ...s, scoreRank: i + 1 }));

  const mlRanking = mlPredictions.map((p, i) => ({ ...p, mlRank: i + 1 }));

  for (const score of scoreRanking) {
    const ml = mlRanking.find(m => m.horseId === score.horseId);
    if (!ml) continue;

    const name = ml.horseName.padEnd(14);
    const scoreRank = score.scoreRank.toString().padStart(2);
    const mlRank = ml.mlRank.toString().padStart(2);
    const prob = (ml.winProbability * 100).toFixed(1).padStart(5);

    const rankDiff = Math.abs(score.scoreRank - ml.mlRank);
    let judgment: string;
    if (rankDiff <= 1) {
      judgment = '✅ 一致';
    } else if (score.scoreRank <= 3 && ml.mlRank <= 3) {
      judgment = '⭕ 上位一致';
    } else if (rankDiff >= 5) {
      judgment = '⚠️  乖離大';
    } else {
      judgment = '△ やや乖離';
    }

    console.log(`${name} ${scoreRank}位     ${mlRank}位    ${prob}%  ${judgment}`);
  }

  console.log('\n【乖離馬の分析】');
  const divergent = scoreRanking.filter(s => {
    const ml = mlRanking.find(m => m.horseId === s.horseId);
    return ml && Math.abs(s.scoreRank - ml.mlRank) >= 4;
  });

  if (divergent.length === 0) {
    console.log('  大きな乖離はありません。両モデルの評価は概ね一致しています。');
    return;
  }

  for (const s of divergent) {
    const ml = mlRanking.find(m => m.horseId === s.horseId);
    if (!ml) continue;
    console.log(`\n  ${ml.horseName}:`);
    console.log(`    スコア順位: ${s.scoreRank}位 / ML順位: ${ml.mlRank}位`);
    console.log(`    市場暗黙勝率: ${(ml.marketImpliedProb * 100).toFixed(1)}%`);
    console.log(`    直近成績: ${ml.features.ruleScores.recentPerformanceScore.toFixed(0)}点`);
    console.log(`    G1実績: ${ml.features.ruleScores.g1AchievementScore.toFixed(0)}点`);
  }
}
