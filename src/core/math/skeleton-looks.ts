import type { TypefaceDNA } from '../types/dna.ts';
import type { Contour, CubicSegment, PathPoint, Vec2 } from '../types/geometry.ts';
import type { SkeletonStroke } from '../types/skeleton.ts';
import {
  approximateCubicLength,
  cubicTangent,
  distanceVec2,
  evaluateCubic,
  isLinearSegment,
  lerpVec2,
  normalizeVec2,
  pairToCubicSegment,
  splitCubic,
} from './bezier.ts';
import { ensureWinding, isClockwise } from './winding.ts';

const KAPPA = 0.5522847498;
const EPSILON = 1e-6;

interface TrimmedSegment {
  startPt: Vec2;
  hOut: Vec2 | null;
  hIn: Vec2 | null;
  endPt: Vec2;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function getVertexDirections(
  prev: PathPoint,
  curr: PathPoint,
  next: PathPoint
): { uPrev: Vec2; uNext: Vec2; angleRad: number } | null {
  const prevRef =
    curr.handleIn && distanceVec2(curr.anchor, curr.handleIn) > 1e-4 ? curr.handleIn : prev.anchor;
  const nextRef =
    curr.handleOut && distanceVec2(curr.anchor, curr.handleOut) > 1e-4 ? curr.handleOut : next.anchor;

  const dPrev = distanceVec2(curr.anchor, prevRef);
  const dNext = distanceVec2(curr.anchor, nextRef);
  if (dPrev <= EPSILON || dNext <= EPSILON) {
    return null;
  }

  const uPrev = normalizeVec2({
    x: prevRef.x - curr.anchor.x,
    y: prevRef.y - curr.anchor.y,
  });
  const uNext = normalizeVec2({
    x: nextRef.x - curr.anchor.x,
    y: nextRef.y - curr.anchor.y,
  });

  const dot = clamp(uPrev.x * uNext.x + uPrev.y * uNext.y, -1, 1);
  return {
    uPrev,
    uNext,
    angleRad: Math.acos(dot),
  };
}

function buildTrimmedSegments(
  points: readonly PathPoint[],
  segments: readonly CubicSegment[],
  segLengths: readonly number[],
  trims: readonly number[]
): TrimmedSegment[] {
  const n = points.length;
  const trimmed: TrimmedSegment[] = [];

  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const seg = segments[i];
    const len = Math.max(EPSILON, segLengths[i]);
    const d0 = trims[i];
    const d1 = trims[(i + 1) % n];
    const linear = !a.handleOut && !b.handleIn;

    if (linear) {
      const t0 = d0 > 0 ? clamp(d0 / len, 0, 0.45) : 0;
      const t1 = d1 > 0 ? clamp(d1 / len, 0, 0.45) : 0;
      trimmed.push({
        startPt: t0 > 0 ? lerpVec2(a.anchor, b.anchor, t0) : { ...a.anchor },
        hOut: null,
        hIn: null,
        endPt: t1 > 0 ? lerpVec2(b.anchor, a.anchor, t1) : { ...b.anchor },
      });
      continue;
    }

    let workSeg: CubicSegment = {
      p0: { ...seg.p0 },
      p1: { ...seg.p1 },
      p2: { ...seg.p2 },
      p3: { ...seg.p3 },
    };

    const t0 = d0 > 0 ? clamp(d0 / len, 0, 0.42) : 0;
    const t1 = d1 > 0 ? clamp(d1 / len, 0, 0.42) : 0;

    if (t0 > 0) {
      workSeg = splitCubic(workSeg, t0)[1];
    }
    if (t1 > 0) {
      const remFrac = clamp(t1 / Math.max(0.1, 1 - t0), 0, 0.48);
      workSeg = splitCubic(workSeg, 1 - remFrac)[0];
    }

    trimmed.push({
      startPt: workSeg.p0,
      hOut: workSeg.p1,
      hIn: workSeg.p2,
      endPt: workSeg.p3,
    });
  }

  return trimmed;
}

