import type { Contour, CubicSegment, PathPoint, Vec2 } from '../types/geometry.ts';
import type { Glyph } from '../types/glyph.ts';
import { contourToSegments, distanceVec2, evaluateCubic } from './bezier.ts';
import { normalizeGlyphContours } from './winding.ts';
import { insertPointOnSegment } from '../model/vector-ops.ts';

export interface KnifeIntersection {
  segmentIndex: number;
  t: number;
  point: Vec2;
  lineT: number;
}

interface IndexedSplitTarget {
  pointId: string;
  lineT: number;
  contourOrder: number;
}

function clonePoint(pt: PathPoint, idOverride?: string): PathPoint {
  return {
    id: idOverride ?? pt.id,
    anchor: { ...pt.anchor },
    handleIn: pt.handleIn ? { ...pt.handleIn } : null,
    handleOut: pt.handleOut ? { ...pt.handleOut } : null,
    type: pt.type,
  };
}

function refineCrossingT(
  seg: CubicSegment,
  tLow: number,
  tHigh: number,
  signedDist: (pt: Vec2) => number
): number {
  let lo = tLow;
  let hi = tHigh;
  let dLo = signedDist(evaluateCubic(seg, lo));

  for (let iter = 0; iter < 28; iter++) {
    const mid = (lo + hi) * 0.5;
    const dMid = signedDist(evaluateCubic(seg, mid));
    if (Math.abs(dMid) <= 1e-9) {
      return mid;
    }
    if ((dLo <= 0 && dMid <= 0) || (dLo >= 0 && dMid >= 0)) {
      lo = mid;
      dLo = dMid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) * 0.5;
}

/**
 * Encontra todas as interseções entre um segmento de linha (faca) e os segmentos cúbicos de um contorno.
 */
export function findLineContourIntersections(
  contour: Contour,
  lineStart: Vec2,
  lineEnd: Vec2,
  samplesPerSegment = 32
): KnifeIntersection[] {
  const segments = contourToSegments(contour);
  if (segments.length === 0) return [];

  const vx = lineEnd.x - lineStart.x;
  const vy = lineEnd.y - lineStart.y;
  const lineLen = Math.hypot(vx, vy);
  if (lineLen <= 1e-8) return [];

  const lx = vx / lineLen;
  const ly = vy / lineLen;
  const nx = -ly;
  const ny = lx;

  const signedDist = (p: Vec2): number => (p.x - lineStart.x) * nx + (p.y - lineStart.y) * ny;
  const projectLineT = (p: Vec2): number =>
    ((p.x - lineStart.x) * lx + (p.y - lineStart.y) * ly) / lineLen;

  const hits: KnifeIntersection[] = [];
  const steps = Math.max(8, samplesPerSegment);

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const seg = segments[segIdx];
    let prevT = 0;
    let prevD = signedDist(evaluateCubic(seg, 0));

    for (let s = 1; s <= steps; s++) {
      const currT = s / steps;
      const currD = signedDist(evaluateCubic(seg, currT));

      if (
        (prevD <= 0 && currD >= 0) ||
        (prevD >= 0 && currD <= 0)
      ) {
        let hitT = currT;
        if (Math.abs(prevD) <= 1e-9) {
          hitT = prevT;
        } else if (Math.abs(currD) <= 1e-9) {
          hitT = currT;
        } else {
          hitT = refineCrossingT(seg, prevT, currT, signedDist);
        }

        const point = evaluateCubic(seg, hitT);
        const lineT = projectLineT(point);

        if (lineT >= -1e-6 && lineT <= 1 + 1e-6) {
          const isDup = hits.some((h) => distanceVec2(h.point, point) <= 1e-3);
          if (!isDup) {
            hits.push({
              segmentIndex: segIdx,
              t: hitT,
              point,
              lineT,
            });
          }
        }
      }

      prevT = currT;
      prevD = currD;
    }
  }

  return hits;
}

