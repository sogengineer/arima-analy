/**
 * 保存済みのJRAレース結果ページ（HTML）をDBに取り込むコマンド
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseConnection } from '@/database/DatabaseConnection';
import { HorseAggregateRepository } from '@/repositories/aggregates/HorseAggregateRepository';
import { RaceAggregateRepository } from '@/repositories/aggregates/RaceAggregateRepository';
import { ResultReconcileRepository } from '@/repositories/aggregates/ResultReconcileRepository';
import { ScoreAggregateRepository } from '@/repositories/aggregates/ScoreAggregateRepository';
import type { JRAResultPage, JRAResultRace, JRAResultRunner } from '@/types/JRAPage';
import { parseResultPage } from '@/utils/JRAResultPageParser';
import { calculateBirthYear } from './importData/parsers';

interface ResultPageFile {
  file: string;
  page: JRAResultPage;
}

/** 取り込んだレースの、出走していない馬を判定する材料 */
interface ImportedRace {
  raceId: number;
  horseIds: number[];
  unreadRunners: number;
}

interface ImportTotals {
  pages: number;
  races: number;
  entries: number;
  /** 読めなかったレース・馬 */
  unread: number;
  otherFiles: number;
  failedPages: number;
}

export class ImportResults {
  private readonly connection: DatabaseConnection;
  private readonly horseRepo: HorseAggregateRepository;
  private readonly raceRepo: RaceAggregateRepository;
  private readonly reconcileRepo: ResultReconcileRepository;
  private readonly scoreRepo: ScoreAggregateRepository;

  /**
   * @param dbPath テスト用にDBファイルパスを差し替え可能（省略時は本番DB ./arima.db）
   */
  constructor(dbPath?: string) {
    this.connection = new DatabaseConnection(dbPath);
    const db = this.connection.getConnection();
    this.horseRepo = new HorseAggregateRepository(db);
    this.raceRepo = new RaceAggregateRepository(db);
    this.reconcileRepo = new ResultReconcileRepository(db);
    this.scoreRepo = new ScoreAggregateRepository(db);
  }

  /**
   * @param inputPath 結果ページのHTMLファイル、またはそれが並ぶディレクトリ
   */
  execute(inputPath: string): void {
    const totals: ImportTotals = {
      pages: 0, races: 0, entries: 0, unread: 0, otherFiles: 0, failedPages: 0
    };
    try {
      console.log(`📥 レース結果ページを取り込み中: ${inputPath}`);
      for (const page of this.loadPages(inputPath, totals)) this.importFile(page, totals);

      // 自動バックテストと重み最適化は呼ばない（大量の取り込みでは時間がかかるため）
      this.scoreRepo.rebuildHorseStats();
      printTotals(totals);
    } catch (error) {
      console.error('❌ レース結果の取り込みに失敗:', error);
    } finally {
      this.connection.close();
    }
  }

  /** 結果ページを読み、開催日の古い順に並べる */
  private loadPages(inputPath: string, totals: ImportTotals): ResultPageFile[] {
    const files = statSync(inputPath).isDirectory()
      ? readdirSync(inputPath).filter(name => name.endsWith('.html')).sort().map(name => join(inputPath, name))
      : [inputPath];

    const pages: ResultPageFile[] = [];
    for (const file of files) {
      try {
        const page = parseResultPage(readFileSync(file, 'utf-8'));
        if (page.races.length === 0 && page.skipped.length === 0) totals.otherFiles++;
        else pages.push({ file: basename(file), page });
      } catch (error) {
        totals.failedPages++;
        console.error(`❌ ${basename(file)} を読めません:`, error);
      }
    }
    const dateOf = ({ page }: ResultPageFile): string => page.races[0]?.header.date ?? '';
    return pages.sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
  }

  /** 1ページを1トランザクションで取り込む。失敗しても次のページへ進む */
  private importFile({ file, page }: ResultPageFile, totals: ImportTotals): void {
    for (const reason of page.skipped) console.warn(`⚠️  ${file} ${reason}`);
    totals.unread += page.skipped.length;

    try {
      this.connection.runInTransaction(() => this.importPage(page.races));
      totals.pages++;
      totals.races += page.races.length;
      for (const race of page.races) totals.entries += race.runners.length;
    } catch (error) {
      totals.failedPages++;
      console.error(`❌ ${file} の取り込みに失敗:`, error);
    }
  }

  private importPage(races: JRAResultRace[]): void {
    const imported = races.map(race => this.importRace(race));
    // 別のレースに入っていた出走は、正しいレースへ移し終える前に消さない
    for (const { raceId, horseIds, unreadRunners } of imported) {
      // 読めなかった馬がいるレースは、出走していない馬を判定できないので消さない
      if (unreadRunners === 0) this.reconcileRepo.removeNonStarterResults(raceId, horseIds);
    }

    const header = races[0]?.header;
    if (!header) return;
    this.reconcileRepo.removeEmptyRaces(header.date, header.venue, races.map(r => r.header.raceNumber));
  }

  private importRace({ header, runners, unreadRunners }: JRAResultRace): ImportedRace {
    const { date: raceDate, courseType: raceType, raceName, ...conditions } = header;
    const { id: raceId } = this.raceRepo.insertRace({
      ...conditions,
      raceDate,
      raceType,
      raceName: raceName || '-',
      totalHorses: runners.length + unreadRunners,
      // 開催表記は取り込み済みの目印を兼ねる。一部の馬を読めないまま付けると、穴馬候補の成績からその馬だけが抜ける
      kaisaiLabel: isFullyRead(runners, unreadRunners) ? conditions.kaisaiLabel : undefined
    });

    const horseIds = runners.map(runner => this.importRunner(raceId, raceDate, runner));
    return { raceId, horseIds, unreadRunners };
  }

  /** @returns 馬ID */
  private importRunner(raceId: number, raceDate: string, runner: JRAResultRunner): number {
    const { entry, result, age } = runner;
    const { id: horseId } = this.horseRepo.insertHorseWithBloodline({
      name: entry.horseName,
      jraHorseId: entry.jraHorseId,
      birthYear: age == null ? undefined : calculateBirthYear(age, raceDate),
      sex: runner.sex,
      trainer: runner.trainerName
    });
    // 出走を登録する前に移さないと、正しいレースに空の出走が先にできる
    this.reconcileRepo.consolidateSameDayEntries(raceId, horseId);
    const { id: entryId } = this.raceRepo.insertRaceEntry(raceId, entry);
    this.raceRepo.insertRaceResult(entryId, result);
    return horseId;
  }
}

function isFullyRead(runners: JRAResultRunner[], unreadRunners: number): boolean {
  return unreadRunners === 0 && runners.every(runner => runner.entry.popularity != null);
}

function printTotals(totals: ImportTotals): void {
  console.log('✅ レース結果の取り込み完了');
  console.log(`📄 ページ: ${totals.pages}件 / レース: ${totals.races}件 / 出走: ${totals.entries}件`);
  console.log(
    `⏭️  飛ばした数: 読めないレース・馬 ${totals.unread}件, ` +
      `結果ページでないファイル ${totals.otherFiles}件, 失敗したページ ${totals.failedPages}件`
  );
}
