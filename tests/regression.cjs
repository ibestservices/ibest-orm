// Node 22.13+ with TypeScript installed or a DevEco SDK. No device or disk database required.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const sdk = process.env.DEVECO_SDK_HOME || 'C:/Program Files/Huawei/DevEco Studio/sdk';
const compiler = path.join(sdk, 'default/openharmony/ets/build-tools/ets-loader/node_modules/typescript');
const ts = require(fs.existsSync(compiler) ? compiler : 'typescript');

const load = Module._load;
const logs = [];
const print = console.log;
const relationalStore = { SecurityLevel: { S1: 1 }, getRdbStore: async () => createStore() };
let ormLib;
try {
  Module._load = function (request, ...args) {
    if (request === '@kit.ArkData') return { relationalStore };
    if (request === '@kit.AbilityKit') return {};
    return load.call(this, request, ...args);
  };
  require.extensions['.ts'] = (module, filename) => {
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true }
    });
    module._compile(outputText, filename);
  };
  console.log = (...args) => logs.push(args);
  ormLib = require('../library/src/main/ets-next/index.ts');
} finally {
  console.log = print;
  Module._load = load;
}
const { ORM, Table, Column, PrimaryKey, SoftDelete, RelationalStoreAdapter, metadataStorage } = ormLib;
const testEntity = metadataStorage.getEntityMetadata(class TUser {});
test('import does not execute tests or register sample models', () => {
  assert.equal(logs.length, 0);
  assert.equal(testEntity, undefined);
});

function createStore() {
  const db = new DatabaseSync(':memory:');
  return {
    db,
    querySqlSync(sql, args = []) {
      const stmt = db.prepare(sql);
      const rows = stmt.all(...args);
      const columnNames = stmt.columns().map(c => c.name);
      let i = -1;
      return {
        columnNames, rowCount: rows.length,
        get isEnded() { return i >= rows.length; },
        goToFirstRow() { i = 0; return rows.length > 0; },
        goToNextRow() { return ++i < rows.length; },
        getColumnIndex(name) { return columnNames.indexOf(name); },
        getValue(j) { return rows[i][columnNames[j]]; },
        close() {}
      };
    },
    executeSync(sql, args = []) { return db.prepare(sql).run(...args).changes; },
    insertSync(table, values) {
      const keys = Object.keys(values);
      const sql = keys.length ? ' (' + keys.join(',') + ') VALUES (' + keys.map(() => '?').join(',') + ')' : ' DEFAULT VALUES';
      return db.prepare('INSERT INTO ' + table + sql).run(...Object.values(values)).lastInsertRowid;
    },
    beginTransaction() { db.exec('BEGIN'); },
    commit() { db.exec('COMMIT'); },
    rollBack() { db.exec('ROLLBACK'); },
    close() { db.close(); }
  };
}

class Member {}
PrimaryKey()(Member.prototype, 'id');
Column({ name: 'age_years', type: ormLib.ColumnType.INTEGER })(Member.prototype, 'age');
SoftDelete()(Member.prototype, 'deletedAt');
Table({ name: 'members' })(Member);
class Line {}
PrimaryKey({ autoIncrement: false })(Line.prototype, 'orderId');
PrimaryKey({ autoIncrement: false })(Line.prototype, 'productId');
Column({ type: ormLib.ColumnType.INTEGER })(Line.prototype, 'quantity');
Table({ name: 'lines' })(Line);

