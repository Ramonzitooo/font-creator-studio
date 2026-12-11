import type { TypefaceDNA } from '../types/dna.ts';
import type { Contour, PathPoint, PointType, TransformMatrix, Vec2 } from '../types/geometry.ts';
import type { Glyph } from '../types/glyph.ts';
import {
  distanceVec2,
  normalizeVec2,
  pairToCubicSegment,
  splitCubic,
} from '../math/bezier.ts';
import { expandSkeletonStroke } from '../math/stroke-expand.ts';
import { normalizeGlyphContours } from '../math/winding.ts';

function clonePoint(pt: PathPoint): PathPoint {
  return {
    id: pt.id,
    anchor: { ...pt.anchor },
    handleIn: pt.handleIn ? { ...pt.handleIn } : null,
    handleOut: pt.handleOut ? { ...pt.handleOut } : null,
    type: pt.type,
  };
}

function mapContourPoint(
  contour: Contour,
  pointId: string,
  updater: (pt: PathPoint) => PathPoint
): Contour {
  let changed = false;
  const nextPoints = contour.points.map((pt) => {
    if (pt.id !== pointId) return pt;
    changed = true;
    return updater(clonePoint(pt));
  });

  if (!changed) return contour;
  return { ...contour, points: nextPoints };
}

function mirrorAcrossAnchor(anchor: Vec2, handle: Vec2): Vec2 {
  return {
    x: 2 * anchor.x - handle.x,
    y: 2 * anchor.y - handle.y,
  };
}

/**
 * Desloca um nó e suas alças (`handleIn` / `handleOut`) mantendo a geometria local rígida.
 */
export function movePoint(contour: Contour, pointId: string, dx: number, dy: number): Contour {
  return mapContourPoint(contour, pointId, (pt) => ({
    ...pt,
    anchor: { x: pt.anchor.x + dx, y: pt.anchor.y + dy },
    handleIn: pt.handleIn ? { x: pt.handleIn.x + dx, y: pt.handleIn.y + dy } : null,
    handleOut: pt.handleOut ? { x: pt.handleOut.x + dx, y: pt.handleOut.y + dy } : null,
  }));
}

/**
 * Move uma alça de Bézier (`in` ou `out`) respeitando a restrição do nó:
 * - `corner`: alças independentes.
 * - `symmetric`: alça oposta espelhada em ângulo e comprimento.
 * - `smooth`: alça oposta alinhada colinearmente preservando seu comprimento original.
 */
export function moveHandle(
  contour: Contour,
  pointId: string,
  which: 'in' | 'out',
  position: Vec2
): Contour {
  return mapContourPoint(contour, pointId, (pt) => {
    const movedPos = { x: position.x, y: position.y };
    const next: PathPoint = {
      ...pt,
      handleIn: which === 'in' ? movedPos : pt.handleIn,
      handleOut: which === 'out' ? movedPos : pt.handleOut,
    };

    if (pt.type === 'corner') {
      return next;
    }

    if (pt.type === 'symmetric') {
      const mirrored = mirrorAcrossAnchor(pt.anchor, movedPos);
      if (which === 'in') {
        next.handleOut = mirrored;
      } else {
        next.handleIn = mirrored;
      }
      return next;
    }

    // 'smooth': mantém comprimento existente da alça oposta na direção inversa
    const oppHandle = which === 'in' ? pt.handleOut : pt.handleIn;
    if (!oppHandle) {
      return next;
    }

    const dx = movedPos.x - pt.anchor.x;
    const dy = movedPos.y - pt.anchor.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 1e-6) {
      return next;
    }

    const oppLength = distanceVec2(pt.anchor, oppHandle);
    const aligned: Vec2 = {
      x: pt.anchor.x - (dx / dist) * oppLength,
      y: pt.anchor.y - (dy / dist) * oppLength,
    };

    if (which === 'in') {
      next.handleOut = aligned;
    } else {
      next.handleIn = aligned;
    }
    return next;
  });
}

/**
 * Altera o tipo do nó (`corner` | `smooth` | `symmetric`) e realinha suas alças conforme necessário.
 */
