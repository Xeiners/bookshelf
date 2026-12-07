import type { CardSeries } from '../../services/cardsApi'
import { BoosterPackArt } from './BoosterPackArt'

/** Paquets dessinés au plus : au-delà, l'éventail ne s'élargit plus (le nombre est affiché à côté). */
const MAX_DRAWN = 8

/** Les boosters choisis, en éventail : on voit combien on en prend. */
export function PackStack({ count, width, series }: { count: number; width: number; series: CardSeries }) {
  const height = Math.round(width * 1.55)
  const spread = width * 0.34
  const drawn = Math.min(count, MAX_DRAWN)
  return (
    <div aria-hidden className="relative" style={{ width: width + spread * 2, height: height + 16 }}>
      {Array.from({ length: drawn }, (_, index) => {
        // Centré : de part et d'autre du milieu, le dernier devant.
        const offset = drawn === 1 ? 0 : index / (drawn - 1) - 0.5
        return (
          <span
            key={index}
            className="absolute top-2 left-1/2 transition-transform duration-300"
            style={{ marginLeft: -width / 2, transform: `translateX(${offset * spread * 2}px) rotate(${offset * 22}deg)`, transformOrigin: '50% 120%' }}
          >
            <BoosterPackArt width={width} series={series} lit />
          </span>
        )
      })}
      {count > MAX_DRAWN && (
        <span className="absolute right-0 bottom-0 rounded-full border border-[#ffe39a]/40 bg-black/70 px-2.5 py-0.5 text-sm font-bold text-[#fff4c8] tabular-nums">
          ×{count}
        </span>
      )}
    </div>
  )
}
