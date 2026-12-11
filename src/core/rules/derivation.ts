import type { GlyphCategory } from '../types/glyph.ts';
import type { EdgeFeature, SideEdgeType } from './optical.ts';

/** Conjuntos recomendados de letras-semente para iniciar o desmembramento do alfabeto. */
export const RECOMMENDED_SEED_SETS = {
  minimal3: ['H', 'O', 'n'] as const,
  standard5: ['H', 'O', 'n', 'o', 'a'] as const,
  extended7: ['H', 'O', 'A', 'n', 'o', 'a', 'g'] as const,
};

/** Grupo anatômico compartilhado entre caracteres que herdam estrutura e ritmo semelhantes. */
export type CharacterFamily =
  | 'straight-uppercase'
  | 'round-uppercase'
  | 'diagonal-uppercase'
  | 'straight-lowercase'
  | 'arch-lowercase'
  | 'round-lowercase'
  | 'diagonal-lowercase'
  | 'numeral'
  | 'diacritic';

/** Regra de derivação anatômica e óptica de um glifo latino/português. */
export interface DerivationRule {
  glyphName: string;
  character: string;
  unicode: number;
  category: GlyphCategory;
  family: CharacterFamily;
  primarySeeds: string[];
  topFeature: EdgeFeature;
  bottomFeature: EdgeFeature;
  leftEdge: SideEdgeType;
  rightEdge: SideEdgeType;
  typographicNote: string;
}

/** Especificação de decomposição de um caractere acentuado para base + diacrítico via âncoras. */
export interface DiacriticDecomposition {
  base: string;
  mark: string;
  baseAnchor: string;
  markAnchor: string;
}

type RuleSpec = [
  char: string,
  category: GlyphCategory,
  family: CharacterFamily,
  primarySeeds: string[],
  topFeature: EdgeFeature,
  bottomFeature: EdgeFeature,
  leftEdge: SideEdgeType,
  rightEdge: SideEdgeType,
  note: string,
];

