import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeContoursBounds } from '../math/bezier.ts';
import {
  applyContourFillet,
  applyContourInkTrap,
  applySlantToContour,
  expandStrokeAsModules,
} from '../math/skeleton-looks.ts';
import { expandSkeletonStroke } from '../math/stroke-expand.ts';
import { computeSignedArea, isClockwise } from '../math/winding.ts';
import { createDefaultDNA, createFontProject, shuffleDna } from '../model/project.ts';
import { deriveAlphabetFromSeeds, generateGlyph } from '../generator/latin-builder.ts';
import { gradeProjectDiacritics, PT_BR_DIACRITIC_GLYPHS } from '../rules/diacritic-grader.ts';
import type { Contour } from '../types/geometry.ts';
import type { SkeletonStroke } from '../types/skeleton.ts';
import { assertClose } from './test-helpers.ts';

function makeRectContour(x0: number, y0: number, x1: number, y1: number): Contour {
  // CW in Y-up
  return {
    id: 'rect',
    closed: true,
    points: [
      { id: 'p0', anchor: { x: x0, y: y0 }, handleIn: null, handleOut: null, type: 'corner' },
      { id: 'p1', anchor: { x: x0, y: y1 }, handleIn: null, handleOut: null, type: 'corner' },
      { id: 'p2', anchor: { x: x1, y: y1 }, handleIn: null, handleOut: null, type: 'corner' },
      { id: 'p3', anchor: { x: x1, y: y0 }, handleIn: null, handleOut: null, type: 'corner' },
    ],
  };
}

