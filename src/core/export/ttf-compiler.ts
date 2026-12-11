import type { FontProject } from '../types/glyph.ts';
import { applyAutoKerning } from './auto-kerning.ts';
import { contourToTrueTypePoints, type TrueTypePoint } from './curve-convert.ts';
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

const MAC_STANDARD_GLYPH_INDEX: Record<string, number> = {
  '.notdef': 0,
  '.null': 1,
  nonmarkingreturn: 2,
  space: 3,
  '!': 4,
  '"': 5,
  '#': 6,
  '$': 7,
  '%': 8,
  '&': 9,
  "'": 10,
  '(': 11,
  ')': 12,
  '*': 13,
  '+': 14,
  ',': 15,
  '-': 16,
  '.': 17,
  '/': 18,
  '0': 19, '1': 20, '2': 21, '3': 22, '4': 23,
  '5': 24, '6': 25, '7': 26, '8': 27, '9': 28,
  ':': 29,
  ';': 30,
  '<': 31,
  '=': 32,
  '>': 33,
  '?': 34,
  '@': 35,
  'A': 36, 'B': 37, 'C': 38, 'D': 39, 'E': 40, 'F': 41, 'G': 42, 'H': 43, 'I': 44,
  'J': 45, 'K': 46, 'L': 47, 'M': 48, 'N': 49, 'O': 50, 'P': 51, 'Q': 52, 'R': 53,
  'S': 54, 'T': 55, 'U': 56, 'V': 57, 'W': 58, 'X': 59, 'Y': 60, 'Z': 61,
  '[': 62, '\\': 63, ']': 64, '^': 65, _: 66, '`': 67,
  'a': 68, 'b': 69, 'c': 70, 'd': 71, 'e': 72, 'f': 73, 'g': 74, 'h': 75, 'i': 76,
  'j': 77, 'k': 78, 'l': 79, 'm': 80, 'n': 81, 'o': 82, 'p': 83, 'q': 84, 'r': 85,
  's': 86, 't': 87, 'u': 88, 'v': 89, 'w': 90, 'x': 91, 'y': 92, 'z': 93,
};

