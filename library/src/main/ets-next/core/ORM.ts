/**
 * 核心 ORM 类
 */

import { Class, ORMConfig, LogLevel, ColumnType, ValueType, ValuesBucket, RelationType, CascadeType } from '../types';
import { metadataStorage, EntityMetadata, ColumnMetadata } from '../types/metadata';
import { DatabaseAdapter } from '../adapter/BaseAdapter';
import { createRelationalStoreAdapter } from '../adapter/RelationalStoreAdapter';
import { QueryBuilder } from '../query/QueryBuilder';
import { CascadeHandler } from '../relation/CascadeHandler';
import { ORMError, ErrorCode, MigrationError } from '../error';
import { Logger, getLogger } from '../logger';
import { classToTable, getLocalTimeString, quoteIdentifier } from '../utils';

/**
 * 迁移日志记录
 */
export interface MigrationLog {
  id?: number;
  tableName: string;
  action: 'create_table' | 'add_column' | 'drop_column' | 'modify_column';
  columnName?: string;
  sql: string;
  executedAt: string;
}

/**
 * ORM 实例
 */
export class ORM {
  private adapter: DatabaseAdapter;
  private config: ORMConfig;
  private logger: Logger;
  private migrationLogs: MigrationLog[] = [];
  private transactionDepth: number = 0;
  private rollbackOnly = false;
  private callbackActive = false;
  private cascadeHandler: CascadeHandler;

  constructor(adapter: DatabaseAdapter, config: ORMConfig = {}) {
    this.adapter = adapter;
    this.cascadeHandler = new CascadeHandler(adapter);
    this.config = {
      name: config.name || 'app.db',
      debug: config.debug || false,
      logLevel: config.logLevel ?? (config.debug ? LogLevel.DEBUG : LogLevel.WARN)
    };

    this.logger = getLogger();
    this.logger.setLevel(this.config.logLevel!);
  }

  /**
   * 获取查询构建器
   */
  query<T>(entityClass: Class<T>): QueryBuilder<T> {
    return new QueryBuilder<T>(this.adapter).from(entityClass);
  }

  /**
   * 获取表查询构建器
   */
  table(name: string): QueryBuilder {
    return new QueryBuilder(this.adapter).table(name);
  }

  /**
   * 自动迁移
   */
  migrate(...entities: Class[]): void {
    for (const entity of entities) {
      this.migrateEntity(entity);
    }
    // 自动创建 ManyToMany 中间表
    this.migrateManyToManyTables(entities);
  }

  /**
   * 创建 ManyToMany 关联的中间表
   */
  private migrateManyToManyTables(entities: Class[]): void {
    const createdTables = new Set<string>();

    for (const entity of entities) {
      const metadata = metadataStorage.getEntityMetadata(entity);
      if (!metadata) continue;

      for (const relation of metadata.relations) {
        if (relation.type !== RelationType.ManyToMany) continue;
        if (!relation.through || typeof relation.through !== 'string') continue;

        const tableName = relation.through;
        if (createdTables.has(tableName)) continue;

        // 检查表是否存在
        const checkSql = `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${tableName}'`;
        const result = this.adapter.query(checkSql);
        const tableExists = result.rowCount > 0;
        result.close();

        if (!tableExists) {
          const fk1 = relation.throughForeignKey || 'source_id';
          const fk2 = relation.throughOtherKey || 'target_id';
          const createSql = `CREATE TABLE IF NOT EXISTS ${tableName} (${fk1} INTEGER NOT NULL, ${fk2} INTEGER NOT NULL, PRIMARY KEY (${fk1}, ${fk2}))`;
          this.adapter.executeSqlSync(createSql);
          this.logMigration({ tableName, action: 'create_table', sql: createSql });
        }

        createdTables.add(tableName);
      }
    }
  }

  /**
   * 插入实体
   */
  insert<T extends object>(entity: T | T[]): number {
    if (Array.isArray(entity)) {
      let count = 0;
      for (const e of entity) {
        if (this.insertSingle(e) > 0) count++;
      }
      return count;
    }
    return this.insertSingle(entity);
  }

