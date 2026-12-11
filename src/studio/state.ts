import {
  applyAutoKerning,
  applyGlyphEdit,
  clearGlyphShapes,
  computeSinglePairKerning,
  createDefaultDNA,
  createFontProject,
  createHistory,
  deriveAlphabetFromSeeds,
  deserializeProject,
  estimateOpticalSidebearings,
  expandSkeletonStroke,
  extractDnaFromSeedGlyphs,
  generateGlyph,
  importSfntFontToProject,
  importSketchSvgAsGlyph,
  LATIN_DERIVATION_MAP,
  normalizeGlyphContours,
  pushHistory,
  RECOMMENDED_SEED_SETS,
  redoHistory,
  setManualKernPair,
  shuffleDna,
  undoHistory,
  updateGlyphSidebearings,
  type FontProject,
  type Glyph,
  type HistoryStack,
  type TypefaceDNA,
  type TypefaceDNAPreset,
} from '../core/index.ts';

export type StudioTab = 'editor' | 'specimen' | 'glyph-map';
export type EditorTool = 'select' | 'pen' | 'skeleton' | 'insert' | 'knife';
export type CanvasTheme = 'paper' | 'dark';
export type InspectorTab = 'dna' | 'glyph' | 'copilot';

export interface CanvasOverlays {
  fill: boolean;
  outline: boolean;
  skeleton: boolean;
  metrics: boolean;
  grid: boolean;
  reference: boolean;
}

export interface ReferenceImageLayer {
  dataUrl: string;
  opacity: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  locked: boolean;
}

export type SelectedNodeRef = {
  contourId: string;
  pointId: string;
} | null;

export type SelectedSkeletonRef = {
  strokeId: string;
  nodeId: string;
} | null;

export type DnaRecipePreset =
  | 'neutral'
  | 'italic'
  | 'backslant'
  | 'condensed'
  | 'extended'
  | 'ink-trap'
  | 'dots';

export interface StudioState {
  history: HistoryStack<FontProject>;
  activeTab: StudioTab;
  selectedGlyphName: string;
  activeTool: EditorTool;
  selectedNode: SelectedNodeRef;
  selectedSkeletonNode: SelectedSkeletonRef;
  penMode: 'contour' | 'skeleton';
  referenceLayers: Record<string, ReferenceImageLayer>;
  overlays: CanvasOverlays;
  canvasTheme: CanvasTheme;
  specimenText: string;
  specimenSize: number;
  specimenKerning: boolean;
  specimenDarkCard: boolean;
  glyphFilter: string;
  glyphCategoryFilter: string;
  inspectorTab: InspectorTab;
  statusMessage: string;
  dnaAdvancedOpen: boolean;
  syncAlphabet: boolean;
  livePreviewOpen: boolean;
  livePreviewText: string;
  kernPairLeft: string;
  kernPairRight: string;
}

function cloneDna(dna: TypefaceDNA): TypefaceDNA {
  return {
    metrics: { ...dna.metrics },
    stroke: { ...dna.stroke },
    proportions: { ...dna.proportions },
    style: { ...dna.style },
    optical: { ...dna.optical },
    spacing: { ...dna.spacing },
    diacritics: dna.diacritics ? { ...dna.diacritics } : { markScale: 1, markGap: 0 },
  };
}

/** Constrói um projeto inicial completo com as 5 sementes padrão e 104 glifos derivados. */
export function buildInitialStudioProject(
  familyName = 'Identidade Studio',
  preset: TypefaceDNAPreset = 'geometric-sans'
): FontProject {
  const base = createFontProject({
    familyName,
    styleName: 'Regular',
    designer: 'Studio Tipográfico',
    preset,
  });

  for (const seedName of RECOMMENDED_SEED_SETS.standard5) {
    base.glyphs[seedName] = generateGlyph(seedName, base.dna, { isSeed: true });
  }

  const { project } = deriveAlphabetFromSeeds(base, { extractDna: false });
  return applyAutoKerning(project);
}

