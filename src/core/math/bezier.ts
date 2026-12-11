import type { BoundingBox, Contour, CubicSegment, PathPoint, Vec2 } from '../types/geometry.ts';

const EPSILON = 1e-8;

/** Interpolação linear entre dois vetores 2D. */
export function lerpVec2(a: Vec2, b: Vec2, t: number): Vec2 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

/** Distância euclidiana entre dois pontos 2D. */
export function distanceVec2(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Normaliza um vetor 2D; retorna o fallback caso tenha magnitude próxima de zero. */
export function normalizeVec2(v: Vec2, fallback: Vec2 = { x: 1, y: 0 }): Vec2 {
  const len = Math.hypot(v.x, v.y);
  if (len <= EPSILON) {
    return { ...fallback };
  }
  return { x: v.x / len, y: v.y / len };
}

/** Avalia um ponto sobre uma curva de Bézier cúbica no parâmetro t in [0, 1]. */
export function evaluateCubic(seg: CubicSegment, t: number): Vec2 {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;

  const w0 = mt2 * mt;
  const w1 = 3 * mt2 * t;
  const w2 = 3 * mt * t2;
  const w3 = t2 * t;

  return {
    x: w0 * seg.p0.x + w1 * seg.p1.x + w2 * seg.p2.x + w3 * seg.p3.x,
    y: w0 * seg.p0.y + w1 * seg.p1.y + w2 * seg.p2.y + w3 * seg.p3.y,
  };
}

/** Calcula o vetor derivada (velocidade não normalizada) de uma curva cúbica em t. */
export function cubicDerivative(seg: CubicSegment, t: number): Vec2 {
  const mt = 1 - t;
  const a = 3 * mt * mt;
  const b = 6 * mt * t;
  const c = 3 * t * t;

  return {
    x:
      a * (seg.p1.x - seg.p0.x) +
      b * (seg.p2.x - seg.p1.x) +
      c * (seg.p3.x - seg.p2.x),
    y:
      a * (seg.p1.y - seg.p0.y) +
      b * (seg.p2.y - seg.p1.y) +
      c * (seg.p3.y - seg.p2.y),
  };
}

/**
 * Calcula a tangente unitária de uma curva cúbica em t,
 * usando vetores auxiliares entre pontos de controle caso a derivada seja nula em extremidades.
 */
export function cubicTangent(seg: CubicSegment, t: number): Vec2 {
  const d = cubicDerivative(seg, t);
  if (Math.hypot(d.x, d.y) > EPSILON) {
    return normalizeVec2(d);
  }

  // Fallback para casos onde handle coincide com âncora (derivada zero em t=0 ou t=1)
  const candidates: Vec2[] =
    t <= 0.5
      ? [
          { x: seg.p2.x - seg.p0.x, y: seg.p2.y - seg.p0.y },
          { x: seg.p3.x - seg.p0.x, y: seg.p3.y - seg.p0.y },
        ]
      : [
          { x: seg.p3.x - seg.p1.x, y: seg.p3.y - seg.p1.y },
          { x: seg.p3.x - seg.p0.x, y: seg.p3.y - seg.p0.y },
        ];

  for (const candidate of candidates) {
    if (Math.hypot(candidate.x, candidate.y) > EPSILON) {
      return normalizeVec2(candidate);
    }
  }

  return { x: 1, y: 0 };
}

/**
 * Calcula o vetor normal unitário à esquerda da tangente no espaço Y-up: (-ty, tx).
 */
export function cubicNormal(seg: CubicSegment, t: number): Vec2 {
  const tangent = cubicTangent(seg, t);
  return { x: -tangent.y, y: tangent.x };
}

/** Subdivide exatamente uma curva de Bézier cúbica em t via algoritmo de Casteljau. */
export function splitCubic(seg: CubicSegment, t: number): [CubicSegment, CubicSegment] {
  const q0 = lerpVec2(seg.p0, seg.p1, t);
  const q1 = lerpVec2(seg.p1, seg.p2, t);
  const q2 = lerpVec2(seg.p2, seg.p3, t);

  const r0 = lerpVec2(q0, q1, t);
  const r1 = lerpVec2(q1, q2, t);

  const splitPoint = lerpVec2(r0, r1, t);

  return [
    { p0: { ...seg.p0 }, p1: q0, p2: r0, p3: splitPoint },
    { p0: { ...splitPoint }, p1: r1, p2: q2, p3: { ...seg.p3 } },
  ];
}

/** Amostra `steps + 1` pontos ao longo de uma curva cúbica. */
export function sampleCubic(seg: CubicSegment, steps = 16): Vec2[] {
  const count = Math.max(1, Math.floor(steps));
  const result: Vec2[] = [];
  for (let i = 0; i <= count; i++) {
    result.push(evaluateCubic(seg, i / count));
  }
  return result;
}

/** Estima o comprimento de arco de uma curva cúbica por subdivisão poligonal. */
export function approximateCubicLength(seg: CubicSegment, steps = 16): number {
  const samples = sampleCubic(seg, steps);
  let total = 0;
  for (let i = 1; i < samples.length; i++) {
    total += distanceVec2(samples[i - 1], samples[i]);
  }
  return total;
}

/**
 * Converte um par de nós consecutivos com alças opcionais em um segmento cúbico.
 * Alças ausentes geram pontos de controle a 1/3 e 2/3 para manter derivada não nula nas extremidades.
 */
export function pairToCubicSegment(
  startPos: Vec2,
  startHandleOut: Vec2 | null,
  endPos: Vec2,
  endHandleIn: Vec2 | null
): CubicSegment {
  return {
    p0: { ...startPos },
    p1: startHandleOut ? { ...startHandleOut } : lerpVec2(startPos, endPos, 1 / 3),
    p2: endHandleIn ? { ...endHandleIn } : lerpVec2(startPos, endPos, 2 / 3),
    p3: { ...endPos },
  };
}

/** Verifica se os pontos de controle estão colineares com a corda p0->p3 dentro de uma tolerância. */
export function isLinearSegment(seg: CubicSegment, tolerance = 1e-4): boolean {
  const dx = seg.p3.x - seg.p0.x;
  const dy = seg.p3.y - seg.p0.y;
  const chordLen = Math.hypot(dx, dy);
  if (chordLen <= EPSILON) {
    return (
      distanceVec2(seg.p0, seg.p1) <= tolerance &&
      distanceVec2(seg.p0, seg.p2) <= tolerance
    );
  }
  const dist1 = Math.abs((seg.p1.x - seg.p0.x) * dy - (seg.p1.y - seg.p0.y) * dx) / chordLen;
  const dist2 = Math.abs((seg.p2.x - seg.p0.x) * dy - (seg.p2.y - seg.p0.y) * dx) / chordLen;
  return dist1 <= tolerance && dist2 <= tolerance;
}

/** Extrai todos os segmentos cúbicos ordenados de um contorno vetorial. */
export function contourToSegments(contour: Contour): CubicSegment[] {
  const { points, closed } = contour;
  if (points.length < 2) {
    return [];
  }

  const limit = closed ? points.length : points.length - 1;
  const segments: CubicSegment[] = [];

  for (let i = 0; i < limit; i++) {
    const a: PathPoint = points[i];
    const b: PathPoint = points[(i + 1) % points.length];
    segments.push(pairToCubicSegment(a.anchor, a.handleOut, b.anchor, b.handleIn));
  }

  return segments;
}

function solveQuadraticInUnitInterval(a: number, b: number, c: number): number[] {
  const roots: number[] = [];
  if (Math.abs(a) <= EPSILON) {
    if (Math.abs(b) > EPSILON) {
      const t = -c / b;
      if (t > 0 && t < 1) roots.push(t);
    }
    return roots;
  }

  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return roots;

  const sqrtD = Math.sqrt(discriminant);
  const t1 = (-b + sqrtD) / (2 * a);
  const t2 = (-b - sqrtD) / (2 * a);
  if (t1 > 0 && t1 < 1) roots.push(t1);
  if (t2 > 0 && t2 < 1 && Math.abs(t2 - t1) > EPSILON) roots.push(t2);
  return roots;
}

/** Calcula os valores t em (0, 1) onde dx/dt = 0 ou dy/dt = 0 para extremos exatos da curva. */
function cubicExtremaT(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = 3 * (-p0 + 3 * p1 - 3 * p2 + p3);
  const b = 6 * (p0 - 2 * p1 + p2);
  const c = 3 * (p1 - p0);
  return solveQuadraticInUnitInterval(a, b, c);
}

/** Calcula a bounding box exata de um segmento cúbico via raízes da derivada. */
export function computeSegmentBounds(seg: CubicSegment): BoundingBox {
  const ts = new Set<number>([
    0,
    1,
    ...cubicExtremaT(seg.p0.x, seg.p1.x, seg.p2.x, seg.p3.x),
    ...cubicExtremaT(seg.p0.y, seg.p1.y, seg.p2.y, seg.p3.y),
  ]);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const t of ts) {
    const pt = evaluateCubic(seg, t);
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

/** Calcula a bounding box exata de um contorno, ou null se estiver vazio. */
export function computeContourBounds(contour: Contour): BoundingBox | null {
  if (contour.points.length === 0) {
    return null;
  }

  if (contour.points.length === 1) {
    const p = contour.points[0].anchor;
    return { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y, width: 0, height: 0 };
  }

  const segments = contourToSegments(contour);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const seg of segments) {
    const b = computeSegmentBounds(seg);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

/** Combina as bounding boxes de múltiplos contornos em uma única caixa envolvente. */
export function computeContoursBounds(contours: readonly Contour[]): BoundingBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let hasAny = false;

  for (const contour of contours) {
    const b = computeContourBounds(contour);
    if (!b) continue;
    hasAny = true;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }

  if (!hasAny) return null;

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export interface SvgPathOptions {
  flipY?: boolean;
  baselineY?: number;
  precision?: number;
}

/** Converte um contorno vetorial em string de atributo `d` de SVG. */
export function contourToSvgPath(contour: Contour, options: SvgPathOptions = {}): string {
  const { points, closed } = contour;
  if (points.length === 0) return '';

  const flipY = options.flipY ?? false;
  const baselineY = options.baselineY ?? 0;
  const precision = options.precision ?? 2;

  const fmt = (n: number): string => {
    const rounded = Number(n.toFixed(precision));
    return Object.is(rounded, -0) ? '0' : String(rounded);
  };

  const mapPt = (pt: Vec2): string => {
    const x = fmt(pt.x);
    const y = fmt(flipY ? baselineY - pt.y : pt.y);
    return `${x} ${y}`;
  };

  const cmds: string[] = [`M ${mapPt(points[0].anchor)}`];
  const limit = closed ? points.length : points.length - 1;

  for (let i = 0; i < limit; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (!a.handleOut && !b.handleIn) {
      cmds.push(`L ${mapPt(b.anchor)}`);
    } else {
      const c1 = a.handleOut ?? lerpVec2(a.anchor, b.anchor, 1 / 3);
      const c2 = b.handleIn ?? lerpVec2(a.anchor, b.anchor, 2 / 3);
      cmds.push(`C ${mapPt(c1)}, ${mapPt(c2)}, ${mapPt(b.anchor)}`);
    }
  }

  if (closed) {
    cmds.push('Z');
  }

  return cmds.join(' ');
}
