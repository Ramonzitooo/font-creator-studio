import type { TypefaceDNA } from '../types/dna.ts';
import type { Contour, PathPoint, Vec2 } from '../types/geometry.ts';
import type { Glyph } from '../types/glyph.ts';
import { computeContoursBounds, distanceVec2 } from '../math/bezier.ts';
import { normalizeGlyphContours } from '../math/winding.ts';
import { createGlyph } from '../model/project.ts';
import { transformContour } from '../model/vector-ops.ts';
import { LATIN_DERIVATION_MAP } from '../rules/derivation.ts';
import { computeOvershoot, estimateOpticalSidebearings } from '../rules/optical.ts';

export interface SvgParseOptions {
  flipY?: boolean;
  viewBoxHeight?: number;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
  idPrefix?: string;
}

const TOKEN_REGEX = /[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;
const ASCENDER_LOWERCASE = new Set(['b', 'd', 'f', 'h', 'k', 'l', 't']);
const DESCENDER_LOWERCASE = new Set(['g', 'j', 'p', 'q', 'y']);
const VOWEL_BASES = new Set(['A', 'E', 'I', 'O', 'U', 'a', 'e', 'i', 'o', 'u']);
const CEDILLA_BASES = new Set(['C', 'c']);

function isCommandToken(token: string): boolean {
  return /^[a-zA-Z]$/.test(token);
}

function makeCorner(id: string, anchor: Vec2, handleIn: Vec2 | null = null): PathPoint {
  return {
    id,
    anchor: { ...anchor },
    handleIn: handleIn ? { ...handleIn } : null,
    handleOut: null,
    type: 'corner',
  };
}

function reflectPoint(point: Vec2, center: Vec2): Vec2 {
  return {
    x: 2 * center.x - point.x,
    y: 2 * center.y - point.y,
  };
}

function elevateQuadToCubic(p0: Vec2, q1: Vec2, p3: Vec2): { c1: Vec2; c2: Vec2 } {
  return {
    c1: {
      x: p0.x + (2 / 3) * (q1.x - p0.x),
      y: p0.y + (2 / 3) * (q1.y - p0.y),
    },
    c2: {
      x: p3.x + (2 / 3) * (q1.x - p3.x),
      y: p3.y + (2 / 3) * (q1.y - p3.y),
    },
  };
}

function transformParsedContour(contour: Contour, options: SvgParseOptions): Contour {
  const flipY = options.flipY ?? false;
  const viewBoxHeight = options.viewBoxHeight ?? 0;
  const scale = options.scale ?? 1;
  const offsetX = options.offsetX ?? 0;
  const offsetY = options.offsetY ?? 0;

  return transformContour(contour, {
    a: scale,
    b: 0,
    c: 0,
    d: flipY ? -scale : scale,
    tx: offsetX,
    ty: (flipY ? viewBoxHeight * scale : 0) + offsetY,
  });
}

/**
 * Converte uma string de atributo SVG `d` (`M/m`, `L/l`, `H/h`, `V/v`, `C/c`, `S/s`, `Q/q`, `T/t`, `Z/z`)
 * em uma lista de contornos vetoriais cúbicos.
 */
export function parseSvgPathToContours(d: string, options: SvgParseOptions = {}): Contour[] {
  const tokens = d.match(TOKEN_REGEX);
  if (!tokens || tokens.length === 0) {
    return [];
  }

  const idPrefix = options.idPrefix ?? 'svg';
  const contours: Contour[] = [];
  let current: Contour | null = null;
  let contourSeq = 0;
  let pointSeq = 0;

  let cursor: Vec2 = { x: 0, y: 0 };
  let subpathStart: Vec2 = { x: 0, y: 0 };
  let lastCommand = '';
  let lastCubicCtrl: Vec2 | null = null;
  let lastQuadCtrl: Vec2 | null = null;
  let index = 0;

  const nextNum = (): number | null => {
    if (index >= tokens.length || isCommandToken(tokens[index])) {
      return null;
    }
    const val = Number(tokens[index]);
    index++;
    return Number.isFinite(val) ? val : null;
  };

  const hasMoreNumbers = (): boolean =>
    index < tokens.length && !isCommandToken(tokens[index]);

  const flushCurrent = (): void => {
    if (!current || current.points.length === 0) return;

    if (current.closed && current.points.length >= 2) {
      const first = current.points[0];
      const last = current.points[current.points.length - 1];
      if (distanceVec2(first.anchor, last.anchor) <= 1e-4) {
        if (!first.handleIn && last.handleIn) {
          first.handleIn = { ...last.handleIn };
        }
        current.points.pop();
      }
    }

    contours.push(current);
    current = null;
  };

  const startSubpath = (pt: Vec2): void => {
    flushCurrent();
    contourSeq++;
    pointSeq = 0;
    current = {
      id: `${idPrefix}-c${contourSeq}`,
      closed: false,
      points: [makeCorner(`${idPrefix}-c${contourSeq}-p${++pointSeq}`, pt)],
    };
    cursor = { ...pt };
    subpathStart = { ...pt };
  };

  const appendSegment = (c1: Vec2 | null, c2: Vec2 | null, endPt: Vec2): void => {
    if (!current) {
      startSubpath(cursor);
    }
    const pts = current!.points;
    if (pts.length > 0 && c1) {
      pts[pts.length - 1].handleOut = { ...c1 };
    }
    pts.push(makeCorner(`${current!.id}-p${++pointSeq}`, endPt, c2));
    cursor = { ...endPt };
  };

  const closeCurrent = (): void => {
    if (current) {
      current.closed = true;
    }
  };

  while (index < tokens.length) {
    const token = tokens[index];
    if (!isCommandToken(token)) {
      index++;
      continue;
    }

    const cmd = token;
    index++;

    if (cmd === 'Z' || cmd === 'z') {
      closeCurrent();
      cursor = { ...subpathStart };
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      lastCommand = cmd;
      continue;
    }

    if (cmd === 'M' || cmd === 'm') {
      let firstPair = true;
      while (hasMoreNumbers()) {
        const x = nextNum();
        const y = nextNum();
        if (x === null || y === null) break;

        // Pela especificação SVG, um `m` inicial sem contorno ativo parte da origem absoluta.
        const useRelative = cmd === 'm' && !(firstPair && contours.length === 0 && current === null);
        const target: Vec2 = useRelative ? { x: cursor.x + x, y: cursor.y + y } : { x, y };

        if (firstPair) {
          startSubpath(target);
          firstPair = false;
        } else {
          appendSegment(null, null, target);
        }
      }
      lastCubicCtrl = null;
      lastQuadCtrl = null;
      lastCommand = cmd;
      continue;
    }

    const isRel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === 'L') {
      while (hasMoreNumbers()) {
        const x = nextNum();
        const y = nextNum();
        if (x === null || y === null) break;
        const target = isRel ? { x: cursor.x + x, y: cursor.y + y } : { x, y };
        appendSegment(null, null, target);
      }
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (upper === 'H') {
      while (hasMoreNumbers()) {
        const x = nextNum();
        if (x === null) break;
        const target = { x: isRel ? cursor.x + x : x, y: cursor.y };
        appendSegment(null, null, target);
      }
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (upper === 'V') {
      while (hasMoreNumbers()) {
        const y = nextNum();
        if (y === null) break;
        const target = { x: cursor.x, y: isRel ? cursor.y + y : y };
        appendSegment(null, null, target);
      }
      lastCubicCtrl = null;
      lastQuadCtrl = null;
    } else if (upper === 'C') {
      while (hasMoreNumbers()) {
        const x1 = nextNum();
        const y1 = nextNum();
        const x2 = nextNum();
        const y2 = nextNum();
        const x = nextNum();
        const y = nextNum();
        if (
          x1 === null ||
          y1 === null ||
          x2 === null ||
          y2 === null ||
          x === null ||
          y === null
        ) {
          break;
        }
        const c1 = isRel ? { x: cursor.x + x1, y: cursor.y + y1 } : { x: x1, y: y1 };
        const c2 = isRel ? { x: cursor.x + x2, y: cursor.y + y2 } : { x: x2, y: y2 };
        const endPt = isRel ? { x: cursor.x + x, y: cursor.y + y } : { x, y };
        appendSegment(c1, c2, endPt);
        lastCubicCtrl = c2;
      }
      lastQuadCtrl = null;
    } else if (upper === 'S') {
      while (hasMoreNumbers()) {
        const x2 = nextNum();
        const y2 = nextNum();
        const x = nextNum();
        const y = nextNum();
        if (x2 === null || y2 === null || x === null || y === null) break;

        const prevUpper = lastCommand.toUpperCase();
        const c1: Vec2 =
          (prevUpper === 'C' || prevUpper === 'S') && lastCubicCtrl
            ? reflectPoint(lastCubicCtrl, cursor)
            : { ...cursor };
        const c2 = isRel ? { x: cursor.x + x2, y: cursor.y + y2 } : { x: x2, y: y2 };
        const endPt = isRel ? { x: cursor.x + x, y: cursor.y + y } : { x, y };
        appendSegment(c1, c2, endPt);
        lastCubicCtrl = c2;
        lastCommand = cmd;
      }
      lastQuadCtrl = null;
    } else if (upper === 'Q') {
      while (hasMoreNumbers()) {
        const qx = nextNum();
        const qy = nextNum();
        const x = nextNum();
        const y = nextNum();
        if (qx === null || qy === null || x === null || y === null) break;

        const qCtrl = isRel ? { x: cursor.x + qx, y: cursor.y + qy } : { x: qx, y: qy };
        const endPt = isRel ? { x: cursor.x + x, y: cursor.y + y } : { x, y };
        const { c1, c2 } = elevateQuadToCubic(cursor, qCtrl, endPt);
        appendSegment(c1, c2, endPt);
        lastQuadCtrl = qCtrl;
      }
      lastCubicCtrl = null;
    } else if (upper === 'T') {
      while (hasMoreNumbers()) {
        const x = nextNum();
        const y = nextNum();
        if (x === null || y === null) break;

        const prevUpper = lastCommand.toUpperCase();
        const qCtrl: Vec2 =
          (prevUpper === 'Q' || prevUpper === 'T') && lastQuadCtrl
            ? reflectPoint(lastQuadCtrl, cursor)
            : { ...cursor };
        const endPt = isRel ? { x: cursor.x + x, y: cursor.y + y } : { x, y };
        const { c1, c2 } = elevateQuadToCubic(cursor, qCtrl, endPt);
        appendSegment(c1, c2, endPt);
        lastQuadCtrl = qCtrl;
        lastCommand = cmd;
      }
      lastCubicCtrl = null;
    }

    lastCommand = cmd;
  }

  flushCurrent();

  const needsTransform =
    Boolean(options.flipY) ||
    (options.scale !== undefined && options.scale !== 1) ||
    Boolean(options.offsetX) ||
    Boolean(options.offsetY);

  if (!needsTransform) {
    return contours;
  }
  return contours.map((c) => transformParsedContour(c, options));
}

/** Extrai todos os atributos `d` de elementos `<path>` e a altura do `viewBox` de um SVG. */
export function extractSvgPathStrings(svgMarkup: string): {
  paths: string[];
  viewBoxHeight: number;
} {
  const paths: string[] = [];
  const pathTagRegex = /<path\b[^>]*>/gi;
  let tagMatch: RegExpExecArray | null;

  while ((tagMatch = pathTagRegex.exec(svgMarkup)) !== null) {
    const tag = tagMatch[0];
    const dMatch = /\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const dVal = dMatch?.[1] ?? dMatch?.[2];
    if (dVal && dVal.trim().length > 0) {
      paths.push(dVal.trim());
    }
  }

  let viewBoxHeight = 1000;
  const vbMatch = /\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(svgMarkup);
  const vbRaw = vbMatch?.[1] ?? vbMatch?.[2];
  if (vbRaw) {
    const nums = vbRaw
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    if (nums.length === 4 && nums[3] > 0) {
      viewBoxHeight = nums[1] + nums[3];
    }
  } else {
    const hMatch = /\bheight\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(svgMarkup);
    const hRaw = hMatch?.[1] ?? hMatch?.[2];
    if (hRaw) {
      const hVal = Number.parseFloat(hRaw);
      if (Number.isFinite(hVal) && hVal > 0) {
        viewBoxHeight = hVal;
      }
    }
  }

  return { paths, viewBoxHeight };
}

export interface ImportSketchSvgOptions {
  glyphName: string;
  dna: TypefaceDNA;
  isSeed?: boolean;
  targetHeight?: number;
}

/**
 * Importa um SVG desenhado/rabiscado (com coordenadas Y-down) para um `Glyph` completo em Y-up,
 * ajustando escala, baseline/overshoot óptico, direção de winding e métricas horizontais.
 */
export function importSketchSvgAsGlyph(
  svgMarkup: string,
  options: ImportSketchSvgOptions
): Glyph {
  const { paths, viewBoxHeight } = extractSvgPathStrings(svgMarkup);
  if (paths.length === 0) {
    throw new Error(
      `Nenhum elemento <path d="..."> válido encontrado no SVG do glifo "${options.glyphName}".`
    );
  }

  const parsedContours = paths.flatMap((d, idx) =>
    parseSvgPathToContours(d, {
      flipY: true,
      viewBoxHeight,
      idPrefix: `${options.glyphName}-svg-${idx}`,
    })
  );

  const rawBounds = computeContoursBounds(parsedContours);
  if (!rawBounds || rawBounds.height <= 1e-6) {
    throw new Error(
      `Os caminhos do SVG do glifo "${options.glyphName}" não possuem geometria com altura válida.`
    );
  }

  const { dna, glyphName } = options;
  const rule = LATIN_DERIVATION_MAP[glyphName];
  const topOvershoot = rule ? computeOvershoot(dna, rule.topFeature) : 0;
  const bottomOvershoot = rule ? computeOvershoot(dna, rule.bottomFeature) : 0;

  let topZone = dna.metrics.xHeight;
  if (rule?.category === 'uppercase' || rule?.category === 'numeral') {
    topZone = dna.metrics.capHeight;
  } else if (ASCENDER_LOWERCASE.has(glyphName)) {
    topZone = dna.metrics.ascender;
  }

  const targetBottom = DESCENDER_LOWERCASE.has(glyphName)
    ? dna.metrics.descender - bottomOvershoot
    : dna.metrics.baseline - bottomOvershoot;
  const targetTop = topZone + topOvershoot;
  const targetHeight = options.targetHeight ?? Math.max(1, targetTop - targetBottom);

  const scale = targetHeight / rawBounds.height;
  const sidebearings = estimateOpticalSidebearings(
    dna,
    rule?.leftEdge ?? 'flat',
    rule?.rightEdge ?? 'flat'
  );

  const offsetX = sidebearings.left - rawBounds.minX * scale;
  const offsetY = targetBottom - rawBounds.minY * scale;

  const fitted = parsedContours.map((contour) =>
    transformContour(contour, {
      a: scale,
      b: 0,
      c: 0,
      d: scale,
      tx: offsetX,
      ty: offsetY,
    })
  );

  const normalized = normalizeGlyphContours(fitted);
  const finalBounds = computeContoursBounds(normalized)!;

  const anchors = [];
  if (VOWEL_BASES.has(glyphName)) {
    anchors.push({
      name: 'top',
      x: Math.round((finalBounds.minX + finalBounds.maxX) * 0.5),
      y: Math.round(finalBounds.maxY + 45),
    });
  }
  if (CEDILLA_BASES.has(glyphName)) {
    anchors.push({
      name: 'bottom',
      x: Math.round((finalBounds.minX + finalBounds.maxX) * 0.5),
      y: Math.round(finalBounds.minY),
    });
  }

  return createGlyph({
    name: glyphName,
    editMode: 'outline',
    isSeed: options.isSeed ?? true,
    contours: normalized,
    anchors,
    metrics: {
      leftSidebearing: sidebearings.left,
      rightSidebearing: sidebearings.right,
      advanceWidth: Math.round(finalBounds.maxX + sidebearings.right),
    },
  });
}
