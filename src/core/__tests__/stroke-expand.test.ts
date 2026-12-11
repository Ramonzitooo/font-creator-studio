import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeContourBounds } from '../math/bezier.ts';
import { expandSkeletonStroke } from '../math/stroke-expand.ts';
import { isClockwise } from '../math/winding.ts';
import { createDefaultDNA } from '../model/project.ts';
import { computeOpticalHorizontalWidth } from '../rules/optical.ts';
import type { SkeletonStroke } from '../types/skeleton.ts';
import { assertClose } from './test-helpers.ts';

describe('skeleton stroke expansion', () => {
  it('retorna array vazio para esqueleto com menos de 2 nós', () => {
    const dna = createDefaultDNA('geometric-sans');
    const invalid: SkeletonStroke = {
      id: 'single',
      role: 'stem',
      closed: false,
      nodes: [
        {
          id: 'n0',
          position: { x: 100, y: 0 },
          handleIn: null,
          handleOut: null,
          type: 'corner',
        },
      ],
    };
    assert.deepEqual(expandSkeletonStroke(invalid, dna), []);
  });

  it('expande haste vertical com espessura igual ao stemWidth e aplica caps', () => {
    const dna = createDefaultDNA('geometric-sans');
    const stemBase: SkeletonStroke = {
      id: 'stem-I',
      role: 'stem',
      closed: false,
      nodes: [
        {
          id: 'bot',
          position: { x: 200, y: 0 },
          handleIn: null,
          handleOut: null,
          type: 'corner',
        },
        {
          id: 'top',
          position: { x: 200, y: 700 },
          handleIn: null,
          handleOut: null,
          type: 'corner',
        },
      ],
    };

    const buttContours = expandSkeletonStroke(stemBase, dna);
    assert.equal(buttContours.length, 1);
    assert.equal(buttContours[0].closed, true);
    assert.equal(isClockwise(buttContours[0]), true);

    const buttBounds = computeContourBounds(buttContours[0]);
    assert.ok(buttBounds !== null);
    assertClose(buttBounds.width, dna.stroke.stemWidth, 1e-4);
    assertClose(buttBounds.minY, 0, 1e-4);
    assertClose(buttBounds.maxY, 700, 1e-4);

    const roundContours = expandSkeletonStroke(
      { ...stemBase, capStart: 'round', capEnd: 'round' },
      dna
    );
    const roundBounds = computeContourBounds(roundContours[0]);
    assert.ok(roundBounds !== null);
    const radius = dna.stroke.stemWidth / 2;
    assertClose(roundBounds.minY, -radius, 1e-3);
    assertClose(roundBounds.maxY, 700 + radius, 1e-3);

    const squareContours = expandSkeletonStroke(
      { ...stemBase, capStart: 'square', capEnd: 'square' },
      dna
    );
    const squareBounds = computeContourBounds(squareContours[0]);
    assert.ok(squareBounds !== null);
    assertClose(squareBounds.minY, -radius, 1e-4);
    assertClose(squareBounds.maxY, 700 + radius, 1e-4);
  });

  it('aplica contraste e afinamento óptico em barra horizontal', () => {
    const dna = createDefaultDNA('editorial-serif');
    const bar: SkeletonStroke = {
      id: 'bar-H',
      role: 'bar',
      closed: false,
      nodes: [
        {
          id: 'l',
          position: { x: 100, y: 350 },
          handleIn: null,
          handleOut: null,
          type: 'corner',
        },
        {
          id: 'r',
          position: { x: 500, y: 350 },
          handleIn: null,
          handleOut: null,
          type: 'corner',
        },
      ],
    };

    const contours = expandSkeletonStroke(bar, dna);
    assert.equal(contours.length, 1);
    const bounds = computeContourBounds(contours[0]);
    assert.ok(bounds !== null);
    assertClose(bounds.height, computeOpticalHorizontalWidth(dna), 1);
  });

  it('expande esqueleto fechado do O em contorno externo CW e interno CCW', () => {
    const dna = createDefaultDNA('geometric-sans');
    const rx = 200;
    const ry = 260;
    const cx = 300;
    const cy = 350;
    const k = 0.55228475;

    const oval: SkeletonStroke = {
      id: 'bowl-O',
      role: 'bowl',
      closed: true,
      nodes: [
        {
          id: 'top',
          position: { x: cx, y: cy + ry },
          handleIn: { x: cx - rx * k, y: cy + ry },
          handleOut: { x: cx + rx * k, y: cy + ry },
          type: 'symmetric',
        },
        {
          id: 'right',
          position: { x: cx + rx, y: cy },
          handleIn: { x: cx + rx, y: cy + ry * k },
          handleOut: { x: cx + rx, y: cy - ry * k },
          type: 'symmetric',
        },
        {
          id: 'bot',
          position: { x: cx, y: cy - ry },
          handleIn: { x: cx + rx * k, y: cy - ry },
          handleOut: { x: cx - rx * k, y: cy - ry },
          type: 'symmetric',
        },
        {
          id: 'left',
          position: { x: cx - rx, y: cy },
          handleIn: { x: cx - rx, y: cy - ry * k },
          handleOut: { x: cx - rx, y: cy + ry * k },
          type: 'symmetric',
        },
      ],
    };

    const contours = expandSkeletonStroke(oval, dna);
    assert.equal(contours.length, 2);
    assert.equal(isClockwise(contours[0]), true);
    assert.equal(isClockwise(contours[1]), false);

    const dnaBold = createDefaultDNA('display-bold');
    const boldContours = expandSkeletonStroke(oval, dnaBold);
    const thinOuter = computeContourBounds(contours[0]);
    const boldOuter = computeContourBounds(boldContours[0]);
    assert.ok(thinOuter !== null && boldOuter !== null);
    assert.ok(boldOuter.width > thinOuter.width);
  });
});
