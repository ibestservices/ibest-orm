import {
  ORM, Column, Table, PrimaryKey, ColumnType, SoftDelete, metadataStorage,
  runAllTests, runIntegrationTests, runRelationTests, DatabaseAdapter
} from '@ibestservices/ibest-orm';

@Table({ name: 'regression_members' })
class Member205 {
  @PrimaryKey() id?: number;
  @Column({ name: 'age_years', type: ColumnType.INTEGER }) age?: number;
  @SoftDelete() deletedAt?: string;
}

@Table({ name: 'regression_lines' })
class Line205 {
  @PrimaryKey({ autoIncrement: false }) orderId?: number;
  @PrimaryKey({ autoIncrement: false }) productId?: number;
  @Column({ type: ColumnType.INTEGER }) quantity?: number;
}

function equal<T>(actual: T, expected: T, label: string): void {
  if (actual !== expected) throw new Error(label + ' expected ' + expected + ' got ' + actual);
}

/** Only use a new, isolated test database. */
export async function runOrmRegression(adapter: DatabaseAdapter): Promise<string> {
  class TUser {}
  equal(metadataStorage.getEntityMetadata(TUser) === undefined, true, 'package import');
  const orm = new ORM(adapter);
  orm.migrate(Member205, Line205);
  orm.executeSql("INSERT INTO regression_members VALUES (1,17,NULL),(2,25,NULL),(3,45,NULL),(4,25,'gone')");
  const all = () => orm.query(Member205).withTrashed().orderBy('id').find().map(row => row.id).join(',');
  equal(orm.query(Member205).where({ age: { gte: 18, lte: 30 } }).count(), 1, 'bounds');
  equal(orm.query(Member205).where('id', 1).or().where('age', 25).count(), 2, 'OR');
  equal(orm.query(Member205).where('id', 6).update({ age: 1 }), 0, 'zero changes');
  equal(orm.query(Member205).where('id', 4).restore(), 1, 'restore');
  equal(orm.query(Member205).where('id', 4).softDelete(), 1, 'soft delete');
  equal(orm.query(Member205).whereIn('id', []).delete(), 0, 'empty IN');
  equal(orm.query(Member205).whereBetween('age', 18, 30).where('id', 2).delete(), 1, 'BETWEEN');
  equal(all(), '1,3,4', 'remaining');
  equal(orm.query(Member205).whereNotIn('id', [4]).update({ age: 42 }), 2, 'NOT IN');
  orm.beginTransaction();
  orm.beginTransaction();
  equal(orm.query(Member205).where('id', 1).or().where('id', 3).delete(), 2, 'delete OR');
  orm.rollback();
  let rejected = false;
  try { orm.commit(); } catch { rejected = true; }
  equal(rejected, true, 'rollback only');
  equal(all(), '1,3,4', 'rollback');
  await orm.transaction(async tx => {
    equal(tx.query(Member205).where('id', 1).or().where('id', 3).delete(), 2, 'delete in callback');
  });
  equal(all(), '4', 'commit');
  const row = new Line205();
  row.orderId = 0;
  row.productId = 27;
  row.quantity = 2;
  orm.insert(row);
  orm.executeSql('INSERT INTO regression_lines VALUES (2,27,5)');
  equal(row.productId, 27, 'key preserved');
  row.quantity = 9;
  equal(orm.save(row), 1, 'composite update');
  equal(orm.delete(row), 1, 'composite delete');
  equal(orm.query(Line205).first()?.quantity, 5, 'other key');
  orm.executeSql('CREATE TABLE measurement (id INTEGER PRIMARY KEY, val INTEGER, note TEXT)');
  orm.executeSql("INSERT INTO measurement VALUES (1,5,'ok')");
  orm.modifyColumn('measurement', 'val', ColumnType.REAL);
  equal(orm.getTableInfo('measurement')[1].type, 'REAL', 'modify column');
  equal(orm.table('measurement').count(), 1, 'migration');
  let total = 0;
  const failures: string[] = [];
  for (const runner of [runAllTests, runIntegrationTests, runRelationTests]) {
    for (const suite of runner(adapter)) {
      for (const result of suite.results) {
        if (!result.passed) failures.push(suite.name + ' / ' + result.name + ' ' + result.error);
        total++;
      }
    }
  }
  if (failures.length > 0) throw new Error(failures.join(' | '));
  if (!total) throw new Error('Missing test results');
  return 'OK legacy=' + total;
}
