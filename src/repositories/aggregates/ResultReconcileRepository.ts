/**
 * 結果ページを正として、登録済みの出走とレースを整理するリポジトリ
 *
 * @remarks
 * `RaceAggregateRepository` は渡された1件の登録・更新を担う。ここは既存の行の
 * 移動と削除だけを扱うので分けている。出走を参照する結果・スコア・穴馬候補の記録も
 * 一緒に扱う（外部キーがあるので、残すと出走を消せない）。
 */

import type { Database } from 'bun:sqlite';
import { queryBuilder, runStatement, selectRow, selectRows } from '@/database/QueryRunner';

interface EntryRef {
  id: number;
  race_id: number;
  horse_id: number;
}

export class ResultReconcileRepository {
  constructor(private readonly db: Database) {}

  /**
   * 同じ日・同じ会場の別レースにある、その馬の出走をまとめる（馬は1日に1走しかしない）
   *
   * @remarks
   * 正しいレースに出走が無ければ1件を移す。消す出走からは、出馬表にしかない値と
   * スコア・穴馬候補の記録を正しいレースへ引き継ぐ。
   */
  consolidateSameDayEntries(raceId: number, horseId: number): void {
    const strays = selectRows(
      this.db,
      queryBuilder
        .selectFrom('race_entries as re')
        .innerJoin('races as r', 'r.id', 're.race_id')
        .innerJoin('races as target', join =>
          join.onRef('target.race_date', '=', 'r.race_date').onRef('target.venue_id', '=', 'r.venue_id')
        )
        .select(['re.id', 're.race_id', 're.horse_id'])
        .where('target.id', '=', raceId)
        .where('r.id', '!=', raceId)
        .where('re.horse_id', '=', horseId)
        // 通算成績を持つのは出馬表から登録した出走だけなので、先に選ぶ
        .orderBy(eb => eb('re.career_runs', 'is', null))
        .compile()
    );
    const [first] = strays;
    if (first && this.findEntryId(raceId, horseId) == null) {
      this.moveEntry(first, raceId);
      strays.shift();
    }
    for (const stray of strays) {
      this.handOver(stray, raceId);
      this.deleteEntry(stray);
    }
  }

  /**
   * 出走していない馬の「結果つきの出走」を消す
   *
   * @remarks
   * 結果の無い出走は、出馬表から登録した除外・取消の馬なので残す。
   */
  removeNonStarterResults(raceId: number, starterHorseIds: number[]): void {
    // 出走馬が分からないまま消すと、そのレースの結果がすべて失われる
    if (starterHorseIds.length === 0) return;

    const strays = selectRows(
      this.db,
      queryBuilder
        .selectFrom('race_entries as re')
        .innerJoin('race_results as rr', 'rr.entry_id', 're.id')
        .select(['re.id', 're.race_id', 're.horse_id'])
        .where('re.race_id', '=', raceId)
        .where('re.horse_id', 'not in', starterHorseIds)
        .compile()
    );
    for (const stray of strays) this.deleteEntry(stray);
  }

  /** その日・その会場で、指定の番号に無く出走が1件も無いレースを消す */
  removeEmptyRaces(raceDate: string, venue: string, keepRaceNumbers: number[]): void {
    const empties = selectRows(
      this.db,
      queryBuilder
        .selectFrom('races as r')
        .innerJoin('venues as v', 'v.id', 'r.venue_id')
        .leftJoin('race_entries as re', 're.race_id', 'r.id')
        .select('r.id')
        .where('r.race_date', '=', raceDate)
        .where('v.name', '=', venue)
        .where('r.race_number', 'not in', keepRaceNumbers)
        .where('re.id', 'is', null)
        .compile()
    );
    for (const { id } of empties) {
      runStatement(this.db, queryBuilder.deleteFrom('horse_scores').where('race_id', '=', id).compile());
      runStatement(this.db, queryBuilder.deleteFrom('races').where('id', '=', id).compile());
    }
  }

  private findEntryId(raceId: number, horseId: number): number | null {
    const found = selectRow(
      this.db,
      queryBuilder
        .selectFrom('race_entries')
        .select('id')
        .where('race_id', '=', raceId)
        .where('horse_id', '=', horseId)
        .compile()
    );
    return found?.id ?? null;
  }

  /** 正しいレース側に無い値・スコア・記録だけを引き継ぐ。ある値は上書きしない */
  private handOver(from: EntryRef, raceId: number): void {
    this.fillCardValues(from, raceId);
    if (!this.hasScore(raceId, from.horse_id)) this.moveScores(from, raceId);
    this.moveLongshotRecord(from, raceId);
  }

