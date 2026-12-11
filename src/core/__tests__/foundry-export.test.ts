import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyAutoKerning,
  autoSpaceProject,
  computeSinglePairKerning,
  generateAutoKerning,
  removeKernPair,
  setManualKernPair,
  updateGlyphSidebearings,
} from '../export/auto-kerning.ts';
import {
  compileProjectToWoff,
  exportGlyphSvg,
  generateFontFaceCss,
  importSfntFontToProject,
} from '../export/foundry-export.ts';
import { compileProjectToOtf } from '../export/otf-compiler.ts';
import { compileProjectToTtf } from '../export/ttf-compiler.ts';
import { deriveAlphabetFromSeeds } from '../generator/latin-builder.ts';
import { computeContoursBounds } from '../math/bezier.ts';
import { createFontProject } from '../model/project.ts';

function readSfntTables(bytes: Uint8Array): Map<string, { offset: number; length: number; checksum: number }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(4, false);
  const map = new Map<string, { offset: number; length: number; checksum: number }>();
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    const tag = String.fromCharCode(
      view.getUint8(off),
      view.getUint8(off + 1),
      view.getUint8(off + 2),
      view.getUint8(off + 3)
    );
    map.set(tag, {
      checksum: view.getUint32(off + 4, false),
      offset: view.getUint32(off + 8, false),
      length: view.getUint32(off + 12, false),
    });
  }
  return map;
}

function readWinNameString(bytes: Uint8Array, nameTableOffset: number, targetNameId: number): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(nameTableOffset + 2, false);
  const storageOff = nameTableOffset + view.getUint16(nameTableOffset + 4, false);
  for (let i = 0; i < count; i++) {
    const rOff = nameTableOffset + 6 + i * 12;
    const plat = view.getUint16(rOff, false);
    const nameId = view.getUint16(rOff + 6, false);
    const strLen = view.getUint16(rOff + 8, false);
    const strOff = view.getUint16(rOff + 10, false);
    if (plat === 3 && nameId === targetNameId) {
      let out = '';
      for (let j = 0; j + 1 < strLen; j += 2) {
        out += String.fromCharCode(
          (bytes[storageOff + strOff + j] << 8) | bytes[storageOff + strOff + j + 1]
        );
      }
      return out;
    }
  }
  return null;
}

async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const buf = new ArrayBuffer(data.byteLength);
  const copy = new Uint8Array(buf);
  copy.set(data);
  const writeDone = writer.write(copy).then(() => writer.close());
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  await writeDone;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

