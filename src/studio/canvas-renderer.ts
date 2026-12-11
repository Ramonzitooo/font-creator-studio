import {
  computeOvershoot,
  contourToSegments,
  evaluateCubic,
  findLineContourIntersections,
  LATIN_DERIVATION_MAP,
  lerpVec2,
  type Contour,
  type Glyph,
  type PathPoint,
  type PenDraft,
  type SkeletonNode,
  type TypefaceDNA,
  type Vec2,
} from '../core/index.ts';
import type { EditorTool, SelectedSkeletonRef, StudioState } from './state.ts';

export interface ViewportTransform {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export type CanvasHit =
  | { kind: 'handle'; contourId: string; pointId: string; which: 'in' | 'out' }
  | { kind: 'point'; contourId: string; pointId: string }
  | { kind: 'skeleton-node'; strokeId: string; nodeId: string }
  | { kind: 'skeleton-handle'; strokeId: string; nodeId: string; which: 'in' | 'out' }
  | { kind: 'advance' }
  | { kind: 'segment'; contourId: string; segmentIndex: number; t: number; point: Vec2 };

export interface CanvasInteractionState {
  hoverHit: CanvasHit | null;
  knifeStart: Vec2 | null;
  knifeEnd: Vec2 | null;
  penDraft?: PenDraft | null;
  penCursor?: Vec2 | null;
  onAsyncAssetLoaded?: () => void;
}

const imageCache = new Map<string, HTMLImageElement>();

/** Converte coordenadas de fonte (Y-up) para coordenadas de tela no Canvas (Y-down). */
export function fontToScreen(pt: Vec2, vp: ViewportTransform): Vec2 {
  return {
    x: vp.offsetX + pt.x * vp.scale,
    y: vp.offsetY - pt.y * vp.scale,
  };
}

/** Converte coordenadas de tela no Canvas (Y-down) para unidades da fonte (Y-up). */
export function screenToFont(pt: Vec2, vp: ViewportTransform): Vec2 {
  return {
    x: (pt.x - vp.offsetX) / vp.scale,
    y: (vp.offsetY - pt.y) / vp.scale,
  };
}

/** Calcula zoom e deslocamento ideais para centralizar o glifo na área útil do Canvas. */
export function fitViewportToGlyph(
  glyph: Glyph | undefined,
  dna: TypefaceDNA,
  width: number,
  height: number
): ViewportTransform {
  const safeW = Math.max(200, width);
  const safeH = Math.max(200, height);
  const spanY = Math.max(600, dna.metrics.ascender - dna.metrics.descender + 220);
  const adv = glyph ? Math.max(glyph.metrics.advanceWidth, 420) : 600;
  const spanX = adv + 260;

  const scale = Math.min(2.2, Math.max(0.15, Math.min((safeH * 0.78) / spanY, (safeW * 0.72) / spanX)));
  const midX = adv * 0.5;
  const midY = (dna.metrics.ascender + dna.metrics.descender) * 0.5;

  return {
    scale,
    offsetX: safeW * 0.5 - midX * scale,
    offsetY: safeH * 0.5 + midY * scale,
  };
}

function traceContourOnCanvas(
  ctx: CanvasRenderingContext2D,
  contour: Contour,
  vp: ViewportTransform
): void {
  const pts = contour.points;
  if (pts.length === 0) return;

  const p0 = fontToScreen(pts[0].anchor, vp);
  ctx.moveTo(p0.x, p0.y);

  const limit = contour.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < limit; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const end = fontToScreen(b.anchor, vp);

    if (!a.handleOut && !b.handleIn) {
      ctx.lineTo(end.x, end.y);
    } else {
      const c1 = fontToScreen(a.handleOut ?? lerpVec2(a.anchor, b.anchor, 1 / 3), vp);
      const c2 = fontToScreen(b.handleIn ?? lerpVec2(a.anchor, b.anchor, 2 / 3), vp);
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, end.x, end.y);
    }
  }

  if (contour.closed) {
    ctx.closePath();
  }
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  vp: ViewportTransform,
  isDark: boolean
): void {
  const step = vp.scale < 0.28 ? 200 : 100;
  const minFont = screenToFont({ x: 0, y: height }, vp);
  const maxFont = screenToFont({ x: width, y: 0 }, vp);

  const startX = Math.floor(minFont.x / step) * step;
  const endX = Math.ceil(maxFont.x / step) * step;
  const startY = Math.floor(minFont.y / step) * step;
  const endY = Math.ceil(maxFont.y / step) * step;

  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(17,24,39,0.055)';

  ctx.beginPath();
  for (let x = startX; x <= endX; x += step) {
    const sx = Math.round(vp.offsetX + x * vp.scale) + 0.5;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, height);
  }
  for (let y = startY; y <= endY; y += step) {
    const sy = Math.round(vp.offsetY - y * vp.scale) + 0.5;
    ctx.moveTo(0, sy);
    ctx.lineTo(width, sy);
  }
  ctx.stroke();
  ctx.restore();
}