function toSafePostGlyphName(glyph: PreparedExportGlyph): string {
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

function encodeSimpleGlyphRecord(
  contoursPoints: TrueTypePoint[][]
): { bytes: Uint8Array; xMin: number; yMin: number; xMax: number; yMax: number; pointCount: number } {
  const flatPoints: TrueTypePoint[] = [];
  const endPtsOfContours: number[] = [];

  for (const pts of contoursPoints) {
    if (pts.length < 3) continue;
    for (const p of pts) {
      flatPoints.push(p);
    }
    endPtsOfContours.push(flatPoints.length - 1);
  }

  if (endPtsOfContours.length === 0 || flatPoints.length === 0) {
    return { bytes: new Uint8Array(0), xMin: 0, yMin: 0, xMax: 0, yMax: 0, pointCount: 0 };
  }

  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  for (const pt of flatPoints) {
    if (pt.x < xMin) xMin = pt.x;
    if (pt.y < yMin) yMin = pt.y;
    if (pt.x > xMax) xMax = pt.x;
    if (pt.y > yMax) yMax = pt.y;
  }

  const flags: number[] = [];
  const xBytes = new BinaryWriter(flatPoints.length * 2);
  const yBytes = new BinaryWriter(flatPoints.length * 2);

  let prevX = 0;
  let prevY = 0;

  for (const pt of flatPoints) {
    const dx = pt.x - prevX;
    const dy = pt.y - prevY;
    prevX = pt.x;
    prevY = pt.y;

    let flag = pt.onCurve ? 0x01 : 0x00;

    if (dx === 0) {
      flag |= 0x10; // X_IS_SAME
    } else if (dx >= -255 && dx <= 255) {
      flag |= 0x02; // X_SHORT_VECTOR
      if (dx > 0) flag |= 0x10; // POSITIVE_X_SHORT_VECTOR
      xBytes.writeUint8(Math.abs(dx));
    } else {
      xBytes.writeInt16(dx);
    }

    if (dy === 0) {
      flag |= 0x20; // Y_IS_SAME
    } else if (dy >= -255 && dy <= 255) {
      flag |= 0x04; // Y_SHORT_VECTOR
      if (dy > 0) flag |= 0x20; // POSITIVE_Y_SHORT_VECTOR
      yBytes.writeUint8(Math.abs(dy));
    } else {
      yBytes.writeInt16(dy);
    }

    flags.push(flag);
  }

  const w = new BinaryWriter(16 + endPtsOfContours.length * 2 + flags.length + xBytes.length + yBytes.length);
  w.writeInt16(endPtsOfContours.length);
  w.writeInt16(xMin);
  w.writeInt16(yMin);
  w.writeInt16(xMax);
  w.writeInt16(yMax);
  for (const ep of endPtsOfContours) {
    w.writeUint16(ep);
  }
  w.writeUint16(0); // instructionLength
  for (const f of flags) {
    w.writeUint8(f);
  }
  w.writeBytes(xBytes.toUint8Array());
  w.writeBytes(yBytes.toUint8Array());
  w.pad4();

  return {
    bytes: w.toUint8Array(),
    xMin,
    yMin,
    xMax,
    yMax,
    pointCount: flatPoints.length,
  };
}

function buildMaxpV1Table(
  numGlyphs: number,
  maxPoints: number,
  maxContours: number
): Uint8Array {
  const w = new BinaryWriter(32);
  w.writeFixed16_16(1.0); // version 1.0 (0x00010000)
  w.writeUint16(numGlyphs);
  w.writeUint16(maxPoints);
  w.writeUint16(maxContours);
  w.writeUint16(0); // maxCompositePoints
  w.writeUint16(0); // maxCompositeContours
  w.writeUint16(1); // maxZones
  w.writeUint16(0); // maxTwilightPoints
  w.writeUint16(0); // maxStorage
  w.writeUint16(0); // maxFunctionDefs
  w.writeUint16(0); // maxInstructionDefs
  w.writeUint16(0); // maxStackElements
  w.writeUint16(0); // maxSizeOfInstructions
  w.writeUint16(0); // maxComponentElements
  w.writeUint16(0); // maxComponentDepth
  return w.toUint8Array();
}

function buildPostV2Table(
  project: FontProject,
  glyphs: readonly PreparedExportGlyph[]
): Uint8Array {
  const customNames: string[] = [];
  const customIndexByName = new Map<string, number>();
  const glyphIndices: number[] = [];

  for (const g of glyphs) {
    const std = MAC_STANDARD_GLYPH_INDEX[g.name];
    if (std !== undefined) {
      glyphIndices.push(std);
    } else {
      const safeName = toSafePostGlyphName(g);
      let idx = customIndexByName.get(safeName);
      if (idx === undefined) {
        idx = 258 + customNames.length;
        customNames.push(safeName);
        customIndexByName.set(safeName, idx);
      }
      glyphIndices.push(idx);
    }
  }

  const w = new BinaryWriter(40 + glyphs.length * 2 + customNames.length * 16);
  w.writeFixed16_16(2.0); // format 2.0
  w.writeFixed16_16(toOpenTypeItalicAngle(project.dna.style.italicAngle));
  w.writeInt16(-Math.round(project.dna.metrics.unitsPerEm * 0.1));
  w.writeInt16(Math.max(20, Math.round(project.dna.stroke.stemWidth * 0.55)));
  w.writeUint32(0); // isFixedPitch
  w.writeUint32(0);
  w.writeUint32(0);
  w.writeUint32(0);
  w.writeUint32(0);
  w.writeUint16(glyphs.length);

  for (const idx of glyphIndices) {
    w.writeUint16(idx);
  }
  for (const name of customNames) {
    const truncated = name.slice(0, 255);
    w.writeUint8(truncated.length);
    w.writeAscii(truncated);
  }
  return w.toUint8Array();
}

/**
 * Compila um `FontProject` completo para arquivo binário **TrueType (`.ttf`)**
 * instalável no Windows, Linux e macOS, convertendo cúbicas em quadráticas nativas.
 */
export function compileProjectToTtf(
  project: FontProject,
  options: FontExportOptions = {}
): FontExportResult {
  const workingProject =
    options.autoKerning ? applyAutoKerning(project) : project;
  const curveTolerance = options.curveTolerance ?? 0.5;
  const { glyphs, warnings } = prepareExportGlyphs(workingProject, options);

  const glyfWriter = new BinaryWriter(glyphs.length * 256);
  const locaWriter = new BinaryWriter((glyphs.length + 1) * 4);
  let maxPoints = 0;
  let maxContours = 0;

  for (const g of glyphs) {
    locaWriter.writeUint32(glyfWriter.length);
    if (g.contours.length === 0) {
      g.xMin = 0;
      g.yMin = 0;
      g.xMax = 0;
      g.yMax = 0;
      g.lsb = 0;
      continue;
    }

    const ttContours = g.contours
      .map((c) => contourToTrueTypePoints(c, curveTolerance))
      .filter((pts) => pts.length >= 3);

    const encoded = encodeSimpleGlyphRecord(ttContours);
    if (encoded.bytes.length === 0) {
      g.contours = [];
      g.xMin = 0;
      g.yMin = 0;
      g.xMax = 0;
      g.yMax = 0;
      g.lsb = 0;
      continue;
    }

    glyfWriter.writeBytes(encoded.bytes);
    g.xMin = encoded.xMin;
    g.yMin = encoded.yMin;
    g.xMax = encoded.xMax;
    g.yMax = encoded.yMax;
    g.lsb = encoded.xMin;
    if (encoded.pointCount > maxPoints) maxPoints = encoded.pointCount;
    if (ttContours.length > maxContours) maxContours = ttContours.length;
  }
  locaWriter.writeUint32(glyfWriter.length);

  const bounds = computeGlobalFontBounds(glyphs);
  const tables: Array<{ tag: string; data: Uint8Array }> = [
    { tag: 'head', data: buildHeadTable(workingProject, bounds, 1) },
    { tag: 'hhea', data: buildHheaTable(workingProject, glyphs, bounds) },
    { tag: 'maxp', data: buildMaxpV1Table(glyphs.length, maxPoints, maxContours) },
    { tag: 'OS/2', data: buildOs2Table(workingProject, glyphs, bounds) },
    { tag: 'hmtx', data: buildHmtxTable(glyphs) },
    { tag: 'cmap', data: buildCmapTable(glyphs) },
    { tag: 'loca', data: locaWriter.toUint8Array() },
    { tag: 'glyf', data: glyfWriter.toUint8Array() },
    { tag: 'name', data: buildNameTable(workingProject.metadata) },
    { tag: 'post', data: buildPostV2Table(workingProject, glyphs) },
  ];

  const kern = buildKernTable(glyphs, workingProject.kerning);
  if (kern) {
    tables.push({ tag: 'kern', data: kern.data });
  }

  const bytes = assembleSfnt(0x00010000, tables);
  return {
    format: 'ttf',
    bytes,
    glyphCount: glyphs.length,
    kerningPairCount: kern?.pairCount ?? 0,
    fileName: `${toPostScriptName(workingProject.metadata)}.ttf`,
    warnings,
  };
}
