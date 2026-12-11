import type { StrokeCapStyle, TypefaceDNA } from '../types/dna.ts';
import type { Vec2 } from '../types/geometry.ts';
import type { SkeletonNode, SkeletonStroke, StrokeRole } from '../types/skeleton.ts';

const CIRCLE_KAPPA = 0.5522847498307936;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Converte o parâmetro `roundness` (0..1) em fator de alça superelíptico:
 * 1.0 = elipse circular padrão (0.5523); 0.0 = curva mais quadrada/tensa (0.85).
 */
export function getSuperellipseKappa(roundness: number): number {
  return 0.85 - clamp01(roundness) * (0.85 - CIRCLE_KAPPA);
}

export interface LineStrokeOptions {
  widthOverride?: number;
  widthScaleStart?: number;
  widthScaleEnd?: number;
  distribution?: number;
  capStart?: StrokeCapStyle;
  capEnd?: StrokeCapStyle;
}

/** Cria um traço retilíneo simples entre dois pontos no esqueleto. */
export function createLineStroke(
  id: string,
  role: StrokeRole,
  p0: Vec2,
  p1: Vec2,
  options: LineStrokeOptions = {}
): SkeletonStroke {
  return {
    id,
    role,
    closed: false,
    widthOverride: options.widthOverride,
    capStart: options.capStart,
    capEnd: options.capEnd,
    nodes: [
      {
        id: `${id}-n0`,
        position: { ...p0 },
        handleIn: null,
        handleOut: null,
        type: 'corner',
        widthScale: options.widthScaleStart,
        distribution: options.distribution,
      },
      {
        id: `${id}-n1`,
        position: { ...p1 },
        handleIn: null,
        handleOut: null,
        type: 'corner',
        widthScale: options.widthScaleEnd,
        distribution: options.distribution,
      },
    ],
  };
}

/** Cria um traço curvo único elevando um ponto de controle quadrático para Bézier cúbica. */
export function createQuadraticLikeArcStroke(
  id: string,
  role: StrokeRole,
  p0: Vec2,
  ctrl: Vec2,
  p1: Vec2,
  options: LineStrokeOptions = {}
): SkeletonStroke {
  const c1: Vec2 = {
    x: p0.x + (2 / 3) * (ctrl.x - p0.x),
    y: p0.y + (2 / 3) * (ctrl.y - p0.y),
  };
  const c2: Vec2 = {
    x: p1.x + (2 / 3) * (ctrl.x - p1.x),
    y: p1.y + (2 / 3) * (ctrl.y - p1.y),
  };

  return {
    id,
    role,
    closed: false,
    widthOverride: options.widthOverride,
    capStart: options.capStart,
    capEnd: options.capEnd,
    nodes: [
      {
        id: `${id}-n0`,
        position: { ...p0 },
        handleIn: null,
        handleOut: c1,
        type: 'corner',
        widthScale: options.widthScaleStart,
        distribution: options.distribution,
      },
      {
        id: `${id}-n1`,
        position: { ...p1 },
        handleIn: c2,
        handleOut: null,
        type: 'corner',
        widthScale: options.widthScaleEnd,
        distribution: options.distribution,
      },
    ],
  };
}

/** Cria um bojo fechado paramétrico (ex.: `O`, `o`, `0`) obedecendo `dna.proportions.roundness`. */
export function createOvalStroke(
  id: string,
  role: StrokeRole,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  dna: TypefaceDNA,
  widthOverride?: number
): SkeletonStroke {
  const k = getSuperellipseKappa(dna.proportions.roundness);
  return {
    id,
    role,
    closed: true,
    widthOverride,
    nodes: [
      {
        id: `${id}-top`,
        position: { x: cx, y: cy + ry },
        handleIn: { x: cx - rx * k, y: cy + ry },
        handleOut: { x: cx + rx * k, y: cy + ry },
        type: 'symmetric',
      },
      {
        id: `${id}-right`,
        position: { x: cx + rx, y: cy },
        handleIn: { x: cx + rx, y: cy + ry * k },
        handleOut: { x: cx + rx, y: cy - ry * k },
        type: 'symmetric',
      },
      {
        id: `${id}-bot`,
        position: { x: cx, y: cy - ry },
        handleIn: { x: cx + rx * k, y: cy - ry },
        handleOut: { x: cx - rx * k, y: cy - ry },
        type: 'symmetric',
      },
      {
        id: `${id}-left`,
        position: { x: cx - rx, y: cy },
        handleIn: { x: cx - rx, y: cy - ry * k },
        handleOut: { x: cx - rx, y: cy + ry * k },
        type: 'symmetric',
      },
    ],
  };
}