export function setPointType(contour: Contour, pointId: string, nextType: PointType): Contour {
  return mapContourPoint(contour, pointId, (pt) => {
    const next: PathPoint = { ...pt, type: nextType };
    if (nextType === 'corner') {
      return next;
    }

    const { anchor, handleIn, handleOut } = pt;
    if (!handleIn && !handleOut) {
      return next;
    }

    if (nextType === 'symmetric') {
      if (handleIn && handleOut) {
        const dir = normalizeVec2({
          x: handleOut.x - handleIn.x,
          y: handleOut.y - handleIn.y,
        });
        const avgLen = (distanceVec2(anchor, handleIn) + distanceVec2(anchor, handleOut)) * 0.5;
        next.handleOut = { x: anchor.x + dir.x * avgLen, y: anchor.y + dir.y * avgLen };
        next.handleIn = { x: anchor.x - dir.x * avgLen, y: anchor.y - dir.y * avgLen };
      } else if (handleOut) {
        next.handleIn = mirrorAcrossAnchor(anchor, handleOut);
      } else if (handleIn) {
        next.handleOut = mirrorAcrossAnchor(anchor, handleIn);
      }
      return next;
    }

    // 'smooth': alinha colinearmente preservando comprimentos individuais
    if (handleIn && handleOut) {
      const dir = normalizeVec2({
        x: handleOut.x - handleIn.x,
        y: handleOut.y - handleIn.y,
      });
      const inLen = distanceVec2(anchor, handleIn);
      const outLen = distanceVec2(anchor, handleOut);
      next.handleOut = { x: anchor.x + dir.x * outLen, y: anchor.y + dir.y * outLen };
      next.handleIn = { x: anchor.x - dir.x * inLen, y: anchor.y - dir.y * inLen };
    }
    return next;
  });
}

/**
 * Insere um novo nó em t in (0, 1) usando subdivisão exata de De Casteljau
 * para preservar a geometria original da curva sem distorções.
 */
export function insertPointOnSegment(
  contour: Contour,
  segmentIndex: number,
  t: number,
  newPointId: string
): Contour {
  const count = contour.points.length;
  const maxSegments = contour.closed ? count : count - 1;
  if (count < 2 || segmentIndex < 0 || segmentIndex >= maxSegments || t <= 0 || t >= 1) {
    return contour;
  }

  const idxA = segmentIndex;
  const idxB = (segmentIndex + 1) % count;
  const ptA = clonePoint(contour.points[idxA]);
  const ptB = clonePoint(contour.points[idxB]);
  const isStraight = ptA.handleOut === null && ptB.handleIn === null;

  const seg = pairToCubicSegment(ptA.anchor, ptA.handleOut, ptB.anchor, ptB.handleIn);
  const [left, right] = splitCubic(seg, t);

  const insertedPoint: PathPoint = isStraight
    ? {
        id: newPointId,
        anchor: left.p3,
        handleIn: null,
        handleOut: null,
        type: 'corner',
      }
    : {
        id: newPointId,
        anchor: left.p3,
        handleIn: left.p2,
        handleOut: right.p1,
        type: 'smooth',
      };

  if (!isStraight) {
    ptA.handleOut = left.p1;
    ptB.handleIn = right.p2;
  }

  const nextPoints = contour.points.map((pt, i) => {
    if (i === idxA) return ptA;
    if (i === idxB) return ptB;
    return pt;
  });

  nextPoints.splice(idxA + 1, 0, insertedPoint);

  return {
    ...contour,
    points: nextPoints,
  };
}

/** Remove um nó do contorno mantendo a ordem dos pontos restantes. */
export function deletePoint(contour: Contour, pointId: string): Contour {
  const nextPoints = contour.points.filter((pt) => pt.id !== pointId);
  if (nextPoints.length === contour.points.length) {
    return contour;
  }
  return { ...contour, points: nextPoints };
}

function applyMatrix(pt: Vec2, m: TransformMatrix): Vec2 {
  return {
    x: m.a * pt.x + m.c * pt.y + m.tx,
    y: m.b * pt.x + m.d * pt.y + m.ty,
  };
}

/** Aplica uma matriz de transformação afim 2D ao contorno e todas as suas alças. */
export function transformContour(contour: Contour, matrix: TransformMatrix): Contour {
  return {
    ...contour,
    points: contour.points.map((pt) => ({
      id: pt.id,
      anchor: applyMatrix(pt.anchor, matrix),
      handleIn: pt.handleIn ? applyMatrix(pt.handleIn, matrix) : null,
      handleOut: pt.handleOut ? applyMatrix(pt.handleOut, matrix) : null,
      type: pt.type,
    })),
  };
}

/**
 * Converte todos os traços de esqueleto de um glifo em contornos vetoriais normalizados
 * e alterna o glifo para o modo de edição livre de nós (`outline`).
 */
export function bakeSkeletonToContours(glyph: Glyph, dna: TypefaceDNA): Glyph {
  const expanded = glyph.skeleton.flatMap((stroke) => expandSkeletonStroke(stroke, dna));
  const normalized = normalizeGlyphContours(expanded);

  return {
    ...glyph,
    editMode: 'outline',
    contours: normalized,
  };
}
