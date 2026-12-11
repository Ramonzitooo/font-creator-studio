import {
  canRedo,
  canUndo,
  compileProjectToOtf,
  compileProjectToTtf,
  compileProjectToWoff,
  exportGlyphSvg,
  generateFontFaceCss,
  renderSpecimenSvg,
  serializeProject,
  type FontProject,
  type TypefaceDNAPreset,
} from '../core/index.ts';
import { CanvasController } from './canvas-controller.ts';
import { mountStudioPanels } from './panels.ts';
import { StudioStore, type CanvasOverlays, type EditorTool, type InspectorTab, type StudioTab } from './state.ts';

const SAMPLE_SKETCH_H = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 700">
  <path d="M 40 0 H 165 V 700 H 40 Z M 415 0 H 540 V 700 H 415 Z M 165 305 H 415 V 390 H 165 Z" />
</svg>`;

const SAMPLE_SKETCH_O = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 726">
  <path d="M 300 0 C 480 0 560 155 560 363 C 560 571 480 726 300 726 C 120 726 40 571 40 363 C 40 155 120 0 300 0 Z M 300 84 C 190 84 152 200 152 363 C 152 526 190 642 300 642 C 410 642 448 526 448 363 C 448 200 410 84 300 84 Z" />
</svg>`;

function triggerBinaryDownload(bytes: Uint8Array, fileName: string, mime: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function triggerTextDownload(text: string, fileName: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const store = new StudioStore();
const panels = mountStudioPanels(store);

const familyInput = document.getElementById('input-family-name') as HTMLInputElement;
const presetSelect = document.getElementById('select-preset') as HTMLSelectElement;
const btnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
const btnRedo = document.getElementById('btn-redo') as HTMLButtonElement;

const viewEditor = document.getElementById('view-editor')!;
const viewSpecimen = document.getElementById('view-specimen')!;
const viewGlyphMap = document.getElementById('view-glyph-map')!;

const hudCoords = document.getElementById('hud-coords')!;
const hudZoom = document.getElementById('hud-zoom')!;
const statusMessage = document.getElementById('status-message')!;
const statusMeta = document.getElementById('status-meta')!;

const canvasEl = document.getElementById('glyph-canvas') as HTMLCanvasElement;
const canvasCtrl = new CanvasController(canvasEl, store, (hud) => {
  hudZoom.textContent = `${hud.zoomPercent}%`;
  if (hud.cursorFont) {
    hudCoords.textContent = `X: ${hud.cursorFont.x}  Y: ${hud.cursorFont.y}`;
  }
});

// Abas principais
document.querySelectorAll<HTMLButtonElement>('.mode-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    store.setTab(btn.dataset.tab as StudioTab);
  });
});

// Abas do inspetor direito
document.querySelectorAll<HTMLButtonElement>('.insp-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    store.setInspectorTab(btn.dataset.insp as InspectorTab);
  });
});

// Ferramentas vetoriais
document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => {
    store.setTool(btn.dataset.tool as EditorTool);
  });
});

// Overlays & Zoom
document.querySelectorAll<HTMLButtonElement>('[data-overlay]').forEach((btn) => {
  btn.addEventListener('click', () => {
    store.toggleOverlay(btn.dataset.overlay as keyof CanvasOverlays);
  });
});

document.getElementById('btn-canvas-theme')?.addEventListener('click', () => store.toggleCanvasTheme());
document.getElementById('btn-fit-canvas')?.addEventListener('click', () => canvasCtrl.fitToScreen());
document.getElementById('btn-zoom-in')?.addEventListener('click', () => canvasCtrl.zoomBy(1.2));
document.getElementById('btn-zoom-out')?.addEventListener('click', () => canvasCtrl.zoomBy(1 / 1.2));

// Ações de projeto na Topbar
familyInput.addEventListener('change', () => {
  const nextName = familyInput.value.trim();
  if (nextName) store.updateMetadata({ familyName: nextName });
});

presetSelect.addEventListener('change', () => {
  store.switchPreset(presetSelect.value as TypefaceDNAPreset);
});

