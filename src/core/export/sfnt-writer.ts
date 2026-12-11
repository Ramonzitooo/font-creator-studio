import type { Contour } from '../types/geometry.ts';
import type { FontProject, FontProjectMetadata, Glyph, KernPair } from '../types/glyph.ts';
import { computeContoursBounds } from '../math/bezier.ts';
import { removeOverlaps } from '../math/boolean-ops.ts';
import { snapContourToGrid } from '../math/path-cleanup.ts';
import { normalizeGlyphContours } from '../math/winding.ts';
import { createGlyph } from '../model/project.ts';

export interface FontExportOptions {
  /** Funde traços sobrepostos automaticamente antes de compilar os contornos (padrão true). */
  removeOverlaps?: boolean;
  /** Gera e embute tabela `kern` óptica automática quando `project.kerning` estiver vazio ou forçado (padrão false). */
  autoKerning?: boolean;
  /** Arredonda pontos de contorno para a grade inteira OpenType (padrão true). */
  snapToGrid?: boolean;
  /** Tolerância máxima (em unidades UPM) na conversão cúbica->quadrática do TTF (padrão 0.5). */
  curveTolerance?: number;
}

export interface FontExportResult {
  format: 'ttf' | 'otf';
  bytes: Uint8Array;
  glyphCount: number;
  kerningPairCount: number;
  fileName: string;
  warnings: string[];
}

export interface PreparedExportGlyph {
  gid: number;
  name: string;
  unicode: number | null;
  contours: Contour[];
  advanceWidth: number;
  lsb: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

const MAC_EPOCH_OFFSET_SECONDS = 2082844800n;

/** Escritor binário big-endian seguro para construção de tabelas SFNT e CFF. */
export class BinaryWriter {
  private buf: Uint8Array;
  private view: DataView;
  private pos = 0;

  constructor(initialCapacity = 1024) {
    this.buf = new Uint8Array(Math.max(64, initialCapacity));
    this.view = new DataView(this.buf.buffer);
  }

  get length(): number {
    return this.pos;
  }

  private ensure(extra: number): void {
    const needed = this.pos + extra;
    if (needed <= this.buf.length) return;
    let nextLen = this.buf.length;
    while (nextLen < needed) {
      nextLen *= 2;
    }
    const next = new Uint8Array(nextLen);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  writeUint8(value: number): void {
    this.ensure(1);
    this.view.setUint8(this.pos, value & 0xff);
    this.pos += 1;
  }

  writeInt8(value: number): void {
    this.ensure(1);
    this.view.setInt8(this.pos, value);
    this.pos += 1;
  }

  writeUint16(value: number): void {
    this.ensure(2);
    this.view.setUint16(this.pos, value & 0xffff, false);
    this.pos += 2;
  }

  writeInt16(value: number): void {
    this.ensure(2);
    this.view.setInt16(this.pos, Math.max(-32768, Math.min(32767, Math.round(value))), false);
    this.pos += 2;
  }

  writeUint32(value: number): void {
    this.ensure(4);
    this.view.setUint32(this.pos, value >>> 0, false);
    this.pos += 4;
  }

  writeInt32(value: number): void {
    this.ensure(4);
    this.view.setInt32(this.pos, value | 0, false);
    this.pos += 4;
  }

  writeFixed16_16(value: number): void {
    this.writeInt32(Math.round(value * 65536));
  }

  writeTag(tag: string): void {
    for (let i = 0; i < 4; i++) {
      this.writeUint8(i < tag.length ? tag.charCodeAt(i) & 0xff : 0x20);
    }
  }

  writeBytes(bytes: Uint8Array): void {
    this.ensure(bytes.length);
    this.buf.set(bytes, this.pos);
    this.pos += bytes.length;
  }

  writeLongDateTime(isoString?: string): void {
    const ms = isoString ? Date.parse(isoString) : Date.now();
    const unixSeconds = BigInt(Math.floor((Number.isFinite(ms) ? ms : Date.now()) / 1000));
    const macSeconds = unixSeconds + MAC_EPOCH_OFFSET_SECONDS;
    const hi = Number((macSeconds >> 32n) & 0xffffffffn);
    const lo = Number(macSeconds & 0xffffffffn);
    this.writeUint32(hi);
    this.writeUint32(lo);
  }

  writeUtf16Be(text: string): void {
    for (let i = 0; i < text.length; i++) {
      this.writeUint16(text.charCodeAt(i));
    }
  }

  writeAscii(text: string): void {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      this.writeUint8(code < 128 ? code : 0x3f);
    }
  }

