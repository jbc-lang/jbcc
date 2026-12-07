import { expect, test } from 'bun:test';
import cases from './py-cases.json';
import * as py from '../../tools/py_compat.ts';

const call = (name: string, args: any[]): unknown => {
  // any: JSON cases
  switch (name) {
    case 'fraction':
      return py.Rational.parse(args[0][0] === '.' ? '0' + args[0] : args[0]).toString();
    case 'fractionOps': {
      const a = py.Rational.parse(args[0]);
      const b = py.Rational.parse(args[1]);
      return [a.add(b), a.div(b), a.pow(3n), a.pow(-2n)].map(String);
    }
    case 'sorted':
      return py.sorted(args[0]);
    default:
      return (py as any)[name](...args); // any: dispatch by name
  }
};

for (const [name, args, expected] of cases as [string, any[], unknown][]) {
  // any: JSON
  test(`${name}(${JSON.stringify(args)})`, () => {
    expect(call(name, args)).toEqual(expected);
  });
}