btnUndo.addEventListener('click', () => store.undo());
btnRedo.addEventListener('click', () => store.redo());
document.getElementById('btn-derive-all')?.addEventListener('click', () => store.deriveAllFromSeeds(true));

const btnSyncAlphabet = document.getElementById('btn-sync-alphabet') as HTMLButtonElement | null;
btnSyncAlphabet?.addEventListener('click', () => store.toggleSyncAlphabet());

// Prova ao Vivo embutida no Editor de Glifo
const editorLiveDock = document.getElementById('editor-live-dock');
const editorLiveInput = document.getElementById('editor-live-input') as HTMLInputElement | null;
const editorLiveStrip = document.getElementById('editor-live-strip');
const btnToggleLivePreview = document.getElementById('btn-toggle-live-preview') as HTMLButtonElement | null;

btnToggleLivePreview?.addEventListener('click', () => store.toggleLivePreview());
editorLiveInput?.addEventListener('input', () => store.setLivePreviewText(editorLiveInput.value));

function saveProjectAsJson(): void {
  const proj = store.getProject();
  const slug = proj.metadata.familyName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'fonte';
  triggerTextDownload(serializeProject(proj), `${slug}.json`, 'application/json');
  statusMessage.textContent = `Projeto "${proj.metadata.familyName}" salvo em ${slug}.json`;
}

document.getElementById('btn-save-json')?.addEventListener('click', saveProjectAsJson);

// Ctrl+S / Cmd+S salva o projeto em JSON em qualquer aba do estúdio
window.addEventListener('keydown', (ev) => {
  if (!(ev.ctrlKey || ev.metaKey) || ev.key.toLowerCase() !== 's') return;
  ev.preventDefault();
  saveProjectAsJson();
});

const openJsonInput = document.getElementById('input-open-json') as HTMLInputElement;
document.getElementById('btn-open-json')?.addEventListener('click', () => openJsonInput.click());
openJsonInput.addEventListener('change', async () => {
  const file = openJsonInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    store.loadProjectJson(text);
  } catch (err) {
    statusMessage.textContent = err instanceof Error ? err.message : 'Erro ao abrir arquivo JSON.';
  } finally {
    openJsonInput.value = '';
  }
});

document.getElementById('btn-export-ttf')?.addEventListener('click', () => {
  try {
    const result = compileProjectToTtf(store.getProject(), { autoKerning: true, removeOverlaps: true });
    triggerBinaryDownload(result.bytes, result.fileName, 'font/ttf');
    statusMessage.textContent = `Exportado ${result.fileName} (${result.glyphCount} glifos, ${result.kerningPairCount} pares de kerning).`;
  } catch (err) {
    console.error('Falha ao exportar TTF:', err);
    statusMessage.textContent = `Erro ao exportar TTF: ${err instanceof Error ? err.message : 'falha na compilação.'}`;
  }
});

document.getElementById('btn-export-otf')?.addEventListener('click', () => {
  try {
    const result = compileProjectToOtf(store.getProject(), { autoKerning: true, removeOverlaps: true });
    triggerBinaryDownload(result.bytes, result.fileName, 'font/otf');
    statusMessage.textContent = `Exportado ${result.fileName} (${result.glyphCount} glifos, ${result.kerningPairCount} pares de kerning).`;
  } catch (err) {
    console.error('Falha ao exportar OTF:', err);
    statusMessage.textContent = `Erro ao exportar OTF: ${err instanceof Error ? err.message : 'falha na compilação.'}`;
  }
});

// Font Studio (Prova ao Vivo)
const specimenInput = document.getElementById('specimen-input') as HTMLInputElement;
const specimenSize = document.getElementById('specimen-size') as HTMLInputElement;
const specimenSizeVal = document.getElementById('specimen-size-val')!;
const specimenKernToggle = document.getElementById('specimen-kern-toggle') as HTMLInputElement;
const specimenStage = document.getElementById('specimen-stage')!;
const liveHeadline = document.getElementById('live-font-headline')!;
const liveParagraph = document.getElementById('live-font-paragraph')!;
const specimenWaterfall = document.getElementById('specimen-waterfall');
const specimenSvgContainer = document.getElementById('specimen-svg-container')!;

