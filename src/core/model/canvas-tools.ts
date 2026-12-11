import { distanceVec2, normalizeVec2 } from '../math/bezier.ts';
import { expandSkeletonStroke } from '../math/stroke-expand.ts';
import { normalizeGlyphContours } from '../math/winding.ts';
import type { TypefaceDNA } from '../types/dna.ts';
import type { Contour, PathPoint, PointType, Vec2 } from '../types/geometry.ts';
import type { Glyph, GlyphEditMode } from '../types/glyph.ts';
import type { SkeletonNode, SkeletonStroke, StrokeRole } from '../types/skeleton.ts';

export interface SelectedSkeletonNodeRef {
  strokeId: string;
  nodeId: string;
}

export interface PenDraft {
  points: PathPoint[];
  mode: 'contour' | 'skeleton';
}

const SKELETON_EDIT_MODE = 'skeleton' as GlyphEditMode;

function cloneSkeletonNode(node: SkeletonNode): SkeletonNode {
  return {
    ...node,
    position: { ...node.position },
    handleIn: node.handleIn ? { ...node.handleIn } : null,
    handleOut: node.handleOut ? { ...node.handleOut } : null,
  };
}

function mirrorAcrossPosition(anchor: Vec2, handle: Vec2): Vec2 {
  return {
    x: 2 * anchor.x - handle.x,
    y: 2 * anchor.y - handle.y,
  };
}

function realignNodeHandlesForType(node: SkeletonNode, nextType: PointType): SkeletonNode {
  const next: SkeletonNode = { ...node, type: nextType };
  if (nextType === 'corner') {
    return next;
  }

  const { position, handleIn, handleOut } = next;
  if (!handleIn && !handleOut) {
    return next;
  }

  if (nextType === 'symmetric') {
    if (handleIn && handleOut) {
      const dir = normalizeVec2({
        x: handleOut.x - handleIn.x,
        y: handleOut.y - handleIn.y,
      });
      const avgLen = (distanceVec2(position, handleIn) + distanceVec2(position, handleOut)) * 0.5;
      next.handleOut = { x: position.x + dir.x * avgLen, y: position.y + dir.y * avgLen };
      next.handleIn = { x: position.x - dir.x * avgLen, y: position.y - dir.y * avgLen };
    } else if (handleOut) {
      next.handleIn = mirrorAcrossPosition(position, handleOut);
    } else if (handleIn) {
      next.handleOut = mirrorAcrossPosition(position, handleIn);
    }
    return next;
  }

  // 'smooth': alinha colinearmente preservando comprimentos individuais
  if (handleIn && handleOut) {
    const dir = normalizeVec2({
      x: handleOut.x - handleIn.x,
      y: handleOut.y - handleIn.y,
    });
    const inLen = distanceVec2(position, handleIn);
    const outLen = distanceVec2(position, handleOut);
    next.handleOut = { x: position.x + dir.x * outLen, y: position.y + dir.y * outLen };
    next.handleIn = { x: position.x - dir.x * inLen, y: position.y - dir.y * inLen };
  }

  return next;
}

function mapGlyphSkeletonNode(
  glyph: Glyph,
  strokeId: string,
  nodeId: string,
  dna: TypefaceDNA,
  updater: (node: SkeletonNode) => SkeletonNode
): Glyph {
  let changed = false;
  const nextSkeleton = glyph.skeleton.map((stroke) => {
    if (stroke.id !== strokeId) return stroke;
    let strokeChanged = false;
    const nextNodes = stroke.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      changed = true;
      strokeChanged = true;
      return updater(cloneSkeletonNode(node));
    });
    return strokeChanged ? { ...stroke, nodes: nextNodes } : stroke;
  });

  if (!changed) {
    return glyph;
  }

  const expanded = nextSkeleton.flatMap((stroke) => expandSkeletonStroke(stroke, dna));
  const normalized = normalizeGlyphContours(expanded);

  return {
    ...glyph,
    editMode: SKELETON_EDIT_MODE,
    skeleton: nextSkeleton,
    contours: normalized,
  };
}

export function moveSkeletonNode(
  glyph: Glyph,
  strokeId: string,
  nodeId: string,
  dx: number,
  dy: number,
  dna: TypefaceDNA
): Glyph {
  return mapGlyphSkeletonNode(glyph, strokeId, nodeId, dna, (node) => ({
    ...node,
    position: {
      x: node.position.x + dx,
      y: node.position.y + dy,
    },
    handleIn: node.handleIn
      ? {
          x: node.handleIn.x + dx,
          y: node.handleIn.y + dy,
        }
      : null,
    handleOut: node.handleOut
      ? {
          x: node.handleOut.x + dx,
          y: node.handleOut.y + dy,
        }
      : null,
  }));
}

export function moveSkeletonHandle(
  glyph: Glyph,
  strokeId: string,
  nodeId: string,
  which: 'in' | 'out',
  position: Vec2,
  dna: TypefaceDNA
): Glyph {
  return mapGlyphSkeletonNode(glyph, strokeId, nodeId, dna, (node) => {
    const movedPos: Vec2 = { x: position.x, y: position.y };
    const next: SkeletonNode = {
      ...node,
      handleIn: which === 'in' ? movedPos : node.handleIn,
      handleOut: which === 'out' ? movedPos : node.handleOut,
    };

    if (node.type === 'corner') {
      return next;
    }

    if (node.type === 'symmetric') {
      const mirrored = mirrorAcrossPosition(node.position, movedPos);
      if (which === 'in') {
        next.handleOut = mirrored;
      } else {
        next.handleIn = mirrored;
      }
      return next;
    }

    // 'smooth': alinha a alça oposta colinearmente preservando seu comprimento
    const oppHandle = which === 'in' ? node.handleOut : node.handleIn;
    if (!oppHandle) {
      return next;
    }

    const dx = movedPos.x - node.position.x;
    const dy = movedPos.y - node.position.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 1e-6) {
      return next;
    }

    const oppLength = distanceVec2(node.position, oppHandle);
    const aligned: Vec2 = {
      x: node.position.x - (dx / dist) * oppLength,
      y: node.position.y - (dy / dist) * oppLength,
    };

    if (which === 'in') {
      next.handleOut = aligned;
    } else {
      next.handleIn = aligned;
    }
    return next;
  });
}

