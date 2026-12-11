import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyAutoKerning, autoSpaceProject, generateAutoKerning } from '../export/auto-kerning.ts';
import { contourToTrueTypePoints, cubicToQuadratics } from '../export/curve-convert.ts';
import { compileProjectToOtf } from '../export/otf-compiler.ts';
import { inspectSfntBinary } from '../export/sfnt-reader.ts';
import { compileProjectToTtf } from '../export/ttf-compiler.ts';
import { deriveAlphabetFromSeeds } from '../generator/latin-builder.ts';
import { evaluateCubic } from '../math/bezier.ts';
import { createFontProject } from '../model/project.ts';
import type { Contour, CubicSegment, Vec2 } from '../types/geometry.ts';

function evalQuad(p0: Vec2, q: Vec2, p2: Vec2, t: number): Vec2 {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * q.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * q.y + t * t * p2.y,
  };
}

describe('font export pipeline (.ttf / .otf) and auto-kerning', () => {
  it('converte curvas cúbicas em quadráticas TrueType preservando forma dentro da tolerância', () => {
    const seg: CubicSegment = {
      p0: { x: 0, y: 0 },
      p1: { x: 0, y: 200 },
      p2: { x: 260, y: 200 },
      p3: { x: 260, y: 0 },
    };

    const quads = cubicToQuadratics(seg, 0.5);
    assert.ok(quads.length >= 2);

    // Verifica continuidade e proximidade do ponto médio de cada quadrática subdividida
    for (let i = 1; i < quads.length; i++) {
      assert.deepEqual(quads[i].p0, quads[i - 1].p2);
    }
    const midIndex = Math.floor(quads.length / 2);
    const midQuad = quads[midIndex].p0;
    const midCubic = evaluateCubic(seg, 0.5);
    assert.ok(Math.hypot(midQuad.x - midCubic.x, midQuad.y - midCubic.y) <= 0.5);

    const qSample = evalQuad(quads[0].p0, quads[0].q, quads[0].p2, 0.5);
    const cSample = evaluateCubic(seg, 0.5 / quads.length);
    assert.ok(Math.hypot(qSample.x - cSample.x, qSample.y - cSample.y) <= 0.5);

    const ovalContour: Contour = {
      id: 'oval',
      closed: true,
      points: [
        { id: 't', anchor: { x: 100, y: 200 }, handleIn: { x: 45, y: 200 }, handleOut: { x: 155, y: 200 }, type: 'symmetric' },
        { id: 'r', anchor: { x: 200, y: 100 }, handleIn: { x: 200, y: 155 }, handleOut: { x: 200, y: 45 }, type: 'symmetric' },
        { id: 'b', anchor: { x: 100, y: 0 }, handleIn: { x: 155, y: 0 }, handleOut: { x: 45, y: 0 }, type: 'symmetric' },
        { id: 'l', anchor: { x: 0, y: 100 }, handleIn: { x: 0, y: 45 }, handleOut: { x: 0, y: 155 }, type: 'symmetric' },
      ],
    };
    const ttPts = contourToTrueTypePoints(ovalContour, 0.5);
    assert.ok(ttPts.length >= 8);
    assert.ok(ttPts.some((p) => !p.onCurve));
  });

  it('gera kerning óptico automático negativo em pares diagonais/abertos e preserva H+H neutro', () => {
    const base = createFontProject({ familyName: 'Kerning Studio', preset: 'geometric-sans' });
    const { project: derived } = deriveAlphabetFromSeeds(base, { extractDna: false });
    const spaced = autoSpaceProject(derived);

    const pairs = generateAutoKerning(spaced);
    assert.ok(pairs.length >= 10);

    const findPair = (l: string, r: string) =>
      pairs.find((p) => p.left === l && p.right === r)?.value ?? 0;

    assert.equal(findPair('H', 'H'), 0);
    assert.ok(findPair('A', 'V') < -10);
    assert.ok(findPair('T', 'o') < -10);
    assert.ok(findPair('L', 'T') < -10);

    const withKern = applyAutoKerning(spaced);
    assert.equal(withKern.kerning.length, pairs.length);
  });

  it('compila fonte TrueType (.ttf) e OpenType CFF (.otf) válidas com todos os checksums e acentos PT-BR', () => {
    const base = createFontProject({
      familyName: 'Identidade Studio',
      styleName: 'Regular',
      designer: 'Ramon',
      preset: 'geometric-sans',
    });
    const { project } = deriveAlphabetFromSeeds(base, { extractDna: false });

    const ttf = compileProjectToTtf(project, { autoKerning: true, removeOverlaps: true });
    assert.equal(ttf.format, 'ttf');
    assert.equal(ttf.fileName, 'IdentidadeStudio-Regular.ttf');
    assert.ok(ttf.bytes.length > 4000);
    assert.ok(ttf.kerningPairCount > 0);

    const ttfInfo = inspectSfntBinary(ttf.bytes);
    assert.equal(ttfInfo.format, 'ttf');
    assert.equal(ttfInfo.allTableChecksumsValid, true);
    assert.equal(ttfInfo.globalChecksumValid, true);
    assert.equal(ttfInfo.unitsPerEm, 1000);
    assert.equal(ttfInfo.familyName, 'Identidade Studio');
    assert.equal(ttfInfo.styleName, 'Regular');
    assert.ok(ttfInfo.numGlyphs >= 100);
    assert.equal(ttfInfo.kerningPairCount, ttf.kerningPairCount);
    for (const ch of ['A', 'H', 'O', 'a', 'Á', 'ã', 'ç', 'ê', 'õ', '0', '!']) {
      const code = ch.codePointAt(0)!;
      assert.ok(
        (ttfInfo.cmapCodePoints[code] ?? 0) > 0,
        `TTF deveria mapear o caractere "${ch}" (U+${code.toString(16).toUpperCase()})`
      );
    }

    const otf = compileProjectToOtf(project, { autoKerning: true, removeOverlaps: true });
    assert.equal(otf.format, 'otf');
    assert.equal(otf.fileName, 'IdentidadeStudio-Regular.otf');
    assert.ok(otf.bytes.length > 4000);
    assert.ok(otf.kerningPairCount > 0);

    const otfInfo = inspectSfntBinary(otf.bytes);
    assert.equal(otfInfo.format, 'otf');
    assert.ok(otfInfo.tables.includes('CFF '));
    assert.equal(otfInfo.allTableChecksumsValid, true);
    assert.equal(otfInfo.globalChecksumValid, true);
    assert.equal(otfInfo.unitsPerEm, 1000);
    assert.equal(otfInfo.familyName, 'Identidade Studio');
    assert.equal(otfInfo.styleName, 'Regular');
    assert.ok(otfInfo.numGlyphs >= 100);
    assert.equal(otfInfo.kerningPairCount, otf.kerningPairCount);
    for (const ch of ['A', 'H', 'O', 'a', 'Á', 'ã', 'ç', 'ê', 'õ', '0', '!']) {
      const code = ch.codePointAt(0)!;
      assert.ok(
        (otfInfo.cmapCodePoints[code] ?? 0) > 0,
        `OTF deveria mapear o caractere "${ch}" (U+${code.toString(16).toUpperCase()})`
      );
    }
  });
});