const kernLeftInput = document.getElementById('kern-left-input') as HTMLInputElement | null;
const kernRightInput = document.getElementById('kern-right-input') as HTMLInputElement | null;
const kernValueRange = document.getElementById('kern-value-range') as HTMLInputElement | null;
const kernValueReadout = document.getElementById('kern-value-readout');

const syncKernPairFromInputs = (): void => {
  const left = kernLeftInput?.value.trim() || 'A';
  const right = kernRightInput?.value.trim() || 'V';
  store.setActiveKernPair(left, right);
};
kernLeftInput?.addEventListener('change', syncKernPairFromInputs);
kernRightInput?.addEventListener('change', syncKernPairFromInputs);

kernValueRange?.addEventListener('input', () => {
  const val = Number(kernValueRange.value);
  if (kernValueReadout) kernValueReadout.textContent = `${val > 0 ? '+' : ''}${val}`;
  const state = store.getState();
  store.setManualKernValue(state.kernPairLeft, state.kernPairRight, val);
});

document.getElementById('btn-kern-auto')?.addEventListener('click', () => {
  store.autoKernActivePair();
});

document.getElementById('btn-kern-reset')?.addEventListener('click', () => {
  const state = store.getState();
  store.setManualKernValue(state.kernPairLeft, state.kernPairRight, 0);
});

document.querySelectorAll<HTMLButtonElement>('[data-kern-left][data-kern-right]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const left = btn.dataset.kernLeft ?? 'A';
    const right = btn.dataset.kernRight ?? 'V';
    store.setActiveKernPair(left, right);
  });
});

specimenInput.addEventListener('input', () => store.setSpecimenOptions({ text: specimenInput.value }));
specimenSize.addEventListener('input', () => {
  const size = Number(specimenSize.value);
  specimenSizeVal.textContent = String(size);
  store.setSpecimenOptions({ size });
});
specimenKernToggle.addEventListener('change', () =>
  store.setSpecimenOptions({ kerning: specimenKernToggle.checked })
);
document.getElementById('specimen-card-toggle')?.addEventListener('click', () => {
  store.setSpecimenOptions({ darkCard: !store.getState().specimenDarkCard });
});

document.querySelectorAll<HTMLButtonElement>('[data-specimen]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const text = btn.dataset.specimen ?? '';
    specimenInput.value = text;
    store.setSpecimenOptions({ text });
  });
});

// Mapa de Glifos
const mapSearch = document.getElementById('map-search') as HTMLInputElement;
mapSearch.addEventListener('input', () => store.setGlyphMapFilters({ query: mapSearch.value }));

document.querySelectorAll<HTMLButtonElement>('#map-category-pills [data-cat]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document
      .querySelectorAll('#map-category-pills [data-cat]')
      .forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    store.setGlyphMapFilters({ category: btn.dataset.cat ?? 'all' });
  });
});

document.getElementById('btn-map-rekernel')?.addEventListener('click', () => {
  store.recomputeAutoKerning();
});

// Modal Importar SVG
const svgModal = document.getElementById('svg-modal')!;
const svgTargetInput = document.getElementById('svg-target-glyph') as HTMLInputElement;
const svgFileUpload = document.getElementById('svg-file-upload') as HTMLInputElement;
const svgMarkupInput = document.getElementById('svg-markup-input') as HTMLTextAreaElement;
const svgMarkSeed = document.getElementById('svg-mark-seed') as HTMLInputElement;
const svgAutoDerive = document.getElementById('svg-auto-derive') as HTMLInputElement;
const svgModalError = document.getElementById('svg-modal-error')!;

const openSvgModal = (): void => {
  svgTargetInput.value = store.getState().selectedGlyphName;
  svgModalError.classList.add('is-hidden');
  svgModal.classList.remove('is-hidden');
};
const closeSvgModal = (): void => svgModal.classList.add('is-hidden');

document.getElementById('btn-open-svg')?.addEventListener('click', openSvgModal);
document.getElementById('btn-close-svg')?.addEventListener('click', closeSvgModal);
document.getElementById('btn-cancel-svg')?.addEventListener('click', closeSvgModal);

