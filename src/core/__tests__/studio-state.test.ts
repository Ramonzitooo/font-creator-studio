import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canRedo,
  canUndo,
  compileProjectToTtf,
  computeContoursBounds,
  moveSkeletonNode,
  serializeProject,
} from '../index.ts';
import { StudioStore } from '../../studio/state.ts';

describe('Interactive Font Studio state manager', () => {
  it('inicializa com 104 glifos, 5 sementes padrão e pares de kerning', () => {
    const store = new StudioStore();
    const state = store.getState();
    const project = store.getProject();

    assert.equal(state.selectedGlyphName, 'H');
    assert.equal(state.penMode, 'contour');
    assert.equal(state.selectedSkeletonNode, null);
    assert.equal(state.overlays.reference, true);
    assert.ok(Object.keys(project.glyphs).length >= 104);
    assert.equal(project.glyphs.H.isSeed, true);
    assert.equal(project.glyphs.O.isSeed, true);
    assert.equal(project.glyphs.n.isSeed, true);
    assert.equal(project.glyphs.o.isSeed, true);
    assert.equal(project.glyphs.a.isSeed, true);
    assert.ok(project.kerning.length > 0);
  });

  it('atualiza DNA paramétrico em tempo real, troca presets e suporta undo/redo', () => {
    const store = new StudioStore();
    const baseWidth = computeContoursBounds(store.getProject().glyphs.H.contours)!.width;

    store.updateDna((d) => {
      d.stroke.stemWidth = 140;
      d.proportions.widthFactor = 1.25;
    }, 'Engrossar e expandir');

    const wideWidth = computeContoursBounds(store.getProject().glyphs.H.contours)!.width;
    assert.ok(wideWidth > baseWidth);
    assert.equal(canUndo(store.getState().history), true);

    store.switchPreset('editorial-serif');
    assert.equal(store.getProject().dna.style.serifStyle, 'bracketed');
    assert.ok(store.getProject().glyphs.H.skeleton.some((s) => s.role === 'serif'));

    store.undo();
    assert.equal(store.getProject().dna.style.serifStyle, 'none');
    assert.equal(canRedo(store.getState().history), true);

    store.redo();
    assert.equal(store.getProject().dna.style.serifStyle, 'bracketed');
  });

  it('importa SVG de rascunho, extrai DNA, desmembra alfabeto e carrega JSON salvo', () => {
    const store = new StudioStore();
    const heavySvgH = `
      <svg viewBox="0 0 600 700">
        <path d="M 40 0 H 180 V 700 H 40 Z M 420 0 H 560 V 700 H 420 Z M 180 310 H 420 V 380 H 180 Z" />
      </svg>
    `;

    store.importSvgToSelectedGlyph(heavySvgH, {
      glyphName: 'H',
      asSeed: true,
      extractAndDerive: true,
    });

    const derived = store.getProject();
    assert.equal(derived.glyphs.H.editMode, 'outline');
    assert.equal(derived.glyphs.H.isSeed, true);
    assert.ok(derived.dna.stroke.stemWidth >= 120);
    assert.ok(Object.keys(derived.glyphs).length >= 104);

    // Salva e recarrega via JSON
    const json = serializeProject(derived);
    const otherStore = new StudioStore();
    otherStore.loadProjectJson(json);
    assert.equal(otherStore.getProject().dna.stroke.stemWidth, derived.dna.stroke.stemWidth);
  });

  it('gerencia setPenMode, setReferenceLayer, loadSampleReferenceForSelectedGlyph e clearSelectedGlyphShapes', () => {
    const store = new StudioStore();

    store.setPenMode('skeleton');
    assert.equal(store.getState().penMode, 'skeleton');
    store.setTool('pen');
    assert.equal(store.getState().activeTool, 'pen');

    assert.equal(store.getActiveReferenceLayer(), null);
    store.loadSampleReferenceForSelectedGlyph();
    const sampleLayer = store.getActiveReferenceLayer();
    assert.ok(sampleLayer);
    assert.ok(sampleLayer.dataUrl.startsWith('data:image/svg+xml;utf8,'));
    assert.equal(sampleLayer.opacity, 0.42);
    assert.equal(store.getState().overlays.reference, true);

    store.setReferenceLayer('H', { opacity: 0.75, scale: 1.2, offsetX: 25, offsetY: -15 });
    const updatedLayer = store.getActiveReferenceLayer();
    assert.ok(updatedLayer);
    assert.equal(updatedLayer.opacity, 0.75);
    assert.equal(updatedLayer.scale, 1.2);
    assert.equal(updatedLayer.offsetX, 25);
    assert.equal(updatedLayer.offsetY, -15);

    store.setReferenceLayer('H', null);
    assert.equal(store.getActiveReferenceLayer(), null);

    // Seleciona nó e limpa formas do glifo
    const firstContour = store.getSelectedGlyph()!.contours[0];
    const firstStroke = store.getSelectedGlyph()!.skeleton[0];
    store.setSelectedNode({ contourId: firstContour.id, pointId: firstContour.points[0].id });
    store.setSelectedSkeletonNode({ strokeId: firstStroke.id, nodeId: firstStroke.nodes[0].id });

    store.clearSelectedGlyphShapes();
    assert.equal(store.getState().selectedNode, null);
    assert.equal(store.getState().selectedSkeletonNode, null);
    assert.equal(store.getSelectedGlyph()!.contours.length, 0);
    assert.equal(store.getSelectedGlyph()!.skeleton.length, 0);
    assert.equal(store.getSelectedGlyph()!.editMode, 'outline');
  });

  it('re-expande glifos em editMode skeleton ao alterar DNA tipográfico', () => {
    const store = new StudioStore();
    const initialGlyph = store.getSelectedGlyph()!;
    const stroke = initialGlyph.skeleton[0];
    const node = stroke.nodes[0];

    store.commitGlyphTransform('Mover nó do esqueleto', (g, dna) =>
      moveSkeletonNode(g, stroke.id, node.id, 35, 0, dna)
    );

    const skelGlyph = store.getSelectedGlyph()!;
    assert.equal(skelGlyph.editMode as string, 'skeleton');
    const boundsBefore = computeContoursBounds(skelGlyph.contours)!;

    store.updateDna((d) => {
      d.stroke.stemWidth = 175;
    }, 'Engrossar haste no modo skeleton');

    const afterDnaGlyph = store.getSelectedGlyph()!;
    assert.equal(afterDnaGlyph.editMode as string, 'skeleton');
    const boundsAfter = computeContoursBounds(afterDnaGlyph.contours)!;
    assert.ok(boundsAfter.width > boundsBefore.width);
  });

  it('alterna dnaAdvancedOpen, livePreviewOpen, syncAlphabet e sincroniza alfabeto ao editar semente', () => {
    const store = new StudioStore();
    assert.equal(store.getState().dnaAdvancedOpen, false);
    assert.equal(store.getState().syncAlphabet, false);
    assert.equal(store.getState().livePreviewOpen, true);

    store.toggleDnaAdvanced();
    assert.equal(store.getState().dnaAdvancedOpen, true);

    store.toggleLivePreview();
    assert.equal(store.getState().livePreviewOpen, false);
    store.setLivePreviewText('Nova Prova Tipográfica');
    assert.equal(store.getState().livePreviewText, 'Nova Prova Tipográfica');

    store.toggleSyncAlphabet();
    assert.equal(store.getState().syncAlphabet, true);

    const beforeUpdatedAt = store.getProject().metadata.updatedAt;
    const stroke = store.getSelectedGlyph()!.skeleton[0];
    const node = stroke.nodes[0];
    store.commitGlyphTransform('Editar semente H com Sync ON', (g, dna) =>
      moveSkeletonNode(g, stroke.id, node.id, 18, 0, dna)
    );

    assert.ok(store.getState().statusMessage.includes('alfabeto sincronizado'));
    assert.equal(store.getProject().glyphs.H.isSeed, true);
    assert.ok(Object.keys(store.getProject().glyphs).length >= 104);
    assert.ok(store.getProject().metadata.updatedAt >= beforeUpdatedAt);
  });

  it('suporta shuffleProjectDna e applyRecipePreset com undo único', () => {
    const store = new StudioStore();
    const initialDna = store.getProject().dna;

    store.applyRecipePreset('italic');
    assert.equal(store.getProject().dna.style.italicAngle, 11);

    store.applyRecipePreset('backslant');
    assert.equal(store.getProject().dna.style.italicAngle, -9);

    store.applyRecipePreset('condensed');
    assert.equal(store.getProject().dna.proportions.widthFactor, 0.8);

    store.applyRecipePreset('extended');
    assert.equal(store.getProject().dna.proportions.widthFactor, 1.24);

    store.applyRecipePreset('ink-trap');
    assert.equal(store.getProject().dna.style.look, 'ink-trap');
    assert.equal(store.getProject().dna.optical.inkTrapDepth, 0.28);

    store.applyRecipePreset('dots');
    assert.equal(store.getProject().dna.style.look, 'dots');
    assert.equal(store.getProject().dna.style.dotDensity, 1.0);

    store.applyRecipePreset('neutral');
    assert.equal(store.getProject().dna.style.italicAngle, 0);
    assert.equal(store.getProject().dna.proportions.widthFactor, 1.0);
    assert.equal(store.getProject().dna.style.look, 'normal');
    assert.equal(store.getProject().dna.style.filletRadius, 0);

    store.shuffleProjectDna();
    assert.equal(canUndo(store.getState().history), true);
    store.undo();
    assert.equal(store.getProject().dna.style.look, 'normal');
    assert.equal(initialDna.metrics.unitsPerEm, store.getProject().dna.metrics.unitsPerEm);
  });

  it('ajusta kerning manual/auto, sidebearings, metadados estendidos e importa binário TTF', () => {
    const store = new StudioStore();
    assert.equal(store.getState().kernPairLeft, 'A');
    assert.equal(store.getState().kernPairRight, 'V');

    store.setActiveKernPair('T', 'o');
    assert.equal(store.getState().kernPairLeft, 'T');
    assert.equal(store.getState().kernPairRight, 'o');

    store.setManualKernValue('T', 'o', -55);
    const pair = store.getProject().kerning.find((k) => k.left === 'T' && k.right === 'o');
    assert.ok(pair);
    assert.equal(pair.value, -55);

    store.autoKernActivePair();
    assert.equal(canUndo(store.getState().history), true);

    store.updateSelectedGlyphSidebearings({ leftSidebearing: 95, rightSidebearing: 110 });
    const spacedH = store.getSelectedGlyph()!;
    assert.equal(spacedH.metrics.leftSidebearing, 95);
    assert.equal(spacedH.metrics.rightSidebearing, 110);

    store.autoSpaceSelectedGlyph();
    assert.ok(store.getSelectedGlyph()!.metrics.advanceWidth > 100);

    store.updateMetadata({
      familyName: 'MarkDo Foundry',
      version: '2.0',
      license: 'SIL OFL 1.1',
      copyright: '© 2026 Foundry',
      weightClass: 700,
    });
    assert.equal(store.getProject().metadata.license, 'SIL OFL 1.1');
    assert.equal(store.getProject().metadata.weightClass, 700);

    const compiled = compileProjectToTtf(store.getProject());
    const freshStore = new StudioStore();
    const res = freshStore.importSfntBinary(compiled.bytes);
    assert.ok(res.importedGlyphCount > 20);
    assert.ok(freshStore.getProject().glyphs.H);
    assert.ok(freshStore.getProject().glyphs.H.contours.length > 0);
  });
});
