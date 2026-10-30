import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import * as ts from 'typescript';

import { compatibilityValues } from './compatibility-values';

const osnDeclaration = readFileSync(resolve(__dirname, '../../node_modules/obs-studio-node/module.d.ts'), 'utf8');
const obsApiDeclaration = readFileSync(resolve(__dirname, '../../obs-api/obs-api.d.ts'), 'utf8');

function declarations(text: string) {
  return ts.createSourceFile('contract.d.ts', text, ts.ScriptTarget.Latest, true).statements;
}

test('every enum exposed through obs-api is supplied as an independent runtime value', () => {
  const publicNames = declarations(obsApiDeclaration).flatMap(statement => {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) return [];
    return statement.exportClause.elements.map(element => element.name.text);
  });
  const expectedNames = declarations(osnDeclaration)
    .filter(ts.isEnumDeclaration)
    .map(statement => statement.name.text)
    .filter(name => publicNames.includes(name));
  expect(Object.keys(compatibilityValues).sort()).toEqual(expectedNames.sort());
});

for (const statement of declarations(osnDeclaration).filter(ts.isEnumDeclaration)) {
  const name = statement.name.text as keyof typeof compatibilityValues;
  if (!(name in compatibilityValues)) continue;
  test(`${name} matches every installed OSN member and its reverse mapping`, () => {
    const actual = compatibilityValues[name];
    for (const member of statement.members) {
      const initializer = member.initializer!;
      const value = ts.isPrefixUnaryExpression(initializer)
        ? -Number(initializer.operand.getText())
        : Number(initializer.getText());
      const memberName = member.name.getText();
      expect((actual as unknown as Record<string, unknown>)[memberName]).toBe(value);
      expect((actual as unknown as Record<string, unknown>)[String(value)]).toBe(memberName);
    }
    expect(Object.keys(actual)).toHaveLength(statement.members.length * 2);
  });
}

test('loading compatibility values does not import OSN or any native addon', () => {
  jest.isolateModules(() => {
    jest.doMock('obs-studio-node', () => { throw new Error('Native OSN must not be loaded'); });
    jest.doMock('obs-studio-node/module', () => { throw new Error('Native OSN must not be loaded'); });
    expect(require('./compatibility-values').compatibilityValues).toEqual(compatibilityValues);
  });
  jest.dontMock('obs-studio-node');
  jest.dontMock('obs-studio-node/module');
});
