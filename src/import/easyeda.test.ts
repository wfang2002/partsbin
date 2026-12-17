import { expect, it } from 'vitest'
import { buildInventory } from '../domain/inventory'
import { buildPickList } from '../domain/picklist'
import { parseBom } from './bom'

it('reads EasyEDA manufacturer and supplier identifiers, values, footprints and grouped refs', () => {
  const bom = parseBom([
    '\uFEFFNo.,Quantity,Comment,Designator,Footprint,Value,Manufacturer Part,Manufacturer,Supplier Part,Supplier',
    '1,2,Capacitor,"C1,C2",C0603,100nF,CL10B104KB8NNNC,Samsung,C14663,LCSC',
    '2,1,Capacitor,C3,C0603,100nF,CL10B104KB8NNNC,Samsung,C14663,LCSC',
    '3,1,Reset,U1,SOT-23,,MAX809,Maxim,,',
  ].join('\r\n'))
  expect(bom).toEqual([
    { mpn: 'CL10B104KB8NNNC', supplierPn: 'C14663', valueAndPackage: '100nF 0603',
      qty: 3, refs: 'C1, C2, C3' },
    { mpn: 'MAX809', qty: 1, refs: 'U1', valueAndPackage: 'Reset SOT-23' },
  ])
})

it.each(['LCSC Part #', 'LCSC PN', 'JLCPCB Part #', 'Supplier Part'])(
  'keeps distinct %s codes and derives quantities from designators', (column) => {
    const bom = parseBom([
      `Comment,Designator,Footprint,${column}`,
      '10k,"R1,R3",R0603,C25804',
      '10k,R2,R0603,C99999',
      '100nF,C1,C0402,',
    ].join('\n'))
    expect(bom).toEqual([
      { mpn: 'C25804', supplierPn: 'C25804', valueAndPackage: '10k 0603', qty: 2, refs: 'R1, R3' },
      { mpn: 'C99999', supplierPn: 'C99999', valueAndPackage: '10k 0603', qty: 1, refs: 'R2' },
      { mpn: '100nF 0402', qty: 1, refs: 'C1' },
    ])
  },
)

it('handles localized headers, long quoted lists and excluded components', () => {
  const bom = parseBom([
    '位号;名称;封装;供应商编号;加入BOM',
    '"R1,R2,R3,R4,R5,R6,R7,R8,R9,R10,R11,R12,R13,R14";1k;R0603;C21190;是',
    'R15;1k;R0603;C21190;否',
  ].join('\n'))
  expect(bom).toMatchObject([{ mpn: 'C21190', qty: 14, valueAndPackage: '1k 0603' }])
})

it('matches stock from LCSC specs or linked orders without guessing ambiguous matches', () => {
  const bom = parseBom('Designator,Supplier Part\nR1,C111\nR2,C222\nR3,C333')
  const inv = buildInventory([], [
    { id: 'a', mpn: 'A', specs: { LCSC: 'C111' }, tags: [] },
    { id: 'b', mpn: 'B', specs: { LCSC: 'C333' }, tags: [] },
  ], [{ id: 'bag', partId: 'a', locationId: 'box', qty: 2, lastSeenAt: 1 }], [], [
    { id: '1', fileName: 'order.csv', distributorPn: 'c222', partId: 'b' },
    { id: '2', fileName: 'order.csv', distributorPn: 'C333', partId: 'a' },
  ])
  const picks = buildPickList(inv, bom)
  expect(picks.map((p) => p.part?.id)).toEqual(['a', 'b', undefined])
  expect(picks[0].status).toBe('have')
})
