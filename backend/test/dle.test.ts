/**
 * BookshelfDLE et Poussières d'Étoile : logique pure (comparaison des attributs,
 * zoom, gains, classement, jour de Paris), énigme du jour (même réponse pour tous,
 * jamais révélée avant d'être trouvée, gains et série une seule fois), achat de
 * booster (atomique, jamais à découvert), salons à plusieurs (attente longue,
 * progression des autres sans leurs œuvres, classement, gains, revanche).
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { extraMocks, installMangadexMock, mockedHosts, prepareEnvironment, startServer, type TestClient } from './harness.js'

prepareEnvironment('dle')
installMangadexMock()

// Une vraie image (le Chiffon la découpe), suivie de son chemin : on voit laquelle est servie.
const { default: sharp } = await import('sharp')
const PORTRAIT_PNG = await sharp({ create: { width: 60, height: 80, channels: 3, background: { r: 200, g: 40, b: 90 } } }).png().toBuffer()

// Jikan simulé : quelques personnages de Naruto (romanisations de MyAnimeList) et leurs portraits.
const JIKAN_NAMES = ['Uzumaki, Naruto', 'Uchiha, Sasuke', 'Hyuuga, Neji', 'Kankurou', 'Killer Bee', 'Monkey D., Luffy', 'Roronoa, Zoro', 'Nami', 'Kuujou, Joutarou', 'Giovanna, Giorno', 'Itadori, Yuuji', 'Gojou, Satoru', "Zen'in, Maki", 'Son, Gokuu', 'Vegeta', 'Freeza', 'Midoriya, Izuku', 'Bakugou, Katsuki', 'Yagi, Toshinori', 'Levi', 'Yeager, Eren', 'Zoldyck, Killua', 'Freecss, Gon', 'Kusakabe, Shinra']
mockedHosts.add('api.jikan.moe')
mockedHosts.add('cdn.myanimelist.net')
for (const host of ['naruto.fandom.com', 'onepiece.fandom.com', 'jojo.fandom.com', 'jujutsu-kaisen.fandom.com', 'dragonball.fandom.com', 'myheroacademia.fandom.com', 'attackontitan.fandom.com', 'hunterxhunter.fandom.com', 'fire-force.fandom.com', 'kitsu.app', 'graphql.anilist.co']) mockedHosts.add(host)
extraMocks.push((url) => {
  // Kitsu : aucun personnage (les portraits des tests viennent du Jikan simulé).
  if (url.hostname === 'kitsu.app') return new Response(JSON.stringify({ data: [], included: [], links: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  // AniList : aucun personnage (les portraits des tests viennent du Jikan simulé).
  if (url.hostname === 'graphql.anilist.co') return new Response(JSON.stringify({ data: { Character: null } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  // Wikis Fandom : aucune fiche (les portraits des tests viennent du Jikan simulé).
  if (url.hostname.endsWith('.fandom.com')) return new Response(JSON.stringify({ query: { pages: {} } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  if (url.hostname === 'api.jikan.moe') {
    // Recherche par nom : seul « Gogeta » (absent des listes d'anime simulées) y est trouvé.
    if (url.pathname === '/v4/characters' && url.searchParams.get('q') === 'Gogeta') {
      return new Response(JSON.stringify({ data: [{ mal_id: 4242, name: 'Gogeta', images: { jpg: { image_url: 'https://cdn.myanimelist.net/images/characters/1/3242.jpg' } } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    // Galerie d'un personnage : son portrait (jamais repris pour l'énigme) et deux autres images.
    const pictures = /\/characters\/(\d+)\/pictures/.exec(url.pathname)
    if (pictures) {
      const index = Number(pictures[1]) - 1000
      const data = [`1/${index}.jpg`, `2/${index}a.jpg`, `2/${index}b.jpg`].map((path) => ({ jpg: { image_url: `https://cdn.myanimelist.net/images/characters/${path}` } }))
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    const data = JIKAN_NAMES.map((name, index) => ({ character: { mal_id: 1000 + index, name, images: { jpg: { image_url: `https://cdn.myanimelist.net/images/characters/1/${index}.jpg` } } } }))
    return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  // Chaque image a ses octets (son chemin) : on voit laquelle est servie.
  if (url.hostname === 'cdn.myanimelist.net') return new Response(new Uint8Array(Buffer.concat([PORTRAIT_PNG, Buffer.from(url.pathname)])), { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
  return undefined
})
const { client, close } = await startServer()
after(close)

const { prisma } = await import('../src/core/db.js')
const logic = await import('../src/modules/dle/dle.logic.js')
const rooms = await import('../src/modules/dle/dle.rooms.js')
const { BOOSTER_PRICE } = await import('../src/modules/stardust/stardust.service.js')

after(() => rooms.resetRooms())

type Account = TestClient & { userId: string }

async function account(email: string, displayName: string): Promise<Account> {
  const device = client()
  const signed = await device.signUp({ email, password: 'motdepasse-test', displayName })
  assert.equal(signed.status, 201, JSON.stringify(signed.body))
  return Object.assign(device, { userId: signed.body.user.id as string })
}

const work = (overrides: Partial<import('../src/modules/dle/dle.logic.js').DleWork> = {}) => ({
  id: 'w',
  number: 1,
  name: 'Œuvre',
  imageUrl: '/api/covers/x/y.jpg',
  rarity: 'RARE' as const,
  series: 1,
  country: 'JP',
  genres: ['Action', 'Fantasy'],
  themes: ['Samurai', 'Martial Arts'],
  demographic: 'shounen',
  status: 'ongoing',
  year: 2015,
  popularity: 60_000,
  ...overrides,
})

const RARITY = ['COMMON', 'RARE', 'EPIC', 'LEGENDARY', 'MYTHIC'] as const
const UUID = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`

let alice: Account
let bastien: Account
let chloe: Account

before(async () => {
  // Douze œuvres jouables : cartes du set et ce que le catalogue en sait.
  const indexes = Array.from({ length: 12 }, (_, index) => index)
  await prisma.card.createMany({
    data: indexes.map((index) => ({
      id: `card-${index}`,
      number: index + 1,
      title: `Œuvre ${index}`,
      name: `Œuvre ${index}`,
      imageUrl: `/api/covers/${UUID(index)}/cover-${index}.jpg?size=512`,
      rarity: RARITY[index % RARITY.length],
      mangaId: UUID(index),
    })),
  })
  await prisma.catalogWork.createMany({
    data: indexes.map((index) => ({
      mangadexId: UUID(index),
      country: ['JP', 'KR', 'CN'][index % 3] as string,
      genres: JSON.stringify(index % 2 === 0 ? ['Action', 'Fantasy'] : ['Romance']),
      tags: JSON.stringify(index % 2 === 0 ? [{ name: 'Samurai', rank: 100 }, { name: 'Long Strip', rank: 100 }] : []),
      mangadex: JSON.stringify({ attributes: { publicationDemographic: index % 2 === 0 ? 'shounen' : null } }),
      status: index % 2 === 0 ? 'ongoing' : 'completed',
      year: 2000 + index,
      popularity: 20_000 + index * 15_000,
      searchText: `oeuvre ${index} alias${index}`,
    })),
  })
  alice = await account('alice@example.com', 'Alice')
  bastien = await account('bastien@example.com', 'Bastien')
  chloe = await account('chloe@example.com', 'Chloé')
})

/* ---- Logique pure ------------------------------------------------------------- */

describe('dle — logique', () => {
  it('compare chaque attribut : exact, proche, faux, et le sens de la réponse', () => {
    const answer = work({ year: 2015, rarity: 'EPIC', popularity: 60_000 })
    const same = logic.compareWorks(answer, answer)
    for (const attribute of logic.ATTRIBUTES) assert.equal(same[attribute].verdict, 'exact', attribute)

    const feedback = logic.compareWorks(
      work({ country: 'KR', demographic: 'seinen', genres: ['Action', 'Romance'], themes: ['Samurai'], status: 'completed', year: 2017, rarity: 'COMMON', popularity: 150_000 }),
      answer,
    )
    assert.equal(feedback.origin.verdict, 'wrong')
    assert.equal(feedback.demographic.verdict, 'wrong')
    assert.equal(feedback.genres.verdict, 'partial')
    assert.equal(feedback.themes.verdict, 'partial')
    assert.equal(feedback.status.verdict, 'wrong')
    assert.deepEqual(feedback.year, { verdict: 'partial', direction: 'lower' })
    assert.deepEqual(feedback.rarity, { verdict: 'wrong', direction: 'higher' })
    assert.deepEqual(feedback.popularity, { verdict: 'wrong', direction: 'lower' })

    assert.equal(logic.compareWorks(work({ genres: ['Drama'] }), answer).genres.verdict, 'wrong')
    assert.equal(logic.compareWorks(work({ themes: [] }), answer).themes.verdict, 'wrong')
    assert.equal(logic.compareWorks(work({ themes: [] }), work({ themes: [] })).themes.verdict, 'exact')
    assert.equal(logic.compareWorks(work({ demographic: null }), work({ demographic: null })).demographic.verdict, 'exact')
    assert.equal(logic.compareWorks(work({ year: 2005 }), answer).year.verdict, 'wrong')
    assert.equal(logic.compareWorks(work({ rarity: 'LEGENDARY' }), answer).rarity.verdict, 'partial')
    assert.equal(logic.compareWorks(work({ year: null }), work({ year: null })).year.verdict, 'exact')
  })

  it('paliers de popularité, zoom, couleurs vues par les autres', () => {
    assert.deepEqual([0, 49_999, 50_000, 99_999, 100_000, 500_000].map(logic.popularityTier), [0, 0, 1, 2, 3, 4])
    assert.equal(logic.zoomScale(0), 5)
    assert.equal(logic.zoomScale(99), 1)
    assert.ok(logic.ZOOM_STEPS.every((step, index, steps) => index === 0 || step < (steps[index - 1] as number)))
    const focus = logic.zoomFocus(() => 0.5)
    assert.ok(focus.x >= 22 && focus.x <= 78 && focus.y >= 22 && focus.y <= 78)
    assert.deepEqual(logic.trailOf('zoom', null, [], false), ['wrong'])
    assert.equal(logic.trailOf('classic', logic.compareWorks(work(), work()), logic.ATTRIBUTES, true).length, logic.ATTRIBUTES.length)
    assert.equal(logic.closeness(['exact', 'partial', 'wrong']), 3)
  })

  it('gains : plus on trouve vite, plus on gagne ; la série ajoute un bonus plafonné', () => {
    assert.equal(logic.dailyReward(1, 1), 65)
    assert.ok(logic.dailyReward(3, 1) < logic.dailyReward(2, 1))
    assert.equal(logic.dailyReward(40, 1), 25)
    assert.equal(logic.dailyReward(1, 3), 75)
    assert.equal(logic.dailyReward(1, 50), 90)
    assert.deepEqual([1, 2, 3, 4].map((rank) => logic.roomReward(rank, true)), [40, 25, 15, 10])
    assert.equal(logic.roomReward(1, false), 5)
  })

  it('classement : les plus rapides à trouver, puis les plus proches ; égalités partagées', () => {
    const ranked = logic.rankContenders([
      { id: 'lent', solved: true, solvedMs: 9000, attempts: 2, best: 12 },
      { id: 'perdu', solved: false, solvedMs: null, attempts: 6, best: 4 },
      { id: 'rapide', solved: true, solvedMs: 3000, attempts: 5, best: 12 },
      { id: 'proche', solved: false, solvedMs: null, attempts: 6, best: 9 },
      { id: 'jumeau', solved: false, solvedMs: null, attempts: 6, best: 9 },
    ])
    assert.deepEqual(ranked.map((entry) => entry.id), ['rapide', 'lent', 'proche', 'jumeau', 'perdu'])
    assert.deepEqual(ranked.map((entry) => entry.rank), [1, 2, 3, 3, 5])
  })

  it('jour de Paris et minuit suivant (heure d’hiver et d’été)', () => {
    assert.equal(logic.parisDay(new Date('2026-01-15T22:30:00Z')), '2026-01-15')
    assert.equal(logic.parisDay(new Date('2026-01-15T23:30:00Z')), '2026-01-16')
    assert.equal(logic.nextParisMidnight(new Date('2026-01-15T12:00:00Z')).toISOString(), '2026-01-15T23:00:00.000Z')
    assert.equal(logic.nextParisMidnight(new Date('2026-07-15T12:00:00Z')).toISOString(), '2026-07-15T22:00:00.000Z')
    // Veille du passage à l'heure d'été : minuit tombe encore en heure d'hiver.
    assert.equal(logic.nextParisMidnight(new Date('2026-03-28T12:00:00Z')).toISOString(), '2026-03-28T23:00:00.000Z')
  })

  it('seulement des œuvres connues ; complétées par les plus suivies si la sélection manque', async () => {
    const { famousOnly, isFamous } = await import('../src/modules/dle/dle.works.js')
    assert.equal(isFamous('One Piece'), true)
    assert.equal(isFamous('Solo Leveling: Ragnarok'), true)
    assert.equal(isFamous('SPY×FAMILY'), true)
    assert.equal(isFamous('The NPCs in this Village Sim Game Must Be Real!'), false)
    const obscure = Array.from({ length: 100 }, (_, index) => ({ name: `Inconnue ${index}`, popularity: index }))
    const famous = ['One Piece', 'Chainsaw Man', "Frieren: Beyond Journey's End"].map((name) => ({ name, popularity: 0 }))
    const picked = famousOnly([...obscure, ...famous])
    assert.ok(famous.every((work) => picked.includes(work)), 'les célèbres d’abord')
    assert.equal(picked.length, 80)
    assert.ok(picked.includes(obscure[99]!) && !picked.includes(obscure[0]!), 'complétées par les plus suivies')
  })

  it('codes de salon : lisibles, normalisés à la saisie', () => {
    const code = logic.roomCode(Math.random)
    assert.match(code, logic.ROOM_CODE)
    assert.equal(logic.normalizeRoomCode(' ab-c2 3d '), 'ABC23D')
  })
})