  /**
   * 保存实体（有主键更新，无主键插入）
   */
  save<T extends object>(entity: T): number {
    const entityClass = entity.constructor as Class<T>;
    const metadata = metadataStorage.getEntityMetadata(entityClass);

    if (!metadata?.primaryKey) {
      return this.insertSingle(entity);
    }

    if (this.hasKey(entity, metadata)) {
      return this.updateSingle(entity);
    }

    return this.insertSingle(entity);
  }

  /**
   * 级联插入实体（同时插入关联数据）
   * 需要在关联装饰器中配置 cascade: [CascadeType.Create]
   */
  insertWithRelations<T extends object>(entity: T): number {
    const entityClass = entity.constructor as Class<T>;
    const metadata = metadataStorage.getEntityMetadata(entityClass);

    if (metadata) this.cascadeHandler.checkKeys(metadata, CascadeType.Create);
    const id = this.insertSingle(entity);
    if (metadata) {
      this.cascadeHandler.cascadeCreate(entity, metadata);
    }
    return id;
  }

  /**
   * 级联保存实体（同时保存关联数据）
   * 需要在关联装饰器中配置 cascade: [CascadeType.Create] 或 [CascadeType.Update]
   */
  saveWithRelations<T extends object>(entity: T): number {
    const entityClass = entity.constructor as Class<T>;
    const metadata = metadataStorage.getEntityMetadata(entityClass);

    if (!metadata) return this.insertSingle(entity);
    const update = this.hasKey(entity, metadata);
    if (!update) return this.insertWithRelations(entity);
    this.cascadeHandler.checkKeys(metadata, CascadeType.Update);

    const count = this.updateSingle(entity);
    if (count > 0) this.cascadeHandler.cascadeUpdate(entity, metadata);
    return count;
  }

  /**
   * 级联删除实体（同时删除关联数据）
   * 需要在关联装饰器中配置 cascade: [CascadeType.Delete]
   */
  deleteWithRelations<T extends object>(entity: T): number {
    const entityClass = entity.constructor as Class<T>;
    const metadata = metadataStorage.getEntityMetadata(entityClass);
    const tableName = metadata?.table.name || classToTable(entityClass.name);

    if (!metadata?.primaryKey) {
      throw new ORMError({
        code: ErrorCode.PRIMARY_KEY_MISSING,
        table: tableName,
        suggestion: '级联删除需要实体定义主键'
      });
    }

    const key = this.keyFilter(entity, metadata);
    this.cascadeHandler.checkKeys(metadata, CascadeType.Delete);
    this.cascadeHandler.cascadeDelete(entity, metadata);
    return this.adapter.delete(tableName, key.sql, key.params);
  }

  /**
   * 删除实体
   */
  delete<T extends object>(entity: T): number {
    const entityClass = entity.constructor as Class<T>;
    const metadata = metadataStorage.getEntityMetadata(entityClass);
    const tableName = metadata?.table.name || classToTable(entityClass.name);

    if (!metadata?.primaryKey) {
      throw new ORMError({
        code: ErrorCode.PRIMARY_KEY_MISSING,
        table: tableName,
        suggestion: '删除操作需要实体定义主键'
      });
    }

    const key = this.keyFilter(entity, metadata);
    return this.adapter.delete(tableName, key.sql, key.params);
  }

  private keys(metadata: EntityMetadata): ColumnMetadata[] {
    if (metadata.primaryKeys.length) return metadata.primaryKeys;
    return metadata.primaryKey ? [metadata.primaryKey] : [];
  }

  private hasKey(entity: object, metadata: EntityMetadata): boolean {
    const keys = this.keys(metadata);
    const values = entity as Record<string, unknown>;
    const supplied = keys.filter(k => values[k.propertyKey] !== null && values[k.propertyKey] !== undefined);
    if (keys.length > 1 && supplied.length !== keys.length) {
      throw new ORMError({ code: ErrorCode.PRIMARY_KEY_MISSING, table: metadata.table.name });
    }
    return supplied.length > 0;
  }

