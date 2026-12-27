import { joinSplitValues, parseValue } from '../search/values'
import { totalQty, type Inventory } from './inventory'
import type { BomLine, Part } from './types'

type Kind = 'R' | 'C' | 'L'
const units = { R: 'Ω', C: 'F', L: 'H' }
const property = { R: /^resistance\b/i, C: /^capacitance\b/i, L: /^inductance\b/i }
const ratings = {
  voltage: [/^(?:voltage|rated voltage|working voltage)/i, 'V'],
  current: [/^(?:current(?!.*sat)|rated current|rms current|dc current|irms)/i, 'A'],
  saturation: [/saturation current|current.*sat|isat/i, 'A'],
  power: [/^(?:power|rated power|wattage)/i, 'W'],
  tolerance: [/tolerance/i, '%'],
} as const
type Rating = keyof typeof ratings
const ratingNames = Object.keys(ratings) as Rating[]
const maxRelativeDifference = 0.20
const metric: Record<string, string> = {
  '0603': '0201', '1005': '0402', '1608': '0603', '2012': '0805', '3216': '1206',
  '3225': '1210', '4532': '1812', '5025': '2010', '6332': '2512',
}

function packageSize(text: string) {
  const code = text.match(/(?:^|[^a-z0-9]|\b[RCL])_?(01005|0201|0402|0603|0805|1206|1210|1812|2010|2512|1005|1608|2012|3216|3225|4532|5025|6332)(?!\d)/i)?.[1]
  if (code) return code === '0603' && !/0603\s*metric/i.test(text) ? code : metric[code] ?? code
  const dimensions = text.match(/(\d+(?:\.\d+)?)\s*(?:mm)?\s*[×x*]\s*(\d+(?:\.\d+)?)\s*mm/i)
  if (dimensions) {
    const [length, width] = dimensions.slice(1).map(Number)
    const code = [length, width].map(n => String(Math.round(n * 10)).padStart(2, '0')).join('')
    return metric[code] ?? (length === width && Number.isInteger(length) ? code : length + '×' + width + ' mm')
  }
  return text.match(/\b(?:SMD|L|IND)?(2020|2520|3030|4040|5050|6060|7070|8080|1010)\b/i)?.[1]
}

function normalize(text: string) {
  return joinSplitValues(text.replace(/_/g, ' ').replace(/(\d)\s+([pnuµμmk])\s+(ohms?|Ω|[fhavw])\b/gi, '$1$2$3')
    .replace(/([kKmM])\s+(ohms?|Ω)/gi, '$1$2')
    .replace(/(\d+)\/(\d+)\s*W\b/gi, (_, a, b) => Number(a) / Number(b) + 'W'))
}

function componentType(text: string): Kind | undefined {
  if (/\b(?:inductors?|inductance|ind|chokes?)\b/i.test(text)) return 'L'
  if (/\b(?:capacitors?|capacitance|cap|mlcc)\b/i.test(text)) return 'C'
  if (/\b(?:resistors?|resistance|res|resistive)\b/i.test(text)) return 'R'
}

function nominal(text: string, hint?: Kind) {
  // Whole tokens only: never extract a value from the digits inside an MPN.
  const tokens = text.match(/(?<![\w.])(?:\d*\.)?\d+(?:[pnuµμmkR]\d+|[pnuµμmkG]?(?:ohms?|Ω|[RFH]))(?!\w)/gi) ?? []
  for (const token of tokens) {
    const kind = /f$/i.test(token) ? 'C' : /h$/i.test(token) ? 'L'
      : /ohms?|Ω|r|k/i.test(token) ? 'R' : hint
    if (!kind || (hint && kind !== hint)) continue
    const value = parseValue(token)
    if (value !== null) return { kind, value, display: token }
  }
  const short = text.match(/(?:^|[\s,;])(\d+(?:\.\d+)?[pnuµμmk])(?=[\s,;]|$)/i)?.[1]
  const kind = hint ?? (short && /[km]$/i.test(short) ? 'R' : short && /[pn]$/i.test(short) ? 'C' : undefined)
  if (!kind) return
  const token = short ?? text.match(/^(?:res(?:istor)?\s+)?(\d+(?:\.\d+)?)(?=\s|$)/i)?.[1]
  if (!token || (!short && packageSize(token))) return
  const value = parseValue(token)
  if (value !== null) return { kind, value, display: token + units[kind] }
}