export interface OpenBowlOptions {
  widthOverride?: number;
  widthScaleStart?: number;
  widthScaleEnd?: number;
  capStart?: StrokeCapStyle;
  capEnd?: StrokeCapStyle;
}

/**
 * Gera um arco elíptico aberto subdividido em segmentos cúbicos de no máximo 90°,
 * modulando a tensão das alças por `dna.proportions.roundness`.
 */
export function createOpenBowlStroke(
  id: string,
  role: StrokeRole,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngleDeg: number,
  endAngleDeg: number,
  dna: TypefaceDNA,
  options: OpenBowlOptions = {}
): SkeletonStroke {
  const totalDeg = endAngleDeg - startAngleDeg;
  const segCount = Math.max(1, Math.ceil(Math.abs(totalDeg) / 90));
  const stepDeg = totalDeg / segCount;
  const roundnessScale = getSuperellipseKappa(dna.proportions.roundness) / CIRCLE_KAPPA;

  const nodes: SkeletonNode[] = [];
  for (let i = 0; i <= segCount; i++) {
    const deg = startAngleDeg + stepDeg * i;
    const rad = (deg * Math.PI) / 180;
    const t = i / segCount;
    const wStart = options.widthScaleStart ?? 1;
    const wEnd = options.widthScaleEnd ?? 1;

    nodes.push({
      id: `${id}-n${i}`,
      position: {
        x: cx + rx * Math.cos(rad),
        y: cy + ry * Math.sin(rad),
      },
      handleIn: null,
      handleOut: null,
      type: i === 0 || i === segCount ? 'corner' : 'smooth',
      widthScale: wStart + (wEnd - wStart) * t,
    });
  }

  for (let i = 0; i < segCount; i++) {
    const a0 = ((startAngleDeg + stepDeg * i) * Math.PI) / 180;
    const a1 = ((startAngleDeg + stepDeg * (i + 1)) * Math.PI) / 180;
    const delta = a1 - a0;
    const alpha = (4 / 3) * Math.tan(delta / 4) * roundnessScale;

    const p0 = nodes[i].position;
    const p3 = nodes[i + 1].position;
    const d0 = { x: -rx * Math.sin(a0), y: ry * Math.cos(a0) };
    const d1 = { x: -rx * Math.sin(a1), y: ry * Math.cos(a1) };

    nodes[i].handleOut = {
      x: p0.x + alpha * d0.x,
      y: p0.y + alpha * d0.y,
    };
    nodes[i + 1].handleIn = {
      x: p3.x - alpha * d1.x,
      y: p3.y - alpha * d1.y,
    };
  }

  return {
    id,
    role,
    closed: false,
    widthOverride: options.widthOverride,
    capStart: options.capStart,
    capEnd: options.capEnd,
    nodes,
  };
}

/**
 * Gera arco de ombro minúsculo (ex.: `n`, `h`, `m`, `r`, ou invertido em `u`),
 * aplicando afinamento óptico na junção com a haste vertical.
 */
