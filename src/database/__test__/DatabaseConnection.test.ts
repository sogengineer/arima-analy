import { describe, it, expect, afterEach, spyOn, jest } from 'bun:test';
import { DatabaseConnection } from '@/database/DatabaseConnection';
import { createTestDb, type TestDatabase } from '@/test/helpers/testDb';

describe('DatabaseConnection', () => {
  let testDb: TestDatabase;

  afterEach(() => {
    jest.restoreAllMocks();
    testDb.cleanup();
  });

  it('記録テーブルの無い既存の DB を開くとテーブルが作られ、既存の行は残る', () => {
    testDb = createTestDb('connection-existing');
    testDb.horseRepo.insertHorseWithBloodline({ name: '既存の馬' });
    testDb.db.exec('DROP TABLE longshot_records');
    spyOn(console, 'log').mockImplementation(() => {});

    new DatabaseConnection(testDb.db.filename).close();

    expect(testDb.db.query('SELECT count(*) AS n FROM longshot_records').get()).toEqual({ n: 0 });
    expect(testDb.db.query('SELECT name FROM horses').all()).toEqual([{ name: '既存の馬' }]);
  });
});
