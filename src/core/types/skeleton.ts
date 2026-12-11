import type { PointType, Vec2 } from './geometry.ts';
import type { StrokeCapStyle, StrokeJoinStyle } from './dna.ts';

/** Papel anatômico do traço dentro de um glifo para regras de contraste e compensação óptica. */
export type StrokeRole =
  | 'stem'
  | 'bar'
  | 'bowl'
  | 'diagonal'
  | 'arch'
  | 'serif'
  | 'terminal'
  | 'diacritic'
  | 'custom';

/**
 * Nó de linha central (ductus) usado antes da expansão para contorno vetorial fechado.
 */
export interface SkeletonNode {
  id: string;
  position: Vec2;
  handleIn: Vec2 | null;
  handleOut: Vec2 | null;
  type: PointType;
  /** Multiplicador local sobre a espessura calculada do traço (padrão 1). */
  widthScale?: number;
  /**
   * Distribuição assimétrica do traço ao redor do esqueleto (0..1, padrão 0.5 = centralizado).
   * 1 coloca toda a massa para o lado esquerdo da tangente; 0 coloca toda para o lado direito.
   */
  distribution?: number;
  /** Ângulo de pena local em graus, quando diferente do ângulo global do DNA. */
  angleOverride?: number;
}

/** Traço de esqueleto paramétrico pertencente a um glifo. */
export interface SkeletonStroke {
  id: string;
  role: StrokeRole;
  closed: boolean;
  nodes: SkeletonNode[];
  /** Largura base explícita que substitui a largura inferida do DNA para este traço. */
  widthOverride?: number;
  capStart?: StrokeCapStyle;
  capEnd?: StrokeCapStyle;
  joinStyle?: StrokeJoinStyle;
}
