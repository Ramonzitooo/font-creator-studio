import type { StrokeCapStyle, TypefaceDNA } from '../types/dna.ts';
import type { Contour, PathPoint, Vec2 } from '../types/geometry.ts';
import type { SkeletonStroke } from '../types/skeleton.ts';
import {
  cubicNormal,
  cubicTangent,
  distanceVec2,
  evaluateCubic,
  isLinearSegment,
  pairToCubicSegment,
} from './bezier.ts';
import { ensureWinding, normalizeGlyphContours } from './winding.ts';
import {
  applyContourFillet,
  applyContourInkTrap,
  expandStrokeAsModules,
} from './skeleton-looks.ts';

const KAPPA = 0.5522847498307936;

export interface StrokeExpandOptions {
  samplesPerSegment?: number;
}

interface SampledRailPoint {
  position: Vec2;
  tangent: Vec2;
  normal: Vec2;
  left: Vec2;
  right: Vec2;
  width: number;
}

function getBaseStrokeWidth(stroke: SkeletonStroke, dna: TypefaceDNA): number {
  if (stroke.widthOverride !== undefined) {
    return stroke.widthOverride;
  }
  if (stroke.role === 'diacritic') {
    return dna.stroke.stemWidth * 0.85;
  }
  return dna.stroke.stemWidth;
}

/**
 * Calcula a espessura efetiva do traço conforme o ângulo da tangente,
 * aplicando eixo caligráfico (`stressAngle`), razão horizontal e compensação óptica.
 */
export function computeEffectiveStrokeWidth(
  tangent: Vec2,
  baseWidth: number,
  dna: TypefaceDNA,
  nodeWidthScale = 1,
  stressAngleDegrees?: number
): number {
  const angle = stressAngleDegrees ?? dna.stroke.stressAngle;
  const stressRad = (angle * Math.PI) / 180;
  // Vetor do eixo de traço vertical (stressAngle = 0 -> (0, 1))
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

  return Math.max(0.5, baseWidth * nodeWidthScale * ratioMultiplier);
}

function makeCornerPoint(id: string, anchor: Vec2): PathPoint {
  return {
    id,
    anchor: { ...anchor },
    handleIn: null,
    handleOut: null,
    type: 'corner',
  };
}

function addScaledVec(base: Vec2, dir: Vec2, scale: number): Vec2 {
  return {
    x: base.x + dir.x * scale,
    y: base.y + dir.y * scale,
  };
}

function sampleStrokeRails(
  stroke: SkeletonStroke,
  dna: TypefaceDNA,
  samplesPerSegment: number
): SampledRailPoint[] {
  const { nodes, closed } = stroke;
  if (nodes.length < 2) return [];

  const baseWidth = getBaseStrokeWidth(stroke, dna);
  const segCount = closed ? nodes.length : nodes.length - 1;
  const samples: SampledRailPoint[] = [];

  for (let i = 0; i < segCount; i++) {
    const n0 = nodes[i];
    const n1 = nodes[(i + 1) % nodes.length];
    const seg = pairToCubicSegment(n0.position, n0.handleOut, n1.position, n1.handleIn);

    const w0 = n0.widthScale ?? 1;
    const w1 = n1.widthScale ?? 1;
    const d0 = n0.distribution ?? 0.5;
    const d1 = n1.distribution ?? 0.5;

    const uniformProps = Math.abs(w0 - w1) < 1e-4 && Math.abs(d0 - d1) < 1e-4;
    const steps = isLinearSegment(seg) && uniformProps ? 1 : Math.max(2, samplesPerSegment);
    const isLastSegment = i === segCount - 1;

    for (let s = 0; s <= steps; s++) {
      // Evita duplicar vértices na emenda entre segmentos; em traços fechados omite t=1 final.
      if (s === 0 && i > 0) continue;
      if (s === steps && closed && isLastSegment) continue;

      const t = s / steps;
      const pos = evaluateCubic(seg, t);
      const tangent = cubicTangent(seg, t);
      const normal = cubicNormal(seg, t);
      const widthScale = w0 + (w1 - w0) * t;
      const distribution = Math.min(1, Math.max(0, d0 + (d1 - d0) * t));
      const angleOverride =
        n0.angleOverride ??
        n1.angleOverride ??
        (stroke.role === 'bar' || stroke.role === 'serif' ? 0 : undefined);
      const width = computeEffectiveStrokeWidth(
        tangent,
        baseWidth,
        dna,
        widthScale,
        angleOverride
      );

      samples.push({
        position: pos,
        tangent,
        normal,
        left: addScaledVec(pos, normal, width * distribution),
        right: addScaledVec(pos, normal, -width * (1 - distribution)),
        width,
      });
    }
  }

  return samples;
}

