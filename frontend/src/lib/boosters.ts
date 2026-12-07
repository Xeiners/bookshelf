/**
 * Boosters et collection côté client — fonctions pures, testées
 * (`frontend/test/boosters.test.ts`).
 *
 * Le serveur est la seule horloge qui compte : il renvoie un délai en
 * secondes, que le client décompte sur une horloge MONOTONE
 * (`performance.now()`), jamais sur `Date.now()`. Avancer l'heure du
 * téléphone ne fait donc rien apparaître : au pire l'affichage dit « prêt »,
 * et c'est le serveur qui tranche à l'ouverture.
 */

export const RARITIES = ['COMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC'] as const
export type Rarity = (typeof RARITIES)[number]

/** Boosters d'essai sans compte (miroir de `GUEST_BOOSTERS` côté serveur, qui fait foi). */
export const GUEST_BOOSTERS = 2
/** Booster Légendaire de la boutique (cf. `LEGENDARY_PACK_PRICE` côté serveur, qui fait foi) et chance de Mythique sur sa dernière carte. */
export const LEGENDARY_PACK_PRICE = 4200
export const LEGENDARY_PACK_MYTHIC_CHANCE = 0.01

export interface BoosterStatus {
  /** Prêts à ouvrir : le stock qui se régénère, plus les boosters offerts. */
  available: number
  /** Dont boosters offerts par l'équipe (hors plafond, jamais perdus). */
  gifted?: number
  max: number
  /** Secondes avant le prochain booster à l'instant de la réponse ; `null` : stock plein. */
  secondsUntilNext: number | null
  nextBoosterAt: string | null
  intervalSeconds: number
  serverTime: string
  /** Mode recette côté serveur (`BOOSTER_UNLIMITED_MODE`) : ni stock ni minuteur. */
  unlimited?: boolean
  /** Packs Légendaire offerts par l'équipe, à ouvrir (dernière carte Légendaire ou mieux). */
  legendaryPacks?: number
  /** Une Légendaire (ou mieux) garantie tous les N boosters. */
  legendaryEvery?: number
  /** Dans combien de boosters la garantie tombe (1 : le prochain) ; `null` : inconnu (mode recette). */
  legendaryIn?: number | null
}

/**
 * Secondes restantes, décomptées depuis la synchronisation avec le serveur.
 * `syncedAt` et `now` viennent de `performance.now()` (millisecondes).
 */
export function remainingSeconds(secondsAtSync: number | null, syncedAt: number, now: number): number | null {
  if (secondsAtSync === null) return null
  return Math.max(0, Math.ceil(secondsAtSync - (now - syncedAt) / 1000))
}

/** Avancement du minuteur (0 → 1) pour une jauge ; 1 quand le stock est plein. */
export function refillProgress(remaining: number | null, intervalSeconds: number): number {
  if (remaining === null || intervalSeconds <= 0) return 1
  return Math.min(1, Math.max(0, 1 - remaining / intervalSeconds))
}

/* ---- Raretés ------------------------------------------------------------------ */

export interface RarityStyle {
  /** Couleur de cadre et de halo. */
  color: string
  /** Reflet holographique au survol / à l'inclinaison. */
  holo: boolean
  /** Révélation dramatique : ralenti, lueur intense, particules, vibration. */
  dramatic: boolean
}

export const RARITY_STYLE: Record<Rarity, RarityStyle> = {
  COMMON: { color: '#9d9aab', holo: false, dramatic: false },
  RARE: { color: '#4cc9f0', holo: false, dramatic: false },
  EPIC: { color: '#b46cff', holo: true, dramatic: false },
  LEGENDARY: { color: '#ffc46b', holo: true, dramatic: true },
  MYTHIC: { color: '#ff5ec4', holo: true, dramatic: true },
}

/**
 * Où une carte est sortie du booster (ouverture deluxe), en pixels de la fenêtre : son
 * centre, sa largeur et son inclinaison. Le paquet de révélation part de là.
 */
export interface CardOrigin {
  x: number
  y: number
  width: number
  rotation: number
}

