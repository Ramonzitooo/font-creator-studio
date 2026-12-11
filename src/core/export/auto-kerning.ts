import type { TypefaceDNA } from '../types/dna.ts';
import type { FontProject, Glyph, KernPair } from '../types/glyph.ts';
import { computeContoursBounds } from '../math/bezier.ts';
import { sampleContourPolygon } from '../math/winding.ts';
import { LATIN_DERIVATION_MAP } from '../rules/derivation.ts';
import { estimateOpticalSidebearings } from '../rules/optical.ts';
import { transformContour } from '../model/vector-ops.ts';

export interface AutoKerningOptions {
  /** Intensidade da aproximação óptica sobre o excesso de espaço branco (0..1, padrão 0.75). */
  strength?: number;
  /** Ajuste mínimo absoluto para emitir um par de kerning (padrão 10 unidades). */
  minAdjustment?: number;
  /** Limite máximo negativo permitido por par (padrão -140). */
  maxNegative?: number;
  /** Limite máximo positivo permitido por par (padrão 40). */
  maxPositive?: number;
  /** Passo de arredondamento dos valores de kerning (padrão 5 unidades). */
  snapStep?: number;
  /** Quantidade de faixas horizontais para perfilagem óptica vertical (padrão 28). */
  bands?: number;
}

export interface GlyphSideProfiles {
  leftProfile: Array<number | null>;
  rightProfile: Array<number | null>;
  minY: number;
  maxY: number;
  bands: number;
}

const KERNING_CANDIDATES: ReadonlyArray<[string, string]> = [
  // Maiúsculas com diagonais e aberturas
  ['A', 'V'], ['V', 'A'], ['A', 'W'], ['W', 'A'], ['A', 'T'], ['T', 'A'],
  ['A', 'Y'], ['Y', 'A'], ['L', 'T'], ['L', 'V'], ['L', 'W'], ['L', 'Y'],
  ['F', 'A'], ['P', 'A'], ['R', 'A'], ['K', 'O'], ['K', 'o'],
  // Maiúscula + minúscula
  ['T', 'a'], ['T', 'e'], ['T', 'o'], ['T', 'r'], ['T', 'u'], ['T', 'y'],
  ['T', 'c'], ['T', 's'], ['V', 'a'], ['V', 'e'], ['V', 'o'], ['V', 'u'],
  ['W', 'a'], ['W', 'e'], ['W', 'o'], ['Y', 'a'], ['Y', 'e'], ['Y', 'o'],
  ['F', 'a'], ['F', 'e'], ['F', 'o'], ['P', 'a'], ['P', 'e'], ['P', 'o'],
  ['L', 'a'], ['L', 'o'], ['K', 'a'], ['K', 'e'], ['R', 'o'],
  // Acentos em português após T, V, W, F, P, L, R (evita colisão com acentos agudo/til/circunflexo)
  ['T', 'á'], ['T', 'à'], ['T', 'â'], ['T', 'ã'], ['T', 'é'], ['T', 'ê'],
  ['T', 'ó'], ['T', 'ô'], ['T', 'õ'], ['T', 'ú'], ['T', 'ç'],
  ['V', 'á'], ['V', 'ã'], ['V', 'é'], ['V', 'ó'], ['V', 'ç'],
  ['W', 'á'], ['W', 'é'], ['W', 'ó'],
  ['F', 'á'], ['F', 'ã'], ['F', 'é'], ['F', 'ó'],
  ['P', 'á'], ['P', 'ã'], ['P', 'é'], ['P', 'ó'],
  ['L', 'á'], ['R', 'á'],
  ['A', 'Á'], ['A', 'Ã'], ['V', 'Á'], ['V', 'Ã'], ['T', 'Á'], ['T', 'Ó'],
  // Minúsculas
  ['a', 'v'], ['v', 'a'], ['a', 'w'], ['w', 'a'], ['a', 'y'], ['y', 'a'],
  ['f', 'a'], ['f', 'e'], ['f', 'o'],
  ['r', 'a'], ['r', 'e'], ['r', 'o'],
  ['t', 'a'], ['t', 'e'], ['t', 'o'],
  ['v', 'e'], ['v', 'o'], ['w', 'e'], ['w', 'o'], ['y', 'e'], ['y', 'o'],
  ['k', 'o'], ['k', 'e'],
  // Pontuação
  ['A', '.'], ['F', '.'], ['P', '.'], ['T', '.'], ['V', '.'], ['W', '.'], ['Y', '.'],
  ['A', ','], ['F', ','], ['P', ','], ['T', ','], ['V', ','], ['W', ','], ['Y', ','],
  ['r', '.'], ['v', '.'], ['w', '.'], ['y', '.'],
  ['r', ','], ['v', ','], ['w', ','], ['y', ','],
];

