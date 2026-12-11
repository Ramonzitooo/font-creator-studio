import type { TypefaceDNA } from '../types/dna.ts';
import type { Contour } from '../types/geometry.ts';
import type { Anchor, ComponentInstance, FontProject, Glyph, GlyphCategory } from '../types/glyph.ts';
import type { SkeletonStroke } from '../types/skeleton.ts';
import { computeContoursBounds } from '../math/bezier.ts';
import { applySlantToContour } from '../math/skeleton-looks.ts';
import { computeEffectiveStrokeWidth, expandSkeletonStroke } from '../math/stroke-expand.ts';
import { normalizeGlyphContours } from '../math/winding.ts';
import { extractDnaFromSeedGlyphs, type DnaExtractionReport } from '../import/dna-extractor.ts';
import { createGlyph } from '../model/project.ts';
import { transformContour } from '../model/vector-ops.ts';
import {
  LATIN_DERIVATION_MAP,
  getDiacriticDecomposition,
} from '../rules/derivation.ts';
import {
  computeOpticalHorizontalWidth,
  estimateOpticalSidebearings,
  getOpticalZoneY,
} from '../rules/optical.ts';
import {
  createArchStroke,
  createLineStroke,
  createOpenBowlStroke,
  createOvalStroke,
  createQuadraticLikeArcStroke,
  createSerifStrokes,
} from './primitives.ts';

type GeneratorGroup = 'uppercase' | 'lowercase' | 'numeral' | 'diacritic' | 'punctuation';

const COMBINING_MARKS = [
  'acutecomb',
  'gravecomb',
  'circumflexcomb',
  'tildecomb',
  'cedillacomb',
] as const;

const PUNCTUATION_NAMES = [
  'space',
  '.',
  ',',
  '!',
  '?',
  '-',
  ':',
  ';',
  '/',
  '(',
  ')',
  '&',
  '@',
] as const;

const UPPERCASE_LIST = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const LOWERCASE_LIST = 'abcdefghijklmnopqrstuvwxyz'.split('');
const NUMERAL_LIST = '0123456789'.split('');
const DIACRITIC_CHAR_LIST = 'ÁÀÂÃÉÊÍÓÔÕÚÇáàâãéêíóôõúç'.split('');

const VOWEL_BASES = new Set(['A', 'E', 'I', 'O', 'U', 'a', 'e', 'i', 'o', 'u']);
const CEDILLA_BASES = new Set(['C', 'c']);

/** Lista completa de glifos suportados pelo gerador paramétrico na Etapa 2. */
export const SUPPORTED_GENERATED_GLYPHS: readonly string[] = [
  ...UPPERCASE_LIST,
  ...LOWERCASE_LIST,
  ...NUMERAL_LIST,
  ...COMBINING_MARKS,
  ...DIACRITIC_CHAR_LIST,
  ...PUNCTUATION_NAMES,
];

interface BuilderEnv {
  dna: TypefaceDNA;
  stem: number;
  halfV: number;
  hWidth: number;
  halfH: number;
  capTop: number;
  capTopRound: number;
  capTopPointed: number;
  xTop: number;
  xTopRound: number;
  xTopPointed: number;
  ascTop: number;
  ascTopRound: number;
  baseY: number;
  baseRound: number;
  basePointed: number;
  descBot: number;
  descRound: number;
  wf: number;
  ap: number;
  capW: number;
  wideCapW: number;
  narrowCapW: number;
  lowerW: number;
  numW: number;
  topBarY: (edgeY: number) => number;
  botBarY: (edgeY: number) => number;
  openAngle: number;
}

function createBuilderEnv(dna: TypefaceDNA): BuilderEnv {
  const stem = dna.stroke.stemWidth;
  const halfV = stem * 0.5;
  const hWidth = computeOpticalHorizontalWidth(dna);
  const halfH = hWidth * 0.5;
  const capTop = dna.metrics.capHeight;
  const xTop = dna.metrics.xHeight;
  const wf = dna.proportions.widthFactor;
  const ap = dna.proportions.aperture;

  return {
    dna,
    stem,
    halfV,
    hWidth,
    halfH,
    capTop,
    capTopRound: getOpticalZoneY(dna, 'cap', 'round'),
    capTopPointed: getOpticalZoneY(dna, 'cap', 'pointed'),
    xTop,
    xTopRound: getOpticalZoneY(dna, 'xHeight', 'round'),
    xTopPointed: getOpticalZoneY(dna, 'xHeight', 'pointed'),
    ascTop: dna.metrics.ascender,
    ascTopRound: getOpticalZoneY(dna, 'ascender', 'round'),
    baseY: dna.metrics.baseline,
    baseRound: getOpticalZoneY(dna, 'baseline', 'round'),
    basePointed: getOpticalZoneY(dna, 'baseline', 'pointed'),
    descBot: dna.metrics.descender,
    descRound: getOpticalZoneY(dna, 'descender', 'round'),
    wf,
    ap,
    capW: Math.max(stem * 2.4, Math.round(capTop * 0.72 * wf)),
    wideCapW: Math.max(stem * 3.0, Math.round(capTop * 0.86 * wf)),
    narrowCapW: Math.max(stem * 2.2, Math.round(capTop * 0.63 * wf)),
    lowerW: Math.max(stem * 2.2, Math.round(xTop * 0.9 * wf)),
    numW: Math.max(stem * 2.2, Math.round(capTop * 0.66 * wf)),
    topBarY: (edgeY: number) => edgeY - halfH,
    botBarY: (edgeY: number) => edgeY + halfH,
    openAngle: 26 + ap * 24,
  };
}

/** Calcula o meio-traço efetivo para o topo/base de arcos respeitando o estresse caligráfico. */
function getBowlTopHalf(dna: TypefaceDNA): number {
  return computeEffectiveStrokeWidth({ x: 1, y: 0 }, dna.stroke.stemWidth, dna) * 0.5;
}

function buildDotStroke(id: string, cx: number, cy: number, dna: TypefaceDNA): SkeletonStroke {
  const r = Math.max(8, dna.stroke.stemWidth * 0.56);
  return createLineStroke(
    id,
    'terminal',
    { x: cx, y: cy - r },
    { x: cx, y: cy + r },
    {
      widthOverride: r * 2,
      capStart: 'round',
      capEnd: 'round',
    }
  );
}

