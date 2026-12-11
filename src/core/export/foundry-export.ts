import type { TypefaceDNA } from '../types/dna.ts';
import type { Contour, PathPoint, Vec2 } from '../types/geometry.ts';
import type { Anchor, FontProject, Glyph, GlyphCategory, KernPair } from '../types/glyph.ts';
import { computeContoursBounds, contourToSvgPath, distanceVec2 } from '../math/bezier.ts';
import { normalizeGlyphContours } from '../math/winding.ts';
import { createFontProject, createGlyph } from '../model/project.ts';
import { extractDnaFromSeedGlyphs } from '../import/dna-extractor.ts';
import { LATIN_DERIVATION_MAP } from '../rules/derivation.ts';
import { inspectSfntBinary } from './sfnt-reader.ts';
import {
  BinaryWriter,
  toPostScriptName,
  type FontExportOptions,
} from './sfnt-writer.ts';
import { compileProjectToTtf } from './ttf-compiler.ts';

export interface WoffExportResult {
  format: 'woff';
  bytes: Uint8Array;
  glyphCount: number;
  kerningPairCount: number;
  fileName: string;
  compressed: boolean;
}

interface RawSfntTableEntry {
  tag: string;
  checksum: number;
  offset: number;
  length: number;
}

interface TrueTypeDecodedPoint {
  x: number;
  y: number;
  onCurve: boolean;
}

const WOFF_SIGNATURE = 0x774f4646; // 'wOFF'
const TARGET_IMPORT_UPM = 1000;
const SEED_GLYPH_NAMES = new Set(['H', 'O', 'n', 'o', 'a']);
const VOWEL_BASES = new Set(['A', 'E', 'I', 'O', 'U', 'a', 'e', 'i', 'o', 'u']);
const CEDILLA_BASES = new Set(['C', 'c']);
const COMBINING_UNICODE_TO_NAME: Record<number, string> = {
  0x0300: 'gravecomb',
  0x0301: 'acutecomb',
  0x0302: 'circumflexcomb',
  0x0303: 'tildecomb',
  0x0327: 'cedillacomb',
  0x0131: 'dotlessi',
};

function pad4Length(length: number): number {
  const rem = length % 4;
  return rem === 0 ? length : length + (4 - rem);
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
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i + 1 < end; i += 2) {
    const code = (bytes[i] << 8) | bytes[i + 1];
    out += String.fromCharCode(code);
  }
  return out;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function parseVersionNumbers(version?: string): { major: number; minor: number } {
  if (!version) return { major: 1, minor: 0 };
  const match = /(\d+)(?:\.(\d+))?/.exec(version);
  if (!match) return { major: 1, minor: 0 };
  const major = Math.max(0, Math.min(65535, Number.parseInt(match[1], 10) || 1));
  const minor = Math.max(0, Math.min(65535, Number.parseInt(match[2] ?? '0', 10) || 0));
  return { major, minor };
}

