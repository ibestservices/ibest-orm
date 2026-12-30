/**
 * RelationalStore 适配器
 * 用于真机/模拟器的 SQLite 数据库操作
 */

import { relationalStore } from '@kit.ArkData';
import { quoteIdentifier } from '../utils';
import { common } from '@kit.AbilityKit';
import { BaseAdapter, ResultSet } from './BaseAdapter';
import { ValueType, ValuesBucket } from '../types';

/**
 * RelationalStore 配置
 */
export interface StoreConfig {
  name: string;
  securityLevel?: relationalStore.SecurityLevel;
}

/**
 * 包装 relationalStore.ResultSet
 */
class RdbResultSet implements ResultSet {
  private resultSet: relationalStore.ResultSet;

  constructor(resultSet: relationalStore.ResultSet) {
    this.resultSet = resultSet;
  }

  get rowCount(): number {
    return this.resultSet.rowCount;
  }

  get columnNames(): string[] {
    return this.resultSet.columnNames;
  }

  get isEnded(): boolean {
    return this.resultSet.isEnded;
  }

  goToFirstRow(): boolean {
    return this.resultSet.goToFirstRow();
  }

  goToNextRow(): boolean {
    return this.resultSet.goToNextRow();
  }

  goToLastRow(): boolean {
    return this.resultSet.goToLastRow();
  }

  getValue(columnIndex: number): ValueType {
    return this.resultSet.getValue(columnIndex) as ValueType;
  }

  getColumnIndex(columnName: string): number {
    return this.resultSet.getColumnIndex(columnName);
  }

  close(): void {
    this.resultSet.close();
  }
}

/**
 * RelationalStore 适配器
 */
export class RelationalStoreAdapter extends BaseAdapter {
  private store: relationalStore.RdbStore | null = null;
  private config: StoreConfig;
  private context: common.Context;

  constructor(context: common.Context, config: StoreConfig) {
    super();
    this.context = context;
    this.config = config;
  }

  /**
   * 初始化数据库连接
   */
  async init(): Promise<void> {
    const storeConfig: relationalStore.StoreConfig = {
      name: this.config.name,
      securityLevel: this.config.securityLevel || relationalStore.SecurityLevel.S1
    };

    this.store = await relationalStore.getRdbStore(this.context, storeConfig);
    this.connected = true;
  }

  /**
   * 获取原始 RdbStore
   */
  getRdbStore(): relationalStore.RdbStore | null {
    return this.store;
  }

  async executeSql(sql: string, params?: ValueType[]): Promise<void> {
    if (!this.store) throw new Error('Database not initialized');
    await this.store.executeSql(sql, params);
  }

  executeSqlSync(sql: string, params?: ValueType[]): void {
    if (!this.store) throw new Error('Database not initialized');
    this.store.executeSync(sql, params as relationalStore.ValueType[]);
  }

  query(sql: string, params?: ValueType[]): ResultSet {
    if (!this.store) throw new Error('Database not initialized');
    const resultSet = this.store.querySqlSync(sql, params as relationalStore.ValueType[]);
    return new RdbResultSet(resultSet);
  }

  insert(table: string, values: ValuesBucket): number {
    if (!this.store) throw new Error('Database not initialized');
    const bucket = values as relationalStore.ValuesBucket;
    return Number(this.store.insertSync(table, bucket));
  }

  batchInsert(table: string, values: ValuesBucket[]): number {
    if (!this.store) throw new Error('Database not initialized');
    let count = 0;
    for (const v of values) {
      const bucket = v as relationalStore.ValuesBucket;
      if (this.store.insertSync(table, bucket) > 0) count++;
    }
    return count;
  }

  update(table: string, values: ValuesBucket, whereClause: string, whereArgs: ValueType[]): number {
    if (!this.store) throw new Error('Database not initialized');

    const fields = Object.keys(values);
    if (!fields.length || !whereClause.trim()) throw new Error('UPDATE requires values and a condition');
    const assignments = fields.map(field => quoteIdentifier(field) + ' = ?').join(', ');
    const sql = `UPDATE ${quoteIdentifier(table)} SET ${assignments} WHERE ${whereClause}`;
    return this.executeChange(sql, [...fields.map(field => values[field]), ...whereArgs]);
  }

  delete(table: string, whereClause: string, whereArgs: ValueType[]): number {
    // 不反向解析 WHERE，保留括号、BETWEEN、OR 和绑定参数的原始顺序。
    const suffix = whereClause ? ' WHERE ' + whereClause : '';
    return this.executeChange('DELETE FROM ' + quoteIdentifier(table) + suffix, whereArgs);
  }

  private executeChange(sql: string, params: ValueType[]): number {
    if (!this.store) throw new Error('Database not initialized');
    const affected = this.store.executeSync(sql, params as relationalStore.ValueType[]);
    if (typeof affected !== 'number') throw new Error('Invalid affected row count');
    return affected;
  }

  beginTransaction(): void {
    if (!this.store) throw new Error('Database not initialized');
    this.store.beginTransaction();
  }

  commit(): void {
    if (!this.store) throw new Error('Database not initialized');
    this.store.commit();
  }

  rollback(): void {
    if (!this.store) throw new Error('Database not initialized');
    this.store.rollBack();
  }

  async close(): Promise<void> {
    if (this.store) {
      await this.store.close();
      this.store = null;
      this.connected = false;
    }
  }
}

/**
 * 创建并初始化适配器
 */
export async function createRelationalStoreAdapter(context: common.Context, config: StoreConfig): Promise<RelationalStoreAdapter> {
  const adapter = new RelationalStoreAdapter(context, config);
  await adapter.init();
  return adapter;
}