function drawMetricGuides(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  glyph: Glyph,
  dna: TypefaceDNA,
  vp: ViewportTransform,
  isDark: boolean
): void {
  const zones: Array<{ label: string; y: number; color: string; dashed?: boolean }> = [
    { label: `ASC ${dna.metrics.ascender}`, y: dna.metrics.ascender, color: isDark ? '#475569' : '#94a3b8', dashed: true },
    { label: `CAP ${dna.metrics.capHeight}`, y: dna.metrics.capHeight, color: isDark ? '#64748b' : '#64748b' },
    { label: `X-H ${dna.metrics.xHeight}`, y: dna.metrics.xHeight, color: '#3b82f6' },
    { label: 'BASE 0', y: dna.metrics.baseline, color: '#ef4444' },
    { label: `DESC ${dna.metrics.descender}`, y: dna.metrics.descender, color: isDark ? '#475569' : '#94a3b8', dashed: true },
  ];

  ctx.save();
  ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textBaseline = 'bottom';

  for (const z of zones) {
    const sy = Math.round(vp.offsetY - z.y * vp.scale) + 0.5;
    ctx.strokeStyle = z.color;
    ctx.globalAlpha = z.dashed ? 0.48 : 0.65;
    ctx.lineWidth = 1;
    ctx.setLineDash(z.dashed ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(0, sy);
    ctx.lineTo(width, sy);
    ctx.stroke();

    ctx.globalAlpha = 0.85;
    ctx.fillStyle = z.color;
    ctx.fillText(z.label, 78, sy - 3);
  }

  // Faixa de overshoot óptico quando o glifo selecionado possui topo/base curvos ou pontiagudos
  const rule = LATIN_DERIVATION_MAP[glyph.name];
  if (rule) {
    const topOver = computeOvershoot(dna, rule.topFeature);
    const botOver = computeOvershoot(dna, rule.bottomFeature);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.globalAlpha = 0.7;

    if (topOver > 0) {
      const refY =
        glyph.category === 'uppercase' || glyph.category === 'numeral'
          ? dna.metrics.capHeight
          : dna.metrics.xHeight;
      const sy = Math.round(vp.offsetY - (refY + topOver) * vp.scale) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
      ctx.stroke();
    }
    if (botOver > 0) {
      const sy = Math.round(vp.offsetY - (dna.metrics.baseline - botOver) * vp.scale) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
      ctx.stroke();
    }
  }

  // Origem x=0 e linha arrastável de Advance Width
  const x0 = Math.round(vp.offsetX) + 0.5;
  const xAdv = Math.round(vp.offsetX + glyph.metrics.advanceWidth * vp.scale) + 0.5;

  ctx.setLineDash([]);
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = isDark ? '#64748b' : '#94a3b8';
  ctx.beginPath();
  ctx.moveTo(x0, 0);
  ctx.lineTo(x0, height);
  ctx.stroke();

  ctx.globalAlpha = 0.85;
  ctx.fillStyle = isDark ? '#94a3b8' : '#64748b';
  const lsbLabelX = Math.max(78, x0 + 6);
  ctx.fillText(`LSB ${Math.round(glyph.metrics.leftSidebearing)}`, lsbLabelX, 22);

  // Guias inclinadas de referência quando o DNA possui italicAngle ativo
  if (Math.abs(dna.style.italicAngle) > 0.5) {
    const rad = (dna.style.italicAngle * Math.PI) / 180;
    const tanRad = Math.tan(rad);
    const pivotY = dna.metrics.xHeight * 0.5;
    const minFontY = dna.metrics.descender - 140;
    const maxFontY = dna.metrics.ascender + 140;

    ctx.strokeStyle = isDark ? '#818cf8' : '#6366f1';
    ctx.globalAlpha = 0.42;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);

    for (const baseX of [0, glyph.metrics.advanceWidth]) {
      const botPt = fontToScreen(
        { x: baseX + (minFontY - pivotY) * tanRad, y: minFontY },
        vp
      );
      const topPt = fontToScreen(
        { x: baseX + (maxFontY - pivotY) * tanRad, y: maxFontY },
        vp
      );
      ctx.beginPath();
      ctx.moveTo(botPt.x, botPt.y);
      ctx.lineTo(topPt.x, topPt.y);
      ctx.stroke();
    }
  }

  ctx.strokeStyle = '#10b981';
  ctx.globalAlpha = 0.85;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(xAdv, 0);
  ctx.lineTo(xAdv, height);
  ctx.stroke();

  ctx.setLineDash([]);
  ctx.fillStyle = '#10b981';
  ctx.fillText(
    `ADV ${Math.round(glyph.metrics.advanceWidth)} (RSB ${Math.round(glyph.metrics.rightSidebearing)})`,
    xAdv + 6,
    22
  );
  ctx.restore();
}

