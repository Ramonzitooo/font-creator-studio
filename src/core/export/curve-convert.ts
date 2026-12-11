import type { Contour, CubicSegment, Vec2 } from '../types/geometry.ts';
import { contourToSegments, distanceVec2, splitCubic } from '../math/bezier.ts';

export interface QuadSegment {
  p0: Vec2;
  q: Vec2;
  p2: Vec2;
}

export interface TrueTypePoint {
  x: number;
  y: number;
  onCurve: boolean;
}

const QUAD_ERROR_DENOM = 18 * Math.sqrt(3);

function cubicToSingleQuadraticError(seg: CubicSegment): number {
  const ex = seg.p3.x - 3 * seg.p2.x + 3 * seg.p1.x - seg.p0.x;
  const ey = seg.p3.y - 3 * seg.p2.y + 3 * seg.p1.y - seg.p0.y;
  return Math.hypot(ex, ey) / QUAD_ERROR_DENOM;
}

function approximateSingleQuadratic(seg: CubicSegment): QuadSegment {
  return {
    p0: { ...seg.p0 },
    q: {
      x: (3 * (seg.p1.x + seg.p2.x) - (seg.p0.x + seg.p3.x)) * 0.25,
      y: (3 * (seg.p1.y + seg.p2.y) - (seg.p0.y + seg.p3.y)) * 0.25,
    },
    p2: { ...seg.p3 },
  };
}

/**
 * Converte uma curva de Bézier cúbica em uma sequência mínima de quadráticas TrueType
 * subdividindo recursivamente no ponto médio até atingir a tolerância desejada.
 */
export function cubicToQuadratics(
  seg: CubicSegment,
  tolerance = 0.5,
  maxDepth = 4
): QuadSegment[] {
  const err = cubicToSingleQuadraticError(seg);
  if (err <= tolerance || maxDepth <= 0) {
    return [approximateSingleQuadratic(seg)];
  }

  const [left, right] = splitCubic(seg, 0.5);
  return [
    ...cubicToQuadratics(left, tolerance, maxDepth - 1),
    ...cubicToQuadratics(right, tolerance, maxDepth - 1),
  ];
}

/**
 * Converte um contorno fechado cúbico em lista ordenada de pontos TrueType (`onCurve` / `offCurve`)
 * prontos para codificação binária na tabela `glyf`.
 */
export function contourToTrueTypePoints(
  contour: Contour,
  tolerance = 0.5
): TrueTypePoint[] {
  if (!contour.closed || contour.points.length < 3) {
    return [];
  }

  const segments = contourToSegments(contour);
  const raw: TrueTypePoint[] = [];

  for (let i = 0; i < contour.points.length; i++) {
    const ptA = contour.points[i];
    const ptB = contour.points[(i + 1) % contour.points.length];

    if (!ptA.handleOut && !ptB.handleIn) {
      raw.push({
        x: Math.round(ptA.anchor.x),
        y: Math.round(ptA.anchor.y),
        onCurve: true,
      });
      continue;
    }

    const quads = cubicToQuadratics(segments[i], tolerance);
    for (let k = 0; k < quads.length; k++) {
      const q = quads[k];
      if (k === 0) {
        raw.push({
          x: Math.round(q.p0.x),
          y: Math.round(q.p0.y),
          onCurve: true,
        });
      }
      const qRounded = {
        x: Math.round(q.q.x),
        y: Math.round(q.q.y),
        onCurve: false,
      };
      // Se o ponto off-curve coincidir com a âncora anterior/próxima, omite para evitar ruído
      const p0Rounded = { x: Math.round(q.p0.x), y: Math.round(q.p0.y) };
      const p2Rounded = { x: Math.round(q.p2.x), y: Math.round(q.p2.y) };
      if (
        distanceVec2(qRounded, p0Rounded) > 0.5 &&
        distanceVec2(qRounded, p2Rounded) > 0.5
      ) {
        raw.push(qRounded);
      }
      if (k < quads.length - 1) {
        raw.push({
          x: Math.round(q.p2.x),
          y: Math.round(q.p2.y),
          onCurve: true,
        });
      }
    }
  }

  const cleaned: TrueTypePoint[] = [];
  for (const pt of raw) {
    const prev = cleaned[cleaned.length - 1];
    if (prev && prev.x === pt.x && prev.y === pt.y && prev.onCurve === pt.onCurve) {
      continue;
    }
    cleaned.push(pt);
  }

  if (cleaned.length >= 2) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (first.x === last.x && first.y === last.y && first.onCurve === last.onCurve) {
      cleaned.pop();
    }
  }

  return cleaned.length >= 3 ? cleaned : [];
}