describe('foundry-core: sidebearings, manual/single-pair kerning, WOFF, CSS, SVG & SFNT import', () => {
  it('updateGlyphSidebearings desloca contornos, âncoras e esqueleto e recalcula advanceWidth', () => {
    const base = createFontProject({ familyName: 'Spacing Lab', preset: 'geometric-sans' });
    const { project } = deriveAlphabetFromSeeds(base, { extractDna: false });
    const glyphA = project.glyphs.A;
    assert.ok(glyphA);
    const beforeBounds = computeContoursBounds(glyphA.contours)!;
    const beforeAnchorX = glyphA.anchors[0]?.x ?? 0;
    const beforeSkelX = glyphA.skeleton[0]?.nodes[0]?.position.x ?? 0;

    const targetLsb = Math.round(beforeBounds.minX) + 45;
    const targetRsb = 90;
    const updated = updateGlyphSidebearings(glyphA, {
      leftSidebearing: targetLsb,
      rightSidebearing: targetRsb,
    });

    const afterBounds = computeContoursBounds(updated.contours)!;
    assert.ok(Math.abs(afterBounds.minX - targetLsb) < 0.05);
    assert.equal(updated.metrics.leftSidebearing, targetLsb);
    assert.equal(updated.metrics.rightSidebearing, targetRsb);
    assert.equal(updated.metrics.advanceWidth, Math.round(afterBounds.maxX + targetRsb));

    if (glyphA.anchors.length > 0) {
      const dx = targetLsb - beforeBounds.minX;
      assert.equal(updated.anchors[0].x, Math.round(beforeAnchorX + dx));
    }
    if (glyphA.skeleton.length > 0 && glyphA.skeleton[0].nodes.length > 0) {
      const dx = targetLsb - beforeBounds.minX;
      assert.ok(Math.abs(updated.skeleton[0].nodes[0].position.x - (beforeSkelX + dx)) < 0.05);
    }

    // Alteração apenas de RSB não desloca geometria horizontalmente
    const onlyRsb = updateGlyphSidebearings(updated, { rightSidebearing: 30 });
    const onlyRsbBounds = computeContoursBounds(onlyRsb.contours)!;
    assert.ok(Math.abs(onlyRsbBounds.minX - afterBounds.minX) < 0.05);
    assert.equal(onlyRsb.metrics.rightSidebearing, 30);
    assert.equal(onlyRsb.metrics.advanceWidth, Math.round(onlyRsbBounds.maxX + 30));
  });

  it('computeSinglePairKerning, setManualKernPair e removeKernPair funcionam de forma consistente e imutável', () => {
    const base = createFontProject({ familyName: 'Kern Lab', preset: 'geometric-sans' });
    const { project: derived } = deriveAlphabetFromSeeds(base, { extractDna: false });
    const spaced = autoSpaceProject(derived);

    const allPairs = generateAutoKerning(spaced);
    const avFromAll = allPairs.find((p) => p.left === 'A' && p.right === 'V')?.value ?? 0;
    const avSingle = computeSinglePairKerning(spaced, 'A', 'V');
    assert.equal(avSingle, avFromAll);
    assert.ok(avSingle < -10);
    assert.equal(computeSinglePairKerning(spaced, 'H', 'H'), 0);
    assert.equal(computeSinglePairKerning(spaced, 'NON_EXISTENT', 'V'), 0);

    const p1 = setManualKernPair(spaced, 'T', 'o', -42.4);
    assert.equal(spaced.kerning.length, 0); // original imutável
    assert.deepEqual(p1.kerning, [{ left: 'T', right: 'o', value: -42 }]);

    const p2 = setManualKernPair(p1, 'A', 'V', -65);
    assert.deepEqual(
      p2.kerning.map((k) => `${k.left}${k.right}:${k.value}`),
      ['AV:-65', 'To:-42']
    );

    // Valor 0 remove o par
    const p3 = setManualKernPair(p2, 'A', 'V', 0);
    assert.deepEqual(p3.kerning, [{ left: 'T', right: 'o', value: -42 }]);

    const p4 = removeKernPair(p3, 'T', 'o');
    assert.equal(p4.kerning.length, 0);
  });

  it('grava metadata.copyright, metadata.license, OS/2 usWeightClass e post.italicAngle (-italicAngle) em TTF e OTF', () => {
    const base = createFontProject({
      familyName: 'Foundry Sans',
      styleName: 'SemiBold Italic',
      designer: 'Ramon Studio',
      preset: 'geometric-sans',
    });
    base.metadata.copyright = 'Copyright (c) 2026 Foundry Lab.';
    base.metadata.license = 'SIL Open Font License 1.1';
    base.metadata.weightClass = 600;
    base.dna.style.italicAngle = 11;

    const { project } = deriveAlphabetFromSeeds(base, { extractDna: false });
    const ttf = compileProjectToTtf(project, { autoKerning: false });
    const otf = compileProjectToOtf(project, { autoKerning: false });

    for (const compiled of [ttf, otf]) {
      const tables = readSfntTables(compiled.bytes);
      const view = new DataView(
        compiled.bytes.buffer,
        compiled.bytes.byteOffset,
        compiled.bytes.byteLength
      );

      const nameEntry = tables.get('name')!;
      assert.equal(readWinNameString(compiled.bytes, nameEntry.offset, 0), 'Copyright (c) 2026 Foundry Lab.');
      assert.equal(readWinNameString(compiled.bytes, nameEntry.offset, 13), 'SIL Open Font License 1.1');

      const os2Entry = tables.get('OS/2')!;
      assert.equal(view.getUint16(os2Entry.offset + 4, false), 600);

      const postEntry = tables.get('post')!;
      const postItalic = view.getInt32(postEntry.offset + 4, false) / 65536;
      assert.ok(Math.abs(postItalic - -11) < 0.01, `Esperado post.italicAngle = -11, obtido ${postItalic}`);
    }
  });

  it('compileProjectToWoff gera container WOFF 1.0 válido com assinatura wOFF, diretório e payloads descompactáveis', async () => {
    const base = createFontProject({
      familyName: 'Web Foundry',
      styleName: 'Regular',
      preset: 'geometric-sans',
    });
    const { project } = deriveAlphabetFromSeeds(base, { extractDna: false });
    const withKern = applyAutoKerning(autoSpaceProject(project));

    const ttf = compileProjectToTtf(withKern);
    const woff = await compileProjectToWoff(withKern);

    assert.equal(woff.format, 'woff');
    assert.equal(woff.fileName, 'WebFoundry-Regular.woff');
    assert.equal(woff.glyphCount, ttf.glyphCount);
    assert.equal(woff.kerningPairCount, ttf.kerningPairCount);
    assert.equal(woff.compressed, true);
    assert.equal(woff.bytes.length % 4, 0);
    assert.ok(woff.bytes.length < ttf.bytes.length, 'WOFF comprimido deve ser menor que TTF bruto');

    const view = new DataView(woff.bytes.buffer, woff.bytes.byteOffset, woff.bytes.byteLength);
    assert.equal(view.getUint32(0, false), 0x774f4646); // 'wOFF'
    assert.equal(view.getUint32(4, false), 0x00010000); // TrueType flavor
    assert.equal(view.getUint32(8, false), woff.bytes.length);
    const numTables = view.getUint16(12, false);
    const ttfTables = readSfntTables(ttf.bytes);
    assert.equal(numTables, ttfTables.size);
    assert.equal(view.getUint32(16, false), ttf.bytes.length); // totalSfntSize

    // Valida cada entrada do diretório WOFF e descomprime para conferir byte-a-byte contra o TTF
    for (let i = 0; i < numTables; i++) {
      const dirOff = 44 + i * 20;
      const tag = String.fromCharCode(
        view.getUint8(dirOff),
        view.getUint8(dirOff + 1),
        view.getUint8(dirOff + 2),
        view.getUint8(dirOff + 3)
      );
      const offset = view.getUint32(dirOff + 4, false);
      const compLength = view.getUint32(dirOff + 8, false);
      const origLength = view.getUint32(dirOff + 12, false);
      const origChecksum = view.getUint32(dirOff + 16, false);

      assert.equal(offset % 4, 0);
      assert.ok(compLength <= origLength);

      const ttfEntry = ttfTables.get(tag)!;
      assert.ok(ttfEntry);
      assert.equal(origLength, ttfEntry.length);
      assert.equal(origChecksum, ttfEntry.checksum);

      const woffSlice = woff.bytes.subarray(offset, offset + compLength);
      const ttfSlice = ttf.bytes.subarray(ttfEntry.offset, ttfEntry.offset + ttfEntry.length);
      const restored = compLength < origLength ? await inflateZlib(woffSlice) : woffSlice;
      assert.deepEqual(restored, ttfSlice, `Tabela "${tag}" no WOFF deve restaurar exatamente os bytes do SFNT`);
    }
  });

  it('generateFontFaceCss e exportGlyphSvg geram saídas limpas e válidas', () => {
    const base = createFontProject({
      familyName: 'Brasília Display',
      styleName: 'Bold Italic',
      preset: 'display-bold',
    });
    base.metadata.weightClass = 700;
    base.dna.style.italicAngle = 10;
    const { project } = deriveAlphabetFromSeeds(base, { extractDna: false });

    const css = generateFontFaceCss(project);
    assert.ok(css.includes('@font-face'));
    assert.ok(css.includes("font-family: 'Brasília Display';"));
    assert.ok(css.includes("url('BrasiliaDisplay-BoldItalic.woff') format('woff')"));
    assert.ok(css.includes("url('BrasiliaDisplay-BoldItalic.ttf') format('truetype')"));
    assert.ok(css.includes("url('BrasiliaDisplay-BoldItalic.otf') format('opentype')"));
    assert.ok(css.includes('font-weight: 700;'));
    assert.ok(css.includes('font-style: italic;'));
    assert.ok(css.includes('font-display: swap;'));

    const customCss = generateFontFaceCss(project, { woff: '/fonts/custom.woff' });
    assert.ok(customCss.includes("url('/fonts/custom.woff') format('woff')"));
    assert.ok(!customCss.includes("format('truetype')"));

    const svgWithGuides = exportGlyphSvg(project.glyphs.H, project.dna, {
      fill: '#0f172a',
      showGuides: true,
    });
    assert.ok(svgWithGuides.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert.ok(svgWithGuides.includes('data-glyph="H"'));
    assert.ok(svgWithGuides.includes('fill="#0f172a"'));
    assert.ok(svgWithGuides.includes('data-guide="ascender"'));
    assert.ok(svgWithGuides.includes('data-guide="capHeight"'));
    assert.ok(svgWithGuides.includes('data-guide="xHeight"'));
    assert.ok(svgWithGuides.includes('data-guide="baseline"'));
    assert.ok(svgWithGuides.includes('data-guide="descender"'));
    assert.ok(svgWithGuides.endsWith('</svg>'));
  });

  it('importSfntFontToProject realiza round-trip completo de TTF (contornos, curvas, sementes, kerning e metadados) e avisa em OTF', () => {
    const base = createFontProject({
      familyName: 'RoundTrip Sans',
      styleName: 'Medium',
      designer: 'Foundry Team',
      preset: 'geometric-sans',
    });
    base.metadata.copyright = 'Copyright (c) 2026 RoundTrip.';
    base.metadata.license = 'MIT License';
    base.metadata.weightClass = 500;
    base.dna.style.italicAngle = 8;

    const { project: derived } = deriveAlphabetFromSeeds(base, { extractDna: false });
    const prepared = applyAutoKerning(autoSpaceProject(derived));

    const ttf = compileProjectToTtf(prepared);
    const imported = importSfntFontToProject(ttf.bytes);

    assert.ok(imported.importedGlyphCount >= 90);
    assert.equal(imported.warnings.length, 0);
    assert.equal(imported.project.metadata.familyName, 'RoundTrip Sans');
    assert.equal(imported.project.metadata.styleName, 'Medium');
    assert.equal(imported.project.metadata.copyright, 'Copyright (c) 2026 RoundTrip.');
    assert.equal(imported.project.metadata.license, 'MIT License');
    assert.equal(imported.project.metadata.weightClass, 500);
    assert.ok(Math.abs(imported.project.dna.style.italicAngle - 8) < 0.1);

    // Sementes marcadas e editMode outline
    for (const seed of ['H', 'O', 'n', 'o', 'a']) {
      const g = imported.project.glyphs[seed];
      assert.ok(g, `Glifo semente "${seed}" deveria ser importado`);
      assert.equal(g.editMode, 'outline');
      assert.equal(g.isSeed, true);
      assert.ok(g.contours.length >= 1);
    }

    // Verifica preservação geométrica em glifo reto ('H') e curvo ('O')
    const origOBounds = computeContoursBounds(prepared.glyphs.O.contours)!;
    const impOBounds = computeContoursBounds(imported.project.glyphs.O.contours)!;
    assert.ok(imported.project.glyphs.O.contours.length >= 2, 'O importado deve manter contorno externo e interno');
    assert.ok(Math.abs(impOBounds.width - origOBounds.width) < 12);
    assert.ok(Math.abs(impOBounds.height - origOBounds.height) < 12);

    // Verifica elevação quadrática -> cúbica em contorno com curvas Bézier reais (off-curve points no glyf)
    const curvedProject = createFontProject({ familyName: 'Curve RoundTrip' });
    curvedProject.glyphs.O = {
      ...prepared.glyphs.O,
      editMode: 'outline',
      contours: [
        {
          id: 'circle-outer',
          closed: true,
          points: [
            { id: 't', anchor: { x: 350, y: 700 }, handleIn: { x: 180, y: 700 }, handleOut: { x: 520, y: 700 }, type: 'symmetric' },
            { id: 'r', anchor: { x: 650, y: 350 }, handleIn: { x: 650, y: 540 }, handleOut: { x: 650, y: 160 }, type: 'symmetric' },
            { id: 'b', anchor: { x: 350, y: 0 }, handleIn: { x: 520, y: 0 }, handleOut: { x: 180, y: 0 }, type: 'symmetric' },
            { id: 'l', anchor: { x: 50, y: 350 }, handleIn: { x: 50, y: 160 }, handleOut: { x: 50, y: 540 }, type: 'symmetric' },
          ],
        },
      ],
    };
    const curvedTtf = compileProjectToTtf(curvedProject, { removeOverlaps: false });
    const curvedImp = importSfntFontToProject(curvedTtf.bytes);
    const impCurvedO = curvedImp.project.glyphs.O;
    assert.ok(impCurvedO);
    assert.equal(impCurvedO.contours.length, 1);
    assert.ok(
      impCurvedO.contours[0].points.some((p) => p.handleOut !== null && p.handleIn !== null),
      'Curvas quadráticas do TTF devem ser elevadas para alças cúbicas válidas'
    );
    const curvedBounds = computeContoursBounds(impCurvedO.contours)!;
    assert.ok(Math.abs(curvedBounds.minX - 50) < 3);
    assert.ok(Math.abs(curvedBounds.maxX - 650) < 3);
    assert.ok(Math.abs(curvedBounds.minY - 0) < 3);
    assert.ok(Math.abs(curvedBounds.maxY - 700) < 3);

    // Verifica kerning importado
    assert.ok(imported.project.kerning.length > 0);
    const avOrig = prepared.kerning.find((k) => k.left === 'A' && k.right === 'V');
    const avImp = imported.project.kerning.find((k) => k.left === 'A' && k.right === 'V');
    if (avOrig) {
      assert.ok(avImp);
      assert.equal(avImp.value, avOrig.value);
    }

    // Verifica importação de OTF (metadados + aviso em português sem travar)
    const otf = compileProjectToOtf(prepared);
    const otfImported = importSfntFontToProject(otf.bytes, { familyNameOverride: 'Override OTF' });
    assert.equal(otfImported.importedGlyphCount, 0);
    assert.equal(otfImported.project.metadata.familyName, 'Override OTF');
    assert.ok(otfImported.warnings.length >= 1);
    assert.ok(otfImported.warnings[0].includes('.ttf'));
  });
});
