import { Minus, Plus } from 'lucide-react'
import { useT } from '../../i18n'
import { MAX_PACKS_AT_ONCE } from '../../lib/boosters'
import { vibrate } from '../../lib/haptics'

interface PackCountPickerProps {
  value: number
  /** Au-delà, les choix sont grisés (stock, solde). */
  max: number
  onChange: (count: number) => void
  label: string
}

/** Raccourcis proposés sous le compteur (ceux qui dépassent `MAX_PACKS_AT_ONCE` sont écartés). */
const PRESETS = [1, 5, 10, 20, MAX_PACKS_AT_ONCE].filter((count, index, all) => count <= MAX_PACKS_AT_ONCE && all.indexOf(count) === index)

/**
 * Combien de boosters : de 1 à `MAX_PACKS_AT_ONCE`. Un compteur (− / +) et des raccourcis
 * (1, 5, 10, 20, 30, et « Max » quand la limite tombe entre deux) — trente pastilles ne
 * tiendraient pas sur un téléphone.
 */
export function PackCountPicker({ value, max, onChange, label }: PackCountPickerProps) {
  const t = useT()
  const limit = Math.max(1, Math.min(MAX_PACKS_AT_ONCE, max))
  const set = (count: number) => {
    const next = Math.max(1, Math.min(limit, count))
    if (next === value) return
    vibrate(8)
    onChange(next)
  }
  // Les raccourcis hors d'atteinte restent, grisés ; la limite s'y glisse si elle tombe entre deux.
  const presets = PRESETS.includes(limit) ? PRESETS : [...PRESETS, limit].sort((a, b) => a - b)

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex items-center gap-4">
        <button
          type="button"
          aria-label={t.boosters.count.less}
          disabled={value <= 1}
          onClick={() => set(value - 1)}
          className="grid size-11 place-items-center rounded-full border border-[#ffe39a]/25 bg-black/30 text-[#fff4c8] transition-transform active:scale-95 disabled:opacity-30 disabled:active:scale-100"
        >
          <Minus size={18} aria-hidden />
        </button>
        <output aria-live="polite" aria-label={label} className="min-w-16 text-center font-display text-4xl text-[#fff4c8] tabular-nums">
          {value}
        </output>
        <button
          type="button"
          aria-label={t.boosters.count.more}
          disabled={value >= limit}
          onClick={() => set(value + 1)}
          className="grid size-11 place-items-center rounded-full border border-[#ffe39a]/25 bg-black/30 text-[#fff4c8] transition-transform active:scale-95 disabled:opacity-30 disabled:active:scale-100"
        >
          <Plus size={18} aria-hidden />
        </button>
      </div>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap justify-center gap-2">
        {presets.map((count) => {
          const selected = count === value
          const isMax = count === limit && !PRESETS.includes(count)
          return (
            <button
              key={count}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={t.boosters.count.option(count)}
              disabled={count > limit}
              onClick={() => set(count)}
              className={`h-9 min-w-11 rounded-full border px-3 text-sm font-bold tabular-nums transition-[transform,background-color,border-color] active:scale-95 disabled:opacity-30 disabled:active:scale-100 ${
                selected ? 'btn-cta border-transparent' : 'border-[#ffe39a]/25 bg-black/30 text-[#fff4c8]'
              }`}
            >
              {isMax ? t.boosters.count.max(count) : count}
            </button>
          )
        })}
      </div>
    </div>
  )
}