/* ---- Énigme du jour ------------------------------------------------------------- */

async function dailyAnswer(mode: 'classic' | 'zoom'): Promise<string> {
  const puzzle = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day: logic.parisDay(new Date()), category: 'manga', mode } } })
  assert.ok(puzzle, 'énigme du jour enregistrée')
  return puzzle.cardId
}

describe('dle — énigme du jour', () => {
  it('visiteur : accueil vierge, mais pas d’énigme du jour ; liste des œuvres pour la saisie', async () => {
    const visitor = await client().request('GET', '/dle')
    assert.equal(visitor.status, 200)
    assert.equal(visitor.body.guest, null)
    assert.equal(visitor.body.stardust, 0)
    assert.equal((await client().request('GET', '/dle/daily/manga/classic')).status, 401)
    assert.equal((await client().request('POST', '/dle/rooms/quick', { mode: 'classic' })).body.error.code, 'guest_required')
    const works = await alice.request('GET', '/dle/works')
    assert.equal(works.status, 200)
    assert.equal(works.body.works.length, 12)
    assert.match(works.body.works[0].search, /alias0/)
  })

  it('classique : la réponse reste secrète, chaque essai est comparé, la victoire paie une fois', async () => {
    const start = await alice.request('GET', '/dle/daily/manga/classic')
    assert.equal(start.status, 200)
    assert.equal(start.body.solved, false)
    assert.equal(start.body.answer, null)
    assert.deepEqual(start.body.guesses, [])
    assert.ok(Date.parse(start.body.nextAt) > Date.now())

    const answer = await dailyAnswer('classic')
    const wrong = ['card-0', 'card-1', 'card-2'].find((id) => id !== answer) as string
    const miss = await alice.request('POST', '/dle/daily/manga/classic/guess', { cardId: wrong })
    assert.equal(miss.status, 200, JSON.stringify(miss.body))
    assert.equal(miss.body.earned, 0)
    assert.equal(miss.body.view.guesses.length, 1)
    assert.equal(miss.body.view.guesses[0].correct, false)
    assert.ok(miss.body.view.guesses[0].feedback.origin.verdict)
    assert.ok(miss.body.view.guesses[0].values.genres)
    // Public et thèmes viennent de la fiche MangaDex ; un tag hors liste blanche (« Long Strip ») n'apparaît jamais.
    const { values } = miss.body.view.guesses[0]
    assert.ok(values.demographic === 'shounen' || values.demographic === null)
    assert.ok(Array.isArray(values.themes) && !values.themes.includes('Long Strip'))
    assert.equal(miss.body.view.answer, null)

    assert.equal((await alice.request('POST', '/dle/daily/manga/classic/guess', { cardId: wrong })).body.error.code, 'already_guessed')
    assert.equal((await alice.request('POST', '/dle/daily/manga/classic/guess', { cardId: 'inconnue' })).body.error.code, 'unknown_work')

    const win = await alice.request('POST', '/dle/daily/manga/classic/guess', { cardId: answer })
    assert.equal(win.status, 200)
    assert.equal(win.body.view.solved, true)
    assert.equal(win.body.view.answer.id, answer)
    assert.equal(win.body.earned, logic.dailyReward(2, 1))
    assert.equal(win.body.balance, win.body.earned)
    assert.equal(win.body.streak, 1)

    const again = await alice.request('POST', '/dle/daily/manga/classic/guess', { cardId: wrong })
    assert.equal(again.status, 409)
    assert.equal(again.body.error.code, 'already_solved')

    const overview = await alice.request('GET', '/dle')
    assert.equal(overview.body.stardust, win.body.earned)
    assert.deepEqual(overview.body.daily.manga.classic, { attempts: 2, solved: true, reward: win.body.earned })
    assert.equal(overview.body.stats.dailyStreak, 1)
    assert.equal(overview.body.stats.dailySolved, 1)
    assert.equal(overview.body.boosterPrice, BOOSTER_PRICE)
  })

  it('même énigme pour tout le monde ; chacun a ses propres essais', async () => {
    const answer = await dailyAnswer('classic')
    const view = await bastien.request('GET', '/dle/daily/manga/classic')
    assert.deepEqual(view.body.guesses, [])
    const win = await bastien.request('POST', '/dle/daily/manga/classic/guess', { cardId: answer })
    assert.equal(win.body.view.solved, true)
    assert.equal(win.body.earned, logic.dailyReward(1, 1))
  })

  it('zoom : un point de mire, une couverture servie sans son adresse, une autre réponse que le classique', async () => {
    const view = await alice.request('GET', '/dle/daily/manga/zoom')
    assert.equal(view.status, 200)
    assert.ok(view.body.focus.x >= 22 && view.body.focus.x <= 78)
    assert.equal(view.body.guesses.length, 0)
    assert.notEqual(await dailyAnswer('zoom'), await dailyAnswer('classic'))
    const zoomMiss = await alice.request('POST', '/dle/daily/manga/zoom/guess', { cardId: (await dailyAnswer('classic')) })
    assert.equal(zoomMiss.body.view.guesses[0].feedback, null)
    // Deux énigmes résolues le même jour : la série ne compte qu'un jour.
    const win = await alice.request('POST', '/dle/daily/manga/zoom/guess', { cardId: await dailyAnswer('zoom') })
    assert.equal(win.body.streak, 1)
  })
})

/* ---- Poussières d'Étoile ---------------------------------------------------------- */

describe('poussières — achat de booster', () => {
  it('solde insuffisant : 409, rien n’est débité', async () => {
    const poor = await chloe.request('POST', '/stardust/booster')
    assert.equal(poor.status, 409)
    assert.equal(poor.body.error.code, 'not_enough_stardust')
    assert.equal(poor.body.error.price, BOOSTER_PRICE)
    assert.equal((await chloe.request('GET', '/stardust')).body.balance, 0)
  })

  it('achat : débit, booster de réserve, historique ; deux achats simultanés ne passent jamais à découvert', async () => {
    await prisma.user.update({ where: { id: chloe.userId }, data: { stardust: BOOSTER_PRICE + 40 } })
    const [first, second] = await Promise.all([chloe.request('POST', '/stardust/booster'), chloe.request('POST', '/stardust/booster')])
    const statuses = [first.status, second.status].sort()
    assert.deepEqual(statuses, [200, 409])
    const bought = first.status === 200 ? first : second
    assert.equal(bought.body.balance, 40)
    assert.equal(bought.body.status.gifted, 1)

    const wallet = await chloe.request('GET', '/stardust')
    assert.equal(wallet.body.balance, 40)
    assert.equal(wallet.body.history[0].reason, 'booster_purchase')
    assert.equal(wallet.body.history[0].amount, -BOOSTER_PRICE)
  })

  it('achat de plusieurs boosters d’un coup : le prix de chacun, autant de boosters de réserve ; 30 au plus', async () => {
    await prisma.user.update({ where: { id: chloe.userId }, data: { stardust: BOOSTER_PRICE * 3 + 5 } })
    const before = (await chloe.request('GET', '/boosters/status')).body.gifted
    const tooMuch = await chloe.request('POST', '/stardust/booster', { quantity: 4 })
    assert.equal(tooMuch.status, 409)
    assert.equal(tooMuch.body.error.price, BOOSTER_PRICE * 4)
    assert.equal((await chloe.request('POST', '/stardust/booster', { quantity: 31 })).status, 400)
    const bought = await chloe.request('POST', '/stardust/booster', { quantity: 3 })
    assert.equal(bought.status, 200)
    assert.equal(bought.body.balance, 5)
    assert.equal(bought.body.quantity, 3)
    assert.equal(bought.body.status.gifted, before + 3)
    const wallet = await chloe.request('GET', '/stardust')
    assert.equal(wallet.body.history[0].amount, -BOOSTER_PRICE * 3)
    assert.equal(wallet.body.history[0].data.quantity, 3)
  })
})

