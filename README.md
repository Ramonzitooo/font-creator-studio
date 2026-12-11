# Font Creator Studio

Aplicativo completo em **TypeScript puro** para criação de fontes autorais voltadas a projetos de identidade visual, executando diretamente no navegador e nativamente em **Node.js 24+/26+** sem exigir `node_modules`.

**Versão online (GitHub Pages):** https://ramonzitooo.github.io/font-creator-studio/

Consulte a arquitetura completa e os detalhes técnicos em [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

## Recursos Principais

- **Motor Tipográfico Headless em TypeScript Puro**: modelo Y-up OpenType (`UPM 1000`), curvas Bézier cúbicas, normalização de *winding* (`CW`/`CCW`) e zero dependências externas.
- **Desmembramento de 3–5 Sementes (104 Glifos)**: derive todo o conjunto (`A–Z`, `a–z`, `0–9`, **24 acentos PT-BR** via âncoras e pontuação) a partir de poucas letras-rascunho.
- **Editor Vetorial Completo no Canvas**: **Caneta (Pen Tool)** para desenhar contornos ou esqueletos do zero, edição de nós Bézier (`corner`/`smooth`/`symmetric`), **Esqueleto Vivo** arrastável com espessura/distribuição local por nó, **Faca**, operações booleanas / *remove overlap*, limpeza de pontos extremos e **camada de imagem de fundo** para vetorizar rascunhos.
- **DNA Paramétrico, Slant, Shuffle & 5 Peles (Looks)**: modo **Essencial vs. Avançado**, eixo **Slant** (itálico/backslant) com guias inclinadas e `post.italicAngle`, botão **🎲 Shuffle**, receitas rápidas, **Sync Alfabeto** e 5 peles de renderização sobre o esqueleto (`Normal`, `Fillet`, `Ink Trap`, `Dots/Overdot`, `Diamante`).
- **Prova ao Vivo, Espaçamento & Kerning Manual**: barra retrátil de prova ao vivo no próprio editor, aba **Font Studio** com **Waterfall (`72px → 18px`)**, controles de **LSB/RSB/Auto Espaçar** e **Editor de Kerning Manual** por par + auto-kerning óptico.
- **Copiloto PT-BR**: validador geométrico e nota percentual automática da qualidade dos **24 acentos do português** com controles globais de tamanho e altura (`markScale`, `markGap`).
- **Foundry Completa & Importação**: exportação binária **`.TTF`**, **`.OTF`**, **`.WOFF`**, snippet **`@font-face` CSS**, **Glifo `.SVG`**, **Prova `.SVG`**, editor de metadados OpenType (`license`, `copyright`, `weightClass`) e importação de **`.SVG`** e **`.TTF`** existentes.

## Como abrir localmente

**Windows (PowerShell):**

```powershell
npm.cmd run studio
```

**Linux / macOS:**

```bash
npm run studio
```

Depois abra **http://localhost:4173** no navegador.

Para gerar o bundle estático pronto para deploy web ou empacotamento desktop (Electron/Tauri) em `dist/studio/`:

```bash
# Windows
npm.cmd run build:studio

# Linux / macOS
node scripts/build-studio.ts
```

## Módulos do Projeto

- `src/core/types/` — Contratos de geometria, `TypefaceDNA`, esqueleto paramétrico, glifos e projeto.
- `src/core/math/` — Curvas Bézier cúbicas, *winding* (CW/CCW), expansão **Esqueleto → Outline**, peles (`skeleton-looks.ts`), operações booleanas + *remove overlap*, ferramenta de faca e limpeza/extremos.
- `src/core/rules/` — Regras ópticas, derivação de 3–5 sementes (A–Z, a–z, 0–9, acentos PT-BR), avaliador de diacríticos PT-BR e validador tipográfico.
- `src/core/model/` — Presets, `shuffleDna`, serialização JSON segura, edição de nós/caneta/esqueleto (`vector-ops.ts`, `canvas-tools.ts`) e pilha Undo/Redo.
- `src/core/import/` — Importador de SVG de rascunho e extrator automático de DNA.
- `src/core/generator/` — Primitivas paramétricas, gerador latino + PT-BR (104 glifos) e prova SVG.
- `src/core/export/` — Auto-kerning óptico, espaçamento/kerning manual, conversão cúbica → quadrática, compiladores binários `.ttf`, `.otf`, `.woff`, CSS `@font-face`, SVG individual e importador `.ttf`.
- `src/studio/` — Estúdio visual (Canvas interativo, inspetor de DNA/Copiloto, Font Studio ao vivo via `FontFace`, modal Foundry e Mapa de Glifos).

## Verificação

```bash
# Windows
npm.cmd run typecheck
npm.cmd test

# Linux / macOS
npm run typecheck
npm test
```
