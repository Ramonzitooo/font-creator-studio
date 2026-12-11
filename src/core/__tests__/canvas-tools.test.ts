import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addPenDraftPoint,
  clearGlyphShapes,
  commitPenDraftToGlyph,
  computeContoursBounds,
  createDefaultDNA,
  createGlyph,
  createPenDraft,
  dragLastPenDraftHandle,
  generateGlyph,
  isClockwise,
  moveSkeletonHandle,
  moveSkeletonNode,
  updateSkeletonNodeParams,
} from '../index.ts';
import { assertClose } from './test-helpers.ts';

describe('canvas-tools: live skeleton manipulation and pen draft workflow', () => {
  it('moveSkeletonNode shifts node position and handles and re-expands skeleton contours', () => {
    const dna = createDefaultDNA('geometric-sans');
    const glyph = createGlyph({
      name: 'I',
      skeleton: [
        {
          id: 'stem-1',
          role: 'stem',
          closed: false,
          nodes: [
            {
              id: 'n0',
              position: { x: 100, y: 0 },
              handleIn: { x: 100, y: -30 },
              handleOut: { x: 100, y: 30 },
              type: 'symmetric',
            },
            {
              id: 'n1',
              position: { x: 100, y: 700 },
              handleIn: null,
              handleOut: null,
              type: 'corner',
            },
          ],
        },
      ],
    });

    const moved = moveSkeletonNode(glyph, 'stem-1', 'n0', 45, -20, dna);
    assert.equal(moved.editMode, 'skeleton');
    const movedNode = moved.skeleton[0].nodes[0];
    assert.deepEqual(movedNode.position, { x: 145, y: -20 });
    assert.deepEqual(movedNode.handleIn, { x: 145, y: -50 });
    assert.deepEqual(movedNode.handleOut, { x: 145, y: 10 });
    assert.ok(moved.contours.length > 0);
    assert.equal(isClockwise(moved.contours[0]), true);

    // Original glyph remains immutable
    assert.deepEqual(glyph.skeleton[0].nodes[0].position, { x: 100, y: 0 });
  });

  it('moveSkeletonHandle respects symmetric, smooth, and corner node types', () => {
    const dna = createDefaultDNA('geometric-sans');
    const glyph = createGlyph({
      name: 'C',
      skeleton: [
        {
          id: 'arc-1',
          role: 'bowl',
          closed: false,
          nodes: [
            {
              id: 'n0',
              position: { x: 200, y: 300 },
              handleIn: { x: 150, y: 300 },
              handleOut: { x: 250, y: 300 },
              type: 'symmetric',
            },
            {
              id: 'n1',
              position: { x: 400, y: 100 },
              handleIn: { x: 350, y: 100 },
              handleOut: { x: 480, y: 100 },
              type: 'smooth',
            },
            {
              id: 'n2',
              position: { x: 500, y: 0 },
              handleIn: { x: 470, y: 20 },
              handleOut: { x: 530, y: -10 },
              type: 'corner',
            },
          ],
        },
      ],
    });

    // Symmetric handle mirrors across node.position
    const afterSym = moveSkeletonHandle(glyph, 'arc-1', 'n0', 'out', { x: 260, y: 340 }, dna);
    assert.equal(afterSym.editMode, 'skeleton');
    assert.deepEqual(afterSym.skeleton[0].nodes[0].handleOut, { x: 260, y: 340 });
    assert.deepEqual(afterSym.skeleton[0].nodes[0].handleIn, { x: 140, y: 260 });

    // Smooth handle preserves opposite handle length (50) while aligning colinearly
    const afterSmooth = moveSkeletonHandle(afterSym, 'arc-1', 'n1', 'out', { x: 400, y: 200 }, dna);
    const n1 = afterSmooth.skeleton[0].nodes[1];
    assert.deepEqual(n1.handleOut, { x: 400, y: 200 });
    assert.ok(n1.handleIn !== null);
    assertClose(n1.handleIn.x, 400, 1e-6);
    assertClose(n1.handleIn.y, 50, 1e-6);

    // Corner handle moves independently
    const afterCorner = moveSkeletonHandle(afterSmooth, 'arc-1', 'n2', 'in', { x: 450, y: 80 }, dna);
    const n2 = afterCorner.skeleton[0].nodes[2];
    assert.deepEqual(n2.handleIn, { x: 450, y: 80 });
    assert.deepEqual(n2.handleOut, { x: 530, y: -10 });
  });

  it('updateSkeletonNodeParams updates widthScale, distribution, angleOverride, and type', () => {
    const dna = createDefaultDNA('geometric-sans');
    const baseGlyph = generateGlyph('I', dna);
    const baseBounds = computeContoursBounds(baseGlyph.contours)!;
    const strokeId = baseGlyph.skeleton[0].id;
    const node0Id = baseGlyph.skeleton[0].nodes[0].id;
    const node1Id = baseGlyph.skeleton[0].nodes[1].id;

    let wider = updateSkeletonNodeParams(
      baseGlyph,
      strokeId,
      node0Id,
      { widthScale: 1.8, distribution: 0.7, angleOverride: 15 },
      dna
    );
    wider = updateSkeletonNodeParams(
      wider,
      strokeId,
      node1Id,
      { widthScale: 1.8, distribution: 0.7 },
      dna
    );

    assert.equal(wider.editMode, 'skeleton');
    assert.equal(wider.skeleton[0].nodes[0].widthScale, 1.8);
    assert.equal(wider.skeleton[0].nodes[0].distribution, 0.7);
    assert.equal(wider.skeleton[0].nodes[0].angleOverride, 15);
    const widerBounds = computeContoursBounds(wider.contours)!;
    assert.ok(widerBounds.width > baseBounds.width);

    // Realign handles when type changes to symmetric
    const withHandles = moveSkeletonHandle(wider, strokeId, node0Id, 'out', { x: 180, y: 40 }, dna);
    const symUpdated = updateSkeletonNodeParams(
      withHandles,
      strokeId,
      node0Id,
      { type: 'symmetric', angleOverride: undefined },
      dna
    );
    const updatedNode = symUpdated.skeleton[0].nodes[0];
    assert.equal(updatedNode.type, 'symmetric');
    assert.equal(updatedNode.angleOverride, undefined);
    assert.ok(updatedNode.handleIn !== null && updatedNode.handleOut !== null);
    assertClose(
      updatedNode.position.x - updatedNode.handleIn.x,
      updatedNode.handleOut.x - updatedNode.position.x,
      1e-6
    );
  });

  it('createPenDraft, addPenDraftPoint, dragLastPenDraftHandle, and commitPenDraftToGlyph work in contour and skeleton modes', () => {
    const dna = createDefaultDNA('geometric-sans');
    const emptyGlyph = clearGlyphShapes(generateGlyph('H', dna));
    assert.equal(emptyGlyph.editMode, 'outline');
    assert.equal(emptyGlyph.contours.length, 0);
    assert.equal(emptyGlyph.skeleton.length, 0);

    // Contour pen draft
    let contourDraft = createPenDraft('contour');
    contourDraft = addPenDraftPoint(contourDraft, { x: 50, y: 0 });
    assert.equal(contourDraft.points[0].id, 'pen-1');
    assert.equal(contourDraft.points[0].type, 'corner');
    assert.equal(contourDraft.points[0].handleOut, null);

    // Ignore commit when fewer than 2 points
    assert.equal(commitPenDraftToGlyph(emptyGlyph, contourDraft, dna), emptyGlyph);

    contourDraft = addPenDraftPoint(contourDraft, { x: 50, y: 600 }, { x: 50, y: 650 });
    assert.equal(contourDraft.points[1].type, 'symmetric');
    assert.deepEqual(contourDraft.points[1].handleOut, { x: 50, y: 650 });
    assert.deepEqual(contourDraft.points[1].handleIn, { x: 50, y: 550 });

    contourDraft = addPenDraftPoint(contourDraft, { x: 350, y: 300 });
    contourDraft = dragLastPenDraftHandle(contourDraft, { x: 350, y: 240 });
    assert.equal(contourDraft.points[2].type, 'symmetric');
    assert.deepEqual(contourDraft.points[2].handleOut, { x: 350, y: 240 });
    assert.deepEqual(contourDraft.points[2].handleIn, { x: 350, y: 360 });

    const withContour = commitPenDraftToGlyph(emptyGlyph, contourDraft, dna);
    assert.equal(withContour.editMode, 'outline');
    assert.equal(withContour.contours.length, 1);
    assert.equal(withContour.contours[0].closed, true);
    assert.equal(isClockwise(withContour.contours[0]), true);

    // Skeleton pen draft
    let skelDraft = createPenDraft('skeleton');
    skelDraft = addPenDraftPoint(skelDraft, { x: 120, y: 0 });
    skelDraft = addPenDraftPoint(skelDraft, { x: 120, y: 700 });
    const withSkel = commitPenDraftToGlyph(emptyGlyph, skelDraft, dna, { closed: false });
    assert.equal(withSkel.editMode, 'skeleton');
    assert.equal(withSkel.skeleton.length, 1);
    assert.equal(withSkel.skeleton[0].role, 'custom');
    assert.equal(withSkel.skeleton[0].closed, false);
    assert.equal(withSkel.skeleton[0].nodes[0].widthScale, 1);
    assert.equal(withSkel.skeleton[0].nodes[0].distribution, 0.5);
    assert.ok(withSkel.contours.length >= 1);
  });
});
