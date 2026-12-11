import type { Contour, PathPoint, Vec2 } from '../types/geometry.ts';
import type { Glyph } from '../types/glyph.ts';
import { contourToSegments, distanceVec2, sampleCubic } from './bezier.ts';
import { normalizeGlyphContours } from './winding.ts';

export type BooleanOperation = 'union' | 'difference' | 'intersection' | 'xor';

export interface BooleanOptions {
  samplesPerCurve?: number;
  snapEpsilon?: number;
  collinearTolerance?: number;
}

interface RawSegment {
  a: Vec2;
  b: Vec2;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface DirectedEdge {
  from: number;
  to: number;
  used: boolean;
}

const DEFAULT_SAMPLES_PER_CURVE = 16;
const DEFAULT_SNAP_EPSILON = 1e-3;
const DEFAULT_COLLINEAR_TOLERANCE = 1e-2;
const MIN_LOOP_AREA = 1e-2;

function isLeft(p0: Vec2, p1: Vec2, p2: Vec2): number {
  return (p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y);
}

/**
 * Calcula o número de voltas (winding number) de um ponto em relação a um polígono fechado.
 * No sistema Y-up: polígono horário (CW) retorna `-1`, anti-horário (CCW) retorna `+1`, externo `0`.
 */
export function computePointWindingNumber(point: Vec2, polygon: readonly Vec2[]): number {
  let wn = 0;
  for (let i = 0; i < polygon.length; i++) {
    const p0 = polygon[i];
    const p1 = polygon[(i + 1) % polygon.length];
    if (p0.y <= point.y) {
      if (p1.y > point.y && isLeft(p0, p1, point) > 0) {
        wn++;
      }
    } else if (p1.y <= point.y && isLeft(p0, p1, point) < 0) {
      wn--;
    }
  }
  return wn;
}

/** Verifica preenchimento pela regra OpenType `nonzero` sobre múltiplos polígonos. */
export function isPointFilledNonZero(point: Vec2, polygons: readonly Vec2[][]): boolean {
  let total = 0;
  for (const poly of polygons) {
    if (poly.length >= 3) {
      total += computePointWindingNumber(point, poly);
    }
  }
  return total !== 0;
}

function polygonizeContourAdaptive(contour: Contour, samplesPerCurve: number): Vec2[] {
  if (!contour.closed || contour.points.length < 3) {
    return [];
  }

  const pts: Vec2[] = [];
  const count = contour.points.length;

  for (let i = 0; i < count; i++) {
    const a = contour.points[i];
    const b = contour.points[(i + 1) % count];
    if (!a.handleOut && !b.handleIn) {
      pts.push({ ...a.anchor });
    } else {
      const segments = contourToSegments({
        id: 'seg',
        closed: false,
        points: [a, b],
      });
      const sampled = sampleCubic(segments[0], samplesPerCurve);
      for (let k = 0; k < sampled.length - 1; k++) {
        pts.push(sampled[k]);
      }
    }
  }

  // Remove vértices adjacentes coincidentes antes da subdivisão planar
  const clean: Vec2[] = [];
  for (const p of pts) {
    if (clean.length === 0 || distanceVec2(clean[clean.length - 1], p) > 1e-6) {
      clean.push(p);
    }
  }
  if (clean.length >= 2 && distanceVec2(clean[0], clean[clean.length - 1]) <= 1e-6) {
    clean.pop();
  }
  return clean.length >= 3 ? clean : [];
}

function makeRawSegment(a: Vec2, b: Vec2): RawSegment {
  return {
    a,
    b,
    minX: Math.min(a.x, b.x),
    minY: Math.min(a.y, b.y),
    maxX: Math.max(a.x, b.x),
    maxY: Math.max(a.y, b.y),
  };
}

function boxesOverlap(s1: RawSegment, s2: RawSegment, pad: number): boolean {
  return !(
    s1.maxX + pad < s2.minX ||
    s2.maxX + pad < s1.minX ||
    s1.maxY + pad < s2.minY ||
    s2.maxY + pad < s1.minY
  );
}

function projectPointOntoSegment(pt: Vec2, seg: RawSegment, eps: number): number | null {
  const dx = seg.b.x - seg.a.x;
  const dy = seg.b.y - seg.a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return null;

  const t = ((pt.x - seg.a.x) * dx + (pt.y - seg.a.y) * dy) / lenSq;
  if (t <= 1e-6 || t >= 1 - 1e-6) return null;

  const projX = seg.a.x + t * dx;
  const projY = seg.a.y + t * dy;
  if (Math.hypot(pt.x - projX, pt.y - projY) <= eps) {
    return t;
  }
  return null;
}

function intersectRawSegments(
  s1: RawSegment,
  s2: RawSegment,
  splits1: number[],
  splits2: number[],
  eps: number
): void {
  const dx1 = s1.b.x - s1.a.x;
  const dy1 = s1.b.y - s1.a.y;
  const dx2 = s2.b.x - s2.a.x;
  const dy2 = s2.b.y - s2.a.y;
  const denom = dx1 * dy2 - dy1 * dx2;

  if (Math.abs(denom) > 1e-9) {
    const rx = s2.a.x - s1.a.x;
    const ry = s2.a.y - s1.a.y;
    const t1 = (rx * dy2 - ry * dx2) / denom;
    const t2 = (rx * dy1 - ry * dx1) / denom;
    const tol = 1e-6;
    if (t1 >= -tol && t1 <= 1 + tol && t2 >= -tol && t2 <= 1 + tol) {
      const c1 = Math.min(1, Math.max(0, t1));
      const c2 = Math.min(1, Math.max(0, t2));
      if (c1 > 1e-6 && c1 < 1 - 1e-6) splits1.push(c1);
      if (c2 > 1e-6 && c2 < 1 - 1e-6) splits2.push(c2);
    }
  }

  // Trata junções em T e sobreposições colineares projetando extremidades sobre o segmento oposto
  const p2a = projectPointOntoSegment(s2.a, s1, eps);
  if (p2a !== null) splits1.push(p2a);
  const p2b = projectPointOntoSegment(s2.b, s1, eps);
  if (p2b !== null) splits1.push(p2b);

  const p1a = projectPointOntoSegment(s1.a, s2, eps);
  if (p1a !== null) splits2.push(p1a);
  const p1b = projectPointOntoSegment(s1.b, s2, eps);
  if (p1b !== null) splits2.push(p1b);
}

class SpatialVertexRegistry {
  private readonly vertices: Vec2[] = [];
  private readonly buckets = new Map<string, number[]>();
  private readonly eps: number;