  private keyFilter(entity: object, metadata: EntityMetadata): { sql: string; params: ValueType[] } {
    if (!this.hasKey(entity, metadata)) {
      throw new ORMError({ code: ErrorCode.PRIMARY_KEY_MISSING, table: metadata.table.name });
    }
    const keys = this.keys(metadata);
    return {
      sql: keys.map(k => `${k.name} = ?`).join(' AND '),
      params: keys.map(k => (entity as Record<string, ValueType>)[k.propertyKey])
    };
  }

  /**
   * 根据主键删除
   */
  deleteById<T>(entityClass: Class<T>, id: number | number[]): number {
    const metadata = metadataStorage.getEntityMetadata(entityClass);
    const tableName = metadata?.table.name || classToTable(entityClass.name);
    if (metadata && metadata.primaryKeys.length > 1) {
      throw new ORMError({ code: ErrorCode.INVALID_QUERY, table: tableName,
        suggestion: '复合主键请使用 delete(entity) 并提供完整主键' });
    }
    const pkName = metadata?.primaryKey?.name || 'id';

    if (Array.isArray(id)) {
      let count = 0;
      for (const i of id) {
        count += this.adapter.delete(tableName, `${pkName} = ?`, [i]);
      }
      return count;
    }

    return this.adapter.delete(tableName, `${pkName} = ?`, [id]);
  }

  /**
   * 开始事务（支持嵌套）
   * 注意：HarmonyOS RelationalStore 不支持 SAVEPOINT，嵌套事务仅跟踪深度
   */
  beginTransaction(): void {
    if (this.transactionDepth === 0) {
      this.adapter.beginTransaction();
      this.rollbackOnly = false;
    }
    // 嵌套事务仅增加深度计数，不创建 SAVEPOINT
    this.transactionDepth++;
  }

  /**
   * 提交事务（支持嵌套）
   */
  commit(): void {
    if (this.transactionDepth <= 0) return;
    if (this.transactionDepth > 1) {
      this.transactionDepth--;
      return;
    }
    if (this.callbackActive) {
      throw new ORMError({ code: ErrorCode.TRANSACTION_FAILED, message: '回调事务由 ORM 自动提交' });
    }
    if (this.rollbackOnly) {
      this.rollback();
      throw new ORMError({ code: ErrorCode.TRANSACTION_FAILED, message: '内层已回滚，事务无法提交' });
    }
    this.adapter.commit();
    this.transactionDepth = 0;
  }

  /** 未使用保存点，内层回滚使整笔事务失效。 */
  rollback(): void {
    if (this.transactionDepth === 0) return;
    this.rollbackOnly = true;
    if (this.transactionDepth === 1 && this.callbackActive) return;
    if (this.transactionDepth === 1) {
      this.adapter.rollback();
      this.rollbackOnly = false;
    }
    this.transactionDepth--;
  }

  /**
   * 获取当前事务深度
   */
  getTransactionDepth(): number {
    return this.transactionDepth;
  }

  /** 同一实例仅允许一个回调事务，避免把并发调用当作嵌套。 */
  async transaction<R>(fn: (orm: ORM) => Promise<R>): Promise<R> {
    if (this.callbackActive || this.transactionDepth > 0) {
      throw new ORMError({ code: ErrorCode.TRANSACTION_FAILED, message: '当前实例已有未结束的事务' });
    }
    this.beginTransaction();
    this.callbackActive = true;
    try {
      let result: R;
      try {
        result = await fn(this);
      } finally {
        this.callbackActive = false;
      }
      if (this.getTransactionDepth() !== 1) {
        throw new ORMError({ code: ErrorCode.TRANSACTION_FAILED, message: '事务层级不匹配' });
      }
      this.commit();
      return result;
    } catch (error) {
      while (this.getTransactionDepth() > 0) this.rollback();
      throw error;
    }
  }

  /**
   * 执行原生 SQL
   */
  executeSql(sql: string, params?: ValueType[]): void {
    const startTime = Date.now();
    this.adapter.executeSqlSync(sql, params);
    this.logger.logSQL(sql, params, Date.now() - startTime);
  }

  /**
   * 获取适配器
   */
  getAdapter(): DatabaseAdapter {
    return this.adapter;
  }