document.getElementById('btn-svg-sample-h')?.addEventListener('click', () => {
  svgTargetInput.value = 'H';
  svgMarkupInput.value = SAMPLE_SKETCH_H;
});
document.getElementById('btn-svg-sample-o')?.addEventListener('click', () => {
  svgTargetInput.value = 'O';
  svgMarkupInput.value = SAMPLE_SKETCH_O;
});

svgFileUpload.addEventListener('change', async () => {
  const file = svgFileUpload.files?.[0];
  if (!file) return;
  svgMarkupInput.value = await file.text();
  svgFileUpload.value = '';
});

document.getElementById('btn-confirm-svg')?.addEventListener('click', () => {
  try {
    const targetName = svgTargetInput.value.trim() || store.getState().selectedGlyphName;
    store.importSvgToSelectedGlyph(svgMarkupInput.value, {
      glyphName: targetName,
      asSeed: svgMarkSeed.checked,
      extractAndDerive: svgAutoDerive.checked,
    });
    closeSvgModal();
    canvasCtrl.fitToScreen();
  } catch (err) {
    svgModalError.textContent = err instanceof Error ? err.message : 'SVG inválido.';
    svgModalError.classList.remove('is-hidden');
  }
});

// Modal Foundry: Metadados, Webfont & Importar TTF
const foundryModal = document.getElementById('foundry-modal');
const foundryFamily = document.getElementById('foundry-family') as HTMLInputElement | null;
const foundryStyle = document.getElementById('foundry-style') as HTMLInputElement | null;
const foundryWeight = document.getElementById('foundry-weight') as HTMLInputElement | null;
const foundryDesigner = document.getElementById('foundry-designer') as HTMLInputElement | null;
const foundryVersion = document.getElementById('foundry-version') as HTMLInputElement | null;
const foundryLicense = document.getElementById('foundry-license') as HTMLInputElement | null;
const foundryCopyright = document.getElementById('foundry-copyright') as HTMLInputElement | null;
const foundryCssPreview = document.getElementById('foundry-css-preview');
const foundryImportInput = document.getElementById('input-import-ttf') as HTMLInputElement | null;
const foundryStatusNote = document.getElementById('foundry-status-note');

const showFoundryNote = (msg: string, isError = false): void => {
  if (!foundryStatusNote) return;
  foundryStatusNote.textContent = msg;
  foundryStatusNote.classList.toggle('is-error', isError);
  foundryStatusNote.classList.remove('is-hidden');
};

const populateFoundryModal = (): void => {
  const proj = store.getProject();
  const meta = proj.metadata;
  if (foundryFamily) foundryFamily.value = meta.familyName;
  if (foundryStyle) foundryStyle.value = meta.styleName;
  if (foundryWeight) foundryWeight.value = String(meta.weightClass ?? 400);
  if (foundryDesigner) foundryDesigner.value = meta.designer ?? '';
  if (foundryVersion) foundryVersion.value = meta.version ?? '1.000';
  if (foundryLicense) foundryLicense.value = meta.license ?? '';
  if (foundryCopyright) foundryCopyright.value = meta.copyright ?? '';
  if (foundryCssPreview) foundryCssPreview.textContent = generateFontFaceCss(proj);
};

const openFoundryModal = (): void => {
  populateFoundryModal();
  foundryStatusNote?.classList.add('is-hidden');
  foundryModal?.classList.remove('is-hidden');
};
const closeFoundryModal = (): void => {
  foundryModal?.classList.add('is-hidden');
};

document.getElementById('btn-open-foundry')?.addEventListener('click', openFoundryModal);
document.getElementById('btn-close-foundry')?.addEventListener('click', closeFoundryModal);
document.getElementById('btn-done-foundry')?.addEventListener('click', closeFoundryModal);

document.getElementById('btn-save-metadata')?.addEventListener('click', () => {
  const rawWeight = Number(foundryWeight?.value ?? 400);
  const weightClass = Number.isFinite(rawWeight)
    ? Math.max(100, Math.min(900, Math.round(rawWeight)))
    : 400;
  store.updateMetadata({
    familyName: foundryFamily?.value.trim() || store.getProject().metadata.familyName,
    styleName: foundryStyle?.value.trim() || 'Regular',
    weightClass,
    designer: foundryDesigner?.value.trim() ?? '',
    version: foundryVersion?.value.trim() || '1.000',
    license: foundryLicense?.value.trim() ?? '',
    copyright: foundryCopyright?.value.trim() ?? '',
  });
  populateFoundryModal();
  showFoundryNote('Metadados OpenType atualizados no projeto.');
});

