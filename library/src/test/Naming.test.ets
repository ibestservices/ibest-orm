import { describe, it, expect } from '@ohos/hypium';
import { camelToSnake, snakeToCamel, classToTable, propertyToColumn } from '../main/ets-next/utils/naming';

export default function namingTest() {
  describe('命名转换工具', () => {
    describe('camelToSnake', () => {
      it('应该转换普通驼峰', 0, () => {
        expect(camelToSnake('createdAt')).assertEqual('created_at');
        expect(camelToSnake('userName')).assertEqual('user_name');
      });

      it('应该处理全大写', 0, () => {
        expect(camelToSnake('ID')).assertEqual('id');
        expect(camelToSnake('UUID')).assertEqual('uuid');
      });

      it('应该处理混合情况', 0, () => {
        expect(camelToSnake('userID')).assertEqual('user_id');
        expect(camelToSnake('getUserByID')).assertEqual('get_user_by_id');
      });

      it('应该处理空字符串', 0, () => {
        expect(camelToSnake('')).assertEqual('');
      });
    });

    describe('snakeToCamel', () => {
      it('应该转换蛇形命名', 0, () => {
        expect(snakeToCamel('created_at')).assertEqual('createdAt');
        expect(snakeToCamel('user_name')).assertEqual('userName');
      });

      it('应该处理空字符串', 0, () => {
        expect(snakeToCamel('')).assertEqual('');
      });
    });

    describe('classToTable', () => {
      it('应该转换类名为表名', 0, () => {
        expect(classToTable('User')).assertEqual('user');
        expect(classToTable('UserProfile')).assertEqual('user_profile');
      });
    });

    describe('propertyToColumn', () => {
      it('应该转换属性名为字段名', 0, () => {
        expect(propertyToColumn('createdAt')).assertEqual('created_at');
        expect(propertyToColumn('id')).assertEqual('id');
      });
    });
  });
}