const RULE_SPECS: RuleSpec[] = [
  // Maiúsculas (A-Z)
  ['A', 'uppercase', 'diagonal-uppercase', ['H', 'O'], 'pointed', 'flat', 'diagonal', 'diagonal', 'Ápice exige overshoot pontiagudo acima da capHeight; barra horizontal posicionada abaixo do centro óptico para equilibrar o triângulo interno.'],
  ['B', 'uppercase', 'straight-uppercase', ['H', 'O'], 'flat', 'flat', 'flat', 'round', 'Bojo inferior ligeiramente mais largo que o superior para estabilidade visual; junções na haste pedem afinamento óptico.'],
  ['C', 'uppercase', 'round-uppercase', ['O'], 'round', 'round', 'round', 'open', 'Deriva do O com abertura à direita; o lado aberto exige sidebearing menor que a curva esquerda.'],
  ['D', 'uppercase', 'round-uppercase', ['H', 'O'], 'flat', 'flat', 'flat', 'round', 'Combina haste esquerda do H com curva contínua do O; precisa de overshoot mínimo apenas na transição curva.'],
  ['E', 'uppercase', 'straight-uppercase', ['H'], 'flat', 'flat', 'flat', 'open', 'Braço superior levemente menor que o inferior e barra central ligeiramente acima do meio geométrico.'],
  ['F', 'uppercase', 'straight-uppercase', ['H'], 'flat', 'flat', 'flat', 'open', 'Herda estrutura do E sem a barra inferior; lado direito aberto reduz o sidebearing direito.'],
  ['G', 'uppercase', 'round-uppercase', ['O', 'H'], 'round', 'round', 'round', 'flat', 'Baseado no C com espora/barra horizontal na altura óptica média.'],
  ['H', 'uppercase', 'straight-uppercase', ['H'], 'flat', 'flat', 'flat', 'flat', 'Semente estrutural: define largura de haste vertical, altura das maiúsculas e ritmo base de sidebearing.'],
  ['I', 'uppercase', 'straight-uppercase', ['H'], 'flat', 'flat', 'flat', 'flat', 'Haste vertical pura extraída diretamente do H com ajuste simétrico de sidebearings.'],
  ['J', 'uppercase', 'round-uppercase', ['H', 'O'], 'flat', 'round', 'open', 'flat', 'Haste do H conectada a gancho inferior curvo com overshoot abaixo da baseline.'],
  ['K', 'uppercase', 'diagonal-uppercase', ['H'], 'flat', 'flat', 'flat', 'diagonal', 'Haste esquerda do H com diagonais ligadas levemente afinadas na junção central para evitar mancha escura.'],
  ['L', 'uppercase', 'straight-uppercase', ['H'], 'flat', 'flat', 'flat', 'open', 'Haste do H com barra inferior; abertura direita exige redução cuidadosa do espaço em pares como LA ou LT.'],
  ['M', 'uppercase', 'diagonal-uppercase', ['H'], 'flat', 'pointed', 'flat', 'flat', 'Hastes externas podem inclinar levemente ou ficar verticais; vértice central inferior pede afinamento nas junções.'],
  ['N', 'uppercase', 'diagonal-uppercase', ['H'], 'flat', 'pointed', 'flat', 'flat', 'Diagonal principal ligeiramente mais espessa que hastes verticais para manter peso óptico equivalente.'],
  ['O', 'uppercase', 'round-uppercase', ['O'], 'round', 'round', 'round', 'round', 'Semente redonda: define contraste entre eixo vertical e horizontal, abertura interna e overshoot de curvas.'],
  ['P', 'uppercase', 'round-uppercase', ['H', 'O'], 'flat', 'flat', 'flat', 'round', 'Haste do H com bojo superior descendo abaixo da linha média para equilibrar o espaço aberto inferior.'],
  ['Q', 'uppercase', 'round-uppercase', ['O'], 'round', 'round', 'round', 'round', 'Base exata do O acrescida de cauda diagonal/curva equilibrando o canto inferior direito.'],
  ['R', 'uppercase', 'round-uppercase', ['H', 'O'], 'flat', 'flat', 'flat', 'diagonal', 'Parte do P acrescentando perna direita com peso próximo ao da haste vertical.'],
  ['S', 'uppercase', 'round-uppercase', ['O'], 'round', 'round', 'round', 'round', 'Espinha dupla em S com metade superior levemente menor que a inferior e afinamento na transição diagonal.'],
  ['T', 'uppercase', 'straight-uppercase', ['H'], 'flat', 'flat', 'open', 'open', 'Barra superior usa largura horizontal óptica do H; áreas abertas laterais pedem sidebearings bem curtos.'],
  ['U', 'uppercase', 'round-uppercase', ['H', 'O'], 'flat', 'round', 'flat', 'flat', 'Duas hastes do H unidas por arco inferior curvo com overshoot na baseline.'],
  ['V', 'uppercase', 'diagonal-uppercase', ['H', 'O'], 'flat', 'pointed', 'diagonal', 'diagonal', 'Vértice inferior pontiagudo estende abaixo da baseline; diagonais afinam levemente perto do encontro.'],
  ['W', 'uppercase', 'diagonal-uppercase', ['H', 'O'], 'flat', 'pointed', 'diagonal', 'diagonal', 'Construído como dois V entrelaçados ou acoplados com controle de massa no ápice central.'],
  ['X', 'uppercase', 'diagonal-uppercase', ['H'], 'flat', 'flat', 'diagonal', 'diagonal', 'Cruzamento diagonal exige pequeno deslocamento óptico ou afinamento central para não parecer desalinhado.'],
  ['Y', 'uppercase', 'diagonal-uppercase', ['H'], 'flat', 'flat', 'diagonal', 'diagonal', 'Forquilha superior ligada à haste inferior do H com encontro afinado no centro.'],
  ['Z', 'uppercase', 'diagonal-uppercase', ['H'], 'flat', 'flat', 'diagonal', 'diagonal', 'Barra superior mais estreita que a inferior; diagonal mantém peso robusto entre as barras.'],

  // Minúsculas (a-z)
  ['a', 'lowercase', 'round-lowercase', ['n', 'o', 'a'], 'round', 'round', 'round', 'flat', 'Semente expressiva: define personalidade da fonte, bojo inferior assimétrico e afinamento na junção com a haste.'],
  ['b', 'lowercase', 'round-lowercase', ['n', 'o'], 'flat', 'round', 'flat', 'round', 'Ascendente reto unido a bojo baseado no o, com junções inferior/superior levemente afinadas.'],
  ['c', 'lowercase', 'round-lowercase', ['o'], 'round', 'round', 'round', 'open', 'Deriva diretamente do o com abertura à direita governada pelo parâmetro de aperture.'],
  ['d', 'lowercase', 'round-lowercase', ['n', 'o'], 'flat', 'round', 'round', 'flat', 'Espelho estrutural do b com ajustes ópticos próprios na espora inferior e saída do bojo.'],
  ['e', 'lowercase', 'round-lowercase', ['o'], 'round', 'round', 'round', 'open', 'Contorno do o com travessa horizontal ligeiramente acima do centro para ampliar o olho superior.'],
  ['f', 'lowercase', 'arch-lowercase', ['n'], 'round', 'flat', 'open', 'open', 'Haste estreita com arco superior até a ascendente e travessa na altura-x.'],
  ['g', 'lowercase', 'round-lowercase', ['o', 'a'], 'round', 'round', 'round', 'flat', 'Bojo baseado no o ligado a gancho descendente equilibrado abaixo da baseline.'],
  ['h', 'lowercase', 'arch-lowercase', ['n'], 'flat', 'flat', 'flat', 'flat', 'Haste ascendente ligada diretamente ao arco do n; mantém exatamente a largura do ombro do n.'],
  ['i', 'lowercase', 'straight-lowercase', ['n'], 'flat', 'flat', 'flat', 'flat', 'Haste na altura-x extraída do n com pingo alinhado e peso equivalente à espessura da haste.'],
  ['j', 'lowercase', 'straight-lowercase', ['n'], 'flat', 'round', 'open', 'flat', 'Baseada no i prolongada até a descendente com curva inferior aberta à esquerda.'],
  ['k', 'lowercase', 'diagonal-lowercase', ['n'], 'flat', 'flat', 'flat', 'diagonal', 'Ascendente do h com braço e perna diagonais mais leves que os das maiúsculas para manter cor cinza uniforme.'],
  ['l', 'lowercase', 'straight-lowercase', ['n'], 'flat', 'flat', 'flat', 'flat', 'Haste ascendente pura compartilhando a largura de haste e ritmo lateral do n.'],
  ['m', 'lowercase', 'arch-lowercase', ['n'], 'round', 'flat', 'flat', 'flat', 'Dois arcos derivados do n com largura individual levemente mais estreita para manter ritmo uniforme.'],
  ['n', 'lowercase', 'arch-lowercase', ['n'], 'round', 'flat', 'flat', 'flat', 'Semente minúscula central: define altura-x, curva de ombro/arco, afinamento de junção e ritmo de texto.'],
  ['o', 'lowercase', 'round-lowercase', ['o'], 'round', 'round', 'round', 'round', 'Semente redonda minúscula: governa largura dos bojos, contraste interno e overshoot de altura-x/baseline.'],
  ['p', 'lowercase', 'round-lowercase', ['n', 'o'], 'round', 'flat', 'flat', 'round', 'Bojo do o na altura-x ancorado a haste esquerda que desce até a descendente.'],
  ['q', 'lowercase', 'round-lowercase', ['n', 'o'], 'round', 'flat', 'round', 'flat', 'Bojo esquerdo derivado do o com haste direita prolongada até a descendente.'],
  ['r', 'lowercase', 'arch-lowercase', ['n'], 'round', 'flat', 'flat', 'open', 'Haste esquerda e início do ombro do n interrompido; lado direito muito aberto pede sidebearing reduzido.'],
  ['s', 'lowercase', 'round-lowercase', ['o', 'a'], 'round', 'round', 'round', 'round', 'Curva em S proporcional à altura-x com overshoot em cima e embaixo e bojo inferior mais estável.'],
  ['t', 'lowercase', 'straight-lowercase', ['n'], 'flat', 'round', 'open', 'open', 'Altura própria abaixo da ascendente completa com travessa assimétrica na altura-x e base curva.'],
  ['u', 'lowercase', 'arch-lowercase', ['n'], 'flat', 'round', 'flat', 'flat', 'Inversão óptica do n com ajuste sutil de largura na saída direita e espora inferior.'],
  ['v', 'lowercase', 'diagonal-lowercase', ['n', 'o'], 'flat', 'pointed', 'diagonal', 'diagonal', 'Diagonais na altura-x convergindo com ponta inferior estendida abaixo da baseline.'],
  ['w', 'lowercase', 'diagonal-lowercase', ['n', 'o'], 'flat', 'pointed', 'diagonal', 'diagonal', 'Dois v unidos com encontro central afinado e largura total ~1.35x da largura do v.'],
  ['x', 'lowercase', 'diagonal-lowercase', ['n'], 'flat', 'flat', 'diagonal', 'diagonal', 'Diagonais cruzadas na altura-x com pequeno degrau óptico para leitura contínua.'],
  ['y', 'lowercase', 'diagonal-lowercase', ['n', 'o'], 'flat', 'round', 'diagonal', 'diagonal', 'Parte superior como o v prolongando o traço direito até a descendente.'],
  ['z', 'lowercase', 'diagonal-lowercase', ['n'], 'flat', 'flat', 'diagonal', 'diagonal', 'Barras horizontais na altura-x e baseline conectadas por diagonal levemente reforçada.'],

  // Números (0-9)
  ['0', 'numeral', 'numeral', ['H', 'O'], 'round', 'round', 'round', 'round', 'Mais estreito que o O maiúsculo para manter ritmo tabular uniforme sem parecer largo demais.'],
  ['1', 'numeral', 'numeral', ['H'], 'flat', 'flat', 'open', 'flat', 'Haste vertical herdada das maiúsculas com bandeira superior esquerda e possível base de apoio.'],
  ['2', 'numeral', 'numeral', ['H', 'O'], 'round', 'flat', 'round', 'flat', 'Arco superior curvo conectado por diagonal à base plana na baseline.'],
  ['3', 'numeral', 'numeral', ['O'], 'round', 'round', 'open', 'round', 'Dois bojos empilhados com bojo inferior ligeiramente mais largo que o superior.'],
  ['4', 'numeral', 'numeral', ['H'], 'flat', 'flat', 'diagonal', 'open', 'Haste vertical principal ligada a diagonal esquerda e barra transversal mais baixa que o meio.'],
  ['5', 'numeral', 'numeral', ['H', 'O'], 'flat', 'round', 'open', 'round', 'Topo reto e bojo inferior robusto derivado da curvatura do 3 e do O.'],
  ['6', 'numeral', 'numeral', ['O'], 'round', 'round', 'round', 'round', 'Espinha curva descendo ao bojo fechado inferior, com junção afinada no ponto de encontro.'],
  ['7', 'numeral', 'numeral', ['H'], 'flat', 'flat', 'open', 'diagonal', 'Barra superior reta com diagonal afinada descendo suavemente até a baseline.'],
  ['8', 'numeral', 'numeral', ['O'], 'round', 'round', 'round', 'round', 'Dois laços sobrepostos com cintura central levemente afinada para evitar acúmulo de peso.'],
  ['9', 'numeral', 'numeral', ['O'], 'round', 'round', 'round', 'round', 'Inversão óptica do 6 com bojo superior ligeiramente maior para manter equilíbrio visual.'],
];

