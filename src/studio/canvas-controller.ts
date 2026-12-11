import {
  addPenDraftPoint,
  commitPenDraftToGlyph,
  computeContoursBounds,
  createPenDraft,
  deletePoint,
  dragLastPenDraftHandle,
  insertPointOnSegment,
  moveHandle,
  movePoint,
  moveSkeletonHandle,
  moveSkeletonNode,
  sliceGlyphWithLine,
  type FontProject,
  type Glyph,
  type PenDraft,
  type Vec2,
} from '../core/index.ts';
import {
  fitViewportToGlyph,
  fontToScreen,
  hitTestCanvas,
  renderGlyphCanvas,
  screenToFont,
  type CanvasInteractionState,
  type ViewportTransform,
} from './canvas-renderer.ts';
import type { EditorTool, StudioStore } from './state.ts';

type DragMode =
  | { kind: 'pan'; startScreen: Vec2; startOffset: Vec2 }
  | { kind: 'point'; contourId: string; pointId: string; lastFont: Vec2; baseline: FontProject }
  | { kind: 'handle'; contourId: string; pointId: string; which: 'in' | 'out'; baseline: FontProject }
  | { kind: 'skeleton-node'; strokeId: string; nodeId: string; lastFont: Vec2; baseline: FontProject }
  | { kind: 'skeleton-handle'; strokeId: string; nodeId: string; which: 'in' | 'out'; baseline: FontProject }
  | { kind: 'pen-handle' }
  | { kind: 'advance'; baseline: FontProject }
  | { kind: 'knife'; startFont: Vec2; currentFont: Vec2 };

export class CanvasController {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly store: StudioStore;
  private readonly onHudUpdate?: (info: { zoomPercent: number; cursorFont: Vec2 | null }) => void;

  private vp: ViewportTransform = { offsetX: 180, offsetY: 500, scale: 0.6 };
  private width = 800;
  private height = 600;
  private dpr = 1;
  private lastGlyphName = '';
  private lastActiveTool: EditorTool = 'select';
  private drag: DragMode | null = null;
  private penDraft: PenDraft | null = null;
  private spacePressed = false;
  private cursorFont: Vec2 | null = null;
  private interaction: CanvasInteractionState = {
    hoverHit: null,
    knifeStart: null,
    knifeEnd: null,
    penDraft: null,
    penCursor: null,
    onAsyncAssetLoaded: () => this.draw(),
  };

  private readonly resizeObserver: ResizeObserver;

  constructor(
    canvas: HTMLCanvasElement,
    store: StudioStore,
    onHudUpdate?: (info: { zoomPercent: number; cursorFont: Vec2 | null }) => void
  ) {
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Contexto 2D do Canvas indisponível.');
    }
    this.canvas = canvas;
    this.ctx = context;
    this.store = store;
    this.onHudUpdate = onHudUpdate;

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(canvas);

    this.bindEvents();
    this.store.subscribe(() => {
      const state = this.store.getState();
      const currentName = state.selectedGlyphName;
      if (currentName !== this.lastGlyphName || state.activeTool !== 'pen') {
        if (this.penDraft) {
          this.clearPenDraft();
        }
      } else if (this.penDraft && this.penDraft.mode !== state.penMode) {
        this.penDraft = { ...this.penDraft, mode: state.penMode };
        this.interaction = { ...this.interaction, penDraft: this.penDraft };
      }
      this.lastActiveTool = state.activeTool;

      if (currentName !== this.lastGlyphName) {
        this.lastGlyphName = currentName;
        this.fitToScreen();
      } else {
        this.draw();
      }
    });

