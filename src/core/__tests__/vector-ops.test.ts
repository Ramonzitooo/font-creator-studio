import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { contourToSegments, evaluateCubic } from '../math/bezier.ts';
import { isClockwise } from '../math/winding.ts';
import {
  createDefaultDNA,
  createFontProject,
  createGlyph,
  deserializeProject,
  serializeProject,
} from '../model/project.ts';
import {
  bakeSkeletonToContours,
  deletePoint,
  insertPointOnSegment,
  moveHandle,
  movePoint,
  setPointType,
  transformContour,
} from '../model/vector-ops.ts';
import type { Contour } from '../types/geometry.ts';
import { assertClose } from './test-helpers.ts';

describe('vector node editing and project serialization', () => {
  it('movePoint desloca âncora e alças juntos sem alterar a forma local', () => {
    const contour: Contour = {
      id: 'c1',
      closed: false,
      points: [
        {
          id: 'p1',
          anchor: { x: 100, y: 200 },
          handleIn: { x: 60, y: 200 },
          handleOut: { x: 140, y: 200 },
          type: 'symmetric',
        },
      ],
    };

    const moved = movePoint(contour, 'p1', 25, -40);
    assert.deepEqual(moved.points[0].anchor, { x: 125, y: 160 });
    assert.deepEqual(moved.points[0].handleIn, { x: 85, y: 160 });
    assert.deepEqual(moved.points[0].handleOut, { x: 165, y: 160 });
    assert.deepEqual(contour.points[0].anchor, { x: 100, y: 200 });
  });

  it('moveHandle respeita nós symmetric, smooth e corner', () => {
    const symmetricContour: Contour = {
      id: 'sym',
      closed: false,
      points: [
        {
          id: 'n',
          anchor: { x: 100, y: 100 },
          handleIn: { x: 50, y: 100 },
          handleOut: { x: 150, y: 100 },
          type: 'symmetric',
        },
      ],
    };

    const symMoved = moveHandle(symmetricContour, 'n', 'out', { x: 140, y: 160 });
    assert.deepEqual(symMoved.points[0].handleOut, { x: 140, y: 160 });
    assert.deepEqual(symMoved.points[0].handleIn, { x: 60, y: 40 });

    const smoothContour = setPointType(symmetricContour, 'n', 'smooth');
    const smoothMoved = moveHandle(smoothContour, 'n', 'out', { x: 100, y: 220 });
    assert.deepEqual(smoothMoved.points[0].handleOut, { x: 100, y: 220 });
    assert.ok(smoothMoved.points[0].handleIn !== null);
    assertClose(smoothMoved.points[0].handleIn.x, 100, 1e-6);
    assertClose(smoothMoved.points[0].handleIn.y, 50, 1e-6);

    const cornerContour = setPointType(symmetricContour, 'n', 'corner');
    const cornerMoved = moveHandle(cornerContour, 'n', 'out', { x: 200, y: 300 });
    assert.deepEqual(cornerMoved.points[0].handleIn, { x: 50, y: 100 });
  });

  it('insertPointOnSegment preserva exatamente a geometria da curva original', () => {
    const curved: Contour = {
      id: 'arch',
      closed: false,
      points: [
        {
          id: 'start',
          anchor: { x: 0, y: 0 },
          handleIn: null,
          handleOut: { x: 20, y: 240 },
          type: 'corner',
        },
        {
          id: 'end',
          anchor: { x: 300, y: 50 },
          handleIn: { x: 250, y: 280 },
          handleOut: null,
          type: 'corner',
        },
      ],
    };

    const origSeg = contourToSegments(curved)[0];
    const tSplit = 0.4;
    const withExtra = insertPointOnSegment(curved, 0, tSplit, 'mid');
    assert.equal(withExtra.points.length, 3);

    const [leftSeg, rightSeg] = contourToSegments(withExtra);
    for (let i = 0; i <= 10; i++) {
      const u = i / 10;
      const pOrigL = evaluateCubic(origSeg, tSplit * u);
      const pSubL = evaluateCubic(leftSeg, u);
      assertClose(pSubL.x, pOrigL.x, 1e-6);
      assertClose(pSubL.y, pOrigL.y, 1e-6);

      const pOrigR = evaluateCubic(origSeg, tSplit + (1 - tSplit) * u);
      const pSubR = evaluateCubic(rightSeg, u);
      assertClose(pSubR.x, pOrigR.x, 1e-6);
      assertClose(pSubR.y, pOrigR.y, 1e-6);
    }

    const removed = deletePoint(withExtra, 'mid');
    assert.equal(removed.points.length, 2);
  });

  it('transformContour e bakeSkeletonToContours convertem esqueleto em outline editável', () => {
    const dna = createDefaultDNA('geometric-sans');
    const glyphI = createGlyph({
      name: 'I',
      isSeed: false,
      derivedFrom: ['H'],
      skeleton: [
        {
          id: 'stem',
          role: 'stem',
          closed: false,
          nodes: [
            { id: 'n0', position: { x: 100, y: 0 }, handleIn: null, handleOut: null, type: 'corner' },
            { id: 'n1', position: { x: 100, y: 700 }, handleIn: null, handleOut: null, type: 'corner' },
          ],
        },
      ],
    });

    const baked = bakeSkeletonToContours(glyphI, dna);
    assert.equal(baked.editMode, 'outline');
    assert.equal(baked.contours.length, 1);
    assert.equal(isClockwise(baked.contours[0]), true);

    const shifted = transformContour(baked.contours[0], { a: 1, b: 0, c: 0, d: 1, tx: 50, ty: 0 });
    assertClose(shifted.points[0].anchor.x, baked.contours[0].points[0].anchor.x + 50, 1e-6);
  });

  it('serializa e desserializa projeto preservando dados e rejeita schemas inválidos', () => {
    const project = createFontProject({
      familyName: 'Marca Studio',
      preset: 'humanist-sans',
      designer: 'Ramon',
    });
    project.glyphs.H = createGlyph({ name: 'H', isSeed: true });
    project.kerning.push({ left: 'A', right: 'V', value: -45 });

    const json = serializeProject(project);
    const loaded = deserializeProject(json);
    assert.deepEqual(loaded, project);

    assert.throws(() => deserializeProject('{bad json'));
    assert.throws(() => deserializeProject('{"schemaVersion": 2}'));
    assert.throws(() => deserializeProject('{"schemaVersion": 1, "metadata": {}}'));
  });
});
