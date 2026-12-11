import type { TypefaceDNA } from '../types/dna.ts';
import type { FontProject, Glyph } from '../types/glyph.ts';
import { computeContoursBounds } from '../math/bezier.ts';
import { computeSignedArea, normalizeGlyphContours } from '../math/winding.ts';
import { LATIN_DERIVATION_MAP } from './derivation.ts';
import { computeOvershoot } from './optical.ts';

/** Nível de severidade de uma verificação tipográfica. */
export type DiagnosticSeverity = 'error' | 'warning' | 'tip';

/** Diagnóstico educativo ou corretivo emitido pelo validador tipográfico. */
export interface TypographicDiagnostic {
  code: string;
  severity: DiagnosticSeverity;
  glyphName: string;
  message: string;
  suggestion?: string;
}

const ASCENDER_LOWERCASE = new Set(['b', 'd', 'f', 'h', 'k', 'l', 't']);
const DESCENDER_LOWERCASE = new Set(['g', 'j', 'p', 'q', 'y']);
const DOTTED_LOWERCASE = new Set(['i', 'j']);
const VOWEL_BASES = new Set(['A', 'E', 'I', 'O', 'U', 'a', 'e', 'i', 'o', 'u']);
const CEDILLA_BASES = new Set(['C', 'c']);

function getTopReferenceY(dna: TypefaceDNA, glyph: Glyph): number {
  if (glyph.category === 'uppercase' || glyph.category === 'numeral') {
    return dna.metrics.capHeight;
  }
  if (ASCENDER_LOWERCASE.has(glyph.name)) {
    return dna.metrics.ascender;
  }
  return dna.metrics.xHeight;
}

/**
 * Valida geometria vetorial, direção de winding, métricas e regras ópticas de um único glifo.
 */