  constructor(eps: number) {
    this.eps = Math.max(1e-6, eps);
  }

  get all(): readonly Vec2[] {
    return this.vertices;
  }

  intern(pt: Vec2): number {
    const cell = this.eps * 2;
    const gx = Math.round(pt.x / cell);
    const gy = Math.round(pt.y / cell);

    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iy = gy - 1; iy <= gy + 1; iy++) {
        const key = `${ix},${iy}`;
        const list = this.buckets.get(key);
        if (!list) continue;
        for (const vid of list) {
          if (distanceVec2(this.vertices[vid], pt) <= this.eps) {
            return vid;
          }
        }
      }
    }

    const id = this.vertices.length;
    this.vertices.push({ x: pt.x, y: pt.y });
    const centerKey = `${gx},${gy}`;
    const bucket = this.buckets.get(centerKey);
    if (bucket) {
      bucket.push(id);
    } else {
      this.buckets.set(centerKey, [id]);
    }
    return id;
  }
}

function simplifyCollinearLoop(points: Vec2[], tolerance: number): Vec2[] {
  let curr = [...points];
  let changed = true;

  while (changed && curr.length >= 4) {
    changed = false;
    const next: Vec2[] = [];
    for (let i = 0; i < curr.length; i++) {
      const prev = next.length > 0 ? next[next.length - 1] : curr[curr.length - 1];
      const pt = curr[i];
      const after = curr[(i + 1) % curr.length];

      const vx = after.x - prev.x;
      const vy = after.y - prev.y;
      const len = Math.hypot(vx, vy);
      if (len <= 1e-8) {
        changed = true;
        continue;
      }

      // Garante progressão para frente para nunca achatar pontas agudas de 180°
      const forwardDot = (pt.x - prev.x) * (after.x - pt.x) + (pt.y - prev.y) * (after.y - pt.y);
      const perpDist = Math.abs((pt.x - prev.x) * vy - (pt.y - prev.y) * vx) / len;
      if (forwardDot > 0 && perpDist <= tolerance) {
        changed = true;
        continue;
      }
      next.push(pt);
    }
    curr = next;
  }

  return curr;
}