document.getElementById('btn-export-woff')?.addEventListener('click', async () => {
  try {
    const result = await compileProjectToWoff(store.getProject(), {
      autoKerning: true,
      removeOverlaps: true,
    });
    triggerBinaryDownload(result.bytes, result.fileName, 'font/woff');
    const msg = `Exportado ${result.fileName} (${result.glyphCount} glifos, ${result.compressed ? 'comprimido' : 'sem compressão'}).`;
    statusMessage.textContent = msg;
    showFoundryNote(msg);
  } catch (err) {
    showFoundryNote(err instanceof Error ? err.message : 'Erro ao gerar .WOFF.', true);
  }
});

document.getElementById('btn-copy-css')?.addEventListener('click', async () => {
  const css = generateFontFaceCss(store.getProject());
  if (foundryCssPreview) foundryCssPreview.textContent = css;
  try {
    await navigator.clipboard.writeText(css);
    showFoundryNote('Bloco @font-face CSS copiado para a área de transferência.');
  } catch {
    showFoundryNote('CSS atualizado na prévia acima (selecione e copie com Ctrl+C).');
  }
});

document.getElementById('btn-export-glyph-svg')?.addEventListener('click', () => {
  const proj = store.getProject();
  const glyph = store.getSelectedGlyph();
  if (!glyph) {
    showFoundryNote('Nenhum glifo selecionado para exportar.', true);
    return;
  }
  const slug = proj.metadata.familyName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'fonte';
  const svg = exportGlyphSvg(glyph, proj.dna, { showGuides: true });
  triggerTextDownload(svg, `${slug}-${glyph.name}.svg`, 'image/svg+xml');
  showFoundryNote(`Glifo "${glyph.name}" exportado em SVG com linhas guia.`);
});

document.getElementById('btn-export-specimen-svg')?.addEventListener('click', () => {
  const state = store.getState();
  const proj = store.getProject();
  const slug = proj.metadata.familyName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'fonte';
  const svg = renderSpecimenSvg(proj, state.specimenText || proj.metadata.familyName, {
    fontSize: 72,
    showMetricsGuides: true,
  });
  triggerTextDownload(svg, `${slug}-specimen.svg`, 'image/svg+xml');
  showFoundryNote('Prova vetorial completa exportada em SVG.');
});

const handleImportTtfFile = async (file: File): Promise<void> => {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { importedGlyphCount, warnings } = store.importSfntBinary(bytes);
    populateFoundryModal();
    canvasCtrl.fitToScreen();
    const warnSuffix = warnings.length > 0 ? ` Avisos: ${warnings.join(' | ')}` : '';
    showFoundryNote(`Fonte "${file.name}" importada (${importedGlyphCount} glifos).${warnSuffix}`);
  } catch (err) {
    showFoundryNote(err instanceof Error ? err.message : 'Erro ao importar fonte TTF/OTF.', true);
  } finally {
    if (foundryImportInput) foundryImportInput.value = '';
  }
};

document.getElementById('btn-import-ttf')?.addEventListener('click', async () => {
  const file = foundryImportInput?.files?.[0];
  if (!file) {
    foundryImportInput?.click();
    return;
  }
  await handleImportTtfFile(file);
});

foundryImportInput?.addEventListener('change', async () => {
  const file = foundryImportInput.files?.[0];
  if (!file) return;
  await handleImportTtfFile(file);
});

// Compilação ao vivo de fonte TTF no FontFace do navegador quando a aba Font Studio está ativa
let lastCompiledProject: FontProject | null = null;
let activeLiveFontFace: FontFace | null = null;
let compileVersion = 0;

const WATERFALL_SIZES = [72, 52, 36, 24, 18];

