/** Ponto ou vetor bidimensional no sistema de coordenadas Y-up (baseline = 0). */
export interface Vec2 {
  x: number;
  y: number;
}

/** Caixa delimitadora alinhada aos eixos de uma curva, contorno ou glifo. */
export interface BoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

/**
 * Matriz de transformação afim 2D:
 * x' = a * x + c * y + tx
 * y' = b * x + d * y + ty
 */
export interface TransformMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

/** Matriz identidade 2D sem escala, rotação ou translação. */
export const IDENTITY_MATRIX: TransformMatrix = {
  a: 1,
  b: 0,
  c: 0,
  d: 1,
  tx: 0,
  ty: 0,
};

/**
 * Comportamento das alças de Bézier de um nó:
 * - `corner`: alças independentes (ângulo livre).
 * - `smooth`: alças colineares com comprimentos independentes.
 * - `symmetric`: alças colineares e espelhadas com exatamente o mesmo comprimento.
 */
export type PointType = 'corner' | 'smooth' | 'symmetric';

/**
 * Nó atômico de um contorno vetorial.
 * As alças (`handleIn`, `handleOut`) usam coordenadas absolutas no espaço do glifo.
 */
export interface PathPoint {
  id: string;
  anchor: Vec2;
  handleIn: Vec2 | null;
  handleOut: Vec2 | null;
  type: PointType;
}

/** Contorno vetorial fechado (ou aberto durante construção) composto por nós de Bézier. */
export interface Contour {
  id: string;
  closed: boolean;
  points: PathPoint[];
}

/** Segmento cúbico de Bézier explícito com quatro pontos de controle absolutos. */
export interface CubicSegment {
  p0: Vec2;
  p1: Vec2;
  p2: Vec2;
  p3: Vec2;
}