/**
 * Corta um contorno (aberto ou fechado) ao longo do segmento `lineStart -> lineEnd`,
 * subdividindo exatamente as curvas nos pontos de corte e fechando as novas seções quando aplicável.
 */
export function sliceContourWithLine(
  contour: Contour,
  lineStart: Vec2,
  lineEnd: Vec2
): Contour[] {
  const hits = findLineContourIntersections(contour, lineStart, lineEnd);
  if (contour.closed && hits.length < 2) {
    return [contour];
  }
  if (!contour.closed && hits.length < 1) {
    return [contour];
  }

  // Insere pontos de corte preservando curvas exatas; quando cai em vértice existente, reutiliza o ID
  let working: Contour = {
    id: contour.id,
    closed: contour.closed,
    points: contour.points.map((p) => clonePoint(p)),
  };

  const vertexCuts: Array<{ pointId: string; lineT: number }> = [];
  const segmentSplits: Array<{ segmentIndex: number; t: number; lineT: number; id: string }> = [];
  let cutCounter = 0;

  for (const hit of hits) {
    const nPts = working.points.length;
    if (hit.t <= 1e-5) {
      const existing = working.points[hit.segmentIndex];
      if (!vertexCuts.some((v) => v.pointId === existing.id)) {
        vertexCuts.push({ pointId: existing.id, lineT: hit.lineT });
      }
    } else if (hit.t >= 1 - 1e-5) {
      const existing = working.points[(hit.segmentIndex + 1) % nPts];
      if (!vertexCuts.some((v) => v.pointId === existing.id)) {
        vertexCuts.push({ pointId: existing.id, lineT: hit.lineT });
      }
    } else {
      cutCounter++;
      segmentSplits.push({
        segmentIndex: hit.segmentIndex,
        t: hit.t,
        lineT: hit.lineT,
        id: `${contour.id}-cut-${cutCounter}`,
      });
    }
  }

  // Agrupa múltiplos cortes no mesmo segmento em ordem decrescente de t
  const grouped = new Map<number, typeof segmentSplits>();
  for (const sp of segmentSplits) {
    const list = grouped.get(sp.segmentIndex);
    if (list) {
      list.push(sp);
    } else {
      grouped.set(sp.segmentIndex, [sp]);
    }
  }

  const descSegments = [...grouped.keys()].sort((a, b) => b - a);
  for (const segIdx of descSegments) {
    const splits = grouped.get(segIdx)!.sort((a, b) => b.t - a.t);
    let upperLimit = 1;
    for (const sp of splits) {
      const localT = sp.t / upperLimit;
      if (localT > 1e-6 && localT < 1 - 1e-6) {
        working = insertPointOnSegment(working, segIdx, localT, sp.id);
        vertexCuts.push({ pointId: sp.id, lineT: sp.lineT });
        upperLimit = sp.t;
      }
    }
  }

  const cutMap = new Map<string, IndexedSplitTarget>();
  working.points.forEach((pt, idx) => {
    const match = vertexCuts.find((v) => v.pointId === pt.id);
    if (match) {
      cutMap.set(pt.id, { pointId: pt.id, lineT: match.lineT, contourOrder: idx });
    }
  });

  if (cutMap.size === 0) {
    return [contour];
  }

  if (!working.closed) {
    const pieces: Contour[] = [];
    let currentPts: PathPoint[] = [];
    let pieceIdx = 1;

    for (let i = 0; i < working.points.length; i++) {
      const pt = working.points[i];
      const isCut = cutMap.has(pt.id);

      if (isCut && i > 0 && i < working.points.length - 1) {
        const endCopy = clonePoint(pt, `${pt.id}-end`);
        endCopy.handleOut = null;
        endCopy.type = 'corner';
        currentPts.push(endCopy);

        if (currentPts.length >= 2) {
          pieces.push({
            id: `${contour.id}-slice-${pieceIdx++}`,
            closed: false,
            points: currentPts,
          });
        }

        const startCopy = clonePoint(pt, `${pt.id}-start`);
        startCopy.handleIn = null;
        startCopy.type = 'corner';
        currentPts = [startCopy];
      } else {
        currentPts.push(clonePoint(pt));
      }
    }

    if (currentPts.length >= 2) {
      pieces.push({
        id: `${contour.id}-slice-${pieceIdx}`,
        closed: false,
        points: currentPts,
      });
    }

    return pieces.length > 0 ? pieces : [contour];
  }

  // Contorno fechado: ordena cortes ao longo da linha e forma pontes em pares (cut_{2m}, cut_{2m+1})
  const sortedCuts = [...cutMap.values()].sort((a, b) => a.lineT - b.lineT);
  if (sortedCuts.length < 2) {
    return [contour];
  }

  const usableCount = sortedCuts.length - (sortedCuts.length % 2);
  const partnerById = new Map<string, string>();
  for (let i = 0; i + 1 < usableCount; i += 2) {
    const a = sortedCuts[i].pointId;
    const b = sortedCuts[i + 1].pointId;
    partnerById.set(a, b);
    partnerById.set(b, a);
  }

  if (partnerById.size < 2) {
    return [contour];
  }

  const n = working.points.length;
  const idxById = new Map<string, number>();
  working.points.forEach((pt, idx) => idxById.set(pt.id, idx));

  const visitedStartCuts = new Set<string>();
  const slicedClosed: Contour[] = [];
  let pieceNum = 1;

  for (const cut of sortedCuts.slice(0, usableCount)) {
    if (visitedStartCuts.has(cut.pointId)) continue;

    const loopPts: PathPoint[] = [];
    let currentCutId = cut.pointId;
    let guard = 0;

    while (!visitedStartCuts.has(currentCutId) && guard++ < n + 4) {
      visitedStartCuts.add(currentCutId);
      const startIdx = idxById.get(currentCutId)!;

      // Entra no contorno após a ponte (mantém handleOut, limpa handleIn)
      const enterPt = clonePoint(working.points[startIdx], `${working.points[startIdx].id}-p${pieceNum}-in`);
      enterPt.handleIn = null;
      enterPt.type = 'corner';
      loopPts.push(enterPt);

      let cursor = (startIdx + 1) % n;
      while (!partnerById.has(working.points[cursor].id) && guard++ < n + 4) {
        loopPts.push(clonePoint(working.points[cursor], `${working.points[cursor].id}-p${pieceNum}`));
        cursor = (cursor + 1) % n;
      }

      const exitPoint = working.points[cursor];
      const exitCopy = clonePoint(exitPoint, `${exitPoint.id}-p${pieceNum}-out`);
      exitCopy.handleOut = null;
      exitCopy.type = 'corner';
      loopPts.push(exitCopy);

      // Atravessa a ponte da faca para o corte parceiro
      currentCutId = partnerById.get(exitPoint.id)!;
      if (currentCutId === cut.pointId) {
        break;
      }
    }

    if (loopPts.length >= 3) {
      slicedClosed.push({
        id: `${contour.id}-slice-${pieceNum++}`,
        closed: true,
        points: loopPts,
      });
    }
  }

  if (slicedClosed.length === 0) {
    return [contour];
  }

  return normalizeGlyphContours(slicedClosed);
}

/** Aplica a ferramenta de faca a todos os contornos de um glifo e normaliza a orientação resultante. */
export function sliceGlyphWithLine(glyph: Glyph, lineStart: Vec2, lineEnd: Vec2): Glyph {
  const sliced = glyph.contours.flatMap((c) => sliceContourWithLine(c, lineStart, lineEnd));
  return {
    ...glyph,
    editMode: 'outline',
    contours: normalizeGlyphContours(sliced),
  };
}
