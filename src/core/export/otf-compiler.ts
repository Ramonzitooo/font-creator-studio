import type { Contour, Vec2 } from '../types/geometry.ts';
import type { FontProject } from '../types/glyph.ts';
import { lerpVec2 } from '../math/bezier.ts';
import { reverseContour } from '../math/winding.ts';
import { applyAutoKerning } from './auto-kerning.ts';
import {
  BinaryWriter,
  assembleSfnt,
  buildCmapTable,
  buildHeadTable,
  buildHheaTable,
  buildHmtxTable,
  buildKernTable,
  buildNameTable,
  buildOs2Table,
  computeGlobalFontBounds,
  prepareExportGlyphs,
  toOpenTypeItalicAngle,
  toPostScriptName,
  type FontExportOptions,
  type FontExportResult,
  type PreparedExportGlyph,
} from './sfnt-writer.ts';

function encodeCffDictInt(value: number): number[] {
  const n = Math.round(value);
  if (n >= -107 && n <= 107) {
    return [n + 139];
  }
  if (n >= 108 && n <= 1131) {
    const v = n - 108;
    return [(v >> 8) + 247, v & 0xff];
  }
  if (n >= -1131 && n <= -108) {
    const v = -n - 108;
    return [(v >> 8) + 251, v & 0xff];
  }
  return encodeCffDictInt32Fixed(n);
}

function encodeCffDictInt32Fixed(value: number): number[] {
  const n = Math.round(value) | 0;
  return [29, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

/**
 * Codifica inteiro em Type 2 CharString (NUNCA usa operador 29 que é inválido fora de DICTs).
 */
function encodeType2Int(value: number): number[] {
  const n = Math.round(value);
  if (n >= -107 && n <= 107) {
    return [n + 139];
  }
  if (n >= 108 && n <= 1131) {
    const v = n - 108;
    return [(v >> 8) + 247, v & 0xff];
  }
  if (n >= -1131 && n <= -108) {
    const v = -n - 108;
    return [(v >> 8) + 251, v & 0xff];
  }
  const clamped = Math.max(-32768, Math.min(32767, n));
  return [28, (clamped >> 8) & 0xff, clamped & 0xff];
}

function roundVec(v: Vec2): Vec2 {
  return { x: Math.round(v.x), y: Math.round(v.y) };
}

function encodeType2CharString(
  advanceWidth: number,
  contours: readonly Contour[]
): Uint8Array {
  const out: number[] = [];
  const pushInts = (...nums: number[]): void => {
    for (const num of nums) {
      out.push(...encodeType2Int(num));
    }
  };

  pushInts(Math.round(advanceWidth));

  let curX = 0;
  let curY = 0;

  for (const contour of contours) {
    if (!contour.closed || contour.points.length < 3) continue;

    // CFF exige orientação invertida em relação ao TrueType (CCW externo, CW interno)
    const cffContour = reverseContour(contour);
    const pts = cffContour.points;
    const p0 = roundVec(pts[0].anchor);

    pushInts(p0.x - curX, p0.y - curY);
    out.push(21); // rmoveto
    curX = p0.x;
    curY = p0.y;

    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const end = roundVec(b.anchor);

      if (!a.handleOut && !b.handleIn) {
        const dx = end.x - curX;
        const dy = end.y - curY;
        if (dx !== 0 || dy !== 0) {
          pushInts(dx, dy);
          out.push(5); // rlineto
          curX = end.x;
          curY = end.y;
        }
      } else {
        const c1 = roundVec(a.handleOut ?? lerpVec2(a.anchor, b.anchor, 1 / 3));
        const c2 = roundVec(b.handleIn ?? lerpVec2(a.anchor, b.anchor, 2 / 3));
        const dx1 = c1.x - curX;
        const dy1 = c1.y - curY;
        const dx2 = c2.x - c1.x;
        const dy2 = c2.y - c1.y;
        const dx3 = end.x - c2.x;
        const dy3 = end.y - c2.y;
        pushInts(dx1, dy1, dx2, dy2, dx3, dy3);
        out.push(8); // rrcurveto
        curX = end.x;
        curY = end.y;
      }
    }
  }

  out.push(14); // endchar
  return new Uint8Array(out);
}

function encodeCffIndex(items: ReadonlyArray<Uint8Array>): Uint8Array {
  if (items.length === 0) {
    return new Uint8Array([0, 0]);
  }

  const totalLen = items.reduce((acc, item) => acc + item.length, 0);
  const maxOffset = totalLen + 1;
  const offSize = maxOffset <= 0xff ? 1 : maxOffset <= 0xffff ? 2 : maxOffset <= 0xffffff ? 3 : 4;

  const w = new BinaryWriter(3 + (items.length + 1) * offSize + totalLen);
  w.writeUint16(items.length);
  w.writeUint8(offSize);

  const writeOffset = (val: number): void => {
    for (let b = offSize - 1; b >= 0; b--) {
      w.writeUint8((val >>> (b * 8)) & 0xff);
    }
  };

  let offset = 1;
  writeOffset(offset);
  for (const item of items) {
    offset += item.length;
    writeOffset(offset);
  }
  for (const item of items) {
    w.writeBytes(item);
  }
  return w.toUint8Array();
}

function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    bytes[i] = c < 128 ? c : 0x3f;
  }
  return bytes;
}

