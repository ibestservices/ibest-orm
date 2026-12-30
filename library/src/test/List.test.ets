import localUnitTest from './LocalUnit.test';
import namingTest from './Naming.test';

export default function testsuite() {
  localUnitTest();
  namingTest();
}