async function syncLiveSpecimenFont(project: FontProject, state: ReturnType<StudioStore['getState']>): Promise<void> {
  const effectiveProject = state.specimenKerning ? project : { ...project, kerning: [] };
  const displayText = state.specimenText || project.metadata.familyName;

  liveHeadline.textContent = displayText;
  liveHeadline.style.fontSize = `${state.specimenSize}px`;
  liveHeadline.style.fontKerning = state.specimenKerning ? 'normal' : 'none';
  liveParagraph.style.fontKerning = state.specimenKerning ? 'normal' : 'none';
  specimenStage.classList.toggle('is-dark', state.specimenDarkCard);

  if (specimenWaterfall) {
    specimenWaterfall.innerHTML = '';
    for (const px of WATERFALL_SIZES) {
      const row = document.createElement('div');
      row.className = 'waterfall-row';
      const label = document.createElement('span');
      label.className = 'waterfall-size';
      label.textContent = `${px}px`;
      const sample = document.createElement('div');
      sample.className = 'waterfall-sample';
      sample.style.fontSize = `${px}px`;
      sample.style.fontKerning = state.specimenKerning ? 'normal' : 'none';
      sample.textContent = displayText;
      row.append(label, sample);
      specimenWaterfall.appendChild(row);
    }
  }

  specimenSvgContainer.innerHTML = renderSpecimenSvg(
    effectiveProject,
    displayText,
    {
      fontSize: Math.max(54, Math.min(110, state.specimenSize)),
      showMetricsGuides: true,
      fill: state.specimenDarkCard ? '#f3f4f6' : '#111827',
      background: state.specimenDarkCard ? '#131418' : '#f8f7f4',
    }
  );

  if (project !== lastCompiledProject) {
    lastCompiledProject = project;
    const myVersion = ++compileVersion;
    try {
      const ttf = compileProjectToTtf(project, { autoKerning: false, removeOverlaps: true });
      const copy = new Uint8Array(ttf.bytes.byteLength);
      copy.set(ttf.bytes);
      const face = new FontFace('LiveStudioFont', copy.buffer);
      await face.load();
      if (myVersion !== compileVersion) return;
      if (activeLiveFontFace) {
        document.fonts.delete(activeLiveFontFace);
      }
      document.fonts.add(face);
      activeLiveFontFace = face;
    } catch (err) {
      console.error('Erro ao montar fonte ao vivo no FontFace:', err);
    }
  }
}

let lastLiveStripProject: FontProject | null = null;
let lastLiveStripText = '';
let lastLiveStripTheme = '';

