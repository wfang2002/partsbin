import type { BomLine } from '../domain/types'
import { findColumns, parseCount, parseCsv } from './csv'

const extras = {
  resistance: ['resistance', 'resistanceohms', 'resistanceohm'],
  capacitance: ['capacitance'],
  inductance: ['inductance'],
  microfarads: ['capacitanceuf', 'capacitanceμf'],
  nanofarads: ['capacitancenf'],
  microhenries: ['inductanceuh', 'inductanceμh'],
  milliamps: ['currentma', 'ratedcurrentma', 'currentratingma'],
  milliwatts: ['powermw', 'powerratingmw'],
  voltage: ['voltage', 'ratedvoltage', 'voltagerating', 'voltagev'],
  current: ['current', 'ratedcurrent', 'currentrating', 'currenta'],
  saturation: ['saturationcurrent', 'isat'],
  tolerance: ['tolerance'],
  power: ['power', 'powerrating', 'ratedpower', 'powerw'],
  dielectric: ['dielectric', 'temperaturecoefficient'],
}
type BomField = keyof typeof extras | 'refs' | 'qty' | 'value' | 'footprint' | 'mpn' | 'dnp' | 'supplierPn' | 'comment' | 'name' | 'populate'

const ALIASES: Record<BomField, string[]> = {
  ...extras,
  mpn: [
    'mpn',
    'manufacturerpartnumber',
    'manufacturerpart',
    'manufacturerpart#',
    'manufacturerpartno',
    'manufacturepartnumber',
    'manufacturepart',
    'manufacturerpn',
    '制造商编号',
    '制造商料号',
    'mfrpartnumber',
    'mfrpart#',
    'mfrpart',
    'mfgpart#',
    'mfgpart',
    'mfrpn',
    'mfr#',
    'manf#',
    'partnumber',
    'partno',
    'pn',
  ],
  supplierPn: [
    'lcscpart#', 'lcscpartcode', 'lcscnumber', 'lcscpartnumber', 'lcscpartno', 'lcscpart', 'lcscpn', 'lcsc#', 'lcsc',
    'jlcpcbpart#', 'jlcpcbpart', 'jlcpart#', 'jlcpartnumber', 'jlcpcbpartnumber', 'jlcpcbpartno', 'jlcpcbpn',
    'jlcpcbpart#optional', 'lcscpart#optional', 'jlcpcb#', 'jlcpcb',
    'supplierpart', 'supplierpartnumber', 'supplierpart#', 'supplierpartno', 'supplierpn',
    '供应商编号', '供应商料号', '立创商城编号', '嘉立创编号',
  ],
  refs: ['位号', 'reference', 'references', 'refs', 'ref', 'designator', 'designators'],
  qty: ['数量', 'qty', 'quantity', 'quantityperpcb', 'count'],
  value: ['value', 'designation', '值'],
  comment: ['comment', '注释'],
  name: ['name', '名称', '器件名称', 'device'],
  populate: ['populate', 'addbom', 'addintobom', 'addtobom', 'includeinbom', '加入bom'],
  footprint: ['footprint', 'package', 'size', '封装'],
  dnp: ['dnp', 'dni', 'donotpopulate', 'donotinstall', '不贴装'],
}

const SIZE_RE = /(?<!\d)(0201|0402|0603|0805|1206|1210|1812|2010|2512)(?!\d)/

/** "Resistor_SMD:R_0603_1608Metric" becomes "0603". */
function shortFootprint(footprint: string): string {
  const name = footprint.includes(':')
    ? footprint.slice(footprint.indexOf(':') + 1)
    : footprint
  if (/^0603\s*metric$/i.test(name)) return '0201'
  return SIZE_RE.exec(name)?.[1] ?? name
}

/**
 * Read a bill of materials exported from KiCad, EasyEDA or JLCPCB as CSV. Handles one row per
 * group ("R1,R2" with a quantity) as well as one row per component, and
 * skips the preamble some exporters write before the header.
 */
export function parseBom(csv: string): BomLine[] {
  const rows = parseCsv(csv)
  const found = findColumns<BomField>(rows, ALIASES, [
    ['value', 'comment', 'name', 'mpn', 'supplierPn', 'resistance', 'capacitance', 'inductance', 'microfarads', 'nanofarads', 'microhenries'], ['refs', 'qty'],
  ])
  if (!found) {
    throw new Error(
      'Could not find the BOM columns. The file needs a header row with ' +
        'a part number or value, plus designators or quantity.',
    )
  }
  const { headerRow, columns } = found
  const cell = (row: string[], field: BomField) => {
    const index = columns[field]
    const value = index === undefined ? '' : (row[index] ?? '')
    return /^(?:-|~|n\/a|null)$/i.test(value) ? '' : value
  }

  const grouped = new Map<string, BomLine & { refList: string[] }>()
  for (const row of rows.slice(headerRow + 1)) {
    const dnp = cell(row, 'dnp').toLowerCase()
    if (dnp && !['0', 'no', 'false', '否'].includes(dnp)) continue
    if (/^(0|no|false|否)$/i.test(cell(row, 'populate'))) continue
    const refs = cell(row, 'refs')
      .split(/[\s,;，；、]+/)
      .filter(Boolean)
    const mpn = cell(row, 'mpn')
    const supplierPn = cell(row, 'supplierPn')
    const footprint = shortFootprint(cell(row, 'footprint'))
    const rating = (name: BomField, unit: string) => {
      const raw = cell(row, name)
      return /^\d*\.?\d+$/.test(raw) ? raw + unit : raw
    }
    const value = rating('resistance', 'Ω') || rating('microfarads', 'uF') || rating('nanofarads', 'nF')
      || rating('microhenries', 'uH') || rating('capacitance', 'F') || rating('inductance', 'H')
      || cell(row, 'value') || cell(row, 'comment') || cell(row, 'name')
    const saturation = rating('saturation', 'A')
    const valueAndPackage = [value, footprint, rating('voltage', 'V'), rating('current', 'A') || rating('milliamps', 'mA'),
      saturation && 'Isat ' + saturation, rating('power', 'W') || rating('milliwatts', 'mW'), rating('tolerance', '%'),
      cell(row, 'dielectric')].filter(Boolean).join(' ')
    const label = mpn || supplierPn || (value && valueAndPackage)
    if (!label) continue
    const quantity = parseCount(cell(row, 'qty'))
    if (!refs.length && !quantity) continue
    const qty = quantity ?? refs.length
    const key = JSON.stringify([label.toUpperCase(), supplierPn.toUpperCase(), valueAndPackage])
    const existing = grouped.get(key)
    if (existing) {
      existing.qty += qty
      existing.refList.push(...refs)
    } else {
      grouped.set(key, {
        mpn: label, qty, refList: refs,
        ...(supplierPn ? { supplierPn } : {}),
        ...(valueAndPackage && valueAndPackage !== label
          ? { valueAndPackage } : {}),
      })
    }
  }
  if (grouped.size === 0) throw new Error('The BOM file has no component rows.')
  return [...grouped.values()].map(({ refList, ...line }) => ({
    ...line,
    ...(refList.length > 0 ? { refs: refList.join(', ') } : {}),
  }))
}
