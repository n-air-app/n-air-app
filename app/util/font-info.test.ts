import * as fs from 'node:fs';

import { getFontInfo } from './font-info';

jest.mock('node:fs');
const mockFs = jest.mocked(fs);

interface NameRecord {
  id: number;
  text: string;
  platform?: number;
  encoding?: number;
  bytes?: Buffer;
}

function nameTable(records: NameRecord[], format = 0): Buffer {
  const bytes = records.map(record => record.bytes
    ?? Buffer.from(record.text, 'utf16le').swap16());
  const strings = 6 + records.length * 12 + (format === 1 ? 2 : 0);
  const table = Buffer.alloc(strings + bytes.reduce((sum, value) => sum + value.length, 0));
  table.writeUInt16BE(format, 0);
  table.writeUInt16BE(records.length, 2);
  table.writeUInt16BE(strings, 4);
  let offset = 0;
  records.forEach((record, i) => {
    const entry = 6 + i * 12;
    table.writeUInt16BE(record.platform ?? 3, entry);
    table.writeUInt16BE(record.encoding ?? 1, entry + 2);
    table.writeUInt16BE(0x409, entry + 4);
    table.writeUInt16BE(record.id, entry + 6);
    table.writeUInt16BE(bytes[i].length, entry + 8);
    table.writeUInt16BE(offset, entry + 10);
    bytes[i].copy(table, strings + offset);
    offset += bytes[i].length;
  });
  return table;
}

function font(options: { records?: NameRecord[]; flags?: number; headFlags?: number;
  os2?: boolean; signature?: number; base?: number; nameFormat?: number } = {}): Buffer {
  const head = Buffer.alloc(54);
  head.writeUInt16BE(options.headFlags ?? 0, 44);
  const os2 = Buffer.alloc(64);
  os2.writeUInt16BE(options.flags ?? 0, 62);
  const tables: [string, Buffer][] = [['name', nameTable(options.records ?? [
    { id: 1, text: 'Sample' }, { id: 2, text: 'Regular' },
  ], options.nameFormat)], ['head', head]];
  if (options.os2 !== false) tables.push(['OS/2', os2]);
  const base = options.base ?? 0;
  let offset = 12 + tables.length * 16;
  const result = Buffer.alloc(offset + tables.reduce((sum, [, value]) => sum + value.length, 0));
  result.writeUInt32BE(options.signature ?? 0x10000, 0);
  result.writeUInt16BE(tables.length, 4);
  tables.forEach(([tag, data], i) => {
    const entry = 12 + i * 16;
    result.write(tag, entry, 'ascii');
    result.writeUInt32BE(offset + base, entry + 8);
    result.writeUInt32BE(data.length, entry + 12);
    data.copy(result, offset);
    offset += data.length;
  });
  return result;
}

function read(buffer: Buffer): ReturnType<typeof getFontInfo> {
  mockFs.fstatSync.mockReturnValue({ size: buffer.length, isFile: () => true } as fs.Stats);
  mockFs.readSync.mockImplementation((fd, target, options) => {
    const start = Number(options?.position);
    return buffer.copy(target as Buffer, Number(options?.offset), start, start + Number(options?.length));
  });
  return getFontInfo('fixture.ttf');
}

beforeEach(() => {
  jest.resetAllMocks();
  mockFs.openSync.mockReturnValue(123);
});

test.each([0, 1, 32, 33])('reads regular/bold/italic selection %i', flags => {
  expect(read(font({ flags }))).toEqual({
    family_name: 'Sample', subfamily_name: 'Regular', italic: !!(flags & 1), bold: !!(flags & 32),
  });
  expect(mockFs.closeSync).toHaveBeenCalledWith(123);
});

test('supports CFF OpenType, head fallback, and OS/2 precedence', () => {
  expect(read(font({ signature: 0x4f54544f, os2: false, headFlags: 3 })))
    .toMatchObject({ bold: true, italic: true });
  expect(read(font({ headFlags: 3 }))).toMatchObject({ bold: false, italic: false });
});

test('uses the first TTC face with collection-relative table offsets', () => {
  const first = font({ base: 20, flags: 32 });
  const second = font({ base: 20 + first.length, flags: 1 });
  const header = Buffer.alloc(20);
  header.write('ttcf');
  header.writeUInt32BE(0x10000, 4);
  header.writeUInt32BE(2, 8);
  header.writeUInt32BE(20, 12);
  header.writeUInt32BE(20 + first.length, 16);
  expect(read(Buffer.concat([header, first, second]))).toMatchObject({ bold: true, italic: false });
});

test('preserves the last supported Unicode record rather than English preference', () => {
  expect(read(font({ records: [
    { id: 1, text: 'English' }, { id: 2, text: 'Regular' },
    { id: 1, text: '日本語フォント' }, { id: 2, text: '標準' },
    { id: 1, text: 'unsupported', platform: 3, encoding: 2 },
  ] }))).toMatchObject({ family_name: '日本語フォント', subfamily_name: '標準' });
});