/* ---- Salons ------------------------------------------------------------------------- */

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('dle — salons', () => {
  let code = ''

  it('créer, rejoindre par code (saisie libre), voir les autres arriver en attente longue', async () => {
    const created = await alice.request('POST', '/dle/rooms', { mode: 'classic', visibility: 'private' })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    code = created.body.code
    assert.match(code, logic.ROOM_CODE)
    assert.equal(created.body.phase, 'lobby')
    assert.equal(created.body.hostId, alice.userId)

    // Alice attend un changement ; l'arrivée de Bastien la réveille.
    const waiting = alice.request('GET', `/dle/rooms/${code}?v=${created.body.version}`)
    await wait(50)
    const joined = await bastien.request('POST', `/dle/rooms/${code.toLowerCase().slice(0, 3)}-${code.slice(3)}/join`)
    assert.equal(joined.status, 200, JSON.stringify(joined.body))
    const woke = await waiting
    assert.equal(woke.status, 200)
    assert.ok(woke.body.version > created.body.version)
    assert.deepEqual(woke.body.players.map((player: { name: string }) => player.name), ['Alice', 'Bastien'])
    assert.equal(woke.body.rewarded, true)
    assert.equal(woke.body.players[0].email, undefined)

    assert.equal((await chloe.request('GET', `/dle/rooms/${code}`)).status, 403)
    assert.equal((await bastien.request('POST', `/dle/rooms/${code}/start`)).body.error.code, 'not_host')
    assert.equal((await alice.request('GET', '/dle/rooms/ZZZZZZ')).status, 404)
  })

  it('manche : compte à rebours, progression des autres sans leurs œuvres, classement et gains', async () => {
    const started = await alice.request('POST', `/dle/rooms/${code}/start`)
    assert.equal(started.body.phase, 'countdown')
    assert.equal(started.body.results, null)
    assert.equal((await bastien.request('POST', `/dle/rooms/${code}/guess`, { cardId: 'card-0' })).body.error.code, 'not_started')

    await wait(rooms.COUNTDOWN_MS + 100)
    const answer = rooms.roomAnswerForTests(code) as string
    const wrong = ['card-3', 'card-4', 'card-5'].find((id) => id !== answer) as string

    const miss = await bastien.request('POST', `/dle/rooms/${code}/guess`, { cardId: wrong })
    assert.equal(miss.status, 200, JSON.stringify(miss.body))
    assert.equal(miss.body.phase, 'playing')
    assert.equal(miss.body.mine.guesses[0].work.id, wrong)

    // Alice voit les couleurs de l'essai de Bastien, jamais l'œuvre.
    const seen = await alice.request('GET', `/dle/rooms/${code}`)
    const opponent = seen.body.players.find((player: { id: string }) => player.id === bastien.userId)
    assert.equal(opponent.trail.length, 1)
    assert.equal(opponent.trail[0].length, logic.ATTRIBUTES.length)
    assert.ok(!JSON.stringify(seen.body).includes(answer), 'la réponse ne fuit pas')
    assert.ok(!JSON.stringify(seen.body.players).includes(wrong), 'les œuvres des autres ne fuient pas')

    const balanceBefore = (await alice.request('GET', '/stardust')).body.balance
    const win = await alice.request('POST', `/dle/rooms/${code}/guess`, { cardId: answer })
    assert.equal(win.body.mine.done, true)
    assert.equal(win.body.phase, 'playing')
    const giveUp = await bastien.request('POST', `/dle/rooms/${code}/forfeit`)
    assert.equal(giveUp.body.phase, 'results')
    const { standings, answer: revealed } = giveUp.body.results
    assert.equal(revealed.id, answer)
    assert.deepEqual(standings.map((entry: { id: string }) => entry.id), [alice.userId, bastien.userId])
    assert.equal(standings[0].reward, 40)
    assert.equal(standings[1].reward, 5)
    assert.equal((await alice.request('GET', '/stardust')).body.balance, balanceBefore + 40)
    const stats = (await alice.request('GET', '/dle')).body.stats
    assert.equal(stats.roomsPlayed, 1)
    assert.equal(stats.roomsWon, 1)
  })

  it('revanche : retour au salon d’attente ; partir transmet l’hôte ; le dernier ferme le salon', async () => {
    assert.equal((await bastien.request('POST', `/dle/rooms/${code}/rematch`)).body.error.code, 'not_host')
    const rematch = await alice.request('POST', `/dle/rooms/${code}/rematch`)
    assert.equal(rematch.body.phase, 'lobby')
    assert.deepEqual(rematch.body.mine.guesses, [])

    assert.equal((await alice.request('POST', `/dle/rooms/${code}/leave`)).status, 204)
    const after = await bastien.request('GET', `/dle/rooms/${code}`)
    assert.equal(after.body.hostId, bastien.userId)
    assert.equal(after.body.players.length, 1)
    await bastien.request('POST', `/dle/rooms/${code}/leave`)
    assert.equal((await bastien.request('GET', `/dle/rooms/${code}`)).status, 404)
  })

  it('partie rapide : rejoint le salon public qui attend dans ce mode, sinon en ouvre un', async () => {
    const first = await alice.request('POST', '/dle/rooms/quick', { mode: 'zoom' })
    assert.equal(first.body.visibility, 'public')
    const second = await bastien.request('POST', '/dle/rooms/quick', { mode: 'zoom' })
    assert.equal(second.body.code, first.body.code)
    assert.equal(second.body.autoStartAt, undefined, 'pas de départ automatique : l’hôte décide')
    const other = await chloe.request('POST', '/dle/rooms/quick', { mode: 'classic' })
    assert.notEqual(other.body.code, first.body.code)
    // Un compte n'est que dans un salon : en rejoindre un autre quitte le premier.
    await chloe.request('POST', `/dle/rooms/${first.body.code}/join`)
    assert.equal((await chloe.request('GET', `/dle/rooms/${other.body.code}`)).status, 404)
    assert.equal((await alice.request('GET', '/dle')).body.currentRoom, first.body.code)
    // Pas de couverture avant le départ.
    assert.equal((await alice.request('GET', `/dle/rooms/${first.body.code}/image`)).status, 404)
  })
})

/* ---- Naruto ------------------------------------------------------------------------- */

describe('dle — Naruto', () => {
  it('logique : ensembles (affiliation, nature, rôle), arc de première apparition avec sens', async () => {
    const { NARUTO_CHARACTERS, ARCS, compareCharacters } = await import('../src/modules/dle/characters/naruto.characters.js')
    const { nameKey } = await import('../src/modules/dle/portraits/portraits.source.js')
    const find = (id: string) => NARUTO_CHARACTERS.find((character) => character.id === id)!
    const feedback = compareCharacters(find('sasuke'), find('naruto'))
    assert.equal(feedback.affiliation.verdict, 'partial')
    assert.equal(feedback.nature.verdict, 'wrong')
    assert.equal(feedback.role.verdict, 'partial')
    assert.equal(feedback.gender.verdict, 'exact')
    assert.equal(feedback.status.verdict, 'exact')
    assert.equal(feedback.debut.verdict, 'exact')
    assert.deepEqual(compareCharacters(find('itachi'), find('naruto')).debut, { verdict: 'wrong', direction: 'lower' })
    assert.deepEqual(compareCharacters(find('naruto'), find('zabuza')).debut, { verdict: 'partial', direction: 'higher' })
    assert.equal(compareCharacters(find('rock-lee'), find('tenten')).nature.verdict, 'exact', 'deux natures vides : identiques')

    // Fiches cohérentes : ids uniques, arcs connus.
    assert.equal(new Set(NARUTO_CHARACTERS.map((character) => character.id)).size, NARUTO_CHARACTERS.length)
    assert.ok(NARUTO_CHARACTERS.every((character) => (ARCS as readonly string[]).includes(character.debut)))
    // Romanisations de MyAnimeList.
    assert.equal(nameKey('Hyuuga, Neji'), nameKey('Neji Hyuga'))
    assert.equal(nameKey('Oonoki'), nameKey('Onoki'))
    assert.equal(nameKey('Akimichi, Chouji'), nameKey('Choji Akimichi'))
  })

  it('énigme classique du jour, propre à la catégorie ; gains et série communs', async () => {
    const works = await alice.request('GET', '/dle/works?category=naruto')
    assert.equal(works.status, 200)
    const nagato = works.body.works.find((work: { id: string }) => work.id === 'nagato')
    assert.match(nagato.search, /pain/)
    assert.equal(nagato.rarity, null)

    const view = await alice.request('GET', '/dle/daily/naruto/classic')
    assert.equal(view.status, 200, JSON.stringify(view.body))
    assert.equal(view.body.category, 'naruto')
    const puzzle = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day: logic.parisDay(new Date()), category: 'naruto', mode: 'classic' } } })
    assert.ok(puzzle)
    const wrong = ['naruto', 'sasuke'].find((id) => id !== puzzle.cardId) as string
    const miss = await alice.request('POST', '/dle/daily/naruto/classic/guess', { cardId: wrong })
    assert.deepEqual(Object.keys(miss.body.view.guesses[0].feedback), ['affiliation', 'nature', 'role', 'gender', 'hair', 'status', 'debut'])
    assert.ok(Array.isArray(miss.body.view.guesses[0].values.affiliation))
    assert.equal((await alice.request('POST', '/dle/daily/naruto/classic/guess', { cardId: 'card-0' })).body.error.code, 'unknown_work')

    const before = (await alice.request('GET', '/stardust')).body.balance
    const win = await alice.request('POST', '/dle/daily/naruto/classic/guess', { cardId: puzzle.cardId })
    assert.equal(win.body.view.solved, true)
    assert.ok(win.body.earned > 0)
    assert.equal(win.body.balance, before + win.body.earned)
    const overview = (await alice.request('GET', '/dle')).body
    assert.equal(overview.daily.naruto.classic.solved, true)
    assert.equal(overview.daily.naruto.zoom.solved, false)
    assert.equal(overview.daily.manga.classic.solved, true)
  })

  it('portrait : seulement les personnages qui en ont un, image servie sans son adresse', async () => {
    const view = await bastien.request('GET', '/dle/daily/naruto/zoom')
    assert.equal(view.status, 200, JSON.stringify(view.body))
    assert.ok(view.body.focus)
    const puzzle = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day: logic.parisDay(new Date()), category: 'naruto', mode: 'zoom' } } })
    assert.ok(['naruto', 'sasuke', 'neji', 'kankuro', 'killer-b'].includes(puzzle!.cardId), puzzle!.cardId)
    const image = await bastien.send('GET', '/dle/daily/naruto/zoom/image')
    assert.equal(image.status, 200)
    assert.equal(image.headers.get('content-type'), 'image/jpeg')
    assert.equal((await bastien.send('GET', '/dle/characters/naruto/neji/image')).status, 200)
    assert.equal((await bastien.send('GET', '/dle/characters/naruto/madara/image')).status, 404, 'pas de portrait : 404')
    assert.equal((await bastien.send('GET', '/dle/characters/manga/card-0/image')).status, 404, 'pas une catégorie de personnages')
  })

  it('l’image de l’énigme n’est jamais la vignette de la saisie : une autre image du personnage', async () => {
    const { narutoPortraits } = await import('../src/modules/dle/dle.games.js')
    const puzzle = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day: logic.parisDay(new Date()), category: 'naruto', mode: 'zoom' } } })
    const id = puzzle!.cardId
    const thumbnail = Buffer.from(await (await bastien.send('GET', `/dle/characters/naruto/${id}/image`)).arrayBuffer()).toString('latin1')
    assert.match(thumbnail, /characters\/1\//, 'la vignette : le portrait principal')
    // Les galeries se chargent en tâche de fond, après les portraits.
    // L'image d'origine de l'énigme (le joueur, lui, n'en reçoit que le détail zoomé, cf. plus bas).
    const { gameOf } = await import('../src/modules/dle/dle.games.js')
    const daily = await import('../src/modules/dle/dle.daily.js')
    const day = logic.parisDay(new Date())
    const original = async () => (await gameOf('naruto').image(await daily.puzzleEntity(day, 'naruto', 'zoom'), daily.puzzleSeed(day, 'naruto', 'zoom'))).body.toString('latin1')
    let served = ''
    for (let attempt = 0; attempt < 40 && !/characters\/2\//.test(served); attempt += 1) {
      await new Promise((done) => setTimeout(done, 150))
      served = await original()
    }
    assert.match(served, /characters\/2\/\d+[ab]\.jpg/, 'une image de la galerie')
    assert.notEqual(served, thumbnail)
    // Même graine, même image : tous les joueurs voient la même énigme (au même cran, les mêmes octets).
    const [forBastien, forChloe] = await Promise.all([bastien, chloe].map(async (player) => Buffer.from(await (await player.send('GET', '/dle/daily/naruto/zoom/image')).arrayBuffer())))
    const bastienErrors = (await bastien.request('GET', '/dle/daily/naruto/zoom')).body.guesses.length
    const chloeErrors = (await chloe.request('GET', '/dle/daily/naruto/zoom')).body.guesses.length
    if (bastienErrors === chloeErrors) assert.ok(forBastien.equals(forChloe))
    assert.ok((await narutoPortraits.charactersWithPuzzleImage()).has(id))
  })

  it('partie rapide : jamais deux catégories dans le même salon', async () => {
    const first = await chloe.request('POST', '/dle/rooms/quick', { category: 'naruto', mode: 'classic' })
    assert.equal(first.body.category, 'naruto')
    const second = await bastien.request('POST', '/dle/rooms/quick', { category: 'naruto', mode: 'classic' })
    assert.equal(second.body.code, first.body.code)
    const manga = await alice.request('POST', '/dle/rooms/quick', { category: 'manga', mode: 'classic' })
    assert.notEqual(manga.body.code, first.body.code)
    assert.equal(manga.body.category, 'manga')
  })
})

