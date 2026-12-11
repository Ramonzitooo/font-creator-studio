import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  booleanDifference,
  booleanIntersection,
  booleanUnion,
  booleanXor,
  computePointWindingNumber,
  isPointFilledNonZero,
  removeGlyphOverlaps,
  removeOverlaps,
} from '../math/boolean-ops.ts';
import { computeSignedArea, isClockwise } from '../math/winding.ts';
import { createDefaultDNA } from '../model/project.ts';
import { generateGlyph } from '../generator/latin-builder.ts';
import { validateGlyph } from '../rules/validator.ts';
import type { Contour } from '../types/geometry.ts';
import { assertClose } from './test-helpers.ts';

function rectContour(
  id: string,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  clockwise = true
): Contour {
  const pts = clockwise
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
    points: pts.map((anchor, i) => ({
      id: `${id}-${i}`,
      anchor,
      handleIn: null,
      handleOut: null,
      type: 'corner',
    })),
  };
}

function totalSignedArea(contours: readonly Contour[]): number {
  return contours.reduce((acc, c) => acc + computeSignedArea(c), 0);
}

describe('boolean ops and remove overlap', () => {
  it('calcula winding number exato e preenchimento nonzero em formas com vazado', () => {
    const outer = [
      { x: 0, y: 0 },
      { x: 0, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
    ];
    const hole = [
      { x: 25, y: 25 },
      { x: 75, y: 25 },
      { x: 75, y: 75 },
      { x: 25, y: 75 },
    ];

    assert.equal(computePointWindingNumber({ x: 10, y: 50 }, outer), -1);
    assert.equal(computePointWindingNumber({ x: 50, y: 50 }, hole), 1);
    assert.equal(isPointFilledNonZero({ x: 10, y: 50 }, [outer, hole]), true);
    assert.equal(isPointFilledNonZero({ x: 50, y: 50 }, [outer, hole]), false);
    assert.equal(isPointFilledNonZero({ x: 150, y: 50 }, [outer, hole]), false);
  });

  it('executa union, difference, intersection e xor com área e orientação exatas', () => {
    const rectA = [rectContour('a', 0, 0, 100, 100)]; // área 10.000
    const rectB = [rectContour('b', 50, 50, 150, 150)]; // área 10.000, interseção [50..100]x[50..100] = 2.500

    const united = booleanUnion(rectA, rectB);
    assert.equal(united.length, 1);
    assert.equal(isClockwise(united[0]), true);
    assert.equal(united[0].points.length, 8);
    assertClose(-totalSignedArea(united), 17500, 1);

    const diff = booleanDifference(rectA, rectB);
    assert.equal(diff.length, 1);
    assert.equal(isClockwise(diff[0]), true);
    assertClose(-totalSignedArea(diff), 7500, 1);

    const inter = booleanIntersection(rectA, rectB);
    assert.equal(inter.length, 1);
    assert.equal(isClockwise(inter[0]), true);
    assertClose(-totalSignedArea(inter), 2500, 1);

    const xor = booleanXor(rectA, rectB);
    assert.equal(xor.length, 2);
    assertClose(-totalSignedArea(xor), 15000, 1);

    // Subtração interna cria vazado CCW dentro de contorno externo CW
    const innerHole = [rectContour('hole', 20, 20, 80, 80)]; // 3.600
    const punched = booleanDifference(rectA, innerHole);
    assert.equal(punched.length, 2);
    assert.equal(isClockwise(punched[0]), true);
    assert.equal(isClockwise(punched[1]), false);
    assertClose(-totalSignedArea(punched), 6400, 1);
  });

  it('removeOverlaps funde o H em 1 contorno limpo, preserva vazado do b e partes do i', () => {
    const dna = createDefaultDNA('geometric-sans');

    // 'H' possui 3 traços retangulares sobrepostos -> após removeOverlaps vira 1 contorno CW com 12 cantos
    const glyphH = generateGlyph('H', dna);
    assert.equal(glyphH.contours.length, 3);
    const cleanedH = removeGlyphOverlaps(glyphH);
    assert.equal(cleanedH.contours.length, 1);
    assert.equal(isClockwise(cleanedH.contours[0]), true);
    assert.equal(cleanedH.contours[0].points.length, 12);
    assert.deepEqual(
      validateGlyph(cleanedH, dna).filter((d) => d.severity === 'error'),
      []
    );

    // 'b' possui haste + bojo fechado com vazado -> após removeOverlaps preserva externo CW + furo CCW
    const glyphB = generateGlyph('b', dna);
    const cleanedB = removeGlyphOverlaps(glyphB);
    assert.equal(cleanedB.contours.length, 2);
    assert.equal(isClockwise(cleanedB.contours[0]), true);
    assert.equal(isClockwise(cleanedB.contours[1]), false);
    assert.deepEqual(
      validateGlyph(cleanedB, dna).filter((d) => d.severity === 'error'),
      []
    );

    // 'i' possui haste + pingo disjuntos -> mantém os 2 contornos CW separados
    const glyphI = generateGlyph('i', dna);
    const cleanedI = removeOverlaps(glyphI.contours);
    assert.equal(cleanedI.length, 2);
    assert.equal(isClockwise(cleanedI[0]), true);
    assert.equal(isClockwise(cleanedI[1]), true);

    // 'e' funde bojo + travessa em 1 contorno externo CW + 1 olho interno CCW
    const glyphE = generateGlyph('e', dna);
    const cleanedE = removeGlyphOverlaps(glyphE);
    assert.equal(cleanedE.contours.length, 2);
    assert.equal(isClockwise(cleanedE.contours[0]), true);
    assert.equal(isClockwise(cleanedE.contours[1]), false);
    assert.deepEqual(
      validateGlyph(cleanedE, dna).filter((d) => d.severity === 'error'),
      []
    );
  });
});