  /**
   * 关闭连接
   */
  async close(): Promise<void> {
    await this.adapter.close();
  }

  /**
   * 检查表是否存在
   */
  hasTable(entity: Class | string): boolean {
    const tableName = typeof entity === 'string' ? entity : this.getTableName(entity);
    const sql = `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${tableName}'`;
    const result = this.adapter.query(sql);
    const exists = result.rowCount > 0;
    result.close();
    return exists;
  }

  /**
   * 获取表信息
   */
  getTableInfo(entity: Class | string): { name: string; type: string; notnull: boolean; pk: boolean }[] {
    const tableName = typeof entity === 'string' ? entity : this.getTableName(entity);
    const sql = `PRAGMA table_info('${tableName}')`;
    const result = this.adapter.query(sql);
    const columns: { name: string; type: string; notnull: boolean; pk: boolean }[] = [];

    if (result.goToFirstRow()) {
      while (!result.isEnded) {
        columns.push({
          name: result.getValue(result.getColumnIndex('name')) as string,
          type: result.getValue(result.getColumnIndex('type')) as string,
          notnull: (result.getValue(result.getColumnIndex('notnull')) as number) === 1,
          pk: (result.getValue(result.getColumnIndex('pk')) as number) > 0
        });
        result.goToNextRow();
      }
    }
    result.close();
    return columns;
  }

  /**
   * 检查列是否存在
   */
  hasColumn(entity: Class | string, columnName: string): boolean {
    const columns = this.getTableInfo(entity);
    return columns.some(col => col.name === columnName);
  }

  private getTableName(entity: Class): string {
    const metadata = metadataStorage.getEntityMetadata(entity);
    return metadata?.table.name || classToTable(entity.name);
  }

  /**
   * 获取迁移日志
   */
  getMigrationLogs(): MigrationLog[] {
    return [...this.migrationLogs];
  }

  /**
   * 清空迁移日志
   */
  clearMigrationLogs(): void {
    this.migrationLogs = [];
  }

  /**
   * 查询迁移历史（从数据库）
   */
  getMigrationHistory(): MigrationLog[] {
    this.ensureMigrationTable();
    const sql = 'SELECT * FROM __orm_migrations ORDER BY id DESC';
    const result = this.adapter.query(sql);
    const logs: MigrationLog[] = [];

    if (result.goToFirstRow()) {
      while (!result.isEnded) {
        logs.push({
          id: result.getValue(result.getColumnIndex('id')) as number,
          tableName: result.getValue(result.getColumnIndex('table_name')) as string,
          action: result.getValue(result.getColumnIndex('action')) as MigrationLog['action'],
          columnName: result.getValue(result.getColumnIndex('column_name')) as string | undefined,
          sql: result.getValue(result.getColumnIndex('sql')) as string,
          executedAt: result.getValue(result.getColumnIndex('executed_at')) as string
        });
        result.goToNextRow();
      }
    }
    result.close();
    return logs;
  }

  // ========== 私有方法 ==========

  private ensureMigrationTable(): void {
    const sql = `CREATE TABLE IF NOT EXISTS __orm_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      action TEXT NOT NULL,
      column_name TEXT,
      sql TEXT NOT NULL,
      executed_at TEXT NOT NULL
    )`;
    this.adapter.executeSqlSync(sql);
  }

  private logMigration(log: Omit<MigrationLog, 'id' | 'executedAt'>): void {
    const now = getLocalTimeString();
    const fullLog: MigrationLog = { ...log, executedAt: now };
    this.migrationLogs.push(fullLog);

    // 持久化到数据库
    try {
      this.ensureMigrationTable();
      const rowId = this.adapter.insert('__orm_migrations', {
        table_name: log.tableName,
        action: log.action,
        column_name: log.columnName || null,
        sql: log.sql,
        executed_at: now
      });
      this.logger.debug(`迁移日志已写入，rowId: ${rowId}`);
    } catch (e) {
      this.logger.warn(`迁移日志写入失败: ${e}`);
    }
  }