function regenerateParametricProject(
  project: FontProject,
  nextDna: TypefaceDNA
): FontProject {
  const nextGlyphs: Record<string, Glyph> = {};
  for (const [name, glyph] of Object.entries(project.glyphs)) {
    if (glyph.editMode === 'parametric' && glyph.category !== 'diacritic') {
      nextGlyphs[name] = generateGlyph(name, nextDna, {
        isSeed: glyph.isSeed,
        derivedFrom: glyph.derivedFrom,
      });
    } else if ((glyph.editMode as string) === 'skeleton' && glyph.skeleton.length > 0) {
      const expanded = glyph.skeleton.flatMap((stroke) =>
        expandSkeletonStroke(stroke, nextDna)
      );
      nextGlyphs[name] = {
        ...glyph,
        contours: normalizeGlyphContours(expanded),
      };
    } else {
      nextGlyphs[name] = glyph;
    }
  }

  const baseUpdated: FontProject = {
    ...project,
    metadata: {
      ...project.metadata,
      updatedAt: new Date().toISOString(),
    },
    dna: nextDna,
    glyphs: nextGlyphs,
  };

  // Recompõe acentos após regenerar as vogais/base para manter acoplamento alinhado
  const { project: withDiacritics } = deriveAlphabetFromSeeds(baseUpdated, {
    extractDna: false,
    includeSets: ['diacritic'],
    overwriteExisting: true,
  });

  return applyAutoKerning(withDiacritics);
}

function syncProjectFromEditedSeeds(
  project: FontProject,
  editedGlyphName: string
): FontProject {
  const edited = project.glyphs[editedGlyphName];
  if (!edited || !edited.isSeed || edited.editMode === 'parametric') {
    return project;
  }

  let nextProject = project;
  const nonParametricSeeds = Object.values(project.glyphs).filter(
    (g) => g.isSeed && g.editMode !== 'parametric'
  );
  if (nonParametricSeeds.length > 0) {
    const extracted = extractDnaFromSeedGlyphs(nonParametricSeeds, project.dna);
    nextProject = {
      ...project,
      dna: extracted.dna,
    };
  }

  const derived = deriveAlphabetFromSeeds(nextProject, {
    extractDna: false,
    overwriteExisting: true,
  });

  return applyAutoKerning(derived.project);
}

