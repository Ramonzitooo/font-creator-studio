import type { BoundingBox, Contour, PathPoint, Vec2 } from '../types/geometry.ts';
import { computeContourBounds, contourToSegments, sampleCubic } from './bezier.ts';

/** Amostra um contorno como polígono ordenado de vértices 2D. */
export function sampleContourPolygon(contour: Contour, samplesPerSegment = 16): Vec2[] {
  const segments = contourToSegments(contour);
  if (segments.length === 0) {
    return contour.points.map((p) => ({ ...p.anchor }));
  }

  const polygon: Vec2[] = [];
  for (let i = 0; i < segments.length; i++) {
    const pts = sampleCubic(segments[i], samplesPerSegment);
    const limit = i === segments.length - 1 && !contour.closed ? pts.length : pts.length - 1;
    for (let j = 0; j < limit; j++) {
      polygon.push(pts[j]);
    }
  }
  return polygon;
}

/**
 * Calcula a área assinada de um contorno no sistema Y-up via fórmula de Shoelace.
 * Convenção OpenType/CFF em Y-up:
 * - área < 0: sentido horário (CW) — forma externa
 * - área > 0: sentido anti-horário (CCW) — vazado interno (counter)
 */
export function computeSignedArea(contour: Contour, samplesPerSegment = 16): number {
  const polygon = sampleContourPolygon(contour, samplesPerSegment);
  if (polygon.length < 3) return 0;

  let doubleArea = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p1 = polygon[i];
    const p2 = polygon[(i + 1) % polygon.length];
    doubleArea += p1.x * p2.y - p2.x * p1.y;
  }
  return doubleArea * 0.5;
}

/** Retorna true quando o contorno possui orientação horária (CW) no sistema Y-up. */
export function isClockwise(contour: Contour, samplesPerSegment = 16): boolean {
  return computeSignedArea(contour, samplesPerSegment) < 0;
}

/** Inverte a ordem dos nós do contorno e troca `handleIn` <-> `handleOut` em cada ponto. */
export function reverseContour(contour: Contour): Contour {
  const reversedPoints: PathPoint[] = [...contour.points].reverse().map((pt) => ({
    id: pt.id,
    anchor: { ...pt.anchor },
    handleIn: pt.handleOut ? { ...pt.handleOut } : null,
    handleOut: pt.handleIn ? { ...pt.handleIn } : null,
    type: pt.type,
  }));

  return {
    id: contour.id,
    closed: contour.closed,
    points: reversedPoints,
  };
}

/** Garante que o contorno fechado siga o sentido de enrolamento desejado (`cw` ou `ccw`). */
export function ensureWinding(contour: Contour, direction: 'cw' | 'ccw'): Contour {
  if (!contour.closed || contour.points.length < 3) {
    return contour;
  }

  const area = computeSignedArea(contour);
  if (area === 0) return contour;

  const isCw = area < 0;
  if ((direction === 'cw' && !isCw) || (direction === 'ccw' && isCw)) {
    return reverseContour(contour);
  }
  return contour;
}

/** Teste ponto-em-polígono por ray-casting horizontal. */
export function isPointInPolygon(point: Vec2, polygon: readonly Vec2[]): boolean {
  if (polygon.length < 3) return false;

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersects =
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

function isBoxInsideBox(inner: BoundingBox, outer: BoundingBox): boolean {
  return (
    inner.minX >= outer.minX - 1e-6 &&
    inner.maxX <= outer.maxX + 1e-6 &&
    inner.minY >= outer.minY - 1e-6 &&
    inner.maxY <= outer.maxY + 1e-6
  );
}

function isPolygonContainedIn(inner: readonly Vec2[], outer: readonly Vec2[]): boolean {
  const count = inner.length;
  if (count < 3 || outer.length < 3) return false;

  const stride = Math.max(1, Math.floor(count / 16));
  for (let i = 0; i < count; i += stride) {
    const a = inner[i];
    const b = inner[(i + 1) % count];
    const mid: Vec2 = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
    if (!isPointInPolygon(mid, outer)) {
      return false;
    }
  }
  return true;
}

/**
 * Normaliza a direção de enrolamento de todos os contornos de um glifo:
 * contornos de profundidade par (externos) ficam horários (`cw`) e
 * contornos de profundidade ímpar (vazados internos) ficam anti-horários (`ccw`).
 */
export function normalizeGlyphContours(contours: readonly Contour[]): Contour[] {
  const metadata = contours.map((contour) => ({
    contour,
    bounds: contour.closed ? computeContourBounds(contour) : null,
    absArea: contour.closed ? Math.abs(computeSignedArea(contour)) : 0,
    polygon: contour.closed ? sampleContourPolygon(contour, 16) : [],
  }));

  return metadata.map((item, idx) => {
    if (!item.contour.closed || item.polygon.length < 3 || !item.bounds) {
      return item.contour;
    }

    let containmentDepth = 0;

    for (let j = 0; j < metadata.length; j++) {
      if (j === idx) continue;
      const other = metadata[j];
      if (!other.contour.closed || !other.bounds || other.absArea <= item.absArea) {
        continue;
      }
      if (!isBoxInsideBox(item.bounds, other.bounds)) {
        continue;
      }
      if (isPolygonContainedIn(item.polygon, other.polygon)) {
        containmentDepth++;
      }
    }

    const expectedDirection = containmentDepth % 2 === 0 ? 'cw' : 'ccw';
    return ensureWinding(item.contour, expectedDirection);
  });
}