  private insertSingle<T extends object>(entity: T): number {
    const entityClass = entity.constructor as Class<T>;
    const metadata = metadataStorage.getEntityMetadata(entityClass);
    const tableName = metadata?.table.name || classToTable(entityClass.name);

    if (metadata && metadata.primaryKeys.length > 1) this.hasKey(entity, metadata);
    const values = this.entityToValues(entity, metadata, true);
    const rowId = this.adapter.insert(tableName, values);

    // 回写主键
    if (metadata?.primaryKey?.isAutoIncrement && metadata.primaryKeys.length <= 1 && rowId > 0) {
      (entity as Record<string, unknown>)[metadata.primaryKey.propertyKey] = rowId;
    }

    return rowId;
  }

  private updateSingle<T extends object>(entity: T): number {
    const entityClass = entity.constructor as Class<T>;
    const metadata = metadataStorage.getEntityMetadata(entityClass);
    const tableName = metadata?.table.name || classToTable(entityClass.name);

    if (!metadata?.primaryKey) {
      throw new ORMError({
        code: ErrorCode.PRIMARY_KEY_MISSING,
        table: tableName
      });
    }

    const key = this.keyFilter(entity, metadata);
    const values = this.entityToValues(entity, metadata, false);
    return this.adapter.update(tableName, values, key.sql, key.params);
  }

  private entityToValues<T extends object>(entity: T, metadata: EntityMetadata | undefined, isInsert: boolean): ValuesBucket {
    const values: ValuesBucket = {};
    const now = getLocalTimeString();

    if (metadata) {
      for (const col of metadata.columns) {
        // 跳过自增主键
        if (isInsert && col.isPrimaryKey && col.isAutoIncrement && metadata.primaryKeys.length <= 1) continue;
        // 跳过主键更新
        if (!isInsert && col.isPrimaryKey) continue;

        if (col.isAutoCreateTime && isInsert) {
          values[col.name] = now;
        } else if (col.isAutoUpdateTime) {
          values[col.name] = now;
        } else {
          const value = (entity as Record<string, unknown>)[col.propertyKey];
          if (value !== undefined) {
            values[col.name] = value as ValueType;
          } else if (isInsert && col.defaultValue !== undefined) {
            values[col.name] = col.defaultValue as ValueType;
          }
        }
      }
    } else {
      // 无元数据，直接使用对象属性
      for (const [key, value] of Object.entries(entity)) {
        if (value !== undefined) {
          values[key] = value as ValueType;
        }
      }
    }

    return values;
  }

  private migrateEntity(entityClass: Class): void {
    const metadata = metadataStorage.getEntityMetadata(entityClass);
    if (!metadata) {
      this.logger.warn(`实体 ${entityClass.name} 未注册元数据`);
      return;
    }

    const tableName = metadata.table.name;

    // 检查表是否存在
    const checkSql = `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${tableName}'`;
    const result = this.adapter.query(checkSql);
    const tableExists = result.rowCount > 0;
    result.close();

    if (!tableExists) {
      // 创建表
      const createSql = this.buildCreateTableSQL(tableName, metadata);
      this.adapter.executeSqlSync(createSql);
      this.logMigration({ tableName, action: 'create_table', sql: createSql });
    } else {
      // 同步字段
      this.syncColumns(tableName, metadata.columns);
    }
  }

  private buildCreateTableSQL(tableName: string, metadata: EntityMetadata): string {
    const isCompositePK = metadata.primaryKeys.length > 1;

    const columnDefs = metadata.columns.map(col => {
      const parts = [col.name, col.type];

      if (col.isNotNull) parts.push('NOT NULL');
      // 单主键时在列定义中添加 PRIMARY KEY
      if (col.isPrimaryKey && !isCompositePK) parts.push('PRIMARY KEY');
      if (col.isAutoIncrement && col.type === ColumnType.INTEGER && !isCompositePK) parts.push('AUTOINCREMENT');
      if (col.isAutoCreateTime || col.isAutoUpdateTime) {
        parts.push("DEFAULT (DATETIME('now', 'localtime'))");
      }

      return parts.join(' ');
    });

    // 复合主键时添加表级约束
    if (isCompositePK) {
      const pkNames = metadata.primaryKeys.map(pk => pk.name).join(', ');
      columnDefs.push(`PRIMARY KEY (${pkNames})`);
    }

    return `CREATE TABLE IF NOT EXISTS ${tableName} (${columnDefs.join(', ')});`;
  }