/** Constrói pontos de extremidade (cap) entre `fromPt` (lado inicial do cap) e `toPt` (lado final). */
function buildCapPoints(
  idPrefix: string,
  fromSample: SampledRailPoint,
  fromPt: Vec2,
  toPt: Vec2,
  outwardTangent: Vec2,
  capStyle: StrokeCapStyle
): { startHandleOut: Vec2 | null; middlePoints: PathPoint[]; endHandleIn: Vec2 | null } {
  if (capStyle === 'butt') {
    return { startHandleOut: null, middlePoints: [], endHandleIn: null };
  }

  if (capStyle === 'square') {
    const ext = fromSample.width * 0.5;
    return {
      startHandleOut: null,
      middlePoints: [
        makeCornerPoint(`${idPrefix}-sq-a`, addScaledVec(fromPt, outwardTangent, ext)),
        makeCornerPoint(`${idPrefix}-sq-b`, addScaledVec(toPt, outwardTangent, ext)),
      ],
      endHandleIn: null,
    };
  }

  // 'round': semicircunferência exata em Bézier cúbica conectando fromPt -> tip -> toPt
  const center: Vec2 = {
    x: (fromPt.x + toPt.x) * 0.5,
    y: (fromPt.y + toPt.y) * 0.5,
  };
  const radius = distanceVec2(fromPt, toPt) * 0.5;
  if (radius <= 1e-4) {
    return { startHandleOut: null, middlePoints: [], endHandleIn: null };
  }

  const fromDir = {
    x: (fromPt.x - center.x) / radius,
    y: (fromPt.y - center.y) / radius,
  };
  const handleDist = radius * KAPPA;
  const tip = addScaledVec(center, outwardTangent, radius);

  const tipPoint: PathPoint = {
    id: `${idPrefix}-round-tip`,
    anchor: tip,
    handleIn: addScaledVec(tip, fromDir, handleDist),
    handleOut: addScaledVec(tip, fromDir, -handleDist),
    type: 'smooth',
  };

  return {
    startHandleOut: addScaledVec(fromPt, outwardTangent, handleDist),
    middlePoints: [tipPoint],
    endHandleIn: addScaledVec(toPt, outwardTangent, handleDist),
  };
}

/**
 * Expande um traço de esqueleto paramétrico em um ou dois contornos vetoriais fechados:
 * - Traço fechado (`closed: true`): retorna dois contornos normalizados (externo CW e vazado interno CCW).
 * - Traço aberto (`closed: false`): retorna um contorno fechado CW com caps aplicados nas extremidades.
 */
export function expandSkeletonStroke(
  stroke: SkeletonStroke,
  dna: TypefaceDNA,
  options: StrokeExpandOptions = {}
): Contour[] {
  const look = dna.style.look ?? 'normal';
  if (look === 'dots' || look === 'diamond') {
    return expandStrokeAsModules(stroke, dna, look).map((c) => ensureWinding(c, 'cw'));
  }

  const samplesPerSegment = options.samplesPerSegment ?? 16;
  const samples = sampleStrokeRails(stroke, dna, samplesPerSegment);
  if (samples.length < 2) {
    return [];
  }

  let contours: Contour[];

  if (stroke.closed) {
    const railA: Contour = {
      id: `${stroke.id}-outer`,
      closed: true,
      points: samples.map((s, idx) => makeCornerPoint(`${stroke.id}-a-${idx}`, s.left)),
    };
    const railB: Contour = {
      id: `${stroke.id}-inner`,
      closed: true,
      points: samples.map((s, idx) => makeCornerPoint(`${stroke.id}-b-${idx}`, s.right)),
    };
    contours = normalizeGlyphContours([railA, railB]);
  } else {
    const capEnd = stroke.capEnd ?? dna.stroke.capStyle;
    const capStart = stroke.capStart ?? dna.stroke.capStyle;

    const first = samples[0];
    const last = samples[samples.length - 1];

    const leftPoints: PathPoint[] = samples.map((s, idx) =>
      makeCornerPoint(`${stroke.id}-l-${idx}`, s.left)
    );
    const rightPoints: PathPoint[] = [...samples]
      .reverse()
      .map((s, idx) => makeCornerPoint(`${stroke.id}-r-${idx}`, s.right));

    const endCap = buildCapPoints(
      `${stroke.id}-end`,
      last,
      last.left,
      last.right,
      last.tangent,
      capEnd
    );
    const startCap = buildCapPoints(
      `${stroke.id}-start`,
      first,
      first.right,
      first.left,
      { x: -first.tangent.x, y: -first.tangent.y },
      capStart
    );

    // Conecta alças dos caps diretamente nos nós terminais dos trilhos
    const lastLeft = leftPoints[leftPoints.length - 1];
    const firstRight = rightPoints[0];
    const lastRight = rightPoints[rightPoints.length - 1];
    const firstLeft = leftPoints[0];

    lastLeft.handleOut = endCap.startHandleOut;
    firstRight.handleIn = endCap.endHandleIn;
    lastRight.handleOut = startCap.startHandleOut;
    firstLeft.handleIn = startCap.endHandleIn;

    const allPoints: PathPoint[] = [
      ...leftPoints,
      ...endCap.middlePoints,
      ...rightPoints,
      ...startCap.middlePoints,
    ];

    const expanded: Contour = {
      id: `${stroke.id}-expanded`,
      closed: true,
      points: allPoints,
    };

    contours = [ensureWinding(expanded, 'cw')];
  }

  const filletRadius = dna.style.filletRadius ?? 0;
  if (look === 'fillet' || filletRadius > 0.01) {
    const effectiveFillet = look === 'fillet' ? (filletRadius > 0.01 ? filletRadius : 0.45) : filletRadius;
    contours = contours.map((c) => applyContourFillet(c, effectiveFillet));
  }

  if (look === 'ink-trap') {
    const trapDepth = dna.optical.inkTrapDepth > 0.01 ? dna.optical.inkTrapDepth : 0.25;
    contours = contours.map((c) => applyContourInkTrap(c, trapDepth));
  }

  return contours;
}
