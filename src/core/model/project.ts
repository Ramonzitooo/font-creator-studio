import type { SerifStyle, SkeletonLook, TypefaceDNA, TypefaceDNAPreset } from '../types/dna.ts';
import type {
  Anchor,
  ComponentInstance,
  FontProject,
  Glyph,
  GlyphCategory,
  GlyphEditMode,
  GlyphMetrics,
} from '../types/glyph.ts';
import type { Contour } from '../types/geometry.ts';
import type { SkeletonStroke } from '../types/skeleton.ts';
import { LATIN_DERIVATION_MAP } from '../rules/derivation.ts';

const PRESET_DNA_MAP: Record<TypefaceDNAPreset, TypefaceDNA> = {
  'geometric-sans': {
    metrics: {
      unitsPerEm: 1000,
      ascender: 800,
      capHeight: 700,
      xHeight: 520,
      baseline: 0,
      descender: -200,
    },
    stroke: {
      stemWidth: 84,
      horizontalRatio: 0.92,
      stressAngle: 0,
      contrast: 0.12,
      capStyle: 'butt',
      joinStyle: 'miter',
    },
    proportions: {
      widthFactor: 1.0,
      aperture: 0.55,
      roundness: 0.95,
      counterBalance: 0.6,
    },
    style: {
      serifStyle: 'none',
      serifSize: 0,
      serifBracket: 0,
      terminalStyle: 'flat',
      terminalAngle: 0,
      italicAngle: 0,
      look: 'normal',
      filletRadius: 0,
      dotDensity: 1.0,
    },
    optical: {
      overshootRatio: 0.025,
      horizontalOpticalCompensation: 0.06,
      junctionThinning: 0.12,
      inkTrapDepth: 0,
    },
    spacing: {
      baseSidebearing: 65,
      roundSidebearingFactor: 0.65,
      tracking: 0,
    },
    diacritics: {
      markScale: 1.0,
      markGap: 0,
    },
  },
  'humanist-sans': {
    metrics: {
      unitsPerEm: 1000,
      ascender: 800,
      capHeight: 700,
      xHeight: 500,
      baseline: 0,
      descender: -200,
    },
    stroke: {
      stemWidth: 82,
      horizontalRatio: 0.78,
      stressAngle: 12,
      contrast: 0.32,
      capStyle: 'butt',
      joinStyle: 'round',
    },
    proportions: {
      widthFactor: 0.95,
      aperture: 0.78,
      roundness: 0.72,
      counterBalance: 0.58,
    },
    style: {
      serifStyle: 'none',
      serifSize: 0,
      serifBracket: 0,
      terminalStyle: 'angled',
      terminalAngle: 15,
      italicAngle: 0,
      look: 'normal',
      filletRadius: 0,
      dotDensity: 1.0,
    },
    optical: {
      overshootRatio: 0.028,
      horizontalOpticalCompensation: 0.05,
      junctionThinning: 0.15,
      inkTrapDepth: 0.05,
    },
    spacing: {
      baseSidebearing: 60,
      roundSidebearingFactor: 0.65,
      tracking: 0,
    },
    diacritics: {
      markScale: 1.0,
      markGap: 0,
    },
  },
  'editorial-serif': {
    metrics: {
      unitsPerEm: 1000,
      ascender: 800,
      capHeight: 700,
      xHeight: 470,
      baseline: 0,
      descender: -200,
    },
    stroke: {
      stemWidth: 88,
      horizontalRatio: 0.38,
      stressAngle: 18,
      contrast: 0.78,
      capStyle: 'butt',
      joinStyle: 'miter',
    },
    proportions: {
      widthFactor: 0.94,
      aperture: 0.62,
      roundness: 0.78,
      counterBalance: 0.55,
    },
    style: {
      serifStyle: 'bracketed',
      serifSize: 46,
      serifBracket: 0.45,
      terminalStyle: 'teardrop',
      terminalAngle: 18,
      italicAngle: 0,
      look: 'normal',
      filletRadius: 0,
      dotDensity: 1.0,
    },
    optical: {
      overshootRatio: 0.03,
      horizontalOpticalCompensation: 0.04,
      junctionThinning: 0.18,
      inkTrapDepth: 0.08,
    },
    spacing: {
      baseSidebearing: 62,
      roundSidebearingFactor: 0.62,
      tracking: 0,
    },
    diacritics: {
      markScale: 1.0,
      markGap: 0,
    },
  },
  'display-bold': {
    metrics: {
      unitsPerEm: 1000,
      ascender: 820,
      capHeight: 720,
      xHeight: 550,
      baseline: 0,
      descender: -180,
    },
    stroke: {
      stemWidth: 132,
      horizontalRatio: 0.74,
      stressAngle: 0,
      contrast: 0.4,
      capStyle: 'butt',
      joinStyle: 'miter',
    },
    proportions: {
      widthFactor: 1.06,
      aperture: 0.45,
      roundness: 0.88,
      counterBalance: 0.52,
    },
    style: {
      serifStyle: 'none',
      serifSize: 0,
      serifBracket: 0,
      terminalStyle: 'flat',
      terminalAngle: 0,
      italicAngle: 0,
      look: 'normal',
      filletRadius: 0,
      dotDensity: 1.0,
    },
    optical: {
      overshootRatio: 0.032,
      horizontalOpticalCompensation: 0.08,
      junctionThinning: 0.22,
      inkTrapDepth: 0.15,
    },
    spacing: {
      baseSidebearing: 48,
      roundSidebearingFactor: 0.6,
      tracking: -10,
    },
    diacritics: {
      markScale: 1.0,
      markGap: 0,
    },
  },
};