function computePolygonAreaAbs(poly: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum * 0.5);
}

function ccwTurnAngle(backDir: Vec2, outDir: Vec2): number {
  const dot = backDir.x * outDir.x + backDir.y * outDir.y;
  const cross = backDir.x * outDir.y - backDir.y * outDir.x;
  let angle = Math.atan2(cross, dot);
  if (angle <= 1e-9) {
    angle += Math.PI * 2;
  }
  return angle;
}

function executePlanarBoolean(
  polygonsA: readonly Vec2[][],
  polygonsB: readonly Vec2[][],
  isFilled: (pt: Vec2) => boolean,
  options: BooleanOptions
): Contour[] {
  const snapEpsilon = options.snapEpsilon ?? DEFAULT_SNAP_EPSILON;
  const collinearTolerance = options.collinearTolerance ?? DEFAULT_COLLINEAR_TOLERANCE;

  const rawSegments: RawSegment[] = [];
  for (const poly of polygonsA) {
    for (let i = 0; i < poly.length; i++) {
      rawSegments.push(makeRawSegment(poly[i], poly[(i + 1) % poly.length]));
    }
  }
  for (const poly of polygonsB) {
    for (let i = 0; i < poly.length; i++) {
      rawSegments.push(makeRawSegment(poly[i], poly[(i + 1) % poly.length]));
    }
  }

  if (rawSegments.length === 0) {
    return [];
  }

  const splitLists: number[][] = rawSegments.map(() => [0, 1]);
  for (let i = 0; i < rawSegments.length; i++) {
    for (let j = i + 1; j < rawSegments.length; j++) {
      if (!boxesOverlap(rawSegments[i], rawSegments[j], snapEpsilon)) continue;
      intersectRawSegments(
        rawSegments[i],
        rawSegments[j],
        splitLists[i],
        splitLists[j],
        snapEpsilon
      );
    }
  }

  const registry = new SpatialVertexRegistry(snapEpsilon);
  const undirectedSeen = new Set<string>();
  const undirectedEdges: Array<[number, number]> = [];

  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    const ts = splitLists[i].sort((a, b) => a - b);
    let prevVid = registry.intern(seg.a);

    for (let k = 1; k < ts.length; k++) {
      if (ts[k] - ts[k - 1] <= 1e-8 && k < ts.length - 1) continue;
      const pt =
        k === ts.length - 1
          ? seg.b
          : {
              x: seg.a.x + (seg.b.x - seg.a.x) * ts[k],
              y: seg.a.y + (seg.b.y - seg.a.y) * ts[k],
            };
      const currVid = registry.intern(pt);
      if (currVid !== prevVid) {
        const lo = Math.min(prevVid, currVid);
        const hi = Math.max(prevVid, currVid);
        const key = `${lo}:${hi}`;
        if (!undirectedSeen.has(key)) {
          undirectedSeen.add(key);
          undirectedEdges.push([lo, hi]);
        }
        prevVid = currVid;
      }
    }
  }

  const vertices = registry.all;
  const directedEdges: DirectedEdge[] = [];
  const outgoing = new Map<number, number[]>();

  const addDirected = (from: number, to: number): void => {
    const idx = directedEdges.length;
    directedEdges.push({ from, to, used: false });
    const list = outgoing.get(from);
    if (list) {
      list.push(idx);
    } else {
      outgoing.set(from, [idx]);
    }
  };

  for (const [u, v] of undirectedEdges) {
    const pU = vertices[u];
    const pV = vertices[v];
    const dx = pV.x - pU.x;
    const dy = pV.y - pU.y;
    const edgeLen = Math.hypot(dx, dy);
    if (edgeLen <= snapEpsilon) continue;

    const tx = dx / edgeLen;
    const ty = dy / edgeLen;
    const nx = -ty;
    const ny = tx;
    const delta = Math.min(0.02, Math.max(1e-4, edgeLen * 0.15));
    const mx = (pU.x + pV.x) * 0.5;
    const my = (pU.y + pV.y) * 0.5;

    const leftIn = isFilled({ x: mx + nx * delta, y: my + ny * delta });
    const rightIn = isFilled({ x: mx - nx * delta, y: my - ny * delta });

    if (leftIn === rightIn) continue;

    // Mantém o preenchimento à direita da aresta direcionada (CW externo / CCW interno em Y-up)
    if (!leftIn && rightIn) {
      addDirected(u, v);
    } else {
      addDirected(v, u);
    }
  }

  const resultContours: Contour[] = [];
  let contourSeq = 0;

  for (let startIdx = 0; startIdx < directedEdges.length; startIdx++) {
    if (directedEdges[startIdx].used) continue;

    const loopVids: number[] = [];
    let currentEdgeIdx: number | null = startIdx;
    const startVid = directedEdges[startIdx].from;

    while (currentEdgeIdx !== null) {
      const edge: DirectedEdge = directedEdges[currentEdgeIdx];
      if (edge.used) break;
      edge.used = true;
      loopVids.push(edge.from);

      if (edge.to === startVid) {
        break;
      }

      const candidates: number[] =
        outgoing.get(edge.to)?.filter((idx) => !directedEdges[idx].used) ?? [];
      if (candidates.length === 0) {
        loopVids.length = 0;
        break;
      }

      if (candidates.length === 1) {
        currentEdgeIdx = candidates[0];
        continue;
      }

      // Em vértices compartilhados (pinch), escolhe menor ângulo CCW a partir da direção reversa
      const pCurr = vertices[edge.from];
      const pNext = vertices[edge.to];
      const backLen = Math.hypot(pCurr.x - pNext.x, pCurr.y - pNext.y) || 1;
      const backDir = {
        x: (pCurr.x - pNext.x) / backLen,
        y: (pCurr.y - pNext.y) / backLen,
      };

      let bestIdx = candidates[0];
      let bestAngle = Infinity;
      for (const candIdx of candidates) {
        const pCand = vertices[directedEdges[candIdx].to];
        const outLen = Math.hypot(pCand.x - pNext.x, pCand.y - pNext.y) || 1;
        const outDir = {
          x: (pCand.x - pNext.x) / outLen,
          y: (pCand.y - pNext.y) / outLen,
        };
        const angle = ccwTurnAngle(backDir, outDir);
        if (angle < bestAngle) {
          bestAngle = angle;
          bestIdx = candIdx;
        }
      }
      currentEdgeIdx = bestIdx;
    }

    if (loopVids.length < 3) continue;

    const rawLoop = loopVids.map((vid) => vertices[vid]);
    const simplified = simplifyCollinearLoop(rawLoop, collinearTolerance);
    if (simplified.length < 3 || computePolygonAreaAbs(simplified) < MIN_LOOP_AREA) {
      continue;
    }

    contourSeq++;
    const cid = `bool-${contourSeq}`;
    const points: PathPoint[] = simplified.map((anchor, idx) => ({
      id: `${cid}-p${idx}`,
      anchor: { x: anchor.x, y: anchor.y },
      handleIn: null,
      handleOut: null,
      type: 'corner',
    }));

    resultContours.push({
      id: cid,
      closed: true,
      points,
    });
  }

  return normalizeGlyphContours(resultContours);
}