function drawPointNode(
  ctx: CanvasRenderingContext2D,
  pt: PathPoint,
  vp: ViewportTransform,
  isSelected: boolean,
  isHovered: boolean,
  isDark: boolean
): void {
  const sAnchor = fontToScreen(pt.anchor, vp);

  // Desenha hastes e alças de Bézier
  const drawHandle = (h: Vec2 | null): void => {
    if (!h) return;
    const sh = fontToScreen(h, vp);
    ctx.save();
    ctx.strokeStyle = isSelected ? '#60a5fa' : isDark ? 'rgba(148,163,184,0.6)' : 'rgba(71,85,105,0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sAnchor.x, sAnchor.y);
    ctx.lineTo(sh.x, sh.y);
    ctx.stroke();

    // Losango da alça
    const r = isSelected ? 4.2 : 3.2;
    ctx.fillStyle = isSelected ? '#3b82f6' : isDark ? '#1e293b' : '#ffffff';
    ctx.strokeStyle = isSelected ? '#93c5fd' : '#3b82f6';
    ctx.beginPath();
    ctx.moveTo(sh.x, sh.y - r);
    ctx.lineTo(sh.x + r, sh.y);
    ctx.lineTo(sh.x, sh.y + r);
    ctx.lineTo(sh.x - r, sh.y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

  if (isSelected || isHovered || pt.handleIn || pt.handleOut) {
    drawHandle(pt.handleIn);
    drawHandle(pt.handleOut);
  }

  ctx.save();
  if (isHovered || isSelected) {
    ctx.strokeStyle = isSelected ? '#f59e0b' : '#3b82f6';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(sAnchor.x, sAnchor.y, 7.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.fillStyle = isSelected ? '#3b82f6' : isDark ? '#0f172a' : '#ffffff';
  ctx.strokeStyle = isSelected ? '#ffffff' : '#2563eb';
  ctx.lineWidth = 1.6;

  if (pt.type === 'corner') {
    const s = 3.5;
    ctx.fillRect(sAnchor.x - s, sAnchor.y - s, s * 2, s * 2);
    ctx.strokeRect(sAnchor.x - s, sAnchor.y - s, s * 2, s * 2);
  } else {
    ctx.beginPath();
    ctx.arc(sAnchor.x, sAnchor.y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawSkeletonInteractiveNode(
  ctx: CanvasRenderingContext2D,
  node: SkeletonNode,
  vp: ViewportTransform,
  isSelected: boolean,
  isHovered: boolean,
  isSkeletonTool: boolean,
  isDark: boolean
): void {
  const sn = fontToScreen(node.position, vp);

  const drawSkelHandle = (h: Vec2 | null): void => {
    if (!h) return;
    const sh = fontToScreen(h, vp);
    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = isSelected ? '#f59e0b' : 'rgba(217, 119, 6, 0.72)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(sn.x, sn.y);
    ctx.lineTo(sh.x, sh.y);
    ctx.stroke();

    const r = isSelected ? 4.4 : 3.5;
    ctx.fillStyle = isSelected ? '#f59e0b' : isDark ? '#1e293b' : '#ffffff';
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(sh.x, sh.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

  if (isSelected || isHovered || isSkeletonTool) {
    drawSkelHandle(node.handleIn);
    drawSkelHandle(node.handleOut);
  }

  ctx.save();
  ctx.setLineDash([]);
  if (isSelected || isHovered) {
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(sn.x, sn.y, 8.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  const radius = isSelected || isSkeletonTool ? 4.8 : 3.6;
  ctx.fillStyle = isSelected ? '#f59e0b' : isSkeletonTool ? '#fef3c7' : '#f59e0b';
  ctx.strokeStyle = isSelected ? '#ffffff' : '#b45309';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(sn.x, sn.y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawReferenceLayer(
  ctx: CanvasRenderingContext2D,
  glyph: Glyph,
  dna: TypefaceDNA,
  state: StudioState,
  vp: ViewportTransform,
  interaction: CanvasInteractionState
): void {
  const layer = state.referenceLayers[state.selectedGlyphName];
  if (!state.overlays.reference || !layer || !layer.dataUrl) return;
  if (typeof Image === 'undefined') return;

  let img = imageCache.get(layer.dataUrl);
  if (!img) {
    img = new Image();
    img.onload = () => {
      interaction.onAsyncAssetLoaded?.();
    };
    img.src = layer.dataUrl;
    imageCache.set(layer.dataUrl, img);
  }

  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return;
  }

  const cx = glyph.metrics.advanceWidth * 0.5 + layer.offsetX;
  const cy = dna.metrics.capHeight * 0.5 + layer.offsetY;
  const targetH = dna.metrics.capHeight * layer.scale;
  const targetW = targetH * (img.naturalWidth / img.naturalHeight);

  const topLeftFont: Vec2 = {
    x: cx - targetW * 0.5,
    y: cy + targetH * 0.5,
  };
  const topLeftScreen = fontToScreen(topLeftFont, vp);
  const screenW = targetW * vp.scale;
  const screenH = targetH * vp.scale;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));
  ctx.drawImage(img, topLeftScreen.x, topLeftScreen.y, screenW, screenH);
  ctx.restore();
}

function drawPenDraftOverlay(
  ctx: CanvasRenderingContext2D,
  draft: PenDraft,
  penCursor: Vec2 | null | undefined,
  vp: ViewportTransform,
  isDark: boolean
): void {
  if (draft.points.length === 0) return;
  const color = draft.mode === 'skeleton' ? '#f59e0b' : '#10b981';

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2;
  ctx.setLineDash([]);
  ctx.beginPath();
  traceContourOnCanvas(
    ctx,
    {
      id: 'pen-draft-preview',
      closed: false,
      points: draft.points,
    },
    vp
  );
  ctx.stroke();

  if (penCursor) {
    const lastPt = draft.points[draft.points.length - 1];
    const sLast = fontToScreen(lastPt.anchor, vp);
    const sCur = fontToScreen(penCursor, vp);

    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(sLast.x, sLast.y);
    if (lastPt.handleOut) {
      const sOut = fontToScreen(lastPt.handleOut, vp);
      ctx.bezierCurveTo(sOut.x, sOut.y, sCur.x, sCur.y, sCur.x, sCur.y);
    } else {
      ctx.lineTo(sCur.x, sCur.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  for (let i = 0; i < draft.points.length; i++) {
    const pt = draft.points[i];
    const isLast = i === draft.points.length - 1;
    drawPointNode(ctx, pt, vp, isLast, false, isDark);
  }

  if (draft.points.length >= 2) {
    const sFirst = fontToScreen(draft.points[0].anchor, vp);
    const sCur = penCursor ? fontToScreen(penCursor, vp) : null;
    const isNearFirst =
      sCur !== null && Math.hypot(sCur.x - sFirst.x, sCur.y - sFirst.y) <= 14;

    ctx.strokeStyle = color;
    ctx.lineWidth = isNearFirst ? 2.5 : 1.8;
    ctx.beginPath();
    ctx.arc(sFirst.x, sFirst.y, isNearFirst ? 10 : 7.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

/** Renderiza o palco principal de edição do glifo com todas as camadas ativas. */
export function renderGlyphCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: StudioState,
  vp: ViewportTransform,
  interaction: CanvasInteractionState
): void {
  const project = state.history.present.state;
  const glyph = project.glyphs[state.selectedGlyphName];
  const isDark = state.canvasTheme === 'dark';

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = isDark ? '#131418' : '#F8F7F4';
  ctx.fillRect(0, 0, width, height);

  if (state.overlays.grid) {
    drawGrid(ctx, width, height, vp, isDark);
  }

  if (!glyph) return;

  // 0. Camada de imagem de referência (rascunho de fundo)
  drawReferenceLayer(ctx, glyph, project.dna, state, vp, interaction);

  if (state.overlays.metrics) {
    drawMetricGuides(ctx, width, height, glyph, project.dna, vp, isDark);
  }

  // 1. Preenchimento sólido OpenType
  if (state.overlays.fill && glyph.contours.length > 0) {
    ctx.save();
    ctx.beginPath();
    for (const contour of glyph.contours) {
      traceContourOnCanvas(ctx, contour, vp);
    }
    ctx.fillStyle = isDark ? 'rgba(241, 245, 249, 0.18)' : 'rgba(17, 24, 39, 0.14)';
    ctx.fill('nonzero');
    ctx.restore();
  }

  // 2. Contorno vetorial e nós editáveis
  if (state.overlays.outline && glyph.contours.length > 0) {
    ctx.save();
    ctx.strokeStyle = isDark ? '#60a5fa' : '#2563eb';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (const contour of glyph.contours) {
      traceContourOnCanvas(ctx, contour, vp);
    }
    ctx.stroke();
    ctx.restore();

    for (const contour of glyph.contours) {
      for (const pt of contour.points) {
        const isSelected =
          state.selectedNode?.contourId === contour.id &&
          state.selectedNode?.pointId === pt.id;
        const isHovered =
          interaction.hoverHit?.kind === 'point' &&
          interaction.hoverHit.contourId === contour.id &&
          interaction.hoverHit.pointId === pt.id;
        drawPointNode(ctx, pt, vp, isSelected, isHovered, isDark);
      }
    }
  }

  // 3. Linha central do esqueleto paramétrico e nós interativos
  const isSkeletonTool = state.activeTool === 'skeleton';
  if ((state.overlays.skeleton || isSkeletonTool) && glyph.skeleton.length > 0) {
    ctx.save();
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = isSkeletonTool ? 2.4 : 2;
    ctx.setLineDash([5, 4]);

    for (const stroke of glyph.skeleton) {
      const pseudoContour: Contour = {
        id: stroke.id,
        closed: stroke.closed,
        points: stroke.nodes.map((n) => ({
          id: n.id,
          anchor: n.position,
          handleIn: n.handleIn,
          handleOut: n.handleOut,
          type: n.type,
        })),
      };
      ctx.beginPath();
      traceContourOnCanvas(ctx, pseudoContour, vp);
      ctx.stroke();
    }

    for (const stroke of glyph.skeleton) {
      for (const n of stroke.nodes) {
        const isSelected =
          state.selectedSkeletonNode?.strokeId === stroke.id &&
          state.selectedSkeletonNode?.nodeId === n.id;
        const isHovered =
          (interaction.hoverHit?.kind === 'skeleton-node' &&
            interaction.hoverHit.strokeId === stroke.id &&
            interaction.hoverHit.nodeId === n.id) ||
          (interaction.hoverHit?.kind === 'skeleton-handle' &&
            interaction.hoverHit.strokeId === stroke.id &&
            interaction.hoverHit.nodeId === n.id);
        drawSkeletonInteractiveNode(
          ctx,
          n,
          vp,
          isSelected,
          isHovered,
          isSkeletonTool,
          isDark
        );
      }
    }
    ctx.restore();
  }

  // 4. Preview em tempo real da ferramenta Caneta (Pen)
  if (interaction.penDraft && interaction.penDraft.points.length > 0) {
    drawPenDraftOverlay(
      ctx,
      interaction.penDraft,
      interaction.penCursor,
      vp,
      isDark
    );
  }

  // 5. Preview de inserção de nó na ferramenta Insert (+)
  if (state.activeTool === 'insert' && interaction.hoverHit?.kind === 'segment') {
    const sPt = fontToScreen(interaction.hoverHit.point, vp);
    ctx.save();
    ctx.fillStyle = '#10b981';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(sPt.x, sPt.y, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 6. Linha da ferramenta Faca (Knife) + interseções em tempo real
  if (interaction.knifeStart && interaction.knifeEnd) {
    const sA = fontToScreen(interaction.knifeStart, vp);
    const sB = fontToScreen(interaction.knifeEnd, vp);

    ctx.save();
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(sA.x, sA.y);
    ctx.lineTo(sB.x, sB.y);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const contour of glyph.contours) {
      const hits = findLineContourIntersections(
        contour,
        interaction.knifeStart,
        interaction.knifeEnd
      );
      for (const hit of hits) {
        const sh = fontToScreen(hit.point, vp);
        ctx.fillStyle = '#ef4444';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(sh.x, sh.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}

function hitTestSkeleton(
  screenPt: Vec2,
  glyph: Glyph,
  selectedSkeletonNode: SelectedSkeletonRef | undefined,
  vp: ViewportTransform,
  hitRadius: number,
  includeAllHandles: boolean
): CanvasHit | null {
  if (selectedSkeletonNode) {
    for (const stroke of glyph.skeleton) {
      if (stroke.id !== selectedSkeletonNode.strokeId) continue;
      const node = stroke.nodes.find((n) => n.id === selectedSkeletonNode.nodeId);
      if (!node) continue;
      if (node.handleIn) {
        const sIn = fontToScreen(node.handleIn, vp);
        if (Math.hypot(screenPt.x - sIn.x, screenPt.y - sIn.y) <= hitRadius) {
          return {
            kind: 'skeleton-handle',
            strokeId: stroke.id,
            nodeId: node.id,
            which: 'in',
          };
        }
      }
      if (node.handleOut) {
        const sOut = fontToScreen(node.handleOut, vp);
        if (Math.hypot(screenPt.x - sOut.x, screenPt.y - sOut.y) <= hitRadius) {
          return {
            kind: 'skeleton-handle',
            strokeId: stroke.id,
            nodeId: node.id,
            which: 'out',
          };
        }
      }
    }
  }

  for (const stroke of glyph.skeleton) {
    for (const node of stroke.nodes) {
      const sPt = fontToScreen(node.position, vp);
      if (Math.hypot(screenPt.x - sPt.x, screenPt.y - sPt.y) <= hitRadius) {
        return { kind: 'skeleton-node', strokeId: stroke.id, nodeId: node.id };
      }
    }
  }

  if (includeAllHandles) {
    for (const stroke of glyph.skeleton) {
      for (const node of stroke.nodes) {
        if (node.handleIn) {
          const sIn = fontToScreen(node.handleIn, vp);
          if (Math.hypot(screenPt.x - sIn.x, screenPt.y - sIn.y) <= hitRadius) {
            return {
              kind: 'skeleton-handle',
              strokeId: stroke.id,
              nodeId: node.id,
              which: 'in',
            };
          }
        }
        if (node.handleOut) {
          const sOut = fontToScreen(node.handleOut, vp);
          if (Math.hypot(screenPt.x - sOut.x, screenPt.y - sOut.y) <= hitRadius) {
            return {
              kind: 'skeleton-handle',
              strokeId: stroke.id,
              nodeId: node.id,
              which: 'out',
            };
          }
        }
      }
    }
  }

  return null;
}

/** Detecta alvo interativo sob o cursor (alças/nós do esqueleto ou contorno -> advanceWidth -> segmentos). */
export function hitTestCanvas(
  screenPt: Vec2,
  glyph: Glyph,
  selectedNode: StudioState['selectedNode'],
  vp: ViewportTransform,
  options?: {
    activeTool?: EditorTool;
    selectedSkeletonNode?: SelectedSkeletonRef;
    showSkeleton?: boolean;
  }
): CanvasHit | null {
  const hitRadius = 10;

  if (options?.activeTool === 'skeleton') {
    const skelHit = hitTestSkeleton(
      screenPt,
      glyph,
      options.selectedSkeletonNode,
      vp,
      hitRadius,
      true
    );
    if (skelHit) return skelHit;
  }

  if (selectedNode) {
    for (const contour of glyph.contours) {
      if (contour.id !== selectedNode.contourId) continue;
      const pt = contour.points.find((p) => p.id === selectedNode.pointId);
      if (!pt) continue;
      if (pt.handleIn) {
        const sIn = fontToScreen(pt.handleIn, vp);
        if (Math.hypot(screenPt.x - sIn.x, screenPt.y - sIn.y) <= hitRadius) {
          return { kind: 'handle', contourId: contour.id, pointId: pt.id, which: 'in' };
        }
      }
      if (pt.handleOut) {
        const sOut = fontToScreen(pt.handleOut, vp);
        if (Math.hypot(screenPt.x - sOut.x, screenPt.y - sOut.y) <= hitRadius) {
          return { kind: 'handle', contourId: contour.id, pointId: pt.id, which: 'out' };
        }
      }
    }
  }

  for (const contour of glyph.contours) {
    for (const pt of contour.points) {
      const sPt = fontToScreen(pt.anchor, vp);
      if (Math.hypot(screenPt.x - sPt.x, screenPt.y - sPt.y) <= hitRadius) {
        return { kind: 'point', contourId: contour.id, pointId: pt.id };
      }
    }
  }

  if (
    (options?.activeTool === 'select' || !options?.activeTool) &&
    options?.showSkeleton
  ) {
    const skelHit = hitTestSkeleton(
      screenPt,
      glyph,
      options.selectedSkeletonNode,
      vp,
      hitRadius,
      false
    );
    if (skelHit) return skelHit;
  }

  const advScreenX = vp.offsetX + glyph.metrics.advanceWidth * vp.scale;
  if (Math.abs(screenPt.x - advScreenX) <= 7) {
    return { kind: 'advance' };
  }

  let bestSeg: CanvasHit | null = null;
  let bestDist = 9;

  for (const contour of glyph.contours) {
    const segments = contourToSegments(contour);
    for (let sIdx = 0; sIdx < segments.length; sIdx++) {
      const seg = segments[sIdx];
      for (let step = 1; step < 20; step++) {
        const t = step / 20;
        const fontPt = evaluateCubic(seg, t);
        const sPt = fontToScreen(fontPt, vp);
        const dist = Math.hypot(screenPt.x - sPt.x, screenPt.y - sPt.y);
        if (dist < bestDist) {
          bestDist = dist;
          bestSeg = {
            kind: 'segment',
            contourId: contour.id,
            segmentIndex: sIdx,
            t,
            point: fontPt,
          };
        }
      }
    }
  }

  return bestSeg;
}
