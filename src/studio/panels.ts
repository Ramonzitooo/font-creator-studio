import {
  addExtremumPoints,
  bakeSkeletonToContours,
  cleanGlyphContours,
  contourToSvgPath,
  deletePoint,
  getDerivationPlanForSeeds,
  gradeProjectDiacritics,
  LATIN_DERIVATION_MAP,
  removeGlyphOverlaps,
  setPointType,
  updateSkeletonNodeParams,
  validateGlyph,
  validateProject,
  type FontProject,
  type Glyph,
  type PointType,
  type SerifStyle,
  type SkeletonLook,
  type TypefaceDNA,
} from '../core/index.ts';
import type { StudioState, StudioStore } from './state.ts';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatUnicode(unicode: number | null): string {
  if (unicode === null) return 'Sem Unicode';
  return `U+${unicode.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** Gera mini SVG vetorial enquadrando qualquer glifo de `0` até `advanceWidth`. */
export function renderGlyphThumbnailSvg(glyph: Glyph, dna: TypefaceDNA): string {
  const viewW = Math.max(480, glyph.metrics.advanceWidth + 80);
  const topY = -(dna.metrics.ascender + 170);
  const totalH = dna.metrics.ascender + Math.abs(dna.metrics.descender) + 260;

  const paths = glyph.contours
    .map((c) => contourToSvgPath(c, { flipY: true, baselineY: 0, precision: 1 }))
    .filter((d) => d.length > 0)
    .join(' ');

  if (!paths) {
    return `<svg viewBox="-40 ${topY} ${viewW} ${totalH}" aria-hidden="true"></svg>`;
  }

  return `<svg viewBox="-40 ${topY} ${viewW} ${totalH}" aria-hidden="true"><path d="${paths}" fill="currentColor" fill-rule="nonzero" /></svg>`;
}

interface SliderSpec {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  visibleWhen?: (dna: TypefaceDNA) => boolean;
  read: (dna: TypefaceDNA) => number;
  write: (dna: TypefaceDNA, value: number) => void;
}

type RecipePresetId =
  | 'neutral'
  | 'italic'
  | 'backslant'
  | 'condensed'
  | 'extended'
  | 'ink-trap'
  | 'dots';

const RECIPE_PRESETS: Array<{ id: RecipePresetId; label: string }> = [
  { id: 'neutral', label: 'Neutro' },
  { id: 'italic', label: 'Itálico' },
  { id: 'backslant', label: 'Backslant' },
  { id: 'condensed', label: 'Condensada' },
  { id: 'extended', label: 'Expandida' },
  { id: 'ink-trap', label: 'Ink Trap' },
  { id: 'dots', label: 'Dots' },
];

const DNA_ESSENTIAL_SLIDERS: SliderSpec[] = [
  {
    id: 'dna-stemWidth',
    label: 'Espessura Haste (stem)',
    min: 24,
    max: 200,
    step: 2,
    read: (d) => d.stroke.stemWidth,
    write: (d, v) => { d.stroke.stemWidth = v; },
  },
  {
    id: 'dna-horizontalRatio',
    label: 'Contraste Horizontal',
    min: 0.25,
    max: 1.0,
    step: 0.02,
    decimals: 2,
    read: (d) => d.stroke.horizontalRatio,
    write: (d, v) => {
      d.stroke.horizontalRatio = v;
      d.stroke.contrast = Number(Math.max(0, 1 - v).toFixed(2));
    },
  },
  {
    id: 'dna-widthFactor',
    label: 'Largura (widthFactor)',
    min: 0.7,
    max: 1.4,
    step: 0.02,
    decimals: 2,
    read: (d) => d.proportions.widthFactor,
    write: (d, v) => { d.proportions.widthFactor = v; },
  },
  {
    id: 'dna-xHeight',
    label: 'Altura-X (xHeight)',
    min: 360,
    max: 640,
    step: 5,
    read: (d) => d.metrics.xHeight,
    write: (d, v) => { d.metrics.xHeight = v; },
  },
  {
    id: 'dna-roundness',
    label: 'Arredondamento (bojos)',
    min: 0,
    max: 1,
    step: 0.02,
    decimals: 2,
    read: (d) => d.proportions.roundness,
    write: (d, v) => { d.proportions.roundness = v; },
  },
  {
    id: 'dna-italicAngle',
    label: 'Inclinação / Slant (°)',
    min: -15,
    max: 22,
    step: 1,
    read: (d) => d.style.italicAngle,
    write: (d, v) => { d.style.italicAngle = v; },
  },
  {
    id: 'dna-filletRadius',
    label: 'Fillet (Cantos Arredondados)',
    min: 0,
    max: 1,
    step: 0.02,
    decimals: 2,
    visibleWhen: (d) => (d.style.look ?? 'normal') === 'fillet' || (d.style.filletRadius ?? 0) > 0.01,
    read: (d) => d.style.filletRadius ?? 0,
    write: (d, v) => {
      d.style.filletRadius = v;
      if (v > 0.01 && (d.style.look ?? 'normal') === 'normal') {
        d.style.look = 'fillet';
      }
    },
  },
  {
    id: 'dna-dotDensity',
    label: 'Densidade Módulos',
    min: 0.5,
    max: 2.0,
    step: 0.05,
    decimals: 2,
    visibleWhen: (d) => d.style.look === 'dots' || d.style.look === 'diamond',
    read: (d) => d.style.dotDensity ?? 1.0,
    write: (d, v) => { d.style.dotDensity = v; },
  },
];

const DNA_ADVANCED_SECTIONS: Array<{ title: string; sliders: SliderSpec[] }> = [
  {
    title: 'Anatomia & Caligrafia',
    sliders: [
      {
        id: 'dna-capHeight',
        label: 'Altura Maiúsculas (cap)',
        min: 550,
        max: 820,
        step: 5,
        read: (d) => d.metrics.capHeight,
        write: (d, v) => {
          d.metrics.capHeight = v;
          if (d.metrics.ascender < v + 60) d.metrics.ascender = v + 80;
        },
      },
      {
        id: 'dna-stressAngle',
        label: 'Ângulo Caligráfico (°)',
        min: -20,
        max: 30,
        step: 1,
        read: (d) => d.stroke.stressAngle,
        write: (d, v) => { d.stroke.stressAngle = v; },
      },
      {
        id: 'dna-aperture',
        label: 'Abertura (c, e, s)',
        min: 0.1,
        max: 1,
        step: 0.02,
        decimals: 2,
        read: (d) => d.proportions.aperture,
        write: (d, v) => { d.proportions.aperture = v; },
      },
      {
        id: 'dna-serifSize',
        label: 'Tamanho Serifa',
        min: 0,
        max: 80,
        step: 2,
        read: (d) => d.style.serifSize,
        write: (d, v) => {
          d.style.serifSize = v;
          if (v > 0 && d.style.serifStyle === 'none') {
            d.style.serifStyle = 'slab';
          } else if (v === 0) {
            d.style.serifStyle = 'none';
          }
        },
      },
    ],
  },
  {
    title: 'Óptica, Ritmo & Acentos PT-BR',
    sliders: [
      {
        id: 'dna-overshoot',
        label: 'Overshoot Óptico',
        min: 0.01,
        max: 0.045,
        step: 0.002,
        decimals: 3,
        read: (d) => d.optical.overshootRatio,
        write: (d, v) => { d.optical.overshootRatio = v; },
      },
      {
        id: 'dna-junctionThinning',
        label: 'Afinamento de Junção',
        min: 0,
        max: 0.35,
        step: 0.02,
        decimals: 2,
        read: (d) => d.optical.junctionThinning,
        write: (d, v) => { d.optical.junctionThinning = v; },
      },
      {
        id: 'dna-inkTrapDepth',
        label: 'Profundidade Ink Trap',
        min: 0,
        max: 0.6,
        step: 0.02,
        decimals: 2,
        read: (d) => d.optical.inkTrapDepth,
        write: (d, v) => { d.optical.inkTrapDepth = v; },
      },
      {
        id: 'dna-baseSidebearing',
        label: 'Espaçamento Lateral',
        min: 20,
        max: 120,
        step: 2,
        read: (d) => d.spacing.baseSidebearing,
        write: (d, v) => { d.spacing.baseSidebearing = v; },
      },
      {
        id: 'dna-tracking',
        label: 'Tracking',
        min: -40,
        max: 120,
        step: 2,
        read: (d) => d.spacing.tracking,
        write: (d, v) => { d.spacing.tracking = v; },
      },
      {
        id: 'dna-markScale',
        label: 'Tamanho Acentos PT-BR',
        min: 0.6,
        max: 1.5,
        step: 0.05,
        decimals: 2,
        read: (d) => d.diacritics?.markScale ?? 1.0,
        write: (d, v) => {
          d.diacritics = { markScale: v, markGap: d.diacritics?.markGap ?? 0 };
        },
      },
      {
        id: 'dna-markGap',
        label: 'Distância Acentos PT-BR',
        min: -60,
        max: 120,
        step: 5,
        read: (d) => d.diacritics?.markGap ?? 0,
        write: (d, v) => {
          d.diacritics = { markScale: d.diacritics?.markScale ?? 1.0, markGap: v };
        },
      },
    ],
  },
];

export interface PanelsController {
  sync(state: StudioState): void;
}

export function mountStudioPanels(store: StudioStore): PanelsController {
  const seedStripEl = document.getElementById('seed-strip')!;
  const seedCountBadge = document.getElementById('seed-count-badge')!;
  const totalGlyphsBadge = document.getElementById('total-glyphs-badge')!;
  const sidebarSearchEl = document.getElementById('sidebar-search') as HTMLInputElement;
  const sidebarGridEl = document.getElementById('glyph-sidebar-grid')!;

  const dnaPanelEl = document.getElementById('insp-panel-dna')!;
  const glyphPanelEl = document.getElementById('insp-panel-glyph')!;
  const copilotPanelEl = document.getElementById('insp-panel-copilot')!;
  const mapGridEl = document.getElementById('glyph-map-grid')!;

  // Monta controles de DNA uma única vez para permitir arraste fluido sem perder foco
  const sliderRefs: Array<{
    spec: SliderSpec;
    row: HTMLDivElement;
    input: HTMLInputElement;
    readout: HTMLSpanElement;
  }> = [];
  let lookSelectEl!: HTMLSelectElement;
  let serifSelectEl!: HTMLSelectElement;
  let dnaAdvancedBtn!: HTMLButtonElement;
  let dnaAdvancedWrap!: HTMLDivElement;

  const createSliderRow = (spec: SliderSpec): HTMLDivElement => {
    const row = document.createElement('div');
    row.className = 'slider-row';

    const head = document.createElement('div');
    head.className = 'slider-head';
    const lbl = document.createElement('label');
    lbl.htmlFor = spec.id;
    lbl.textContent = spec.label;
    const readout = document.createElement('span');
    head.append(lbl, readout);

    const input = document.createElement('input');
    input.type = 'range';
    input.id = spec.id;
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.step = String(spec.step);

    let dragBaseline: FontProject | null = null;
    input.addEventListener('pointerdown', () => {
      dragBaseline = store.getProject();
    });
    input.addEventListener('input', () => {
      const val = Number(input.value);
      readout.textContent = spec.decimals ? val.toFixed(spec.decimals) : String(val);
      store.previewDnaChange((dna) => spec.write(dna, val));
    });
    input.addEventListener('change', () => {
      const val = Number(input.value);
      if (dragBaseline) {
        store.commitSnapshot(dragBaseline, `Ajustar ${spec.label}`);
        dragBaseline = null;
      } else {
        store.updateDna((dna) => spec.write(dna, val), `Ajustar ${spec.label}`);
      }
    });

    row.append(head, input);
    sliderRefs.push({ spec, row, input, readout });
    return row;
  };

  const buildDnaPanelOnce = (): void => {
    dnaPanelEl.innerHTML = '';

    // 1. Pele / Look + Shuffle + Recipes
    const quickGroup = document.createElement('div');
    quickGroup.className = 'insp-group';
    quickGroup.innerHTML = `
      <h3 class="insp-group-title">Pele / Look &amp; Receitas</h3>
      <div class="dna-top-row">
        <div class="field-col">
          <label for="dna-skeleton-look">Pele do Esqueleto</label>
          <select id="dna-skeleton-look">
            <option value="normal">Normal</option>
            <option value="fillet">Cantos Arredondados (Fillet)</option>
            <option value="ink-trap">Ink Trap</option>
            <option value="dots">Pontos (Overdot)</option>
            <option value="diamond">Diamante</option>
          </select>
        </div>
        <button type="button" id="btn-dna-shuffle" class="btn-accent" title="Gerar variação tipográfica aleatória">🎲 Shuffle</button>
      </div>
      <div class="recipe-chips">
        ${RECIPE_PRESETS.map(
          (r) => `<button type="button" class="chip-btn" data-recipe="${r.id}">${r.label}</button>`
        ).join('')}
      </div>
    `;
    dnaPanelEl.appendChild(quickGroup);

    lookSelectEl = quickGroup.querySelector('#dna-skeleton-look') as HTMLSelectElement;
    lookSelectEl.addEventListener('change', () => {
      const look = lookSelectEl.value as SkeletonLook;
      store.updateDna((d) => {
        d.style.look = look;
        if (look === 'fillet' && (d.style.filletRadius ?? 0) <= 0.01) {
          d.style.filletRadius = 0.35;
        } else if (look !== 'fillet') {
          d.style.filletRadius = 0;
        }
        if (look === 'ink-trap' && d.optical.inkTrapDepth <= 0.01) {
          d.optical.inkTrapDepth = 0.28;
        }
        if ((look === 'dots' || look === 'diamond') && !d.style.dotDensity) {
          d.style.dotDensity = 1.0;
        }
      }, `Alterar pele para ${look}`);
    });

    quickGroup.querySelector('#btn-dna-shuffle')?.addEventListener('click', () => {
      store.shuffleProjectDna();
    });

    quickGroup.querySelectorAll<HTMLButtonElement>('[data-recipe]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.applyRecipePreset(btn.dataset.recipe as RecipePresetId);
      });
    });

    // 2. Controles Essenciais (6 sliders + Estilo de Serifa + contextuais Fillet/Módulos)
    const essentialGroup = document.createElement('div');
    essentialGroup.className = 'insp-group';
    const essTitle = document.createElement('h3');
    essTitle.className = 'insp-group-title';
    essTitle.textContent = 'DNA Essencial';
    essentialGroup.appendChild(essTitle);

    const serifCol = document.createElement('div');
    serifCol.className = 'field-col';
    serifCol.innerHTML = `
      <label for="dna-serif-style">Estilo de Serifa</label>
      <select id="dna-serif-style">
        <option value="none">Sem Serifa (Sans)</option>
        <option value="slab">Slab (Reta)</option>
        <option value="bracketed">Bracketed (Editorial)</option>
        <option value="hairline">Hairline (Fina)</option>
        <option value="wedge">Wedge (Cunha)</option>
      </select>
    `;
    essentialGroup.appendChild(serifCol);

    serifSelectEl = serifCol.querySelector('#dna-serif-style') as HTMLSelectElement;
    serifSelectEl.addEventListener('change', () => {
      const style = serifSelectEl.value as SerifStyle;
      store.updateDna((d) => {
        d.style.serifStyle = style;
        if (style === 'none') {
          d.style.serifSize = 0;
        } else if (d.style.serifSize === 0) {
          d.style.serifSize = 44;
        }
      }, `Alterar serifa para ${style}`);
    });

    for (const spec of DNA_ESSENTIAL_SLIDERS) {
      essentialGroup.appendChild(createSliderRow(spec));
    }
    dnaPanelEl.appendChild(essentialGroup);

    // 3. Toggle Básico / Avançado
    dnaAdvancedBtn = document.createElement('button');
    dnaAdvancedBtn.type = 'button';
    dnaAdvancedBtn.id = 'btn-toggle-dna-advanced';
    dnaAdvancedBtn.className = 'btn-secondary full-width';
    dnaAdvancedBtn.textContent = 'Mostrar controles avançados ▾';
    dnaAdvancedBtn.addEventListener('click', () => store.toggleDnaAdvanced());
    dnaPanelEl.appendChild(dnaAdvancedBtn);

    // 4. Container Avançado
    dnaAdvancedWrap = document.createElement('div');
    dnaAdvancedWrap.className = 'dna-advanced-wrap is-hidden';

    for (const section of DNA_ADVANCED_SECTIONS) {
      const group = document.createElement('div');
      group.className = 'insp-group';
      const title = document.createElement('h3');
      title.className = 'insp-group-title';
      title.textContent = section.title;
      group.appendChild(title);

      for (const spec of section.sliders) {
        group.appendChild(createSliderRow(spec));
      }
      dnaAdvancedWrap.appendChild(group);
    }
    dnaPanelEl.appendChild(dnaAdvancedWrap);
  };

  buildDnaPanelOnce();

  let sidebarQuery = '';
  sidebarSearchEl.addEventListener('input', () => {
    sidebarQuery = sidebarSearchEl.value.trim().toLowerCase();
    renderSidebarAndSeeds(store.getState());
  });

  const syncDnaControls = (dna: TypefaceDNA, dnaAdvancedOpen: boolean): void => {
    if (document.activeElement !== lookSelectEl) {
      lookSelectEl.value = dna.style.look ?? 'normal';
    }
    if (document.activeElement !== serifSelectEl) {
      serifSelectEl.value = dna.style.serifStyle;
    }
    dnaAdvancedWrap.classList.toggle('is-hidden', !dnaAdvancedOpen);
    dnaAdvancedBtn.textContent = dnaAdvancedOpen
      ? 'Ocultar controles avançados ▴'
      : 'Mostrar controles avançados ▾';

    for (const ref of sliderRefs) {
      if (ref.spec.visibleWhen) {
        ref.row.classList.toggle('is-hidden', !ref.spec.visibleWhen(dna));
      }
      const val = ref.spec.read(dna);
      if (document.activeElement !== ref.input) {
        ref.input.value = String(val);
      }
      ref.readout.textContent = ref.spec.decimals ? val.toFixed(ref.spec.decimals) : String(val);
    }
  };

  const renderSidebarAndSeeds = (state: StudioState): void => {
    const project = state.history.present.state;
    const allGlyphs = Object.values(project.glyphs);
    const seeds = allGlyphs.filter((g) => g.isSeed);
    seedCountBadge.textContent = String(seeds.length);
    totalGlyphsBadge.textContent = String(allGlyphs.length);

    seedStripEl.innerHTML = '';
    for (const seed of seeds) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `seed-chip${seed.name === state.selectedGlyphName ? ' is-selected' : ''}`;
      btn.textContent = seed.name;
      btn.title = `Editar semente ${seed.name}`;
      btn.addEventListener('click', () => store.selectGlyph(seed.name));
      seedStripEl.appendChild(btn);
    }

    const filtered = allGlyphs.filter((g) => {
      if (!sidebarQuery) return true;
      return (
        g.name.toLowerCase().includes(sidebarQuery) ||
        (g.character?.toLowerCase().includes(sidebarQuery) ?? false) ||
        formatUnicode(g.unicode).toLowerCase().includes(sidebarQuery)
      );
    });

    sidebarGridEl.innerHTML = '';
    for (const g of filtered) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `mini-glyph-btn${g.name === state.selectedGlyphName ? ' is-selected' : ''}`;
      btn.title = `${g.name} (${formatUnicode(g.unicode)})`;
      btn.innerHTML = `
        ${g.editMode !== 'parametric' ? '<span class="mini-edited-dot" title="Editado manualmente">•</span>' : ''}
        ${renderGlyphThumbnailSvg(g, project.dna)}
        <span class="mini-glyph-label">${escapeHtml(g.name)}</span>
        ${g.isSeed ? '<span class="mini-seed-dot" title="Semente">★</span>' : ''}
      `;
      btn.addEventListener('click', () => store.selectGlyph(g.name));
      sidebarGridEl.appendChild(btn);
    }
  };

  let isDraggingInspectorSlider = false;

  const renderGlyphInspector = (state: StudioState): void => {
    const project = state.history.present.state;
    const glyph = project.glyphs[state.selectedGlyphName];
    if (!glyph) {
      glyphPanelEl.innerHTML = '<p>Nenhum glifo selecionado.</p>';
      return;
    }

    const selRef = state.selectedNode;
    const selectedContour = selRef ? glyph.contours.find((c) => c.id === selRef.contourId) : undefined;
    const selectedPoint = selectedContour?.points.find((p) => p.id === selRef?.pointId);

    const skelRef = state.selectedSkeletonNode;
    const selectedSkelStroke = skelRef
      ? glyph.skeleton.find((s) => s.id === skelRef.strokeId)
      : undefined;
    const selectedSkelNode = selectedSkelStroke?.nodes.find((n) => n.id === skelRef?.nodeId);
    const refLayer = state.referenceLayers[glyph.name];

    glyphPanelEl.innerHTML = `
      <div class="insp-group">
        <div class="section-header">
          <h3 class="insp-group-title">Glifo "${escapeHtml(glyph.name)}"</h3>
          <span class="badge muted">${escapeHtml(formatUnicode(glyph.unicode))}</span>
        </div>
        <div class="field-col">
          <label>Modo de Edição</label>
          <input type="text" value="${escapeHtml(glyph.editMode)}" readonly />
        </div>
        <div class="form-grid-3">
          <div class="field-col">
            <label for="inp-lsb">LSB</label>
            <input id="inp-lsb" type="number" class="mono" value="${Math.round(glyph.metrics.leftSidebearing)}" min="-400" max="1500" />
          </div>
          <div class="field-col">
            <label for="inp-rsb">RSB</label>
            <input id="inp-rsb" type="number" class="mono" value="${Math.round(glyph.metrics.rightSidebearing)}" min="-400" max="1500" />
          </div>
          <div class="field-col">
            <label for="inp-advance-width">Avanço</label>
            <input id="inp-advance-width" type="number" class="mono" value="${Math.round(glyph.metrics.advanceWidth)}" min="0" max="3000" />
          </div>
        </div>
        <div class="form-grid-2">
          <button type="button" id="btn-auto-space-glyph" class="btn-secondary">Auto Espaçar</button>
          <button type="button" id="btn-toggle-seed" class="btn-secondary">
            ${glyph.isSeed ? '★ Semente' : '☆ Semente'}
          </button>
        </div>
      </div>

      <div class="insp-group">
        <h3 class="insp-group-title">Desenho &amp; Esqueleto Vivo</h3>
        <div class="overlay-pills">
          <button type="button" class="pill-btn ${state.penMode === 'contour' ? 'is-active' : ''}" data-pen-mode="contour">Caneta: Contorno</button>
          <button type="button" class="pill-btn ${state.penMode === 'skeleton' ? 'is-active' : ''}" data-pen-mode="skeleton">Caneta: Esqueleto</button>
        </div>
        <button type="button" id="btn-clear-glyph" class="btn-secondary full-width">Limpar Formas (Desenhar do Zero)</button>
        ${
          selectedSkelNode && skelRef
            ? `
              <div class="diag-card is-tip">
                <div class="diag-code">Nó do Esqueleto Selecionado</div>
                <div class="form-grid-2">
                  <div class="field-col">
                    <label>Posição X</label>
                    <input type="text" class="mono" value="${Math.round(selectedSkelNode.position.x)}" readonly />
                  </div>
                  <div class="field-col">
                    <label>Posição Y</label>
                    <input type="text" class="mono" value="${Math.round(selectedSkelNode.position.y)}" readonly />
                  </div>
                </div>
                <div class="slider-row">
                  <div class="slider-head">
                    <label for="inp-skel-width-scale">Espessura Local (widthScale)</label>
                    <span id="val-skel-width-scale">${(selectedSkelNode.widthScale ?? 1).toFixed(2)}</span>
                  </div>
                  <input
                    id="inp-skel-width-scale"
                    type="range"
                    min="0.3"
                    max="2.4"
                    step="0.05"
                    value="${selectedSkelNode.widthScale ?? 1}"
                  />
                </div>
                <div class="slider-row">
                  <div class="slider-head">
                    <label for="inp-skel-distribution">Distribuição (distribution)</label>
                    <span id="val-skel-distribution">${(selectedSkelNode.distribution ?? 0.5).toFixed(2)}</span>
                  </div>
                  <input
                    id="inp-skel-distribution"
                    type="range"
                    min="0.1"
                    max="0.9"
                    step="0.05"
                    value="${selectedSkelNode.distribution ?? 0.5}"
                  />
                </div>
                <div class="overlay-pills">
                  <button type="button" class="pill-btn ${selectedSkelNode.type === 'corner' ? 'is-active' : ''}" data-skel-pt-type="corner">corner</button>
                  <button type="button" class="pill-btn ${selectedSkelNode.type === 'smooth' ? 'is-active' : ''}" data-skel-pt-type="smooth">smooth</button>
                  <button type="button" class="pill-btn ${selectedSkelNode.type === 'symmetric' ? 'is-active' : ''}" data-skel-pt-type="symmetric">symmetric</button>
                </div>
              </div>
            `
            : `<p style="margin:0;color:var(--text-secondary);font-size:12px;">Selecione a ferramenta <strong>Esqueleto (S)</strong> e clique ou arraste um nó da linha central para ajustar espessura e distribuição.</p>`
        }
      </div>

      <div class="insp-group">
        <h3 class="insp-group-title">Imagem de Fundo (Vetorizar Rascunho)</h3>
        <input id="inp-ref-file" type="file" accept="image/*,.svg" hidden />
        <div class="form-grid-2">
          <button type="button" id="btn-ref-upload" class="btn-secondary">Carregar PNG/JPG/SVG</button>
          <button type="button" id="btn-ref-sample" class="btn-secondary">Guia de Exemplo</button>
        </div>
        ${
          refLayer
            ? `
              <div class="slider-row">
                <div class="slider-head">
                  <label for="inp-ref-opacity">Opacidade</label>
                  <span id="val-ref-opacity">${refLayer.opacity.toFixed(2)}</span>
                </div>
                <input id="inp-ref-opacity" type="range" min="0.05" max="0.95" step="0.05" value="${refLayer.opacity}" />
              </div>
              <div class="slider-row">
                <div class="slider-head">
                  <label for="inp-ref-scale">Escala</label>
                  <span id="val-ref-scale">${refLayer.scale.toFixed(2)}</span>
                </div>
                <input id="inp-ref-scale" type="range" min="0.2" max="2.5" step="0.05" value="${refLayer.scale}" />
              </div>
              <div class="slider-row">
                <div class="slider-head">
                  <label for="inp-ref-offset-x">Offset X</label>
                  <span id="val-ref-offset-x">${Math.round(refLayer.offsetX)}</span>
                </div>
                <input id="inp-ref-offset-x" type="range" min="-400" max="400" step="5" value="${refLayer.offsetX}" />
              </div>
              <div class="slider-row">
                <div class="slider-head">
                  <label for="inp-ref-offset-y">Offset Y</label>
                  <span id="val-ref-offset-y">${Math.round(refLayer.offsetY)}</span>
                </div>
                <input id="inp-ref-offset-y" type="range" min="-400" max="400" step="5" value="${refLayer.offsetY}" />
              </div>
              <button type="button" id="btn-ref-remove" class="btn-secondary full-width">Remover Rascunho</button>
            `
            : ''
        }
      </div>

      <div class="insp-group">
        <h3 class="insp-group-title">Operações Vetoriais (Etapas 1 &amp; 3)</h3>
        <button type="button" id="btn-bake-outline" class="btn-secondary full-width">Converter Esqueleto → Outline</button>
        <button type="button" id="btn-remove-overlap" class="btn-secondary full-width">Fundir Sobreposições (Union)</button>
        <button type="button" id="btn-add-extrema" class="btn-secondary full-width">Inserir Nós Extremos OpenType</button>
        <div class="form-grid-2">
          <button type="button" id="btn-clean-points" class="btn-secondary">Limpar Pontos</button>
          <button type="button" id="btn-snap-grid" class="btn-secondary">Grade 1u</button>
        </div>
      </div>

      <div class="insp-group">
        <h3 class="insp-group-title">Nó Selecionado</h3>
        ${
          selectedPoint
            ? `
              <div class="form-grid-2">
                <div class="field-col">
                  <label>Posição X</label>
                  <input type="text" class="mono" value="${Math.round(selectedPoint.anchor.x)}" readonly />
                </div>
                <div class="field-col">
                  <label>Posição Y</label>
                  <input type="text" class="mono" value="${Math.round(selectedPoint.anchor.y)}" readonly />
                </div>
              </div>
              <div class="overlay-pills">
                <button type="button" class="pill-btn ${selectedPoint.type === 'corner' ? 'is-active' : ''}" data-pt-type="corner">Canto</button>
                <button type="button" class="pill-btn ${selectedPoint.type === 'smooth' ? 'is-active' : ''}" data-pt-type="smooth">Suave</button>
                <button type="button" class="pill-btn ${selectedPoint.type === 'symmetric' ? 'is-active' : ''}" data-pt-type="symmetric">Simétrico</button>
              </div>
              <button type="button" id="btn-delete-node" class="btn-secondary full-width">Excluir Nó</button>
            `
            : `<p style="margin:0;color:var(--text-secondary);font-size:12px;">Clique em qualquer nó no Canvas para inspecionar posição e alternar entre Canto / Suave / Simétrico.</p>`
        }
      </div>
    `;

    const lsbInput = glyphPanelEl.querySelector('#inp-lsb') as HTMLInputElement;
    lsbInput.addEventListener('change', () => {
      const nextLsb = Math.round(Number(lsbInput.value) || 0);
      store.updateSelectedGlyphSidebearings({ leftSidebearing: nextLsb });
    });

    const rsbInput = glyphPanelEl.querySelector('#inp-rsb') as HTMLInputElement;
    rsbInput.addEventListener('change', () => {
      const nextRsb = Math.round(Number(rsbInput.value) || 0);
      store.updateSelectedGlyphSidebearings({ rightSidebearing: nextRsb });
    });

    const advInput = glyphPanelEl.querySelector('#inp-advance-width') as HTMLInputElement;
    advInput.addEventListener('change', () => {
      const nextAdv = Math.max(0, Math.round(Number(advInput.value) || 0));
      store.commitGlyphTransform(`Alterar advanceWidth de "${glyph.name}"`, (g) => ({
        ...g,
        metrics: {
          ...g.metrics,
          advanceWidth: nextAdv,
          rightSidebearing: nextAdv - g.metrics.leftSidebearing,
        },
      }));
    });

    glyphPanelEl.querySelector('#btn-auto-space-glyph')?.addEventListener('click', () => {
      store.autoSpaceSelectedGlyph();
    });

    glyphPanelEl.querySelector('#btn-toggle-seed')?.addEventListener('click', () => {
      store.toggleSeedStatus(glyph.name);
    });

    // Controles de Caneta e Esqueleto Vivo
    glyphPanelEl.querySelectorAll<HTMLButtonElement>('[data-pen-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.penMode as 'contour' | 'skeleton';
        store.setPenMode(mode);
      });
    });

    glyphPanelEl.querySelector('#btn-clear-glyph')?.addEventListener('click', () => {
      store.clearSelectedGlyphShapes();
    });

    if (skelRef) {
      const widthSlider = glyphPanelEl.querySelector('#inp-skel-width-scale') as HTMLInputElement | null;
      const widthVal = glyphPanelEl.querySelector('#val-skel-width-scale');
      if (widthSlider) {
        let skelBaseline: FontProject | null = null;
        widthSlider.addEventListener('pointerdown', () => {
          isDraggingInspectorSlider = true;
          skelBaseline = store.getProject();
        });
        widthSlider.addEventListener('input', () => {
          const val = Number(widthSlider.value);
          if (widthVal) widthVal.textContent = val.toFixed(2);
          store.previewGlyphTransform((g, dna) =>
            updateSkeletonNodeParams(g, skelRef.strokeId, skelRef.nodeId, { widthScale: val }, dna)
          );
        });
        widthSlider.addEventListener('change', () => {
          isDraggingInspectorSlider = false;
          const val = Number(widthSlider.value);
          if (skelBaseline) {
            store.commitSnapshot(skelBaseline, `Ajustar espessura local do esqueleto (${val.toFixed(2)})`);
            skelBaseline = null;
          } else {
            store.commitGlyphTransform(
              `Ajustar espessura local do esqueleto (${val.toFixed(2)})`,
              (g, dna) =>
                updateSkeletonNodeParams(g, skelRef.strokeId, skelRef.nodeId, { widthScale: val }, dna)
            );
          }
        });
      }

      const distSlider = glyphPanelEl.querySelector('#inp-skel-distribution') as HTMLInputElement | null;
      const distVal = glyphPanelEl.querySelector('#val-skel-distribution');
      if (distSlider) {
        let skelBaseline: FontProject | null = null;
        distSlider.addEventListener('pointerdown', () => {
          isDraggingInspectorSlider = true;
          skelBaseline = store.getProject();
        });
        distSlider.addEventListener('input', () => {
          const val = Number(distSlider.value);
          if (distVal) distVal.textContent = val.toFixed(2);
          store.previewGlyphTransform((g, dna) =>
            updateSkeletonNodeParams(g, skelRef.strokeId, skelRef.nodeId, { distribution: val }, dna)
          );
        });
        distSlider.addEventListener('change', () => {
          isDraggingInspectorSlider = false;
          const val = Number(distSlider.value);
          if (skelBaseline) {
            store.commitSnapshot(skelBaseline, `Ajustar distribuição do esqueleto (${val.toFixed(2)})`);
            skelBaseline = null;
          } else {
            store.commitGlyphTransform(
              `Ajustar distribuição do esqueleto (${val.toFixed(2)})`,
              (g, dna) =>
                updateSkeletonNodeParams(g, skelRef.strokeId, skelRef.nodeId, { distribution: val }, dna)
            );
          }
        });
      }

      glyphPanelEl.querySelectorAll<HTMLButtonElement>('[data-skel-pt-type]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextType = btn.dataset.skelPtType as PointType;
          store.commitGlyphTransform(`Alterar nó do esqueleto para ${nextType}`, (g, dna) =>
            updateSkeletonNodeParams(g, skelRef.strokeId, skelRef.nodeId, { type: nextType }, dna)
          );
        });
      });
    }

    // Controles de Imagem de Fundo (Vetorizar Rascunho)
    const refFileInput = glyphPanelEl.querySelector('#inp-ref-file') as HTMLInputElement | null;
    glyphPanelEl.querySelector('#btn-ref-upload')?.addEventListener('click', () => {
      refFileInput?.click();
    });
    refFileInput?.addEventListener('change', () => {
      const file = refFileInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          store.setReferenceLayer(glyph.name, {
            dataUrl: reader.result,
            opacity: 0.42,
            scale: 1,
            offsetX: 0,
            offsetY: 0,
            locked: true,
          });
          if (!store.getState().overlays.reference) {
            store.toggleOverlay('reference');
          }
        }
      };
      reader.readAsDataURL(file);
      refFileInput.value = '';
    });

    glyphPanelEl.querySelector('#btn-ref-sample')?.addEventListener('click', () => {
      store.loadSampleReferenceForSelectedGlyph();
    });

    const wireRefSlider = (
      inputId: string,
      valId: string,
      format: (v: number) => string,
      patchBuilder: (v: number) => Partial<{ opacity: number; scale: number; offsetX: number; offsetY: number }>
    ): void => {
      const slider = glyphPanelEl.querySelector(`#${inputId}`) as HTMLInputElement | null;
      const valEl = glyphPanelEl.querySelector(`#${valId}`);
      if (!slider) return;
      slider.addEventListener('pointerdown', () => {
        isDraggingInspectorSlider = true;
      });
      slider.addEventListener('input', () => {
        const val = Number(slider.value);
        if (valEl) valEl.textContent = format(val);
        store.setReferenceLayer(glyph.name, patchBuilder(val));
      });
      slider.addEventListener('change', () => {
        isDraggingInspectorSlider = false;
        const val = Number(slider.value);
        if (valEl) valEl.textContent = format(val);
        store.setReferenceLayer(glyph.name, patchBuilder(val));
      });
    };

    wireRefSlider('inp-ref-opacity', 'val-ref-opacity', (v) => v.toFixed(2), (v) => ({ opacity: v }));
    wireRefSlider('inp-ref-scale', 'val-ref-scale', (v) => v.toFixed(2), (v) => ({ scale: v }));
    wireRefSlider('inp-ref-offset-x', 'val-ref-offset-x', (v) => String(Math.round(v)), (v) => ({ offsetX: v }));
    wireRefSlider('inp-ref-offset-y', 'val-ref-offset-y', (v) => String(Math.round(v)), (v) => ({ offsetY: v }));

    glyphPanelEl.querySelector('#btn-ref-remove')?.addEventListener('click', () => {
      store.setReferenceLayer(glyph.name, null);
    });

    glyphPanelEl.querySelector('#btn-bake-outline')?.addEventListener('click', () => {
      store.commitGlyphTransform(`Converter "${glyph.name}" para outline`, (g, dna) =>
        bakeSkeletonToContours(g, dna)
      );
    });
    glyphPanelEl.querySelector('#btn-remove-overlap')?.addEventListener('click', () => {
      store.commitGlyphTransform(`Fundir sobreposições em "${glyph.name}"`, (g) =>
        removeGlyphOverlaps(g)
      );
    });
    glyphPanelEl.querySelector('#btn-add-extrema')?.addEventListener('click', () => {
      store.commitGlyphTransform(`Inserir extremos em "${glyph.name}"`, (g) => ({
        ...g,
        editMode: 'outline',
        contours: g.contours.map((c) => addExtremumPoints(c)),
      }));
    });
    glyphPanelEl.querySelector('#btn-clean-points')?.addEventListener('click', () => {
      store.commitGlyphTransform(`Limpar pontos redundantes em "${glyph.name}"`, (g) =>
        cleanGlyphContours(g, { removeRedundant: true })
      );
    });
    glyphPanelEl.querySelector('#btn-snap-grid')?.addEventListener('click', () => {
      store.commitGlyphTransform(`Alinhar "${glyph.name}" à grade 1u`, (g) =>
        cleanGlyphContours(g, { snapGrid: 1, removeRedundant: false })
      );
    });

    glyphPanelEl.querySelectorAll<HTMLButtonElement>('[data-pt-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!selRef) return;
        const nextType = btn.dataset.ptType as PointType;
        store.commitGlyphTransform(`Alterar nó para ${nextType}`, (g) => ({
          ...g,
          editMode: 'outline',
          contours: g.contours.map((c) =>
            c.id === selRef.contourId ? setPointType(c, selRef.pointId, nextType) : c
          ),
        }));
      });
    });

    glyphPanelEl.querySelector('#btn-delete-node')?.addEventListener('click', () => {
      if (!selRef) return;
      store.commitGlyphTransform('Excluir nó selecionado', (g) => ({
        ...g,
        editMode: 'outline',
        contours: g.contours.map((c) =>
          c.id === selRef.contourId && c.points.length > (c.closed ? 3 : 2)
            ? deletePoint(c, selRef.pointId)
            : c
        ),
      }));
      store.setSelectedNode(null);
    });
  };

  let isDraggingCopilotSlider = false;

  const renderCopilotPanel = (state: StudioState): void => {
    const project = state.history.present.state;
    const glyph = project.glyphs[state.selectedGlyphName];
    if (!glyph) return;

    const rule = LATIN_DERIVATION_MAP[glyph.name];
    const seedNames = Object.values(project.glyphs)
      .filter((g) => g.isSeed)
      .map((g) => g.name);
    const plan = getDerivationPlanForSeeds(seedNames);
    const glyphDiags = validateGlyph(glyph, project.dna);
    const projectErrors = validateProject(project).filter((d) => d.severity === 'error');
    const diacriticReport = gradeProjectDiacritics(project);
    const flaggedDiacritics = diacriticReport.items.filter((item) => item.status !== 'ok');
    const curMarkScale = project.dna.diacritics?.markScale ?? 1.0;
    const curMarkGap = project.dna.diacritics?.markGap ?? 0;

    copilotPanelEl.innerHTML = `
      <div class="insp-group">
        <div class="section-header">
          <h3 class="insp-group-title">Qualidade dos Acentos PT-BR</h3>
          <span class="badge ${diacriticReport.overallScore >= 85 ? '' : 'muted'}">${diacriticReport.overallScore}%</span>
        </div>
        <div class="diag-card ${flaggedDiacritics.length === 0 ? '' : 'is-warning'}">
          <div class="diag-msg">
            <strong>${diacriticReport.passedCount}/${diacriticReport.totalEvaluated}</strong> aprovados
            ${flaggedDiacritics.length === 0 ? ' · <span style="color:var(--emerald);">Alinhamento e folga ópticos OK!</span>' : ` · ${flaggedDiacritics.length} com alerta`}
          </div>
          <div class="slider-row">
            <div class="slider-head">
              <label for="copilot-mark-scale">Tamanho Acento</label>
              <span id="copilot-mark-scale-val">${curMarkScale.toFixed(2)}</span>
            </div>
            <input id="copilot-mark-scale" type="range" min="0.6" max="1.5" step="0.05" value="${curMarkScale}" />
          </div>
          <div class="slider-row">
            <div class="slider-head">
              <label for="copilot-mark-gap">Distância Acento</label>
              <span id="copilot-mark-gap-val">${Math.round(curMarkGap)}</span>
            </div>
            <input id="copilot-mark-gap" type="range" min="-60" max="120" step="5" value="${curMarkGap}" />
          </div>
          ${
            flaggedDiacritics.length > 0
              ? `
                <div class="diacritic-issue-list">
                  ${flaggedDiacritics
                    .map(
                      (item) => `
                      <button
                        type="button"
                        class="diacritic-jump-btn is-${item.status}"
                        data-jump-glyph="${escapeHtml(item.glyphName)}"
                        title="${escapeHtml(item.message)}"
                      >
                        ${escapeHtml(item.glyphName)} (${item.score}%)
                      </button>
                    `
                    )
                    .join('')}
                </div>
              `
              : ''
          }
        </div>
      </div>

      <div class="insp-group">
        <h3 class="insp-group-title">Regra Tipográfica (${escapeHtml(glyph.name)})</h3>
        ${
          rule
            ? `
              <div class="diag-card is-tip">
                <div class="diag-code">${escapeHtml(rule.family)} · Sementes: ${escapeHtml(rule.primarySeeds.join(', '))}</div>
                <div class="diag-msg">${escapeHtml(rule.typographicNote)}</div>
                <div class="diag-sug">Topo: <strong>${rule.topFeature}</strong> · Base: <strong>${rule.bottomFeature}</strong> · Lados: <strong>${rule.leftEdge}/${rule.rightEdge}</strong></div>
              </div>
            `
            : `<p style="margin:0;color:var(--text-secondary);font-size:12px;">Glifo auxiliar/pontuação sem regra de família fixa.</p>`
        }
      </div>

      <div class="insp-group">
        <h3 class="insp-group-title">Cobertura das Sementes</h3>
        <div class="diag-card">
          <div class="diag-msg">
            <strong>${plan.seedMatches.length}</strong> sementes ativas (${escapeHtml(plan.seedMatches.join(', ') || 'nenhuma')})
          </div>
          <div class="diag-sug">
            Prontos para derivar: <strong>${plan.readyToDerive.length}</strong> · Aguardando mais sementes: <strong>${plan.needsAdditionalSeeds.length}</strong>
          </div>
        </div>
      </div>

      <div class="insp-group">
        <div class="section-header">
          <h3 class="insp-group-title">Validador do Glifo</h3>
          <span class="badge ${projectErrors.length === 0 ? '' : 'muted'}">${projectErrors.length} erros no projeto</span>
        </div>
        ${
          glyphDiags.length === 0
            ? `<div class="diag-card"><div class="diag-msg" style="color:var(--emerald);">✓ Geometria, winding e overshoot aprovados!</div></div>`
            : glyphDiags
                .map(
                  (d) => `
                  <div class="diag-card is-${d.severity}">
                    <div class="diag-code">${escapeHtml(d.code)}</div>
                    <div class="diag-msg">${escapeHtml(d.message)}</div>
                    ${d.suggestion ? `<div class="diag-sug">${escapeHtml(d.suggestion)}</div>` : ''}
                  </div>
                `
                )
                .join('')
        }
      </div>
    `;

    const copilotScaleSlider = copilotPanelEl.querySelector('#copilot-mark-scale') as HTMLInputElement | null;
    const copilotScaleVal = copilotPanelEl.querySelector('#copilot-mark-scale-val');
    if (copilotScaleSlider) {
      let baseline: FontProject | null = null;
      copilotScaleSlider.addEventListener('pointerdown', () => {
        isDraggingCopilotSlider = true;
        baseline = store.getProject();
      });
      copilotScaleSlider.addEventListener('input', () => {
        const v = Number(copilotScaleSlider.value);
        if (copilotScaleVal) copilotScaleVal.textContent = v.toFixed(2);
        store.previewDnaChange((dna) => {
          dna.diacritics = { markScale: v, markGap: dna.diacritics?.markGap ?? 0 };
        });
      });
      copilotScaleSlider.addEventListener('change', () => {
        isDraggingCopilotSlider = false;
        const v = Number(copilotScaleSlider.value);
        if (baseline) {
          store.commitSnapshot(baseline, `Ajustar tamanho dos acentos (${v.toFixed(2)})`);
          baseline = null;
        } else {
          store.updateDna((dna) => {
            dna.diacritics = { markScale: v, markGap: dna.diacritics?.markGap ?? 0 };
          }, `Ajustar tamanho dos acentos (${v.toFixed(2)})`);
        }
      });
    }

    const copilotGapSlider = copilotPanelEl.querySelector('#copilot-mark-gap') as HTMLInputElement | null;
    const copilotGapVal = copilotPanelEl.querySelector('#copilot-mark-gap-val');
    if (copilotGapSlider) {
      let baseline: FontProject | null = null;
      copilotGapSlider.addEventListener('pointerdown', () => {
        isDraggingCopilotSlider = true;
        baseline = store.getProject();
      });
      copilotGapSlider.addEventListener('input', () => {
        const v = Number(copilotGapSlider.value);
        if (copilotGapVal) copilotGapVal.textContent = String(Math.round(v));
        store.previewDnaChange((dna) => {
          dna.diacritics = { markScale: dna.diacritics?.markScale ?? 1.0, markGap: v };
        });
      });
      copilotGapSlider.addEventListener('change', () => {
        isDraggingCopilotSlider = false;
        const v = Number(copilotGapSlider.value);
        if (baseline) {
          store.commitSnapshot(baseline, `Ajustar distância dos acentos (${Math.round(v)}u)`);
          baseline = null;
        } else {
          store.updateDna((dna) => {
            dna.diacritics = { markScale: dna.diacritics?.markScale ?? 1.0, markGap: v };
          }, `Ajustar distância dos acentos (${Math.round(v)}u)`);
        }
      });
    }

    copilotPanelEl.querySelectorAll<HTMLButtonElement>('[data-jump-glyph]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.jumpGlyph;
        if (target) store.selectGlyph(target);
      });
    });
  };

  const renderGlyphMap = (state: StudioState): void => {
    const project = state.history.present.state;
    const query = state.glyphFilter.trim().toLowerCase();
    const cat = state.glyphCategoryFilter;

    const list = Object.values(project.glyphs).filter((g) => {
      if (cat === 'seeds' && !g.isSeed) return false;
      if (cat !== 'all' && cat !== 'seeds' && g.category !== cat) return false;
      if (!query) return true;
      return (
        g.name.toLowerCase().includes(query) ||
        (g.character?.toLowerCase().includes(query) ?? false) ||
        formatUnicode(g.unicode).toLowerCase().includes(query)
      );
    });

    mapGridEl.innerHTML = '';
    for (const g of list) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `map-card${g.name === state.selectedGlyphName ? ' is-selected' : ''}`;
      card.innerHTML = `
        ${g.editMode !== 'parametric' ? '<span class="map-card-edited" title="Editado manualmente">•</span>' : ''}
        ${g.isSeed ? '<span class="map-card-seed" title="Letra-Semente">★</span>' : ''}
        ${renderGlyphThumbnailSvg(g, project.dna)}
        <div class="map-card-meta">
          <span class="map-card-name">${escapeHtml(g.name)}</span>
          <span class="map-card-uni">${escapeHtml(formatUnicode(g.unicode))}</span>
        </div>
      `;
      card.addEventListener('click', () => {
        store.selectGlyph(g.name);
        store.setTab('editor');
      });
      mapGridEl.appendChild(card);
    }
  };

  let lastProjectRef: FontProject | null = null;
  let lastInspectorProjectRef: FontProject | null = null;
  let lastSelectedGlyph = '';
  let lastSelectedNodeKey = '';
  let lastSelectedSkelKey = '';
  let lastPenMode = '';
  let lastRefLayerSig = '';
  let lastSidebarSig = '';
  let lastMapSig = '';

  const sync = (state: StudioState): void => {
    const project = state.history.present.state;
    syncDnaControls(project.dna, state.dnaAdvancedOpen);

    const sidebarSig = `${project === lastProjectRef ? '0' : '1'}:${state.selectedGlyphName}:${sidebarQuery}`;
    if (project !== lastProjectRef || sidebarSig !== lastSidebarSig) {
      renderSidebarAndSeeds(state);
      lastSidebarSig = sidebarSig;
    }

    const nodeKey = state.selectedNode
      ? `${state.selectedNode.contourId}:${state.selectedNode.pointId}`
      : 'none';
    const skelKey = state.selectedSkeletonNode
      ? `${state.selectedSkeletonNode.strokeId}:${state.selectedSkeletonNode.nodeId}`
      : 'none';
    const refLayer = state.referenceLayers[state.selectedGlyphName];
    const refLayerSig = refLayer
      ? `${refLayer.dataUrl.length}:${refLayer.opacity}:${refLayer.scale}:${refLayer.offsetX}:${refLayer.offsetY}`
      : 'none';

    const inspectorChanged =
      project !== lastInspectorProjectRef ||
      state.selectedGlyphName !== lastSelectedGlyph ||
      nodeKey !== lastSelectedNodeKey ||
      skelKey !== lastSelectedSkelKey ||
      state.penMode !== lastPenMode ||
      refLayerSig !== lastRefLayerSig;

    if (inspectorChanged) {
      if (!isDraggingInspectorSlider) {
        renderGlyphInspector(state);
        lastInspectorProjectRef = project;
        lastSelectedGlyph = state.selectedGlyphName;
        lastSelectedNodeKey = nodeKey;
        lastSelectedSkelKey = skelKey;
        lastPenMode = state.penMode;
        lastRefLayerSig = refLayerSig;
      }
      if (!isDraggingCopilotSlider) {
        renderCopilotPanel(state);
      }
    }

    const mapSig = `${state.activeTab}:${state.glyphFilter}:${state.glyphCategoryFilter}:${state.selectedGlyphName}`;
    if (state.activeTab === 'glyph-map' && (project !== lastProjectRef || mapSig !== lastMapSig)) {
      renderGlyphMap(state);
      lastMapSig = mapSig;
    }

    lastProjectRef = project;
  };

  return { sync };
}
