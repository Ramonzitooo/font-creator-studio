import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDefaultDNA, createFontProject, createGlyph } from '../model/project.ts';
import {
  LATIN_DERIVATION_MAP,
  RECOMMENDED_SEED_SETS,
  getDerivationPlanForSeeds,
  getDiacriticDecomposition,
} from '../rules/derivation.ts';
import {
  computeJunctionThinningWidth,
  computeOpticalHorizontalWidth,
  computeOvershoot,
  estimateOpticalSidebearings,
  getOpticalZoneY,
} from '../rules/optical.ts';
import { validateGlyph, validateProject } from '../rules/validator.ts';

describe('optical rules, character derivation and validator', () => {
  it('calcula overshoot óptico e linhas guia por zona', () => {
    const dna = createDefaultDNA('geometric-sans');
    const flatOver = computeOvershoot(dna, 'flat');
    const roundOver = computeOvershoot(dna, 'round');
    const pointedOver = computeOvershoot(dna, 'pointed');

    assert.equal(flatOver, 0);
    assert.ok(roundOver > 0);
    assert.ok(pointedOver > roundOver);

    assert.equal(getOpticalZoneY(dna, 'cap', 'round'), dna.metrics.capHeight + roundOver);
    assert.equal(getOpticalZoneY(dna, 'xHeight', 'round'), dna.metrics.xHeight + roundOver);
    assert.equal(getOpticalZoneY(dna, 'baseline', 'round'), dna.metrics.baseline - roundOver);
    assert.equal(getOpticalZoneY(dna, 'descender', 'flat'), dna.metrics.descender);

    assert.ok(computeOpticalHorizontalWidth(dna) < dna.stroke.stemWidth);
    assert.ok(computeJunctionThinningWidth(dna) < dna.stroke.stemWidth);
  });

  it('estima sidebearings equilibrados conforme bordas ópticas', () => {
    const dna = createDefaultDNA('humanist-sans');
    const sbFlat = estimateOpticalSidebearings(dna, 'flat', 'flat');
    const sbRound = estimateOpticalSidebearings(dna, 'round', 'round');
    const sbDiag = estimateOpticalSidebearings(dna, 'diagonal', 'open');

    assert.equal(sbFlat.left, dna.spacing.baseSidebearing);
    assert.ok(sbRound.left < sbFlat.left);
    assert.ok(sbDiag.left < sbRound.left);
    assert.ok(sbDiag.right < sbFlat.right);
  });

  it('desmembra alfabeto completo, números e acentos PT-BR com as 5 sementes padrão', () => {
    const plan5 = getDerivationPlanForSeeds(RECOMMENDED_SEED_SETS.standard5);
    assert.deepEqual(plan5.seedMatches, ['H', 'O', 'n', 'o', 'a']);
    assert.equal(plan5.needsAdditionalSeeds.length, 0);
    assert.equal(plan5.readyToDerive.length, Object.keys(LATIN_DERIVATION_MAP).length - 5);

    const plan3 = getDerivationPlanForSeeds(RECOMMENDED_SEED_SETS.minimal3);
    assert.deepEqual(plan3.seedMatches, ['H', 'O', 'n']);
    assert.ok(plan3.needsAdditionalSeeds.length > 0);
    const missingForC = plan3.needsAdditionalSeeds.find((item) => item.rule.glyphName === 'c');
    assert.deepEqual(missingForC?.missingSeeds, ['o']);
  });

  it('decompõe acentos do português com âncoras base/mark', () => {
    assert.deepEqual(getDiacriticDecomposition('á'), {
      base: 'a',
      mark: 'acutecomb',
      baseAnchor: 'top',
      markAnchor: '_top',
    });
    assert.equal(getDiacriticDecomposition('ã')?.mark, 'tildecomb');
    assert.equal(getDiacriticDecomposition('ê')?.mark, 'circumflexcomb');
    assert.equal(getDiacriticDecomposition('õ')?.base, 'o');
    assert.deepEqual(getDiacriticDecomposition('ç'), {
      base: 'c',
      mark: 'cedillacomb',
      baseAnchor: 'bottom',
      markAnchor: '_bottom',
    });
    assert.equal(getDiacriticDecomposition('Z'), null);
  });

  it('detecta contorno aberto, winding invertido, falta de overshoot e âncora ausente', () => {
    const project = createFontProject({ familyName: 'Identidade Sans' });
    const dna = project.dna;

    const badO = createGlyph({
      name: 'O',
      editMode: 'outline',
      metrics: { advanceWidth: 0, leftSidebearing: 0, rightSidebearing: 0 },
      contours: [
        {
          id: 'outer-ccw',
          closed: true,
          points: [
            { id: 'p0', anchor: { x: 50, y: 0 }, handleIn: null, handleOut: null, type: 'corner' },
            { id: 'p1', anchor: { x: 550, y: 0 }, handleIn: null, handleOut: null, type: 'corner' },
            { id: 'p2', anchor: { x: 550, y: dna.metrics.capHeight }, handleIn: null, handleOut: null, type: 'corner' },
            { id: 'p3', anchor: { x: 50, y: dna.metrics.capHeight }, handleIn: null, handleOut: null, type: 'corner' },
          ],
        },
        {
          id: 'open-tail',
          closed: false,
          points: [
            { id: 'q0', anchor: { x: 100, y: 100 }, handleIn: null, handleOut: null, type: 'corner' },
            { id: 'q1', anchor: { x: 200, y: 200 }, handleIn: null, handleOut: null, type: 'corner' },
          ],
        },
      ],
    });

    const emptyA = createGlyph({ name: 'a' });
    project.glyphs.O = badO;
    project.glyphs.a = emptyA;

    const oDiags = validateGlyph(badO, dna);
    const oCodes = oDiags.map((d) => d.code);
    assert.ok(oCodes.includes('INVALID_ADVANCE_WIDTH'));
    assert.ok(oCodes.includes('OPEN_CONTOUR'));
    assert.ok(oCodes.includes('INVALID_WINDING'));
    assert.ok(oCodes.includes('MISSING_OVERSHOOT'));
    assert.ok(oCodes.includes('MISSING_ACCENT_ANCHOR'));

    const projectDiags = validateProject(project);
    assert.equal(
      projectDiags.some((d) => d.glyphName === 'a' && d.code === 'EMPTY_GLYPH'),
      true
    );
  });
});