function toSafeCffGlyphName(glyph: PreparedExportGlyph): string {
  if (glyph.name === '.notdef' || glyph.name === 'space') {
    return glyph.name;
  }
  if (/^[A-Za-z0-9._-]+$/.test(glyph.name)) {
    return glyph.name;
  }
  if (glyph.unicode !== null && glyph.unicode >= 0) {
    return `uni${glyph.unicode.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return `glyph${glyph.gid}`;
}

function buildCffTable(
  project: FontProject,
  glyphs: readonly PreparedExportGlyph[],
  bounds: { xMin: number; yMin: number; xMax: number; yMax: number }
): Uint8Array {
  const psName = toPostScriptName(project.metadata);
  const stringPool: string[] = [];
  const sidByText = new Map<string, number>([
    ['.notdef', 0],
    ['space', 1],
  ]);

  const internString = (text: string): number => {
    const existing = sidByText.get(text);
    if (existing !== undefined) return existing;
    const sid = 391 + stringPool.length;
    stringPool.push(text);
    sidByText.set(text, sid);
    return sid;
  };

  const versionSid = internString(project.metadata.version || '1.0');
  const noticeSid = internString(
    project.metadata.designer
      ? `Copyright ${project.metadata.designer}`
      : 'Font Creator Studio'
  );
  const fullNameSid = internString(
    `${project.metadata.familyName} ${project.metadata.styleName}`.trim()
  );
  const familySid = internString(project.metadata.familyName || 'CustomFont');
  const weightSid = internString(project.metadata.styleName || 'Regular');

  // Formato 0 de Charset para GID 1..N-1 (.notdef GID 0 é implícito)
  const charsetWriter = new BinaryWriter(1 + Math.max(0, glyphs.length - 1) * 2);
  charsetWriter.writeUint8(0);
  for (let i = 1; i < glyphs.length; i++) {
    const sid = internString(toSafeCffGlyphName(glyphs[i]));
    charsetWriter.writeUint16(sid);
  }
  const charsetBytes = charsetWriter.toUint8Array();

  const charStringItems = glyphs.map((g) => encodeType2CharString(g.advanceWidth, g.contours));
  const charStringsIndex = encodeCffIndex(charStringItems);

  const privateDictBytes = new Uint8Array([
    ...encodeCffDictInt(0), 20, // defaultWidthX = 0
    ...encodeCffDictInt(0), 21, // nominalWidthX = 0
  ]);

  const header = new Uint8Array([1, 0, 4, 4]);
  const nameIndex = encodeCffIndex([asciiBytes(psName)]);
  const stringIndex = encodeCffIndex(stringPool.map(asciiBytes));
  const globalSubrIndex = encodeCffIndex([]);

  const buildTopDict = (
    charsetOffset: number,
    charStringsOffset: number,
    privateSize: number,
    privateOffset: number
  ): Uint8Array => {
    const bytes: number[] = [
      ...encodeCffDictInt(versionSid), 12, 0,
      ...encodeCffDictInt(noticeSid), 12, 1,
      ...encodeCffDictInt(fullNameSid), 12, 2,
      ...encodeCffDictInt(familySid), 12, 3,
      ...encodeCffDictInt(weightSid), 12, 4,
      ...encodeCffDictInt32Fixed(bounds.xMin),
      ...encodeCffDictInt32Fixed(bounds.yMin),
      ...encodeCffDictInt32Fixed(bounds.xMax),
      ...encodeCffDictInt32Fixed(bounds.yMax),
      5, // FontBBox
      ...encodeCffDictInt32Fixed(charsetOffset), 15, // charset
      ...encodeCffDictInt32Fixed(charStringsOffset), 17, // CharStrings
      ...encodeCffDictInt32Fixed(privateSize),
      ...encodeCffDictInt32Fixed(privateOffset),
      18, // Private
    ];
    return new Uint8Array(bytes);
  };

  // Offsets de tamanho fixo (5 bytes `29 <int32>`) garantem mesmo tamanho entre medição e gravação final
  const dummyTopDictIndex = encodeCffIndex([buildTopDict(0, 0, 0, 0)]);
  const charsetOffset =
    header.length +
    nameIndex.length +
    dummyTopDictIndex.length +
    stringIndex.length +
    globalSubrIndex.length;
  const charStringsOffset = charsetOffset + charsetBytes.length;
  const privateOffset = charStringsOffset + charStringsIndex.length;

  const finalTopDictIndex = encodeCffIndex([
    buildTopDict(charsetOffset, charStringsOffset, privateDictBytes.length, privateOffset),
  ]);

  const w = new BinaryWriter(privateOffset + privateDictBytes.length);
  w.writeBytes(header);
  w.writeBytes(nameIndex);
  w.writeBytes(finalTopDictIndex);
  w.writeBytes(stringIndex);
  w.writeBytes(globalSubrIndex);
  w.writeBytes(charsetBytes);
  w.writeBytes(charStringsIndex);
  w.writeBytes(privateDictBytes);
  return w.toUint8Array();
}

function buildMaxpV05Table(numGlyphs: number): Uint8Array {
  const w = new BinaryWriter(6);
  w.writeUint32(0x00005000); // version 0.5 para CFF
  w.writeUint16(numGlyphs);
  return w.toUint8Array();
}

function buildPostV3Table(project: FontProject): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeFixed16_16(3.0); // format 3.0 (nomes residem no CFF)
  w.writeFixed16_16(toOpenTypeItalicAngle(project.dna.style.italicAngle));
  w.writeInt16(-Math.round(project.dna.metrics.unitsPerEm * 0.1));
  w.writeInt16(Math.max(20, Math.round(project.dna.stroke.stemWidth * 0.55)));
  w.writeUint32(0);
  w.writeUint32(0);
  w.writeUint32(0);
  w.writeUint32(0);
  w.writeUint32(0);
  return w.toUint8Array();
}

/**
 * Compila um `FontProject` completo para arquivo binário **OpenType CFF (`.otf`)**
 * preservando curvas de Bézier cúbicas nativas no formato PostScript/Type 2.
 */
export function compileProjectToOtf(
  project: FontProject,
  options: FontExportOptions = {}
): FontExportResult {
  const workingProject =
    options.autoKerning ? applyAutoKerning(project) : project;
  const { glyphs, warnings } = prepareExportGlyphs(workingProject, options);
  const bounds = computeGlobalFontBounds(glyphs);

  const cffTable = buildCffTable(workingProject, glyphs, bounds);
  const tables: Array<{ tag: string; data: Uint8Array }> = [
    { tag: 'CFF ', data: cffTable },
    { tag: 'OS/2', data: buildOs2Table(workingProject, glyphs, bounds) },
    { tag: 'cmap', data: buildCmapTable(glyphs) },
    { tag: 'head', data: buildHeadTable(workingProject, bounds, 0) },
    { tag: 'hhea', data: buildHheaTable(workingProject, glyphs, bounds) },
    { tag: 'hmtx', data: buildHmtxTable(glyphs) },
    { tag: 'maxp', data: buildMaxpV05Table(glyphs.length) },
    { tag: 'name', data: buildNameTable(workingProject.metadata) },
    { tag: 'post', data: buildPostV3Table(workingProject) },
  ];

  const kern = buildKernTable(glyphs, workingProject.kerning);
  if (kern) {
    tables.push({ tag: 'kern', data: kern.data });
  }

  const bytes = assembleSfnt(0x4f54544f, tables); // 'OTTO'
  return {
    format: 'otf',
    bytes,
    glyphCount: glyphs.length,
    kerningPairCount: kern?.pairCount ?? 0,
    fileName: `${toPostScriptName(workingProject.metadata)}.otf`,
    warnings,
  };
}