/**
 * Arredonda vértices agudos/retos de um contorno fechado aplicando chanfros curvos (fillets)
 * com arcos cúbicos aproximados por `KAPPA = 0.5522847498`.
 */
export function applyContourFillet(contour: Contour, radiusRatio: number): Contour {
  if (!contour.closed || contour.points.length < 3 || radiusRatio <= 0.01) {
    return contour;
  }

  const ratio = clamp(radiusRatio, 0, 1);
  const maxRadius = Math.max(4, ratio * 48);
  const points = contour.points;
  const n = points.length;

  const segments: CubicSegment[] = [];
  const segLengths: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const seg = pairToCubicSegment(a.anchor, a.handleOut, b.anchor, b.handleIn);
    segments.push(seg);
    segLengths.push(
      isLinearSegment(seg) ? distanceVec2(a.anchor, b.anchor) : approximateCubicLength(seg, 12)
    );
  }

  const trims: number[] = new Array<number>(n).fill(0);
  let hasAnyFillet = false;

  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];
    const dirs = getVertexDirections(prev, curr, next);
    if (!dirs) continue;

    const angleDeg = (dirs.angleRad * 180) / Math.PI;
    if (angleDeg <= 8 || angleDeg >= 168) {
      continue;
    }

    const prevLen = segLengths[(i - 1 + n) % n];
    const nextLen = segLengths[i];
    const d = Math.min(prevLen * 0.42, nextLen * 0.42, maxRadius);
    if (d >= 0.5) {
      trims[i] = d;
      hasAnyFillet = true;
    }
  }

  if (!hasAnyFillet) {
    return contour;
  }

  const trimmed = buildTrimmedSegments(points, segments, segLengths, trims);
  const nextPoints: PathPoint[] = [];

  for (let i = 0; i < n; i++) {
    const curr = points[i];
    const inSeg = trimmed[(i - 1 + n) % n];
    const outSeg = trimmed[i];

    if (trims[i] <= 0) {
      nextPoints.push({
        id: curr.id,
        anchor: { ...curr.anchor },
        handleIn: inSeg.hIn ? { ...inSeg.hIn } : null,
        handleOut: outSeg.hOut ? { ...outSeg.hOut } : null,
        type: curr.type,
      });
      continue;
    }

    const ptA = inSeg.endPt;
    const ptB = outSeg.startPt;

    nextPoints.push({
      id: `${curr.id}-fa`,
      anchor: { ...ptA },
      handleIn: inSeg.hIn ? { ...inSeg.hIn } : null,
      handleOut: {
        x: ptA.x + (curr.anchor.x - ptA.x) * KAPPA,
        y: ptA.y + (curr.anchor.y - ptA.y) * KAPPA,
      },
      type: 'smooth',
    });

    nextPoints.push({
      id: `${curr.id}-fb`,
      anchor: { ...ptB },
      handleIn: {
        x: ptB.x + (curr.anchor.x - ptB.x) * KAPPA,
        y: ptB.y + (curr.anchor.y - ptB.y) * KAPPA,
      },
      handleOut: outSeg.hOut ? { ...outSeg.hOut } : null,
      type: 'smooth',
    });
  }

  return {
    ...contour,
    points: nextPoints,
  };
}

/**
 * Detecta curvas fechadas com cantos agudos/internos (< 115°) e esculpe entalhes
 * sutis de ink-trap proporcionais a `depthRatio`.
 */