store.subscribe((state) => {
  const project = state.history.present.state;

  if (document.activeElement !== familyInput) {
    familyInput.value = project.metadata.familyName;
  }

  btnUndo.disabled = !canUndo(state.history);
  btnRedo.disabled = !canRedo(state.history);

  if (btnSyncAlphabet) {
    btnSyncAlphabet.textContent = state.syncAlphabet ? 'Sync Alfabeto: ON' : 'Sync Alfabeto: OFF';
    btnSyncAlphabet.classList.toggle('is-active', state.syncAlphabet);
  }

  viewEditor.classList.toggle('is-hidden', state.activeTab !== 'editor');
  viewSpecimen.classList.toggle('is-hidden', state.activeTab !== 'specimen');
  viewGlyphMap.classList.toggle('is-hidden', state.activeTab !== 'glyph-map');

  document.querySelectorAll<HTMLButtonElement>('.mode-tab').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tab === state.activeTab);
  });

  document.querySelectorAll<HTMLButtonElement>('.insp-tab').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.insp === state.inspectorTab);
  });
  document.getElementById('insp-panel-dna')!.classList.toggle('is-hidden', state.inspectorTab !== 'dna');
  document.getElementById('insp-panel-glyph')!.classList.toggle('is-hidden', state.inspectorTab !== 'glyph');
  document.getElementById('insp-panel-copilot')!.classList.toggle('is-hidden', state.inspectorTab !== 'copilot');

  document.querySelectorAll<HTMLButtonElement>('.tool-dock [data-tool]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tool === state.activeTool);
  });

  document.querySelectorAll<HTMLButtonElement>('.canvas-hud [data-overlay]').forEach((btn) => {
    const key = btn.dataset.overlay as keyof CanvasOverlays;
    btn.classList.toggle('is-active', Boolean(state.overlays[key]));
  });
  document
    .getElementById('btn-canvas-theme')
    ?.classList.toggle('is-active', state.canvasTheme === 'dark');

  // Sincronização da barra de Prova ao Vivo no Editor
  btnToggleLivePreview?.classList.toggle('is-active', state.livePreviewOpen);
  editorLiveDock?.classList.toggle('is-hidden', !state.livePreviewOpen);
  if (editorLiveInput && document.activeElement !== editorLiveInput) {
    editorLiveInput.value = state.livePreviewText;
  }
  if (editorLiveStrip && state.activeTab === 'editor' && state.livePreviewOpen) {
    const liveText = state.livePreviewText || project.metadata.familyName;
    if (
      project !== lastLiveStripProject ||
      liveText !== lastLiveStripText ||
      state.canvasTheme !== lastLiveStripTheme
    ) {
      editorLiveStrip.classList.toggle('is-dark', state.canvasTheme === 'dark');
      editorLiveStrip.innerHTML = renderSpecimenSvg(project, liveText, {
        fontSize: 32,
        showMetricsGuides: false,
        fill: state.canvasTheme === 'dark' ? '#f3f4f6' : '#111827',
        background: state.canvasTheme === 'dark' ? '#131418' : '#f8f7f4',
      });
      lastLiveStripProject = project;
      lastLiveStripText = liveText;
      lastLiveStripTheme = state.canvasTheme;
    }
  }

  // Sincronização do Editor de Kerning Manual
  if (kernLeftInput && document.activeElement !== kernLeftInput) {
    kernLeftInput.value = state.kernPairLeft;
  }
  if (kernRightInput && document.activeElement !== kernRightInput) {
    kernRightInput.value = state.kernPairRight;
  }
  const activePair = project.kerning.find(
    (k) => k.left === state.kernPairLeft && k.right === state.kernPairRight
  );
  const kernVal = activePair?.value ?? 0;
  if (kernValueRange && document.activeElement !== kernValueRange) {
    kernValueRange.value = String(kernVal);
  }
  if (kernValueReadout) {
    kernValueReadout.textContent = `${kernVal > 0 ? '+' : ''}${kernVal}`;
  }
  document.querySelectorAll<HTMLButtonElement>('[data-kern-left][data-kern-right]').forEach((btn) => {
    btn.classList.toggle(
      'is-active',
      btn.dataset.kernLeft === state.kernPairLeft && btn.dataset.kernRight === state.kernPairRight
    );
  });

  if (document.activeElement !== specimenInput) {
    specimenInput.value = state.specimenText;
  }

  statusMessage.textContent = state.statusMessage;
  statusMeta.textContent = `${Object.keys(project.glyphs).length} glifos · ${project.kerning.length} pares kerning · UPM ${project.dna.metrics.unitsPerEm}`;

  panels.sync(state);

  if (state.activeTab === 'specimen') {
    void syncLiveSpecimenFont(project, state);
  }
});

// Restaura automaticamente o último rascunho salvo no navegador (se existir)
const AUTOSAVE_KEY = 'font-creator-studio:autosave:v1';
let restoredFromAutosave = false;
try {
  const cached = localStorage.getItem(AUTOSAVE_KEY);
  if (cached) {
    store.loadProjectJson(cached);
    restoredFromAutosave = true;
  }
} catch (err) {
  console.warn('Não foi possível restaurar o rascunho local:', err);
}

// Salvamento automático com debounce: persiste o projeto a cada alteração efetiva
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let lastAutosavedProject: FontProject | null = null;
store.subscribe((state) => {
  const project = state.history.present.state;
  if (project === lastAutosavedProject) return;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    try {
      localStorage.setItem(AUTOSAVE_KEY, serializeProject(project));
      lastAutosavedProject = project;
    } catch (err) {
      console.warn('Falha no salvamento automático:', err);
    }
  }, 800);
});

// Dispara sincronização inicial com o estado montado
store.setTab('editor');
if (restoredFromAutosave) {
  statusMessage.textContent = `Rascunho local restaurado: "${store.getProject().metadata.familyName}" (${Object.keys(store.getProject().glyphs).length} glifos).`;
}