  pad4(): void {
    const rem = this.pos % 4;
    if (rem === 0) return;
    const pad = 4 - rem;
    for (let i = 0; i < pad; i++) {
      this.writeUint8(0);
    }
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

/** Calcula checksum padrão SFNT de 32 bits big-endian (preenchendo final com zeros). */
export function computeTableChecksum(bytes: Uint8Array): number {
  let sum = 0;
  const fullWords = bytes.length - (bytes.length % 4);
  for (let i = 0; i < fullWords; i += 4) {
    const word =
      ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
    sum = (sum + word) >>> 0;
  }
  if (bytes.length > fullWords) {
    const b0 = bytes[fullWords] ?? 0;
    const b1 = bytes[fullWords + 1] ?? 0;
    const b2 = bytes[fullWords + 2] ?? 0;
    const tailWord = ((b0 << 24) | (b1 << 16) | (b2 << 8)) >>> 0;
    sum = (sum + tailWord) >>> 0;
  }
  return sum >>> 0;
}

function makeNotdefContours(project: FontProject): Contour[] {
  const cap = project.dna.metrics.capHeight;
  const stem = Math.max(24, Math.round(project.dna.stroke.stemWidth * 0.85));
  const width = Math.max(stem * 3, Math.round(cap * 0.6));
  const margin = Math.round(project.dna.spacing.baseSidebearing);

  const outer: Contour = {
    id: 'notdef-outer',
    closed: true,
    points: [
      { id: 'nd-o0', anchor: { x: margin, y: 0 }, handleIn: null, handleOut: null, type: 'corner' },
      { id: 'nd-o1', anchor: { x: margin, y: cap }, handleIn: null, handleOut: null, type: 'corner' },
      { id: 'nd-o2', anchor: { x: margin + width, y: cap }, handleIn: null, handleOut: null, type: 'corner' },
      { id: 'nd-o3', anchor: { x: margin + width, y: 0 }, handleIn: null, handleOut: null, type: 'corner' },
    ],
  };

  const inner: Contour = {
    id: 'notdef-inner',
    closed: true,
    points: [
      { id: 'nd-i0', anchor: { x: margin + stem, y: stem }, handleIn: null, handleOut: null, type: 'corner' },
      { id: 'nd-i1', anchor: { x: margin + width - stem, y: stem }, handleIn: null, handleOut: null, type: 'corner' },
      { id: 'nd-i2', anchor: { x: margin + width - stem, y: cap - stem }, handleIn: null, handleOut: null, type: 'corner' },
      { id: 'nd-i3', anchor: { x: margin + stem, y: cap - stem }, handleIn: null, handleOut: null, type: 'corner' },
    ],
  };

  return [outer, inner];
}

function prepareSingleContours(
  rawContours: readonly Contour[],
  doRemoveOverlaps: boolean,
  doSnap: boolean
): Contour[] {
  let contours = rawContours.filter((c) => c.closed && c.points.length >= 3);
  if (contours.length === 0) {
    return [];
  }

  if (doRemoveOverlaps && contours.length > 1) {
    contours = removeOverlaps(contours);
  } else {
    contours = normalizeGlyphContours(contours);
  }

  if (doSnap) {
    contours = contours.map((c) => snapContourToGrid(c, 1));
  }

  return normalizeGlyphContours(contours);
}

/** Prepara lista ordenada de glifos (com GID 0 = `.notdef` e U+0020 = `space`) pronta para compilação binária. */
export function prepareExportGlyphs(
  project: FontProject,
  options: FontExportOptions = {}
): { glyphs: PreparedExportGlyph[]; warnings: string[] } {
  const doRemoveOverlaps = options.removeOverlaps ?? true;
  const doSnap = options.snapToGrid ?? true;
  const warnings: string[] = [];

  const allSource = { ...project.glyphs };
  if (!allSource.space) {
    allSource.space = createGlyph({
      name: 'space',
      unicode: 32,
      character: ' ',
      category: 'punctuation',
      metrics: {
        advanceWidth: Math.round(project.dna.metrics.capHeight * 0.38),
        leftSidebearing: 0,
        rightSidebearing: 0,
      },
    });
  }

  const orderedEntries: Glyph[] = Object.values(allSource)
    .filter((g) => g.name !== '.notdef')
    .sort((a, b) => {
      const ua = a.unicode ?? Number.MAX_SAFE_INTEGER;
      const ub = b.unicode ?? Number.MAX_SAFE_INTEGER;
      if (ua !== ub) return ua - ub;
      return a.name.localeCompare(b.name);
    });

  const result: PreparedExportGlyph[] = [];

  const notdefContours = makeNotdefContours(project);
  const notdefBounds = computeContoursBounds(notdefContours)!;
  result.push({
    gid: 0,
    name: '.notdef',
    unicode: null,
    contours: notdefContours,
    advanceWidth: Math.round(notdefBounds.maxX + project.dna.spacing.baseSidebearing),
    lsb: Math.round(notdefBounds.minX),
    xMin: Math.round(notdefBounds.minX),
    yMin: Math.round(notdefBounds.minY),
    xMax: Math.round(notdefBounds.maxX),
    yMax: Math.round(notdefBounds.maxY),
  });

  for (const glyph of orderedEntries) {
    let contours = prepareSingleContours(glyph.contours, doRemoveOverlaps, doSnap);
    if (
      glyph.name !== 'space' &&
      !glyph.name.endsWith('comb') &&
      glyph.contours.length > 0 &&
      contours.length === 0
    ) {
      warnings.push(`Glifo "${glyph.name}" possuía contornos inválidos ou abertos na exportação.`);
      contours = [];
    }

    const bounds = computeContoursBounds(contours);
    const xMin = bounds ? Math.round(bounds.minX) : 0;
    const yMin = bounds ? Math.round(bounds.minY) : 0;
    const xMax = bounds ? Math.round(bounds.maxX) : 0;
    const yMax = bounds ? Math.round(bounds.maxY) : 0;
    const lsb = bounds ? xMin : 0;
    const advanceWidth = Math.max(0, Math.round(glyph.metrics.advanceWidth));

    result.push({
      gid: result.length,
      name: glyph.name,
      unicode: glyph.unicode,
      contours,
      advanceWidth,
      lsb,
      xMin,
      yMin,
      xMax,
      yMax,
    });
  }

  return { glyphs: result, warnings };
}

export interface GlobalFontBounds {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  advanceWidthMax: number;
  minLeftSideBearing: number;
  minRightSideBearing: number;
  xMaxExtent: number;
}

export function computeGlobalFontBounds(glyphs: readonly PreparedExportGlyph[]): GlobalFontBounds {
  let xMin = Infinity;
  let yMin = Infinity;
  let xMax = -Infinity;
  let yMax = -Infinity;
  let advanceWidthMax = 0;
  let minLsb = Infinity;
  let minRsb = Infinity;
  let xMaxExtent = -Infinity;
  let hasNonEmpty = false;

  for (const g of glyphs) {
    if (g.advanceWidth > advanceWidthMax) advanceWidthMax = g.advanceWidth;
    if (g.contours.length === 0) continue;

    hasNonEmpty = true;
    if (g.xMin < xMin) xMin = g.xMin;
    if (g.yMin < yMin) yMin = g.yMin;
    if (g.xMax > xMax) xMax = g.xMax;
    if (g.yMax > yMax) yMax = g.yMax;
    if (g.lsb < minLsb) minLsb = g.lsb;
    const rsb = g.advanceWidth - g.xMax;
    if (rsb < minRsb) minRsb = rsb;
    const extent = g.lsb + (g.xMax - g.xMin);
    if (extent > xMaxExtent) xMaxExtent = extent;
  }

  if (!hasNonEmpty) {
    return {
      xMin: 0,
      yMin: 0,
      xMax: 500,
      yMax: 700,
      advanceWidthMax: Math.max(500, advanceWidthMax),
      minLeftSideBearing: 0,
      minRightSideBearing: 0,
      xMaxExtent: 500,
    };
  }

  return {
    xMin,
    yMin,
    xMax,
    yMax,
    advanceWidthMax,
    minLeftSideBearing: minLsb,
    minRightSideBearing: minRsb,
    xMaxExtent,
  };
}

/** Converte o ângulo de inclinação positivo à direita do DNA para a convenção OpenType `post.italicAngle` (negativo à direita). */
export function toOpenTypeItalicAngle(italicAngle: number): number {
  if (!Number.isFinite(italicAngle) || Math.abs(italicAngle) < 1e-6) {
    return 0;
  }
  return -italicAngle;
}

export function buildHeadTable(
  project: FontProject,
  bounds: GlobalFontBounds,
  indexToLocFormat: 0 | 1
): Uint8Array {
  const styleLower = project.metadata.styleName.toLowerCase();
  const inferredWeight =
    styleLower.includes('bold') || project.dna.stroke.stemWidth >= 120 ? 700 : 400;
  const rawWeight = project.metadata.weightClass;
  const weightClass =
    rawWeight !== undefined && Number.isFinite(rawWeight)
      ? Math.max(100, Math.min(900, Math.round(rawWeight)))
      : inferredWeight;
  let macStyle = 0;
  if (weightClass >= 700) macStyle |= 0x0001; // Bold
  if (Math.abs(project.dna.style.italicAngle) > 0.5 || styleLower.includes('italic')) {
    macStyle |= 0x0002; // Italic
  }

  const w = new BinaryWriter(54);
  w.writeFixed16_16(1.0);
  w.writeFixed16_16(1.0);
  w.writeUint32(0); // checkSumAdjustment preenchido em assembleSfnt
  w.writeUint32(0x5f0f3cf5);
  w.writeUint16(0x000b);
  w.writeUint16(Math.round(project.dna.metrics.unitsPerEm));
  w.writeLongDateTime(project.metadata.createdAt);
  w.writeLongDateTime(project.metadata.updatedAt);
  w.writeInt16(bounds.xMin);
  w.writeInt16(bounds.yMin);
  w.writeInt16(bounds.xMax);
  w.writeInt16(bounds.yMax);
  w.writeUint16(macStyle);
  w.writeUint16(8); // lowestRecPPEM
  w.writeInt16(2); // fontDirectionHint
  w.writeInt16(indexToLocFormat);
  w.writeInt16(0); // glyphDataFormat
  return w.toUint8Array();
}

export function buildHheaTable(
  project: FontProject,
  glyphs: readonly PreparedExportGlyph[],
  bounds: GlobalFontBounds
): Uint8Array {
  const w = new BinaryWriter(36);
  w.writeFixed16_16(1.0);
  w.writeInt16(project.dna.metrics.ascender);
  w.writeInt16(project.dna.metrics.descender);
  w.writeInt16(0); // lineGap
  w.writeUint16(bounds.advanceWidthMax);
  w.writeInt16(bounds.minLeftSideBearing);
  w.writeInt16(bounds.minRightSideBearing);
  w.writeInt16(bounds.xMaxExtent);
  w.writeInt16(1); // caretSlopeRise
  w.writeInt16(0); // caretSlopeRun
  w.writeInt16(0); // caretOffset
  w.writeInt16(0);
  w.writeInt16(0);
  w.writeInt16(0);
  w.writeInt16(0);
  w.writeInt16(0); // metricDataFormat
  w.writeUint16(glyphs.length);
  return w.toUint8Array();
}

export function buildOs2Table(
  project: FontProject,
  glyphs: readonly PreparedExportGlyph[],
  bounds: GlobalFontBounds
): Uint8Array {
  const { metrics, stroke } = project.dna;
  const nonZeroAdvances = glyphs
    .filter((g) => g.gid > 0 && g.advanceWidth > 0)
    .map((g) => g.advanceWidth);
  const avgCharWidth =
    nonZeroAdvances.length > 0
      ? Math.round(nonZeroAdvances.reduce((a, b) => a + b, 0) / nonZeroAdvances.length)
      : Math.round(metrics.unitsPerEm * 0.5);

  const unicodes = glyphs
    .map((g) => g.unicode)
    .filter((u): u is number => u !== null && u > 0 && u <= 0xffff);
  const firstChar = unicodes.length > 0 ? Math.min(...unicodes) : 0x20;
  const lastChar = unicodes.length > 0 ? Math.max(...unicodes) : 0x20;

  const styleLower = project.metadata.styleName.toLowerCase();
  const inferredWeight = styleLower.includes('bold') || stroke.stemWidth >= 120 ? 700 : 400;
  const rawWeight = project.metadata.weightClass;
  const weightClass =
    rawWeight !== undefined && Number.isFinite(rawWeight)
      ? Math.max(100, Math.min(900, Math.round(rawWeight)))
      : inferredWeight;
  const isItalic =
    Math.abs(project.dna.style.italicAngle) > 0.5 || styleLower.includes('italic');
  const isBold = weightClass >= 700;
  let fsSelection = 0x0080; // USE_TYPO_METRICS (bit 7)
  if (isItalic) fsSelection |= 0x0001; // ITALIC (bit 0)
  if (isBold) fsSelection |= 0x0020; // BOLD (bit 5)
  if (!isItalic && !isBold) fsSelection |= 0x0040; // REGULAR (bit 6)
  const upm = metrics.unitsPerEm;

  const w = new BinaryWriter(96);
  w.writeUint16(4); // OS/2 version 4
  w.writeInt16(avgCharWidth);
  w.writeUint16(weightClass);
  w.writeUint16(5); // Medium width
  w.writeUint16(0); // fsType: installable
  w.writeInt16(Math.round(upm * 0.65)); // ySubscriptXSize
  w.writeInt16(Math.round(upm * 0.7)); // ySubscriptYSize
  w.writeInt16(0); // ySubscriptXOffset
  w.writeInt16(Math.round(upm * 0.14)); // ySubscriptYOffset
  w.writeInt16(Math.round(upm * 0.65)); // ySuperscriptXSize
  w.writeInt16(Math.round(upm * 0.7)); // ySuperscriptYSize
  w.writeInt16(0); // ySuperscriptXOffset
  w.writeInt16(Math.round(upm * 0.48)); // ySuperscriptYOffset
  w.writeInt16(Math.round(stroke.stemWidth * 0.7)); // yStrikeoutSize
  w.writeInt16(Math.round(metrics.xHeight * 0.55)); // yStrikeoutPosition
  w.writeInt16(0); // sFamilyClass

  // PANOSE (10 bytes)
  const panose = [2, 0, weightClass >= 700 ? 7 : 5, 3, 0, 0, 0, 0, 0, 0];
  for (const p of panose) w.writeUint8(p);

  w.writeUint32(0x00000003); // Basic Latin + Latin-1 Supplement
  w.writeUint32(0);
  w.writeUint32(0);
  w.writeUint32(0);

  w.writeTag('FNTC');
  w.writeUint16(fsSelection);
  w.writeUint16(firstChar);
  w.writeUint16(lastChar);
  w.writeInt16(metrics.ascender);
  w.writeInt16(metrics.descender);
  w.writeInt16(0); // sTypoLineGap
  w.writeUint16(Math.max(metrics.ascender, bounds.yMax));
  w.writeUint16(Math.max(Math.abs(metrics.descender), Math.max(0, -bounds.yMin)));
  w.writeUint32(0x00000001); // Latin 1 (Windows 1252)
  w.writeUint32(0);
  w.writeInt16(metrics.xHeight);
  w.writeInt16(metrics.capHeight);
  w.writeUint16(0);
  w.writeUint16(32); // space break char
  w.writeUint16(0);
  return w.toUint8Array();
}

export function buildHmtxTable(glyphs: readonly PreparedExportGlyph[]): Uint8Array {
  const w = new BinaryWriter(glyphs.length * 4);
  for (const g of glyphs) {
    w.writeUint16(g.advanceWidth);
    w.writeInt16(g.lsb);
  }
  return w.toUint8Array();
}

interface CmapSegment {
  startCode: number;
  endCode: number;
  idDelta: number;
}

/** Constrói tabela `cmap` BMP Formato 4 para Plataformas Unicode (0/3) e Windows (3/1). */
export function buildCmapTable(glyphs: readonly PreparedExportGlyph[]): Uint8Array {
  const mapped = glyphs
    .filter((g): g is PreparedExportGlyph & { unicode: number } =>
      g.unicode !== null && g.unicode >= 0 && g.unicode <= 0xfffe
    )
    .sort((a, b) => a.unicode - b.unicode);

  const segments: CmapSegment[] = [];
  for (const g of mapped) {
    const prev = segments[segments.length - 1];
    if (
      prev &&
      g.unicode === prev.endCode + 1 &&
      ((g.gid - g.unicode) & 0xffff) === prev.idDelta
    ) {
      prev.endCode = g.unicode;
    } else {
      segments.push({
        startCode: g.unicode,
        endCode: g.unicode,
        idDelta: (g.gid - g.unicode) & 0xffff,
      });
    }
  }
  segments.push({ startCode: 0xffff, endCode: 0xffff, idDelta: 1 });

  const segCount = segments.length;
  const segCountX2 = segCount * 2;
  const entrySelector = Math.floor(Math.log2(segCount));
  const searchRange = (1 << entrySelector) * 2;
  const rangeShift = segCountX2 - searchRange;

  const subtableWriter = new BinaryWriter(32 + segCount * 8);
  subtableWriter.writeUint16(4); // format 4
  const subtableLen = 16 + segCount * 8;
  subtableWriter.writeUint16(subtableLen);
  subtableWriter.writeUint16(0); // language
  subtableWriter.writeUint16(segCountX2);
  subtableWriter.writeUint16(searchRange);
  subtableWriter.writeUint16(entrySelector);
  subtableWriter.writeUint16(rangeShift);

  for (const seg of segments) subtableWriter.writeUint16(seg.endCode);
  subtableWriter.writeUint16(0); // reservedPad
  for (const seg of segments) subtableWriter.writeUint16(seg.startCode);
  for (const seg of segments) subtableWriter.writeUint16(seg.idDelta);
  for (let i = 0; i < segCount; i++) subtableWriter.writeUint16(0); // idRangeOffset

  const subtable = subtableWriter.toUint8Array();
  const w = new BinaryWriter(20 + subtable.length);
  w.writeUint16(0); // cmap version
  w.writeUint16(2); // numTables
  // Record 0: Unicode BMP (0, 3)
  w.writeUint16(0);
  w.writeUint16(3);
  w.writeUint32(20);
  // Record 1: Windows Unicode BMP (3, 1)
  w.writeUint16(3);
  w.writeUint16(1);
  w.writeUint32(20);
  w.writeBytes(subtable);
  return w.toUint8Array();
}

export function toPostScriptName(metadata: FontProjectMetadata): string {
  const clean = `${metadata.familyName}-${metadata.styleName}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9-]+/g, '');
  return (clean || 'CustomFont-Regular').slice(0, 63);
}

/** Constrói tabela `name` ordenada para macOS (Platform 1) e Windows UTF-16BE (Platform 3). */
export function buildNameTable(metadata: FontProjectMetadata): Uint8Array {
  const family = metadata.familyName || 'CustomFont';
  const style = metadata.styleName || 'Regular';
  const fullName = style === 'Regular' ? family : `${family} ${style}`;
  const psName = toPostScriptName(metadata);
  const copyright = metadata.copyright?.trim()
    ? metadata.copyright.trim()
    : metadata.designer
      ? `Copyright (c) ${new Date().getFullYear()} ${metadata.designer}.`
      : `Copyright (c) ${new Date().getFullYear()} Font Creator Studio.`;
  const versionStr = `Version ${metadata.version || '1.0'}`;
  const uniqueId = `${versionStr};FNTC;${psName}`;

  const strings: Array<[number, string]> = [
    [0, copyright],
    [1, family],
    [2, style],
    [3, uniqueId],
    [4, fullName],
    [5, versionStr],
    [6, psName],
  ];
  if (metadata.designer?.trim()) {
    strings.push([9, metadata.designer.trim()]);
  }
  if (metadata.license?.trim()) {
    strings.push([13, metadata.license.trim()]);
  }

  const stringWriter = new BinaryWriter(512);
  interface NameRecord {
    platformId: number;
    encodingId: number;
    languageId: number;
    nameId: number;
    length: number;
    offset: number;
  }
  const records: NameRecord[] = [];

  for (const [nameId, text] of strings) {
    const startMac = stringWriter.length;
    stringWriter.writeAscii(text);
    records.push({
      platformId: 1,
      encodingId: 0,
      languageId: 0,
      nameId,
      length: stringWriter.length - startMac,
      offset: startMac,
    });

    const startWin = stringWriter.length;
    stringWriter.writeUtf16Be(text);
    records.push({
      platformId: 3,
      encodingId: 1,
      languageId: 0x0409,
      nameId,
      length: stringWriter.length - startWin,
      offset: startWin,
    });
  }

  records.sort(
    (a, b) =>
      a.platformId - b.platformId ||
      a.encodingId - b.encodingId ||
      a.languageId - b.languageId ||
      a.nameId - b.nameId
  );

  const storageOffset = 6 + records.length * 12;
  const w = new BinaryWriter(storageOffset + stringWriter.length);
  w.writeUint16(0); // format 0
  w.writeUint16(records.length);
  w.writeUint16(storageOffset);

  for (const r of records) {
    w.writeUint16(r.platformId);
    w.writeUint16(r.encodingId);
    w.writeUint16(r.languageId);
    w.writeUint16(r.nameId);
    w.writeUint16(r.length);
    w.writeUint16(r.offset);
  }
  w.writeBytes(stringWriter.toUint8Array());
  return w.toUint8Array();
}

/** Constrói tabela `kern` Formato 0 ordenada para busca binária (ou `null` sem pares válidos). */
export function buildKernTable(
  glyphs: readonly PreparedExportGlyph[],
  kerning: readonly KernPair[]
): { data: Uint8Array; pairCount: number } | null {
  const gidByName = new Map<string, number>();
  for (const g of glyphs) {
    gidByName.set(g.name, g.gid);
  }

  const encoded: Array<{ leftGid: number; rightGid: number; value: number }> = [];
  const seen = new Set<number>();

  for (const k of kerning) {
    if (k.value === 0) continue;
    const leftGid = gidByName.get(k.left);
    const rightGid = gidByName.get(k.right);
    if (leftGid === undefined || rightGid === undefined) continue;
    const key = ((leftGid << 16) | rightGid) >>> 0;
    if (seen.has(key)) continue;
    seen.add(key);
    encoded.push({ leftGid, rightGid, value: Math.round(k.value) });
  }

  if (encoded.length === 0) {
    return null;
  }

  encoded.sort((a, b) => a.leftGid - b.leftGid || a.rightGid - b.rightGid);

  const nPairs = encoded.length;
  const maxPow2 = 1 << Math.floor(Math.log2(nPairs));
  const searchRange = maxPow2 * 6;
  const entrySelector = Math.floor(Math.log2(nPairs));
  const rangeShift = nPairs * 6 - searchRange;
  const subtableLength = 14 + nPairs * 6;

  const w = new BinaryWriter(4 + subtableLength);
  w.writeUint16(0); // kern table version 0
  w.writeUint16(1); // nTables

  w.writeUint16(0); // subtable version
  w.writeUint16(subtableLength);
  w.writeUint16(0x0001); // horizontal format 0

  w.writeUint16(nPairs);
  w.writeUint16(searchRange);
  w.writeUint16(entrySelector);
  w.writeUint16(rangeShift);

  for (const p of encoded) {
    w.writeUint16(p.leftGid);
    w.writeUint16(p.rightGid);
    w.writeInt16(p.value);
  }

  return { data: w.toUint8Array(), pairCount: nPairs };
}

/**
 * Monta o container SFNT completo ordenando tags alfabeticamente, alinhando tabelas em 4 bytes
 * e gravando `head.checkSumAdjustment` para validação rigorosa pelo sistema operacional.
 */
export function assembleSfnt(
  sfntVersion: number,
  tables: ReadonlyArray<{ tag: string; data: Uint8Array }>
): Uint8Array {
  const sorted = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const numTables = sorted.length;
  const entrySelector = Math.floor(Math.log2(numTables));
  const maxPow2 = 1 << entrySelector;
  const searchRange = maxPow2 * 16;
  const rangeShift = numTables * 16 - searchRange;

  const headerSize = 12 + numTables * 16;
  let runningOffset = headerSize;
  let headOffsetInFile = -1;

  interface DirectoryRecord {
    tag: string;
    checksum: number;
    offset: number;
    length: number;
    padded: Uint8Array;
  }
  const records: DirectoryRecord[] = [];

  for (const t of sorted) {
    const padLen = (4 - (t.data.length % 4)) % 4;
    const padded = new Uint8Array(t.data.length + padLen);
    padded.set(t.data);
    if (t.tag === 'head') {
      headOffsetInFile = runningOffset;
    }
    records.push({
      tag: t.tag,
      checksum: computeTableChecksum(t.data),
      offset: runningOffset,
      length: t.data.length,
      padded,
    });
    runningOffset += padded.length;
  }

  const w = new BinaryWriter(runningOffset);
  w.writeUint32(sfntVersion);
  w.writeUint16(numTables);
  w.writeUint16(searchRange);
  w.writeUint16(entrySelector);
  w.writeUint16(rangeShift);

  for (const r of records) {
    w.writeTag(r.tag);
    w.writeUint32(r.checksum);
    w.writeUint32(r.offset);
    w.writeUint32(r.length);
  }

  for (const r of records) {
    w.writeBytes(r.padded);
  }

  const bytes = w.toUint8Array();
  if (headOffsetInFile >= 0) {
    const wholeChecksum = computeTableChecksum(bytes);
    const adjustment = (0xb1b0afba - wholeChecksum) >>> 0;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint32(headOffsetInFile + 8, adjustment, false);
  }
  return bytes;
}
