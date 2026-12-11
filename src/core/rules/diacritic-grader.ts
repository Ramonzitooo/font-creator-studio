import type { BoundingBox, Contour } from '../types/geometry.ts';
import type { FontProject, Glyph } from '../types/glyph.ts';
import { computeContourBounds, computeContoursBounds } from '../math/bezier.ts';
import { getDiacriticDecomposition } from './derivation.ts';

export const PT_BR_DIACRITIC_GLYPHS: readonly string[] = 'ÁÀÂÃÉÊÍÓÔÕÚÇáàâãéêíóôõúç'.split('');

export type DiacriticGradeStatus = 'ok' | 'warning' | 'error';

export interface DiacriticGradeItem {
  glyphName: string;
  baseName: string;
  markName: string;
  status: DiacriticGradeStatus;
  score: number;
  gap: number | null;
  centerOffset: number | null;
  message: string;
}

export interface DiacriticGradeReport {
  overallScore: number;
  totalEvaluated: number;
  passedCount: number;
  warningCount: number;
  errorCount: number;
  items: DiacriticGradeItem[];
}

function splitBaseAndMarkContours(
  glyph: Glyph,
  markGlyph: Glyph | undefined,
  baseAnchor: string
): { baseContours: Contour[]; markContours: Contour[] } {
  const contours = glyph.contours;
  if (contours.length < 2) {
    return { baseContours: contours, markContours: [] };
  }

  const expectedMarkCount = markGlyph?.contours.length ?? 0;
  if (expectedMarkCount > 0 && contours.length > expectedMarkCount) {
    return {
      baseContours: contours.slice(0, contours.length - expectedMarkCount),
      markContours: contours.slice(contours.length - expectedMarkCount),
    };
  }

  // Fallback geométrico quando o glifo foi editado manualmente em modo outline
  const withBounds = contours
    .map((c) => ({ contour: c, bounds: computeContourBounds(c) }))
    .filter((entry): entry is { contour: Contour; bounds: BoundingBox } => entry.bounds !== null);

  if (withBounds.length < 2) {
    return { baseContours: contours, markContours: [] };
  }

  if (baseAnchor === 'bottom') {
    const sorted = [...withBounds].sort((a, b) => a.bounds.minY - b.bounds.minY);
    return {
      markContours: [sorted[0].contour],
      baseContours: sorted.slice(1).map((e) => e.contour),
    };
  }

  const sorted = [...withBounds].sort((a, b) => b.bounds.maxY - a.bounds.maxY);
  return {
    markContours: [sorted[0].contour],
    baseContours: sorted.slice(1).map((e) => e.contour),
  };
}

const STATUS_PRIORITY: Record<DiacriticGradeStatus, number> = {
  error: 0,
  warning: 1,
  ok: 2,
};

/**
 * Avalia os 24 caracteres acentuados do português presentes no projeto quanto a:
 * presença de contornos, centralização horizontal (compensando `italicAngle`) e distância vertical.
 */
