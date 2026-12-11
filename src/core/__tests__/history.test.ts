import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { removeGlyphOverlaps } from '../math/boolean-ops.ts';
import {
  applyGlyphEdit,
  canRedo,
  canUndo,
  createHistory,
  getHistorySummary,
  pushHistory,
  redoHistory,
  undoHistory,
} from '../model/history.ts';
import { createFontProject } from '../model/project.ts';
import { movePoint } from '../model/vector-ops.ts';
import { generateGlyph } from '../generator/latin-builder.ts';

describe('immutable command history (undo / redo)', () => {
  it('gerencia undo, redo, limpeza de ramo futuro e limite máximo de entradas', () => {
    let history = createHistory({ value: 0 }, 'Início', 3);
    assert.equal(canUndo(history), false);
    assert.equal(canRedo(history), false);

    // Referência idêntica não cria entrada duplicada
    history = pushHistory(history, history.present.state, 'Sem mudança');
    assert.equal(canUndo(history), false);

    history = pushHistory(history, { value: 1 }, 'Passo 1');
    history = pushHistory(history, { value: 2 }, 'Passo 2');
    history = pushHistory(history, { value: 3 }, 'Passo 3');
    history = pushHistory(history, { value: 4 }, 'Passo 4');

    // maxEntries = 3 descarta o estado 0
    assert.equal(history.past.length, 3);
    assert.equal(history.past[0].state.value, 1);
    assert.equal(history.present.state.value, 4);

    history = undoHistory(history);
    assert.equal(history.present.state.value, 3);
    assert.equal(canRedo(history), true);

    const summary = getHistorySummary(history);
    assert.deepEqual(summary.pastLabels, ['Passo 1', 'Passo 2']);
    assert.equal(summary.currentLabel, 'Passo 3');
    assert.deepEqual(summary.futureLabels, ['Passo 4']);

    history = redoHistory(history);
    assert.equal(history.present.state.value, 4);
    assert.equal(canRedo(history), false);

    // Novo push após undo descarta o histórico futuro
    history = undoHistory(history);
    history = pushHistory(history, { value: 99 }, 'Ramo alternativo');
    assert.equal(canRedo(history), false);
    assert.equal(history.present.state.value, 99);
  });

  it('integra histórico imutável com edições reais de glifos no projeto', () => {
    const project = createFontProject({ familyName: 'Histórico Sans' });
    project.glyphs.H = generateGlyph('H', project.dna, { isSeed: true });

    let history = createHistory(project, 'Projeto inicial');

    // Edição 1: funde sobreposições do H
    const mergedProject = applyGlyphEdit(history.present.state, 'H', (g) =>
      removeGlyphOverlaps(g)
    );
    history = pushHistory(history, mergedProject, 'Remove Overlap em H');
    assert.equal(history.present.state.glyphs.H.contours.length, 1);

    // Edição 2: desloca um nó do contorno
    const movedProject = applyGlyphEdit(history.present.state, 'H', (g) => {
      const firstId = g.contours[0].points[0].id;
      return {
        ...g,
        contours: [movePoint(g.contours[0], firstId, 20, 0), ...g.contours.slice(1)],
      };
    });
    history = pushHistory(history, movedProject, 'Mover nó em H');

    const xAfterMove = history.present.state.glyphs.H.contours[0].points[0].anchor.x;

    // Undo volta antes do movimento de nó, mantendo contorno fundido
    history = undoHistory(history);
    const xBeforeMove = history.present.state.glyphs.H.contours[0].points[0].anchor.x;
    assert.equal(xAfterMove - xBeforeMove, 20);
    assert.equal(history.present.state.glyphs.H.contours.length, 1);

    // Segundo undo volta para os 3 contornos paramétricos originais
    history = undoHistory(history);
    assert.equal(history.present.state.glyphs.H.contours.length, 3);

    // Redo restaura edição passo a passo
    history = redoHistory(history);
    assert.equal(history.present.state.glyphs.H.contours.length, 1);
  });
});
