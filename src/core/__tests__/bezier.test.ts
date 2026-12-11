import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  approximateCubicLength,
  computeContourBounds,
  computeContoursBounds,
  contourToSvgPath,
  cubicNormal,
  cubicTangent,
  evaluateCubic,
  splitCubic,
} from '../math/bezier.ts';
import type { Contour, CubicSegment } from '../types/geometry.ts';
import { assertClose } from './test-helpers.ts';

describe('bezier math', () => {
  const curve: CubicSegment = {
    p0: { x: 0, y: 0 },
    p1: { x: 0, y: 100 },
    p2: { x: 100, y: 100 },
    p3: { x: 100, y: 0 },
  };

  it('avalia pontos nas extremidades e no ponto médio', () => {
    assert.deepEqual(evaluateCubic(curve, 0), { x: 0, y: 0 });
    assert.deepEqual(evaluateCubic(curve, 1), { x: 100, y: 0 });
    const mid = evaluateCubic(curve, 0.5);
    assertClose(mid.x, 50, 1e-6);
    assertClose(mid.y, 75, 1e-6);
  });

  it('calcula tangente e normal ortogonais com orientação esquerda em Y-up', () => {
    const t0 = cubicTangent(curve, 0);
    const n0 = cubicNormal(curve, 0);
    assertClose(t0.x, 0, 1e-6);
    assertClose(t0.y, 1, 1e-6);
    assertClose(n0.x, -1, 1e-6);
    assertClose(n0.y, 0, 1e-6);

    const tMid = cubicTangent(curve, 0.37);
    const nMid = cubicNormal(curve, 0.37);
    const dot = tMid.x * nMid.x + tMid.y * nMid.y;
    assertClose(dot, 0, 1e-8);
    assertClose(Math.hypot(tMid.x, tMid.y), 1, 1e-8);
    assertClose(Math.hypot(nMid.x, nMid.y), 1, 1e-8);
  });

  it('trata derivada nula nas extremidades usando fallback seguro', () => {
    const degenerate: CubicSegment = {
      p0: { x: 10, y: 20 },
      p1: { x: 10, y: 20 },
      p2: { x: 110, y: 20 },
      p3: { x: 110, y: 20 },
    };
    const tangentStart = cubicTangent(degenerate, 0);
    assertClose(tangentStart.x, 1, 1e-6);
    assertClose(tangentStart.y, 0, 1e-6);
  });

  it('subdivide exatamente a curva via De Casteljau preservando geometria', () => {
    const splitT = 0.35;
    const [left, right] = splitCubic(curve, splitT);

    for (let i = 0; i <= 10; i++) {
      const u = i / 10;
      const origLeft = evaluateCubic(curve, splitT * u);
      const subLeft = evaluateCubic(left, u);
      assertClose(subLeft.x, origLeft.x, 1e-8);
      assertClose(subLeft.y, origLeft.y, 1e-8);

      const origRight = evaluateCubic(curve, splitT + (1 - splitT) * u);
      const subRight = evaluateCubic(right, u);
      assertClose(subRight.x, origRight.x, 1e-8);
      assertClose(subRight.y, origRight.y, 1e-8);
    }

    assertClose(
      approximateCubicLength(left, 64) + approximateCubicLength(right, 64),
      approximateCubicLength(curve, 128),
      0.05
    );
  });

  it('calcula bounding box exata de curvas (sem inflar pelos handles) e gera SVG', () => {
    const arch: Contour = {
      id: 'arch',
      closed: false,
      points: [
        {
          id: 'p0',
          anchor: { x: 0, y: 0 },
          handleIn: null,
          handleOut: { x: 0, y: 200 },
          type: 'corner',
        },
        {
          id: 'p1',
          anchor: { x: 200, y: 0 },
          handleIn: { x: 200, y: 200 },
          handleOut: null,
          type: 'corner',
        },
      ],
    };

    const bounds = computeContourBounds(arch);
    assert.ok(bounds !== null);
    assertClose(bounds.minX, 0, 1e-6);
    assertClose(bounds.maxX, 200, 1e-6);
    assertClose(bounds.minY, 0, 1e-6);
    // Para y0=0, y1=200, y2=200, y3=0 o topo exato em t=0.5 é 150 (menor que o handle em 200)
    assertClose(bounds.maxY, 150, 1e-6);

    const combined = computeContoursBounds([arch]);
    assert.deepEqual(combined, bounds);

    assert.equal(contourToSvgPath(arch), 'M 0 0 C 0 200, 200 200, 200 0');
    assert.equal(
      contourToSvgPath(arch, { flipY: true, baselineY: 800 }),
      'M 0 800 C 0 600, 200 600, 200 800'
    );
  });
});