export function createArchStroke(
  id: string,
  leftX: number,
  rightX: number,
  bottomY: number,
  topY: number,
  dna: TypefaceDNA,
  inverted = false
): SkeletonStroke {
  const k = getSuperellipseKappa(dna.proportions.roundness);
  const midX = (leftX + rightX) * 0.5;
  const spanY = topY - bottomY;
  const thinScale = Math.max(0.65, 1 - dna.optical.junctionThinning);

  if (!inverted) {
    const shoulderY = topY - spanY * 0.34;
    const shoulderSpan = topY - shoulderY;
    return {
      id,
      role: 'arch',
      closed: false,
      nodes: [
        {
          id: `${id}-attach`,
          position: { x: leftX, y: shoulderY - shoulderSpan * 0.15 },
          handleIn: null,
          handleOut: { x: leftX + (midX - leftX) * 0.42, y: topY },
          type: 'corner',
          widthScale: thinScale,
        },
        {
          id: `${id}-peak`,
          position: { x: midX, y: topY },
          handleIn: { x: midX - (midX - leftX) * k, y: topY },
          handleOut: { x: midX + (rightX - midX) * k, y: topY },
          type: 'smooth',
        },
        {
          id: `${id}-turn`,
          position: { x: rightX, y: shoulderY },
          handleIn: { x: rightX, y: topY - shoulderSpan * (1 - k) },
          handleOut: null,
          type: 'corner',
        },
        {
          id: `${id}-foot`,
          position: { x: rightX, y: bottomY },
          handleIn: null,
          handleOut: null,
          type: 'corner',
        },
      ],
    };
  }

  // Arco invertido para 'u'
  const shoulderY = bottomY + spanY * 0.34;
  const shoulderSpan = shoulderY - bottomY;
  return {
    id,
    role: 'arch',
    closed: false,
    nodes: [
      {
        id: `${id}-head`,
        position: { x: leftX, y: topY },
        handleIn: null,
        handleOut: null,
        type: 'corner',
      },
      {
        id: `${id}-turn`,
        position: { x: leftX, y: shoulderY },
        handleIn: null,
        handleOut: { x: leftX, y: bottomY + shoulderSpan * (1 - k) },
        type: 'corner',
      },
      {
        id: `${id}-valley`,
        position: { x: midX, y: bottomY },
        handleIn: { x: midX - (midX - leftX) * k, y: bottomY },
        handleOut: { x: midX + (rightX - midX) * k, y: bottomY },
        type: 'smooth',
      },
      {
        id: `${id}-attach`,
        position: { x: rightX, y: shoulderY + shoulderSpan * 0.15 },
        handleIn: { x: rightX - (rightX - midX) * 0.42, y: bottomY },
        handleOut: null,
        type: 'corner',
        widthScale: thinScale,
      },
    ],
  };
}

/**
 * Gera barras de serifa horizontais quando `dna.style.serifStyle !== 'none'`.
 * Alinha a borda externa exatamente à linha `y` (para `edge: 'bottom' | 'top'`).
 */
export function createSerifStrokes(
  idPrefix: string,
  x: number,
  y: number,
  dna: TypefaceDNA,
  side: 'both' | 'left' | 'right' = 'both',
  edge: 'bottom' | 'top' = 'bottom'
): SkeletonStroke[] {
  if (dna.style.serifStyle === 'none' || dna.style.serifSize <= 0) {
    return [];
  }

  const halfStem = dna.stroke.stemWidth * 0.5;
  const serifExt = dna.style.serifSize;
  const serifThickness = Math.max(
    6,
    Math.round(dna.stroke.stemWidth * Math.max(0.24, dna.stroke.horizontalRatio * 0.72))
  );
  const centerY =
    edge === 'bottom' ? y + serifThickness * 0.5 : y - serifThickness * 0.5;

  const leftX = side === 'right' ? x - halfStem : x - halfStem - serifExt;
  const rightX = side === 'left' ? x + halfStem : x + halfStem + serifExt;

  return [
    createLineStroke(
      `${idPrefix}-serif`,
      'serif',
      { x: leftX, y: centerY },
      { x: rightX, y: centerY },
      { widthOverride: serifThickness }
    ),
  ];
}