test('decodes Macintosh Roman fallback and prefers Unicode when present', () => {
  const records = [
    { id: 1, text: '', platform: 1, encoding: 0, bytes: Buffer.from([0x43, 0x61, 0x66, 0x8e]) },
    { id: 2, text: '', platform: 1, encoding: 0, bytes: Buffer.from('Regular') },
  ];
  expect(read(font({ records }))).toMatchObject({ family_name: 'Café' });
  expect(read(font({ records: [{ id: 1, text: 'Unicode', platform: 0 }, ...records] })))
    .toMatchObject({ family_name: 'Unicode' });
});

test('rejects unsupported encodings and missing names', () => {
  expect(read(font({ records: [{ id: 1, text: 'x', encoding: 2 }, { id: 2, text: 'x' }] })))
    .toBeUndefined();
  expect(read(font({ records: [] }))).toBeUndefined();
});

test('rejects every truncation, bad offsets, duplicate tables, and odd UTF-16', () => {
  const valid = font();
  for (let length = 0; length < valid.length; length++) {
    expect(read(valid.subarray(0, length))).toBeUndefined();
  }
  const badOffset = Buffer.from(valid);
  badOffset.writeUInt32BE(0xffffffff, 20);
  expect(read(badOffset)).toBeUndefined();
  const badName = Buffer.from(valid);
  const nameOffset = badName.readUInt32BE(20);
  badName.writeUInt16BE(0xffff, nameOffset + 4);
  expect(read(badName)).toBeUndefined();
  const duplicate = Buffer.from(valid);
  duplicate.write('name', 28);
  expect(read(duplicate)).toBeUndefined();
  expect(read(font({ records: [
    { id: 1, text: '', bytes: Buffer.from([1]) }, { id: 2, text: 'Regular' },
  ] }))).toBeUndefined();
  expect(read(font({ signature: 0 }))).toBeUndefined();
});

test('validates collection header counts and first face offsets', () => {
  const header = Buffer.alloc(20);
  header.write('ttcf');
  header.writeUInt32BE(0x10000, 4);
  header.writeUInt32BE(0xffffffff, 8);
  expect(read(header)).toBeUndefined();
  header.writeUInt32BE(1, 8);
  header.writeUInt32BE(0xffffffff, 12);
  expect(read(header)).toBeUndefined();
});

test('validates short style tables and malformed UTF-16', () => {
  for (const [entry, length] of [[28, 53], [44, 63]]) {
    const buffer = font();
    buffer.writeUInt32BE(length, entry + 12);
    expect(read(buffer)).toBeUndefined();
  }
  expect(read(font({ records: [
    { id: 1, text: '', bytes: Buffer.from([0xd8, 0x00]) }, { id: 2, text: 'Regular' },
  ] }))).toBeUndefined();
});

test('validates name format 1 language records and unsupported name formats', () => {
  expect(read(font({ nameFormat: 1 }))).toMatchObject({ family_name: 'Sample' });
  const valid = font();
  const nameOffset = valid.readUInt32BE(20);
  const format1 = Buffer.from(valid);
  format1.writeUInt16BE(1, nameOffset);
  // No room for the mandatory language-tag count before string storage.
  expect(read(format1)).toBeUndefined();
  const unsupported = Buffer.from(valid);
  unsupported.writeUInt16BE(2, nameOffset);
  expect(read(unsupported)).toBeUndefined();
});

test('handles partial reads and does not throw when closing fails', () => {
  const buffer = font();
  read(buffer);
  mockFs.readSync.mockImplementation((fd, target, options) => {
    const start = Number(options?.position);
    return buffer.copy(target as Buffer, Number(options?.offset), start,
      start + Math.min(7, Number(options?.length)));
  });
  expect(getFontInfo('partial.ttf')).toMatchObject({ family_name: 'Sample' });
  mockFs.closeSync.mockImplementation(() => { throw new Error('close failed'); });
  expect(getFontInfo('close.ttf')).toMatchObject({ family_name: 'Sample' });
});

test('bounds allocation and closes files on parse/read errors', () => {
  mockFs.fstatSync.mockReturnValue({ size: 65 * 1024 * 1024, isFile: () => true } as fs.Stats);
  expect(getFontInfo('huge.ttf')).toBeUndefined();
  expect(mockFs.readSync).not.toHaveBeenCalled();
  expect(mockFs.closeSync).toHaveBeenCalledWith(123);
  mockFs.fstatSync.mockReturnValue({ size: 100, isFile: () => true } as fs.Stats);
  mockFs.readSync.mockReturnValue(0);
  expect(getFontInfo('short-read.ttf')).toBeUndefined();
  mockFs.openSync.mockImplementation(() => { throw new Error('ENOENT'); });
  expect(getFontInfo('missing.ttf')).toBeUndefined();
  expect(getFontInfo(null as unknown as string)).toBeUndefined();
});