function contoursToPolygons(contours: readonly Contour[], samplesPerCurve: number): Vec2[][] {
  return contours
    .map((c) => polygonizeContourAdaptive(c, samplesPerCurve))
    .filter((poly) => poly.length >= 3);
}

/**
 * Executa operação booleana 2D (`union`, `difference`, `intersection`, `xor`) entre dois conjuntos de contornos.
 */
export function booleanOperateContours(
  subject: readonly Contour[],
  clip: readonly Contour[],
  operation: BooleanOperation,
  options: BooleanOptions = {}
): Contour[] {
  const samplesPerCurve = options.samplesPerCurve ?? DEFAULT_SAMPLES_PER_CURVE;
  const polysA = contoursToPolygons(subject, samplesPerCurve);
  const polysB = contoursToPolygons(clip, samplesPerCurve);

  if (polysA.length === 0 && polysB.length === 0) {
    return [];
  }

  const predicate = (pt: Vec2): boolean => {
    const inA = isPointFilledNonZero(pt, polysA);
    const inB = isPointFilledNonZero(pt, polysB);
    switch (operation) {
      case 'union':
        return inA || inB;
      case 'difference':
        return inA && !inB;
      case 'intersection':
        return inA && inB;
      case 'xor':
        return inA !== inB;
    }
  };

  return executePlanarBoolean(polysA, polysB, predicate, options);
}