function parseSfntTableDirectory(bytes: Uint8Array): {
  sfntVersion: number;
  tables: RawSfntTableEntry[];
  tableMap: Map<string, RawSfntTableEntry>;
} {
  if (bytes.length < 12) {
    throw new Error('Binário SFNT inválido: cabeçalho incompleto.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sfntVersion = view.getUint32(0, false);
  const numTables = view.getUint16(4, false);
  if (bytes.length < 12 + numTables * 16) {
    throw new Error('Binário SFNT inválido: diretório de tabelas truncado.');
  }

  const tables: RawSfntTableEntry[] = [];
  const tableMap = new Map<string, RawSfntTableEntry>();
  for (let i = 0; i < numTables; i++) {
    const recOff = 12 + i * 16;
    const entry: RawSfntTableEntry = {
      tag: readTag(view, recOff),
      checksum: view.getUint32(recOff + 4, false),
      offset: view.getUint32(recOff + 8, false),
      length: view.getUint32(recOff + 12, false),
    };
    tables.push(entry);
    tableMap.set(entry.tag, entry);
  }
  return { sfntVersion, tables, tableMap };
}

async function compressZlibDeflate(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') {
    return null;
  }
  try {
    const cs = new CompressionStream('deflate');
    const writer = cs.writable.getWriter();
    const copyBuffer = new ArrayBuffer(data.byteLength);
    const copy = new Uint8Array(copyBuffer);
    copy.set(data);
    const writeDone = writer.write(copy).then(() => writer.close());

    const reader = cs.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writeDone;

    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  } catch {
    return null;
  }
}

/**
 * Compila o projeto para **WOFF 1.0 (`.woff`)** pronto para web (`@font-face`),
 * empacotando as tabelas SFNT TrueType com compressão zlib/deflate por tabela via `CompressionStream`.
 */
export async function compileProjectToWoff(
  project: FontProject,
  options: FontExportOptions = {}
): Promise<WoffExportResult> {
  const ttf = compileProjectToTtf(project, options);
  const { sfntVersion, tables } = parseSfntTableDirectory(ttf.bytes);
  const numTables = tables.length;

  interface PreparedWoffTable {
    tag: string;
    origChecksum: number;
    origLength: number;
    compLength: number;
    payload: Uint8Array;
    offset: number;
  }

  let totalSfntSize = 12 + numTables * 16;
  let anyCompressed = false;
  const prepared: PreparedWoffTable[] = [];

  for (const entry of tables) {
    const origData = ttf.bytes.subarray(entry.offset, entry.offset + entry.length);
    totalSfntSize += pad4Length(origData.length);

    const compressed = await compressZlibDeflate(origData);
    const useCompressed = compressed !== null && compressed.length < origData.length;
    if (useCompressed) {
      anyCompressed = true;
    }

    const payload = useCompressed ? compressed : origData;
    prepared.push({
      tag: entry.tag,
      origChecksum: entry.checksum,
      origLength: origData.length,
      compLength: payload.length,
      payload,
      offset: 0,
    });
  }

  const headerAndDirSize = 44 + numTables * 20;
  let runningOffset = headerAndDirSize;
  for (const table of prepared) {
    table.offset = runningOffset;
    runningOffset += pad4Length(table.compLength);
  }

  const totalWoffLength = runningOffset;
  const { major, minor } = parseVersionNumbers(project.metadata.version);

  const w = new BinaryWriter(totalWoffLength);
  // WOFF 1.0 Header (44 bytes)
  w.writeUint32(WOFF_SIGNATURE);
  w.writeUint32(sfntVersion);
  w.writeUint32(totalWoffLength);
  w.writeUint16(numTables);
  w.writeUint16(0); // reserved
  w.writeUint32(totalSfntSize);
  w.writeUint16(major);
  w.writeUint16(minor);
  w.writeUint32(0); // metaOffset
  w.writeUint32(0); // metaLength
  w.writeUint32(0); // metaOrigLength
  w.writeUint32(0); // privOffset
  w.writeUint32(0); // privLength

  // TableDirectoryEntry (20 bytes cada)
  for (const table of prepared) {
    w.writeTag(table.tag);
    w.writeUint32(table.offset);
    w.writeUint32(table.compLength);
    w.writeUint32(table.origLength);
    w.writeUint32(table.origChecksum);
  }

  // Payloads alinhados em 4 bytes
  for (const table of prepared) {
    w.writeBytes(table.payload);
    w.pad4();
  }

  return {
    format: 'woff',
    bytes: w.toUint8Array(),
    glyphCount: ttf.glyphCount,
    kerningPairCount: ttf.kerningPairCount,
    fileName: ttf.fileName.replace(/\.ttf$/i, '.woff'),
    compressed: anyCompressed,
  };
}

function escapeCssSingleQuote(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Gera um bloco CSS `@font-face` pronto para publicação web referenciando `.woff`, `.ttf` e `.otf`.
 */
export function generateFontFaceCss(
  project: FontProject,
  files?: { woff?: string; ttf?: string; otf?: string }
): string {
  const baseName = toPostScriptName(project.metadata);
  const hasExplicit = Boolean(files && (files.woff || files.ttf || files.otf));
  const woffFile = hasExplicit ? files?.woff : `${baseName}.woff`;
  const ttfFile = hasExplicit ? files?.ttf : `${baseName}.ttf`;
  const otfFile = hasExplicit ? files?.otf : `${baseName}.otf`;

  const sources: string[] = [];
  if (woffFile) {
    sources.push(`url('${escapeCssSingleQuote(woffFile)}') format('woff')`);
  }
  if (ttfFile) {
    sources.push(`url('${escapeCssSingleQuote(ttfFile)}') format('truetype')`);
  }
  if (otfFile) {
    sources.push(`url('${escapeCssSingleQuote(otfFile)}') format('opentype')`);
  }

  const styleLower = project.metadata.styleName.toLowerCase();
  const inferredWeight =
    styleLower.includes('bold') || project.dna.stroke.stemWidth >= 120 ? 700 : 400;
  const rawWeight = project.metadata.weightClass;
  const fontWeight =
    rawWeight !== undefined && Number.isFinite(rawWeight)
      ? Math.max(100, Math.min(900, Math.round(rawWeight)))
      : inferredWeight;

  const fontStyle =
    Math.abs(project.dna.style.italicAngle) > 0.5 || styleLower.includes('italic')
      ? 'italic'
      : 'normal';

  const familyName = escapeCssSingleQuote(project.metadata.familyName || 'CustomFont');

  return [
    '@font-face {',
    `  font-family: '${familyName}';`,
    `  src:\n    ${sources.join(',\n    ')};`,
    `  font-weight: ${fontWeight};`,
    `  font-style: ${fontStyle};`,
    '  font-display: swap;',
    '}',
  ].join('\n');
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Exporta um único glifo como documento SVG limpo e autocontido em coordenadas Y-down,
 * com linhas guias tipográficas opcionais (`ascender`, `capHeight`, `xHeight`, `baseline`, `descender`).
 */
export function exportGlyphSvg(
  glyph: Glyph,
  dna: TypefaceDNA,
  options: { fill?: string; showGuides?: boolean } = {}
): string {
  const fill = options.fill ?? '#111827';
  const showGuides = options.showGuides ?? false;
  const { metrics } = dna;

  const bounds = computeContoursBounds(glyph.contours);
  const padX = 80;
  const padY = 60;

  const minX = Math.min(0, bounds ? Math.floor(bounds.minX) : 0) - padX;
  const maxX =
    Math.max(glyph.metrics.advanceWidth, bounds ? Math.ceil(bounds.maxX) : 600) + padX;
  const topY =
    Math.max(metrics.ascender, metrics.capHeight, bounds ? Math.ceil(bounds.maxY) : metrics.ascender) +
    padY;
  const bottomY =
    Math.min(metrics.descender, bounds ? Math.floor(bounds.minY) : metrics.descender) - padY;

  const width = Math.max(100, Math.round(maxX - minX));
  const height = Math.max(100, Math.round(topY - bottomY));

  const guideElements: string[] = [];
  if (showGuides) {
    const hZones: Array<{ label: string; yUnits: number; color: string }> = [
      { label: 'ascender', yUnits: metrics.ascender, color: '#cbd5e1' },
      { label: 'capHeight', yUnits: metrics.capHeight, color: '#94a3b8' },
      { label: 'xHeight', yUnits: metrics.xHeight, color: '#60a5fa' },
      { label: 'baseline', yUnits: metrics.baseline, color: '#f87171' },
      { label: 'descender', yUnits: metrics.descender, color: '#cbd5e1' },
    ];
    guideElements.push('  <g data-layer="guides" fill="none" stroke-width="1.5">');
    for (const z of hZones) {
      const ySvg = Number((topY - z.yUnits).toFixed(2));
      guideElements.push(
        `    <line data-guide="${z.label}" x1="${minX}" y1="${ySvg}" x2="${maxX}" y2="${ySvg}" stroke="${z.color}" stroke-dasharray="8 6" />`
      );
    }
    guideElements.push(
      `    <line data-guide="origin" x1="0" y1="0" x2="0" y2="${height}" stroke="#cbd5e1" stroke-dasharray="6 6" />`,
      `    <line data-guide="advanceWidth" x1="${glyph.metrics.advanceWidth}" y1="0" x2="${glyph.metrics.advanceWidth}" y2="${height}" stroke="#94a3b8" stroke-dasharray="6 6" />`,
      '  </g>'
    );
  }

  const dParts = glyph.contours
    .map((contour) => contourToSvgPath(contour, { flipY: true, baselineY: topY, precision: 2 }))
    .filter((d) => d.length > 0);

  const pathElement =
    dParts.length > 0
      ? `  <path data-glyph="${escapeXmlAttr(glyph.name)}" d="${dParts.join(' ')}" fill="${escapeXmlAttr(fill)}" fill-rule="nonzero" />`
      : '';

  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${minX} 0 ${width} ${height}">`,
    ...guideElements,
  ];
  if (pathElement) {
    lines.push(pathElement);
  }
  lines.push('</svg>');
  return lines.join('\n');
}

function readNameTableStrings(
  bytes: Uint8Array,
  view: DataView,
  nameTable: RawSfntTableEntry | undefined
): Map<number, string> {
  const result = new Map<number, string>();
  if (!nameTable || nameTable.length < 6) return result;

  const recCount = view.getUint16(nameTable.offset + 2, false);
  const storageOff = nameTable.offset + view.getUint16(nameTable.offset + 4, false);
  const winStrings = new Map<number, string>();
  const macStrings = new Map<number, string>();

  for (let i = 0; i < recCount; i++) {
    const rOff = nameTable.offset + 6 + i * 12;
    if (rOff + 12 > nameTable.offset + nameTable.length) break;
    const plat = view.getUint16(rOff, false);
    const nameId = view.getUint16(rOff + 6, false);
    const strLen = view.getUint16(rOff + 8, false);
    const strOff = view.getUint16(rOff + 10, false);
    if (storageOff + strOff + strLen > bytes.length) continue;

    if (plat === 3 && !winStrings.has(nameId)) {
      winStrings.set(nameId, readUtf16Be(bytes, storageOff + strOff, strLen));
    } else if (plat === 1 && !macStrings.has(nameId)) {
      macStrings.set(nameId, readAscii(bytes, storageOff + strOff, strLen));
    }
  }

  for (const [id, text] of macStrings) result.set(id, text);
  for (const [id, text] of winStrings) result.set(id, text);
  return result;
}

function decodeCmapFormat4(
  view: DataView,
  cmapTable: RawSfntTableEntry | undefined,
  fallbackMap: Record<number, number>
): Map<number, number> {
  const map = new Map<number, number>();
  if (!cmapTable || cmapTable.length < 4) {
    for (const [code, gid] of Object.entries(fallbackMap)) {
      map.set(Number(code), gid);
    }
    return map;
  }

  const subCount = view.getUint16(cmapTable.offset + 2, false);
  let chosenOffset = -1;
  for (let i = 0; i < subCount; i++) {
    const rOff = cmapTable.offset + 4 + i * 8;
    if (rOff + 8 > cmapTable.offset + cmapTable.length) break;
    const plat = view.getUint16(rOff, false);
    const enc = view.getUint16(rOff + 2, false);
    const subRel = view.getUint32(rOff + 4, false);
    if (plat === 3 && enc === 1) {
      chosenOffset = cmapTable.offset + subRel;
      break;
    }
    if (plat === 0 && (enc === 3 || enc === 4) && chosenOffset < 0) {
      chosenOffset = cmapTable.offset + subRel;
    }
  }

  if (chosenOffset >= 0 && chosenOffset + 14 <= cmapTable.offset + cmapTable.length) {
    const format = view.getUint16(chosenOffset, false);
    if (format === 4) {
      const segCount = view.getUint16(chosenOffset + 6, false) / 2;
      const endCountOff = chosenOffset + 14;
      const startCountOff = endCountOff + segCount * 2 + 2;
      const idDeltaOff = startCountOff + segCount * 2;
      const idRangeOff = idDeltaOff + segCount * 2;
      const tableEnd = cmapTable.offset + cmapTable.length;

      for (let s = 0; s < segCount; s++) {
        if (idRangeOff + s * 2 + 2 > tableEnd) break;
        const endCode = view.getUint16(endCountOff + s * 2, false);
        const startCode = view.getUint16(startCountOff + s * 2, false);
        const idDelta = view.getInt16(idDeltaOff + s * 2, false);
        const rangeOffset = view.getUint16(idRangeOff + s * 2, false);
        if (startCode === 0xffff && endCode === 0xffff) continue;

        for (let code = startCode; code <= endCode; code++) {
          let gid = 0;
          if (rangeOffset === 0) {
            gid = (code + idDelta) & 0xffff;
          } else {
            const rangeOffAddr = idRangeOff + s * 2;
            const glyphIndexAddr = rangeOffAddr + rangeOffset + (code - startCode) * 2;
            if (glyphIndexAddr + 2 <= tableEnd) {
              const rawGid = view.getUint16(glyphIndexAddr, false);
              if (rawGid !== 0) {
                gid = (rawGid + idDelta) & 0xffff;
              }
            }
          }
          if (gid > 0 && !map.has(code)) {
            map.set(code, gid);
          }
        }
      }
    }
  }

  if (map.size === 0) {
    for (const [code, gid] of Object.entries(fallbackMap)) {
      map.set(Number(code), gid);
    }
  }

  return map;
}

function elevateQuadraticToCubicHandles(
  p0: Vec2,
  q: Vec2,
  p2: Vec2
): { c1: Vec2; c2: Vec2 } {
  return {
    c1: {
      x: p0.x + (2 / 3) * (q.x - p0.x),
      y: p0.y + (2 / 3) * (q.y - p0.y),
    },
    c2: {
      x: p2.x + (2 / 3) * (q.x - p2.x),
      y: p2.y + (2 / 3) * (q.y - p2.y),
    },
  };
}

function isOppositeCollinear(anchor: Vec2, hIn: Vec2, hOut: Vec2): boolean {
  const vx1 = hIn.x - anchor.x;
  const vy1 = hIn.y - anchor.y;
  const vx2 = hOut.x - anchor.x;
  const vy2 = hOut.y - anchor.y;
  const len1 = Math.hypot(vx1, vy1);
  const len2 = Math.hypot(vx2, vy2);
  if (len1 < 1e-4 || len2 < 1e-4) return false;
  const dot = (vx1 * vx2 + vy1 * vy2) / (len1 * len2);
  return dot < -0.985;
}

function trueTypeContourToCubicContour(
  rawPoints: readonly TrueTypeDecodedPoint[],
  contourId: string,
  scale: number
): Contour | null {
  if (rawPoints.length < 2) return null;

  const scaled: TrueTypeDecodedPoint[] = rawPoints.map((pt) => ({
    x: Number((pt.x * scale).toFixed(2)),
    y: Number((pt.y * scale).toFixed(2)),
    onCurve: pt.onCurve,
  }));

  const expanded: TrueTypeDecodedPoint[] = [];
  const firstOnIdx = scaled.findIndex((p) => p.onCurve);

  if (firstOnIdx < 0) {
    // Todos os pontos são off-curve: insere pontos médios implícitos on-curve entre cada par
    const n = scaled.length;
    for (let i = 0; i < n; i++) {
      const prev = scaled[(i + n - 1) % n];
      const curr = scaled[i];
      expanded.push({
        x: Number(((prev.x + curr.x) * 0.5).toFixed(2)),
        y: Number(((prev.y + curr.y) * 0.5).toFixed(2)),
        onCurve: true,
      });
      expanded.push(curr);
    }
  } else {
    const rotated = [
      ...scaled.slice(firstOnIdx),
      ...scaled.slice(0, firstOnIdx),
    ];
    for (let i = 0; i < rotated.length; i++) {
      const curr = rotated[i];
      const next = rotated[(i + 1) % rotated.length];
      expanded.push(curr);
      if (!curr.onCurve && !next.onCurve) {
        expanded.push({
          x: Number(((curr.x + next.x) * 0.5).toFixed(2)),
          y: Number(((curr.y + next.y) * 0.5).toFixed(2)),
          onCurve: true,
        });
      }
    }
  }

  // Coleta índices dos pontos on-curve em `expanded`
  const onCurveIndices: number[] = [];
  for (let i = 0; i < expanded.length; i++) {
    if (expanded[i].onCurve) {
      onCurveIndices.push(i);
    }
  }

  if (onCurveIndices.length < 3) {
    // Um contorno curvo válido pode ter 2 on-curve + 2 off-curve (ex.: elipse)
    if (onCurveIndices.length < 2 || expanded.length < 4) {
      return null;
    }
  }

  const pathPoints: PathPoint[] = onCurveIndices.map((idx, ptIdx) => ({
    id: `${contourId}-p${ptIdx + 1}`,
    anchor: { x: expanded[idx].x, y: expanded[idx].y },
    handleIn: null,
    handleOut: null,
    type: 'corner',
  }));

  const count = onCurveIndices.length;
  for (let k = 0; k < count; k++) {
    const startExpandedIdx = onCurveIndices[k];
    const nextNodeIdx = (k + 1) % count;
    const nextExpandedIdx = (startExpandedIdx + 1) % expanded.length;

    if (!expanded[nextExpandedIdx].onCurve) {
      const p0 = pathPoints[k].anchor;
      const q = expanded[nextExpandedIdx];
      const p2 = pathPoints[nextNodeIdx].anchor;
      const { c1, c2 } = elevateQuadraticToCubicHandles(p0, q, p2);
      pathPoints[k].handleOut = {
        x: Number(c1.x.toFixed(2)),
        y: Number(c1.y.toFixed(2)),
      };
      pathPoints[nextNodeIdx].handleIn = {
        x: Number(c2.x.toFixed(2)),
        y: Number(c2.y.toFixed(2)),
      };
    }
  }

  // Remove pontos consecutivos degenerados (distância zero sem alças)
  const cleaned: PathPoint[] = [];
  for (const pt of pathPoints) {
    const prev = cleaned[cleaned.length - 1];
    if (
      prev &&
      distanceVec2(prev.anchor, pt.anchor) < 1e-4 &&
      !prev.handleOut &&
      !pt.handleIn
    ) {
      prev.handleOut = pt.handleOut;
      continue;
    }
    cleaned.push(pt);
  }

  if (cleaned.length < 2) return null;

  for (const pt of cleaned) {
    if (pt.handleIn && pt.handleOut && isOppositeCollinear(pt.anchor, pt.handleIn, pt.handleOut)) {
      pt.type = 'smooth';
    }
  }

  return {
    id: contourId,
    closed: true,
    points: cleaned,
  };
}

function decodeSimpleGlyfRecord(
  view: DataView,
  recordOffset: number,
  recordEnd: number,
  glyphIdPrefix: string,
  scale: number
): { contours: Contour[]; isComposite: boolean } {
  if (recordEnd - recordOffset < 10) {
    return { contours: [], isComposite: false };
  }

  const numberOfContours = view.getInt16(recordOffset, false);
  if (numberOfContours < 0) {
    return { contours: [], isComposite: true };
  }
  if (numberOfContours === 0) {
    return { contours: [], isComposite: false };
  }

  let pos = recordOffset + 10;
  if (pos + numberOfContours * 2 + 2 > recordEnd) {
    return { contours: [], isComposite: false };
  }

  const endPtsOfContours: number[] = [];
  for (let c = 0; c < numberOfContours; c++) {
    endPtsOfContours.push(view.getUint16(pos, false));
    pos += 2;
  }

  const totalPoints = endPtsOfContours[endPtsOfContours.length - 1] + 1;
  const instructionLength = view.getUint16(pos, false);
  pos += 2 + instructionLength;
  if (pos > recordEnd) {
    return { contours: [], isComposite: false };
  }

  const flags: number[] = [];
  while (flags.length < totalPoints && pos < recordEnd) {
    const flag = view.getUint8(pos++);
    flags.push(flag);
    if ((flag & 0x08) !== 0 && pos < recordEnd) {
      const repeatCount = view.getUint8(pos++);
      for (let r = 0; r < repeatCount && flags.length < totalPoints; r++) {
        flags.push(flag);
      }
    }
  }

  if (flags.length < totalPoints) {
    return { contours: [], isComposite: false };
  }

  const xs = new Array<number>(totalPoints);
  let curX = 0;
  for (let i = 0; i < totalPoints; i++) {
    const flag = flags[i];
    if ((flag & 0x02) !== 0) {
      if (pos >= recordEnd) return { contours: [], isComposite: false };
      const delta = view.getUint8(pos++);
      curX += (flag & 0x10) !== 0 ? delta : -delta;
    } else if ((flag & 0x10) === 0) {
      if (pos + 2 > recordEnd) return { contours: [], isComposite: false };
      curX += view.getInt16(pos, false);
      pos += 2;
    }
    xs[i] = curX;
  }

  const ys = new Array<number>(totalPoints);
  let curY = 0;
  for (let i = 0; i < totalPoints; i++) {
    const flag = flags[i];
    if ((flag & 0x04) !== 0) {
      if (pos >= recordEnd) return { contours: [], isComposite: false };
      const delta = view.getUint8(pos++);
      curY += (flag & 0x20) !== 0 ? delta : -delta;
    } else if ((flag & 0x20) === 0) {
      if (pos + 2 > recordEnd) return { contours: [], isComposite: false };
      curY += view.getInt16(pos, false);
      pos += 2;
    }
    ys[i] = curY;
  }

  const contours: Contour[] = [];
  let startIdx = 0;
  for (let c = 0; c < numberOfContours; c++) {
    const endIdx = endPtsOfContours[c];
    const pts: TrueTypeDecodedPoint[] = [];
    for (let i = startIdx; i <= endIdx && i < totalPoints; i++) {
      pts.push({
        x: xs[i],
        y: ys[i],
        onCurve: (flags[i] & 0x01) !== 0,
      });
    }
    startIdx = endIdx + 1;

    const converted = trueTypeContourToCubicContour(pts, `${glyphIdPrefix}-c${c + 1}`, scale);
    if (converted) {
      contours.push(converted);
    }
  }

  return { contours: normalizeGlyphContours(contours), isComposite: false };
}

function resolveGlyphNameAndCategory(codePoint: number): {
  name: string;
  character: string | null;
  category: GlyphCategory;
} {
  if (codePoint === 32) {
    return { name: 'space', character: ' ', category: 'punctuation' };
  }
  const combName = COMBINING_UNICODE_TO_NAME[codePoint];
  if (combName) {
    return {
      name: combName,
      character: String.fromCodePoint(codePoint),
      category: combName === 'dotlessi' ? 'lowercase' : 'diacritic',
    };
  }
  const ch = String.fromCodePoint(codePoint);
  const rule = LATIN_DERIVATION_MAP[ch];
  if (rule) {
    return { name: rule.glyphName, character: rule.character, category: rule.category };
  }
  if (/^[A-Z]$/.test(ch)) return { name: ch, character: ch, category: 'uppercase' };
  if (/^[a-z]$/.test(ch)) return { name: ch, character: ch, category: 'lowercase' };
  if (/^[0-9]$/.test(ch)) return { name: ch, character: ch, category: 'numeral' };
  if (/^[.,!?;:'"()\-–—/\\[\]{}@#$%&*+=<>~^`_|]$/.test(ch)) {
    return { name: ch, character: ch, category: 'punctuation' };
  }
  return { name: ch, character: ch, category: 'symbol' };
}

function decodeKernFormat0(
  view: DataView,
  kernTable: RawSfntTableEntry | undefined,
  gidToName: Map<number, string>,
  scale: number
): KernPair[] {
  if (!kernTable || kernTable.length < 4) return [];

  const nTables = view.getUint16(kernTable.offset + 2, false);
  const tableEnd = kernTable.offset + kernTable.length;
  let pos = kernTable.offset + 4;
  const pairMap = new Map<string, KernPair>();

  for (let t = 0; t < nTables; t++) {
    if (pos + 6 > tableEnd) break;
    const subLength = view.getUint16(pos + 2, false);
    const coverage = view.getUint16(pos + 4, false);
    const format = (coverage >>> 8) & 0xff;
    const isHorizontal = (coverage & 0x01) !== 0;

    if (format === 0 && isHorizontal && pos + 14 <= tableEnd) {
      const nPairs = view.getUint16(pos + 6, false);
      let pairPos = pos + 14;
      for (let p = 0; p < nPairs && pairPos + 6 <= tableEnd; p++) {
        const leftGid = view.getUint16(pairPos, false);
        const rightGid = view.getUint16(pairPos + 2, false);
        const rawVal = view.getInt16(pairPos + 4, false);
        pairPos += 6;

        const leftName = gidToName.get(leftGid);
        const rightName = gidToName.get(rightGid);
        const scaledVal = Math.round(rawVal * scale);
        if (leftName && rightName && scaledVal !== 0) {
          pairMap.set(`${leftName}\u0000${rightName}`, {
            left: leftName,
            right: rightName,
            value: scaledVal,
          });
        }
      }
    }

    if (subLength === 0) break;
    pos += subLength;
  }

  return Array.from(pairMap.values()).sort((a, b) =>
    a.left !== b.left ? a.left.localeCompare(b.left) : a.right.localeCompare(b.right)
  );
}

/**
 * Importa uma fonte binária `.ttf` (com decodificação completa de contornos `glyf`/`loca`,
 * elevação quadrática->cúbica exata, `cmap`, `hmtx` e `kern`) ou metadados de `.otf`
 * diretamente para um `FontProject` editável no estúdio.
 */
export function importSfntFontToProject(
  bytes: Uint8Array,
  options: { familyNameOverride?: string } = {}
): { project: FontProject; importedGlyphCount: number; warnings: string[] } {
  const inspection = inspectSfntBinary(bytes);
  const { tableMap } = parseSfntTableDirectory(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const warnings: string[] = [];

  const names = readNameTableStrings(bytes, view, tableMap.get('name'));
  const familyName =
    options.familyNameOverride?.trim() ||
    names.get(1)?.trim() ||
    inspection.familyName ||
    'Imported Font';
  const styleName = names.get(2)?.trim() || inspection.styleName || 'Regular';
  const rawVersion = names.get(5)?.trim();
  const cleanVersion = rawVersion ? rawVersion.replace(/^Version\s+/i, '').trim() : '1.0.0';
  const designer = names.get(9)?.trim();
  const copyright = names.get(0)?.trim();
  const license = names.get(13)?.trim();

  const head = tableMap.get('head');
  const hhea = tableMap.get('hhea');
  const maxp = tableMap.get('maxp');
  const os2 = tableMap.get('OS/2');
  const post = tableMap.get('post');
  const hmtx = tableMap.get('hmtx');
  const loca = tableMap.get('loca');
  const glyf = tableMap.get('glyf');

  const sourceUpm =
    head && head.length >= 20 ? view.getUint16(head.offset + 18, false) || 1000 : inspection.unitsPerEm || 1000;
  const indexToLocFormat = head && head.length >= 52 ? view.getInt16(head.offset + 50, false) : 1;
  const scale = sourceUpm > 0 ? TARGET_IMPORT_UPM / sourceUpm : 1;

  const hheaAscender = hhea && hhea.length >= 8 ? view.getInt16(hhea.offset + 4, false) : Math.round(800 / scale);
  const hheaDescender = hhea && hhea.length >= 8 ? view.getInt16(hhea.offset + 6, false) : Math.round(-200 / scale);
  const numberOfHMetrics = hhea && hhea.length >= 36 ? view.getUint16(hhea.offset + 34, false) : 0;
  const numGlyphs = maxp && maxp.length >= 6 ? view.getUint16(maxp.offset + 4, false) : inspection.numGlyphs;

  let weightClass: number | undefined;
  let os2XHeight: number | undefined;
  let os2CapHeight: number | undefined;
  if (os2 && os2.length >= 6) {
    const os2Version = view.getUint16(os2.offset, false);
    const rawW = view.getUint16(os2.offset + 4, false);
    if (rawW >= 100 && rawW <= 900) {
      weightClass = rawW;
    }
    if (os2Version >= 2 && os2.length >= 90) {
      const xh = view.getInt16(os2.offset + 86, false);
      const ch = view.getInt16(os2.offset + 88, false);
      if (xh > 0) os2XHeight = Math.round(xh * scale);
      if (ch > 0) os2CapHeight = Math.round(ch * scale);
    }
  }

  let italicAngle = 0;
  if (post && post.length >= 8) {
    const postAngle = view.getInt32(post.offset + 4, false) / 65536;
    if (Number.isFinite(postAngle) && Math.abs(postAngle) > 0.05) {
      // Convenção OpenType: ângulo negativo para itálico inclinado à direita
      italicAngle = Number((-postAngle).toFixed(2));
    }
  }

  const project = createFontProject({
    familyName,
    styleName,
    preset: 'geometric-sans',
    ...(designer ? { designer } : {}),
  });
  project.metadata.version = cleanVersion || '1.0.0';
  if (copyright) project.metadata.copyright = copyright;
  if (license) project.metadata.license = license;
  if (weightClass !== undefined) project.metadata.weightClass = weightClass;

  project.dna.metrics.unitsPerEm = TARGET_IMPORT_UPM;
  project.dna.metrics.ascender = Math.round(hheaAscender * scale) || 800;
  project.dna.metrics.descender = Math.round(hheaDescender * scale) || -200;
  project.dna.metrics.baseline = 0;
  if (os2CapHeight) project.dna.metrics.capHeight = os2CapHeight;
  if (os2XHeight) project.dna.metrics.xHeight = os2XHeight;
  project.dna.style.italicAngle = italicAngle;

  // Caso .OTF (CFF sem tabelas TrueType glyf/loca)
  if (!glyf || !loca || inspection.format === 'otf') {
    warnings.push(
      'Fonte OpenType CFF (.otf) detectada: metadados e métricas foram importados, mas a edição completa de nós exige contornos TrueType (.ttf). Exporte ou carregue um arquivo .ttf para editar diretamente os contornos.'
    );
    return {
      project,
      importedGlyphCount: 0,
      warnings,
    };
  }

  // Lê tabela hmtx (advanceWidth e lsb por GID)
  const advanceByGid = new Array<number>(numGlyphs).fill(Math.round(500 * scale));
  const lsbByGid = new Array<number>(numGlyphs).fill(0);
  if (hmtx && numberOfHMetrics > 0) {
    let lastAdvance = Math.round(500 * scale);
    for (let gid = 0; gid < numGlyphs; gid++) {
      if (gid < numberOfHMetrics) {
        const off = hmtx.offset + gid * 4;
        if (off + 4 <= hmtx.offset + hmtx.length) {
          lastAdvance = Math.round(view.getUint16(off, false) * scale);
          advanceByGid[gid] = lastAdvance;
          lsbByGid[gid] = Math.round(view.getInt16(off + 2, false) * scale);
        }
      } else {
        advanceByGid[gid] = lastAdvance;
        const lsbOff = hmtx.offset + numberOfHMetrics * 4 + (gid - numberOfHMetrics) * 2;
        if (lsbOff + 2 <= hmtx.offset + hmtx.length) {
          lsbByGid[gid] = Math.round(view.getInt16(lsbOff, false) * scale);
        }
      }
    }
  }

  // Lê offsets da tabela loca
  const locaOffsets = new Array<number>(numGlyphs + 1).fill(0);
  for (let gid = 0; gid <= numGlyphs; gid++) {
    if (indexToLocFormat === 0) {
      const off = loca.offset + gid * 2;
      if (off + 2 <= loca.offset + loca.length) {
        locaOffsets[gid] = view.getUint16(off, false) * 2;
      }
    } else {
      const off = loca.offset + gid * 4;
      if (off + 4 <= loca.offset + loca.length) {
        locaOffsets[gid] = view.getUint32(off, false);
      }
    }
  }

  const codePointToGid = decodeCmapFormat4(view, tableMap.get('cmap'), inspection.cmapCodePoints);
  const gidToName = new Map<number, string>();
  const glyphs: Record<string, Glyph> = {};
  let importedGlyphCount = 0;
  let skippedCompositeCount = 0;

  const sortedCodePoints = Array.from(codePointToGid.entries()).sort((a, b) => a[0] - b[0]);

  for (const [codePoint, gid] of sortedCodePoints) {
    if (gid <= 0 || gid >= numGlyphs) continue;
    const { name, character, category } = resolveGlyphNameAndCategory(codePoint);
    if (glyphs[name]) continue;

    const startRel = locaOffsets[gid];
    const endRel = locaOffsets[gid + 1];
    let contours: Contour[] = [];

    if (endRel > startRel && glyf.offset + endRel <= bytes.length) {
      const decoded = decodeSimpleGlyfRecord(
        view,
        glyf.offset + startRel,
        glyf.offset + endRel,
        `imp-${gid}`,
        scale
      );
      if (decoded.isComposite) {
        skippedCompositeCount++;
        continue;
      }
      contours = decoded.contours;
    }

    const advanceWidth = Math.max(0, advanceByGid[gid] ?? 500);
    const bounds = computeContoursBounds(contours);
    const leftSidebearing = bounds ? Math.round(bounds.minX) : lsbByGid[gid] ?? 0;
    const rightSidebearing = bounds ? Math.round(advanceWidth - bounds.maxX) : 0;

    const anchors: Anchor[] = [];
    if (bounds) {
      if (VOWEL_BASES.has(name)) {
        anchors.push({
          name: 'top',
          x: Math.round((bounds.minX + bounds.maxX) * 0.5),
          y: Math.round(bounds.maxY + 45),
        });
      }
      if (CEDILLA_BASES.has(name)) {
        anchors.push({
          name: 'bottom',
          x: Math.round((bounds.minX + bounds.maxX) * 0.5),
          y: Math.round(bounds.minY),
        });
      }
    }

    glyphs[name] = createGlyph({
      name,
      unicode: codePoint,
      character,
      category,
      editMode: 'outline',
      isSeed: SEED_GLYPH_NAMES.has(name),
      contours,
      anchors,
      metrics: {
        advanceWidth,
        leftSidebearing,
        rightSidebearing,
      },
    });
    gidToName.set(gid, name);
    importedGlyphCount++;
  }

  if (skippedCompositeCount > 0) {
    warnings.push(
      `${skippedCompositeCount} glifo(s) composto(s) na tabela glyf foram ignorados na importação direta.`
    );
  }

  project.glyphs = glyphs;
  project.kerning = decodeKernFormat0(view, tableMap.get('kern'), gidToName, scale);

  // Calibra DNA paramétrico a partir das sementes importadas (ou primeiros glifos com contorno)
  const seedGlyphs = Object.values(glyphs).filter((g) => g.isSeed && g.contours.length > 0);
  const calibrationPool =
    seedGlyphs.length > 0
      ? seedGlyphs
      : Object.values(glyphs)
          .filter((g) => g.contours.length > 0)
          .slice(0, 8);

  if (calibrationPool.length > 0) {
    const preservedAscender = project.dna.metrics.ascender;
    const preservedDescender = project.dna.metrics.descender;
    const preservedItalic = project.dna.style.italicAngle;
    const { dna: extracted } = extractDnaFromSeedGlyphs(calibrationPool, project.dna);
    extracted.metrics.unitsPerEm = TARGET_IMPORT_UPM;
    extracted.metrics.ascender = Math.max(preservedAscender, extracted.metrics.capHeight + 40);
    extracted.metrics.descender = preservedDescender;
    extracted.style.italicAngle = preservedItalic;
    project.dna = extracted;
  }

  return {
    project,
    importedGlyphCount,
    warnings,
  };
}
