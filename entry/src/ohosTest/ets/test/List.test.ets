import abilityTest from './Ability.test';
import { abilityDelegatorRegistry } from '@kit.TestKit';
import { relationalStore } from '@kit.ArkData';
import { describe, it, expect } from '@ohos/hypium';
import { createRelationalStoreAdapter } from '@ibestservices/ibest-orm';
import { runOrmRegression } from './OrmRegression';

export default function testsuite() {
  abilityTest();
  describe('ORMRegression', () => {
    it('readWriteAndRollback', 0, async () => {
      const context = abilityDelegatorRegistry.getAbilityDelegator().getAppContext();
      const name = 'orm_regression_' + Date.now() + '.db';
      const adapter = await createRelationalStoreAdapter(context, { name: name });
      try {
        const result = await runOrmRegression(adapter);
        expect(result).assertContain('OK legacy=');
      } finally {
        await adapter.close();
        await relationalStore.deleteRdbStore(context, name);
      }
    });
  });
}
