import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeContoursBounds } from '../math/bezier.ts';
import { isClockwise } from '../math/winding.ts';
import { createDefaultDNA, createFontProject } from '../model/project.ts';
import { validateProject } from '../rules/validator.ts';
import {
  SUPPORTED_GENERATED_GLYPHS,
  deriveAlphabetFromSeeds,
  generateGlyph,
} from '../generator/latin-builder.ts';
import { importSketchSvgAsGlyph } from '../import/svg-parser.ts';

describe('parametric glyph generator and seed derivation', () => {
  it('gera todo o conjunto latino, números, acentos PT-BR e pontuação sem erros no validador', () => {
    const project = createFontProject({
      familyName: 'Estúdio Sans',
      preset: 'geometric-sans',
    });

    for (const name of SUPPORTED_GENERATED_GLYPHS) {
      project.glyphs[name] = generateGlyph(name, project.dna);
    }

    assert.ok(Object.keys(project.glyphs).length >= 100);

    for (const glyph of Object.values(project.glyphs)) {
      if (glyph.name !== 'space') {
        assert.ok(
          glyph.contours.length > 0,
          `Glifo "${glyph.name}" deveria possuir contornos expandidos`
        );
        assert.ok(
          isClockwise(glyph.contours[0]),
          `Contorno externo de "${glyph.name}" deve estar em sentido horário (CW)`
        );
      }
      if (!glyph.name.endsWith('comb')) {
        assert.ok(
          glyph.metrics.advanceWidth > 0,
          `Glifo "${glyph.name}" deveria ter advanceWidth positivo`
        );
      }
    }

    const diagnostics = validateProject(project);
    const errors = diagnostics.filter((d) => d.severity === 'error');
    const overshootWarnings = diagnostics.filter((d) => d.code === 'MISSING_OVERSHOOT');
    const anchorTips = diagnostics.filter((d) => d.code === 'MISSING_ACCENT_ANCHOR');

    assert.deepEqual(errors, []);
    assert.deepEqual(overshootWarnings, []);
    assert.deepEqual(anchorTips, []);

    // 'í' deve usar base sem pingo (apenas haste + agudo = 2 contornos, não 3)
    assert.equal(project.glyphs['í'].contours.length, 2);
  });

  it('reage dinamicamente às mudanças de DNA (peso, serifa e largura)', () => {
    const geoDna = createDefaultDNA('geometric-sans');
    const boldDna = createDefaultDNA('display-bold');
    const serifDna = createDefaultDNA('editorial-serif');
    const wideDna = createDefaultDNA('geometric-sans');
    wideDna.proportions.widthFactor = 1.3;

    const hGeo = generateGlyph('H', geoDna);
    const hBold = generateGlyph('H', boldDna);
    const hSerif = generateGlyph('H', serifDna);
    const hWide = generateGlyph('H', wideDna);

    assert.ok(hBold.metrics.advanceWidth > hGeo.metrics.advanceWidth);
    assert.ok(hSerif.skeleton.some((s) => s.role === 'serif'));
    assert.equal(
      hGeo.skeleton.some((s) => s.role === 'serif'),
      false
    );

    const bGeo = computeContoursBounds(hGeo.contours)!;
    const bWide = computeContoursBounds(hWide.contours)!;
    assert.ok(bWide.width > bGeo.width * 1.15);
  });

  it('desmembra alfabeto completo preservando as 5 letras-semente originais', () => {
    const project = createFontProject({
      familyName: 'Rascunho Autoral',
      preset: 'humanist-sans',
    });

    const svgRectStem = (x1: number, x2: number, h: number) =>
      `M ${x1} 0 H ${x2} V ${h} H ${x1} Z`;

    const svgH = `<svg viewBox="0 0 600 700"><path d="${svgRectStem(40, 140, 700)} ${svgRectStem(400, 500, 700)} M 140 310 H 400 V 380 H 140 Z" /></svg>`;
    const svgO = `<svg viewBox="0 0 600 720"><path d="M 300 0 C 460 0 560 140 560 360 C 560 580 460 720 300 720 C 140 720 40 580 40 360 C 40 140 140 0 300 0 Z M 300 80 C 190 80 140 190 140 360 C 140 530 190 640 300 640 C 410 640 460 530 460 360 C 460 190 410 80 300 80 Z" /></svg>`;

    project.glyphs.H = importSketchSvgAsGlyph(svgH, { glyphName: 'H', dna: project.dna, isSeed: true });
    project.glyphs.O = importSketchSvgAsGlyph(svgO, { glyphName: 'O', dna: project.dna, isSeed: true });
    project.glyphs.n = generateGlyph('n', project.dna, { isSeed: true });
    project.glyphs.o = generateGlyph('o', project.dna, { isSeed: true });
    project.glyphs.a = generateGlyph('a', project.dna, { isSeed: true });

    const originalHId = project.glyphs.H.contours[0].id;
    const { project: derived, generatedGlyphs, extractionReport } = deriveAlphabetFromSeeds(project, {
      extractDna: true,
    });

    assert.ok(extractionReport !== undefined);
    assert.deepEqual(extractionReport.measuredFromSeeds, ['H', 'O', 'n', 'o', 'a']);
    assert.equal(derived.glyphs.H.contours[0].id, originalHId);
    assert.equal(derived.glyphs.H.isSeed, true);
    assert.ok(generatedGlyphs.length >= 90);
    assert.ok(derived.glyphs['Á'].contours.length >= 2);
    assert.ok(derived.glyphs['ç'].contours.length >= 2);
    assert.ok(derived.glyphs['5'].contours.length >= 1);

    const errors = validateProject(derived).filter((d) => d.severity === 'error');
    assert.deepEqual(errors, []);
  });
});
