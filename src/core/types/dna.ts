/** Estilo estrutural de serifa do projeto tipográfico. */
export type SerifStyle = 'none' | 'slab' | 'bracketed' | 'hairline' | 'wedge';

/** Tratamento das terminações de traços abertos. */
export type TerminalStyle = 'flat' | 'round' | 'angled' | 'teardrop';

/** Formato das extremidades durante expansão de esqueleto para contorno. */
export type StrokeCapStyle = 'butt' | 'round' | 'square';

/** Formato das junções entre segmentos durante expansão de contorno. */
export type StrokeJoinStyle = 'miter' | 'round' | 'bevel';

/** Tratamento visual da expansão do esqueleto (pele/look do traço). */
export type SkeletonLook = 'normal' | 'fillet' | 'ink-trap' | 'dots' | 'diamond';

/** Perfis tipográficos iniciais pré-calibrados para começar um projeto. */
export type TypefaceDNAPreset =
  | 'geometric-sans'
  | 'humanist-sans'
  | 'editorial-serif'
  | 'display-bold';

/**
 * DNA paramétrico global de uma família tipográfica.
 * Governa proporções, espessura, contraste caligráfico, compensações ópticas e ritmo de espaçamento.
 */
export interface TypefaceDNA {
  metrics: {
    unitsPerEm: number;
    ascender: number;
    capHeight: number;
    xHeight: number;
    baseline: number;
    descender: number;
  };
  stroke: {
    /** Largura base das hastes verticais principais (ex.: 'H', 'I', 'n'). */
    stemWidth: number;
    /** Razão da espessura horizontal sobre a vertical (ex.: 0.85 = leve contraste; 0.30 = alto contraste). */
    horizontalRatio: number;
    /** Ângulo do eixo caligráfico em graus (0 = modulação vertical pura). */
    stressAngle: number;
    /** Intensidade geral de modulação/contraste entre traços grossos e finos (0 a 1). */
    contrast: number;
    capStyle: StrokeCapStyle;
    joinStyle: StrokeJoinStyle;
  };
  proportions: {
    /** Fator de largura horizontal em relação ao padrão clássico (1 = normal, <1 condensada, >1 expandida). */
    widthFactor: number;
    /** Abertura de terminações em glifos como 'c', 'e', 's', 'a' (0 = fechada, 1 = aberta). */
    aperture: number;
    /** Fator de arredondamento e superelipticidade dos bojos (0 = reto/quadrado, 1 = circular). */
    roundness: number;
    /** Equilíbrio interno dos vazados (counters) em relação à massa do traço. */
    counterBalance: number;
  };
  style: {
    serifStyle: SerifStyle;
    serifSize: number;
    serifBracket: number;
    terminalStyle: TerminalStyle;
    terminalAngle: number;
    italicAngle: number;
    look?: SkeletonLook;
    filletRadius?: number;
    dotDensity?: number;
  };
  optical: {
    /** Percentual da altura-x aplicado como overshoot acima/abaixo das linhas guia em curvas e pontas. */
    overshootRatio: number;
    /** Compensação óptica adicional aplicada a barras horizontais para parecerem ter o mesmo peso das verticais. */
    horizontalOpticalCompensation: number;
    /** Percentual de afinamento em junções densas (ex.: encontro de arco e haste em 'n', 'b', 'p'). */
    junctionThinning: number;
    /** Profundidade de ink traps em junções agudas (0 = sem ink trap). */
    inkTrapDepth: number;
  };
  spacing: {
    /** Sidebearing padrão para hastes retas verticais (ex.: lado esquerdo do 'H'). */
    baseSidebearing: number;
    /** Multiplicador aplicado a bordas arredondadas para equilibrar área branca óptica (ex.: 0.65). */
    roundSidebearingFactor: number;
    /** Ajuste global de espaçamento adicionado a todos os avanços. */
    tracking: number;
  };
  diacritics?: {
    /** Escala dos acentos combinantes (0.6..1.5, padrão 1.0). */
    markScale: number;
    /** Ajuste vertical de distância entre letra base e acento em unidades de fonte (padrão 0). */
    markGap: number;
  };
}