  private syncColumns(tableName: string, columns: ColumnMetadata[]): void {
    const infoSql = `PRAGMA table_info('${tableName}')`;
    const result = this.adapter.query(infoSql);

    const existingColumns = new Set<string>();
    if (result.goToFirstRow()) {
      while (!result.isEnded) {
        const nameIndex = result.getColumnIndex('name');
        existingColumns.add(result.getValue(nameIndex) as string);
        result.goToNextRow();
      }
    }
    result.close();

    // 添加新字段
    for (const col of columns) {
      if (!existingColumns.has(col.name)) {
        const parts = [col.name, col.type];
        if (col.isNotNull) parts.push('NOT NULL');

        const alterSql = `ALTER TABLE ${tableName} ADD COLUMN ${parts.join(' ')}`;
        this.logger.debug(`添加字段: ${alterSql}`);
        this.adapter.executeSqlSync(alterSql);
        this.logMigration({ tableName, action: 'add_column', columnName: col.name, sql: alterSql });
      }
    }
  }

  /** 依赖 SQLite 的原子删列；旧引擎或有依赖时保留原表并报告失败。 */
  dropColumn(tableName: string, columnName: string, backup: boolean = true): void {
    if (!backup) {
      throw new MigrationError({ table: tableName, message: '不允许在没有数据保护的情况下重建表' });
    }
    const sql = `ALTER TABLE ${quoteIdentifier(tableName)} DROP COLUMN ${quoteIdentifier(columnName)}`;
    try {
      this.adapter.executeSqlSync(sql);
    } catch (error) {
      throw new MigrationError({ table: tableName, message: '无法安全删除字段', cause: error as Error });
    }
    this.logMigration({ tableName, action: 'drop_column', columnName, sql });
  }

  /** 仅重建能够完整还原的简单表。复杂约束、外部依赖和索引须显式迁移。 */
  modifyColumn(tableName: string, columnName: string, newType: ColumnType): void {
    if (!Object.values(ColumnType).includes(newType)) {
      throw new MigrationError({ table: tableName, message: '无效的字段类型' });
    }
    this.beginTransaction();
    try {
      const sql = this.buildModifiedTable(tableName, columnName, newType);
      const table = quoteIdentifier(tableName);
      const temp = quoteIdentifier(tableName + '_modify_' + Date.now());
      this.adapter.executeSqlSync(`CREATE TABLE ${temp} (${sql})`);
      this.adapter.executeSqlSync(`INSERT INTO ${temp} SELECT * FROM ${table}`);
      this.adapter.executeSqlSync(`DROP TABLE ${table}`);
      this.adapter.executeSqlSync(`ALTER TABLE ${temp} RENAME TO ${table}`);
      this.commit();
    } catch (error) {
      this.rollback();
      if (error instanceof MigrationError) throw error;
      throw new MigrationError({ table: tableName, message: '修改字段失败', cause: error as Error });
    }
    this.logMigration({ tableName, action: 'modify_column', columnName, sql: `MODIFY ${columnName} ${newType}` });
  }

  private buildModifiedTable(table: string, column: string, type: ColumnType): string {
    const result = this.adapter.query(
      "SELECT type, sql FROM sqlite_master WHERE tbl_name = ? COLLATE NOCASE " +
      "OR (type IN ('view','trigger') AND instr(lower(sql), lower(?)) > 0) " +
      "OR (type = 'table' AND sql LIKE '%REFERENCES%' AND instr(lower(sql), lower(?)) > 0)",
      [table, table, table]);
    const unsupported = new MigrationError({ table, message: '无法安全重建表，请显式迁移并保留约束和索引' });
    let ddl: string;
    try {
      if (result.rowCount !== 1 || !result.goToFirstRow() || result.getValue(0) !== 'table') throw unsupported;
      ddl = String(result.getValue(1));
    } finally {
      result.close();
    }
    const schema = /^CREATE TABLE\s+(?:\w+|"\w+")\s*\(([^()]+)\)\s*$/i.exec(ddl);
    if (!schema) throw unsupported;
    let found = false;
    const definitions = schema[1].split(',').map(def => {
      const parts = /^\s*(\w+)\s+(INTEGER|REAL|TEXT|BLOB)((?:\s+NOT NULL)?(?:\s+PRIMARY KEY)?)\s*$/i.exec(def);
      if (!parts) throw unsupported;
      if (parts[1] !== column) return def;
      if (/PRIMARY KEY/i.test(parts[3])) throw unsupported;
      found = true;
      return parts[1] + ' ' + type + parts[3];
    });
    if (!found) throw new MigrationError({ table, message: '字段不存在' });
    return definitions.join(', ');
  }