export function applyContourInkTrap(contour: Contour, depthRatio: number): Contour {
  if (!contour.closed || contour.points.length < 3 || depthRatio <= 0.01) {
    return contour;
  }

  const ratio = clamp(depthRatio, 0, 1);
  const points = contour.points;
  const n = points.length;
  const cw = isClockwise(contour);

  const segments: CubicSegment[] = [];
  const segLengths: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const seg = pairToCubicSegment(a.anchor, a.handleOut, b.anchor, b.handleIn);
    segments.push(seg);
    segLengths.push(
      isLinearSegment(seg) ? distanceVec2(a.anchor, b.anchor) : approximateCubicLength(seg, 12)
    );
  }

  const trims: number[] = new Array<number>(n).fill(0);
  const notchTips: Array<Vec2 | null> = new Array<Vec2 | null>(n).fill(null);
  let hasAnyTrap = false;

  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];
    const dirs = getVertexDirections(prev, curr, next);
    if (!dirs) continue;

    const angleDeg = (dirs.angleRad * 180) / Math.PI;
    if (angleDeg <= 8 || angleDeg >= 115) {
      continue;
    }

    const prevLen = segLengths[(i - 1 + n) % n];
    const nextLen = segLengths[i];
    if (prevLen < 4 || nextLen < 4) {
      continue;
    }

    const trim = Math.min(prevLen * 0.22, nextLen * 0.22, 16 * ratio);
    const baseDepth = Math.min(prevLen * 0.28, nextLen * 0.28, 28 * ratio);
    if (trim < 0.8 || baseDepth < 0.8) {
      continue;
    }

    const eIn: Vec2 = { x: -dirs.uPrev.x, y: -dirs.uPrev.y };
    const eOut: Vec2 = dirs.uNext;
    const cross = eIn.x * eOut.y - eIn.y * eOut.x;
    const isInner = cw ? cross > 0 : cross < 0;

    const bisRaw: Vec2 = {
      x: dirs.uPrev.x + dirs.uNext.x,
      y: dirs.uPrev.y + dirs.uNext.y,
    };
    const bisLen = Math.hypot(bisRaw.x, bisRaw.y);
    if (bisLen <= EPSILON) continue;
    const bis: Vec2 = { x: bisRaw.x / bisLen, y: bisRaw.y / bisLen };

    // Direção apontando para dentro da massa sólida de tinta
    const flip = cw ? isInner : !isInner;
    const inwardDir: Vec2 = flip ? { x: -bis.x, y: -bis.y } : bis;
    const notchDepth = isInner ? baseDepth : baseDepth * 0.65;

    trims[i] = trim;
    notchTips[i] = {
      x: curr.anchor.x + inwardDir.x * notchDepth,
      y: curr.anchor.y + inwardDir.y * notchDepth,
    };
    hasAnyTrap = true;
  }

  if (!hasAnyTrap) {
    return contour;
  }

  const trimmed = buildTrimmedSegments(points, segments, segLengths, trims);
  const nextPoints: PathPoint[] = [];

  for (let i = 0; i < n; i++) {
    const curr = points[i];
    const inSeg = trimmed[(i - 1 + n) % n];
    const outSeg = trimmed[i];
    const tip = notchTips[i];

    if (trims[i] <= 0 || !tip) {
      nextPoints.push({
        id: curr.id,
        anchor: { ...curr.anchor },
        handleIn: inSeg.hIn ? { ...inSeg.hIn } : null,
        handleOut: outSeg.hOut ? { ...outSeg.hOut } : null,
        type: curr.type,
      });
      continue;
    }

    nextPoints.push({
      id: `${curr.id}-ta`,
      anchor: { ...inSeg.endPt },
      handleIn: inSeg.hIn ? { ...inSeg.hIn } : null,
      handleOut: null,
      type: 'corner',
    });

    nextPoints.push({
      id: `${curr.id}-tip`,
      anchor: { ...tip },
      handleIn: null,
      handleOut: null,
      type: 'corner',
    });

    nextPoints.push({
      id: `${curr.id}-tb`,
      anchor: { ...outSeg.startPt },
      handleIn: null,
      handleOut: outSeg.hOut ? { ...outSeg.hOut } : null,
      type: 'corner',
    });
  }

  return {
    ...contour,
    points: nextPoints,
  };
}

function getBaseStrokeWidthLocal(stroke: SkeletonStroke, dna: TypefaceDNA): number {
  if (stroke.widthOverride !== undefined) {
    return stroke.widthOverride;
  }
  if (stroke.role === 'diacritic') {
    return dna.stroke.stemWidth * 0.85;
  }
  return dna.stroke.stemWidth;
}