  private moveLongshotRecord(from: EntryRef, raceId: number): void {
    const targetId = this.findEntryId(raceId, from.horse_id);
    if (targetId == null || this.hasLongshotRecord(targetId)) return;
    runStatement(
      this.db,
      queryBuilder
        .updateTable('longshot_records')
        .set({ entry_id: targetId })
        .where('entry_id', '=', from.id)
        .compile()
    );
  }

  private hasLongshotRecord(entryId: number): boolean {
    const found = selectRow(
      this.db,
      queryBuilder.selectFrom('longshot_records').select('id').where('entry_id', '=', entryId).compile()
    );
    return found != null;
  }

  /** 対象は出馬表にしかない列だけ。結果の確定オッズ（final_win_odds）は読まない */
  private fillCardValues(from: EntryRef, raceId: number): void {
    const card = selectRow(
      this.db,
      queryBuilder
        .selectFrom('race_entries')
        .select([
          'win_odds', 'place_odds_min', 'place_odds_max',
          'career_wins', 'career_places', 'career_shows', 'career_runs', 'total_prize_money'
        ])
        .where('id', '=', from.id)
        .compile()
    );
    if (!card) return;
    runStatement(
      this.db,
      queryBuilder
        .updateTable('race_entries')
        .set(eb => ({
          win_odds: eb.fn.coalesce(eb.ref('win_odds'), eb.val(card.win_odds)),
          place_odds_min: eb.fn.coalesce(eb.ref('place_odds_min'), eb.val(card.place_odds_min)),
          place_odds_max: eb.fn.coalesce(eb.ref('place_odds_max'), eb.val(card.place_odds_max)),
          career_wins: eb.fn.coalesce(eb.ref('career_wins'), eb.val(card.career_wins)),
          career_places: eb.fn.coalesce(eb.ref('career_places'), eb.val(card.career_places)),
          career_shows: eb.fn.coalesce(eb.ref('career_shows'), eb.val(card.career_shows)),
          career_runs: eb.fn.coalesce(eb.ref('career_runs'), eb.val(card.career_runs)),
          total_prize_money: eb.fn.coalesce(eb.ref('total_prize_money'), eb.val(card.total_prize_money))
        }))
        .where('race_id', '=', raceId)
        .where('horse_id', '=', from.horse_id)
        .compile()
    );
  }

  private hasScore(raceId: number, horseId: number): boolean {
    const found = selectRow(
      this.db,
      queryBuilder
        .selectFrom('horse_scores')
        .select('id')
        .where('race_id', '=', raceId)
        .where('horse_id', '=', horseId)
        .compile()
    );
    return found != null;
  }

  private moveScores(from: EntryRef, raceId: number): void {
    runStatement(
      this.db,
      queryBuilder
        .updateTable('horse_scores')
        .set({ race_id: raceId })
        .where('race_id', '=', from.race_id)
        .where('horse_id', '=', from.horse_id)
        .compile()
    );
  }

  private moveEntry(entry: EntryRef, raceId: number): void {
    // 過去走由来の値が残らないよう、結果は結果ページから入れ直す
    this.deleteResult(entry.id);
    // 移り先に出走の無いスコアだけが残っていると、一意制約に当たる
    this.deleteScores(raceId, entry.horse_id);
    this.moveScores(entry, raceId);
    runStatement(
      this.db,
      queryBuilder.updateTable('race_entries').set({ race_id: raceId }).where('id', '=', entry.id).compile()
    );
  }

  /** 出走を、参照している結果・スコア・穴馬候補の記録ごと消す */
  private deleteEntry(entry: EntryRef): void {
    this.deleteResult(entry.id);
    this.deleteScores(entry.race_id, entry.horse_id);
    runStatement(this.db, queryBuilder.deleteFrom('longshot_records').where('entry_id', '=', entry.id).compile());
    runStatement(this.db, queryBuilder.deleteFrom('race_entries').where('id', '=', entry.id).compile());
  }

  private deleteResult(entryId: number): void {
    runStatement(this.db, queryBuilder.deleteFrom('race_results').where('entry_id', '=', entryId).compile());
  }

  private deleteScores(raceId: number, horseId: number): void {
    runStatement(
      this.db,
      queryBuilder
        .deleteFrom('horse_scores')
        .where('race_id', '=', raceId)
        .where('horse_id', '=', horseId)
        .compile()
    );
  }
}