export function validateGlyph(glyph: Glyph, dna: TypefaceDNA): TypographicDiagnostic[] {
  const diagnostics: TypographicDiagnostic[] = [];
  const isWhitespace = glyph.unicode === 32 || glyph.name === 'space';

  if (
    !isWhitespace &&
    glyph.skeleton.length === 0 &&
    glyph.contours.length === 0 &&
    glyph.components.length === 0
  ) {
    diagnostics.push({
      code: 'EMPTY_GLYPH',
      severity: 'warning',
      glyphName: glyph.name,
      message: `O glifo "${glyph.name}" ainda não possui traços de esqueleto, contornos ou componentes.`,
      suggestion: 'Desenhe um esqueleto ou derive a estrutura a partir das letras-semente.',
    });
  }

  const isCombiningMark = glyph.name.endsWith('comb');
  if (!isCombiningMark && glyph.metrics.advanceWidth <= 0) {
    diagnostics.push({
      code: 'INVALID_ADVANCE_WIDTH',
      severity: 'error',
      glyphName: glyph.name,
      message: `O glifo "${glyph.name}" está com advanceWidth inválido (${glyph.metrics.advanceWidth}).`,
      suggestion: 'Defina um advanceWidth positivo somando largura do desenho e sidebearings.',
    });
  }

  if (glyph.editMode !== 'parametric') {
    for (const contour of glyph.contours) {
      if (!contour.closed) {
        diagnostics.push({
          code: 'OPEN_CONTOUR',
          severity: 'error',
          glyphName: glyph.name,
          message: `O contorno "${contour.id}" do glifo "${glyph.name}" está aberto no modo ${glyph.editMode}.`,
          suggestion: 'Feche o contorno antes de compilar ou exportar a fonte para evitar falhas de preenchimento.',
        });
      }
    }
  }

  // Verifica orientação de enrolamento (CW para formas externas e CCW para vazados internos)
  const closedContours = glyph.contours.filter((c) => c.closed && c.points.length >= 3);
  if (closedContours.length > 0) {
    const normalized = normalizeGlyphContours(closedContours);
    let hasWrongWinding = false;
    for (let i = 0; i < closedContours.length; i++) {
      const originalArea = computeSignedArea(closedContours[i]);
      const expectedArea = computeSignedArea(normalized[i]);
      if (Math.sign(originalArea) !== 0 && Math.sign(originalArea) !== Math.sign(expectedArea)) {
        hasWrongWinding = true;
        break;
      }
    }
    if (hasWrongWinding) {
      diagnostics.push({
        code: 'INVALID_WINDING',
        severity: 'error',
        glyphName: glyph.name,
        message: `A direção de contorno (winding) do glifo "${glyph.name}" está invertida para OpenType.`,
        suggestion: 'Execute normalizeGlyphContours: formas externas devem ser horárias (CW) e vazados internos anti-horários (CCW).',
      });
    }
  }

  // Verifica overshoot óptico em glifos mapeados com contornos desenhados
  const rule = LATIN_DERIVATION_MAP[glyph.name];
  const bounds = computeContoursBounds(glyph.contours);
  if (rule && bounds && rule.category !== 'diacritic') {
    const topExpected = computeOvershoot(dna, rule.topFeature);
    const topZoneY = getTopReferenceY(dna, glyph);

    if (
      topExpected > 0 &&
      bounds.maxY <= topZoneY + 0.5 &&
      bounds.maxY >= topZoneY - 12
    ) {
      diagnostics.push({
        code: 'MISSING_OVERSHOOT',
        severity: 'warning',
        glyphName: glyph.name,
        message: `O topo de "${glyph.name}" está alinhado exatamente na linha plana (${topZoneY}) sem overshoot óptico.`,
        suggestion: `Estenda a curva/vértice superior cerca de +${topExpected} unidades (até ${topZoneY + topExpected}) para não parecer menor que letras retas.`,
      });
    } else if (
      !DOTTED_LOWERCASE.has(glyph.name) &&
      bounds.maxY > topZoneY + Math.max(topExpected * 2.5, 25)
    ) {
      diagnostics.push({
        code: 'EXCESSIVE_OVERSHOOT',
        severity: 'tip',
        glyphName: glyph.name,
        message: `O topo de "${glyph.name}" ultrapassa bastante o overshoot recomendado (${Math.round(bounds.maxY - topZoneY)} unidades acima de ${topZoneY}).`,
        suggestion: `Mantenha o overshoot próximo de ${topExpected} unidades para manter alinhamento óptico consistente.`,
      });
    }

    if (!DESCENDER_LOWERCASE.has(glyph.name)) {
      const bottomExpected = computeOvershoot(dna, rule.bottomFeature);
      const baseLineY = dna.metrics.baseline;
      if (
        bottomExpected > 0 &&
        bounds.minY >= baseLineY - 0.5 &&
        bounds.minY <= baseLineY + 12
      ) {
        diagnostics.push({
          code: 'MISSING_OVERSHOOT',
          severity: 'warning',
          glyphName: glyph.name,
          message: `A base de "${glyph.name}" apoia exatamente na baseline (${baseLineY}) sem overshoot óptico.`,
          suggestion: `Estenda a parte inferior cerca de -${bottomExpected} unidades (até ${baseLineY - bottomExpected}) para equilibrar visualmente.`,
        });
      }
    }
  }

  // Dicas de âncora para suportar acentuação do português
  if (VOWEL_BASES.has(glyph.name) && !glyph.anchors.some((a) => a.name === 'top')) {
    diagnostics.push({
      code: 'MISSING_ACCENT_ANCHOR',
      severity: 'tip',
      glyphName: glyph.name,
      message: `O glifo "${glyph.name}" ainda não possui a âncora "top" para acoplamento de acentos.`,
      suggestion: 'Adicione uma âncora "top" para posicionar automaticamente acentos como á, ã, ê, ó, õ e ú.',
    });
  }

  if (CEDILLA_BASES.has(glyph.name) && !glyph.anchors.some((a) => a.name === 'bottom')) {
    diagnostics.push({
      code: 'MISSING_ACCENT_ANCHOR',
      severity: 'tip',
      glyphName: glyph.name,
      message: `O glifo "${glyph.name}" ainda não possui a âncora "bottom" para acoplar a cedilha.`,
      suggestion: 'Adicione uma âncora "bottom" para gerar automaticamente Ç / ç.',
    });
  }

  return diagnostics;
}

/** Valida todos os glifos de um projeto tipográfico. */
export function validateProject(project: FontProject): TypographicDiagnostic[] {
  const all: TypographicDiagnostic[] = [];
  for (const glyph of Object.values(project.glyphs)) {
    all.push(...validateGlyph(glyph, project.dna));
  }
  return all;
}