/**
 * Calcula o perfil óptico esquerdo e direito de um glifo em `bands` faixas horizontais.
 * `leftProfile[k]` é a distância da origem x=0 até a tinta mais à esquerda na faixa `k`;
 * `rightProfile[k]` é a distância da tinta mais à direita até `advanceWidth` na faixa `k`.
 */
export function computeGlyphSideProfiles(
  glyph: Glyph,
  dna: TypefaceDNA,
  bands = 28
): GlyphSideProfiles {
  const minY = dna.metrics.descender;
  const maxY = Math.max(dna.metrics.ascender, dna.metrics.capHeight + 180);
  const bandCount = Math.max(8, bands);
  const bandHeight = (maxY - minY) / bandCount;

  const leftProfile: Array<number | null> = new Array(bandCount).fill(null);
  const rightProfile: Array<number | null> = new Array(bandCount).fill(null);

  const recordSample = (x: number, y: number): void => {
    const rawBand = Math.floor((y - minY) / bandHeight);
    if (rawBand < 0 || rawBand >= bandCount) return;

    const lPrev = leftProfile[rawBand];
    if (lPrev === null || x < lPrev) {
      leftProfile[rawBand] = x;
    }

    const rClearance = glyph.metrics.advanceWidth - x;
    const rPrev = rightProfile[rawBand];
    if (rPrev === null || rClearance < rPrev) {
      rightProfile[rawBand] = rClearance;
    }
  };

  for (const contour of glyph.contours) {
    if (!contour.closed || contour.points.length < 3) continue;
    const poly = sampleContourPolygon(contour, 12);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const dy = Math.abs(b.y - a.y);
      const steps = Math.max(1, Math.ceil(dy / Math.max(1, bandHeight * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        recordSample(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      }
    }
  }

  return {
    leftProfile,
    rightProfile,
    minY,
    maxY,
    bands: bandCount,
  };
}

/**
 * Recalibra sidebearings e `advanceWidth` de todos os glifos espaçados do projeto
 * conforme as bordas ópticas do `LATIN_DERIVATION_MAP` (mantendo `space` e marcas combinantes).
 */
export function autoSpaceProject(project: FontProject): FontProject {
  const nextGlyphs: Record<string, Glyph> = {};

  for (const [name, glyph] of Object.entries(project.glyphs)) {
    if (name === 'space' || name.endsWith('comb')) {
      nextGlyphs[name] = glyph;
      continue;
    }

    const bounds = computeContoursBounds(glyph.contours);
    if (!bounds) {
      nextGlyphs[name] = glyph;
      continue;
    }

    const rule = LATIN_DERIVATION_MAP[name];
    const sb = estimateOpticalSidebearings(
      project.dna,
      rule?.leftEdge ?? 'flat',
      rule?.rightEdge ?? 'flat'
    );

    const shiftX = sb.left - bounds.minX;
    const shiftedContours =
      Math.abs(shiftX) > 1e-4
        ? glyph.contours.map((c) =>
            transformContour(c, { a: 1, b: 0, c: 0, d: 1, tx: shiftX, ty: 0 })
          )
        : glyph.contours;

    const finalBounds = computeContoursBounds(shiftedContours) ?? bounds;
    nextGlyphs[name] = {
      ...glyph,
      contours: shiftedContours,
      anchors: glyph.anchors.map((a) => ({ ...a, x: Math.round(a.x + shiftX) })),
      metrics: {
        leftSidebearing: sb.left,
        rightSidebearing: sb.right,
        advanceWidth: Math.max(1, Math.round(finalBounds.maxX + sb.right)),
      },
    };
  }

  return {
    ...project,
    metadata: {
      ...project.metadata,
      updatedAt: new Date().toISOString(),
    },
    glyphs: nextGlyphs,
  };
}

function resolveTargetGap(
  project: FontProject,
  bands: number,
  getProfile: (name: string) => GlyphSideProfiles | null
): number {
  let targetGap = project.dna.spacing.baseSidebearing * 2;
  const hProf = getProfile('H');
  if (hProf) {
    let hMin = Infinity;
    for (let k = 0; k < bands; k++) {
      const r = hProf.rightProfile[k];
      const l = hProf.leftProfile[k];
      if (r !== null && l !== null) {
        hMin = Math.min(hMin, r + l);
      }
    }
    if (Number.isFinite(hMin) && hMin > 0) {
      targetGap = hMin;
    }
  }
  return targetGap;
}

function computePairKerningFromProfiles(
  pLeft: GlyphSideProfiles,
  pRight: GlyphSideProfiles,
  targetGap: number,
  options: {
    strength: number;
    minAdjustment: number;
    maxNegative: number;
    maxPositive: number;
    snapStep: number;
    bands: number;
  }
): number {
  const { strength, minAdjustment, maxNegative, maxPositive, snapStep, bands } = options;

  // Mede distância mínima considerando também faixas vizinhas (±1) para evitar colisões diagonais
  let minClearance = Infinity;
  for (let k = 0; k < bands; k++) {
    const r = pLeft.rightProfile[k];
    if (r === null) continue;
    for (let dk = -1; dk <= 1; dk++) {
      const nk = k + dk;
      if (nk < 0 || nk >= bands) continue;
      const l = pRight.leftProfile[nk];
      if (l !== null) {
        minClearance = Math.min(minClearance, r + l);
      }
    }
  }

  if (!Number.isFinite(minClearance)) return 0;

  const excess = minClearance - targetGap;
  if (excess <= minAdjustment) return 0;

  // Reserva ao menos 45% do gap padrão para nunca encostar glifos adjacentes
  const maxSafeNegative = -(minClearance - Math.max(20, targetGap * 0.45));
  const rawAdjust = -excess * strength;
  const bounded = Math.max(
    maxNegative,
    Math.max(maxSafeNegative, Math.min(maxPositive, rawAdjust))
  );
  const snapped = Math.round(bounded / snapStep) * snapStep;

  return Math.abs(snapped) >= minAdjustment ? snapped : 0;
}

/**
 * Atualiza `leftSidebearing` e/ou `rightSidebearing` de um glifo de forma imutável,
 * deslocando contornos, âncoras e nós de esqueleto quando o LSB muda e recalculando `advanceWidth`.
 */
export function updateGlyphSidebearings(
  glyph: Glyph,
  patch: { leftSidebearing?: number; rightSidebearing?: number }
): Glyph {
  const bounds = computeContoursBounds(glyph.contours);
  const dx =
    patch.leftSidebearing !== undefined && bounds
      ? patch.leftSidebearing - bounds.minX
      : 0;
  const shouldShift = Math.abs(dx) > 1e-4;

  const nextContours = shouldShift
    ? glyph.contours.map((c) =>
        transformContour(c, { a: 1, b: 0, c: 0, d: 1, tx: dx, ty: 0 })
      )
    : glyph.contours;

  const nextAnchors = shouldShift
    ? glyph.anchors.map((a) => ({ ...a, x: Math.round(a.x + dx) }))
    : glyph.anchors;

  const nextSkeleton = shouldShift
    ? glyph.skeleton.map((stroke) => ({
        ...stroke,
        nodes: stroke.nodes.map((node) => ({
          ...node,
          position: { x: node.position.x + dx, y: node.position.y },
          handleIn: node.handleIn ? { x: node.handleIn.x + dx, y: node.handleIn.y } : null,
          handleOut: node.handleOut ? { x: node.handleOut.x + dx, y: node.handleOut.y } : null,
        })),
      }))
    : glyph.skeleton;

  const finalBounds = computeContoursBounds(nextContours);
  const lsb = patch.leftSidebearing ?? glyph.metrics.leftSidebearing;
  const rsb = patch.rightSidebearing ?? glyph.metrics.rightSidebearing;
  const advanceWidth = finalBounds
    ? Math.max(40, Math.round(finalBounds.maxX + rsb))
    : Math.max(40, Math.round(lsb + rsb));

  return {
    ...glyph,
    contours: nextContours,
    skeleton: nextSkeleton,
    anchors: nextAnchors,
    metrics: {
      leftSidebearing: Math.round(lsb),
      rightSidebearing: Math.round(rsb),
      advanceWidth,
    },
  };
}

/**
 * Calcula o valor de kerning óptico para um único par `(leftName, rightName)` usando a mesma
 * perfilagem por faixas horizontais de `generateAutoKerning`.
 */
export function computeSinglePairKerning(
  project: FontProject,
  leftName: string,
  rightName: string,
  options: AutoKerningOptions = {}
): number {
  const gLeft = project.glyphs[leftName];
  const gRight = project.glyphs[rightName];
  if (!gLeft || !gRight || gLeft.contours.length === 0 || gRight.contours.length === 0) {
    return 0;
  }

  const strength = options.strength ?? 0.75;
  const minAdjustment = options.minAdjustment ?? 10;
  const maxNegative = options.maxNegative ?? -140;
  const maxPositive = options.maxPositive ?? 40;
  const snapStep = Math.max(1, options.snapStep ?? 5);
  const bands = Math.max(8, options.bands ?? 28);

  const cache = new Map<string, GlyphSideProfiles>();
  const getProfile = (name: string): GlyphSideProfiles | null => {
    const cached = cache.get(name);
    if (cached) return cached;
    const g = project.glyphs[name];
    if (!g || g.contours.length === 0) return null;
    const prof = computeGlyphSideProfiles(g, project.dna, bands);
    cache.set(name, prof);
    return prof;
  };

  const pLeft = getProfile(leftName);
  const pRight = getProfile(rightName);
  if (!pLeft || !pRight) return 0;

  const targetGap = resolveTargetGap(project, bands, getProfile);
  return computePairKerningFromProfiles(pLeft, pRight, targetGap, {
    strength,
    minAdjustment,
    maxNegative,
    maxPositive,
    snapStep,
    bands,
  });
}

/**
 * Remove um par de kerning `{ left, right }` do projeto de forma imutável.
 */
export function removeKernPair(
  project: FontProject,
  left: string,
  right: string
): FontProject {
  const nextKerning = project.kerning.filter(
    (k) => !(k.left === left && k.right === right)
  );
  return {
    ...project,
    metadata: {
      ...project.metadata,
      updatedAt: new Date().toISOString(),
    },
    kerning: nextKerning,
  };
}

/**
 * Insere ou atualiza um par de kerning manual no projeto de forma imutável.
 * Quando o valor arredondado é `0`, remove o par da lista mantendo ordenação por `left`/`right`.
 */
export function setManualKernPair(
  project: FontProject,
  left: string,
  right: string,
  value: number
): FontProject {
  const rounded = Math.round(value);
  if (rounded === 0) {
    return removeKernPair(project, left, right);
  }

  const nextKerning = project.kerning.filter(
    (k) => !(k.left === left && k.right === right)
  );
  nextKerning.push({ left, right, value: rounded });
  nextKerning.sort((a, b) =>
    a.left !== b.left ? a.left.localeCompare(b.left) : a.right.localeCompare(b.right)
  );

  return {
    ...project,
    metadata: {
      ...project.metadata,
      updatedAt: new Date().toISOString(),
    },
    kerning: nextKerning,
  };
}

/**
 * Gera pares de kerning ópticos para o alfabeto latino e combinações do português
 * medindo a menor distância visual entre perfis verticais sem causar colisões (incluindo acentos).
 */
export function generateAutoKerning(
  project: FontProject,
  options: AutoKerningOptions = {}
): KernPair[] {
  const strength = options.strength ?? 0.75;
  const minAdjustment = options.minAdjustment ?? 10;
  const maxNegative = options.maxNegative ?? -140;
  const maxPositive = options.maxPositive ?? 40;
  const snapStep = Math.max(1, options.snapStep ?? 5);
  const bands = Math.max(8, options.bands ?? 28);

  const profiles = new Map<string, GlyphSideProfiles>();
  const getProfile = (name: string): GlyphSideProfiles | null => {
    const cached = profiles.get(name);
    if (cached) return cached;
    const g = project.glyphs[name];
    if (!g || g.contours.length === 0) return null;
    const prof = computeGlyphSideProfiles(g, project.dna, bands);
    profiles.set(name, prof);
    return prof;
  };

  // Ritmo óptico de referência calculado no par reto 'H' + 'H'
  const targetGap = resolveTargetGap(project, bands, getProfile);

  const pairs: KernPair[] = [];
  const seen = new Set<string>();

  for (const [leftName, rightName] of KERNING_CANDIDATES) {
    const key = `${leftName}\u0000${rightName}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const pLeft = getProfile(leftName);
    const pRight = getProfile(rightName);
    if (!pLeft || !pRight) continue;

    const snapped = computePairKerningFromProfiles(pLeft, pRight, targetGap, {
      strength,
      minAdjustment,
      maxNegative,
      maxPositive,
      snapStep,
      bands,
    });

    if (Math.abs(snapped) >= minAdjustment) {
      pairs.push({
        left: leftName,
        right: rightName,
        value: snapped,
      });
    }
  }

  pairs.sort((a, b) =>
    a.left !== b.left ? a.left.localeCompare(b.left) : a.right.localeCompare(b.right)
  );
  return pairs;
}

/** Calcula e aplica os pares de kerning automático no projeto de forma imutável. */
export function applyAutoKerning(
  project: FontProject,
  options?: AutoKerningOptions
): FontProject {
  const kerning = generateAutoKerning(project, options);
  return {
    ...project,
    metadata: {
      ...project.metadata,
      updatedAt: new Date().toISOString(),
    },
    kerning,
  };
}