  /**
   * 生成回滚 SQL
   * 根据迁移日志生成反向操作的 SQL
   */
  generateRollbackSQL(log: MigrationLog): string {
    switch (log.action) {
      case 'create_table':
        return `DROP TABLE IF EXISTS ${log.tableName};`;
      case 'add_column':
        // 回滚可能造成数据丢失，仅提供提示
        return `-- DROP COLUMN ${log.columnName} FROM ${log.tableName} (请先确认数据备份及引擎支持)`;
      case 'drop_column':
        // 无法恢复已删除的字段，返回注释
        return `-- 无法自动恢复已删除的字段 ${log.columnName}`;
      case 'modify_column':
        // 无法自动恢复原类型，返回注释
        return `-- 无法自动恢复字段 ${log.columnName} 的原类型`;
      default:
        return `-- 未知操作: ${log.action}`;
    }
  }

  /**
   * 生成所有迁移的回滚 SQL
   */
  generateAllRollbackSQL(): string[] {
    return this.migrationLogs.map(log => this.generateRollbackSQL(log)).reverse();
  }
}

// ========== 全局实例管理 ==========

let globalORM: ORM | null = null;

/**
 * 获取 ORM 实例
 */
export function getORM(): ORM {
  if (!globalORM) {
    throw new ORMError({
      code: ErrorCode.DATABASE_NOT_FOUND,
      suggestion: '请先调用 initORM() 初始化数据库'
    });
  }
  return globalORM;
}

/**
 * 设置 ORM 实例（用于自定义适配器）
 */
export function setORM(orm: ORM): void {
  globalORM = orm;
}

/**
 * 初始化 ORM 配置（用于 RelationalStore）
 */
export interface InitORMOptions extends ORMConfig {
  adapter: DatabaseAdapter;
}

/**
 * 初始化 ORM（通用方法）
 */
export function initORM(options: InitORMOptions): ORM {
  globalORM = new ORM(options.adapter, options);
  return globalORM;
}

/**
 * IBestORMInit 配置选项
 */
export interface IBestORMInitOptions {
  /** 数据库文件名，默认 'ibest.db' */
  name?: string;
  /** 是否开启调试日志，默认 true */
  debug?: boolean;
  /** 日志级别，默认 'debug' */
  logLevel?: LogLevel;
}

/**
 * IBestORMInit - 简化的 ORM 初始化函数
 *
 * 面向用户的快速初始化方法，自动创建 RelationalStoreAdapter
 * 默认开启 debug 日志，使用 'ibest.db' 作为数据库文件名
 *
 * @param context - 应用上下文 (this.context)
 * @param options - 可选配置
 * @returns Promise<ORM> - ORM 实例
 *
 * @example
 * ```ts
 * // 最简单的初始化方式
 * const orm = await IBestORMInit(this.context);
 *
 * // 自定义配置
 * const orm = await IBestORMInit(this.context, {
 *   name: 'myapp.db',
 *   debug: false
 * });
 * ```
 */
export async function IBestORMInit(context: object, options?: IBestORMInitOptions): Promise<ORM> {
  const adapter = await createRelationalStoreAdapter(context as Parameters<typeof createRelationalStoreAdapter>[0], {
    name: options?.name || 'ibest.db'
  });

  return initORM({
    adapter,
    debug: options?.debug ?? true,
    logLevel: options?.logLevel
  });
}
