import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { TextDecoder } from 'node:util';

export interface IFontInfo {
  family_name: string;
  subfamily_name: string;
  italic: boolean;
  bold: boolean;
}

const MAX_FONT_BYTES = 64 * 1024 * 1024;

function parseFont(buffer: Buffer): IFontInfo | undefined {
  const fits = (offset: number, length: number) => offset >= 0 && length >= 0
    && offset <= buffer.length && length <= buffer.length - offset;
  if (!fits(0, 12)) return undefined;
  let faceOffset = 0;
  if (buffer.toString('ascii', 0, 4) === 'ttcf') {
    const version = buffer.readUInt32BE(4);
    const count = buffer.readUInt32BE(8);
    if ((version !== 0x10000 && version !== 0x20000) || !count || count > 4096
      || !fits(12, count * 4 + (version === 0x20000 ? 12 : 0))) return undefined;
    for (let i = 0; i < count; i++) {
      if (!fits(buffer.readUInt32BE(12 + i * 4), 12)) return undefined;
    }
    // node-fontinfo returns the first face of a collection, not every face.
    faceOffset = buffer.readUInt32BE(12);
  }
  const signature = buffer.readUInt32BE(faceOffset);
  if (signature !== 0x10000 && signature !== 0x4f54544f
    && signature !== 0x74727565) return undefined;
  const tableCount = buffer.readUInt16BE(faceOffset + 4);
  if (!tableCount || tableCount > 4096 || !fits(faceOffset + 12, tableCount * 16)) return undefined;
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < tableCount; i++) {
    const entry = faceOffset + 12 + i * 16;
    const tag = buffer.toString('ascii', entry, entry + 4);
    const offset = buffer.readUInt32BE(entry + 8);
    const length = buffer.readUInt32BE(entry + 12);
    if (!fits(offset, length) || tables.has(tag)) return undefined;
    tables.set(tag, buffer.subarray(offset, offset + length));
  }
  const name = tables.get('name');
  if (!name || name.length < 6) return undefined;
  const format = name.readUInt16BE(0);
  const count = name.readUInt16BE(2);
  const strings = name.readUInt16BE(4);
  const recordsEnd = 6 + count * 12;
  if (format > 1 || recordsEnd > name.length || strings < recordsEnd
    || strings > name.length) return undefined;
  if (format === 1) {
    if (recordsEnd + 2 > name.length) return undefined;
    const languageCount = name.readUInt16BE(recordsEnd);
    const languagesEnd = recordsEnd + 2 + languageCount * 4;
    if (languagesEnd > strings) return undefined;
    for (let i = 0; i < languageCount; i++) {
      const entry = recordsEnd + 2 + i * 4;
      const length = name.readUInt16BE(entry);
      const offset = strings + name.readUInt16BE(entry + 2);
      if (length % 2 || offset + length > name.length) return undefined;
    }
  }
  const unicodeNames = new Map<number, string>();
  const romanNames = new Map<number, string>();
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 12;
    const platform = name.readUInt16BE(entry);
    const encoding = name.readUInt16BE(entry + 2);
    const id = name.readUInt16BE(entry + 6);
    const length = name.readUInt16BE(entry + 8);
    const offset = strings + name.readUInt16BE(entry + 10);
    if (offset + length > name.length) return undefined;
    const unicode = platform === 0 || (platform === 3 && [0, 1, 10].includes(encoding));
    if (unicode && length % 2) return undefined;
    if (id !== 1 && id !== 2) continue;
    const bytes = name.subarray(offset, offset + length);
    // Preserve the legacy last-record rule (including localized Windows names),
    // but never reinterpret unsupported legacy encodings as UTF-16.
    if (unicode) {
      unicodeNames.set(id, new TextDecoder('utf-16be', { fatal: true }).decode(bytes));
    } else if (platform === 1 && encoding === 0) {
      romanNames.set(id, new TextDecoder('macintosh', { fatal: true }).decode(bytes));
    }
  }
  const family_name = unicodeNames.get(1) ?? romanNames.get(1);
  const subfamily_name = unicodeNames.get(2) ?? romanNames.get(2);
  if (!family_name || !subfamily_name) return undefined;
  const head = tables.get('head');
  const os2 = tables.get('OS/2');
  if ((head && head.length < 54) || (os2 && os2.length < 64)) return undefined;
  const selection = os2?.readUInt16BE(62);
  const macStyle = head?.readUInt16BE(44) ?? 0;
  return {
    family_name,
    subfamily_name,
    italic: selection === undefined ? !!(macStyle & 2) : !!(selection & 1),
    bold: selection === undefined ? !!(macStyle & 1) : !!(selection & 32),
  };
}

/** Read SFNT metadata without loading a native addon. Invalid/unsupported files return undefined. */
export function getFontInfo(path: string): IFontInfo | undefined {
  if (typeof path !== 'string') return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 12 || stat.size > MAX_FONT_BYTES) return undefined;
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const read = readSync(fd, buffer, { offset, length: buffer.length - offset, position: offset });
      if (!read) return undefined;
      offset += read;
    }
    return parseFont(buffer);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* Invalid files must never escape as an exception. */ }
    }
  }
}

export default { getFontInfo };
