import type { FontProject, Glyph } from '../types/glyph.ts';

/** Registro individual de um estado versionado na pilha de histórico. */
export interface HistoryEntry<T> {
  state: T;
  label: string;
  timestamp: number;
}

/** Pilha imutável de Undo / Redo para o projeto de fonte ou glifo isolado. */
export interface HistoryStack<T> {
  past: HistoryEntry<T>[];
  present: HistoryEntry<T>;
  future: HistoryEntry<T>[];
  maxEntries: number;
}

/** Resumo legível do histórico para exibição em barra de ferramentas/painel. */
export interface HistorySummary {
  pastLabels: string[];
  currentLabel: string;
  futureLabels: string[];
  canUndo: boolean;
  canRedo: boolean;
}

/** Cria uma nova pilha de histórico inicializada no estado base. */
export function createHistory<T>(
  initialState: T,
  label = 'Estado inicial',
  maxEntries = 100
): HistoryStack<T> {
  return {
    past: [],
    present: {
      state: initialState,
      label,
      timestamp: Date.now(),
    },
    future: [],
    maxEntries: Math.max(1, maxEntries),
  };
}

/**
 * Empilha um novo estado no histórico, descartando o ramo de redo futuro
 * e respeitando o limite `maxEntries`. Ignora se `nextState === present.state`.
 */
export function pushHistory<T>(
  history: HistoryStack<T>,
  nextState: T,
  label: string
): HistoryStack<T> {
  if (Object.is(nextState, history.present.state)) {
    return history;
  }

  let nextPast = [...history.past, history.present];
  if (nextPast.length > history.maxEntries) {
    nextPast = nextPast.slice(nextPast.length - history.maxEntries);
  }

  return {
    past: nextPast,
    present: {
      state: nextState,
      label,
      timestamp: Date.now(),
    },
    future: [],
    maxEntries: history.maxEntries,
  };
}

/** Retorna true quando existe ao menos um passo anterior para desfazer. */
export function canUndo<T>(history: HistoryStack<T>): boolean {
  return history.past.length > 0;
}

/** Retorna true quando existe ao menos um passo futuro para refazer. */
export function canRedo<T>(history: HistoryStack<T>): boolean {
  return history.future.length > 0;
}

/** Desfaz a última alteração movendo o estado atual para `future`. */
export function undoHistory<T>(history: HistoryStack<T>): HistoryStack<T> {
  if (!canUndo(history)) {
    return history;
  }
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
    maxEntries: history.maxEntries,
  };
}

/** Refaz o próximo estado salvo em `future`. */
export function redoHistory<T>(history: HistoryStack<T>): HistoryStack<T> {
  if (!canRedo(history)) {
    return history;
  }
  const next = history.future[0];
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
    maxEntries: history.maxEntries,
  };
}

/** Retorna rótulos e disponibilidade de undo/redo sem expor objetos completos. */
export function getHistorySummary<T>(history: HistoryStack<T>): HistorySummary {
  return {
    pastLabels: history.past.map((entry) => entry.label),
    currentLabel: history.present.label,
    futureLabels: history.future.map((entry) => entry.label),
    canUndo: canUndo(history),
    canRedo: canRedo(history),
  };
}

/**
 * Aplica uma transformação imutável a um glifo do projeto, útil para combinar
 * com `pushHistory` em edições de nós, faca, remoção de sobreposição ou limpeza.
 */
export function applyGlyphEdit(
  project: FontProject,
  glyphName: string,
  updater: (glyph: Glyph) => Glyph
): FontProject {
  const target = project.glyphs[glyphName];
  if (!target) {
    throw new Error(`Glifo "${glyphName}" não encontrado no projeto.`);
  }

  const nextGlyph = updater(target);
  if (Object.is(nextGlyph, target)) {
    return project;
  }

  return {
    ...project,
    metadata: {
      ...project.metadata,
      updatedAt: new Date().toISOString(),
    },
    glyphs: {
      ...project.glyphs,
      [glyphName]: nextGlyph,
    },
  };
}
