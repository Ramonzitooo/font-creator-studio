# Arquitetura do Font Creator

Motor tipográfico headless e estúdio interativo em **TypeScript puro** (compatível nativamente com **Node.js 26+**, sem dependências instaladas no Google Drive), projetado para construir fontes autorais para identidade visual a partir de poucas letras-rascunho (3 a 5 glifos-semente) com edição vetorial livre de nós, controle paramétrico de esqueleto/espessura/outline, regras ópticas reais de *type design* e exportação `.ttf`/`.otf`.

---

## Inspirações Open Source Adotadas

| Projeto Open Source | O que foi adotado na arquitetura |
| :--- | :--- |
| **Glyphr Studio v2** (`glyphr-studio/Glyphr-Studio-2`) | Grafo JSON serializável (`FontProject` → `Glyph` → `Contour` → `PathPoint`), sistema explícito de `PathPoint` com tipo de nó (`corner`, `smooth`, `symmetric`), `ComponentInstance` reutilizável e controle rigoroso de direção de enrolamento (*winding* horário/anti-horário). |
| **Fontra** (`googlefonts/fontra`) | Separação estrita entre motor tipográfico headless e interface visual; sistema de **âncoras (`Anchor`)** e componentes acopláveis para acentuação (essencial em português: `á, ã, ç, ê, õ`) e base pronta para interpolação/eixos variáveis. |
| **Prototypo** (`byte-foundry/prototypo`) & **Metapolator** (`metapolator/metapolator`) | Separação entre **esqueleto/ductus (`SkeletonStroke`)** e **pele/contorno (`Contour`)**; expansão dinâmica de traço com distribuição assimétrica (`distribution` 0..1), ângulo de pena/estresse (`stressAngle`), razão de contraste (`horizontalRatio`) e `TypefaceDNA` paramétrico global. |

---

## Sistema de Coordenadas

Seguimos o padrão **OpenType / UFO (Y-up)**:
- `baseline = 0`
- `ascender > 0`, `capHeight > 0`, `xHeight > 0`
- `descender < 0`
- Unidade padrão: `unitsPerEm = 1000`
- Alças de Bézier (`handleIn` e `handleOut`) armazenadas em **coordenadas absolutas** para evitar erros acumulados em transformações e facilitar edição direta de nós.
- Direção de enrolamento (*winding*):
  - **Interno / TrueType (`.ttf`):** contornos externos em **sentido horário (CW)** e vazados internos (*counters*) em **sentido anti-horário (CCW)**.
  - **OpenType CFF (`.otf`):** convertido automaticamente no compilador para **CCW externo / CW interno**.

---

## Plano de Construção em 5 Etapas (Todas Concluídas)

1. **Etapa 1 — Motor Tipográfico Base & Modelo de Dados *(Concluída)***
   - Tipos centrais (`geometry`, `dna`, `skeleton`, `glyph`), matemática de curvas de Bézier cúbicas, normalização de *winding*, expansão **Esqueleto → Outline** com pena caligráfica/contraste e compensação óptica, mapa de derivação de caracteres (A–Z, a–z, 0–9 e acentuação PT-BR), validador tipográfico e operações imutáveis de edição vetorial de nós.
2. **Etapa 2 — Importação de Rascunho & Gerador Paramétrico Completo *(Concluída)***
   - Parser SVG completo (`M/L/H/V/C/S/Q/T/Z`) convertendo rascunhos vetoriais em glifos Y-up calibrados, extrator de `TypefaceDNA` por *scanlines* sobre as 3–5 letras-semente (`H, O, n, o, a`), gerador paramétrico de **104 glifos** (A–Z, a–z, 0–9, 5 marcas diacríticas combinantes, 24 acentuados do português via âncoras e 13 pontuações/símbolos) e renderizador de prova tipográfica SVG (*specimen*).
3. **Etapa 3 — Camada Avançada de Edição Vetorial *(Concluída)***
   - Operações booleanas 2D por subdivisão planar (`booleanUnion`, `booleanDifference`, `booleanIntersection`, `booleanXor`) e remoção automática de sobreposições (`removeOverlaps` / `removeGlyphOverlaps`), ferramenta de corte/faca em linha reta sobre curvas cúbicas (`sliceContourWithLine` / `sliceGlyphWithLine`), limpeza de contornos e inserção automática de nós extremos (`addExtremumPoints`, `removeRedundantPoints`, `snapContourToGrid`) e pilha imutável de histórico (`Undo` / `Redo` + `applyGlyphEdit`).
4. **Etapa 4 — Pipeline de Exportação (.TTF / .OTF) & Kerning Automático *(Concluída)***
   - Espaçamento e *auto-kerning* óptico por perfis horizontais (`autoSpaceProject`, `generateAutoKerning`, `applyAutoKerning`), conversor cúbica → quadrática adaptativo (`cubicToQuadratics`), compilador nativo **TrueType (`.ttf`)** (`compileProjectToTtf`), compilador nativo **OpenType CFF (`.otf`)** com Type 2 CharStrings (`compileProjectToOtf`) e inspetor binário SFNT (`inspectSfntBinary`), tudo em TypeScript puro validado diretamente no motor de fontes do Windows.
5. **Etapa 5 — Interface UI/UX (Interactive Font Studio) *(Concluída)***
   - Estúdio visual completo em HTML/CSS/Canvas + TypeScript puro servido nativamente pelo Node 26 (`scripts/studio-server.ts`) e compilável em bundle estático multiplataforma (`scripts/build-studio.ts` -> `dist/studio/`), com editor interativo de nós/alças/esqueleto/faca, painel vivo de DNA e copiloto tipográfico, prova em tempo real com a própria fonte `.ttf` montada via `FontFace`, mapa de glifos completo, importador SVG e download direto de `.TTF`, `.OTF` e `.JSON`.