/* ---- One Piece ---------------------------------------------------------------------- */

describe('dle — One Piece', () => {
  it('logique : primes par paliers avec sens, fruits et haki par ensembles', async () => {
    const { ONEPIECE_CHARACTERS, ONEPIECE_ARCS, bountyTier, compareOnePiece } = await import('../src/modules/dle/characters/onepiece.characters.js')
    const find = (id: string) => ONEPIECE_CHARACTERS.find((character) => character.id === id)!
    assert.deepEqual([null, 1000, 100_000_000, 999_000_000, 1_000_000_000, 5_000_000_000].map(bountyTier), [0, 1, 2, 3, 4, 5])
    const feedback = compareOnePiece(find('zoro'), find('luffy'))
    assert.equal(feedback.affiliation.verdict, 'exact')
    assert.equal(feedback.fruit.verdict, 'wrong')
    assert.equal(feedback.haki.verdict, 'exact')
    assert.deepEqual(feedback.bounty, { verdict: 'partial', direction: 'higher' })
    assert.equal(feedback.origin.verdict, 'exact')
    assert.equal(feedback.debut.verdict, 'exact')
    assert.equal(compareOnePiece(find('blackbeard'), find('ace')).fruit.verdict, 'partial', 'deux fruits, dont un logia')
    assert.equal(new Set(ONEPIECE_CHARACTERS.map((character) => character.id)).size, ONEPIECE_CHARACTERS.length)
    assert.ok(ONEPIECE_CHARACTERS.every((character) => (ONEPIECE_ARCS as readonly string[]).includes(character.debut)))
  })

  it('énigme classique et portrait du jour, propres à la catégorie', async () => {
    const classic = await chloe.request('GET', '/dle/daily/onepiece/classic')
    assert.equal(classic.status, 200, JSON.stringify(classic.body))
    const day = logic.parisDay(new Date())
    const puzzle = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day, category: 'onepiece', mode: 'classic' } } })
    const wrong = ['luffy', 'zoro'].find((id) => id !== puzzle!.cardId) as string
    const miss = await chloe.request('POST', '/dle/daily/onepiece/classic/guess', { cardId: wrong })
    assert.deepEqual(Object.keys(miss.body.view.guesses[0].feedback), ['affiliation', 'fruit', 'haki', 'bounty', 'hair', 'origin', 'debut'])
    assert.equal(typeof miss.body.view.guesses[0].values.bounty, 'number')

    const portrait = await chloe.request('GET', '/dle/daily/onepiece/zoom')
    assert.equal(portrait.status, 200, JSON.stringify(portrait.body))
    const zoom = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day, category: 'onepiece', mode: 'zoom' } } })
    assert.ok(['luffy', 'zoro', 'nami'].includes(zoom!.cardId), zoom!.cardId)
    assert.equal((await chloe.request('GET', '/dle')).body.daily.onepiece.classic.attempts, 1)
  })
})

/* ---- JoJo ------------------------------------------------------------------------------ */

describe('dle — JoJo', () => {
  it('logique : pouvoirs par ensembles, partie avec sens ; romanisations de MyAnimeList', async () => {
    const { JOJO_CHARACTERS, compareJojo } = await import('../src/modules/dle/characters/jojo.characters.js')
    const { nameKey } = await import('../src/modules/dle/portraits/portraits.source.js')
    const find = (id: string) => JOJO_CHARACTERS.find((character) => character.id === id)!
    const feedback = compareJojo(find('jotaro'), find('dio'))
    assert.equal(feedback.power.verdict, 'partial')
    assert.equal(feedback.stand.verdict, 'exact')
    assert.equal(feedback.role.verdict, 'wrong')
    assert.deepEqual(feedback.debut, { verdict: 'wrong', direction: 'lower' })
    assert.deepEqual(compareJojo(find('josuke'), find('jotaro')).debut, { verdict: 'partial', direction: 'lower' })
    assert.equal(new Set(JOJO_CHARACTERS.map((character) => character.id)).size, JOJO_CHARACTERS.length)
    assert.equal(nameKey('Kuujou, Joutarou'), nameKey('Jotaro Kujo'))
    // Le Josuke de JoJolion ne prend jamais le portrait de celui de la partie 4.
    assert.notEqual(nameKey(find('gappy').name), nameKey('Higashikata, Jousuke'))
  })

  it('énigme classique et portrait du jour', async () => {
    const classic = await chloe.request('GET', '/dle/daily/jojo/classic')
    assert.equal(classic.status, 200, JSON.stringify(classic.body))
    const portrait = await chloe.request('GET', '/dle/daily/jojo/zoom')
    assert.equal(portrait.status, 200, JSON.stringify(portrait.body))
    const zoom = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day: logic.parisDay(new Date()), category: 'jojo', mode: 'zoom' } } })
    assert.ok(['jotaro', 'giorno'].includes(zoom!.cardId), zoom!.cardId)
    assert.equal((await chloe.send('GET', '/dle/characters/jojo/jotaro/image')).status, 200)
  })
})

/* ---- VERSUS / COOP, invités, 10 joueurs ----------------------------------------------- */

