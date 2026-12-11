import type { TypefaceDNA } from '../types/dna.ts';
import type { Contour, Vec2 } from '../types/geometry.ts';
import type { Glyph } from '../types/glyph.ts';
import { computeContoursBounds } from '../math/bezier.ts';
import { expandSkeletonStroke } from '../math/stroke-expand.ts';
import { sampleContourPolygon } from '../math/winding.ts';
import { createDefaultDNA } from '../model/project.ts';

/** Relatório educativo com as medições extraídas dos glifos-semente iniciais. */
export interface DnaExtractionReport {
  measuredFromSeeds: string[];
  metricsNotes: string[];
  estimatedStemWidth: number;
  estimatedHorizontalWidth: number;
  estimatedCapHeight: number;
  estimatedXHeight: number;
  estimatedOvershootRatio: number;
  estimatedWidthFactor: number;
}

const UPPERCASE_FLAT = new Set(['H', 'I', 'E', 'F', 'L', 'T', 'K', 'M', 'N', 'Z']);
const UPPERCASE_ROUND = new Set(['O', 'C', 'G', 'Q', 'S']);
const LOWERCASE_FLAT_TOP = new Set(['x', 'z', 'v', 'w', 'u']);
const LOWERCASE_ARCH_TOP = new Set(['n', 'm', 'r']);
const LOWERCASE_ROUND = new Set(['o', 'c', 'e', 's', 'a']);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function measureScanlineRuns(
  polygons: readonly Vec2[][],
  coord: number,
  axis: 'horizontal' | 'vertical'
): number[] {
  const intersections: number[] = [];

  for (const poly of polygons) {
    if (poly.length < 3) continue;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j];
      const b = poly[i];
      const aAxis = axis === 'horizontal' ? a.y : a.x;
      const bAxis = axis === 'horizontal' ? b.y : b.x;
      const aCross = axis === 'horizontal' ? a.x : a.y;
      const bCross = axis === 'horizontal' ? b.x : b.y;

      const crosses = (aAxis <= coord && bAxis > coord) || (bAxis <= coord && aAxis > coord);
      if (!crosses) continue;

      const t = (coord - aAxis) / (bAxis - aAxis);
      intersections.push(aCross + t * (bCross - aCross));
    }
  }

  intersections.sort((u, v) => u - v);
  const runs: number[] = [];
  for (let i = 0; i + 1 < intersections.length; i += 2) {
    const thickness = intersections[i + 1] - intersections[i];
    if (thickness > 1) {
      runs.push(thickness);
    }
  }
  return runs;
}

/** Mede as espessuras horizontais preenchidas encontradas ao cortar o glifo na linha `y`. */
export function measureHorizontalSpanThickness(
  contours: readonly Contour[],
  y: number
): number[] {
  const polygons = contours
    .filter((c) => c.closed && c.points.length >= 3)
    .map((c) => sampleContourPolygon(c, 24));
  return measureScanlineRuns(polygons, y, 'horizontal');
}

/** Mede as espessuras verticais preenchidas encontradas ao cortar o glifo na coluna `x`. */
export function measureVerticalSpanThickness(
  contours: readonly Contour[],
  x: number
): number[] {
  const polygons = contours
    .filter((c) => c.closed && c.points.length >= 3)
    .map((c) => sampleContourPolygon(c, 24));
  return measureScanlineRuns(polygons, x, 'vertical');
}

function getEffectiveContours(glyph: Glyph, fallbackDna: TypefaceDNA): Contour[] {
  if (glyph.contours.length > 0) {
    return glyph.contours;
  }
  if (glyph.skeleton.length > 0) {
    return glyph.skeleton.flatMap((stroke) => expandSkeletonStroke(stroke, fallbackDna));
  }
  return [];
}

/**
 * Analisa 3 a 5 glifos-semente (ex.: `H, O, n, o, a`) — seja por contornos importados de SVG
 * ou por traços de esqueleto — e extrai proporções, contraste, overshoot e espessura para calibrar o `TypefaceDNA`.
 */
