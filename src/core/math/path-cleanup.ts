import type { Contour, PathPoint, Vec2 } from '../types/geometry.ts';
import type { Glyph } from '../types/glyph.ts';
import { contourToSegments, distanceVec2 } from './bezier.ts';
import { normalizeGlyphContours } from './winding.ts';
import { insertPointOnSegment } from '../model/vector-ops.ts';

const EPSILON = 1e-8;

function clonePoint(pt: PathPoint): PathPoint {
  return {
    id: pt.id,
    anchor: { ...pt.anchor },
    handleIn: pt.handleIn ? { ...pt.handleIn } : null,
    handleOut: pt.handleOut ? { ...pt.handleOut } : null,
    type: pt.type,
  };
}

function snapVec(pt: Vec2, gridSize: number): Vec2 {
  return {
    x: Math.round(pt.x / gridSize) * gridSize,
    y: Math.round(pt.y / gridSize) * gridSize,
  };
}

/** Arredonda âncoras e alças de um contorno para a grade de unidades desejada (padrão 1 unidade). */
export function snapContourToGrid(contour: Contour, gridSize = 1): Contour {
  const step = Math.max(1e-4, gridSize);
  return {
    ...contour,
    points: contour.points.map((pt) => ({
      ...pt,
      anchor: snapVec(pt.anchor, step),
      handleIn: pt.handleIn ? snapVec(pt.handleIn, step) : null,
      handleOut: pt.handleOut ? snapVec(pt.handleOut, step) : null,
    })),
  };
}

/**
 * Remove nós coincidentes consecutivos e vértices colineares redundantes em trechos retilíneos.
 */
export function removeRedundantPoints(contour: Contour, tolerance = 1e-2): Contour {
  if (contour.points.length <= 2) return contour;

  // Passo 1: remove nós duplicados consecutivos (mesma âncora dentro da tolerância)
  const deduped: PathPoint[] = [];
  for (const rawPt of contour.points) {
    const pt = clonePoint(rawPt);
    if (deduped.length === 0) {
      deduped.push(pt);
      continue;
    }
    const prev = deduped[deduped.length - 1];
    if (distanceVec2(prev.anchor, pt.anchor) <= tolerance) {
      prev.handleOut = pt.handleOut;
      prev.type = 'corner';
    } else {
      deduped.push(pt);
    }
  }

  if (
    contour.closed &&
    deduped.length >= 3 &&
    distanceVec2(deduped[0].anchor, deduped[deduped.length - 1].anchor) <= tolerance
  ) {
    const last = deduped.pop()!;
    if (!deduped[0].handleIn && last.handleIn) {
      deduped[0].handleIn = last.handleIn;
    }
  }

  if (deduped.length < 3) {
    return { ...contour, points: deduped };
  }

  // Passo 2: remove vértices intermediários colineares sem alças em segmentos retos
  let curr = deduped;
  let changed = true;

  while (changed && curr.length >= 3) {
    changed = false;
    const next: PathPoint[] = [];

    for (let i = 0; i < curr.length; i++) {
      const isEndpoint = !contour.closed && (i === 0 || i === curr.length - 1);
      if (isEndpoint) {
        next.push(curr[i]);
        continue;
      }

      const prev = next.length > 0 ? next[next.length - 1] : curr[curr.length - 1];
      const pt = curr[i];
      const after = curr[(i + 1) % curr.length];

      const isStraightSurrounding =
        pt.handleIn === null &&
        pt.handleOut === null &&
        prev.handleOut === null &&
        after.handleIn === null;

      if (!isStraightSurrounding) {
        next.push(pt);
        continue;
      }

      const vx = after.anchor.x - prev.anchor.x;
      const vy = after.anchor.y - prev.anchor.y;
      const len = Math.hypot(vx, vy);
      if (len <= EPSILON) {
        changed = true;
        continue;
      }

      const forwardDot =
        (pt.anchor.x - prev.anchor.x) * (after.anchor.x - pt.anchor.x) +
        (pt.anchor.y - prev.anchor.y) * (after.anchor.y - pt.anchor.y);
      const perpDist =
        Math.abs((pt.anchor.x - prev.anchor.x) * vy - (pt.anchor.y - prev.anchor.y) * vx) / len;

      if (forwardDot > 0 && perpDist <= tolerance) {
        changed = true;
        continue;
      }

      next.push(pt);
    }

    curr = next;
  }

  return {
    ...contour,
    points: curr,
  };
}