export function updateSkeletonNodeParams(
  glyph: Glyph,
  strokeId: string,
  nodeId: string,
  patch: Partial<{
    widthScale: number;
    distribution: number;
    angleOverride: number | undefined;
    type: PointType;
  }>,
  dna: TypefaceDNA
): Glyph {
  return mapGlyphSkeletonNode(glyph, strokeId, nodeId, dna, (node) => {
    let next: SkeletonNode = { ...node };

    if (patch.widthScale !== undefined) {
      next.widthScale = patch.widthScale;
    }
    if (patch.distribution !== undefined) {
      next.distribution = patch.distribution;
    }
    if ('angleOverride' in patch) {
      if (patch.angleOverride === undefined) {
        delete next.angleOverride;
      } else {
        next.angleOverride = patch.angleOverride;
      }
    }
    if (patch.type !== undefined) {
      next = realignNodeHandlesForType(next, patch.type);
    }

    return next;
  });
}

export function createPenDraft(mode: 'contour' | 'skeleton' = 'contour'): PenDraft {
  return {
    points: [],
    mode,
  };
}

function buildPenPoint(id: string, anchor: Vec2, handleOut?: Vec2 | null): PathPoint {
  const cleanAnchor: Vec2 = { x: anchor.x, y: anchor.y };
  if (handleOut && Math.hypot(handleOut.x - cleanAnchor.x, handleOut.y - cleanAnchor.y) > 2) {
    return {
      id,
      anchor: cleanAnchor,
      handleOut: { x: handleOut.x, y: handleOut.y },
      handleIn: {
        x: 2 * cleanAnchor.x - handleOut.x,
        y: 2 * cleanAnchor.y - handleOut.y,
      },
      type: 'symmetric',
    };
  }

  return {
    id,
    anchor: cleanAnchor,
    handleIn: null,
    handleOut: null,
    type: 'corner',
  };
}

export function addPenDraftPoint(
  draft: PenDraft,
  anchor: Vec2,
  handleOut?: Vec2 | null
): PenDraft {
  const nextId = `pen-${draft.points.length + 1}`;
  const point = buildPenPoint(nextId, anchor, handleOut);
  return {
    ...draft,
    points: [...draft.points, point],
  };
}

export function dragLastPenDraftHandle(
  draft: PenDraft,
  handleOut: Vec2
): PenDraft {
  if (draft.points.length === 0) {
    return draft;
  }

  const lastIdx = draft.points.length - 1;
  const lastPt = draft.points[lastIdx];
  const updatedLast = buildPenPoint(lastPt.id, lastPt.anchor, handleOut);
  const nextPoints = draft.points.map((pt, idx) => (idx === lastIdx ? updatedLast : pt));

  return {
    ...draft,
    points: nextPoints,
  };
}

export function commitPenDraftToGlyph(
  glyph: Glyph,
  draft: PenDraft,
  dna: TypefaceDNA,
  options?: { closed?: boolean }
): Glyph {
  if (draft.points.length < 2) {
    return glyph;
  }

  if (draft.mode === 'skeleton') {
    const role: StrokeRole = 'custom';
    const stroke: SkeletonStroke = {
      id: `skel-${Date.now().toString(36)}-${glyph.skeleton.length}`,
      role,
      closed: options?.closed ?? false,
      nodes: draft.points.map((pt) => ({
        id: pt.id,
        position: { ...pt.anchor },
        handleIn: pt.handleIn ? { ...pt.handleIn } : null,
        handleOut: pt.handleOut ? { ...pt.handleOut } : null,
        type: pt.type,
        widthScale: 1,
        distribution: 0.5,
      })),
    };

    const nextSkeleton = [...glyph.skeleton, stroke];
    const expanded = nextSkeleton.flatMap((s) => expandSkeletonStroke(s, dna));
    const normalized = normalizeGlyphContours(expanded);

    return {
      ...glyph,
      editMode: SKELETON_EDIT_MODE,
      skeleton: nextSkeleton,
      contours: normalized,
    };
  }

  const contour: Contour = {
    id: `cnt-${Date.now().toString(36)}-${glyph.contours.length}`,
    closed: options?.closed ?? true,
    points: draft.points.map((pt) => ({
      id: pt.id,
      anchor: { ...pt.anchor },
      handleIn: pt.handleIn ? { ...pt.handleIn } : null,
      handleOut: pt.handleOut ? { ...pt.handleOut } : null,
      type: pt.type,
    })),
  };

  const nextContours = [...glyph.contours, contour];
  const normalized = normalizeGlyphContours(nextContours);

  return {
    ...glyph,
    editMode: 'outline',
    contours: normalized,
  };
}

export function clearGlyphShapes(glyph: Glyph): Glyph {
  return {
    ...glyph,
    editMode: 'outline',
    contours: [],
    skeleton: [],
  };
}