export function extractDnaFromSeedGlyphs(
  seedGlyphs: readonly Glyph[],
  baseDna?: TypefaceDNA
): { dna: TypefaceDNA; report: DnaExtractionReport } {
  const base = baseDna ?? createDefaultDNA('geometric-sans');
  const dna: TypefaceDNA = {
    metrics: { ...base.metrics },
    stroke: { ...base.stroke },
    proportions: { ...base.proportions },
    style: { ...base.style },
    optical: { ...base.optical },
    spacing: { ...base.spacing },
  };

  const measuredFromSeeds: string[] = [];
  const metricsNotes: string[] = [];

  const capSamples: number[] = [];
  const xHeightSamples: number[] = [];
  const xArchSamples: number[] = [];
  const roundUpperMaxY: number[] = [];
  const roundLowerMaxY: number[] = [];
  const stemSpans: number[] = [];
  const horizSpans: number[] = [];
  const widthFactorSamples: number[] = [];

  for (const glyph of seedGlyphs) {
    const contours = getEffectiveContours(glyph, base);
    const bounds = computeContoursBounds(contours);
    if (!bounds || bounds.height <= 1) continue;

    measuredFromSeeds.push(glyph.name);

    if (UPPERCASE_FLAT.has(glyph.name)) {
      capSamples.push(bounds.maxY);
    } else if (UPPERCASE_ROUND.has(glyph.name)) {
      roundUpperMaxY.push(bounds.maxY);
    }

    if (LOWERCASE_FLAT_TOP.has(glyph.name)) {
      xHeightSamples.push(bounds.maxY);
    } else if (LOWERCASE_ARCH_TOP.has(glyph.name)) {
      xArchSamples.push(bounds.maxY);
    } else if (LOWERCASE_ROUND.has(glyph.name)) {
      roundLowerMaxY.push(bounds.maxY);
    }

    // Amostra hastes verticais evitando o centro onde ficam travessas e arcos horizontais
    const yProbes =
      glyph.name === 'O' || glyph.name === 'o'
        ? [bounds.minY + bounds.height * 0.48, bounds.minY + bounds.height * 0.52]
        : [
            bounds.minY + bounds.height * 0.2,
            bounds.minY + bounds.height * 0.3,
            bounds.minY + bounds.height * 0.72,
            bounds.minY + bounds.height * 0.82,
          ];

    for (const y of yProbes) {
      const runs = measureHorizontalSpanThickness(contours, y);
      for (const run of runs) {
        if (run < bounds.width * 0.65) {
          stemSpans.push(run);
        }
      }
    }

    // Amostra barras e topos horizontais perto do centro óptico horizontal
    if (
      glyph.name === 'H' ||
      glyph.name === 'E' ||
      glyph.name === 'F' ||
      glyph.name === 'O' ||
      glyph.name === 'o' ||
      glyph.name === 'n'
    ) {
      const xProbes = [
        bounds.minX + bounds.width * 0.45,
        bounds.minX + bounds.width * 0.5,
        bounds.minX + bounds.width * 0.55,
      ];
      for (const x of xProbes) {
        const runs = measureVerticalSpanThickness(contours, x);
        for (const run of runs) {
          if (run < bounds.height * 0.45) {
            horizSpans.push(run);
          }
        }
      }
    }

    const aspect = bounds.width / bounds.height;
    if (glyph.name === 'H') {
      widthFactorSamples.push(aspect / 0.72);
    } else if (glyph.name === 'O') {
      widthFactorSamples.push(aspect / 0.78);
    } else if (glyph.name === 'n') {
      widthFactorSamples.push(aspect / 0.95);
    }
  }

  const measuredCap = median(capSamples);
  if (measuredCap !== null) {
    dna.metrics.capHeight = Math.round(measuredCap);
    metricsNotes.push(`capHeight calibrada em ${dna.metrics.capHeight} pelas sementes maiúsculas planas.`);
  } else if (roundUpperMaxY.length > 0) {
    dna.metrics.capHeight = Math.round(
      median(roundUpperMaxY)! / (1 + dna.optical.overshootRatio * 0.75)
    );
    metricsNotes.push(`capHeight estimada em ${dna.metrics.capHeight} a partir de sementes curvas.`);
  }

  const measuredX = median(xHeightSamples);
  const measuredArch = median(xArchSamples);
  if (measuredX !== null) {
    dna.metrics.xHeight = Math.round(measuredX);
    metricsNotes.push(`xHeight calibrada em ${dna.metrics.xHeight} pelas sementes minúsculas planas.`);
  } else if (measuredArch !== null) {
    dna.metrics.xHeight = Math.round(
      measuredArch / (1 + dna.optical.overshootRatio)
    );
    metricsNotes.push(`xHeight calibrada em ${dna.metrics.xHeight} a partir de sementes com arco (descontando overshoot).`);
  } else if (roundLowerMaxY.length > 0) {
    dna.metrics.xHeight = Math.round(
      median(roundLowerMaxY)! / (1 + dna.optical.overshootRatio)
    );
    metricsNotes.push(`xHeight estimada em ${dna.metrics.xHeight} pelas curvas minúsculas.`);
  }

  // Garante coerência vertical básica de ascendente caso capHeight tenha subido muito
  if (dna.metrics.ascender < dna.metrics.capHeight + 40) {
    dna.metrics.ascender = dna.metrics.capHeight + 80;
  }

  const measuredStem = median(stemSpans);
  if (measuredStem !== null) {
    dna.stroke.stemWidth = Math.round(clamp(measuredStem, 16, 260));
    metricsNotes.push(`stemWidth medido em ${dna.stroke.stemWidth} unidades.`);
  }

  const measuredHoriz = median(horizSpans);
  if (measuredHoriz !== null) {
    const opticalFactor = Math.max(0.5, 1 - dna.optical.horizontalOpticalCompensation);
    const inferredRatio = measuredHoriz / (dna.stroke.stemWidth * opticalFactor);
    dna.stroke.horizontalRatio = Number(clamp(inferredRatio, 0.2, 1.05).toFixed(3));
    dna.stroke.contrast = Number(clamp(1 - dna.stroke.horizontalRatio, 0, 1).toFixed(3));
    metricsNotes.push(
      `Espessura horizontal medida em ${Math.round(measuredHoriz)} (horizontalRatio ${dna.stroke.horizontalRatio}).`
    );
  }

  // Estima overshoot quando existem glifos planos e redondos na mesma caixa
  const overshootSamples: number[] = [];
  const upperRoundMed = median(roundUpperMaxY);
  if (measuredCap !== null && upperRoundMed !== null && dna.metrics.xHeight > 0) {
    const over = upperRoundMed - measuredCap;
    if (over > 0) overshootSamples.push(over / dna.metrics.xHeight);
  }
  const lowerRoundMed = median(roundLowerMaxY);
  if (measuredX !== null && lowerRoundMed !== null && dna.metrics.xHeight > 0) {
    const over = lowerRoundMed - measuredX;
    if (over > 0) overshootSamples.push(over / dna.metrics.xHeight);
  }
  if (overshootSamples.length > 0) {
    const avgOvershoot = overshootSamples.reduce((acc, v) => acc + v, 0) / overshootSamples.length;
    dna.optical.overshootRatio = Number(clamp(avgOvershoot, 0.015, 0.045).toFixed(4));
    metricsNotes.push(`overshootRatio óptico detectado: ${(dna.optical.overshootRatio * 100).toFixed(2)}%.`);
  }

  const measuredWidthFactor = median(widthFactorSamples);
  if (measuredWidthFactor !== null) {
    dna.proportions.widthFactor = Number(clamp(measuredWidthFactor, 0.65, 1.4).toFixed(3));
    metricsNotes.push(`widthFactor proporcional calibrado em ${dna.proportions.widthFactor}.`);
  }

  const estimatedHorizontalWidth = Math.round(
    measuredHoriz ??
      dna.stroke.stemWidth *
        dna.stroke.horizontalRatio *
        (1 - dna.optical.horizontalOpticalCompensation)
  );

  return {
    dna,
    report: {
      measuredFromSeeds,
      metricsNotes,
      estimatedStemWidth: dna.stroke.stemWidth,
      estimatedHorizontalWidth,
      estimatedCapHeight: dna.metrics.capHeight,
      estimatedXHeight: dna.metrics.xHeight,
      estimatedOvershootRatio: dna.optical.overshootRatio,
      estimatedWidthFactor: dna.proportions.widthFactor,
    },
  };
}