function escapeXmlText(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export type StudioListener = (state: StudioState) => void;

/** Gerenciador reativo central do estúdio tipográfico sem dependência de DOM. */
export class StudioStore {
  private state: StudioState;
  private readonly listeners = new Set<StudioListener>();

  constructor(initialProject?: FontProject) {
    const project = initialProject ?? buildInitialStudioProject();
    this.state = {
      history: createHistory(project, 'Projeto inicial (104 glifos)', 80),
      activeTab: 'editor',
      selectedGlyphName: project.glyphs.H ? 'H' : Object.keys(project.glyphs)[0] ?? 'H',
      activeTool: 'select',
      selectedNode: null,
      selectedSkeletonNode: null,
      penMode: 'contour',
      referenceLayers: {},
      overlays: {
        fill: true,
        outline: true,
        skeleton: true,
        metrics: true,
        grid: true,
        reference: true,
      },
      canvasTheme: 'paper',
      specimenText: 'Identidade Visual & Tipografia Áçãõ 2026',
      specimenSize: 76,
      specimenKerning: true,
      specimenDarkCard: false,
      glyphFilter: '',
      glyphCategoryFilter: 'all',
      inspectorTab: 'dna',
      statusMessage: 'Estúdio pronto. Selecione uma letra, ajuste o DNA ou importe um rascunho SVG.',
      dnaAdvancedOpen: false,
      syncAlphabet: false,
      livePreviewOpen: true,
      livePreviewText: 'Hamburgefonstiv Áçãõ 2026',
      kernPairLeft: 'A',
      kernPairRight: 'V',
    };
  }

  getState(): StudioState {
    return this.state;
  }

  getProject(): FontProject {
    return this.state.history.present.state;
  }

  getSelectedGlyph(): Glyph | undefined {
    return this.getProject().glyphs[this.state.selectedGlyphName];
  }

  subscribe(listener: StudioListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  private updateUi(partial: Partial<StudioState>): void {
    this.state = { ...this.state, ...partial };
    this.emit();
  }

  setTab(activeTab: StudioTab): void {
    this.updateUi({ activeTab });
  }

  setTool(activeTool: EditorTool): void {
    const labelMap: Record<EditorTool, string> = {
      select: 'Ferramenta Selecionar & Mover Nós (V)',
      pen: 'Ferramenta Caneta (P): clique para criar nós, arraste para curvar, feche no 1º nó ou Enter',
      skeleton: 'Ferramenta Esqueleto Vivo (S): arraste nós ou alças da linha central',
      insert: 'Ferramenta Inserir Nó na Curva (+): clique sobre um contorno',
      knife: 'Ferramenta Faca (K): arraste uma linha sobre o glifo para cortar',
    };
    this.updateUi({ activeTool, statusMessage: labelMap[activeTool] });
  }

  setInspectorTab(inspectorTab: InspectorTab): void {
    this.updateUi({ inspectorTab });
  }

  selectGlyph(glyphName: string): void {
    if (!this.getProject().glyphs[glyphName]) return;
    this.updateUi({
      selectedGlyphName: glyphName,
      selectedNode: null,
      selectedSkeletonNode: null,
      statusMessage: `Editando glifo "${glyphName}"`,
    });
  }

  setSelectedNode(selectedNode: SelectedNodeRef): void {
    this.updateUi({ selectedNode });
  }

  setSelectedSkeletonNode(selectedSkeletonNode: SelectedSkeletonRef): void {
    this.updateUi({ selectedSkeletonNode });
  }

  setPenMode(penMode: 'contour' | 'skeleton'): void {
    this.updateUi({
      penMode,
      statusMessage:
        penMode === 'skeleton'
          ? 'Modo da Caneta: Traço de Esqueleto (expande com a espessura do DNA)'
          : 'Modo da Caneta: Contorno Vetorial (forma fechada direta)',
    });
  }

  getActiveReferenceLayer(): ReferenceImageLayer | null {
    return this.state.referenceLayers[this.state.selectedGlyphName] ?? null;
  }

  setReferenceLayer(glyphName: string, patch: Partial<ReferenceImageLayer> | null): void {
    if (patch === null) {
      const nextLayers = { ...this.state.referenceLayers };
      delete nextLayers[glyphName];
      this.updateUi({
        referenceLayers: nextLayers,
        statusMessage: `Imagem de referência removida do glifo "${glyphName}".`,
      });
      return;
    }

    const existing = this.state.referenceLayers[glyphName] ?? {
      dataUrl: '',
      opacity: 0.38,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      locked: true,
    };
    const updated: ReferenceImageLayer = {
      ...existing,
      ...patch,
    };
    this.updateUi({
      referenceLayers: {
        ...this.state.referenceLayers,
        [glyphName]: updated,
      },
      statusMessage: `Referência de fundo atualizada para "${glyphName}".`,
    });
  }

  loadSampleReferenceForSelectedGlyph(): void {
    const glyphName = this.state.selectedGlyphName;
    const safeChar = escapeXmlText(glyphName);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 700" width="600" height="700">
  <rect x="20" y="20" width="560" height="660" rx="18" fill="#fef3c7" fill-opacity="0.35" stroke="#d97706" stroke-width="4" stroke-dasharray="12 8" />
  <line x1="40" y1="580" x2="560" y2="580" stroke="#dc2626" stroke-width="3" stroke-dasharray="10 6" />
  <line x1="40" y1="120" x2="560" y2="120" stroke="#2563eb" stroke-width="3" stroke-dasharray="10 6" />
  <line x1="300" y1="40" x2="300" y2="660" stroke="#9333ea" stroke-width="2" stroke-dasharray="6 6" />
  <circle cx="300" cy="350" r="210" fill="none" stroke="#d97706" stroke-width="2.5" stroke-dasharray="8 8" />
  <text x="300" y="555" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="520" font-weight="700" fill="#1e293b" fill-opacity="0.65" stroke="#0f172a" stroke-width="6">${safeChar}</text>
</svg>`;
    const dataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
    this.state = {
      ...this.state,
      overlays: {
        ...this.state.overlays,
        reference: true,
      },
    };
    this.setReferenceLayer(glyphName, {
      dataUrl,
      opacity: 0.42,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      locked: true,
    });
  }

  clearSelectedGlyphShapes(): void {
    this.state = {
      ...this.state,
      selectedNode: null,
      selectedSkeletonNode: null,
    };
    this.commitGlyphTransform('Limpar formas do glifo', (g) => clearGlyphShapes(g));
  }

  toggleOverlay(key: keyof CanvasOverlays): void {
    this.updateUi({
      overlays: {
        ...this.state.overlays,
        [key]: !this.state.overlays[key],
      },
    });
  }

  toggleCanvasTheme(): void {
    this.updateUi({
      canvasTheme: this.state.canvasTheme === 'paper' ? 'dark' : 'paper',
    });
  }

  setSpecimenOptions(
    opts: Partial<{ text: string; size: number; kerning: boolean; darkCard: boolean }>
  ): void {
    this.updateUi({
      ...(opts.text !== undefined ? { specimenText: opts.text } : {}),
      ...(opts.size !== undefined ? { specimenSize: opts.size } : {}),
      ...(opts.kerning !== undefined ? { specimenKerning: opts.kerning } : {}),
      ...(opts.darkCard !== undefined ? { specimenDarkCard: opts.darkCard } : {}),
    });
  }

  setGlyphMapFilters(opts: Partial<{ query: string; category: string }>): void {
    this.updateUi({
      ...(opts.query !== undefined ? { glyphFilter: opts.query } : {}),
      ...(opts.category !== undefined ? { glyphCategoryFilter: opts.category } : {}),
    });
  }

  toggleDnaAdvanced(): void {
    this.updateUi({
      dnaAdvancedOpen: !this.state.dnaAdvancedOpen,
    });
  }

  toggleSyncAlphabet(): void {
    const next = !this.state.syncAlphabet;
    this.updateUi({
      syncAlphabet: next,
      statusMessage: next
        ? 'Sync Alfabeto ATIVO: editar sementes recalibra e atualiza letras derivadas automaticamente.'
        : 'Sync Alfabeto DESATIVADO: edições manuais ficam isoladas no glifo atual.',
    });
  }

  toggleLivePreview(): void {
    this.updateUi({
      livePreviewOpen: !this.state.livePreviewOpen,
    });
  }

  setLivePreviewText(text: string): void {
    this.updateUi({
      livePreviewText: text,
    });
  }

  setActiveKernPair(left: string, right: string): void {
    this.updateUi({
      kernPairLeft: left || this.state.kernPairLeft,
      kernPairRight: right || this.state.kernPairRight,
    });
  }

  setManualKernValue(left: string, right: string, value: number): void {
    if (!left || !right) return;
    const curr = this.getProject();
    const rounded = Math.round(value);
    const nextProject = setManualKernPair(curr, left, right, rounded);
    this.state = {
      ...this.state,
      kernPairLeft: left,
      kernPairRight: right,
      history: pushHistory(
        this.state.history,
        nextProject,
        `Kerning manual "${left}${right}" = ${rounded}`
      ),
      statusMessage: `Kerning manual "${left}${right}" definido em ${rounded}.`,
    };
    this.emit();
  }

  autoKernActivePair(): void {
    const left = this.state.kernPairLeft;
    const right = this.state.kernPairRight;
    if (!left || !right) return;
    const curr = this.getProject();
    const computed = computeSinglePairKerning(curr, left, right);
    const nextProject = setManualKernPair(curr, left, right, computed);
    this.state = {
      ...this.state,
      history: pushHistory(
        this.state.history,
        nextProject,
        `Auto-kerning "${left}${right}" = ${computed}`
      ),
      statusMessage: `Auto-kerning aplicado para "${left}${right}": ${computed}.`,
    };
    this.emit();
  }

  updateSelectedGlyphSidebearings(
    patch: { leftSidebearing?: number; rightSidebearing?: number }
  ): void {
    this.commitGlyphTransform(
      `Ajustar sidebearings de "${this.state.selectedGlyphName}"`,
      (g) => updateGlyphSidebearings(g, patch)
    );
  }

  autoSpaceSelectedGlyph(): void {
    const glyphName = this.state.selectedGlyphName;
    const rule = LATIN_DERIVATION_MAP[glyphName];
    const leftEdge = rule?.leftEdge ?? 'flat';
    const rightEdge = rule?.rightEdge ?? 'flat';
    this.commitGlyphTransform(`Auto espaçar "${glyphName}"`, (g, dna) => {
      const sb = estimateOpticalSidebearings(dna, leftEdge, rightEdge);
      return updateGlyphSidebearings(g, {
        leftSidebearing: sb.left,
        rightSidebearing: sb.right,
      });
    });
  }

  shuffleProjectDna(): void {
    const curr = this.getProject();
    const nextDna = shuffleDna(curr.dna);
    const nextProject = regenerateParametricProject(curr, nextDna);
    this.state = {
      ...this.state,
      selectedNode: null,
      selectedSkeletonNode: null,
      history: pushHistory(this.state.history, nextProject, 'Shuffle DNA tipográfico'),
      statusMessage: `DNA embaralhado (haste ${nextDna.stroke.stemWidth}u, largura ${nextDna.proportions.widthFactor.toFixed(2)}x, look ${nextDna.style.look ?? 'normal'}).`,
    };
    this.emit();
  }

  applyRecipePreset(recipe: DnaRecipePreset): void {
    const curr = this.getProject();
    const nextDna = cloneDna(curr.dna);
    let label = `Receita ${recipe}`;

    switch (recipe) {
      case 'neutral':
        nextDna.style.italicAngle = 0;
        nextDna.proportions.widthFactor = 1.0;
        nextDna.style.look = 'normal';
        nextDna.style.filletRadius = 0;
        label = 'Receita Neutro';
        break;
      case 'italic':
        nextDna.style.italicAngle = 11;
        label = 'Receita Itálico';
        break;
      case 'backslant':
        nextDna.style.italicAngle = -9;
        label = 'Receita Backslant';
        break;
      case 'condensed':
        nextDna.proportions.widthFactor = 0.8;
        label = 'Receita Condensada';
        break;
      case 'extended':
        nextDna.proportions.widthFactor = 1.24;
        label = 'Receita Expandida';
        break;
      case 'ink-trap':
        nextDna.style.look = 'ink-trap';
        nextDna.optical.inkTrapDepth = 0.28;
        label = 'Receita Ink Trap';
        break;
      case 'dots':
        nextDna.style.look = 'dots';
        nextDna.style.dotDensity = 1.0;
        label = 'Receita Pontos';
        break;
    }

    const nextProject = regenerateParametricProject(curr, nextDna);
    this.state = {
      ...this.state,
      selectedNode: null,
      selectedSkeletonNode: null,
      history: pushHistory(this.state.history, nextProject, label),
      statusMessage: `${label} aplicada aos glifos paramétricos.`,
    };
    this.emit();
  }

  updateMetadata(
    partial: Partial<{
      familyName: string;
      styleName: string;
      designer: string;
      version: string;
      license: string;
      copyright: string;
      weightClass: number;
      description: string;
    }>
  ): void {
    const curr = this.getProject();
    const nextProject: FontProject = {
      ...curr,
      metadata: {
        ...curr.metadata,
        ...partial,
        updatedAt: new Date().toISOString(),
      },
    };
    this.state = {
      ...this.state,
      history: pushHistory(this.state.history, nextProject, 'Atualizar metadados'),
      statusMessage: `Família atualizada para "${nextProject.metadata.familyName}"`,
    };
    this.emit();
  }

  importSfntBinary(bytes: Uint8Array): { importedGlyphCount: number; warnings: string[] } {
    const { project, importedGlyphCount, warnings } = importSfntFontToProject(bytes);
    const firstGlyph = project.glyphs.H ? 'H' : Object.keys(project.glyphs)[0] ?? 'H';
    const warnSuffix = warnings.length > 0 ? ` — ${warnings[0]}` : '';
    this.state = {
      ...this.state,
      history: createHistory(
        project,
        `Fonte "${project.metadata.familyName}" importada (${importedGlyphCount} glifos)`,
        80
      ),
      selectedGlyphName: firstGlyph,
      selectedNode: null,
      selectedSkeletonNode: null,
      statusMessage: `Fonte "${project.metadata.familyName}" importada (${importedGlyphCount} glifos).${warnSuffix}`,
    };
    this.emit();
    return { importedGlyphCount, warnings };
  }

  switchPreset(preset: TypefaceDNAPreset): void {
    const curr = this.getProject();
    const nextDna = createDefaultDNA(preset);
    const nextProject = regenerateParametricProject(curr, nextDna);
    this.state = {
      ...this.state,
      selectedNode: null,
      selectedSkeletonNode: null,
      history: pushHistory(this.state.history, nextProject, `Preset ${preset}`),
      statusMessage: `Preset "${preset}" aplicado aos glifos paramétricos.`,
    };
    this.emit();
  }

  previewDnaChange(mutator: (dna: TypefaceDNA) => void): void {
    const curr = this.getProject();
    const nextDna = cloneDna(curr.dna);
    mutator(nextDna);
    const nextProject = regenerateParametricProject(curr, nextDna);
    this.state = {
      ...this.state,
      history: {
        ...this.state.history,
        present: {
          ...this.state.history.present,
          state: nextProject,
        },
      },
    };
    this.emit();
  }

  updateDna(mutator: (dna: TypefaceDNA) => void, label = 'Ajustar DNA tipográfico'): void {
    const curr = this.getProject();
    const nextDna = cloneDna(curr.dna);
    mutator(nextDna);
    const nextProject = regenerateParametricProject(curr, nextDna);
    this.state = {
      ...this.state,
      history: pushHistory(this.state.history, nextProject, label),
      statusMessage: `${label} aplicado.`,
    };
    this.emit();
  }

  commitSnapshot(baselineProject: FontProject, label: string): void {
    const currentPresent = this.getProject();
    if (Object.is(baselineProject, currentPresent)) return;
    const syncedPresent = this.state.syncAlphabet
      ? syncProjectFromEditedSeeds(currentPresent, this.state.selectedGlyphName)
      : currentPresent;
    const restoredBase = {
      ...this.state.history,
      present: {
        ...this.state.history.present,
        state: baselineProject,
      },
    };
    this.state = {
      ...this.state,
      history: pushHistory(restoredBase, syncedPresent, label),
      statusMessage:
        this.state.syncAlphabet && syncedPresent !== currentPresent
          ? `${label} (alfabeto sincronizado)`
          : label,
    };
    this.emit();
  }

  deriveAllFromSeeds(extractDna = true): void {
    const curr = this.getProject();
    const { project: derived, generatedGlyphs, extractionReport } = deriveAlphabetFromSeeds(curr, {
      extractDna,
      overwriteExisting: true,
    });
    const withKern = applyAutoKerning(derived);
    const reportNote = extractionReport
      ? ` DNA calibrado de [${extractionReport.measuredFromSeeds.join(', ')}] (stem=${extractionReport.estimatedStemWidth}).`
      : '';
    this.state = {
      ...this.state,
      selectedNode: null,
      selectedSkeletonNode: null,
      history: pushHistory(this.state.history, withKern, 'Desmembrar alfabeto das sementes'),
      statusMessage: `${generatedGlyphs.length} glifos derivados a partir das sementes.${reportNote}`,
    };
    this.emit();
  }

  recomputeAutoKerning(): void {
    const curr = this.getProject();
    const nextProject = applyAutoKerning(curr);
    this.state = {
      ...this.state,
      history: pushHistory(
        this.state.history,
        nextProject,
        `Recalcular kerning (${nextProject.kerning.length} pares)`
      ),
      statusMessage: `Kerning recalculado: ${nextProject.kerning.length} pares ópticos aplicados.`,
    };
    this.emit();
  }

  importSvgToSelectedGlyph(
    svgMarkup: string,
    options: { glyphName?: string; asSeed?: boolean; extractAndDerive?: boolean } = {}
  ): void {
    const targetName = options.glyphName ?? this.state.selectedGlyphName;
    const curr = this.getProject();
    const imported = importSketchSvgAsGlyph(svgMarkup, {
      glyphName: targetName,
      dna: curr.dna,
      isSeed: options.asSeed ?? true,
    });

    let nextProject: FontProject = {
      ...curr,
      metadata: {
        ...curr.metadata,
        updatedAt: new Date().toISOString(),
      },
      glyphs: {
        ...curr.glyphs,
        [targetName]: imported,
      },
    };

    if (options.extractAndDerive) {
      // Prioriza sementes desenhadas/importadas (`outline`) para que sementes paramétricas antigas não anulem o rascunho novo
      const outlineSeeds = Object.values(nextProject.glyphs).filter(
        (g) => g.isSeed && g.editMode !== 'parametric'
      );
      if (outlineSeeds.length > 0) {
        const extracted = extractDnaFromSeedGlyphs(outlineSeeds, nextProject.dna);
        nextProject = { ...nextProject, dna: extracted.dna };
      }
      const derived = deriveAlphabetFromSeeds(nextProject, {
        extractDna: false,
        overwriteExisting: true,
      });
      nextProject = applyAutoKerning(derived.project);
    }

    this.state = {
      ...this.state,
      selectedGlyphName: targetName,
      selectedNode: null,
      selectedSkeletonNode: null,
      history: pushHistory(this.state.history, nextProject, `Importar SVG em "${targetName}"`),
      statusMessage: options.extractAndDerive
        ? `Rascunho "${targetName}" importado, DNA extraído e alfabeto desmembrado.`
        : `Rascunho SVG importado para "${targetName}".`,
    };
    this.emit();
  }

  toggleSeedStatus(glyphName: string): void {
    const curr = this.getProject();
    const g = curr.glyphs[glyphName];
    if (!g) return;
    const nextProject = applyGlyphEdit(curr, glyphName, (target) => ({
      ...target,
      isSeed: !target.isSeed,
    }));
    this.state = {
      ...this.state,
      history: pushHistory(
        this.state.history,
        nextProject,
        g.isSeed ? `Desmarcar semente "${glyphName}"` : `Marcar "${glyphName}" como semente`
      ),
      statusMessage: g.isSeed
        ? `"${glyphName}" removida das letras-semente.`
        : `"${glyphName}" marcada como letra-semente.`,
    };
    this.emit();
  }

  previewGlyphTransform(updater: (glyph: Glyph, dna: TypefaceDNA) => Glyph): void {
    const curr = this.getProject();
    const nextProject = applyGlyphEdit(curr, this.state.selectedGlyphName, (g) =>
      updater(g, curr.dna)
    );
    this.state = {
      ...this.state,
      history: {
        ...this.state.history,
        present: {
          ...this.state.history.present,
          state: nextProject,
        },
      },
    };
    this.emit();
  }

  commitGlyphTransform(
    label: string,
    updater: (glyph: Glyph, dna: TypefaceDNA) => Glyph
  ): void {
    const curr = this.getProject();
    const nextProject = applyGlyphEdit(curr, this.state.selectedGlyphName, (g) =>
      updater(g, curr.dna)
    );
    const syncedProject = this.state.syncAlphabet
      ? syncProjectFromEditedSeeds(nextProject, this.state.selectedGlyphName)
      : nextProject;
    this.state = {
      ...this.state,
      history: pushHistory(this.state.history, syncedProject, label),
      statusMessage:
        this.state.syncAlphabet && syncedProject !== nextProject
          ? `${label} (alfabeto sincronizado)`
          : label,
    };
    this.emit();
  }

  undo(): void {
    const nextHistory = undoHistory(this.state.history);
    if (nextHistory === this.state.history) return;
    this.state = {
      ...this.state,
      selectedNode: null,
      selectedSkeletonNode: null,
      history: nextHistory,
      statusMessage: `Desfeito. Estado atual: ${nextHistory.present.label}`,
    };
    this.emit();
  }

  redo(): void {
    const nextHistory = redoHistory(this.state.history);
    if (nextHistory === this.state.history) return;
    this.state = {
      ...this.state,
      selectedNode: null,
      selectedSkeletonNode: null,
      history: nextHistory,
      statusMessage: `Refeito: ${nextHistory.present.label}`,
    };
    this.emit();
  }

  loadProjectJson(json: string): void {
    const project = deserializeProject(json);
    const firstGlyph = project.glyphs.H ? 'H' : Object.keys(project.glyphs)[0] ?? 'H';
    this.state = {
      ...this.state,
      history: createHistory(project, `Projeto "${project.metadata.familyName}" carregado`, 80),
      selectedGlyphName: firstGlyph,
      selectedNode: null,
      selectedSkeletonNode: null,
      statusMessage: `Projeto "${project.metadata.familyName}" aberto (${Object.keys(project.glyphs).length} glifos).`,
    };
    this.emit();
  }
}