export function gradeProjectDiacritics(project: FontProject): DiacriticGradeReport {
  const items: DiacriticGradeItem[] = [];
  const italicAngle = project.dna.style.italicAngle ?? 0;
  const italicTan = Math.abs(italicAngle) > 0.05 ? Math.tan((italicAngle * Math.PI) / 180) : 0;
  const stemWidth = project.dna.stroke.stemWidth;

  for (const glyphName of PT_BR_DIACRITIC_GLYPHS) {
    const glyph = project.glyphs[glyphName];
    if (!glyph) continue;

    const decomp = getDiacriticDecomposition(glyphName);
    const baseName = decomp?.base ?? glyphName;
    const markName = decomp?.mark ?? 'mark';
    const baseAnchor = decomp?.baseAnchor ?? 'top';

    if (glyph.contours.length === 0) {
      items.push({
        glyphName,
        baseName,
        markName,
        status: 'error',
        score: 0,
        gap: null,
        centerOffset: null,
        message: `Glifo "${glyphName}" não possui contornos vetoriais.`,
      });
      continue;
    }

    const markGlyph = project.glyphs[markName];
    const { baseContours, markContours } = splitBaseAndMarkContours(glyph, markGlyph, baseAnchor);
    const baseBounds = computeContoursBounds(baseContours);
    const markBounds = computeContoursBounds(markContours);

    if (!baseBounds || !markBounds) {
      items.push({
        glyphName,
        baseName,
        markName,
        status: 'error',
        score: 20,
        gap: null,
        centerOffset: null,
        message: `Não foi possível separar base "${baseName}" e diacrítico "${markName}" em "${glyphName}".`,
      });
      continue;
    }

    let score = 100;
    let status: DiacriticGradeStatus = 'ok';
    const notes: string[] = [];

    const bumpStatus = (next: DiacriticGradeStatus): void => {
      if (STATUS_PRIORITY[next] < STATUS_PRIORITY[status]) {
        status = next;
      }
    };

    // 1. Verificação vertical (gap ou acoplamento da cedilha)
    let gap: number;
    if (baseAnchor === 'bottom') {
      // Cedilha acopla na base do C/c; gap > 0 significa folga abaixo, gap < 0 significa sobreposição
      gap = Math.round(baseBounds.minY - markBounds.maxY);
      const maxOverlap = Math.max(45, Math.round(stemWidth * 0.9));
      if (gap < -maxOverlap) {
        score -= 40;
        bumpStatus('error');
        notes.push(`cedilha invadindo excessivamente a base (${gap}u)`);
      } else if (gap > 60) {
        score -= 20;
        bumpStatus('warning');
        notes.push(`cedilha muito afastada da base (${gap}u)`);
      }
    } else {
      gap = Math.round(markBounds.minY - baseBounds.maxY);
      if (gap < 12) {
        score -= 45;
        bumpStatus('error');
        notes.push(`colisão/distância insuficiente entre base e acento (${gap}u < 12u)`);
      } else if (gap > 160) {
        score -= 20;
        bumpStatus('warning');
        notes.push(`acento muito distante do topo da letra (${gap}u > 160u)`);
      }
    }

    // 2. Verificação de centralização horizontal (compensando inclinação itálica)
    const baseCenterX = (baseBounds.minX + baseBounds.maxX) * 0.5;
    const baseMidY = (baseBounds.minY + baseBounds.maxY) * 0.5;
    const markCenterX = (markBounds.minX + markBounds.maxX) * 0.5;
    const markMidY = (markBounds.minY + markBounds.maxY) * 0.5;
    const expectedMarkX = baseCenterX + (markMidY - baseMidY) * italicTan;
    const centerOffset = Math.round(markCenterX - expectedMarkX);
    const absOffset = Math.abs(centerOffset);
    const baseW = Math.max(80, baseBounds.width);
    const warnThresh = Math.max(55, Math.round(baseW * 0.16));
    const errThresh = Math.max(95, Math.round(baseW * 0.28));

    if (absOffset > errThresh) {
      score -= 35;
      bumpStatus('error');
      notes.push(`acento desalinhado horizontalmente (${centerOffset > 0 ? '+' : ''}${centerOffset}u)`);
    } else if (absOffset > warnThresh) {
      score -= 15;
      bumpStatus('warning');
      notes.push(`leve deslocamento horizontal (${centerOffset > 0 ? '+' : ''}${centerOffset}u)`);
    }

    const clampedScore = Math.max(0, Math.min(100, score));
    const message =
      notes.length === 0
        ? `Acento bem centralizado e espaçado (gap ${gap}u, desvio ${centerOffset}u).`
        : notes.join('; ') + '.';

    items.push({
      glyphName,
      baseName,
      markName,
      status,
      score: clampedScore,
      gap,
      centerOffset,
      message,
    });
  }

  items.sort((a, b) => {
    const prioDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
    if (prioDiff !== 0) return prioDiff;
    return a.glyphName.localeCompare(b.glyphName, 'pt-BR');
  });

  const totalEvaluated = items.length;
  const passedCount = items.filter((i) => i.status === 'ok').length;
  const warningCount = items.filter((i) => i.status === 'warning').length;
  const errorCount = items.filter((i) => i.status === 'error').length;
  const overallScore =
    totalEvaluated > 0
      ? Math.round(items.reduce((sum, item) => sum + item.score, 0) / totalEvaluated)
      : 100;

  return {
    overallScore,
    totalEvaluated,
    passedCount,
    warningCount,
    errorCount,
    items,
  };
}
