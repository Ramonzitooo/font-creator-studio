import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateCubic } from '../math/bezier.ts';
import { findLineContourIntersections, sliceContourWithLine, sliceGlyphWithLine } from '../math/knife-tool.ts';
import {
  addExtremumPoints,
  cleanGlyphContours,
  removeRedundantPoints,
  snapContourToGrid,
} from '../math/path-cleanup.ts';
import { computeSignedArea, isClockwise } from '../math/winding.ts';
import { createGlyph } from '../model/project.ts';
import type { Contour } from '../types/geometry.ts';
import { assertClose } from './test-helpers.ts';

describe('knife tool and path cleanup', () => {
  it('detecta interseções e fatia contorno fechado preservando soma exata das áreas', () => {
    const stem: Contour = {
      id: 'stem',
      closed: true,
      points: [
        { id: 'p0', anchor: { x: 100, y: 0 }, handleIn: null, handleOut: null, type: 'corner' },
        { id: 'p1', anchor: { x: 100, y: 400 }, handleIn: null, handleOut: null, type: 'corner' },
        { id: 'p2', anchor: { x: 200, y: 400 }, handleIn: null, handleOut: null, type: 'corner' },
        { id: 'p3', anchor: { x: 200, y: 0 }, handleIn: null, handleOut: null, type: 'corner' },
      ],
    };

    const hits = findLineContourIntersections(stem, { x: 50, y: 150 }, { x: 250, y: 150 });
    assert.equal(hits.length, 2);

    const sliced = sliceContourWithLine(stem, { x: 50, y: 150 }, { x: 250, y: 150 });
    assert.equal(sliced.length, 2);
    assert.equal(isClockwise(sliced[0]), true);
    assert.equal(isClockwise(sliced[1]), true);

    const origArea = Math.abs(computeSignedArea(stem)); // 40.000
    const sumArea = sliced.reduce((acc, c) => acc + Math.abs(computeSignedArea(c)), 0);
    assertClose(sumArea, origArea, 1);

    const glyph = createGlyph({ name: 'H', editMode: 'outline', contours: [stem] });
    const slicedGlyph = sliceGlyphWithLine(glyph, { x: 50, y: 150 }, { x: 250, y: 150 });
    assert.equal(slicedGlyph.contours.length, 2);
  });

  it('fatia contorno aberto curvo mantendo fidelidade exata nos dois pedaços', () => {
    const arch: Contour = {
      id: 'arch',
      closed: false,
      points: [
        {
          id: 'a0',
          anchor: { x: 0, y: 0 },
          handleIn: null,
          handleOut: { x: 40, y: 240 },
          type: 'corner',
        },
        {
          id: 'a1',
          anchor: { x: 240, y: 0 },
          handleIn: { x: 200, y: 240 },
          handleOut: null,
          type: 'corner',
        },
      ],
    };

    const pieces = sliceContourWithLine(arch, { x: 120, y: -50 }, { x: 120, y: 300 });
    assert.equal(pieces.length, 2);
    assert.equal(pieces[0].closed, false);
    assert.equal(pieces[1].closed, false);

    // Ponto médio da curva original tem altura 180 -> ambos os pedaços encontram-se em (120, 180)
    const endLeft = pieces[0].points[pieces[0].points.length - 1].anchor;
    const startRight = pieces[1].points[0].anchor;
    assertClose(endLeft.x, 120, 1e-4);
    assertClose(endLeft.y, 180, 1e-4);
    assertClose(startRight.x, 120, 1e-4);
    assertClose(startRight.y, 180, 1e-4);

    // Garante que o primeiro pedaço coincide com a metade t=[0..0.5] da curva original
    const origSeg = {
      p0: arch.points[0].anchor,
      p1: arch.points[0].handleOut!,
      p2: arch.points[1].handleIn!,
      p3: arch.points[1].anchor,
    };
    const leftSeg = {
      p0: pieces[0].points[0].anchor,
      p1: pieces[0].points[0].handleOut!,
      p2: pieces[0].points[1].handleIn!,
      p3: pieces[0].points[1].anchor,
    };
    const sampleOrig = evaluateCubic(origSeg, 0.25);
    const sampleLeft = evaluateCubic(leftSeg, 0.5);
    assertClose(sampleLeft.x, sampleOrig.x, 1e-3);
    assertClose(sampleLeft.y, sampleOrig.y, 1e-3);
  });

  it('insere nós extremos sem distorcer curvas, remove nós colineares e ajusta à grade', () => {
    const tiltedCurve: Contour = {
      id: 'tilted',
      closed: false,
      points: [
        {
          id: 'p0',
          anchor: { x: 0, y: 0 },
          handleIn: null,
          handleOut: { x: 20, y: 200 },
          type: 'corner',
        },
        {
          id: 'p1',
          anchor: { x: 200, y: 40 },
          handleIn: { x: 180, y: 220 },
          handleOut: null,
          type: 'corner',
        },
      ],
    };

    const withExtrema = addExtremumPoints(tiltedCurve);
    assert.ok(withExtrema.points.length >= 3);

    const collinearSquare: Contour = {
      id: 'sq',
      closed: true,
      points: [
        { id: 'c0', anchor: { x: 0.2, y: 0.1 }, handleIn: null, handleOut: null, type: 'corner' },
        { id: 'c1', anchor: { x: 0.2, y: 50.4 }, handleIn: null, handleOut: null, type: 'corner' },
        { id: 'c2', anchor: { x: 0.2, y: 100.1 }, handleIn: null, handleOut: null, type: 'corner' },
        { id: 'c3', anchor: { x: 100.3, y: 100.1 }, handleIn: null, handleOut: null, type: 'corner' },
        { id: 'c4', anchor: { x: 100.3, y: 0.1 }, handleIn: null, handleOut: null, type: 'corner' },
      ],
    };

    const simplified = removeRedundantPoints(collinearSquare);
    assert.equal(simplified.points.length, 4);

    const snapped = snapContourToGrid(simplified, 1);
    assert.deepEqual(snapped.points[0].anchor, { x: 0, y: 0 });
    assert.deepEqual(snapped.points[2].anchor, { x: 100, y: 100 });

    const g = createGlyph({ name: 'I', editMode: 'outline', contours: [collinearSquare] });
    const cleaned = cleanGlyphContours(g, { snapGrid: 1, removeRedundant: true });
    assert.equal(cleaned.contours[0].points.length, 4);
  });
});