/** Une geometricamente dois conjuntos de contornos em regiões sem sobreposição. */
export function booleanUnion(
  a: readonly Contour[],
  b: readonly Contour[],
  options?: BooleanOptions
): Contour[] {
  return booleanOperateContours(a, b, 'union', options);
}

/** Subtrai os contornos `clip` dos contornos `subject`. */
export function booleanDifference(
  subject: readonly Contour[],
  clip: readonly Contour[],
  options?: BooleanOptions
): Contour[] {
  return booleanOperateContours(subject, clip, 'difference', options);
}

/** Retorna apenas a área comum entre os dois conjuntos de contornos. */
export function booleanIntersection(
  a: readonly Contour[],
  b: readonly Contour[],
  options?: BooleanOptions
): Contour[] {
  return booleanOperateContours(a, b, 'intersection', options);
}

/** Retorna a diferença simétrica (`XOR`) entre dois conjuntos de contornos. */
export function booleanXor(
  a: readonly Contour[],
  b: readonly Contour[],
  options?: BooleanOptions
): Contour[] {
  return booleanOperateContours(a, b, 'xor', options);
}

/**
 * Remove sobreposições internas entre múltiplos contornos de um mesmo glifo (ex.: hastes + barra do `H`),
 * preservando vazados internos (CCW) e partes disjuntas (ex.: pingo do `i`).
 */
export function removeOverlaps(
  contours: readonly Contour[],
  options: BooleanOptions = {}
): Contour[] {
  const samplesPerCurve = options.samplesPerCurve ?? DEFAULT_SAMPLES_PER_CURVE;
  const polys = contoursToPolygons(contours, samplesPerCurve);
  if (polys.length === 0) return [];

  return executePlanarBoolean(
    polys,
    [],
    (pt) => isPointFilledNonZero(pt, polys),
    options
  );
}

/** Retorna um novo `Glyph` com seus contornos limpos e fundidos sem sobreposições. */
export function removeGlyphOverlaps(glyph: Glyph, options?: BooleanOptions): Glyph {
  if (glyph.contours.length <= 1) {
    return {
      ...glyph,
      contours: normalizeGlyphContours(glyph.contours),
    };
  }
  return {
    ...glyph,
    editMode: 'outline',
    contours: removeOverlaps(glyph.contours, options),
  };
}