function solveQuadraticRoots(a: number, b: number, c: number): number[] {
  const roots: number[] = [];
  if (Math.abs(a) <= EPSILON) {
    if (Math.abs(b) > EPSILON) {
      const t = -c / b;
      if (t > 0.01 && t < 0.99) roots.push(t);
    }
    return roots;
  }

  const disc = b * b - 4 * a * c;
  if (disc < 0) return roots;
  const sqrtD = Math.sqrt(disc);
  const t1 = (-b + sqrtD) / (2 * a);
  const t2 = (-b - sqrtD) / (2 * a);
  if (t1 > 0.01 && t1 < 0.99) roots.push(t1);
  if (t2 > 0.01 && t2 < 0.99 && Math.abs(t2 - t1) > 1e-4) roots.push(t2);
  return roots;
}

function findAxisExtremaT(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = 3 * (-p0 + 3 * p1 - 3 * p2 + p3);
  const b = 6 * (p0 - 2 * p1 + p2);
  const c = 3 * (p1 - p0);
  return solveQuadraticRoots(a, b, c);
}

/**
 * Insere nós exatamente nos extremos horizontais/verticais (dx/dt = 0 ou dy/dt = 0) das curvas,
 * prática essencial em OpenType/CFF para hinting limpo e curvas fáceis de editar sem alterar a forma.
 */
export function addExtremumPoints(contour: Contour, tolerance = 1e-2): Contour {
  const segments = contourToSegments(contour);
  if (segments.length === 0) return contour;

  const splitsPerSegment: number[][] = segments.map((seg, segIdx) => {
    const ptA = contour.points[segIdx];
    const ptB = contour.points[(segIdx + 1) % contour.points.length];
    if (!ptA.handleOut && !ptB.handleIn) {
      return [];
    }

    const rawRoots = [
      ...findAxisExtremaT(seg.p0.x, seg.p1.x, seg.p2.x, seg.p3.x),
      ...findAxisExtremaT(seg.p0.y, seg.p1.y, seg.p2.y, seg.p3.y),
    ].sort((a, b) => a - b);

    const unique: number[] = [];
    for (const r of rawRoots) {
      if (unique.length === 0 || Math.abs(r - unique[unique.length - 1]) > Math.max(1e-3, tolerance * 0.1)) {
        unique.push(r);
      }
    }
    return unique;
  });

  let working = contour;
  let extCounter = 0;

  for (let segIdx = segments.length - 1; segIdx >= 0; segIdx--) {
    const rootsDesc = [...splitsPerSegment[segIdx]].sort((a, b) => b - a);
    let upperLimit = 1;

    for (const r of rootsDesc) {
      const localT = r / upperLimit;
      if (localT > 0.01 && localT < 0.99) {
        extCounter++;
        working = insertPointOnSegment(
          working,
          segIdx,
          localT,
          `${contour.id}-ext-${extCounter}`
        );
        upperLimit = r;
      }
    }
  }

  return working;
}

export interface CleanGlyphContoursOptions {
  snapGrid?: number;
  addExtrema?: boolean;
  removeRedundant?: boolean;
}

/** Executa limpeza completa nos contornos de um glifo (extremos, pontos redundantes e snap em grade). */
export function cleanGlyphContours(
  glyph: Glyph,
  options: CleanGlyphContoursOptions = {}
): Glyph {
  const doRemove = options.removeRedundant ?? true;
  const doExtrema = options.addExtrema ?? false;
  const snapGrid = options.snapGrid;

  const cleaned = glyph.contours.map((contour) => {
    let next = contour;
    if (doExtrema) {
      next = addExtremumPoints(next);
    }
    if (doRemove) {
      next = removeRedundantPoints(next);
    }
    if (snapGrid !== undefined) {
      next = snapContourToGrid(next, snapGrid);
    }
    return next;
  });

  return {
    ...glyph,
    contours: normalizeGlyphContours(cleaned),
  };
}