function computeLocalModuleWidth(
  tangent: Vec2,
  baseWidth: number,
  dna: TypefaceDNA,
  nodeWidthScale: number,
  stressAngleDegrees?: number
): number {
  const angle = stressAngleDegrees ?? dna.stroke.stressAngle;
  const stressRad = (angle * Math.PI) / 180;
  const verticalAxis: Vec2 = { x: Math.sin(stressRad), y: Math.cos(stressRad) };
  const dot = tangent.x * verticalAxis.x + tangent.y * verticalAxis.y;
  const vertFactor = Math.min(1, dot * dot);
  const horizFactor = 1 - vertFactor;
  const effectiveHorizRatio = Math.max(
    0.05,
    dna.stroke.horizontalRatio * (1 - dna.optical.horizontalOpticalCompensation)
  );
  const ratioMultiplier = Math.sqrt(
    vertFactor + horizFactor * effectiveHorizRatio * effectiveHorizRatio
  );
  return Math.max(2, baseWidth * nodeWidthScale * ratioMultiplier);
}

function buildDotContour(id: string, cx: number, cy: number, radius: number): Contour {
  const k = radius * KAPPA;
  const contour: Contour = {
    id,
    closed: true,
    points: [
      {
        id: `${id}-top`,
        anchor: { x: cx, y: cy + radius },
        handleIn: { x: cx - k, y: cy + radius },
        handleOut: { x: cx + k, y: cy + radius },
        type: 'symmetric',
      },
      {
        id: `${id}-right`,
        anchor: { x: cx + radius, y: cy },
        handleIn: { x: cx + radius, y: cy + k },
        handleOut: { x: cx + radius, y: cy - k },
        type: 'symmetric',
      },
      {
        id: `${id}-bot`,
        anchor: { x: cx, y: cy - radius },
        handleIn: { x: cx + k, y: cy - radius },
        handleOut: { x: cx - k, y: cy - radius },
        type: 'symmetric',
      },
      {
        id: `${id}-left`,
        anchor: { x: cx - radius, y: cy },
        handleIn: { x: cx - radius, y: cy - k },
        handleOut: { x: cx - radius, y: cy + k },
        type: 'symmetric',
      },
    ],
  };
  return ensureWinding(contour, 'cw');
}

function buildDiamondContour(id: string, cx: number, cy: number, radius: number): Contour {
  const contour: Contour = {
    id,
    closed: true,
    points: [
      {
        id: `${id}-top`,
        anchor: { x: cx, y: cy + radius },
        handleIn: null,
        handleOut: null,
        type: 'corner',
      },
      {
        id: `${id}-right`,
        anchor: { x: cx + radius, y: cy },
        handleIn: null,
        handleOut: null,
        type: 'corner',
      },
      {
        id: `${id}-bot`,
        anchor: { x: cx, y: cy - radius },
        handleIn: null,
        handleOut: null,
        type: 'corner',
      },
      {
        id: `${id}-left`,
        anchor: { x: cx - radius, y: cy },
        handleIn: null,
        handleOut: null,
        type: 'corner',
      },
    ],
  };
  return ensureWinding(contour, 'cw');
}

interface ArcSample {
  dist: number;
  pos: Vec2;
  tangent: Vec2;
  widthScale: number;
  angleOverride?: number;
}

/**
 * Expande um traço de esqueleto em módulos geométricos repetidos (círculos ou losangos)
 * distribuídos uniformemente ao longo do comprimento de arco da linha central.
 */
