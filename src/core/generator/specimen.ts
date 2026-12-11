import type { FontProject, Glyph } from '../types/glyph.ts';
import { contourToSvgPath } from '../math/bezier.ts';

export interface SpecimenSvgOptions {
  fontSize?: number;
  padding?: number;
  fill?: string;
  background?: string;
  showMetricsGuides?: boolean;
}

function findKerningAdjustment(project: FontProject, left: string, right: string): number {
  const pair = project.kerning.find((k) => k.left === left && k.right === right);
  return pair ? pair.value : 0;
}

function resolveGlyph(project: FontProject, char: string): Glyph | undefined {
  if (project.glyphs[char]) {
    return project.glyphs[char];
  }
  if (char === ' ') {
    return project.glyphs.space;
  }
  return undefined;
}

/**
 * Renderiza uma prova tipográfica (specimen) em SVG combinando os glifos do projeto,
 * avanços horizontais, kerning e linhas guias métricas opcionais.
 */
export function renderSpecimenSvg(
  project: FontProject,
  text: string,
  options: SpecimenSvgOptions = {}
): string {
  const fontSize = options.fontSize ?? 96;
  const padding = options.padding ?? 32;
  const fill = options.fill ?? '#111827';
  const background = options.background ?? '#ffffff';
  const showMetricsGuides = options.showMetricsGuides ?? false;

  const { metrics } = project.dna;
  const scale = fontSize / Math.max(1, metrics.unitsPerEm);
  const topSpace = Math.max(metrics.ascender, metrics.capHeight) + 120;
  const bottomSpace = Math.abs(Math.min(metrics.descender, -200)) + 40;
  const baselineY = padding + topSpace * scale;
  const height = Math.ceil(padding * 2 + (topSpace + bottomSpace) * scale);

  const chars = Array.from(text);
  let cursorUnits = 0;
  let prevName: string | null = null;
  const pathElements: string[] = [];

  for (const ch of chars) {
    const glyph = resolveGlyph(project, ch);
    if (!glyph) {
      cursorUnits += metrics.unitsPerEm * 0.35;
      prevName = null;
      continue;
    }

    if (prevName !== null) {
      cursorUnits += findKerningAdjustment(project, prevName, glyph.name);
    }

    const dParts = glyph.contours
      .map((contour) => contourToSvgPath(contour, { flipY: true, baselineY: 0, precision: 2 }))
      .filter((d) => d.length > 0);

    if (dParts.length > 0) {
      const tx = Number((padding + cursorUnits * scale).toFixed(2));
      const ty = Number(baselineY.toFixed(2));
      const s = Number(scale.toFixed(5));
      pathElements.push(
        `  <path data-glyph="${glyph.name}" transform="translate(${tx}, ${ty}) scale(${s})" d="${dParts.join(' ')}" fill="${fill}" fill-rule="nonzero" />`
      );
    }

    cursorUnits += glyph.metrics.advanceWidth;
    prevName = glyph.name;
  }

  const width = Math.max(
    Math.ceil(padding * 2 + 100),
    Math.ceil(padding * 2 + cursorUnits * scale)
  );

  const guideLines: string[] = [];
  if (showMetricsGuides) {
    const zones: Array<{ label: string; yUnits: number; color: string }> = [
      { label: 'ascender', yUnits: metrics.ascender, color: '#cbd5e1' },
      { label: 'capHeight', yUnits: metrics.capHeight, color: '#94a3b8' },
      { label: 'xHeight', yUnits: metrics.xHeight, color: '#93c5fd' },
      { label: 'baseline', yUnits: metrics.baseline, color: '#f87171' },
      { label: 'descender', yUnits: metrics.descender, color: '#cbd5e1' },
    ];
    for (const z of zones) {
      const ySvg = Number((baselineY - z.yUnits * scale).toFixed(2));
      guideLines.push(
        `  <line data-guide="${z.label}" x1="${padding}" y1="${ySvg}" x2="${width - padding}" y2="${ySvg}" stroke="${z.color}" stroke-width="1" stroke-dasharray="4 4" />`
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <rect width="${width}" height="${height}" fill="${background}" />`,
    ...guideLines,
    ...pathElements,
    '</svg>',
  ].join('\n');
}