function profile(text: string, specs: Record<string, string> = {}, hint?: Kind) {
  const fields = Object.entries(specs)
  const field = (pattern: RegExp) => fields.find(([key]) => pattern.test(key.trim()))?.[1]
  const description = normalize(text)
  const kind = hint ?? componentType(description) ?? (['L', 'C', 'R'] as const).find(k => field(property[k]))
  const primary = kind && field(property[kind])
  const value = (primary && nominal(normalize(primary), kind)) ||
    nominal(normalize(field(/^value$/i) ?? ''), kind) || nominal(description, kind)
  if (!value) return
  const size = fields.filter(([key]) => /package|footprint|case size|^size/i.test(key))
    .map(([, value]) => packageSize(value)).find(Boolean) ?? packageSize(description)
  const mounting = [field(/mounting/i), description].join(' ')
  const mount = /through[ -]?hole|\btht\b|\baxial\b|\bradial\b/i.test(mounting) ? 'through-hole'
    : size || /surface mount|\bsmd\b|\bsmt\b/i.test(mounting) ? 'SMD' : undefined
  const dielectric = (field(/dielectric|temperature coefficient/i) ?? description)
    .match(/\b(?:X[5-8][RSUT]|C0G|NP0|Y5V|Z5U)\b/i)?.[0].toUpperCase().replace('NP0', 'C0G')
  const limits: Partial<Record<Rating, number>> = {}
  const sat = /(?:isat|saturation current)\s*[:=]?\s*(\d*\.?\d+m?A)\b/i
  for (const name of ratingNames) {
    const [pattern, unit] = ratings[name]
    const raw = field(pattern)
    const source = raw ? normalize(raw) : name === 'saturation' ? description.match(sat)?.[1] ?? ''
      : name === 'current' ? description.replace(sat, '') : description
    const token = source.match(new RegExp('(?:^|[^\\w.])(\\d*\\.?\\d+[muµμk]?)\\s*' + unit + '(?![a-z])', 'i'))?.[1]
      ?? (raw && /^\d*\.?\d+$/.test(raw) ? raw : undefined)
    if (token) {
      const n = parseValue(token + (unit === '%' ? '' : unit))
      if (n !== null) limits[name] = n
    }
  }
  return { ...value, size, mount, dielectric, limits }
}

type Profile = NonNullable<ReturnType<typeof profile>>

function compare(want: Profile, have: Profile) {
  if (want.kind !== have.kind) return
  if (want.mount && have.mount && want.mount !== have.mount) return
  if (want.size && have.size && want.size !== have.size) return
  if (want.dielectric && have.dielectric && want.dielectric !== have.dielectric) return
  const delta = want.value === 0 ? (have.value === 0 ? 0 : Infinity) : have.value / want.value - 1
  // A nearby value is a review candidate only, never an automatic BOM link.
  if (Math.abs(delta) > maxRelativeDifference + 1e-9) return
  const details = [have.display, have.size ?? have.mount, have.dielectric].filter(Boolean)
  const checks: string[] = []
  let ratingGap = 0
  if (want.size && !have.size) checks.push('package unknown')
  if (want.dielectric && !have.dielectric) checks.push('dielectric unknown')
  for (const name of ratingNames) {
    const required = want.limits[name]
    const actual = have.limits[name]
    if (actual !== undefined) {
      details.push((name === 'saturation' ? 'Isat ' : '') + Number(actual.toPrecision(5)) + ratings[name][1])
    }
    if (required === undefined) continue
    if (actual === undefined) checks.push((name === 'saturation' ? 'saturation current' : name) + ' unknown')
    else if (name === 'tolerance' ? actual > required : actual < required) return
    else if (name !== 'tolerance' && actual > 0) ratingGap += (actual - required) / actual
  }
  const difference = Math.abs(delta) > 1e-6
  // Prefer exact values, then minimize percentage error. Unknowns carry a penalty.
  const score = (difference ? 100 : 0) + Math.abs(delta) * 100 + checks.length * 5
  if (difference) checks.unshift(`value ${delta > 0 ? '+' : ''}${Number((delta * 100).toFixed(2))}%`)
  return { score, ratingGap, details: details.join(' · '), checks }
}

// Generic values are not identifiers. Normalizing an MPN strips decimal points.
export function isPassiveValue(line: BomLine) {
  return !line.valueAndPackage && Boolean(nominal(normalize(line.mpn), referenceKind(line)))
}

function referenceKind(line: BomLine) {
  return line.refs?.match(/^([RCL])\d/i)?.[1].toUpperCase() as Kind | undefined
}

export function passiveMatcher(inv: Inventory) {
  let candidates: { part: Part; specs: Profile; counted: number; uncounted: number }[] | undefined
  return (line: BomLine, exact?: Part) => {
    const ref = referenceKind(line)
    const requested = profile(line.valueAndPackage || line.mpn, {}, ref)
    const original = exact && profile([exact.category, exact.description, exact.mpn].filter(Boolean).join(' '), exact.specs)
    const target = requested ?? original
    if (!target) {
      // A designator alone cannot establish an electrical value.
      return ref ? { best: undefined } : undefined
    }
    if (requested && original && requested.kind === original.kind) {
      target.size ??= original.size
      target.mount ??= original.mount
      target.dielectric ??= original.dielectric
      target.limits = { ...original.limits, ...requested.limits }
    }
    candidates ??= inv.parts.flatMap(part => {
      const stock = totalQty(inv, part.id)
      if (!stock.counted && !stock.uncounted) return []
      const specs = profile([part.category, part.description, part.mpn].filter(Boolean).join(' '), part.specs)
      return specs ? [{ part, specs, ...stock }] : []
    })
    let best
    for (const candidate of candidates) {
      if (candidate.part.id === exact?.id) continue
      const match = compare(target, candidate.specs)
      if (!match) continue
      const { part, counted, uncounted } = candidate
      const stock = counted >= line.qty ? 0 : uncounted ? 1 : 2
      const score = match.score + stock
      if (!best || score < best.score || (score === best.score && match.ratingGap < best.ratingGap)) {
        best = { part, score, ratingGap: match.ratingGap, checks: match.checks,
          details: match.details + ' · ' + (uncounted ? `${counted} + uncounted` : `${counted} in stock`) }
      }
    }
    return { best }
  }
}