const DIACRITIC_SPECS: Array<{
  char: string;
  category: GlyphCategory;
  base: string;
  mark: string;
  baseAnchor: string;
  markAnchor: string;
  topFeature: EdgeFeature;
  bottomFeature: EdgeFeature;
  leftEdge: SideEdgeType;
  rightEdge: SideEdgeType;
  note: string;
}> = [
  { char: 'Á', category: 'diacritic', base: 'A', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'pointed', bottomFeature: 'flat', leftEdge: 'diagonal', rightEdge: 'diagonal', note: 'Combina A com acento agudo acoplado à âncora top; acento em maiúscula fica mais compacto que na minúscula.' },
  { char: 'À', category: 'diacritic', base: 'A', mark: 'gravecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'pointed', bottomFeature: 'flat', leftEdge: 'diagonal', rightEdge: 'diagonal', note: 'Combina A com acento grave inclinado para a esquerda via âncora top.' },
  { char: 'Â', category: 'diacritic', base: 'A', mark: 'circumflexcomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'pointed', bottomFeature: 'flat', leftEdge: 'diagonal', rightEdge: 'diagonal', note: 'Combina A com circunflexo compacto acima da capHeight.' },
  { char: 'Ã', category: 'diacritic', base: 'A', mark: 'tildecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'pointed', bottomFeature: 'flat', leftEdge: 'diagonal', rightEdge: 'diagonal', note: 'Combina A com til horizontal equilibrado sobre o ápice.' },
  { char: 'É', category: 'diacritic', base: 'E', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'flat', bottomFeature: 'flat', leftEdge: 'flat', rightEdge: 'open', note: 'Combina E com acento agudo alinhado ao centro óptico da barra superior.' },
  { char: 'Ê', category: 'diacritic', base: 'E', mark: 'circumflexcomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'flat', bottomFeature: 'flat', leftEdge: 'flat', rightEdge: 'open', note: 'Combina E com circunflexo posicionado pela âncora top.' },
  { char: 'Í', category: 'diacritic', base: 'I', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'flat', bottomFeature: 'flat', leftEdge: 'flat', rightEdge: 'flat', note: 'Combina I com agudo centralizado no eixo da haste.' },
  { char: 'Ó', category: 'diacritic', base: 'O', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'round', note: 'Combina O com agudo respeitando o overshoot superior antes do espaço do acento.' },
  { char: 'Ô', category: 'diacritic', base: 'O', mark: 'circumflexcomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'round', note: 'Combina O com circunflexo acoplado à âncora top.' },
  { char: 'Õ', category: 'diacritic', base: 'O', mark: 'tildecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'round', note: 'Combina O com til centralizado sobre a curva superior.' },
  { char: 'Ú', category: 'diacritic', base: 'U', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'flat', bottomFeature: 'round', leftEdge: 'flat', rightEdge: 'flat', note: 'Combina U com agudo alinhado ao centro óptico entre as duas hastes.' },
  { char: 'Ç', category: 'diacritic', base: 'C', mark: 'cedillacomb', baseAnchor: 'bottom', markAnchor: '_bottom', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'open', note: 'Combina C com cedilha ancorada em bottom e afinada na junção com a curva inferior.' },

  { char: 'á', category: 'diacritic', base: 'a', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'flat', note: 'Combina a minúsculo com agudo ancorado em top acima da altura-x.' },
  { char: 'à', category: 'diacritic', base: 'a', mark: 'gravecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'flat', note: 'Combina a minúsculo com acento grave via âncora top.' },
  { char: 'â', category: 'diacritic', base: 'a', mark: 'circumflexcomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'flat', note: 'Combina a minúsculo com circunflexo alinhado ao centro do bojo.' },
  { char: 'ã', category: 'diacritic', base: 'a', mark: 'tildecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'flat', note: 'Combina a minúsculo com til equilibrado para não colidir com letras vizinhas.' },
  { char: 'é', category: 'diacritic', base: 'e', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'open', note: 'Combina e com acento agudo acoplado à âncora top.' },
  { char: 'ê', category: 'diacritic', base: 'e', mark: 'circumflexcomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'open', note: 'Combina e com circunflexo acima da curva superior.' },
  { char: 'í', category: 'diacritic', base: 'i', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'flat', bottomFeature: 'flat', leftEdge: 'flat', rightEdge: 'flat', note: 'Substitui o pingo do i pelo acento agudo usando a base dotlessi (ı) + âncora top.' },
  { char: 'ó', category: 'diacritic', base: 'o', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'round', note: 'Combina o minúsculo com acento agudo perfeitamente centralizado no eixo do bojo.' },
  { char: 'ô', category: 'diacritic', base: 'o', mark: 'circumflexcomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'round', note: 'Combina o minúsculo com circunflexo simétrico na âncora top.' },
  { char: 'õ', category: 'diacritic', base: 'o', mark: 'tildecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'round', note: 'Combina o minúsculo com til de largura ajustada ao corpo do o.' },
  { char: 'ú', category: 'diacritic', base: 'u', mark: 'acutecomb', baseAnchor: 'top', markAnchor: '_top', topFeature: 'flat', bottomFeature: 'round', leftEdge: 'flat', rightEdge: 'flat', note: 'Combina u minúsculo com agudo centralizado entre as duas hastes.' },
  { char: 'ç', category: 'diacritic', base: 'c', mark: 'cedillacomb', baseAnchor: 'bottom', markAnchor: '_bottom', topFeature: 'round', bottomFeature: 'round', leftEdge: 'round', rightEdge: 'open', note: 'Combina c minúsculo com cedilha ancorada em bottom abaixo da baseline.' },
];

function buildDerivationMap(): Record<string, DerivationRule> {
  const map: Record<string, DerivationRule> = {};

  for (const [
    char,
    category,
    family,
    primarySeeds,
    topFeature,
    bottomFeature,
    leftEdge,
    rightEdge,
    typographicNote,
  ] of RULE_SPECS) {
    map[char] = {
      glyphName: char,
      character: char,
      unicode: char.codePointAt(0)!,
      category,
      family,
      primarySeeds,
      topFeature,
      bottomFeature,
      leftEdge,
      rightEdge,
      typographicNote,
    };
  }

  for (const spec of DIACRITIC_SPECS) {
    const baseRule = map[spec.base];
    const baseSeeds = baseRule ? baseRule.primarySeeds : [spec.base];
    map[spec.char] = {
      glyphName: spec.char,
      character: spec.char,
      unicode: spec.char.codePointAt(0)!,
      category: spec.category,
      family: 'diacritic',
      primarySeeds: [...baseSeeds],
      topFeature: spec.topFeature,
      bottomFeature: spec.bottomFeature,
      leftEdge: spec.leftEdge,
      rightEdge: spec.rightEdge,
      typographicNote: spec.note,
    };
  }

  return map;
}

/** Mapa completo de derivação para alfabeto latino (A–Z, a–z), números (0–9) e diacríticos PT-BR. */
export const LATIN_DERIVATION_MAP: Record<string, DerivationRule> = buildDerivationMap();

/** Mapeamento de decomposição de caracteres acentuados do português em glifo base + marca diacrítica. */
export const DIACRITIC_DECOMPOSITIONS: Record<string, DiacriticDecomposition> = Object.fromEntries(
  DIACRITIC_SPECS.map((spec) => [
    spec.char,
    {
      base: spec.base,
      mark: spec.mark,
      baseAnchor: spec.baseAnchor,
      markAnchor: spec.markAnchor,
    },
  ])
);

/** Retorna a decomposição base + diacrítico para caracteres acentuados (ex.: 'á', 'ã', 'ç', 'ê', 'õ'). */
export function getDiacriticDecomposition(char: string): DiacriticDecomposition | null {
  return DIACRITIC_DECOMPOSITIONS[char] ?? null;
}

/** Resultado da análise de cobertura dado um conjunto de glifos-semente rascunhados. */
export interface DerivationPlan {
  seedMatches: string[];
  readyToDerive: DerivationRule[];
  needsAdditionalSeeds: Array<{ rule: DerivationRule; missingSeeds: string[] }>;
}

/**
 * Dado um conjunto inicial de letras-semente (ex.: ['H', 'O', 'n', 'o', 'a']),
 * calcula quais glifos já podem ser desmembrados imediatamente e quais ainda aguardam novas sementes.
 */
export function getDerivationPlanForSeeds(seedGlyphNames: readonly string[]): DerivationPlan {
  const seedSet = new Set(seedGlyphNames);
  const seedMatches: string[] = [];
  const readyToDerive: DerivationRule[] = [];
  const needsAdditionalSeeds: Array<{ rule: DerivationRule; missingSeeds: string[] }> = [];

  for (const name of seedGlyphNames) {
    if (LATIN_DERIVATION_MAP[name]) {
      seedMatches.push(name);
    }
  }

  for (const rule of Object.values(LATIN_DERIVATION_MAP)) {
    if (seedSet.has(rule.glyphName)) {
      continue;
    }

    const missingSeeds = rule.primarySeeds.filter((seed) => !seedSet.has(seed));
    if (missingSeeds.length === 0) {
      readyToDerive.push(rule);
    } else {
      needsAdditionalSeeds.push({ rule, missingSeeds });
    }
  }

  return {
    seedMatches,
    readyToDerive,
    needsAdditionalSeeds,
  };
}