    this.handleResize();
    this.fitToScreen();
  }

  private clearPenDraft(): void {
    this.penDraft = null;
    this.interaction = {
      ...this.interaction,
      penDraft: null,
      penCursor: null,
    };
  }

  private commitActivePenDraft(closed: boolean): void {
    if (!this.penDraft || this.penDraft.points.length < 2) {
      this.clearPenDraft();
      this.draw();
      return;
    }

    let pts = this.penDraft.points;
    if (pts.length > 2) {
      const last = pts[pts.length - 1];
      const prev = pts[pts.length - 2];
      if (Math.hypot(last.anchor.x - prev.anchor.x, last.anchor.y - prev.anchor.y) < 3) {
        pts = pts.slice(0, -1);
      }
    }

    const draftToCommit: PenDraft = {
      ...this.penDraft,
      points: pts,
    };
    this.clearPenDraft();

    const label =
      draftToCommit.mode === 'skeleton'
        ? 'Desenhar traço de esqueleto com caneta'
        : 'Desenhar contorno com caneta';
    this.store.commitGlyphTransform(label, (g, dna) =>
      commitPenDraftToGlyph(g, draftToCommit, dna, { closed })
    );
    this.draw();
  }

  fitToScreen(): void {
    const glyph = this.store.getSelectedGlyph();
    const dna = this.store.getProject().dna;
    this.lastGlyphName = this.store.getState().selectedGlyphName;
    this.vp = fitViewportToGlyph(glyph, dna, this.width, this.height);
    this.notifyHud();
    this.draw();
  }

  zoomBy(factor: number): void {
    const center = { x: this.width * 0.5, y: this.height * 0.5 };
    this.zoomAt(center, factor);
  }

  private zoomAt(screenPt: Vec2, factor: number): void {
    const nextScale = Math.min(4.5, Math.max(0.12, this.vp.scale * factor));
    const fontBefore = screenToFont(screenPt, this.vp);
    this.vp = {
      scale: nextScale,
      offsetX: screenPt.x - fontBefore.x * nextScale,
      offsetY: screenPt.y + fontBefore.y * nextScale,
    };
    this.notifyHud();
    this.draw();
  }

  private handleResize(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.dpr = window.devicePixelRatio || 1;
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.draw();
  }

  private getLocalScreenPos(ev: PointerEvent | WheelEvent | MouseEvent): Vec2 {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: ev.clientX - rect.left,
      y: ev.clientY - rect.top,
    };
  }

  private notifyHud(): void {
    this.onHudUpdate?.({
      zoomPercent: Math.round(this.vp.scale * 100),
      cursorFont: this.cursorFont,
    });
  }

  draw(): void {
    this.ctx.save();
    this.ctx.scale(this.dpr, this.dpr);
    renderGlyphCanvas(
      this.ctx,
      this.width,
      this.height,
      this.store.getState(),
      this.vp,
      this.interaction
    );
    this.ctx.restore();
  }

  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', (ev) => this.onPointerDown(ev));
    window.addEventListener('pointermove', (ev) => this.onPointerMove(ev));
    window.addEventListener('pointerup', (ev) => this.onPointerUp(ev));
    this.canvas.addEventListener('dblclick', (ev) => this.onDoubleClick(ev));
    this.canvas.addEventListener('wheel', (ev) => this.onWheel(ev), { passive: false });
    window.addEventListener('keydown', (ev) => this.onKeyDown(ev));
    window.addEventListener('keyup', (ev) => {
      if (ev.code === 'Space') this.spacePressed = false;
    });
  }

  private onDoubleClick(_ev: MouseEvent): void {
    const state = this.store.getState();
    if (state.activeTool === 'pen' && this.penDraft && this.penDraft.points.length >= 2) {
      this.commitActivePenDraft(this.penDraft.mode === 'contour');
    }
  }

  private onPointerDown(ev: PointerEvent): void {
    const screenPt = this.getLocalScreenPos(ev);
    const fontPt = screenToFont(screenPt, this.vp);
    const state = this.store.getState();
    const glyph = this.store.getSelectedGlyph();
    if (!glyph) return;

    if (ev.button === 1 || this.spacePressed) {
      this.drag = {
        kind: 'pan',
        startScreen: screenPt,
        startOffset: { x: this.vp.offsetX, y: this.vp.offsetY },
      };
      this.canvas.setPointerCapture(ev.pointerId);
      return;
    }

    if (ev.button !== 0) return;

    if (state.activeTool === 'pen') {
      if (!this.penDraft) {
        this.penDraft = createPenDraft(state.penMode);
      } else if (this.penDraft.mode !== state.penMode) {
        this.penDraft = { ...this.penDraft, mode: state.penMode };
      }

      if (this.penDraft.points.length >= 2) {
        const firstScreen = fontToScreen(this.penDraft.points[0].anchor, this.vp);
        if (Math.hypot(screenPt.x - firstScreen.x, screenPt.y - firstScreen.y) <= 12) {
          this.commitActivePenDraft(true);
          return;
        }
      }

      this.penDraft = addPenDraftPoint(this.penDraft, fontPt);
      this.interaction = {
        ...this.interaction,
        hoverHit: null,
        penDraft: this.penDraft,
        penCursor: fontPt,
      };
      this.drag = { kind: 'pen-handle' };
      this.canvas.setPointerCapture(ev.pointerId);
      this.draw();
      return;
    }

    if (state.activeTool === 'knife') {
      this.drag = { kind: 'knife', startFont: fontPt, currentFont: fontPt };
      this.interaction = {
        ...this.interaction,
        hoverHit: null,
        knifeStart: fontPt,
        knifeEnd: fontPt,
      };
      this.canvas.setPointerCapture(ev.pointerId);
      this.draw();
      return;
    }

    const hit = hitTestCanvas(screenPt, glyph, state.selectedNode, this.vp, {
      activeTool: state.activeTool,
      selectedSkeletonNode: state.selectedSkeletonNode,
      showSkeleton: state.overlays.skeleton,
    });

    if (state.activeTool === 'insert') {
      if (hit?.kind === 'segment') {
        const newId = `node-${Date.now().toString(36)}`;
        this.store.commitGlyphTransform('Inserir nó na curva', (g) => ({
          ...g,
          editMode: 'outline',
          contours: g.contours.map((c) =>
            c.id === hit.contourId ? insertPointOnSegment(c, hit.segmentIndex, hit.t, newId) : c
          ),
        }));
        this.store.setSelectedNode({ contourId: hit.contourId, pointId: newId });
      }
      return;
    }

    // Ferramentas Select (V) e Skeleton (S)
    if (!hit) {
      this.store.setSelectedNode(null);
      this.store.setSelectedSkeletonNode(null);
      this.drag = {
        kind: 'pan',
        startScreen: screenPt,
        startOffset: { x: this.vp.offsetX, y: this.vp.offsetY },
      };
      this.canvas.setPointerCapture(ev.pointerId);
      return;
    }

    if (hit.kind === 'skeleton-handle') {
      this.store.setSelectedSkeletonNode({ strokeId: hit.strokeId, nodeId: hit.nodeId });
      this.drag = {
        kind: 'skeleton-handle',
        strokeId: hit.strokeId,
        nodeId: hit.nodeId,
        which: hit.which,
        baseline: this.store.getProject(),
      };
      this.canvas.setPointerCapture(ev.pointerId);
      return;
    }

    if (hit.kind === 'skeleton-node') {
      this.store.setSelectedNode(null);
      this.store.setSelectedSkeletonNode({ strokeId: hit.strokeId, nodeId: hit.nodeId });
      this.drag = {
        kind: 'skeleton-node',
        strokeId: hit.strokeId,
        nodeId: hit.nodeId,
        lastFont: fontPt,
        baseline: this.store.getProject(),
      };
      this.canvas.setPointerCapture(ev.pointerId);
      return;
    }

    if (hit.kind === 'handle') {
      this.drag = {
        kind: 'handle',
        contourId: hit.contourId,
        pointId: hit.pointId,
        which: hit.which,
        baseline: this.store.getProject(),
      };
      this.canvas.setPointerCapture(ev.pointerId);
      return;
    }

    if (hit.kind === 'point') {
      this.store.setSelectedSkeletonNode(null);
      this.store.setSelectedNode({ contourId: hit.contourId, pointId: hit.pointId });
      this.drag = {
        kind: 'point',
        contourId: hit.contourId,
        pointId: hit.pointId,
        lastFont: fontPt,
        baseline: this.store.getProject(),
      };
      this.canvas.setPointerCapture(ev.pointerId);
      return;
    }

    if (hit.kind === 'advance') {
      this.drag = { kind: 'advance', baseline: this.store.getProject() };
      this.canvas.setPointerCapture(ev.pointerId);
    }
  }

  private onPointerMove(ev: PointerEvent): void {
    const screenPt = this.getLocalScreenPos(ev);
    const fontPt = screenToFont(screenPt, this.vp);
    this.cursorFont = { x: Math.round(fontPt.x), y: Math.round(fontPt.y) };

    if (!this.drag) {
      const glyph = this.store.getSelectedGlyph();
      const state = this.store.getState();
      if (glyph && ev.target === this.canvas) {
        if (state.activeTool === 'pen') {
          this.interaction = {
            ...this.interaction,
            hoverHit: null,
            penDraft: this.penDraft,
            penCursor: fontPt,
          };
          this.canvas.style.cursor = 'crosshair';
          this.draw();
        } else {
          const hit = hitTestCanvas(screenPt, glyph, state.selectedNode, this.vp, {
            activeTool: state.activeTool,
            selectedSkeletonNode: state.selectedSkeletonNode,
            showSkeleton: state.overlays.skeleton,
          });
          this.interaction = { ...this.interaction, hoverHit: hit };
          if (hit?.kind === 'advance') {
            this.canvas.style.cursor = 'ew-resize';
          } else if (
            hit?.kind === 'point' ||
            hit?.kind === 'handle' ||
            hit?.kind === 'skeleton-node' ||
            hit?.kind === 'skeleton-handle'
          ) {
            this.canvas.style.cursor = 'move';
          } else if (state.activeTool === 'knife') {
            this.canvas.style.cursor = 'crosshair';
          } else {
            this.canvas.style.cursor = 'default';
          }
          this.draw();
        }
      }
      this.notifyHud();
      return;
    }

    const drag = this.drag;
    if (drag.kind === 'pan') {
      this.vp = {
        ...this.vp,
        offsetX: drag.startOffset.x + (screenPt.x - drag.startScreen.x),
        offsetY: drag.startOffset.y + (screenPt.y - drag.startScreen.y),
      };
      this.draw();
    } else if (drag.kind === 'pen-handle') {
      if (this.penDraft) {
        this.penDraft = dragLastPenDraftHandle(this.penDraft, fontPt);
        this.interaction = {
          ...this.interaction,
          penDraft: this.penDraft,
          penCursor: fontPt,
        };
        this.draw();
      }
    } else if (drag.kind === 'knife') {
      drag.currentFont = fontPt;
      this.interaction = {
        ...this.interaction,
        hoverHit: null,
        knifeStart: drag.startFont,
        knifeEnd: fontPt,
      };
      this.draw();
    } else if (drag.kind === 'skeleton-node') {
      const dx = fontPt.x - drag.lastFont.x;
      const dy = fontPt.y - drag.lastFont.y;
      drag.lastFont = fontPt;
      this.store.previewGlyphTransform((g, dna) =>
        moveSkeletonNode(g, drag.strokeId, drag.nodeId, dx, dy, dna)
      );
    } else if (drag.kind === 'skeleton-handle') {
      this.store.previewGlyphTransform((g, dna) =>
        moveSkeletonHandle(g, drag.strokeId, drag.nodeId, drag.which, fontPt, dna)
      );
    } else if (drag.kind === 'point') {
      const dx = fontPt.x - drag.lastFont.x;
      const dy = fontPt.y - drag.lastFont.y;
      drag.lastFont = fontPt;
      this.store.previewGlyphTransform((g) => ({
        ...g,
        editMode: 'outline',
        contours: g.contours.map((c) =>
          c.id === drag.contourId ? movePoint(c, drag.pointId, dx, dy) : c
        ),
      }));
    } else if (drag.kind === 'handle') {
      this.store.previewGlyphTransform((g) => ({
        ...g,
        editMode: 'outline',
        contours: g.contours.map((c) =>
          c.id === drag.contourId ? moveHandle(c, drag.pointId, drag.which, fontPt) : c
        ),
      }));
    } else if (drag.kind === 'advance') {
      const nextAdv = Math.max(40, Math.round(fontPt.x));
      this.store.previewGlyphTransform((g) => {
        const bounds = computeContoursBounds(g.contours);
        return {
          ...g,
          metrics: {
            ...g.metrics,
            advanceWidth: nextAdv,
            rightSidebearing: bounds
              ? nextAdv - Math.round(bounds.maxX)
              : nextAdv - Math.round(g.metrics.leftSidebearing),
          },
        };
      });
    }

    this.notifyHud();
  }

  private onPointerUp(ev: PointerEvent): void {
    if (!this.drag) return;
    const drag = this.drag;
    this.drag = null;

    if (this.canvas.hasPointerCapture(ev.pointerId)) {
      this.canvas.releasePointerCapture(ev.pointerId);
    }

    if (drag.kind === 'pen-handle') {
      this.draw();
      return;
    }

    if (drag.kind === 'knife') {
      const start = drag.startFont;
      const end = drag.currentFont;
      this.interaction = {
        ...this.interaction,
        hoverHit: null,
        knifeStart: null,
        knifeEnd: null,
      };
      if (Math.hypot(end.x - start.x, end.y - start.y) > 8) {
        this.store.commitGlyphTransform('Cortar contorno com faca', (g: Glyph) =>
          sliceGlyphWithLine(g, start, end)
        );
      } else {
        this.draw();
      }
      return;
    }

    if (drag.kind === 'skeleton-node') {
      this.store.commitSnapshot(drag.baseline, 'Mover nó do esqueleto');
    } else if (drag.kind === 'skeleton-handle') {
      this.store.commitSnapshot(drag.baseline, 'Ajustar alça do esqueleto');
    } else if (drag.kind === 'point') {
      this.store.commitSnapshot(drag.baseline, 'Mover nó vetorial');
    } else if (drag.kind === 'handle') {
      this.store.commitSnapshot(drag.baseline, 'Ajustar alça de Bézier');
    } else if (drag.kind === 'advance') {
      this.store.commitSnapshot(drag.baseline, 'Ajustar largura de avanço');
    }
  }

  private onWheel(ev: WheelEvent): void {
    ev.preventDefault();
    const screenPt = this.getLocalScreenPos(ev);
    const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
    this.zoomAt(screenPt, factor);
  }

  private onKeyDown(ev: KeyboardEvent): void {
    const target = ev.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
    ) {
      return;
    }

    if (ev.code === 'Space') {
      this.spacePressed = true;
      return;
    }

    if (ev.key === 'Enter' && this.penDraft && this.penDraft.points.length >= 2) {
      ev.preventDefault();
      this.commitActivePenDraft(this.penDraft.mode === 'contour');
      return;
    }

    if (ev.key === 'Escape' && this.penDraft) {
      ev.preventDefault();
      if (this.penDraft.points.length >= 2 && this.penDraft.mode === 'skeleton') {
        this.commitActivePenDraft(false);
      } else {
        this.clearPenDraft();
        this.draw();
      }
      return;
    }

    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.key.toLowerCase() === 'z') {
      ev.preventDefault();
      if (ev.shiftKey) {
        this.store.redo();
      } else {
        this.store.undo();
      }
      return;
    }
    if (mod && ev.key.toLowerCase() === 'y') {
      ev.preventDefault();
      this.store.redo();
      return;
    }

    // Nudge fino do nó selecionado: setas = 1 unidade, Shift + setas = 10 unidades
    const arrowDirections: Record<string, Vec2> = {
      arrowleft: { x: -1, y: 0 },
      arrowright: { x: 1, y: 0 },
      arrowup: { x: 0, y: 1 },
      arrowdown: { x: 0, y: -1 },
    };
    const arrowDelta = arrowDirections[ev.key.toLowerCase()];
    if (arrowDelta && !mod) {
      const sel = this.store.getState().selectedNode;
      if (!sel) return;
      ev.preventDefault();
      const step = ev.shiftKey ? 10 : 1;
      const dx = arrowDelta.x * step;
      const dy = arrowDelta.y * step;
      this.store.commitGlyphTransform(`Nudar nó (${dx}, ${dy})`, (g) => ({
        ...g,
        editMode: 'outline',
        contours: g.contours.map((c) =>
          c.id === sel.contourId ? movePoint(c, sel.pointId, dx, dy) : c
        ),
      }));
      return;
    }

    switch (ev.key.toLowerCase()) {
      case 'v':
        this.store.setTool('select');
        break;
      case 'p':
        this.store.setTool('pen');
        break;
      case 's':
        this.store.setTool('skeleton');
        break;
      case 'i':
      case '+':
      case '=':
        this.store.setTool('insert');
        break;
      case 'k':
        this.store.setTool('knife');
        break;
      case '0':
        this.fitToScreen();
        break;
      case 'delete':
      case 'backspace': {
        const sel = this.store.getState().selectedNode;
        if (!sel) return;
        ev.preventDefault();
        this.store.commitGlyphTransform('Excluir nó selecionado', (g) => ({
          ...g,
          editMode: 'outline',
          contours: g.contours.map((c) =>
            c.id === sel.contourId && c.points.length > (c.closed ? 3 : 2)
              ? deletePoint(c, sel.pointId)
              : c
          ),
        }));
        this.store.setSelectedNode(null);
        break;
      }
    }
  }
}
