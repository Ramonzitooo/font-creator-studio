import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeSignedArea,
  ensureWinding,
  isClockwise,
  normalizeGlyphContours,
  reverseContour,
} from '../math/winding.ts';
import type { Contour } from '../types/geometry.ts';
import { assertClose } from './test-helpers.ts';

function makeRectContour(
  id: string,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  clockwise: boolean
): Contour {
  const corners = clockwise
    ? [
        { x: minX, y: minY },
        { x: minX, y: maxY },
        { x: maxX, y: maxY },
        { x: maxX, y: minY },
      ]
    : [
        { x: minX, y: minY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
        { x: minX, y: maxY },
      ];

  return {
    id,
    closed: true,
    points: corners.map((anchor, idx) => ({
      id: `${id}-${idx}`,
      anchor,
      handleIn: null,
      handleOut: null,
      type: 'corner',
    })),
  };
}

describe('winding and contour orientation', () => {
  it('identifica sentido horário (área negativa) e anti-horário (área positiva) em Y-up', () => {
    const cw = makeRectContour('cw', 0, 0, 100, 200, true);
    const ccw = makeRectContour('ccw', 0, 0, 100, 200, false);

    assertClose(computeSignedArea(cw), -20000, 1e-4);
    assert.equal(isClockwise(cw), true);

    assertClose(computeSignedArea(ccw), 20000, 1e-4);
    assert.equal(isClockwise(ccw), false);
  });

  it('inverte contorno e troca handleIn com handleOut em cada nó', () => {
    const contour: Contour = {
      id: 'curve',
      closed: true,
      points: [
        {
          id: 'a',
          anchor: { x: 0, y: 0 },
          handleIn: { x: -10, y: 0 },
          handleOut: { x: 0, y: 50 },
          type: 'corner',
        },
        {
          id: 'b',
          anchor: { x: 100, y: 100 },
          handleIn: { x: 50, y: 100 },
          handleOut: { x: 100, y: 40 },
          type: 'smooth',
        },
        {
          id: 'c',
          anchor: { x: 100, y: 0 },
          handleIn: { x: 100, y: 20 },
          handleOut: { x: 50, y: 0 },
          type: 'corner',
        },
      ],
    };

    const reversed = reverseContour(contour);
    assert.deepEqual(
      reversed.points.map((p) => p.id),
      ['c', 'b', 'a']
    );
    assert.deepEqual(reversed.points[0].handleIn, { x: 50, y: 0 });
    assert.deepEqual(reversed.points[0].handleOut, { x: 100, y: 20 });
    assert.equal(isClockwise(reversed), !isClockwise(contour));
  });

  it('normaliza formas externas para CW e vazados internos para CCW', () => {
    const outerWrong = makeRectContour('outer', 0, 0, 400, 700, false);
    const innerWrong = makeRectContour('inner', 100, 100, 300, 600, true);
    const islandWrong = makeRectContour('island', 150, 200, 250, 500, false);

    const normalized = normalizeGlyphContours([outerWrong, innerWrong, islandWrong]);
    assert.equal(isClockwise(normalized[0]), true);
    assert.equal(isClockwise(normalized[1]), false);
    assert.equal(isClockwise(normalized[2]), true);

    assert.equal(isClockwise(ensureWinding(outerWrong, 'cw')), true);
    assert.equal(isClockwise(ensureWinding(innerWrong, 'ccw')), false);
  });
});
