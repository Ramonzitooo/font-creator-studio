import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeContoursBounds } from '../math/bezier.ts';
import { isClockwise } from '../math/winding.ts';
import { createDefaultDNA, createGlyph } from '../model/project.ts';
import { generateGlyph } from '../generator/latin-builder.ts';
import {
  extractDnaFromSeedGlyphs,
  measureHorizontalSpanThickness,
  measureVerticalSpanThickness,
} from '../import/dna-extractor.ts';
import {
  extractSvgPathStrings,
  importSketchSvgAsGlyph,
  parseSvgPathToContours,
} from '../import/svg-parser.ts';
import { assertClose } from './test-helpers.ts';

describe('SVG sketch importer and DNA extractor', () => {
  it('interpreta comandos M/L/H/V/C/S/Q/Z e múltiplos subcaminhos', () => {
    const paths = parseSvgPathToContours(
      'M 10 10 H 110 V 110 L 10 110 Z m 20 20 q 20 -10 40 0 t 0 40 c 0 20 -20 20 -40 0 s -10 -30 0 -40 z'
    );
    assert.equal(paths.length, 2);
    assert.equal(paths[0].closed, true);
    assert.equal(paths[0].points.length, 4);
    assert.equal(paths[1].closed, true);
    assert.ok(paths[1].points.some((pt) => pt.handleIn !== null || pt.handleOut !== null));
  });

  it('importa SVG de rascunho para Glyph Y-up com winding correto e âncora', () => {
    const svgO = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
        <path d="M 100 10 C 150 10, 190 50, 190 100 C 190 150, 150 190, 100 190 C 50 190, 10 150, 10 100 C 10 50, 50 10, 100 10 Z
                 M 100 40 C 68 40, 40 68, 40 100 C 40 132, 68 160, 100 160 C 132 160, 160 132, 160 100 C 160 68, 132 40, 100 40 Z" />
      </svg>
    `;

    const { paths, viewBoxHeight } = extractSvgPathStrings(svgO);
    assert.equal(paths.length, 1);
    assert.equal(viewBoxHeight, 200);

    const dna = createDefaultDNA('geometric-sans');
    const glyphO = importSketchSvgAsGlyph(svgO, { glyphName: 'O', dna, isSeed: true });

    assert.equal(glyphO.name, 'O');
    assert.equal(glyphO.isSeed, true);
    assert.equal(glyphO.editMode, 'outline');
    assert.equal(glyphO.contours.length, 2);
    assert.equal(isClockwise(glyphO.contours[0]), true);
    assert.equal(isClockwise(glyphO.contours[1]), false);
    assert.ok(glyphO.metrics.advanceWidth > 0);
    assert.equal(
      glyphO.anchors.some((a) => a.name === 'top'),
      true
    );

    const bounds = computeContoursBounds(glyphO.contours)!;
    assert.ok(bounds.maxY > dna.metrics.capHeight);
    assert.ok(bounds.minY < dna.metrics.baseline);
  });

  it('extrai métricas, stemWidth, horizontalRatio e overshoot de sementes desenhadas', () => {
    const targetDna = createDefaultDNA('geometric-sans');
    targetDna.metrics.capHeight = 720;
    targetDna.metrics.xHeight = 500;
    targetDna.stroke.stemWidth = 100;
    targetDna.stroke.horizontalRatio = 0.64;
    targetDna.optical.horizontalOpticalCompensation = 0.0625; // horizontal = 60

    const seedH = generateGlyph('H', targetDna, { isSeed: true });
    const seedO = generateGlyph('O', targetDna, { isSeed: true });
    const seedN = generateGlyph('n', targetDna, { isSeed: true });

    // Confirma helper de scanline diretamente no H
    const hBounds = computeContoursBounds(seedH.contours)!;
    const vertRuns = measureHorizontalSpanThickness(seedH.contours, 150);
    assert.equal(vertRuns.length, 2);
    assertClose(vertRuns[0], 100, 1);

    const barRuns = measureVerticalSpanThickness(
      seedH.contours,
      (hBounds.minX + hBounds.maxX) * 0.5
    );
    assert.equal(barRuns.length, 1);
    assertClose(barRuns[0], 60, 1);

    const baseGuess = createDefaultDNA('humanist-sans');
    const { dna: extracted, report } = extractDnaFromSeedGlyphs(
      [seedH, seedO, seedN],
      baseGuess
    );

    assert.deepEqual(report.measuredFromSeeds, ['H', 'O', 'n']);
    assertClose(extracted.metrics.capHeight, 720, 4);
    assertClose(extracted.metrics.xHeight, 500, 12);
    assertClose(extracted.stroke.stemWidth, 100, 6);
    assertClose(report.estimatedHorizontalWidth, 60, 6);
    assert.ok(extracted.optical.overshootRatio >= 0.015 && extracted.optical.overshootRatio <= 0.045);

    // Verifica que extração também aceita glifo paramétrico sem contours pré-expandidos
    const paramSeed = createGlyph({
      name: 'I',
      isSeed: true,
      skeleton: [
        {
          id: 'stem',
          role: 'stem',
          closed: false,
          nodes: [
            { id: 'n0', position: { x: 100, y: 0 }, handleIn: null, handleOut: null, type: 'corner' },
            { id: 'n1', position: { x: 100, y: 680 }, handleIn: null, handleOut: null, type: 'corner' },
          ],
        },
      ],
    });
    const fromParam = extractDnaFromSeedGlyphs([paramSeed], targetDna);
    assertClose(fromParam.dna.metrics.capHeight, 680, 2);
  });
});