function cloneDNA(dna: TypefaceDNA): TypefaceDNA {
  return {
    metrics: { ...dna.metrics },
    stroke: { ...dna.stroke },
    proportions: { ...dna.proportions },
    style: { ...dna.style },
    optical: { ...dna.optical },
    spacing: { ...dna.spacing },
    diacritics: dna.diacritics ? { ...dna.diacritics } : { markScale: 1.0, markGap: 0 },
  };
}

/** Cria uma cópia isolada de DNA tipográfico a partir de um perfil pré-calibrado. */
export function createDefaultDNA(preset: TypefaceDNAPreset = 'geometric-sans'): TypefaceDNA {
  return cloneDNA(PRESET_DNA_MAP[preset]);
}

function createRng(seed?: number): () => number {
  if (seed === undefined) {
    return () => Math.random();
  }
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Gera uma variação tipográfica coerente do DNA para exploração criativa ("Shuffle").
 * Quando `seed` é fornecido, o resultado é 100% determinístico.
 */
export function shuffleDna(base: TypefaceDNA, seed?: number): TypefaceDNA {
  const rand = createRng(seed);
  const next = cloneDNA(base);

  const rangeInt = (min: number, max: number, step = 1): number => {
    const steps = Math.floor((max - min) / step);
    return min + Math.floor(rand() * (steps + 1)) * step;
  };
  const rangeFloat = (min: number, max: number, decimals = 2): number => {
    const val = min + rand() * (max - min);
    return Number(val.toFixed(decimals));
  };

  next.stroke.stemWidth = rangeInt(48, 146, 2);
  next.stroke.horizontalRatio = rangeFloat(0.35, 0.96, 2);
  next.stroke.contrast = Number(Math.max(0, 1 - next.stroke.horizontalRatio).toFixed(2));

  next.proportions.widthFactor = rangeFloat(0.8, 1.25, 2);
  next.proportions.roundness = rangeFloat(0.25, 1.0, 2);

  const maxXHeight = Math.min(580, next.metrics.capHeight - 80);
  next.metrics.xHeight = rangeInt(440, Math.max(440, maxXHeight), 5);

  // ~40% itálico controlado (6..14°), ~60% romano (0°)
  next.style.italicAngle = rand() < 0.4 ? rangeInt(6, 14, 1) : 0;

  // Serifa equilibrada (~50% sans, ~50% serifada)
  const serifPool: SerifStyle[] = ['none', 'none', 'none', 'none', 'slab', 'bracketed', 'hairline', 'wedge'];
  const serifStyle = serifPool[Math.floor(rand() * serifPool.length)];
  next.style.serifStyle = serifStyle;
  next.style.serifSize = serifStyle === 'none' ? 0 : rangeInt(26, 62, 2);

  // Look / pele do esqueleto
  const lookPool: SkeletonLook[] = ['normal', 'normal', 'normal', 'fillet', 'fillet', 'ink-trap', 'dots', 'diamond'];
  const look = lookPool[Math.floor(rand() * lookPool.length)];
  next.style.look = look;
  next.style.filletRadius = look === 'fillet' ? rangeFloat(0.25, 0.85, 2) : 0;
  next.style.dotDensity = look === 'dots' || look === 'diamond' ? rangeFloat(0.85, 1.35, 2) : 1.0;
  if (look === 'ink-trap') {
    next.optical.inkTrapDepth = rangeFloat(0.18, 0.35, 2);
  }

  return next;
}

export interface CreateGlyphInput {
  id?: string;
  name: string;
  unicode?: number | null;
  character?: string | null;
  category?: GlyphCategory;
  editMode?: GlyphEditMode;
  isSeed?: boolean;
  derivedFrom?: string[];
  skeleton?: SkeletonStroke[];
  contours?: Contour[];
  components?: ComponentInstance[];
  anchors?: Anchor[];
  metrics?: Partial<GlyphMetrics>;
}

/** Constrói um objeto `Glyph` completo preenchendo metadados e métricas padrão quando omitidos. */
export function createGlyph(input: CreateGlyphInput): Glyph {
  const rule = LATIN_DERIVATION_MAP[input.name];
  const inferredChar =
    input.character !== undefined
      ? input.character
      : rule?.character ?? (input.name.length === 1 ? input.name : null);
  const inferredUnicode =
    input.unicode !== undefined
      ? input.unicode
      : rule?.unicode ?? (inferredChar ? inferredChar.codePointAt(0) ?? null : null);

  return {
    id: input.id ?? `glyph-${input.name}`,
    name: input.name,
    unicode: inferredUnicode,
    character: inferredChar,
    category: input.category ?? rule?.category ?? 'custom',
    editMode: input.editMode ?? 'parametric',
    isSeed: input.isSeed ?? false,
    derivedFrom: input.derivedFrom ? [...input.derivedFrom] : [],
    skeleton: input.skeleton ? [...input.skeleton] : [],
    contours: input.contours ? [...input.contours] : [],
    components: input.components ? [...input.components] : [],
    anchors: input.anchors ? [...input.anchors] : [],
    metrics: {
      advanceWidth: input.metrics?.advanceWidth ?? 600,
      leftSidebearing: input.metrics?.leftSidebearing ?? 65,
      rightSidebearing: input.metrics?.rightSidebearing ?? 65,
    },
  };
}

export interface CreateFontProjectInput {
  id?: string;
  familyName: string;
  styleName?: string;
  preset?: TypefaceDNAPreset;
  designer?: string;
  description?: string;
}

/** Inicializa um novo projeto de fonte com schema v1 e DNA paramétrico configurado. */
export function createFontProject(input: CreateFontProjectInput): FontProject {
  const now = new Date().toISOString();
  const slug = input.familyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'font';

  return {
    schemaVersion: 1,
    metadata: {
      id: input.id ?? `project-${slug}`,
      familyName: input.familyName,
      styleName: input.styleName ?? 'Regular',
      version: '0.1.0',
      ...(input.designer !== undefined ? { designer: input.designer } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      createdAt: now,
      updatedAt: now,
    },
    dna: createDefaultDNA(input.preset ?? 'geometric-sans'),
    glyphs: {},
    kerning: [],
  };
}

/** Serializa um projeto completo de fonte em JSON formatado. */
export function serializeProject(project: FontProject): string {
  return JSON.stringify(project, null, 2);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Desserializa e valida a estrutura mínima de um projeto de fonte salvo em JSON. */
export function deserializeProject(json: string): FontProject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('JSON de projeto inválido: falha ao interpretar sintaxe.');
  }

  if (!isPlainRecord(parsed)) {
    throw new Error('Estrutura de projeto inválida: objeto raiz esperado.');
  }

  if (parsed.schemaVersion !== 1) {
    throw new Error(
      `Versão de schema não suportada (${String(parsed.schemaVersion)}). Esperado schemaVersion = 1.`
    );
  }

  if (!isPlainRecord(parsed.metadata) || typeof parsed.metadata.familyName !== 'string') {
    throw new Error('Metadados de projeto inválidos: metadata.familyName ausente.');
  }

  const requiredDnaSections = ['metrics', 'stroke', 'proportions', 'style', 'optical', 'spacing'];
  if (!isPlainRecord(parsed.dna)) {
    throw new Error('Estrutura de projeto inválida: seção dna ausente.');
  }
  for (const section of requiredDnaSections) {
    if (!isPlainRecord(parsed.dna[section])) {
      throw new Error(`Estrutura de projeto inválida: seção dna.${section} ausente.`);
    }
  }

  if (!isPlainRecord(parsed.glyphs)) {
    throw new Error('Estrutura de projeto inválida: mapa glyphs ausente.');
  }

  if (!Array.isArray(parsed.kerning)) {
    throw new Error('Estrutura de projeto inválida: lista kerning ausente.');
  }

  return parsed as unknown as FontProject;
}