export const rarityRank = (rarity: Rarity) => RARITIES.indexOf(rarity)

/** La plus rare d'une série de cartes (couleur du booster ouvert, par exemple). */
export function bestRarity(rarities: readonly Rarity[]): Rarity {
  return rarities.reduce<Rarity>((best, rarity) => (rarityRank(rarity) > rarityRank(best) ? rarity : best), 'COMMON')
}

/**
 * Lueur-appât d'un booster : la couleur que le paquet (puis le fond, pendant la révélation)
 * laisse deviner. Souvent vraie, jamais sûre : une grosse carte peut se cacher derrière une
 * lueur modeste (ou aucune), et un paquet ordinaire peut promettre une Légendaire, voire une
 * Mythique, qu'il n'a pas. `null` : aucune lueur. Tirée une fois par paquet.
 */
export function baitRarity(best: Rarity, random: () => number = Math.random): Rarity | null {
  const roll = random()
  switch (best) {
    case 'MYTHIC':
      return roll < 0.6 ? 'MYTHIC' : roll < 0.8 ? 'LEGENDARY' : roll < 0.9 ? 'EPIC' : null
    case 'LEGENDARY':
      return roll < 0.6 ? 'LEGENDARY' : roll < 0.75 ? 'MYTHIC' : roll < 0.9 ? 'EPIC' : null
    case 'EPIC':
      return roll < 0.5 ? 'EPIC' : roll < 0.7 ? 'LEGENDARY' : roll < 0.8 ? 'MYTHIC' : null
    default:
      return roll < 0.15 ? 'EPIC' : roll < 0.27 ? 'LEGENDARY' : roll < 0.33 ? 'MYTHIC' : null
  }
}

/* ---- Recette : taux observés -------------------------------------------------------- */

export interface DropTally {
  packs: number
  cards: Record<Rarity, number>
}

export const emptyTally = (): DropTally => ({ packs: 0, cards: { COMMON: 0, RARE: 0, EPIC: 0, LEGENDARY: 0, MYTHIC: 0 } })

/** Ajoute un booster ouvert au relevé (copie, l'entrée est intacte). */
/** Boosters achetés, ou ouverts, d'un coup : au plus (comme le serveur). */
export const MAX_PACKS_AT_ONCE = 30

export function addToTally(tally: DropTally, rarities: readonly Rarity[], packs = 1): DropTally {
  const cards = { ...tally.cards }
  for (const rarity of rarities) cards[rarity] += 1
  return { packs: tally.packs + packs, cards }
}

/** Part observée d'une rareté, en pourcentage à une décimale. */
export function observedRate(tally: DropTally, rarity: Rarity): number {
  const total = RARITIES.reduce((sum, key) => sum + tally.cards[key], 0)
  return total === 0 ? 0 : Math.round((tally.cards[rarity] / total) * 1000) / 10
}

/* ---- Album ------------------------------------------------------------------------ */

export interface CollectionCard {
  id: string
  number: number
  series: 1 | 2 | 3
  name: string
  mangaTitle: string
  title: string
  character: string | null
  characterName: string | null
  description: string
  power: number
  imageUrl: string
  rarity: Rarity
  mangaId: string
  owned: boolean
  count: number
  isFavorite: boolean
  obtainedAt: string | null
}

export type Ownership = 'all' | 'owned' | 'missing'
export type CardSeries = 1 | 2 | 3
/** Série 3 (personnages) : numéros 601 à 1800, dans l'ordre du classement des plus aimés. */
export const SERIES_3_FIRST_NUMBER = 601

export interface CollectionFilter {
  rarity: Rarity | 'all'
  series: CardSeries | 'all'
  ownership: Ownership
  /** Texte libre sur le titre de l'œuvre. */
  query: string
}

export const DEFAULT_FILTER: CollectionFilter = { rarity: 'all', series: 'all', ownership: 'all', query: '' }