function setup(t) {
  const adapter = new RelationalStoreAdapter({}, { name: ':memory:' });
  const store = adapter.store = createStore();
  t.after(() => store.close());
  const orm = new ORM(adapter);
  orm.migrate(Member, Line);
  store.db.exec("INSERT INTO members VALUES (1,17,NULL),(2,25,NULL),(3,45,NULL),(4,25,'gone')");
  return orm;
}
const ids = query => query.orderBy('id').find().map(row => row.id);
for (const [name, predicate, expected] of [
  ['two comparisons', q => q.where({ age: { gte: 18, lte: 30 } }), [2]],
  ['between and id', q => q.whereBetween('age', 18, 30).where('id', 2), [2]],
  ['or with soft-delete scope', q => q.where('id', 1).or().where('age', 25), [1, 2]],
  ['not in', q => q.whereNotIn('id', [1, 3]), [2]],
  ['empty in', q => q.whereIn('age', []), []],
  ['null', q => q.where('deletedAt', null).where('id', 2), [2]],
  ['AND', q => q.where('age', 25).where('id', 3), []]
]) {
  test(name + ' uses same rows in SELECT, UPDATE and DELETE', t => {
    const orm = setup(t);
    const query = () => predicate(orm.query(Member));
    assert.deepEqual(ids(query()), expected);
    assert.equal(query().update({ deletedAt: null }), expected.length);
    assert.equal(query().delete(), expected.length);
    assert.deepEqual(ids(orm.query(Member).withTrashed()), [1, 2, 3, 4].filter(i => !expected.includes(i)));
  });
}
test('invalid predicates cannot silently remove a filter', t => {
  const orm = setup(t);
  for (const value of [{}, { id: undefined }, { id: { unknown: 1 } }, { id: { gt: undefined } }, { age: { between: [1] } }]) {
    assert.throws(() => orm.table('members').where(value).delete());
  }
  assert.throws(() => orm.query(Member).whereNotIn('id', []).update({ age: 0 }));
  assert.equal(orm.table('members').count(), 4);
  assert.equal(orm.table('members').delete(), 4);
});
test('restore targets deleted rows only, forceDelete keeps builder scope', t => {
  const orm = setup(t);
  assert.equal(orm.query(Member).whereIn('id', [1, 4]).restore(), 1);
  assert.equal(orm.query(Member).where('id', 4).restore(), 0);
  assert.equal(orm.query(Member).where('id', 4).softDelete(), 1);
  assert.deepEqual(ids(orm.query(Member).onlyTrashed()), [4]);
  const q = orm.query(Member).where('id', 5);
  q.forceDelete();
  assert.equal(q.or().where('id', 4).count(), 0);
});
test('complete composite keys and zero keys survive insert, save and delete', t => {
  const orm = setup(t);
  assert.deepEqual(orm.getTableInfo(Line).filter(c => c.pk).map(c => c.name), ['order_id', 'product_id']);
  const row = Object.assign(new Line(), { orderId: 0, productId: 27, quantity: 1 });
  orm.insert(row);
  assert.equal(row.productId, 27);
  const other = Object.assign(new Line(), row, { orderId: 2 });
  orm.insert(other);
  row.quantity = 9;
  assert.equal(orm.save(row), 1);
  assert.equal(orm.query(Line).where('orderId', 2).first().quantity, 1);
  assert.throws(() => orm.save(Object.assign(new Line(), { productId: 27, quantity: 0 })));
  assert.throws(() => orm.deleteById(Line, 27));
  assert.throws(() => orm.deleteWithRelations(other));
  assert.equal(orm.delete(row), 1);
  assert.equal(orm.query(Line).count(), 1);
});
test('nested rollback and concurrent callbacks cannot report a false commit', async t => {
  const orm = setup(t);
  orm.beginTransaction();
  orm.beginTransaction();
  orm.table('members').delete();
  orm.rollback();
  assert.throws(() => orm.commit());
  assert.equal(orm.table('members').count(), 4);
  let release;
  const pending = orm.transaction(() => new Promise(resolve => { release = resolve; }));
  try {
    await assert.rejects(orm.transaction(async () => 1));
  } finally {
    release();
    await pending;
  }
  assert.equal(orm.getTransactionDepth(), 0);
});
test('callback rollback or early commit cannot leave partially committed data', async t => {
  const orm = setup(t);
  for (const action of ['rollback', 'commit']) {
    await assert.rejects(orm.transaction(async tx => {
      tx.table('members').delete();
      tx[action]();
    }));
    assert.equal(orm.table('members').count(), 4);
    assert.equal(orm.getTransactionDepth(), 0);
  }
});
test('unsafe migrations fail before losing data or indexes', t => {
  const orm = setup(t);
  orm.executeSql('CREATE UNIQUE INDEX age_id ON members(age_years,id)');
  assert.throws(() => orm.dropColumn('members', 'age_years', false));
  assert.throws(() => orm.modifyColumn('members', 'age_years', ormLib.ColumnType.REAL));
  assert.equal(orm.table('members').count(), 4);
  assert.equal(orm.table('sqlite_master').where('name', 'age_id').count(), 1);
});
test('simple migration preserves rows, failed rebuild rolls back', t => {
  const orm = setup(t);
  orm.executeSql('CREATE TABLE metrics (id INTEGER PRIMARY KEY, val INTEGER, note TEXT)');
  orm.executeSql("INSERT INTO metrics VALUES (42,11,'ok')");
  orm.modifyColumn('metrics', 'val', ormLib.ColumnType.REAL);
  assert.equal(orm.getTableInfo('metrics')[1].type, 'REAL');
  orm.dropColumn('metrics', 'note');
  assert.deepEqual(orm.table('metrics').first(), { id: 42, val: 11 });
  const store = orm.getAdapter().store;
  const execute = store.executeSync;
  store.executeSync = (sql, args) => {
    if (sql.startsWith('ALTER TABLE')) throw Error('failed rename');
    return execute(sql, args);
  };
  assert.throws(() => orm.modifyColumn('metrics', 'val', ormLib.ColumnType.TEXT));
  assert.deepEqual(orm.table('metrics').first(), { id: 42, val: 11 });
  assert.equal(orm.getTransactionDepth(), 0);
});
test('non-auto key zero is retained', t => {
  class BusinessKey {}
  PrimaryKey({ autoIncrement: false })(BusinessKey.prototype, 'sequence');
  Column()(BusinessKey.prototype, 'title');
  Table()(BusinessKey);
  const orm = setup(t);
  orm.migrate(BusinessKey);
  const row = Object.assign(new BusinessKey(), { sequence: 0, title: 'a' });
  orm.insert(row);
  row.title = 'b';
  assert.equal(orm.save(row), 1);
  assert.equal(orm.query(BusinessKey).first().title, 'b');
  assert.equal(orm.delete(row), 1);
});
for (const key of ['runAllTests', 'runIntegrationTests', 'runRelationTests']) {
  test('legacy export ' + key, t => {
    const adapter = setup(t).getAdapter();
    const debug = console.debug;
    const log = console.log;
    try {
      console.debug = console.log = () => {};
      const results = ormLib[key](adapter).flatMap(suite => suite.results);
      t.diagnostic(results.length + ' checks');
      assert.ok(results.length > 0);
      assert.deepEqual(results.filter(r => !r.passed), []);
    } finally {
      console.log = log;
      console.debug = debug;
    }
  });
}
test('debug false suppresses parameters in console and in-memory logs', async () => {
  const logger = ormLib.getLogger();
  logger.clearSQLLogs();
  const orm = await ormLib.IBestORMInit({}, { debug: false });
  const debug = console.debug;
  const output = [];
  try {
    console.debug = msg => output.push(msg);
    orm.executeSql('CREATE TABLE temp_log(val TEXT)');
    orm.executeSql('INSERT INTO temp_log VALUES (?)', ['sensitive']);
    assert.equal(output.length, 0);
    assert.ok(!JSON.stringify(logger.getSQLLogs()).includes('sensitive'));
  } finally {
    console.debug = debug;
    orm.getAdapter().store.close();
  }
});