describe('MarkDo27 core: shuffleDna, slant, skeleton looks, and PT-BR diacritics', () => {
  it('shuffleDna is deterministic with seed and produces valid typographic bounds', () => {
    const base = createDefaultDNA('geometric-sans');
    const s1 = shuffleDna(base, 42);
    const s2 = shuffleDna(base, 42);
    const s3 = shuffleDna(base, 1337);

    assert.deepEqual(s1, s2);
    assert.notDeepEqual(s1, s3);

    for (const seed of [1, 7, 19, 42, 99, 256, 777, 1337]) {
      const d = shuffleDna(base, seed);
      assert.ok(d.stroke.stemWidth >= 48 && d.stroke.stemWidth <= 146);
      assert.ok(d.stroke.horizontalRatio >= 0.35 && d.stroke.horizontalRatio <= 0.96);
      assert.ok(d.proportions.widthFactor >= 0.8 && d.proportions.widthFactor <= 1.25);
      assert.ok(d.metrics.xHeight >= 440 && d.metrics.xHeight <= 580);
      assert.ok(d.proportions.roundness >= 0.25 && d.proportions.roundness <= 1.0);
      assert.ok(
        d.style.italicAngle === 0 || (d.style.italicAngle >= 6 && d.style.italicAngle <= 14)
      );
      assert.ok(
        ['normal', 'fillet', 'ink-trap', 'dots', 'diamond'].includes(d.style.look ?? 'normal')
      );
    }

    // Immutability check
    assert.equal(base.stroke.stemWidth, 84);
    assert.equal(base.style.look, 'normal');
    assert.deepEqual(base.diacritics, { markScale: 1.0, markGap: 0 });
  });

  it('applySlantToContour and generateGlyph slant contours cleanly without clipping and shift anchors', () => {
    const rect = makeRectContour(100, 0, 200, 700);
    assert.equal(applySlantToContour(rect, 0, 260), rect);

    const slantedRect = applySlantToContour(rect, 12, 260);
    const expectedTan = Math.tan((12 * Math.PI) / 180);
    assertClose(slantedRect.points[1].anchor.x, 100 + (700 - 260) * expectedTan, 1e-6);
    assertClose(slantedRect.points[0].anchor.x, 100 + (0 - 260) * expectedTan, 1e-6);
    assert.equal(isClockwise(slantedRect), true);

    const uprightDna = createDefaultDNA('geometric-sans');
    const italicDna = createDefaultDNA('geometric-sans');
    italicDna.style.italicAngle = 12;

    const uprightH = generateGlyph('H', uprightDna);
    const italicH = generateGlyph('H', italicDna);
    const italicHBounds = computeContoursBounds(italicH.contours)!;
    const uprightHBounds = computeContoursBounds(uprightH.contours)!;
    // Left sidebearing is preserved so slanted glyph never clips on the left
    assertClose(italicHBounds.minX, italicH.metrics.leftSidebearing, 1e-3);
    // Slanted uppercase H is wider horizontally than upright H
    assert.ok(italicHBounds.width > uprightHBounds.width + 80);

    const uprightA = generateGlyph('A', uprightDna);
    const italicA = generateGlyph('A', italicDna);
    const italicABounds = computeContoursBounds(italicA.contours)!;
    assertClose(italicABounds.minX, italicA.metrics.leftSidebearing, 1e-3);

    // Top anchor shifts right with positive italic slant
    const uprightTop = uprightA.anchors.find((a) => a.name === 'top')!;
    const italicTop = italicA.anchors.find((a) => a.name === 'top')!;
    assert.ok(italicTop.x > uprightTop.x + 40);
  });

  it('supports all 5 SkeletonLook modes: normal, fillet, ink-trap, dots, and diamond', () => {
    const stemStroke: SkeletonStroke = {
      id: 'stem-test',
      role: 'stem',
      closed: false,
      nodes: [
        { id: 'n0', position: { x: 100, y: 0 }, handleIn: null, handleOut: null, type: 'corner' },
        { id: 'n1', position: { x: 100, y: 600 }, handleIn: null, handleOut: null, type: 'corner' },
      ],
    };

    // 1. normal
    const normalDna = createDefaultDNA('geometric-sans');
    normalDna.style.look = 'normal';
    const normalContours = expandSkeletonStroke(stemStroke, normalDna);
    assert.equal(normalContours.length, 1);
    assert.equal(normalContours[0].points.length, 4);
    assert.equal(isClockwise(normalContours[0]), true);

    // 2. fillet
    const rect = makeRectContour(0, 0, 100, 400);
    assert.equal(applyContourFillet(rect, 0.005), rect);
    const filletDna = createDefaultDNA('geometric-sans');
    filletDna.style.look = 'fillet';
    filletDna.style.filletRadius = 0.6;
    const filletContours = expandSkeletonStroke(stemStroke, filletDna);
    assert.equal(filletContours.length, 1);
    assert.equal(filletContours[0].points.length, 8);
    assert.ok(filletContours[0].points.some((p) => p.handleOut !== null || p.handleIn !== null));
    assert.equal(isClockwise(filletContours[0]), true);
    assert.ok(Math.abs(computeSignedArea(filletContours[0])) < Math.abs(computeSignedArea(normalContours[0])));

    // 3. ink-trap
    assert.equal(applyContourInkTrap(rect, 0.005), rect);
    const trapDna = createDefaultDNA('geometric-sans');
    trapDna.style.look = 'ink-trap';
    trapDna.optical.inkTrapDepth = 0.35;
    const trapContours = expandSkeletonStroke(stemStroke, trapDna);
    assert.equal(trapContours.length, 1);
    assert.equal(trapContours[0].points.length, 12);
    assert.equal(isClockwise(trapContours[0]), true);

    // 4. dots
    const dotsDna = createDefaultDNA('geometric-sans');
    dotsDna.style.look = 'dots';
    dotsDna.style.dotDensity = 1.0;
    const dotContours = expandSkeletonStroke(stemStroke, dotsDna);
    assert.ok(dotContours.length >= 5);
    for (const c of dotContours) {
      assert.equal(c.closed, true);
      assert.equal(c.points.length, 4);
      assert.equal(c.points[0].type, 'symmetric');
      assert.equal(isClockwise(c), true);
    }

    // Higher dotDensity produces more modules
    dotsDna.style.dotDensity = 1.8;
    const denseDots = expandStrokeAsModules(stemStroke, dotsDna, 'dots');
    assert.ok(denseDots.length > dotContours.length);

    // 5. diamond
    const diamondDna = createDefaultDNA('geometric-sans');
    diamondDna.style.look = 'diamond';
    diamondDna.style.dotDensity = 1.0;
    const diamondContours = expandSkeletonStroke(stemStroke, diamondDna);
    assert.ok(diamondContours.length >= 5);
    for (const c of diamondContours) {
      assert.equal(c.closed, true);
      assert.equal(c.points.length, 4);
      assert.equal(c.points[0].type, 'corner');
      assert.equal(c.points[0].handleOut, null);
      assert.equal(isClockwise(c), true);
    }
  });

  it('scales combining marks with diacritics.markScale and shifts composite marks with diacritics.markGap', () => {
    const baseDna = createDefaultDNA('geometric-sans');
    const bigMarkDna = createDefaultDNA('geometric-sans');
    bigMarkDna.diacritics = { markScale: 1.4, markGap: 55 };

    const normalAcute = generateGlyph('acutecomb', baseDna);
    const bigAcute = generateGlyph('acutecomb', bigMarkDna);
    const normalBounds = computeContoursBounds(normalAcute.contours)!;
    const bigBounds = computeContoursBounds(bigAcute.contours)!;
    assert.ok(bigBounds.width > normalBounds.width * 1.2);
    assert.ok(bigBounds.height > normalBounds.height * 1.2);

    const normalAAcute = generateGlyph('á', baseDna);
    const gappedAAcute = generateGlyph('á', bigMarkDna);
    const normalABounds = computeContoursBounds(normalAAcute.contours)!;
    const gappedABounds = computeContoursBounds(gappedAAcute.contours)!;
    assert.ok(gappedABounds.maxY > normalABounds.maxY + 45);

    const normalCedilla = generateGlyph('ç', baseDna);
    const gappedCedilla = generateGlyph('ç', bigMarkDna);
    const normalCBounds = computeContoursBounds(normalCedilla.contours)!;
    const gappedCBounds = computeContoursBounds(gappedCedilla.contours)!;
    assert.ok(gappedCBounds.minY < normalCBounds.minY - 40);
  });

  it('gradeProjectDiacritics evaluates all 24 PT-BR accented glyphs and catches collisions/excessive gaps', () => {
    const project = createFontProject({ familyName: 'Diacritic Test', preset: 'geometric-sans' });
    project.glyphs.H = generateGlyph('H', project.dna, { isSeed: true });
    project.glyphs.O = generateGlyph('O', project.dna, { isSeed: true });
    project.glyphs.n = generateGlyph('n', project.dna, { isSeed: true });
    project.glyphs.o = generateGlyph('o', project.dna, { isSeed: true });
    project.glyphs.a = generateGlyph('a', project.dna, { isSeed: true });

    const { project: derived } = deriveAlphabetFromSeeds(project, { extractDna: false });
    const report = gradeProjectDiacritics(derived);
    assert.equal(report.totalEvaluated, PT_BR_DIACRITIC_GLYPHS.length);
    assert.equal(report.errorCount, 0);
    assert.ok(report.overallScore >= 85, `Expected high score, got ${report.overallScore}`);

    // Italic font should also grade well thanks to slanted anchor alignment
    const italicProject = createFontProject({ familyName: 'Italic Test', preset: 'geometric-sans' });
    italicProject.dna.style.italicAngle = 12;
    italicProject.glyphs.H = generateGlyph('H', italicProject.dna, { isSeed: true });
    const { project: derivedItalic } = deriveAlphabetFromSeeds(italicProject, { extractDna: false });
    const italicReport = gradeProjectDiacritics(derivedItalic);
    assert.equal(italicReport.totalEvaluated, 24);
    assert.equal(italicReport.errorCount, 0);
    assert.ok(italicReport.overallScore >= 85, `Expected high italic score, got ${italicReport.overallScore}`);

    // Negative markGap causing collision -> flags errors
    const collidingProj = createFontProject({ familyName: 'Collision Test', preset: 'geometric-sans' });
    collidingProj.dna.diacritics = { markScale: 1.0, markGap: -70 };
    collidingProj.glyphs.H = generateGlyph('H', collidingProj.dna, { isSeed: true });
    const { project: derivedColliding } = deriveAlphabetFromSeeds(collidingProj, { extractDna: false });
    const collisionReport = gradeProjectDiacritics(derivedColliding);
    assert.ok(collisionReport.errorCount > 0);
    assert.ok(collisionReport.overallScore < report.overallScore);
    assert.equal(collisionReport.items[0].status, 'error');

    // Huge markGap -> flags warnings
    const wideGapProj = createFontProject({ familyName: 'Wide Gap Test', preset: 'geometric-sans' });
    wideGapProj.dna.diacritics = { markScale: 1.0, markGap: 180 };
    wideGapProj.glyphs.H = generateGlyph('H', wideGapProj.dna, { isSeed: true });
    const { project: derivedWide } = deriveAlphabetFromSeeds(wideGapProj, { extractDna: false });
    const wideReport = gradeProjectDiacritics(derivedWide);
    assert.ok(wideReport.warningCount > 0);

    // Empty contours on accented glyph -> flags error
    const brokenGlyph = { ...derived.glyphs['á'], contours: [] };
    const brokenReport = gradeProjectDiacritics({
      ...derived,
      glyphs: { ...derived.glyphs, 'á': brokenGlyph },
    });
    const brokenItem = brokenReport.items.find((i) => i.glyphName === 'á')!;
    assert.equal(brokenItem.status, 'error');
    assert.equal(brokenItem.score, 0);
  });
});
