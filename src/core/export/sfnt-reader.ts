import { computeTableChecksum } from './sfnt-writer.ts';

export interface SfntInspection {
  format: 'ttf' | 'otf';
  tables: string[];
  allTableChecksumsValid: boolean;
  globalChecksumValid: boolean;
  numGlyphs: number;
  unitsPerEm: number;
  cmapCodePoints: Record<number, number>;
  familyName: string;
  styleName: string;
  kerningPairCount: number;
}

interface TableEntry {
  tag: string;
  checksum: number;
  offset: number;
  length: number;
}

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

function readUtf16Be(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i + 1 < length; i += 2) {
    const code = (bytes[offset + i] << 8) | bytes[offset + i + 1];
    out += String.fromCharCode(code);
  }
  return out;
}

/**
 * Lê e valida estruturalmente um binário SFNT (`.ttf` ou `.otf`), verificando
 * checksums por tabela e global, `cmap` BMP, `maxp`, `head`, `name` e `kern`.
 */
export function inspectSfntBinary(bytes: Uint8Array): SfntInspection {
  if (bytes.length < 12) {
    throw new Error('Binário SFNT inválido: menor que 12 bytes.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sfntVersion = view.getUint32(0, false);
  const format: 'ttf' | 'otf' = sfntVersion === 0x4f54544f ? 'otf' : 'ttf';
  const numTables = view.getUint16(4, false);

  const tableMap = new Map<string, TableEntry>();
  const tables: string[] = [];

  for (let i = 0; i < numTables; i++) {
    const recOff = 12 + i * 16;
    const tag = readTag(view, recOff);
    const checksum = view.getUint32(recOff + 4, false);
    const offset = view.getUint32(recOff + 8, false);
    const length = view.getUint32(recOff + 12, false);
    tables.push(tag);
    tableMap.set(tag, { tag, checksum, offset, length });
  }

  let allTableChecksumsValid = true;
  for (const entry of tableMap.values()) {
    const slice = bytes.subarray(entry.offset, entry.offset + entry.length);
    let computed = computeTableChecksum(slice);
    if (entry.tag === 'head' && slice.length >= 12) {
      // Na verificação individual de `head`, o campo checkSumAdjustment é zerado
      const adj = view.getUint32(entry.offset + 8, false);
      computed = (computed - adj) >>> 0;
    }
    if (computed !== entry.checksum) {
      allTableChecksumsValid = false;
    }
  }

  const wholeChecksum = computeTableChecksum(bytes);
  const globalChecksumValid = wholeChecksum === 0xb1b0afba;

  const head = tableMap.get('head');
  const unitsPerEm = head ? view.getUint16(head.offset + 18, false) : 0;

  const maxp = tableMap.get('maxp');
  const numGlyphs = maxp ? view.getUint16(maxp.offset + 4, false) : 0;

  const cmapCodePoints: Record<number, number> = {};
  const cmap = tableMap.get('cmap');
  if (cmap) {
    const subCount = view.getUint16(cmap.offset + 2, false);
    let winSubOffset = -1;
    for (let i = 0; i < subCount; i++) {
      const rOff = cmap.offset + 4 + i * 8;
      const plat = view.getUint16(rOff, false);
      const enc = view.getUint16(rOff + 2, false);
      const subRel = view.getUint32(rOff + 4, false);
      if ((plat === 3 && enc === 1) || (plat === 0 && enc === 3)) {
        winSubOffset = cmap.offset + subRel;
        break;
      }
    }

    if (winSubOffset >= 0 && view.getUint16(winSubOffset, false) === 4) {
      const segCount = view.getUint16(winSubOffset + 6, false) / 2;
      const endCountOff = winSubOffset + 14;
      const startCountOff = endCountOff + segCount * 2 + 2;
      const idDeltaOff = startCountOff + segCount * 2;
      const idRangeOff = idDeltaOff + segCount * 2;

      for (let s = 0; s < segCount; s++) {
        const endCode = view.getUint16(endCountOff + s * 2, false);
        const startCode = view.getUint16(startCountOff + s * 2, false);
        const idDelta = view.getInt16(idDeltaOff + s * 2, false);
        const rangeOffset = view.getUint16(idRangeOff + s * 2, false);
        if (startCode === 0xffff && endCode === 0xffff) continue;

        if (rangeOffset === 0) {
          for (let code = startCode; code <= endCode; code++) {
            const gid = (code + idDelta) & 0xffff;
            if (gid > 0) cmapCodePoints[code] = gid;
          }
        }
      }
    }
  }

  let familyName = '';
  let styleName = '';
  const nameTable = tableMap.get('name');
  if (nameTable) {
    const recCount = view.getUint16(nameTable.offset + 2, false);
    const storageOff = nameTable.offset + view.getUint16(nameTable.offset + 4, false);
    for (let i = 0; i < recCount; i++) {
      const rOff = nameTable.offset + 6 + i * 12;
      const plat = view.getUint16(rOff, false);
      const nameId = view.getUint16(rOff + 6, false);
      const strLen = view.getUint16(rOff + 8, false);
      const strOff = view.getUint16(rOff + 10, false);
      if (plat === 3) {
        if (nameId === 1) familyName = readUtf16Be(bytes, storageOff + strOff, strLen);
        if (nameId === 2) styleName = readUtf16Be(bytes, storageOff + strOff, strLen);
      }
    }
  }

  let kerningPairCount = 0;
  const kern = tableMap.get('kern');
  if (kern && kern.length >= 18) {
    kerningPairCount = view.getUint16(kern.offset + 10, false);
  }

  return {
    format,
    tables,
    allTableChecksumsValid,
    globalChecksumValid,
    numGlyphs,
    unitsPerEm,
    cmapCodePoints,
    familyName,
    styleName,
    kerningPairCount,
  };
}
