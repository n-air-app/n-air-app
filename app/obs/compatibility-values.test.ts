import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import * as ts from 'typescript';

import { compatibilityValues, EFontStyle, EInteractionFlags, ESourceOutputFlags } from './compatibility-values';

// Independent wire/UI fixture: review serialization and saved settings when changing it.
const expected = {
  EOrderMovement: { Up: 0, Down: 1, Top: 2, Bottom: 3 },
  ESourceFlags: { Unbuffered: 1, ForceMono: 2 },
  EMonitoringType: { None: 0, MonitoringOnly: 1, MonitoringAndOutput: 2 },
  EDeinterlaceFieldOrder: { Top: 0, Bottom: 1 },
  EVideoCodes: { Success: 0, Fail: -1, NotSupported: -2, InvalidParam: -3, CurrentlyActive: -4, ModuleNotFound: -5 },
  EDeinterlaceMode: { Disable: 0, Discard: 1, Retro: 2, Blend: 3, Blend2X: 4, Linear: 5, Linear2X: 6, Yadif: 7, Yadif2X: 8 },
  EBlendingMethod: { Default: 0, SrgbOff: 1 },
  EBlendingMode: { Normal: 0, Additive: 1, Substract: 2, Screen: 3, Multiply: 4, Lighten: 5, Darken: 6 },
  EFontStyle: { Bold: 1, Italic: 2, Underline: 4, Strikeout: 8 },
  EPropertyType: { Invalid: 0, Boolean: 1, Int: 2, Float: 3, Text: 4, Path: 5, List: 6, Color: 7, Button: 8, Font: 9, EditableList: 10, FrameRate: 11, Group: 12, ColorAlpha: 13, Capture: 14 },
  EPathType: { File: 0, FileSave: 1, Directory: 2 },
  ETextType: { Default: 0, Password: 1, Multiline: 2, TextInfo: 3 },
  ENumberType: { Scroller: 0, Slider: 1 },
  ESourceOutputFlags: { Video: 1, Audio: 2, Async: 4, AsyncVideo: 5, CustomDraw: 8, Interaction: 32, Composite: 64, DoNotDuplicate: 128, Deprecated: 256, DoNotSelfMonitor: 512, ForceUiRefresh: 1073741824 },
  ESceneDupType: { Refs: 0, Copy: 1, PrivateRefs: 2, PrivateCopy: 3 },
  EFaderType: { Cubic: 0, IEC: 1, Log: 2 },
  EScaleType: { Disable: 0, Point: 1, Bicubic: 2, Bilinear: 3, Lanczos: 4, Area: 5 },
  EFPSType: { Common: 0, Integer: 1, Fractional: 2 },
  ERangeType: { Default: 0, Partial: 1, Full: 2 },
  EVideoFormat: { None: 0, I420: 1, NV12: 2, YVYU: 3, YUY2: 4, UYVY: 5, RGBA: 6, BGRA: 7, BGRX: 8, Y800: 9, I444: 10, BGR3: 11, I422: 12, I40A: 13, I42A: 14, YUVA: 15, AYUV: 16 },
  EColorSpace: { Default: 0, CS601: 1, CS709: 2, CSSRGB: 3, CS2100PQ: 4, CS2100HLG: 5 },
  EOutputCode: { Success: 0, BadPath: -1, ConnectFailed: -2, InvalidStream: -3, Error: -4, Disconnected: -5, Unsupported: -6, NoSpace: -7, EncoderError: -8, OutdatedDriver: -65 },
  ERenderingMode: { OBS_MAIN_RENDERING: 0, OBS_STREAMING_RENDERING: 1, OBS_RECORDING_RENDERING: 2 },
  EIPCError: { STILL_RUNNING: 259, VERSION_MISMATCH: 252, OTHER_ERROR: 253, MISSING_DEPENDENCY: 254, NORMAL_EXIT: 0 },
  EInteractionFlags: { None: 0, CapsKey: 1, ShiftKey: 2, ControlKey: 4, AltKey: 8, MouseLeft: 16, MouseMiddle: 32, MouseRight: 64, CommandKey: 128, Numlock_Key: 256, IsKeyPad: 512, IsLeft: 1024, IsRight: 2048 },
  EMouseButtonType: { Left: 0, Middle: 1, Right: 2 },
};

test('every public enum is supplied by the independent runtime values module', () => {
  const text = readFileSync(resolve(__dirname, 'compatibility-values.ts'), 'utf8');
  const declarations = ts.createSourceFile('values.ts', text, ts.ScriptTarget.Latest, true).statements;
  const enumNames = declarations.filter(ts.isEnumDeclaration).map(statement => statement.name.text);
  expect(Object.keys(compatibilityValues).sort()).toEqual(enumNames.sort());
  expect(Object.keys(compatibilityValues).sort()).toEqual(Object.keys(expected).sort());
  const api = readFileSync(resolve(__dirname, '../../obs-api/obs-api.d.ts'), 'utf8');
  const exports = ts.createSourceFile('api.d.ts', api, ts.ScriptTarget.Latest, true).statements
    .filter(ts.isExportDeclaration).map(statement => (statement.moduleSpecifier as ts.StringLiteral).text);
  expect(exports).toEqual(['../app/obs/compatibility-contract', '../app/obs/compatibility-values']);
});

test.each(Object.keys(expected) as (keyof typeof expected)[])('%s retains exact members, values and reverse mappings', name => {
  const actual = compatibilityValues[name] as unknown as Record<string, unknown>;
  for (const [member, value] of Object.entries(expected[name])) {
    expect(actual[member]).toBe(value);
    expect(actual[String(value)]).toBe(member);
  }
  expect(Object.keys(actual)).toHaveLength(Object.keys(expected[name]).length * 2);
});

test('bit fields retain combinations, composite flags and the high UI refresh bit', () => {
  expect(EFontStyle.Bold | EFontStyle.Italic | EFontStyle.Underline | EFontStyle.Strikeout).toBe(15);
  expect(ESourceOutputFlags.Async | ESourceOutputFlags.Video).toBe(ESourceOutputFlags.AsyncVideo);
  expect(ESourceOutputFlags.ForceUiRefresh | ESourceOutputFlags.Audio).toBe(1073741826);
  expect(EInteractionFlags.ShiftKey | EInteractionFlags.ControlKey | EInteractionFlags.MouseLeft).toBe(22);
});

test('loading compatibility values has no dependencies or native addon side effects', () => {
  const text = readFileSync(resolve(__dirname, 'compatibility-values.ts'), 'utf8');
  const source = ts.createSourceFile('values.ts', text, ts.ScriptTarget.Latest, true);
  const dependencies: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) dependencies.push(node.getText(source));
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) dependencies.push(node.getText(source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(dependencies).toEqual([]);
  jest.isolateModules(() => {
    expect(require('./compatibility-values').compatibilityValues).toEqual(compatibilityValues);
  });
});
