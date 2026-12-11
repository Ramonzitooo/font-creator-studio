import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFontProject } from '../model/project.ts';
import { deriveAlphabetFromSeeds } from '../generator/latin-builder.ts';
import { renderSpecimenSvg } from '../generator/specimen.ts';

describe('SVG specimen renderer', () => {
  it('renderiza texto completo com acentos, pontuação, kerning e linhas guias', () => {
    const base = createFontProject({
      familyName: 'Specimen Teste',
      preset: 'geometric-sans',
    });
    const { project } = deriveAlphabetFromSeeds(base, { extractDna: false });
    project.kerning.push({ left: 'A', right: 'V', value: -60 });

    const svgNoKern = renderSpecimenSvg(
      { ...project, kerning: [] },
      'AV Hamburgefonstiv Áçãõ 2026!',
      { showMetricsGuides: false }
    );
    const svgWithKern = renderSpecimenSvg(
      project,
      'AV Hamburgefonstiv Áçãõ 2026!',
      { showMetricsGuides: true, fontSize: 120 }
    );

    assert.match(svgWithKern, /^<svg\b/);
    assert.match(svgWithKern, /<\/svg>$/);
    assert.match(svgWithKern, /data-glyph="Á"/);
    assert.match(svgWithKern, /data-glyph="ç"/);
    assert.match(svgWithKern, /data-guide="capHeight"/);
    assert.match(svgWithKern, /data-guide="baseline"/);

    // Verifica que o kerning negativo deslocou o 'V' para a esquerda
    const matchNoKern = /data-glyph="V" transform="translate\(([\d.]+),/.exec(svgNoKern);
    const matchKern = /data-glyph="V" transform="translate\(([\d.]+),/.exec(svgWithKern);
    assert.ok(matchNoKern && matchKern);
    // Ambos escalam com fontSize diferentes, então comparamos no mesmo fontSize
    const svgSameScaleKern = renderSpecimenSvg(project, 'AV', { fontSize: 100 });
    const svgSameScaleNoKern = renderSpecimenSvg({ ...project, kerning: [] }, 'AV', { fontSize: 100 });
    const vKern = Number(/data-glyph="V" transform="translate\(([\d.]+),/.exec(svgSameScaleKern)![1]);
    const vNoKern = Number(/data-glyph="V" transform="translate\(([\d.]+),/.exec(svgSameScaleNoKern)![1]);
    assert.ok(vKern < vNoKern);
  });
});
