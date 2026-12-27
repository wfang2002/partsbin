import { isPassiveValue, passiveMatcher } from './passives'
import {
  findPartByMpn,
  totalQty,
  type Inventory,
} from './inventory'
import type { BomLine, Part, Stock } from './types'

export type PickStatus =
  /** Enough counted stock. */
  | 'have'
  /** Some stock, but the bags are not counted. */
  | 'uncounted'
  /** Counted stock, but fewer than needed. */
  | 'short'
  /** The part is known but there is no stock, or the part is not known. */
  | 'missing'

export interface PickLine {
  line: BomLine
  part?: Part
  /** A stocked alternative for review, or a text-search suggestion for other components. */
  suggestion?: Part
  comparison?: { details: string; checks: string[] }
  stock: Stock[]
  counted: number
  uncounted: number
  status: PickStatus
}

/**
 * Work out, for each BOM line, which part it is, how many there are and
 * where they are. `suggest` finds a similar part for unmatched lines.
 */
export function buildPickList(
  inv: Inventory,
  bom: BomLine[],
  suggest: (text: string) => Part | undefined = () => undefined,
): PickLine[] {
  // A C-code can be stored in the part's LCSC specs or in a linked purchase.
  // Leave ambiguous codes for manual confirmation.
  const byCode = new Map<string, Part | null>()
  const remember = (code: string | undefined, part: Part) => {
    if (!code || !/^C\d+$/i.test(code)) return
    const key = code.toUpperCase()
    const previous = byCode.get(key)
    byCode.set(key, previous === undefined || previous === part ? part : null)
  }
  if (bom.some((line) => line.supplierPn)) {
    for (const part of inv.parts) {
      remember(part.mpn, part)
      remember(part.specs.LCSC, part)
      for (const order of inv.ordersByPart.get(part.id) ?? []) remember(order.distributorPn, part)
    }
  }
  const matchPassive = passiveMatcher(inv)
  return bom.map((line) => {
    const generic = isPassiveValue(line)
    const part =
      (line.partId ? inv.partById.get(line.partId) : undefined) ??
      (!generic && (!line.supplierPn || line.mpn !== line.supplierPn || !/^C\d+$/i.test(line.mpn))
        ? findPartByMpn(inv, line.mpn) : undefined) ??
      (line.supplierPn ? byCode.get(line.supplierPn.toUpperCase()) : undefined) ??
      // "ATmega328P-AU TQFP-32": the value may be the part number.
      (generic || line.supplierPn ? undefined : findPartByMpn(inv, line.mpn.split(/\s+/)[0]))
    if (!part) {
      const passive = matchPassive(line)
      return {
        line,
        suggestion: passive ? passive.best?.part
          : suggest(line.mpn) ?? (line.valueAndPackage ? suggest(line.valueAndPackage) : undefined),
        comparison: passive?.best,
        stock: [],
        counted: 0,
        uncounted: 0,
        status: 'missing',
      }
    }
    const stock = inv.stockByPart.get(part.id) ?? []
    const { counted, uncounted } = totalQty(inv, part.id)
    const status: PickStatus =
      stock.length === 0
        ? 'missing'
        : counted >= line.qty
          ? 'have'
          : uncounted > 0
            ? 'uncounted'
            : 'short'
    const alternative = !line.partId && (status === 'short' || status === 'missing')
      ? matchPassive(line, part)?.best : undefined
    return { line, part, stock, counted, uncounted, status, suggestion: alternative?.part, comparison: alternative }
  })
}