describe('dle — invités, COOP, 10 joueurs', () => {
  it('salons de 10 joueurs au plus ; l’hôte choisit VERSUS ou COOP dans la salle d’attente', async () => {
    assert.equal(rooms.MAX_PLAYERS, 10)
    const created = await alice.request('POST', '/dle/rooms', { mode: 'classic', kind: 'coop' })
    assert.equal(created.body.kind, 'coop')
    assert.equal(created.body.maxPlayers, 10)
    const code = created.body.code
    await bastien.request('POST', `/dle/rooms/${code}/join`)
    assert.equal((await bastien.request('POST', `/dle/rooms/${code}/kind`, { kind: 'versus' })).body.error.code, 'not_host')
    assert.equal((await alice.request('POST', `/dle/rooms/${code}/kind`, { kind: 'versus' })).body.kind, 'versus')
    assert.equal((await alice.request('POST', `/dle/rooms/${code}/kind`, { kind: 'coop' })).body.kind, 'coop')
  })

  it('COOP : grille commune avec l’auteur de chaque essai, victoire collective', async () => {
    const code = (await alice.request('GET', '/dle')).body.currentRoom as string
    await alice.request('POST', `/dle/rooms/${code}/start`)
    await wait(rooms.COUNTDOWN_MS + 100)
    const answer = rooms.roomAnswerForTests(code) as string
    const wrong = ['card-6', 'card-7', 'card-8'].find((id) => id !== answer) as string

    const miss = await bastien.request('POST', `/dle/rooms/${code}/guess`, { cardId: wrong })
    assert.equal(miss.status, 200, JSON.stringify(miss.body))
    // Alice voit l'essai de Bastien sur la grille commune, avec son auteur ; elle ne peut pas le reproposer.
    const seen = await alice.request('GET', `/dle/rooms/${code}`)
    assert.equal(seen.body.mine.guesses.length, 1)
    assert.equal(seen.body.mine.guesses[0].work.id, wrong)
    assert.equal(seen.body.mine.guesses[0].by, bastien.userId)
    assert.equal(seen.body.mine.guesses[0].byName, 'Bastien')
    assert.equal((await alice.request('POST', `/dle/rooms/${code}/guess`, { cardId: wrong })).body.error.code, 'already_guessed')

    const win = await alice.request('POST', `/dle/rooms/${code}/guess`, { cardId: answer })
    assert.equal(win.body.phase, 'results')
    const { standings } = win.body.results
    assert.ok(standings.every((entry: { solved: boolean; rank: number }) => entry.solved && entry.rank === 1), 'tout le monde gagne')
    assert.deepEqual(standings.map((entry: { reward: number }) => entry.reward), [rooms.COOP_WIN_REWARD, rooms.COOP_WIN_REWARD])
    await alice.request('POST', `/dle/rooms/${code}/leave`)
    await bastien.request('POST', `/dle/rooms/${code}/leave`)
  })

  it('invité : un pseudo suffit ; ses Poussières sont un reçu signé, échangé une seule fois par un compte', async () => {
    const guest = client()
    const named = await guest.request('POST', '/dle/guest', { name: '  Zorro<script>  ' })
    assert.equal(named.status, 200)
    assert.match(named.body.guest.id, /^guest_/)
    assert.equal(named.body.guest.name, 'Zorroscript')
    assert.equal((await guest.request('GET', '/dle')).body.guest.name, 'Zorroscript')
    assert.equal((await guest.request('GET', '/dle/daily/manga/classic')).status, 401, 'pas d’énigme du jour sans compte')

    const room = await guest.request('POST', '/dle/rooms', { mode: 'classic' })
    assert.equal(room.status, 201, JSON.stringify(room.body))
    const code = room.body.code
    await chloe.request('POST', `/dle/rooms/${code}/join`)
    const lobby = await chloe.request('GET', `/dle/rooms/${code}`)
    assert.deepEqual(lobby.body.players.map((player: { name: string }) => player.name), ['Zorroscript', 'Chloé'])

    await guest.request('POST', `/dle/rooms/${code}/start`)
    await wait(rooms.COUNTDOWN_MS + 100)
    const answer = rooms.roomAnswerForTests(code) as string
    await guest.request('POST', `/dle/rooms/${code}/guess`, { cardId: answer })
    const done = await chloe.request('POST', `/dle/rooms/${code}/forfeit`)
    assert.equal(done.body.phase, 'results')
    assert.equal(done.body.results.receipt, null, 'un compte n’a pas de reçu : ses gains sont déjà en base')
    const final = await guest.request('GET', `/dle/rooms/${code}`)
    const receipt = final.body.results.receipt as string
    assert.ok(receipt)
    assert.equal(final.body.results.standings[0].guest, true)
    assert.equal(final.body.results.standings[0].reward, 40)

    const before = (await chloe.request('GET', '/stardust')).body.balance
    const claimed = await chloe.request('POST', '/stardust/claim', { receipts: [receipt, receipt, `${receipt}x`, 'nimporte.quoi'] })
    assert.equal(claimed.body.credited, 40, 'un reçu compte une fois ; un reçu falsifié, jamais')
    assert.equal(claimed.body.balance, before + 40)
    assert.equal((await alice.request('POST', '/stardust/claim', { receipts: [receipt] })).body.credited, 0, 'déjà échangé, même par un autre compte')
  })

  it('reçus : falsifiés ou périmés, refusés ; plafond par compte', async () => {
    const guests = await import('../src/modules/dle/dle.guests.js')
    const token = guests.signReceipt(30)
    assert.equal(guests.readReceipt(token)?.a, 30)
    const [payload, signature] = token.split('.')
    const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), a: 99 })).toString('base64url')}.${signature}`
    assert.equal(guests.readReceipt(forged), null)
    assert.equal(guests.readReceipt(guests.signReceipt(30, Date.now() - 15 * 24 * 60 * 60 * 1000)), null)
    const many = Array.from({ length: 12 }, () => guests.signReceipt(40))
    const claimed = await bastien.request('POST', '/stardust/claim', { receipts: many })
    assert.equal(claimed.body.credited, guests.GUEST_CLAIM_CAP)
  })
})

describe('dle — réglages de l’hôte', () => {
  it('l’hôte change d’univers sans recréer le salon : en salle d’attente et après une partie, jamais en pleine manche', async () => {
    const created = await alice.request('POST', '/dle/rooms', { category: 'naruto', modes: ['classic'] })
    const code = created.body.code
    assert.equal(created.body.category, 'naruto')
    await bastien.request('POST', `/dle/rooms/${code}/join`)
    assert.equal((await bastien.request('POST', `/dle/rooms/${code}/settings`, { category: 'onepiece' })).body.error.code, 'not_host')
    assert.equal((await alice.request('POST', `/dle/rooms/${code}/settings`, { category: 'inconnu' })).status, 400)
    const onePiece = await alice.request('POST', `/dle/rooms/${code}/settings`, { category: 'onepiece' })
    assert.equal(onePiece.body.category, 'onepiece')
    assert.equal((await bastien.request('GET', `/dle/rooms/${code}`)).body.category, 'onepiece', 'les autres joueurs suivent')

    const { ONEPIECE_CHARACTERS } = await import('../src/modules/dle/characters/onepiece.characters.js')
    const { JJK_CHARACTERS } = await import('../src/modules/dle/characters/jjk.characters.js')
    await alice.request('POST', `/dle/rooms/${code}/start`)
    assert.ok(ONEPIECE_CHARACTERS.some((character) => character.id === rooms.roomAnswerForTests(code)), 'la réponse vient de One Piece')
    assert.equal((await alice.request('POST', `/dle/rooms/${code}/settings`, { category: 'jjk' })).body.error.code, 'room_started', 'pas en pleine manche')

    await alice.request('POST', `/dle/rooms/${code}/forfeit`)
    const ended = await bastien.request('POST', `/dle/rooms/${code}/forfeit`)
    assert.equal(ended.body.phase, 'results')
    // Après la partie : on change d'univers, et la revanche se joue dans le nouvel univers.
    const jjk = await alice.request('POST', `/dle/rooms/${code}/settings`, { category: 'jjk', modes: ['classic'] })
    assert.equal(jjk.body.category, 'jjk')
    assert.equal((await alice.request('POST', `/dle/rooms/${code}/rematch`)).body.phase, 'lobby')
    assert.equal((await alice.request('GET', `/dle/rooms/${code}`)).body.category, 'jjk')
    await alice.request('POST', `/dle/rooms/${code}/start`)
    assert.ok(JJK_CHARACTERS.some((character) => character.id === rooms.roomAnswerForTests(code)), 'la réponse vient de Jujutsu Kaisen')
    await alice.request('POST', `/dle/rooms/${code}/leave`)
    await bastien.request('POST', `/dle/rooms/${code}/leave`)
  })

  it('essais illimités par défaut ; l’hôte règle les essais et la durée, les autres non', async () => {
    const created = await alice.request('POST', '/dle/rooms', { mode: 'classic' })
    assert.equal(created.body.maxGuesses, null)
    assert.equal(created.body.roundSeconds, 180)
    const code = created.body.code
    await bastien.request('POST', `/dle/rooms/${code}/join`)
    assert.equal((await bastien.request('POST', `/dle/rooms/${code}/settings`, { maxGuesses: 5 })).body.error.code, 'not_host')
    const set = await alice.request('POST', `/dle/rooms/${code}/settings`, { maxGuesses: 5, roundSeconds: 600 })
    assert.equal(set.body.maxGuesses, 5)
    assert.equal(set.body.roundSeconds, 600)
    assert.equal((await alice.request('POST', `/dle/rooms/${code}/settings`, { roundSeconds: 7 })).status, 400)
    assert.equal((await alice.request('POST', `/dle/rooms/${code}/settings`, { maxGuesses: null })).body.maxGuesses, null)
    await alice.request('POST', `/dle/rooms/${code}/leave`)
    await bastien.request('POST', `/dle/rooms/${code}/leave`)
  })
})

describe('dle — plusieurs formats à la suite', () => {
  it('Classique puis Couverture : la manche suivante part seule, puis le classement général', async () => {
    rooms.ROOM_TIMING.intermissionMs = 200
    const created = await alice.request('POST', '/dle/rooms', { modes: ['zoom', 'classic'] })
    assert.deepEqual(created.body.modes, ['classic', 'zoom'], 'toujours Classique d’abord')
    const code = created.body.code
    await bastien.request('POST', `/dle/rooms/${code}/join`)
    await alice.request('POST', `/dle/rooms/${code}/start`)

    // Manche 1 : Classique. Alice trouve, Bastien abandonne.
    await wait(rooms.COUNTDOWN_MS + 100)
    let view = await alice.request('GET', `/dle/rooms/${code}`)
    assert.equal(view.body.mode, 'classic')
    assert.equal(view.body.stage, 0)
    await alice.request('POST', `/dle/rooms/${code}/guess`, { cardId: rooms.roomAnswerForTests(code) })
    view = await bastien.request('POST', `/dle/rooms/${code}/forfeit`)
    assert.equal(view.body.phase, 'results')
    assert.ok(view.body.nextStageAt, 'la manche suivante est annoncée')
    assert.equal(view.body.results.overall, null)
    assert.equal((await alice.request('POST', `/dle/rooms/${code}/rematch`)).body.error.code, 'room_started', 'pas de revanche avant la fin')

    // Manche 2 : Couverture, d'elle-même. Bastien trouve, Alice abandonne.
    await wait(300 + rooms.COUNTDOWN_MS + 100)
    view = await bastien.request('GET', `/dle/rooms/${code}`)
    assert.equal(view.body.mode, 'zoom')
    assert.equal(view.body.stage, 1)
    assert.equal(view.body.phase, 'playing')
    await bastien.request('POST', `/dle/rooms/${code}/guess`, { cardId: rooms.roomAnswerForTests(code) })
    view = await alice.request('POST', `/dle/rooms/${code}/forfeit`)
    assert.equal(view.body.phase, 'results')
    assert.equal(view.body.nextStageAt, null)
    const overall = view.body.results.overall as { id: string; points: number; solved: number; rank: number }[]
    assert.equal(overall.length, 2)
    assert.deepEqual(overall.map((entry) => [entry.points, entry.solved, entry.rank]), [[3, 1, 1], [3, 1, 1]], 'une manche chacun : égalité')

    // Revanche : retour au salon d'attente, première manche.
    const again = await alice.request('POST', `/dle/rooms/${code}/rematch`)
    assert.equal(again.body.phase, 'lobby')
    assert.equal(again.body.mode, 'classic')
    await alice.request('POST', `/dle/rooms/${code}/leave`)
    await bastien.request('POST', `/dle/rooms/${code}/leave`)
  })
})

describe('dle — Pixels', () => {
  it('énigme du jour propre au format, image servie sans son adresse, gains comme les autres', async () => {
    assert.deepEqual(logic.trailOf('pixel', null, [], true), ['exact'])
    for (const category of ['manga', 'naruto'] as const) {
      const view = await chloe.request('GET', `/dle/daily/${category}/pixel`)
      assert.equal(view.status, 200, JSON.stringify(view.body))
      assert.equal(view.body.mode, 'pixel')
      assert.equal(view.body.focus, null, 'pas de point de mire : on affine, on ne zoome pas')
    }
    // Portrait (les couvertures MangaDex ne sont pas simulées par le banc d'essai).
    assert.equal((await chloe.send('GET', '/dle/daily/naruto/pixel/image')).status, 200)
    // Anti-triche : le serveur n'envoie que les gros pixels du cran mérité — jamais l'image nette,
    // quoi que demande l'adresse (`step=done` sans avoir trouvé ne change rien).
    const pixelSize = async (query = '') => sharp(Buffer.from(await (await chloe.send('GET', `/dle/daily/naruto/pixel/image${query}`)).arrayBuffer())).metadata()
    const start = await pixelSize('?step=done')
    assert.deepEqual([start.width, start.height, start.format], [8, 11, 'png'])
    const answerId = (await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day: logic.parisDay(new Date()), category: 'naruto', mode: 'pixel' } } }))!.cardId
    const wrong = ['naruto', 'sasuke', 'neji', 'kankuro', 'killer-b'].find((id) => id !== answerId)!
    assert.equal((await chloe.request('POST', '/dle/daily/naruto/pixel/guess', { cardId: wrong })).status, 200)
    assert.equal((await pixelSize('?step=1')).width, 10, 'une erreur : un cran plus fin')
    // Zoom : seulement le détail, à la taille du cadre.
    const zoomed = await sharp(Buffer.from(await (await chloe.send('GET', '/dle/daily/naruto/zoom/image?step=done')).arrayBuffer())).metadata()
    assert.deepEqual([zoomed.width, zoomed.height], [480, 640])
    assert.equal((await chloe.send('GET', '/dle/daily/manga/classic/image')).status, 400, 'le classique n’a pas d’image')
    const puzzle = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day: logic.parisDay(new Date()), category: 'naruto', mode: 'pixel' } } })
    assert.ok(['naruto', 'sasuke', 'neji', 'kankuro', 'killer-b'].includes(puzzle!.cardId), 'seulement des personnages qui ont un portrait')
    const win = await chloe.request('POST', '/dle/daily/naruto/pixel/guess', { cardId: puzzle!.cardId })
    assert.ok(win.body.earned > 0)
    assert.equal((await chloe.request('GET', '/dle')).body.daily.naruto.pixel.solved, true)
    // Trouvé : l'image nette.
    const { gameOf } = await import('../src/modules/dle/dle.games.js')
    const daily = await import('../src/modules/dle/dle.daily.js')
    const day = logic.parisDay(new Date())
    const original = await sharp((await gameOf('naruto').image(await daily.puzzleEntity(day, 'naruto', 'pixel'), daily.puzzleSeed(day, 'naruto', 'pixel'))).body).metadata()
    assert.equal((await pixelSize('?step=done')).width, original.width, 'trouvée : l’image entière')
  })

  it('salons : les Pixels se jouent après Classique et Couverture, toujours dans cet ordre', async () => {
    const created = await alice.request('POST', '/dle/rooms', { modes: ['pixel', 'classic'] })
    assert.deepEqual(created.body.modes, ['classic', 'pixel'])
    const all = await alice.request('POST', `/dle/rooms/${created.body.code}/settings`, { modes: ['pixel', 'zoom', 'classic'] })
    assert.deepEqual(all.body.modes, ['classic', 'zoom', 'pixel'])
    await alice.request('POST', `/dle/rooms/${created.body.code}/leave`)
  })
})

describe('dle — Jujutsu Kaisen', () => {
  it('logique : grades et arcs ordonnés avec sens, affiliations par ensembles ; romanisations', async () => {
    const { JJK_CHARACTERS, JJK_ARCS, compareJjk } = await import('../src/modules/dle/characters/jjk.characters.js')
    const { nameKey } = await import('../src/modules/dle/portraits/portraits.source.js')
    const find = (id: string) => JJK_CHARACTERS.find((character) => character.id === id)!
    const feedback = compareJjk(find('megumi'), find('maki'))
    assert.equal(feedback.affiliation.verdict, 'exact', 'Tokyo et le clan Zen’in, tous les deux')
    assert.deepEqual(feedback.grade, { verdict: 'wrong', direction: 'lower' })
    assert.equal(feedback.gender.verdict, 'wrong')
    assert.deepEqual(feedback.debut, { verdict: 'partial', direction: 'lower' })
    assert.deepEqual(compareJjk(find('nanami'), find('gojo')).grade, { verdict: 'partial', direction: 'higher' })
    assert.equal(new Set(JJK_CHARACTERS.map((character) => character.id)).size, JJK_CHARACTERS.length)
    assert.ok(JJK_CHARACTERS.every((character) => (JJK_ARCS as readonly string[]).includes(character.debut)))
    assert.equal(nameKey('Itadori, Yuuji'), nameKey('Yuji Itadori'))
    assert.equal(nameKey("Zen'in, Maki"), nameKey("Zen'in Maki"))
  })

  it('énigmes du jour : classique, et pixels parmi les personnages qui ont un portrait', async () => {
    const classic = await chloe.request('GET', '/dle/daily/jjk/classic')
    assert.equal(classic.status, 200, JSON.stringify(classic.body))
    const pixel = await chloe.request('GET', '/dle/daily/jjk/pixel')
    assert.equal(pixel.status, 200, JSON.stringify(pixel.body))
    const puzzle = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day: logic.parisDay(new Date()), category: 'jjk', mode: 'pixel' } } })
    assert.ok(['yuji', 'gojo', 'maki'].includes(puzzle!.cardId), puzzle!.cardId)
    assert.equal((await chloe.send('GET', '/dle/characters/jjk/gojo/image')).status, 200)
    assert.ok('jjk' in (await chloe.request('GET', '/dle')).body.daily)
  })
})


describe('dle — Dragon Ball et My Hero Academia', () => {
  it('logique Dragon Ball : transformations et affiliations par ensembles, sagas ordonnées avec sens', async () => {
    const { DRAGONBALL_CHARACTERS, DRAGONBALL_SAGAS, compareDragonBall } = await import('../src/modules/dle/characters/dragonball.characters.js')
    const { nameKey } = await import('../src/modules/dle/portraits/portraits.source.js')
    const find = (id: string) => DRAGONBALL_CHARACTERS.find((character) => character.id === id)!
    const feedback = compareDragonBall(find('vegeta'), find('goku'))
    assert.equal(feedback.race.verdict, 'exact')
    assert.equal(feedback.forms.verdict, 'partial', 'Super Saiyan en commun, pas l’Ultra Instinct')
    assert.equal(feedback.affiliation.verdict, 'partial')
    assert.deepEqual(feedback.debut, { verdict: 'wrong', direction: 'lower' })
    assert.deepEqual(compareDragonBall(find('krillin'), find('tao')).debut, { verdict: 'partial', direction: 'higher' })
    assert.deepEqual(compareDragonBall(find('krillin'), find('tien')).debut, { verdict: 'wrong', direction: 'higher' })
    assert.equal(compareDragonBall(find('krillin'), find('yamcha')).forms.verdict, 'exact', 'aucune transformation, ni l’un ni l’autre')
    assert.equal(new Set(DRAGONBALL_CHARACTERS.map((character) => character.id)).size, DRAGONBALL_CHARACTERS.length)
    assert.ok(DRAGONBALL_CHARACTERS.length >= 60)
    assert.ok(DRAGONBALL_CHARACTERS.every((character) => (DRAGONBALL_SAGAS as readonly string[]).includes(character.debut)))
    assert.equal(nameKey('Son, Gokuu'), nameKey('Son Goku'))
  })

  it('logique My Hero Academia : type d’Alter, statut, arcs ordonnés avec sens', async () => {
    const { MHA_CHARACTERS, MHA_ARCS, compareMha } = await import('../src/modules/dle/characters/mha.characters.js')
    const { nameKey } = await import('../src/modules/dle/portraits/portraits.source.js')
    const find = (id: string) => MHA_CHARACTERS.find((character) => character.id === id)!
    const feedback = compareMha(find('bakugo'), find('deku'))
    assert.equal(feedback.affiliation.verdict, 'exact')
    assert.equal(feedback.quirk.verdict, 'exact')
    assert.equal(feedback.debut.verdict, 'exact')
    const villain = compareMha(find('toga'), find('shigaraki'))
    assert.equal(villain.quirk.verdict, 'wrong')
    assert.equal(villain.status.verdict, 'exact')
    assert.deepEqual(villain.debut, { verdict: 'wrong', direction: 'lower' })
    assert.equal(compareMha(find('all_might'), find('aizawa')).affiliation.verdict, 'exact', 'héros pros et professeurs de Yuei')
    assert.equal(new Set(MHA_CHARACTERS.map((character) => character.id)).size, MHA_CHARACTERS.length)
    assert.ok(MHA_CHARACTERS.length >= 60)
    assert.ok(MHA_CHARACTERS.every((character) => (MHA_ARCS as readonly string[]).includes(character.debut)))
    assert.equal(nameKey('Bakugou, Katsuki'), nameKey('Katsuki Bakugo'))
  })

  it('My Hero Academia : cheveux et taille départagent ; aucun personnage n’a le même profil qu’un autre', async () => {
    const { MHA_CHARACTERS, MHA_ATTRIBUTES, compareMha } = await import('../src/modules/dle/characters/mha.characters.js')
    const find = (id: string) => MHA_CHARACTERS.find((character) => character.id === id)!
    // Tous deux blonds, en Seconde A, émetteurs : la taille les sépare (172 cm contre 168 cm).
    const feedback = compareMha(find('aoyama'), find('bakugo'))
    assert.equal(feedback.hair.verdict, 'exact')
    assert.deepEqual(feedback.height, { verdict: 'partial', direction: 'higher' })
    assert.equal(compareMha(find('kaminari'), find('aoyama')).hair.verdict, 'partial', 'mèche noire de Kaminari')
    // Un essai tout vert est forcément la bonne réponse.
    for (const character of MHA_CHARACTERS) {
      const verdicts = MHA_CHARACTERS.filter((other) => other.id !== character.id && MHA_ATTRIBUTES.every((attribute) => compareMha(other, character)[attribute].verdict === 'exact'))
      assert.deepEqual(verdicts.map((other) => other.id), [], `même profil que ${character.id}`)
    }
  })

  it('cheveux dans chaque univers : deux personnages n’ont jamais le même profil (hors jumeaux recensés)', async () => {
    const { gameOf } = await import('../src/modules/dle/dle.games.js')
    // Fiches identiques jusque dans la couleur des cheveux, faute d'un attribut qui les sépare.
    const twins = new Set(['naruto:kiba|shino', 'jjk:hanami|jogo', 'dragonball:gamma1|gamma2'])
    const found: string[] = []
    for (const category of ['naruto', 'onepiece', 'jjk', 'jojo', 'dragonball', 'mha', 'aot', 'hxh', 'fireforce'] as const) {
      const game = gameOf(category)
      assert.ok(game.attributes.includes('hair'), `${category} : colonne cheveux`)
      const { list } = await game.pool()
      for (const [index, answer] of list.entries()) {
        for (const guess of list.slice(index + 1)) {
          const feedback = game.compare(guess, answer)
          if (game.attributes.every((attribute) => feedback[attribute].verdict === 'exact')) found.push(`${category}:${[guess.id, answer.id].sort().join('|')}`)
        }
      }
    }
    assert.deepEqual(found.filter((pair) => !twins.has(pair)), [], 'un essai tout vert doit être la bonne réponse')
    // Le Commando Ginyu, Dabura le démon et le mode Dieu de la Destruction de Toppo départagent les anciens jumeaux.
    const dragonBall = gameOf('dragonball')
    const { byId } = await dragonBall.pool()
    assert.equal(dragonBall.compare(byId.get('ginyu')!, byId.get('dodoria')!).affiliation.verdict, 'partial')
    assert.equal(dragonBall.compare(byId.get('goku')!, byId.get('vegeta')!).hair.verdict, 'exact')
    const jojo = gameOf('jojo')
    const jojoPool = await jojo.pool()
    assert.equal(jojo.compare(jojoPool.byId.get('diavolo')!, jojoPool.byId.get('trish')!).hair.verdict, 'partial', 'cheveux roses tachetés de vert')
  })

  it('énigmes du jour et portraits des univers Dragon Ball, My Hero Academia, Attaque des Titans et Hunter × Hunter', async () => {
    for (const category of ['dragonball', 'mha', 'aot', 'hxh'] as const) {
      const classic = await chloe.request('GET', `/dle/daily/${category}/classic`)
      assert.equal(classic.status, 200, JSON.stringify(classic.body))
      assert.ok(category in (await chloe.request('GET', '/dle')).body.daily)
    }
    const works = await chloe.request('GET', '/dle/works?category=mha')
    assert.ok(works.body.works.some((entry: { name: string }) => entry.name === 'Izuku Midoriya'))
    assert.equal((await chloe.send('GET', '/dle/characters/mha/all_might/image')).status, 200)
  })
})


describe('dle — L’Attaque des Titans et Hunter × Hunter', () => {
  it('Attaque des Titans : colonnes, Titans comparés comme des ensembles, arcs ordonnés', async () => {
    const { AOT_CHARACTERS, AOT_ARCS, AOT_ATTRIBUTES, compareAot } = await import('../src/modules/dle/characters/aot.characters.js')
    const find = (id: string) => AOT_CHARACTERS.find((character) => character.id === id)!
    const feedback = compareAot(find('reiner'), find('bertholdt'))
    assert.equal(feedback.affiliation.verdict, 'exact', 'même cellule de guerriers infiltrés')
    assert.equal(feedback.titan.verdict, 'wrong', 'cuirassé ≠ colossal')
    assert.equal(compareAot(find('eren'), find('grisha')).titan.verdict, 'exact', 'Assaillant et Fondateur chez les deux')
    assert.equal(compareAot(find('mikasa'), find('levi')).titan.verdict, 'exact', 'ni l’un ni l’autre n’a de Titan')
    assert.equal(compareAot(find('historia'), find('frieda')).titan.verdict, 'wrong')
    assert.deepEqual(compareAot(find('eren'), find('levi')).debut, { verdict: 'wrong', direction: 'higher' })
    assert.equal(compareAot(find('levi'), find('erwin')).height.direction, 'higher')
    assert.equal(new Set(AOT_CHARACTERS.map((character) => character.id)).size, AOT_CHARACTERS.length)
    assert.ok(AOT_CHARACTERS.length >= 60)
    assert.ok(AOT_CHARACTERS.every((character) => (AOT_ARCS as readonly string[]).includes(character.debut)))
    assert.deepEqual(AOT_ATTRIBUTES, ['affiliation', 'titan', 'role', 'gender', 'hair', 'height', 'status', 'debut'])
    // Un soldat ordinaire de la 104e promotion est un Titan pur à son tour, sans devenir métamorphe.
    assert.ok(find('connie').titan.includes('pure'))
  })

  it('Hunter × Hunter : types de Nen, Brigade fantôme et arcs ordonnés', async () => {
    const { HXH_CHARACTERS, HXH_ARCS, HXH_ATTRIBUTES, compareHxh } = await import('../src/modules/dle/characters/hxh.characters.js')
    const find = (id: string) => HXH_CHARACTERS.find((character) => character.id === id)!
    const feedback = compareHxh(find('gon'), find('killua'))
    assert.equal(feedback.nen.verdict, 'wrong', 'renforcement ≠ transformation')
    assert.equal(feedback.debut.verdict, 'exact', 'tous deux à l’examen')
    assert.equal(compareHxh(find('nobunaga'), find('uvogin')).nen.verdict, 'exact', 'deux Renforceurs de la Brigade')
    assert.equal(compareHxh(find('feitan'), find('machi')).affiliation.verdict, 'exact')
    assert.equal(compareHxh(find('gon'), find('hisoka')).affiliation.verdict, 'partial', 'tous deux passés par l’examen')
    assert.deepEqual(compareHxh(find('gon'), find('meruem')).debut, { verdict: 'wrong', direction: 'higher' })
    assert.deepEqual(compareHxh(find('gon'), find('silva')).debut, { verdict: 'partial', direction: 'higher' })
    assert.equal(new Set(HXH_CHARACTERS.map((character) => character.id)).size, HXH_CHARACTERS.length)
    assert.ok(HXH_CHARACTERS.length >= 60)
    assert.ok(HXH_CHARACTERS.every((character) => (HXH_ARCS as readonly string[]).includes(character.debut)))
    assert.deepEqual(HXH_ATTRIBUTES, ['affiliation', 'nen', 'role', 'gender', 'hair', 'height', 'debut'])
  })

  it('Fire Force : générations de pyrokinésistes, Vêtus de Blanc et saisons ordonnées', async () => {
    const { FIREFORCE_CHARACTERS, FIREFORCE_ARCS, FIREFORCE_ATTRIBUTES, compareFireForce } = await import('../src/modules/dle/characters/fireforce.characters.js')
    const find = (id: string) => FIREFORCE_CHARACTERS.find((character) => character.id === id)!
    const feedback = compareFireForce(find('shinra'), find('arthur'))
    assert.equal(feedback.affiliation.verdict, 'exact', 'Compagnie 8 et Académie')
    assert.equal(feedback.power.verdict, 'exact', 'deux troisièmes générations')
    assert.equal(feedback.hair.verdict, 'wrong')
    assert.equal(compareFireForce(find('shinra'), find('maki')).power.verdict, 'wrong')
    assert.equal(compareFireForce(find('haumea'), find('sho')).affiliation.verdict, 'exact', 'Vêtus de Blanc')
    assert.equal(compareFireForce(find('hibana'), find('iris')).affiliation.verdict, 'partial', 'Temple du Soleil Sacré en commun')
    assert.deepEqual(compareFireForce(find('shinra'), find('inca')).debut, { verdict: 'partial', direction: 'higher' })
    assert.equal(new Set(FIREFORCE_CHARACTERS.map((character) => character.id)).size, FIREFORCE_CHARACTERS.length)
    assert.ok(FIREFORCE_CHARACTERS.length >= 20)
    assert.ok(FIREFORCE_CHARACTERS.every((character) => (FIREFORCE_ARCS as readonly string[]).includes(character.debut)))
    assert.deepEqual(FIREFORCE_ATTRIBUTES, ['affiliation', 'power', 'role', 'gender', 'hair', 'debut'])
  })

  it('énigmes du jour, liste des personnages et portraits des deux univers', async () => {
    for (const [category, name, id] of [['aot', 'Levi Ackerman', 'levi'], ['hxh', 'Killua Zoldyck', 'killua'], ['fireforce', 'Shinra Kusakabe', 'shinra']] as const) {
      const classic = await chloe.request('GET', `/dle/daily/${category}/classic`)
      assert.equal(classic.status, 200, JSON.stringify(classic.body))
      assert.ok(category in (await chloe.request('GET', '/dle')).body.daily)
      const works = await chloe.request('GET', `/dle/works?category=${category}`)
      assert.ok(works.body.works.some((entry: { name: string }) => entry.name === name), `${category} : ${name} proposé à la saisie`)
      assert.equal((await chloe.send('GET', `/dle/characters/${category}/${id}/image`)).status, 200)
    }
  })
})

describe('dle — images d’énigme', () => {
  it('un personnage absent de la liste de l’anime : fiche MyAnimeList retrouvée par recherche, énigme ≠ vignette', async () => {
    const { portraitSource } = await import('../src/modules/dle/portraits/portraits.source.js')
    const source = portraitSource('Test', [1], [], 'dragonball.fandom.com', [{ id: 'gogeta', name: 'Gogeta' }])
    const character = { id: 'gogeta', name: 'Gogeta' }
    assert.ok((await source.charactersWithPortrait()).has('gogeta'))
    const thumbnail = (await source.portraitImage(character)).body.toString('latin1')
    assert.ok(thumbnail.endsWith('/images/characters/1/3242.jpg'))
    // Les images d'énigme se chargent en tâche de fond : la galerie de la fiche 4242.
    let puzzle = thumbnail
    for (let tries = 0; tries < 40 && puzzle === thumbnail; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      puzzle = (await source.puzzleImage(character, 'graine')).body.toString('latin1')
    }
    assert.notEqual(puzzle, thumbnail, 'l’énigme ne reprend plus la vignette')
    assert.match(puzzle, /\/images\/characters\/2\/3242[ab]l?\.jpg$/)
  })
})

describe('dle — images d’énigme belles et variées', () => {
  it('grand format MyAnimeList : « …/12.jpg » devient « …/12l.jpg », les autres hôtes ne bougent pas', async () => {
    const { largeOf } = await import('../src/modules/dle/portraits/portraits.source.js')
    assert.equal(largeOf('https://cdn.myanimelist.net/images/characters/3/12345.jpg'), 'https://cdn.myanimelist.net/images/characters/3/12345l.jpg')
    assert.equal(largeOf('https://cdn.myanimelist.net/images/characters/3/12345.webp?s=abc'), 'https://cdn.myanimelist.net/images/characters/3/12345l.webp?s=abc')
    assert.equal(largeOf('https://cdn.myanimelist.net/images/characters/3/12345l.jpg'), 'https://cdn.myanimelist.net/images/characters/3/12345l.jpg')
    assert.equal(largeOf('https://static.wikia.nocookie.net/x/images/a/ab/Levi.png'), 'https://static.wikia.nocookie.net/x/images/a/ab/Levi.png')
  })

  it('galerie du wiki : seules les grandes images qui portent le nom du personnage, les plus grandes d’abord', async () => {
    const { wikiGallery } = await import('../src/modules/dle/portraits/portraits.source.js')
    mockedHosts.add('gallery.fandom.com')
    const image = (title: string, width: number, height: number, mime = 'image/png') => ({
      title: `File:${title}`,
      imageinfo: [{ thumburl: `https://static.wikia.nocookie.net/gallery/${encodeURIComponent(title)}`, thumbwidth: 900, thumbheight: 600, width, height, mime }],
    })
    extraMocks.unshift((url) => {
      if (url.hostname !== 'gallery.fandom.com') return undefined
      const pages = {
        1: image('Levi Ackerman Anime.png', 1400, 1700),
        2: image('Levi Season 3 Key Visual.jpg', 1200, 1700, 'image/jpeg'),
        3: image('Levi Icon.png', 1920, 1080),
        4: image('Eren Yeager Anime.png', 1920, 1080),
        5: image('Levi Chibi.png', 120, 120),
        6: image('Levi Theme.ogg', 1920, 1080, 'audio/ogg'),
        7: image('Levi Ackerman Screenshot.png', 1920, 1080),
        8: image('Levi vs Kenny.png', 1300, 1700),
        9: image('Levi and Eren Yeager.png', 1300, 1700),
        10: image('Eren Yeager Levi Ackerman Training.png', 1300, 1700),
      }
      return new Response(JSON.stringify({ query: { pages } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const roster = [
      { id: 'levi', name: 'Levi Ackerman', aliases: ['Levi'] },
      { id: 'eren', name: 'Eren Yeager' },
      { id: 'kenny', name: 'Kenny Ackerman' },
    ]
    const urls = await wikiGallery('gallery.fandom.com', roster[0]!, roster)
    assert.ok(urls)
    assert.deepEqual(urls.map((url) => decodeURIComponent(url.split('/').pop()!)), ['Levi Ackerman Anime.png', 'Levi Season 3 Key Visual.jpg'], 'ni icône, ni capture large, ni scène à plusieurs, ni autre personnage, ni miniature, ni son')
  })

  it('un fichier de wiki doit être « à lui » : son nom propre, aucun autre personnage, pas de scène à plusieurs', async () => {
    const { wikiFileFits } = await import('../src/modules/dle/portraits/portraits.source.js')
    const roster = [
      { id: 'shikamaru', name: 'Shikamaru Nara' },
      { id: 'shikaku', name: 'Shikaku Nara' },
      { id: 'hidan', name: 'Hidan' },
      { id: 'naruto', name: 'Naruto Uzumaki', aliases: ['Naruto'] },
    ]
    const shikamaru = roster[0]!
    // Les bons fichiers.
    for (const file of ['File:Shikamaru Nara Part II.png', 'File:Shikamaru Anime.jpg', 'File:Shikamaru Nara.png']) assert.equal(wikiFileFits(file, shikamaru, roster), true, file)
    // Hidan au premier plan, scène à plusieurs, ou son père (même nom de famille, autre personne).
    for (const file of ['File:Shikamaru and Hidan.png', 'File:Shikamaru vs Hidan.png', 'File:Hidan Shikamaru Fight.png', 'File:Shikamaru Team 10.png', 'File:Shikaku Nara.png', 'File:Nara Clan.png', 'File:Naruto Shikamaru.png']) {
      assert.equal(wikiFileFits(file, shikamaru, roster), false, file)
    }
    // Sans univers connu, seul le nom compte (comportement d'avant).
    assert.equal(wikiFileFits('File:Shikamaru Nara Part II.png', shikamaru), true)
    assert.equal(wikiFileFits('File:Hidan.png', shikamaru), false)
  })

  it('les images d’énigme alternent les sources et ne reprennent jamais la vignette', async () => {
    const { portraitSource } = await import('../src/modules/dle/portraits/portraits.source.js')
    mockedHosts.add('mix.fandom.com')
    extraMocks.unshift((url) => {
      if (url.hostname !== 'mix.fandom.com') return undefined
      if (url.searchParams.get('generator') === 'images') {
        const pages = Object.fromEntries(['Gogeta Art One.png', 'Gogeta Art Two.png'].map((title, index) => [index, { title: `File:${title}`, imageinfo: [{ thumburl: `https://static.wikia.nocookie.net/mix/${index}.png`, thumbwidth: 900, thumbheight: 600, width: 900, height: 1600 - index * 100, mime: 'image/png' }] }]))
        return new Response(JSON.stringify({ query: { pages } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ query: { pages: {} } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    mockedHosts.add('static.wikia.nocookie.net')
    extraMocks.unshift((url) => (url.hostname === 'static.wikia.nocookie.net' ? new Response(new Uint8Array(Buffer.concat([PORTRAIT_PNG, Buffer.from(url.pathname)])), { status: 200, headers: { 'Content-Type': 'image/png' } }) : undefined))
    const source = portraitSource('Mix', [1], [], 'mix.fandom.com', [{ id: 'gogeta', name: 'Gogeta' }])
    const character = { id: 'gogeta', name: 'Gogeta' }
    assert.ok((await source.charactersWithPortrait()).has('gogeta'))
    const thumbnail = (await source.portraitImage(character)).body.toString('latin1')
    const seen = new Set<string>()
    for (let tries = 0; tries < 60; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      for (const seed of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']) seen.add((await source.puzzleImage(character, seed)).body.toString('latin1'))
      if (seen.size > 2) break
    }
    assert.ok([...seen].every((body) => body !== thumbnail), 'jamais la vignette')
    assert.ok([...seen].some((body) => /mix\/\d\.png$/.test(body)), 'une image du wiki parmi les énigmes')
    assert.ok([...seen].some((body) => /characters\/2\/3242[ab]l?\.jpg$/.test(body)), 'et une de la galerie MyAnimeList')
  })

  it('une image bannie à la revue n’est plus jamais tirée comme énigme', async () => {
    const { portraitSource, reviewKey } = await import('../src/modules/dle/portraits/portraits.source.js')
    mockedHosts.add('ban.fandom.com')
    extraMocks.unshift((url) => {
      if (url.hostname !== 'ban.fandom.com') return undefined
      if (url.searchParams.get('generator') === 'images') {
        const pages = Object.fromEntries(['Gogeta Art One.png', 'Gogeta Art Two.png'].map((title, index) => [index, { title: `File:${title}`, imageinfo: [{ thumburl: `https://static.wikia.nocookie.net/ban/${index}.png`, thumbwidth: 900, thumbheight: 600, width: 900, height: 1500 - index * 100, mime: 'image/png' }] }]))
        return new Response(JSON.stringify({ query: { pages } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ query: { pages: {} } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    mockedHosts.add('static.wikia.nocookie.net')
    extraMocks.unshift((url) => (url.hostname === 'static.wikia.nocookie.net' ? new Response(new Uint8Array(Buffer.concat([PORTRAIT_PNG, Buffer.from(url.pathname)])), { status: 200, headers: { 'Content-Type': 'image/png' } }) : undefined))
    const banned = new Set([reviewKey('https://static.wikia.nocookie.net/ban/0.png')])
    const source = portraitSource('Ban', [1], [], 'ban.fandom.com', [{ id: 'gogeta', name: 'Gogeta' }], { ready: async () => undefined, banned: (id, key) => id === 'gogeta' && banned.has(key) })
    const character = { id: 'gogeta', name: 'Gogeta' }
    assert.ok((await source.charactersWithPortrait()).has('gogeta'))
    // Les images d'énigme se chargent en tâche de fond : on attend qu'elles soient là.
    for (let tries = 0; tries < 60 && !source.peekCandidates(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.ok(source.peekCandidates()?.get('gogeta')?.length, 'images candidates chargées')
    const seen = new Set<string>()
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']) seen.add((await source.puzzleImage(character, seed)).body.toString('latin1'))
    assert.ok([...seen].every((body) => !/ban\/0\.png$/.test(body)), 'jamais l’image bannie')
    assert.ok([...seen].some((body) => /ban\/1\.png$/.test(body)), 'l’autre image sert toujours')
    // Les deux du wiki bannies : seules les autres sources (galerie MyAnimeList, portrait) servent encore.
    banned.add(reviewKey('https://static.wikia.nocookie.net/ban/1.png'))
    for (const seed of ['m', 'n', 'o', 'p']) assert.ok(!/ban\/[01]\.png$/.test((await source.puzzleImage(character, seed)).body.toString('latin1')), 'aucune image bannie')
  })

  it('logique : part nettoyée, pénalité des erreurs, prime, classement', () => {
    assert.equal(logic.SWEEP_TILES, 768)
    assert.equal(logic.sweepDirt(0, 0), 0)
    assert.equal(logic.sweepDirt(384, 0), 50)
    assert.equal(logic.sweepDirt(0, 1), 5)
    assert.equal(logic.sweepDirt(800, 20), 100)
    assert.equal(logic.sweepReward(0, 1), 75, 'écran presque sale : prime pleine')
    assert.equal(logic.sweepReward(logic.SWEEP_BONUS_UNTIL, 1), 25, 'trop nettoyé : la base seule')
    assert.ok(logic.sweepReward(10, 1) > logic.sweepReward(30, 1))
    const ranked = logic.rankContenders([
      { id: 'vite-mais-sale', solved: true, solvedMs: 1000, attempts: 1, best: 0, dirt: 40 },
      { id: 'lent-mais-propre', solved: true, solvedMs: 9000, attempts: 1, best: 0, dirt: 8 },
    ])
    assert.deepEqual(ranked.map((entry) => entry.id), ['lent-mais-propre', 'vite-mais-sale'])
  })
})

describe('dle — Chiffon (nettoyeur d’écran)', () => {
  it('énigme du jour : tuile par tuile, chaque tuile compte une fois, l’image entière seulement une fois trouvée', async () => {
    const dora = await account('dora-dle@example.com', 'Dora')
    const view = await dora.request('GET', '/dle/daily/naruto/sweep')
    assert.equal(view.status, 200, JSON.stringify(view.body))
    assert.deepEqual(view.body.sweep, { revealed: [], dirt: 0 })
    assert.equal((await dora.send('GET', '/dle/daily/naruto/sweep/image')).status, 403, 'pas d’image entière avant la fin')

    // Préparer la vitre (demande vide) : rien de dévoilé, rien de compté.
    const warmed = await dora.request('POST', '/dle/daily/naruto/sweep/reveal', { tiles: [] })
    assert.equal(warmed.status, 200)
    assert.deepEqual(warmed.body, { tiles: {}, sweep: { revealed: [], dirt: 0 } })
    const first = await dora.request('POST', '/dle/daily/naruto/sweep/reveal', { tiles: [0, 1, 2, 2, 999] })
    assert.equal(first.status, 200, JSON.stringify(first.body))
    assert.deepEqual(Object.keys(first.body.tiles).map(Number), [0, 1, 2])
    assert.match(first.body.tiles[0], /^data:image\/jpeg;base64,/)
    assert.deepEqual(first.body.sweep, { revealed: [0, 1, 2], dirt: logic.sweepDirt(3, 0) })
    // Redemander une tuile déjà nettoyée (reprise de la partie) ne coûte rien.
    const again = await dora.request('POST', '/dle/daily/naruto/sweep/reveal', { tiles: [1, 2] })
    assert.deepEqual(again.body.sweep.revealed, [0, 1, 2])
    assert.equal(Object.keys(again.body.tiles).length, 2)

    const puzzle = await prisma.dlePuzzle.findUnique({ where: { day_category_mode: { day: logic.parisDay(new Date()), category: 'naruto', mode: 'sweep' } } })
    const answer = puzzle!.cardId
    const wrong = ['naruto', 'sasuke', 'neji', 'kankuro'].find((id) => id !== answer) as string
    const miss = await dora.request('POST', '/dle/daily/naruto/sweep/guess', { cardId: wrong })
    assert.equal(miss.body.view.sweep.dirt, logic.sweepDirt(3, 1), 'une erreur salit l’écran')
    const win = await dora.request('POST', '/dle/daily/naruto/sweep/guess', { cardId: answer })
    assert.equal(win.body.view.solved, true)
    assert.equal(win.body.earned, logic.sweepReward(logic.sweepDirt(3, 1), 1))
    assert.equal(win.body.view.sweep.dirt, logic.sweepDirt(3, 1), 'la bonne réponse ne compte pas comme une erreur')
    assert.equal((await dora.send('GET', '/dle/daily/naruto/sweep/image')).status, 200)
    // Trouvée : tout se dévoile librement, sans rien compter.
    const after = await dora.request('POST', '/dle/daily/naruto/sweep/reveal', { tiles: [100, 101] })
    assert.equal(Object.keys(after.body.tiles).length, 2)
    assert.deepEqual(after.body.sweep.revealed, [0, 1, 2])
  })

  it('énigme du jour : des coups de chiffon simultanés passent tous, chaque tuile comptée une fois', async () => {
    const zoe = await account('zoe-dle@example.com', 'Zoé')
    const batches = Array.from({ length: 8 }, (_, batch) => Array.from({ length: 5 }, (_, index) => batch * 5 + index))
    const replies = await Promise.all(batches.map((tiles) => zoe.request('POST', '/dle/daily/jjk/sweep/reveal', { tiles })))
    for (const reply of replies) assert.equal(reply.status, 200)
    const state = await zoe.request('POST', '/dle/daily/jjk/sweep/reveal', { tiles: [] })
    assert.equal(state.body.sweep.revealed.length, 40)
  })

  it('salon VERSUS : chacun sa vitre, la part nettoyée des autres en direct, le plus propre gagne', async () => {
    const eli = await account('eli-dle@example.com', 'Eli')
    const fanny = await account('fanny-dle@example.com', 'Fanny')
    const created = await eli.request('POST', '/dle/rooms', { category: 'naruto', modes: ['sweep'] })
    assert.deepEqual(created.body.modes, ['sweep'])
    const code = created.body.code
    await fanny.request('POST', `/dle/rooms/${code}/join`)
    await eli.request('POST', `/dle/rooms/${code}/start`)
    assert.equal((await eli.request('POST', `/dle/rooms/${code}/reveal`, { tiles: [0] })).body.error.code, 'not_started')
    // Pendant le décompte, la vitre se prépare (demande vide) sans rien dévoiler ni compter.
    const warmed = await eli.request('POST', `/dle/rooms/${code}/reveal`, { tiles: [] })
    assert.equal(warmed.status, 200)
    assert.deepEqual(warmed.body, { tiles: {}, sweep: { revealed: [], dirt: 0 } })
    await wait(rooms.COUNTDOWN_MS + 100)
    assert.equal((await eli.send('GET', `/dle/rooms/${code}/image`)).status, 403)

    const rubbed = await eli.request('POST', `/dle/rooms/${code}/reveal`, { tiles: Array.from({ length: 30 }, (_, index) => index) })
    assert.equal(Object.keys(rubbed.body.tiles).length, 30)
    await fanny.request('POST', `/dle/rooms/${code}/reveal`, { tiles: [5, 6] })
    const seen = await fanny.request('GET', `/dle/rooms/${code}`)
    assert.equal(seen.body.mine.sweep.dirt, logic.sweepDirt(2, 0))
    assert.equal(seen.body.players.find((entry: { id: string }) => entry.id === eli.userId).dirt, logic.sweepDirt(30, 0))

    const answer = rooms.roomAnswerForTests(code) as string
    // Eli trouve la première, mais en ayant tout nettoyé ; Fanny ensuite, l'écran presque sale.
    await eli.request('POST', `/dle/rooms/${code}/guess`, { cardId: answer })
    assert.equal((await eli.send('GET', `/dle/rooms/${code}/image`)).status, 200, 'manche finie pour Eli : image entière')
    const end = await fanny.request('POST', `/dle/rooms/${code}/guess`, { cardId: answer })
    assert.equal(end.body.phase, 'results')
    const [winner, second] = end.body.results.standings
    assert.equal(winner.id, fanny.userId)
    assert.equal(winner.dirt, logic.sweepDirt(2, 0))
    assert.equal(second.id, eli.userId)
    await eli.request('POST', `/dle/rooms/${code}/leave`)
    await fanny.request('POST', `/dle/rooms/${code}/leave`)
  })
})