export function expandStrokeAsModules(
  stroke: SkeletonStroke,
  dna: TypefaceDNA,
  shape: 'dots' | 'diamond'
): Contour[] {
  const { nodes, closed } = stroke;
  if (nodes.length < 2) {
    return [];
  }

  const baseWidth = getBaseStrokeWidthLocal(stroke, dna);
  const density = clamp(dna.style.dotDensity ?? 1.0, 0.4, 2.5);
  const segCount = closed ? nodes.length : nodes.length - 1;
  const subSteps = 20;

  const arcTable: ArcSample[] = [];
  let accumDist = 0;

  for (let i = 0; i < segCount; i++) {
    const n0 = nodes[i];
    const n1 = nodes[(i + 1) % nodes.length];
    const seg = pairToCubicSegment(n0.position, n0.handleOut, n1.position, n1.handleIn);
    const w0 = n0.widthScale ?? 1;
    const w1 = n1.widthScale ?? 1;
    const angleOverride =
      n0.angleOverride ??
      n1.angleOverride ??
      (stroke.role === 'bar' || stroke.role === 'serif' ? 0 : undefined);

    let prevPos = evaluateCubic(seg, 0);
    for (let s = 0; s <= subSteps; s++) {
      if (s === 0 && i > 0) continue;
      const t = s / subSteps;
      const pos = evaluateCubic(seg, t);
      if (s > 0) {
        accumDist += distanceVec2(prevPos, pos);
      }
      prevPos = pos;
      arcTable.push({
        dist: accumDist,
        pos,
        tangent: cubicTangent(seg, t),
        widthScale: w0 + (w1 - w0) * t,
        angleOverride,
      });
    }
  }

  if (arcTable.length === 0) {
    return [];
  }

  const totalLength = accumDist;
  const spacing = Math.max(8, (baseWidth * 1.12) / density);
  const intervals = totalLength <= EPSILON ? 1 : Math.max(1, Math.round(totalLength / spacing));
  const sampleCount = closed ? intervals : intervals + 1;

  const sampleAtDistance = (targetDist: number): ArcSample => {
    if (targetDist <= 0) return arcTable[0];
    if (targetDist >= totalLength) return arcTable[arcTable.length - 1];

    let lo = 0;
    let hi = arcTable.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (arcTable[mid].dist <= targetDist) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const a = arcTable[lo];
    const b = arcTable[hi];
    const span = Math.max(EPSILON, b.dist - a.dist);
    const frac = clamp((targetDist - a.dist) / span, 0, 1);

    return {
      dist: targetDist,
      pos: lerpVec2(a.pos, b.pos, frac),
      tangent: normalizeVec2({
        x: a.tangent.x + (b.tangent.x - a.tangent.x) * frac,
        y: a.tangent.y + (b.tangent.y - a.tangent.y) * frac,
      }),
      widthScale: a.widthScale + (b.widthScale - a.widthScale) * frac,
      angleOverride: a.angleOverride,
    };
  };

  const contours: Contour[] = [];
  for (let k = 0; k < sampleCount; k++) {
    const targetDist =
      totalLength <= EPSILON ? 0 : (k / Math.max(1, intervals)) * totalLength;
    const sample = sampleAtDistance(targetDist);
    const effWidth = computeLocalModuleWidth(
      sample.tangent,
      baseWidth,
      dna,
      sample.widthScale,
      sample.angleOverride
    );
    const radius = Math.max(4, effWidth * 0.44);
    const id = `${stroke.id}-${shape}-${k}`;
    contours.push(
      shape === 'dots'
        ? buildDotContour(id, sample.pos.x, sample.pos.y, radius)
        : buildDiamondContour(id, sample.pos.x, sample.pos.y, radius)
    );
  }

  return contours;
}

/**
 * Aplica cisalhamento horizontal (inclinação itálica ou backslant) a um contorno
 * ao redor de um pivô vertical `pivotY`.
 */
export function applySlantToContour(
  contour: Contour,
  italicAngleDeg: number,
  pivotY: number
): Contour {
  if (Math.abs(italicAngleDeg) <= 0.05) {
    return contour;
  }

  const shear = Math.tan((italicAngleDeg * Math.PI) / 180);
  const slantPt = (pt: Vec2): Vec2 => ({
    x: pt.x + (pt.y - pivotY) * shear,
    y: pt.y,
  });

  return {
    ...contour,
    points: contour.points.map((pt) => ({
      id: pt.id,
      anchor: slantPt(pt.anchor),
      handleIn: pt.handleIn ? slantPt(pt.handleIn) : null,
      handleOut: pt.handleOut ? slantPt(pt.handleOut) : null,
      type: pt.type,
    })),
  };
}
