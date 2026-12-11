import type { TypefaceDNA } from '../types/dna.ts';

/** Classificação geométrica do topo ou base de um glifo para cálculo de overshoot óptico. */
export type EdgeFeature = 'flat' | 'round' | 'pointed';

/** Classificação da borda lateral esquerda/direita para estimativa de sidebearing óptico. */
export type SideEdgeType = 'flat' | 'round' | 'open' | 'diagonal';

/** Linhas verticais de referência métrica de uma fonte. */
export type OpticalZone = 'cap' | 'xHeight' | 'ascender' | 'descender' | 'baseline';

/**
 * Calcula a projeção óptica (overshoot) acima/abaixo das linhas guia para que
 * curvas e vértices pontiagudos pareçam alinhados visualmente às hastes planas.
 */
export function computeOvershoot(dna: TypefaceDNA, feature: EdgeFeature): number {
  if (feature === 'flat') return 0;
  const base = dna.metrics.xHeight * dna.optical.overshootRatio;
  if (feature === 'pointed') {
    return Math.round(base * 1.25);
  }
  return Math.round(base);
}

/**
 * Retorna a coordenada Y ajustada com overshoot óptico para uma zona métrica específica.
 * Zonas superiores somam overshoot; zonas inferiores subtraem overshoot.
 */
export function getOpticalZoneY(
  dna: TypefaceDNA,
  zone: OpticalZone,
  feature: EdgeFeature
): number {
  const overshoot = computeOvershoot(dna, feature);
  switch (zone) {
    case 'cap':
      return dna.metrics.capHeight + overshoot;
    case 'xHeight':
      return dna.metrics.xHeight + overshoot;
    case 'ascender':
      return dna.metrics.ascender + overshoot;
    case 'baseline':
      return dna.metrics.baseline - overshoot;
    case 'descender':
      return dna.metrics.descender - overshoot;
  }
}

/**
 * Calcula a espessura recomendada para barras horizontais aplicando contraste e
 * compensação óptica (olho humano percebe traços horizontais mais espessos que verticais).
 */
export function computeOpticalHorizontalWidth(dna: TypefaceDNA): number {
  const raw =
    dna.stroke.stemWidth *
    dna.stroke.horizontalRatio *
    (1 - dna.optical.horizontalOpticalCompensation);
  return Math.max(1, Math.round(raw));
}

/**
 * Calcula a espessura afinada recomendada em junções de arco e haste (ex.: 'n', 'b', 'p', 'd')
 * para evitar escurecimento óptico excessivo na união dos traços.
 */
export function computeJunctionThinningWidth(dna: TypefaceDNA): number {
  const raw = dna.stroke.stemWidth * (1 - dna.optical.junctionThinning);
  return Math.max(1, Math.round(raw));
}

function edgeSpacingMultiplier(dna: TypefaceDNA, edge: SideEdgeType): number {
  switch (edge) {
    case 'flat':
      return 1;
    case 'round':
      return dna.spacing.roundSidebearingFactor;
    case 'open':
      return 0.65;
    case 'diagonal':
      return 0.45;
  }
}

/**
 * Estima os sidebearings esquerdo e direito equilibrando a área branca óptica
 * ao redor de hastes retas, bojos redondos, aberturas e diagonais.
 */
export function estimateOpticalSidebearings(
  dna: TypefaceDNA,
  leftEdge: SideEdgeType,
  rightEdge: SideEdgeType
): { left: number; right: number } {
  const halfTracking = dna.spacing.tracking * 0.5;
  return {
    left: Math.round(dna.spacing.baseSidebearing * edgeSpacingMultiplier(dna, leftEdge) + halfTracking),
    right: Math.round(dna.spacing.baseSidebearing * edgeSpacingMultiplier(dna, rightEdge) + halfTracking),
  };
}