function buildUppercaseSkeleton(name: string, env: BuilderEnv): SkeletonStroke[] {
  const {
    dna,
    halfV,
    halfH,
    capTop,
    capTopRound,
    capTopPointed,
    baseY,
    baseRound,
    basePointed,
    capW,
    wideCapW,
    narrowCapW,
    topBarY,
    botBarY,
    openAngle,
  } = env;
  const bowlH = getBowlTopHalf(dna);
  const diagPad = halfV * 0.3;

  switch (name) {
    case 'H': {
      const lx = halfV;
      const rx = capW - halfV;
      const midY = capTop * 0.52;
      return [
        createLineStroke('H-left', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('H-right', 'stem', { x: rx, y: baseY }, { x: rx, y: capTop }),
        createLineStroke('H-bar', 'bar', { x: lx, y: midY }, { x: rx, y: midY }),
        ...createSerifStrokes('H-bl', lx, baseY, dna, 'both', 'bottom'),
        ...createSerifStrokes('H-br', rx, baseY, dna, 'both', 'bottom'),
        ...createSerifStrokes('H-tl', lx, capTop, dna, 'both', 'top'),
        ...createSerifStrokes('H-tr', rx, capTop, dna, 'both', 'top'),
      ];
    }
    case 'I': {
      const cx = halfV + (dna.style.serifStyle !== 'none' ? dna.style.serifSize : 0);
      return [
        createLineStroke('I-stem', 'stem', { x: cx, y: baseY }, { x: cx, y: capTop }),
        ...createSerifStrokes('I-bot', cx, baseY, dna, 'both', 'bottom'),
        ...createSerifStrokes('I-top', cx, capTop, dna, 'both', 'top'),
      ];
    }
    case 'L': {
      const lx = halfV;
      return [
        createLineStroke('L-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('L-bar', 'bar', { x: lx, y: botBarY(baseY) }, { x: narrowCapW, y: botBarY(baseY) }),
        ...createSerifStrokes('L-tl', lx, capTop, dna, 'both', 'top'),
        ...createSerifStrokes('L-bl', lx, baseY, dna, 'left', 'bottom'),
      ];
    }
    case 'E': {
      const lx = halfV;
      const w = narrowCapW;
      return [
        createLineStroke('E-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('E-top', 'bar', { x: lx, y: topBarY(capTop) }, { x: w * 0.94, y: topBarY(capTop) }),
        createLineStroke('E-mid', 'bar', { x: lx, y: capTop * 0.53 }, { x: w * 0.82, y: capTop * 0.53 }),
        createLineStroke('E-bot', 'bar', { x: lx, y: botBarY(baseY) }, { x: w, y: botBarY(baseY) }),
        ...createSerifStrokes('E-tl', lx, capTop, dna, 'left', 'top'),
        ...createSerifStrokes('E-bl', lx, baseY, dna, 'left', 'bottom'),
      ];
    }
    case 'F': {
      const lx = halfV;
      const w = narrowCapW;
      return [
        createLineStroke('F-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('F-top', 'bar', { x: lx, y: topBarY(capTop) }, { x: w, y: topBarY(capTop) }),
        createLineStroke('F-mid', 'bar', { x: lx, y: capTop * 0.5 }, { x: w * 0.82, y: capTop * 0.5 }),
        ...createSerifStrokes('F-tl', lx, capTop, dna, 'left', 'top'),
        ...createSerifStrokes('F-bl', lx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'T': {
      const cx = narrowCapW * 0.5;
      return [
        createLineStroke('T-top', 'bar', { x: 0, y: topBarY(capTop) }, { x: narrowCapW, y: topBarY(capTop) }),
        createLineStroke('T-stem', 'stem', { x: cx, y: baseY }, { x: cx, y: capTop - halfH }),
        ...createSerifStrokes('T-bot', cx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'O': {
      const cx = capW * 0.5;
      const cy = (capTopRound + baseRound) * 0.5;
      const rx = Math.max(20, capW * 0.5 - halfV);
      const ry = Math.max(20, (capTopRound - baseRound) * 0.5 - bowlH);
      return [createOvalStroke('O-bowl', 'bowl', cx, cy, rx, ry, dna)];
    }
    case 'Q': {
      const strokes = buildUppercaseSkeleton('O', env);
      strokes.push(
        createLineStroke(
          'Q-tail',
          'diagonal',
          { x: capW * 0.54, y: capTop * 0.24 },
          { x: capW * 0.94, y: Math.min(baseRound, -capTop * 0.06) }
        )
      );
      return strokes;
    }
    case 'C': {
      const cx = capW * 0.5;
      const cy = (capTopRound + baseRound) * 0.5;
      const rx = Math.max(20, capW * 0.5 - halfV);
      const ry = Math.max(20, (capTopRound - baseRound) * 0.5 - bowlH);
      return [
        createOpenBowlStroke('C-bowl', 'bowl', cx, cy, rx, ry, openAngle, 360 - openAngle, dna),
      ];
    }
    case 'G': {
      const cx = capW * 0.5;
      const cy = (capTopRound + baseRound) * 0.5;
      const rx = Math.max(20, capW * 0.5 - halfV);
      const ry = Math.max(20, (capTopRound - baseRound) * 0.5 - bowlH);
      const spurX = cx + rx;
      const spurTop = capTop * 0.44;
      return [
        createOpenBowlStroke('G-bowl', 'bowl', cx, cy, rx, ry, openAngle, 336, dna),
        createLineStroke('G-spur', 'stem', { x: spurX, y: baseY + capTop * 0.14 }, { x: spurX, y: spurTop }),
        createLineStroke('G-bar', 'bar', { x: cx + halfV * 0.2, y: spurTop - halfH }, { x: spurX + halfV, y: spurTop - halfH }),
      ];
    }
    case 'D': {
      const lx = halfV;
      const cy = capTop * 0.5;
      const ry = Math.max(20, capTop * 0.5 - bowlH);
      const rx = Math.max(20, capW * 0.52);
      return [
        createLineStroke('D-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('D-top', 'bar', { x: lx, y: topBarY(capTop) }, { x: capW * 0.45, y: topBarY(capTop) }),
        createLineStroke('D-bot', 'bar', { x: lx, y: botBarY(baseY) }, { x: capW * 0.45, y: botBarY(baseY) }),
        createOpenBowlStroke('D-bowl', 'bowl', capW * 0.45, cy, rx * 0.85, ry, 90, -90, dna),
        ...createSerifStrokes('D-tl', lx, capTop, dna, 'left', 'top'),
        ...createSerifStrokes('D-bl', lx, baseY, dna, 'left', 'bottom'),
      ];
    }
    case 'B': {
      const lx = halfV;
      const w = narrowCapW;
      const midY = capTop * 0.52;
      const topCy = (capTop + midY) * 0.5;
      const botCy = midY * 0.5;
      const topRy = Math.max(15, (capTop - midY) * 0.5 - bowlH);
      const botRy = Math.max(15, midY * 0.5 - bowlH);
      return [
        createLineStroke('B-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('B-top', 'bar', { x: lx, y: topBarY(capTop) }, { x: w * 0.52, y: topBarY(capTop) }),
        createLineStroke('B-mid', 'bar', { x: lx, y: midY }, { x: w * 0.56, y: midY }),
        createLineStroke('B-bot', 'bar', { x: lx, y: botBarY(baseY) }, { x: w * 0.56, y: botBarY(baseY) }),
        createOpenBowlStroke('B-upper', 'bowl', w * 0.52, topCy, w * 0.36, topRy, 90, -90, dna),
        createOpenBowlStroke('B-lower', 'bowl', w * 0.56, botCy, w * 0.4, botRy, 90, -90, dna),
        ...createSerifStrokes('B-tl', lx, capTop, dna, 'left', 'top'),
        ...createSerifStrokes('B-bl', lx, baseY, dna, 'left', 'bottom'),
      ];
    }
    case 'P': {
      const lx = halfV;
      const w = narrowCapW;
      const midY = capTop * 0.44;
      const cy = (capTop + midY) * 0.5;
      const ry = Math.max(18, (capTop - midY) * 0.5 - bowlH);
      return [
        createLineStroke('P-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('P-top', 'bar', { x: lx, y: topBarY(capTop) }, { x: w * 0.55, y: topBarY(capTop) }),
        createLineStroke('P-mid', 'bar', { x: lx, y: midY + halfH }, { x: w * 0.55, y: midY + halfH }),
        createOpenBowlStroke('P-bowl', 'bowl', w * 0.55, cy, w * 0.38, ry, 90, -90, dna),
        ...createSerifStrokes('P-tl', lx, capTop, dna, 'left', 'top'),
        ...createSerifStrokes('P-bl', lx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'R': {
      const w = narrowCapW;
      const midY = capTop * 0.44;
      const strokes = buildUppercaseSkeleton('P', env);
      strokes.push(
        createLineStroke(
          'R-leg',
          'diagonal',
          { x: w * 0.54, y: midY + halfH },
          { x: w - halfV, y: baseY + diagPad }
        )
      );
      return strokes;
    }
    case 'U': {
      const lx = halfV;
      const rx = capW - halfV;
      const joinY = capTop * 0.36;
      const cx = (lx + rx) * 0.5;
      const rX = (rx - lx) * 0.5;
      const ry = Math.max(20, joinY - (baseRound + bowlH));
      return [
        createLineStroke('U-left', 'stem', { x: lx, y: joinY }, { x: lx, y: capTop }),
        createLineStroke('U-right', 'stem', { x: rx, y: joinY }, { x: rx, y: capTop }),
        createOpenBowlStroke('U-bot', 'bowl', cx, joinY, rX, ry, 180, 360, dna),
        ...createSerifStrokes('U-tl', lx, capTop, dna, 'both', 'top'),
        ...createSerifStrokes('U-tr', rx, capTop, dna, 'both', 'top'),
      ];
    }
    case 'J': {
      const w = narrowCapW * 0.78;
      const rx = w - halfV;
      const joinY = capTop * 0.28;
      const cx = (halfV + rx) * 0.5;
      const rX = Math.max(20, (rx - halfV) * 0.5);
      const ry = Math.max(20, joinY - (baseRound + bowlH));
      return [
        createLineStroke('J-stem', 'stem', { x: rx, y: joinY }, { x: rx, y: capTop }),
        createOpenBowlStroke('J-hook', 'bowl', cx, joinY, rX, ry, 0, -162, dna),
        ...createSerifStrokes('J-top', rx, capTop, dna, 'both', 'top'),
      ];
    }
    case 'A': {
      const midX = capW * 0.5;
      const lx = halfV;
      const rx = capW - halfV;
      const apexY = capTopPointed - diagPad;
      const barY = capTop * 0.34;
      const t = (barY - baseY) / (apexY - baseY);
      const barL = lx + (midX - lx) * t;
      const barR = rx - (rx - midX) * t;
      return [
        createLineStroke('A-left', 'diagonal', { x: lx, y: baseY + diagPad }, { x: midX, y: apexY }),
        createLineStroke('A-right', 'diagonal', { x: rx, y: baseY + diagPad }, { x: midX, y: apexY }),
        createLineStroke('A-bar', 'bar', { x: barL, y: barY }, { x: barR, y: barY }),
      ];
    }
    case 'V': {
      const midX = capW * 0.5;
      const lx = halfV;
      const rx = capW - halfV;
      const botTipY = basePointed + diagPad;
      const topEndY = capTop - diagPad;
      return [
        createLineStroke('V-left', 'diagonal', { x: lx, y: topEndY }, { x: midX, y: botTipY }),
        createLineStroke('V-right', 'diagonal', { x: rx, y: topEndY }, { x: midX, y: botTipY }),
      ];
    }
    case 'W': {
      const w = wideCapW;
      const lx = halfV;
      const rx = w - halfV;
      const q1 = lx + (rx - lx) * 0.25;
      const midX = (lx + rx) * 0.5;
      const q3 = lx + (rx - lx) * 0.75;
      const botTip = basePointed + diagPad;
      const topEnd = capTop - diagPad;
      return [
        createLineStroke('W-s1', 'diagonal', { x: lx, y: topEnd }, { x: q1, y: botTip }),
        createLineStroke('W-s2', 'diagonal', { x: q1, y: botTip }, { x: midX, y: capTop * 0.65 }),
        createLineStroke('W-s3', 'diagonal', { x: midX, y: capTop * 0.65 }, { x: q3, y: botTip }),
        createLineStroke('W-s4', 'diagonal', { x: q3, y: botTip }, { x: rx, y: topEnd }),
      ];
    }
    case 'M': {
      const w = wideCapW;
      const lx = halfV;
      const rx = w - halfV;
      const midX = w * 0.5;
      return [
        createLineStroke('M-left', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('M-right', 'stem', { x: rx, y: baseY }, { x: rx, y: capTop }),
        createLineStroke('M-d1', 'diagonal', { x: lx, y: capTop - diagPad }, { x: midX, y: basePointed + diagPad }),
        createLineStroke('M-d2', 'diagonal', { x: rx, y: capTop - diagPad }, { x: midX, y: basePointed + diagPad }),
        ...createSerifStrokes('M-bl', lx, baseY, dna, 'both', 'bottom'),
        ...createSerifStrokes('M-br', rx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'N': {
      const lx = halfV;
      const rx = capW - halfV;
      return [
        createLineStroke('N-left', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('N-right', 'stem', { x: rx, y: baseY }, { x: rx, y: capTop }),
        createLineStroke('N-diag', 'diagonal', { x: lx, y: capTop - diagPad }, { x: rx, y: basePointed + diagPad }),
        ...createSerifStrokes('N-bl', lx, baseY, dna, 'both', 'bottom'),
        ...createSerifStrokes('N-tr', rx, capTop, dna, 'both', 'top'),
      ];
    }
    case 'K': {
      const lx = halfV;
      const rx = narrowCapW - halfV;
      const midY = capTop * 0.44;
      return [
        createLineStroke('K-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: capTop }),
        createLineStroke('K-arm', 'diagonal', { x: lx + halfV * 0.3, y: midY }, { x: rx, y: capTop - diagPad }),
        createLineStroke('K-leg', 'diagonal', { x: lx + (rx - lx) * 0.25, y: midY + capTop * 0.08 }, { x: rx, y: baseY + diagPad }),
        ...createSerifStrokes('K-tl', lx, capTop, dna, 'both', 'top'),
        ...createSerifStrokes('K-bl', lx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'X': {
      const lx = halfV;
      const rx = capW - halfV;
      return [
        createLineStroke('X-d1', 'diagonal', { x: lx, y: capTop - diagPad }, { x: rx, y: baseY + diagPad }),
        createLineStroke('X-d2', 'diagonal', { x: rx, y: capTop - diagPad }, { x: lx, y: baseY + diagPad }),
      ];
    }
    case 'Y': {
      const midX = capW * 0.5;
      const lx = halfV;
      const rx = capW - halfV;
      const forkY = capTop * 0.44;
      return [
        createLineStroke('Y-stem', 'stem', { x: midX, y: baseY }, { x: midX, y: forkY }),
        createLineStroke('Y-left', 'diagonal', { x: lx, y: capTop - diagPad }, { x: midX, y: forkY }),
        createLineStroke('Y-right', 'diagonal', { x: rx, y: capTop - diagPad }, { x: midX, y: forkY }),
        ...createSerifStrokes('Y-bot', midX, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'Z': {
      const w = narrowCapW;
      return [
        createLineStroke('Z-top', 'bar', { x: 0, y: topBarY(capTop) }, { x: w, y: topBarY(capTop) }),
        createLineStroke('Z-diag', 'diagonal', { x: w - halfV, y: topBarY(capTop) }, { x: halfV, y: botBarY(baseY) }),
        createLineStroke('Z-bot', 'bar', { x: 0, y: botBarY(baseY) }, { x: w, y: botBarY(baseY) }),
      ];
    }
    case 'S': {
      const w = narrowCapW;
      const cx = w * 0.5;
      const midY = capTop * 0.52;
      const topCy = (capTopRound + midY) * 0.5;
      const botCy = (midY + baseRound) * 0.5;
      const topRy = Math.max(16, (capTopRound - midY) * 0.5 - bowlH);
      const botRy = Math.max(16, (midY - baseRound) * 0.5 - bowlH);
      const rxTop = Math.max(20, w * 0.46 - halfV);
      const rxBot = Math.max(20, w * 0.5 - halfV);
      return [
        createOpenBowlStroke('S-top', 'bowl', cx, topCy, rxTop, topRy, 32, 268, dna),
        createLineStroke('S-spine', 'diagonal', { x: cx - halfV * 0.2, y: topCy - topRy }, { x: cx + halfV * 0.2, y: botCy + botRy }),
        createOpenBowlStroke('S-bot', 'bowl', cx, botCy, rxBot, botRy, 92, -150, dna),
      ];
    }
    default:
      return [];
  }
}

function buildLowercaseSkeleton(name: string, env: BuilderEnv): SkeletonStroke[] {
  const {
    dna,
    halfV,
    halfH,
    xTop,
    xTopRound,
    ascTop,
    ascTopRound,
    baseY,
    baseRound,
    basePointed,
    descBot,
    descRound,
    lowerW,
    topBarY,
    botBarY,
    openAngle,
  } = env;
  const bowlH = getBowlTopHalf(dna);
  const diagPad = halfV * 0.26;
  const dotY = Math.min(ascTop - halfV, xTop + Math.max(90, env.stem * 1.4));

  switch (name) {
    case 'n': {
      const lx = halfV;
      const rx = lowerW - halfV;
      return [
        createLineStroke('n-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: xTop }),
        createArchStroke('n-arch', lx, rx, baseY, xTopRound - bowlH, dna),
        ...createSerifStrokes('n-bl', lx, baseY, dna, 'both', 'bottom'),
        ...createSerifStrokes('n-br', rx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'h': {
      const lx = halfV;
      const rx = lowerW - halfV;
      return [
        createLineStroke('h-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: ascTop }),
        createArchStroke('h-arch', lx, rx, baseY, xTopRound - bowlH, dna),
        ...createSerifStrokes('h-tl', lx, ascTop, dna, 'left', 'top'),
        ...createSerifStrokes('h-bl', lx, baseY, dna, 'both', 'bottom'),
        ...createSerifStrokes('h-br', rx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'm': {
      const lx = halfV;
      const archW = Math.round(lowerW * 0.78);
      const midX = lx + archW;
      const rx = midX + archW;
      return [
        createLineStroke('m-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: xTop }),
        createArchStroke('m-arch1', lx, midX, baseY, xTopRound - bowlH, dna),
        createArchStroke('m-arch2', midX, rx, baseY, xTopRound - bowlH, dna),
      ];
    }
    case 'u': {
      const lx = halfV;
      const rx = lowerW - halfV;
      return [
        createArchStroke('u-arch', lx, rx, baseRound + bowlH, xTop, dna, true),
        createLineStroke('u-right', 'stem', { x: rx, y: baseY }, { x: rx, y: xTop }),
      ];
    }
    case 'r': {
      const lx = halfV;
      const rx = lowerW * 0.68;
      const arch = createArchStroke('r-arch', lx, rx, xTop * 0.56, xTopRound - bowlH, dna);
      return [
        createLineStroke('r-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: xTop }),
        {
          ...arch,
          nodes: arch.nodes.slice(0, 2),
        },
        ...createSerifStrokes('r-bl', lx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'i': {
      const cx = halfV + (dna.style.serifStyle !== 'none' ? dna.style.serifSize : 0);
      return [
        createLineStroke('i-stem', 'stem', { x: cx, y: baseY }, { x: cx, y: xTop }),
        buildDotStroke('i-dot', cx, dotY, dna),
        ...createSerifStrokes('i-bl', cx, baseY, dna, 'both', 'bottom'),
        ...createSerifStrokes('i-tl', cx, xTop, dna, 'left', 'top'),
      ];
    }
    case 'dotlessi': {
      const cx = halfV + (dna.style.serifStyle !== 'none' ? dna.style.serifSize : 0);
      return [
        createLineStroke('dotlessi-stem', 'stem', { x: cx, y: baseY }, { x: cx, y: xTop }),
        ...createSerifStrokes('dotlessi-bl', cx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case 'l': {
      const cx = halfV + (dna.style.serifStyle !== 'none' ? dna.style.serifSize : 0);
      return [
        createLineStroke('l-stem', 'stem', { x: cx, y: baseY }, { x: cx, y: ascTop }),
        ...createSerifStrokes('l-bl', cx, baseY, dna, 'both', 'bottom'),
        ...createSerifStrokes('l-tl', cx, ascTop, dna, 'left', 'top'),
      ];
    }
    case 'j': {
      const cx = lowerW * 0.44;
      const hookTop = xTop * 0.08;
      return [
        createLineStroke('j-stem', 'stem', { x: cx, y: hookTop }, { x: cx, y: xTop }),
        createOpenBowlStroke('j-hook', 'bowl', cx - lowerW * 0.2, hookTop, lowerW * 0.2, Math.max(20, hookTop - (descRound + bowlH)), 0, -142, dna),
        buildDotStroke('j-dot', cx, dotY, dna),
      ];
    }
    case 't': {
      const cx = lowerW * 0.34;
      const topT = Math.round(ascTop * 0.88);
      const joinY = xTop * 0.28;
      const rx = lowerW * 0.28;
      return [
        createLineStroke('t-stem', 'stem', { x: cx, y: joinY }, { x: cx, y: topT }),
        createOpenBowlStroke('t-foot', 'bowl', cx + rx, joinY, rx, Math.max(18, joinY - (baseRound + bowlH)), 180, 298, dna),
        createLineStroke('t-bar', 'bar', { x: 0, y: topBarY(xTop) }, { x: lowerW * 0.68, y: topBarY(xTop) }),
      ];
    }
    case 'f': {
      const cx = lowerW * 0.34;
      const turnY = ascTop * 0.74;
      const rx = lowerW * 0.28;
      return [
        createLineStroke('f-stem', 'stem', { x: cx, y: baseY }, { x: cx, y: turnY }),
        createOpenBowlStroke('f-hook', 'bowl', cx + rx, turnY, rx, Math.max(18, ascTopRound - bowlH - turnY), 180, 46, dna),
        createLineStroke('f-bar', 'bar', { x: 0, y: topBarY(xTop) }, { x: lowerW * 0.66, y: topBarY(xTop) }),
      ];
    }
    case 'o': {
      const cx = lowerW * 0.5;
      const cy = (xTopRound + baseRound) * 0.5;
      const rx = Math.max(20, lowerW * 0.5 - halfV);
      const ry = Math.max(20, (xTopRound - baseRound) * 0.5 - bowlH);
      return [createOvalStroke('o-bowl', 'bowl', cx, cy, rx, ry, dna)];
    }
    case 'c': {
      const cx = lowerW * 0.5;
      const cy = (xTopRound + baseRound) * 0.5;
      const rx = Math.max(20, lowerW * 0.5 - halfV);
      const ry = Math.max(20, (xTopRound - baseRound) * 0.5 - bowlH);
      return [
        createOpenBowlStroke('c-bowl', 'bowl', cx, cy, rx, ry, openAngle, 360 - openAngle, dna),
      ];
    }
    case 'e': {
      const cx = lowerW * 0.5;
      const cy = (xTopRound + baseRound) * 0.5;
      const rx = Math.max(20, lowerW * 0.5 - halfV);
      const ry = Math.max(20, (xTopRound - baseRound) * 0.5 - bowlH);
      const barY = cy + xTop * 0.02;
      return [
        createOpenBowlStroke('e-bowl', 'bowl', cx, cy, rx, ry, -10, 360 - openAngle * 0.95, dna),
        createLineStroke('e-bar', 'bar', { x: cx - rx, y: barY }, { x: cx + rx * 0.96, y: barY }),
      ];
    }
    case 'a': {
      const rx = lowerW - halfV;
      const arch = createArchStroke('a-arch', lowerW * 0.14, rx, baseY, xTopRound - bowlH, dna);
      const bowlBot = baseRound + bowlH;
      const bowlTop = xTop * 0.56;
      const bowlCy = (bowlTop + bowlBot) * 0.5;
      const bowlRy = Math.max(16, (bowlTop - bowlBot) * 0.5);
      const bowlCx = lowerW * 0.46;
      const bowlRx = Math.max(20, lowerW * 0.46 - halfV);
      return [
        arch,
        createOpenBowlStroke('a-bowl', 'bowl', bowlCx, bowlCy, bowlRx, bowlRy, 18, 325, dna),
      ];
    }
    case 'b': {
      const lx = halfV;
      const bowlCx = lowerW * 0.52;
      const cy = (xTopRound + baseRound) * 0.5;
      const rx = Math.max(20, lowerW * 0.48 - halfV);
      const ry = Math.max(20, (xTopRound - baseRound) * 0.5 - bowlH);
      return [
        createLineStroke('b-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: ascTop }),
        createOvalStroke('b-bowl', 'bowl', bowlCx, cy, rx, ry, dna),
      ];
    }
    case 'd': {
      const rx = lowerW - halfV;
      const bowlCx = lowerW * 0.48;
      const cy = (xTopRound + baseRound) * 0.5;
      const rX = Math.max(20, lowerW * 0.48 - halfV);
      const ry = Math.max(20, (xTopRound - baseRound) * 0.5 - bowlH);
      return [
        createLineStroke('d-stem', 'stem', { x: rx, y: baseY }, { x: rx, y: ascTop }),
        createOvalStroke('d-bowl', 'bowl', bowlCx, cy, rX, ry, dna),
      ];
    }
    case 'p': {
      const lx = halfV;
      const bowlCx = lowerW * 0.52;
      const cy = (xTopRound + baseRound) * 0.5;
      const rx = Math.max(20, lowerW * 0.48 - halfV);
      const ry = Math.max(20, (xTopRound - baseRound) * 0.5 - bowlH);
      return [
        createLineStroke('p-stem', 'stem', { x: lx, y: descBot }, { x: lx, y: xTop }),
        createOvalStroke('p-bowl', 'bowl', bowlCx, cy, rx, ry, dna),
      ];
    }
    case 'q': {
      const rx = lowerW - halfV;
      const bowlCx = lowerW * 0.48;
      const cy = (xTopRound + baseRound) * 0.5;
      const rX = Math.max(20, lowerW * 0.48 - halfV);
      const ry = Math.max(20, (xTopRound - baseRound) * 0.5 - bowlH);
      return [
        createLineStroke('q-stem', 'stem', { x: rx, y: descBot }, { x: rx, y: xTop }),
        createOvalStroke('q-bowl', 'bowl', bowlCx, cy, rX, ry, dna),
      ];
    }
    case 'g': {
      const rx = lowerW - halfV;
      const bowlCx = lowerW * 0.48;
      const cy = (xTopRound + baseRound) * 0.5;
      const rX = Math.max(20, lowerW * 0.48 - halfV);
      const ry = Math.max(20, (xTopRound - baseRound) * 0.5 - bowlH);
      const hookJoinY = baseY;
      return [
        createOvalStroke('g-bowl', 'bowl', bowlCx, cy, rX, ry, dna),
        createLineStroke('g-stem', 'stem', { x: rx, y: hookJoinY }, { x: rx, y: xTop }),
        createOpenBowlStroke(
          'g-tail',
          'bowl',
          bowlCx,
          hookJoinY,
          rX,
          Math.max(20, hookJoinY - (descRound + bowlH)),
          0,
          -148,
          dna
        ),
      ];
    }
    case 'k': {
      const lx = halfV;
      const rx = lowerW * 0.86 - halfV;
      const midY = xTop * 0.48;
      return [
        createLineStroke('k-stem', 'stem', { x: lx, y: baseY }, { x: lx, y: ascTop }),
        createLineStroke('k-arm', 'diagonal', { x: lx + halfV * 0.3, y: midY }, { x: rx, y: xTop - diagPad }),
        createLineStroke('k-leg', 'diagonal', { x: lx + (rx - lx) * 0.25, y: midY + xTop * 0.08 }, { x: rx, y: baseY + diagPad }),
      ];
    }
    case 's': {
      const w = lowerW * 0.88;
      const cx = w * 0.5;
      const midY = xTop * 0.52;
      const topCy = (xTopRound + midY) * 0.5;
      const botCy = (midY + baseRound) * 0.5;
      const topRy = Math.max(14, (xTopRound - midY) * 0.5 - bowlH);
      const botRy = Math.max(14, (midY - baseRound) * 0.5 - bowlH);
      return [
        createOpenBowlStroke('s-top', 'bowl', cx, topCy, w * 0.44 - halfV, topRy, 34, 268, dna),
        createLineStroke('s-spine', 'diagonal', { x: cx - halfV * 0.2, y: topCy - topRy }, { x: cx + halfV * 0.2, y: botCy + botRy }),
        createOpenBowlStroke('s-bot', 'bowl', cx, botCy, w * 0.48 - halfV, botRy, 92, -148, dna),
      ];
    }
    case 'v': {
      const midX = lowerW * 0.5;
      return [
        createLineStroke('v-left', 'diagonal', { x: halfV, y: xTop - diagPad }, { x: midX, y: basePointed + diagPad }),
        createLineStroke('v-right', 'diagonal', { x: lowerW - halfV, y: xTop - diagPad }, { x: midX, y: basePointed + diagPad }),
      ];
    }
    case 'w': {
      const w = lowerW * 1.32;
      const lx = halfV;
      const rx = w - halfV;
      const q1 = lx + (rx - lx) * 0.25;
      const midX = (lx + rx) * 0.5;
      const q3 = lx + (rx - lx) * 0.75;
      return [
        createLineStroke('w-s1', 'diagonal', { x: lx, y: xTop - diagPad }, { x: q1, y: basePointed + diagPad }),
        createLineStroke('w-s2', 'diagonal', { x: q1, y: basePointed + diagPad }, { x: midX, y: xTop * 0.65 }),
        createLineStroke('w-s3', 'diagonal', { x: midX, y: xTop * 0.65 }, { x: q3, y: basePointed + diagPad }),
        createLineStroke('w-s4', 'diagonal', { x: q3, y: basePointed + diagPad }, { x: rx, y: xTop - diagPad }),
      ];
    }
    case 'x': {
      const lx = halfV;
      const rx = lowerW - halfV;
      return [
        createLineStroke('x-d1', 'diagonal', { x: lx, y: xTop - diagPad }, { x: rx, y: baseY + diagPad }),
        createLineStroke('x-d2', 'diagonal', { x: rx, y: xTop - diagPad }, { x: lx, y: baseY + diagPad }),
      ];
    }
    case 'y': {
      const lx = halfV;
      const rx = lowerW - halfV;
      const midX = lowerW * 0.5;
      return [
        createLineStroke('y-left', 'diagonal', { x: lx, y: xTop - diagPad }, { x: midX, y: baseY + diagPad }),
        createLineStroke('y-right', 'diagonal', { x: rx, y: xTop - diagPad }, { x: lx + halfV, y: descBot + diagPad }),
      ];
    }
    case 'z': {
      const w = lowerW * 0.88;
      return [
        createLineStroke('z-top', 'bar', { x: 0, y: topBarY(xTop) }, { x: w, y: topBarY(xTop) }),
        createLineStroke('z-diag', 'diagonal', { x: w - halfV, y: topBarY(xTop) }, { x: halfV, y: botBarY(baseY) }),
        createLineStroke('z-bot', 'bar', { x: 0, y: botBarY(baseY) }, { x: w, y: botBarY(baseY) }),
      ];
    }
    default:
      return [];
  }
}

function buildNumeralSkeleton(name: string, env: BuilderEnv): SkeletonStroke[] {
  const { dna, halfV, halfH, capTop, capTopRound, baseY, baseRound, numW, topBarY, botBarY } = env;
  const bowlH = getBowlTopHalf(dna);
  const cx = numW * 0.5;
  const rx = Math.max(20, numW * 0.5 - halfV);

  switch (name) {
    case '0': {
      const cy = (capTopRound + baseRound) * 0.5;
      const ry = Math.max(20, (capTopRound - baseRound) * 0.5 - bowlH);
      return [createOvalStroke('0-bowl', 'bowl', cx, cy, rx, ry, dna)];
    }
    case '1': {
      const sx = numW * 0.58;
      return [
        createLineStroke('1-stem', 'stem', { x: sx, y: baseY }, { x: sx, y: capTop }),
        createLineStroke('1-flag', 'diagonal', { x: sx, y: capTop - halfH }, { x: sx - numW * 0.36, y: capTop * 0.72 }),
        ...createSerifStrokes('1-bot', sx, baseY, dna, 'both', 'bottom'),
      ];
    }
    case '2': {
      const topCy = capTop * 0.72;
      const topRy = Math.max(18, capTopRound - bowlH - topCy);
      return [
        createOpenBowlStroke('2-arch', 'bowl', cx, topCy, rx, topRy, 165, -18, dna),
        createLineStroke('2-diag', 'diagonal', { x: cx + rx * 0.94, y: topCy - topRy * 0.3 }, { x: halfV, y: botBarY(baseY) }),
        createLineStroke('2-bot', 'bar', { x: 0, y: botBarY(baseY) }, { x: numW, y: botBarY(baseY) }),
      ];
    }
    case '3': {
      const midY = capTop * 0.53;
      const topCy = (capTopRound + midY) * 0.5;
      const botCy = (midY + baseRound) * 0.5;
      const topRy = Math.max(16, (capTopRound - midY) * 0.5 - bowlH);
      const botRy = Math.max(16, (midY - baseRound) * 0.5 - bowlH);
      return [
        createOpenBowlStroke('3-top', 'bowl', cx, topCy, rx * 0.9, topRy, 148, -90, dna),
        createOpenBowlStroke('3-bot', 'bowl', cx, botCy, rx, botRy, 90, -148, dna),
      ];
    }
    case '4': {
      const sx = numW * 0.74;
      const barY = capTop * 0.3;
      return [
        createLineStroke('4-stem', 'stem', { x: sx, y: baseY }, { x: sx, y: capTop }),
        createLineStroke('4-diag', 'diagonal', { x: sx, y: capTop - halfV * 0.3 }, { x: halfV, y: barY }),
        createLineStroke('4-bar', 'bar', { x: halfV, y: barY }, { x: numW, y: barY }),
      ];
    }
    case '5': {
      const midY = capTop * 0.58;
      const botCy = (midY + baseRound) * 0.5;
      const botRy = Math.max(18, (midY - baseRound) * 0.5 - bowlH);
      return [
        createLineStroke('5-top', 'bar', { x: halfV, y: topBarY(capTop) }, { x: numW * 0.92, y: topBarY(capTop) }),
        createLineStroke('5-stem', 'stem', { x: halfV, y: midY }, { x: halfV, y: topBarY(capTop) }),
        createOpenBowlStroke('5-bowl', 'bowl', cx, botCy, rx, botRy, 128, -145, dna),
      ];
    }
    case '6': {
      const midY = capTop * 0.56;
      const botCy = (midY + baseRound) * 0.5;
      const botRy = Math.max(18, (midY - baseRound) * 0.5 - bowlH);
      return [
        createOpenBowlStroke('6-spine', 'bowl', cx, capTop * 0.5, rx, Math.max(24, (capTopRound - baseRound) * 0.5 - bowlH), 58, 220, dna),
        createOvalStroke('6-bowl', 'bowl', cx, botCy, rx, botRy, dna),
      ];
    }
    case '7': {
      return [
        createLineStroke('7-top', 'bar', { x: 0, y: topBarY(capTop) }, { x: numW, y: topBarY(capTop) }),
        createLineStroke('7-diag', 'diagonal', { x: numW - halfV, y: topBarY(capTop) }, { x: numW * 0.3, y: baseY + halfV * 0.25 }),
      ];
    }
    case '8': {
      const midY = capTop * 0.53;
      const topCy = (capTopRound + midY) * 0.5;
      const botCy = (midY + baseRound) * 0.5;
      const topRy = Math.max(16, (capTopRound - midY) * 0.5 - bowlH);
      const botRy = Math.max(16, (midY - baseRound) * 0.5 - bowlH);
      return [
        createOvalStroke('8-top', 'bowl', cx, topCy, rx * 0.9, topRy, dna),
        createOvalStroke('8-bot', 'bowl', cx, botCy, rx, botRy, dna),
      ];
    }
    case '9': {
      const midY = capTop * 0.44;
      const topCy = (capTopRound + midY) * 0.5;
      const topRy = Math.max(18, (capTopRound - midY) * 0.5 - bowlH);
      return [
        createOvalStroke('9-bowl', 'bowl', cx, topCy, rx, topRy, dna),
        createOpenBowlStroke('9-tail', 'bowl', cx, capTop * 0.5, rx, Math.max(24, (capTopRound - baseRound) * 0.5 - bowlH), 38, -124, dna),
      ];
    }
    default:
      return [];
  }
}

function buildCombiningMarkGlyph(name: string, env: BuilderEnv): Glyph {
  const { dna, stem } = env;
  const markScale = Math.min(1.5, Math.max(0.6, dna.diacritics?.markScale ?? 1.0));
  const markW = Math.max(8, Math.round(stem * 0.72 * markScale));
  const spanX = Math.max(48, Math.round(stem * 1.4)) * markScale;
  const spanY = Math.max(60, Math.round(env.xTop * 0.22)) * markScale;
  const baseLift = 12 * markScale;
  let skeleton: SkeletonStroke[] = [];
  let anchors: Anchor[] = [{ name: '_top', x: 0, y: 0 }];

  switch (name) {
    case 'acutecomb':
      skeleton = [
        createLineStroke('acute', 'diacritic', { x: -spanX * 0.38, y: baseLift }, { x: spanX * 0.48, y: spanY + baseLift }, { widthOverride: markW }),
      ];
      break;
    case 'gravecomb':
      skeleton = [
        createLineStroke('grave', 'diacritic', { x: spanX * 0.38, y: baseLift }, { x: -spanX * 0.48, y: spanY + baseLift }, { widthOverride: markW }),
      ];
      break;
    case 'circumflexcomb':
      skeleton = [
        createLineStroke('circ-l', 'diacritic', { x: -spanX * 0.75, y: baseLift }, { x: 0, y: spanY + baseLift }, { widthOverride: markW }),
        createLineStroke('circ-r', 'diacritic', { x: spanX * 0.75, y: baseLift }, { x: 0, y: spanY + baseLift }, { widthOverride: markW }),
      ];
      break;
    case 'tildecomb':
      skeleton = [
        {
          id: 'tilde',
          role: 'diacritic',
          closed: false,
          widthOverride: Math.round(markW * 0.85),
          nodes: [
            {
              id: 't0',
              position: { x: -spanX * 0.85, y: 24 * markScale },
              handleIn: null,
              handleOut: { x: -spanX * 0.35, y: spanY * 0.9 },
              type: 'corner',
            },
            {
              id: 't1',
              position: { x: spanX * 0.85, y: 56 * markScale },
              handleIn: { x: spanX * 0.35, y: -12 * markScale },
              handleOut: null,
              type: 'corner',
            },
          ],
        },
      ];
      break;
    case 'cedillacomb':
      anchors = [{ name: '_bottom', x: 0, y: 0 }];
      skeleton = [
        createLineStroke('ced-stem', 'diacritic', { x: 0, y: 0 }, { x: 0, y: -spanY * 0.5 }, { widthOverride: Math.round(markW * 0.7) }),
        createOpenBowlStroke('ced-hook', 'diacritic', 0, -spanY * 0.75, spanX * 0.38, spanY * 0.35, 90, -140, dna, {
          widthOverride: Math.round(markW * 0.75),
        }),
      ];
      break;
  }

  const expanded = skeleton.flatMap((s) => expandSkeletonStroke(s, dna));
  return createGlyph({
    name,
    unicode: null,
    character: null,
    category: 'diacritic',
    editMode: 'parametric',
    skeleton,
    contours: normalizeGlyphContours(expanded),
    anchors,
    metrics: {
      advanceWidth: 0,
      leftSidebearing: 0,
      rightSidebearing: 0,
    },
  });
}

function buildPunctuationSkeleton(name: string, env: BuilderEnv): {
  skeleton: SkeletonStroke[];
  advanceOverride?: number;
} {
  const { dna, halfV, capTop, xTop, baseY, descBot } = env;
  const dotR = Math.max(12, Math.round(env.stem * 0.56));
  const thinW = Math.round(env.stem * 0.82);

  switch (name) {
    case 'space':
      return {
        skeleton: [],
        advanceOverride: Math.round(env.capW * 0.56),
      };
    case '.':
      return {
        skeleton: [buildDotStroke('period-dot', dotR, dotR, dna)],
      };
    case ',':
      return {
        skeleton: [
          buildDotStroke('comma-dot', dotR, dotR, dna),
          createLineStroke('comma-tail', 'diacritic', { x: dotR * 1.1, y: dotR }, { x: dotR * 0.3, y: -dotR * 1.4 }, { widthOverride: Math.round(dotR * 0.9) }),
        ],
      };
    case ':':
      return {
        skeleton: [
          buildDotStroke('colon-bot', dotR, dotR, dna),
          buildDotStroke('colon-top', dotR, xTop - dotR, dna),
        ],
      };
    case ';':
      return {
        skeleton: [
          buildDotStroke('semi-top', dotR, xTop - dotR, dna),
          buildDotStroke('semi-bot', dotR, dotR, dna),
          createLineStroke('semi-tail', 'diacritic', { x: dotR * 1.1, y: dotR }, { x: dotR * 0.3, y: -dotR * 1.4 }, { widthOverride: Math.round(dotR * 0.9) }),
        ],
      };
    case '!': {
      const cx = dotR;
      return {
        skeleton: [
          buildDotStroke('excl-dot', cx, dotR, dna),
          createLineStroke('excl-stem', 'stem', { x: cx, y: dotR * 3.1 }, { x: cx, y: capTop }),
        ],
      };
    }
    case '?': {
      const w = env.narrowCapW * 0.85;
      const cx = w * 0.5;
      const topCy = capTop * 0.74;
      return {
        skeleton: [
          createOpenBowlStroke('qmark-hook', 'bowl', cx, topCy, w * 0.42, capTop * 0.22, 165, -90, dna),
          createLineStroke('qmark-stem', 'stem', { x: cx, y: dotR * 3.1 }, { x: cx, y: topCy - capTop * 0.22 }),
          buildDotStroke('qmark-dot', cx, dotR, dna),
        ],
      };
    }
    case '-':
      return {
        skeleton: [
          createLineStroke('hyphen', 'bar', { x: 0, y: xTop * 0.52 }, { x: env.lowerW * 0.65, y: xTop * 0.52 }),
        ],
      };
    case '/':
      return {
        skeleton: [
          createLineStroke('slash', 'diagonal', { x: halfV, y: descBot * 0.5 }, { x: env.lowerW * 0.72, y: capTop }),
        ],
      };
    case '(':
      return {
        skeleton: [
          createOpenBowlStroke('paren-l', 'bowl', env.lowerW * 0.52, (capTop + descBot * 0.5) * 0.5, env.lowerW * 0.38, (capTop - descBot * 0.5) * 0.5, 118, 242, dna, {
            widthOverride: thinW,
          }),
        ],
      };
    case ')':
      return {
        skeleton: [
          createOpenBowlStroke('paren-r', 'bowl', 0, (capTop + descBot * 0.5) * 0.5, env.lowerW * 0.38, (capTop - descBot * 0.5) * 0.5, 62, -62, dna, {
            widthOverride: thinW,
          }),
        ],
      };
    case '&': {
      const w = env.capW * 0.95;
      const cx = w * 0.46;
      return {
        skeleton: [
          createOpenBowlStroke('amp-top', 'bowl', cx, capTop * 0.76, w * 0.22, capTop * 0.2, 15, 295, dna, { widthOverride: thinW }),
          createOpenBowlStroke('amp-bot', 'bowl', cx, capTop * 0.28, w * 0.36, capTop * 0.24, 120, 340, dna, { widthOverride: thinW }),
          createLineStroke('amp-diag', 'diagonal', { x: cx - w * 0.14, y: capTop * 0.62 }, { x: w - halfV, y: baseY + halfV * 0.25 }, { widthOverride: thinW }),
        ],
      };
    }
    case '@': {
      const w = env.capW * 1.1;
      const cx = w * 0.5;
      const cy = capTop * 0.45;
      return {
        skeleton: [
          createOpenBowlStroke('at-outer', 'bowl', cx, cy, w * 0.46, capTop * 0.44, 0, 290, dna, { widthOverride: Math.round(env.stem * 0.75) }),
          createOvalStroke('at-inner', 'bowl', cx, cy, w * 0.22, capTop * 0.22, dna, Math.round(env.stem * 0.75)),
        ],
      };
    }
    default:
      return { skeleton: [] };
  }
}

function finalizeGlyph(
  name: string,
  category: GlyphCategory,
  skeleton: SkeletonStroke[],
  dna: TypefaceDNA,
  options: { isSeed?: boolean; derivedFrom?: string[]; advanceOverride?: number } = {}
): Glyph {
  const rule = LATIN_DERIVATION_MAP[name];
  const sidebearings = estimateOpticalSidebearings(
    dna,
    rule?.leftEdge ?? 'flat',
    rule?.rightEdge ?? 'flat'
  );

  if (skeleton.length === 0) {
    return createGlyph({
      name,
      category,
      editMode: 'parametric',
      isSeed: options.isSeed ?? false,
      derivedFrom: options.derivedFrom ?? rule?.primarySeeds ?? [],
      skeleton: [],
      contours: [],
      metrics: {
        leftSidebearing: 0,
        rightSidebearing: 0,
        advanceWidth: options.advanceOverride ?? Math.round(dna.metrics.capHeight * 0.36),
      },
    });
  }

  const expanded = skeleton.flatMap((stroke) => expandSkeletonStroke(stroke, dna));
  const normalized = normalizeGlyphContours(expanded);
  const italicAngle = dna.style.italicAngle ?? 0;
  const isSlanted = Math.abs(italicAngle) > 0.05;
  const pivotY = dna.metrics.xHeight * 0.5;
  const unslantedBounds = computeContoursBounds(normalized);
  const slanted = isSlanted
    ? normalized.map((c) => applySlantToContour(c, italicAngle, pivotY))
    : normalized;
  const rawBounds = computeContoursBounds(slanted);

  let contours = slanted;
  let finalAdvance = options.advanceOverride ?? 600;
  let shiftedBounds = rawBounds;
  let appliedShiftX = 0;

  if (rawBounds) {
    const shiftX = sidebearings.left - rawBounds.minX;
    if (Math.abs(shiftX) > 1e-4) {
      appliedShiftX = shiftX;
      contours = slanted.map((c) =>
        transformContour(c, { a: 1, b: 0, c: 0, d: 1, tx: shiftX, ty: 0 })
      );
      shiftedBounds = computeContoursBounds(contours);
    }
    if (shiftedBounds) {
      finalAdvance = Math.max(
        1,
        Math.round(shiftedBounds.maxX + sidebearings.right)
      );
    }
  }

  const anchors: Anchor[] = [];
  if (shiftedBounds) {
    const slantRad = (italicAngle * Math.PI) / 180;
    const baseCenterX = unslantedBounds
      ? (unslantedBounds.minX + unslantedBounds.maxX) * 0.5 + appliedShiftX
      : (shiftedBounds.minX + shiftedBounds.maxX) * 0.5;

    if (VOWEL_BASES.has(name) || name === 'dotlessi') {
      const topAnchorY = Math.round(shiftedBounds.maxY + Math.max(36, dna.stroke.stemWidth * 0.5));
      const slantOffsetX = isSlanted ? (topAnchorY - pivotY) * Math.tan(slantRad) : 0;
      anchors.push({
        name: 'top',
        x: Math.round(baseCenterX + slantOffsetX),
        y: topAnchorY,
      });
    }
    if (CEDILLA_BASES.has(name)) {
      const botAnchorY = Math.round(shiftedBounds.minY);
      const slantOffsetX = isSlanted ? (botAnchorY - pivotY) * Math.tan(slantRad) : 0;
      anchors.push({
        name: 'bottom',
        x: Math.round(baseCenterX + slantOffsetX),
        y: botAnchorY,
      });
    }
  }

  return createGlyph({
    name,
    category,
    editMode: 'parametric',
    isSeed: options.isSeed ?? false,
    derivedFrom: options.derivedFrom ?? rule?.primarySeeds ?? [],
    skeleton,
    contours,
    anchors,
    metrics: {
      leftSidebearing: sidebearings.left,
      rightSidebearing: sidebearings.right,
      advanceWidth: finalAdvance,
    },
  });
}

function buildCompositeDiacriticGlyph(
  glyphName: string,
  dna: TypefaceDNA,
  glyphSourceMap: Record<string, Glyph>
): Glyph {
  const decomp = getDiacriticDecomposition(glyphName);
  if (!decomp) {
    throw new Error(`Glifo "${glyphName}" não possui decomposição diacrítica registrada.`);
  }

  // Em português ('í'), remove-se o pingo do 'i' para o agudo ocupar seu lugar
  const effectiveBaseName = decomp.base === 'i' ? 'dotlessi' : decomp.base;
  const baseGlyph =
    glyphSourceMap[effectiveBaseName] ??
    generateGlyph(effectiveBaseName, dna);
  const markGlyph =
    glyphSourceMap[decomp.mark] ??
    generateGlyph(decomp.mark, dna);

  const baseBounds = computeContoursBounds(baseGlyph.contours);
  const defaultBaseAnchor: Anchor =
    decomp.baseAnchor === 'top'
      ? {
          name: 'top',
          x: baseBounds ? Math.round((baseBounds.minX + baseBounds.maxX) * 0.5) : 250,
          y: baseBounds ? Math.round(baseBounds.maxY + Math.max(36, dna.stroke.stemWidth * 0.5)) : dna.metrics.xHeight + 45,
        }
      : {
          name: 'bottom',
          x: baseBounds ? Math.round((baseBounds.minX + baseBounds.maxX) * 0.5) : 250,
          y: baseBounds ? Math.round(baseBounds.minY) : dna.metrics.baseline,
        };

  const baseAnchor =
    baseGlyph.anchors.find((a) => a.name === decomp.baseAnchor) ?? defaultBaseAnchor;
  const markAnchor =
    markGlyph.anchors.find((a) => a.name === decomp.markAnchor) ?? {
      name: decomp.markAnchor,
      x: 0,
      y: 0,
    };

  const markGap = dna.diacritics?.markGap ?? 0;
  const italicAngle = dna.style.italicAngle ?? 0;
  const isSlanted = Math.abs(italicAngle) > 0.05;
  const slantTan = isSlanted ? Math.tan((italicAngle * Math.PI) / 180) : 0;
  const gapDeltaY =
    decomp.baseAnchor === 'top' ? markGap : decomp.baseAnchor === 'bottom' ? -markGap : 0;
  const gapDeltaX = isSlanted ? Math.round(gapDeltaY * slantTan) : 0;

  const markOffset = {
    x: baseAnchor.x - markAnchor.x + gapDeltaX,
    y: baseAnchor.y - markAnchor.y + gapDeltaY,
  };

  const slantedMarkContours: Contour[] = isSlanted
    ? markGlyph.contours.map((c) => applySlantToContour(c, italicAngle, markAnchor.y))
    : markGlyph.contours;

  const transformedMarkContours: Contour[] = slantedMarkContours.map((c) =>
    transformContour(c, { a: 1, b: 0, c: 0, d: 1, tx: markOffset.x, ty: markOffset.y })
  );

  const combinedContours = normalizeGlyphContours([
    ...baseGlyph.contours,
    ...transformedMarkContours,
  ]);

  const components: ComponentInstance[] = [
    {
      id: `${glyphName}-comp-base`,
      refGlyphName: decomp.base,
      offset: { x: 0, y: 0 },
    },
    {
      id: `${glyphName}-comp-mark`,
      refGlyphName: decomp.mark,
      offset: markOffset,
      anchorAttach: {
        baseAnchor: decomp.baseAnchor,
        markAnchor: decomp.markAnchor,
      },
    },
  ];

  const rule = LATIN_DERIVATION_MAP[glyphName];
  return createGlyph({
    name: glyphName,
    category: 'diacritic',
    editMode: 'parametric',
    isSeed: false,
    derivedFrom: rule?.primarySeeds ?? [decomp.base],
    skeleton: [...baseGlyph.skeleton],
    contours: combinedContours,
    components,
    anchors: [...baseGlyph.anchors],
    metrics: { ...baseGlyph.metrics },
  });
}

/**
 * Gera um glifo paramétrico completo (esqueleto + contorno expandido + âncoras + métricas)
 * a partir do `TypefaceDNA` do projeto.
 */
export function generateGlyph(
  glyphName: string,
  dna: TypefaceDNA,
  options: { isSeed?: boolean; derivedFrom?: string[] } = {}
): Glyph {
  const env = createBuilderEnv(dna);

  if ((COMBINING_MARKS as readonly string[]).includes(glyphName)) {
    return buildCombiningMarkGlyph(glyphName, env);
  }

  if (getDiacriticDecomposition(glyphName)) {
    return buildCompositeDiacriticGlyph(glyphName, dna, {});
  }

  if (glyphName === 'dotlessi') {
    return finalizeGlyph('dotlessi', 'lowercase', buildLowercaseSkeleton('dotlessi', env), dna, options);
  }

  if (UPPERCASE_LIST.includes(glyphName)) {
    return finalizeGlyph(
      glyphName,
      'uppercase',
      buildUppercaseSkeleton(glyphName, env),
      dna,
      options
    );
  }

  if (LOWERCASE_LIST.includes(glyphName)) {
    return finalizeGlyph(
      glyphName,
      'lowercase',
      buildLowercaseSkeleton(glyphName, env),
      dna,
      options
    );
  }

  if (NUMERAL_LIST.includes(glyphName)) {
    return finalizeGlyph(
      glyphName,
      'numeral',
      buildNumeralSkeleton(glyphName, env),
      dna,
      options
    );
  }

  if ((PUNCTUATION_NAMES as readonly string[]).includes(glyphName)) {
    const { skeleton, advanceOverride } = buildPunctuationSkeleton(glyphName, env);
    return finalizeGlyph(glyphName, 'punctuation', skeleton, dna, {
      ...options,
      advanceOverride,
    });
  }

  // Fallback seguro usando arco parabólico se receber um glifo customizado desconhecido
  const fallback = [
    createQuadraticLikeArcStroke(
      `${glyphName}-fallback`,
      'custom',
      { x: env.halfV, y: env.baseY },
      { x: env.capW * 0.5, y: env.capTop },
      { x: env.capW - env.halfV, y: env.baseY }
    ),
  ];
  return finalizeGlyph(glyphName, 'custom', fallback, dna, options);
}

export interface DeriveAlphabetOptions {
  extractDna?: boolean;
  includeSets?: GeneratorGroup[];
  overwriteExisting?: boolean;
}

/**
 * Pipeline central de desmembramento: lê os glifos-semente do projeto (ex.: `H, O, n, o, a`),
 * extrai/calibra o `TypefaceDNA` (opcional) e gera o restante do alfabeto, números, pontuação e acentos PT-BR.
 */
export function deriveAlphabetFromSeeds(
  project: FontProject,
  options: DeriveAlphabetOptions = {}
): {
  project: FontProject;
  generatedGlyphs: string[];
  extractionReport?: DnaExtractionReport;
} {
  const existingGlyphs = Object.values(project.glyphs);
  const seedGlyphs = existingGlyphs.filter((g) => g.isSeed);
  const sourceSeeds = seedGlyphs.length > 0 ? seedGlyphs : existingGlyphs;

  let nextDna = project.dna;
  let extractionReport: DnaExtractionReport | undefined;

  if ((options.extractDna ?? true) && sourceSeeds.length > 0) {
    const extracted = extractDnaFromSeedGlyphs(sourceSeeds, project.dna);
    nextDna = extracted.dna;
    extractionReport = extracted.report;
  }

  const includeSets = new Set<GeneratorGroup>(
    options.includeSets ?? ['uppercase', 'lowercase', 'numeral', 'diacritic', 'punctuation']
  );
  const overwriteExisting = options.overwriteExisting ?? false;

  const nextGlyphs: Record<string, Glyph> = { ...project.glyphs };
  const generatedGlyphs: string[] = [];

  const maybeGenerateBase = (name: string): void => {
    const existing = nextGlyphs[name];
    if (existing && (!overwriteExisting || existing.isSeed)) {
      return;
    }
    nextGlyphs[name] = generateGlyph(name, nextDna);
    generatedGlyphs.push(name);
  };

  if (includeSets.has('uppercase')) {
    UPPERCASE_LIST.forEach(maybeGenerateBase);
  }
  if (includeSets.has('lowercase')) {
    LOWERCASE_LIST.forEach(maybeGenerateBase);
  }
  if (includeSets.has('numeral')) {
    NUMERAL_LIST.forEach(maybeGenerateBase);
  }
  if (includeSets.has('punctuation')) {
    PUNCTUATION_NAMES.forEach(maybeGenerateBase);
  }
  if (includeSets.has('diacritic')) {
    COMBINING_MARKS.forEach(maybeGenerateBase);
    for (const char of DIACRITIC_CHAR_LIST) {
      const existing = nextGlyphs[char];
      if (existing && (!overwriteExisting || existing.isSeed)) {
        continue;
      }
      nextGlyphs[char] = buildCompositeDiacriticGlyph(char, nextDna, nextGlyphs);
      generatedGlyphs.push(char);
    }
  }

  return {
    project: {
      ...project,
      metadata: {
        ...project.metadata,
        updatedAt: new Date().toISOString(),
      },
      dna: nextDna,
      glyphs: nextGlyphs,
    },
    generatedGlyphs,
    extractionReport,
  };
}
