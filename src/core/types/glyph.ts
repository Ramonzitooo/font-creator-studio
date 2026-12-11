import type { Contour, Vec2 } from './geometry.ts';
import type { SkeletonStroke } from './skeleton.ts';
import type { TypefaceDNA } from './dna.ts';

/** Ponto de ancoragem nomeado (ex.: 'top' para posicionamento automático de acentos). */
export interface Anchor {
  name: string;
  x: number;
  y: number;
}

/** Instância reutilizável de outro glifo ou componente (inspirado em Glyphr Studio / Fontra). */
export interface ComponentInstance {
  id: string;
  refGlyphName: string;
  offset: Vec2;
  scale?: Vec2;
  rotation?: number;
  anchorAttach?: {
    baseAnchor: string;
    markAnchor: string;
  };
}

/** Classificação funcional do glifo no conjunto de caracteres. */
export type GlyphCategory =
  | 'uppercase'
  | 'lowercase'
  | 'numeral'
  | 'punctuation'
  | 'diacritic'
  | 'symbol'
  | 'custom';

/**
 * Modo de edição ativo de um glifo:
 * - `parametric`: governado pelos traços de esqueleto + DNA.
 * - `outline`: convertido para edição livre de nós nos contornos.
 * - `hybrid`: combina traços de esqueleto com ajustes diretos em contornos.
 */
export type GlyphEditMode = 'parametric' | 'outline' | 'hybrid';

/** Métricas horizontais padrão OpenType de um glifo. */
export interface GlyphMetrics {
  advanceWidth: number;
  leftSidebearing: number;
  rightSidebearing: number;
}

/** Representação completa de um caractere/glifo no projeto. */
export interface Glyph {
  id: string;
  name: string;
  unicode: number | null;
  character: string | null;
  category: GlyphCategory;
  editMode: GlyphEditMode;
  /** Marca se o glifo faz parte das 3–5 letras-semente iniciais do projeto. */
  isSeed: boolean;
  /** Lista de nomes de glifos-semente dos quais este caractere deriva regras/DNA. */
  derivedFrom: string[];
  skeleton: SkeletonStroke[];
  contours: Contour[];
  components: ComponentInstance[];
  anchors: Anchor[];
  metrics: GlyphMetrics;
}

/** Ajuste de kerning entre um par específico de glifos. */
export interface KernPair {
  left: string;
  right: string;
  value: number;
}

/** Metadados descritivos da família tipográfica em desenvolvimento. */
export interface FontProjectMetadata {
  id: string;
  familyName: string;
  styleName: string;
  version: string;
  designer?: string;
  description?: string;
  license?: string;
  copyright?: string;
  weightClass?: number;
  createdAt: string;
  updatedAt: string;
}

/** Raiz serializável do projeto de fonte (schema v1). */
export interface FontProject {
  schemaVersion: 1;
  metadata: FontProjectMetadata;
  dna: TypefaceDNA;
  glyphs: Record<string, Glyph>;
  kerning: KernPair[];
}