/** « Kimetsu no Yaiba » ≈ « kimetsu » : minuscules, sans accents ni ponctuation. */
const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Cartes de l'album retenues par les filtres, dans l'ordre de l'album. */
export function filterCollection<C extends CollectionCard>(cards: readonly C[], filter: CollectionFilter): C[] {
  const query = normalize(filter.query)
  return cards.filter(
    (card) =>
      (filter.rarity === 'all' || card.rarity === filter.rarity) &&
      (filter.series === 'all' || card.series === filter.series) &&
      (filter.ownership === 'all' || (filter.ownership === 'owned') === card.owned) &&
      (!query || normalize([card.name, card.mangaTitle, card.characterName].filter(Boolean).join(' ')).includes(query)),
  )
}

/** Progression de l'album, en pourcentage entier (0 → 100). */
export const completion = (owned: number, total: number) => (total > 0 ? Math.floor((owned / total) * 100) : 0)

/* ---- Disposition des cartes révélées ------------------------------------------- */

export interface Viewport {
  width: number
  height: number
}

/**
 * Hauteur prise autour des cartes : en-tête (compteur, fermer), zone fixe des
 * boutons sous les cartes (`h-32` + écart), bilan du bac à sable et marges.
 */
const RESERVED_HEIGHT = 330
/** Largeur minimale d'une carte du récapitulatif. */
const MIN_REVEAL_WIDTH = 84

/**
 * Disposition des cartes révélées : 2 × 2 sur téléphone (quatre de front y
 * seraient illisibles), une rangée au-delà de 640 px. La largeur tient dans
 * l'écran en largeur ET en hauteur, sans jamais déborder.
 */
export function revealLayout(
  viewport: Viewport,
  count: number,
  /** Hauteur / largeur d'une carte (`CARD_RATIO`). */
  ratio: number,
): { columns: number; width: number; gap: number } {
  // Plusieurs boosters ouverts d'un coup : autant de colonnes que la largeur en tient (8 au plus),
  // la grille défile en hauteur si besoin.
  const fit = Math.max(1, Math.floor((viewport.width - 32 - MIN_REVEAL_WIDTH * 0.25 + 24) / (MIN_REVEAL_WIDTH + 24)))
  const columns =
    count > 4 ? Math.min(count, 8, fit) : viewport.width >= 640 ? Math.max(1, count) : Math.min(2, Math.max(1, count))
  const rows = Math.ceil(count / columns)
  const gap = columns <= 2 ? 16 : 24
  // Éventail d'une rangée : les cartes des bouts, inclinées, débordent d'environ 12 % de leur largeur de chaque côté.
  const tiltMargin = columns > 2 ? 0.25 : 0.1
  const byWidth = (viewport.width - 32 - gap * (columns - 1)) / (columns + tiltMargin)
  const byHeight = (viewport.height - RESERVED_HEIGHT - gap * (rows - 1)) / rows / ratio
  return { columns, gap, width: Math.floor(Math.max(MIN_REVEAL_WIDTH, Math.min(200, byWidth, byHeight))) }
}

/** Hauteur prise autour du paquet de révélation : en-tête, cartes qui dépassent derrière, titre, pastilles et boutons. */
const DECK_RESERVED_HEIGHT = 360

/**
 * Largeur de la carte du paquet de révélation : la même pour 1 ou 6 boosters (elle ne dépend
 * pas de la grille du récapitulatif), aussi grande que l'écran le permet, en largeur ET en hauteur.
 */
export function deckCardWidth(viewport: Viewport, ratio: number): number {
  const byWidth = viewport.width - 96
  const byHeight = (viewport.height - DECK_RESERVED_HEIGHT) / ratio
  return Math.floor(Math.max(140, Math.min(300, byWidth, byHeight)))
}

/**
 * Ordre de passage des cartes dans le paquet : de la plus commune à la plus rare (à rareté égale,
 * l'ordre du tirage). Le suspense monte jusqu'à la dernière ; le récapitulatif garde l'ordre du tirage.
 */
export function deckOrder(rarities: readonly Rarity[]): number[] {
  return rarities.map((rarity, index) => ({ rank: rarityRank(rarity), index })).sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ index }) => index)
}
