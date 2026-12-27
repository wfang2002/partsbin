import { expect, it } from 'vitest'
import { parseBom } from '../import/bom'
import { buildInventory } from './inventory'
import { buildPickList } from './picklist'
import type { BomLine, Part } from './types'

function pick(line: Partial<BomLine>, candidates: (Partial<Part> & { qty?: number })[]) {
  const parts = candidates.map((p, i) => ({ id: String(i), specs: {}, tags: [], ...p }))
  const stock = parts.map(p => ({ id: p.id, partId: p.id, locationId: 'box', qty: p.qty ?? 20, lastSeenAt: 1 }))
  return buildPickList(buildInventory([], parts, stock, []), [{ mpn: 'unknown', qty: 4, ...line }], () => parts[0])[0]
}

it('ranks resistance, size, tolerance and power ahead of number similarity', () => {
  const line = parseBom('Reference,MPN,Value,Package,Tolerance,Power\nR1,RC0603-X,4k7,0603,1%,1/8W')[0]
  const result = pick(line, [
    { mpn: 'RC0603-Y', description: 'RES 47K 1% 1/4W 0603' },
    { description: 'RES 4.7K 5% 1/4W 0603' },
    { description: 'RES 4.7K 1% 100mW 0603' },
    { description: 'RES 4.7K 1% 1/4W 0805' },
    { mpn: 'different', specs: { Resistance: '4700 Ohms', 'Package / Case': '1608 Metric', Tolerance: '±0.5%', Power: '250mW' } },
  ])
  expect(result.suggestion?.mpn).toBe('different')
  expect(result.comparison?.checks).toEqual([])
  expect(result.part).toBeUndefined()
  expect(result.status).toBe('missing')
})

it('compares microfarads to nanofarads and rejects lower voltage or incompatible dielectric', () => {
  const result = pick({ refs: 'C1', mpn: '100nF 16V X7R 0805' }, [
    { description: 'CAP CER 100NF 10V X7R 0805' },
    { description: 'CAP CER 100NF 25V X5R 0805' },
    { specs: { Capacitance: '0.1 µF', 'Voltage - Rated': '25 V', Package: '0805', Dielectric: 'X7R' } },
  ])
  expect(result.suggestion?.id).toBe('2')
  expect(result.comparison?.details).toContain('25V')
})

it('checks rated and saturation current separately and ignores inductor DC resistance', () => {
  const line = parseBom('Designator,Value,Size,Current,Isat\nL3,10uH,4x4mm,1.2,2')[0]
  const base = { Inductance: '0.01 mH', 'DC Resistance': '50mΩ', Size: '4.0 × 4.0 mm' }
  const result = pick(line, [
    { specs: { ...base, 'Rated Current': '1A', Isat: '3A' } },
    { specs: { ...base, 'Current Rating': '2A', 'Current - Saturation (Isat)': '1500mA' } },
    { specs: { ...base, 'Current Rating (Amps)': '1500 mA', 'Saturation Current': '2A' } },
  ])
  expect(result.suggestion?.id).toBe('2')
  expect(result.comparison?.checks).toEqual([])
})

it('selects the closest available nominal value and flags the difference', () => {
  const result = pick({ mpn: '10k 0603' }, [
    { description: 'RES 9.1k 0603' }, { description: 'RES 10.2k 0603' },
    { description: 'RES 10k 0603', qty: 0 },
  ])
  expect(result.suggestion?.id).toBe('1')
  expect(result.comparison?.checks).toContain('value +2%')
})

it('does not fall back to a fuzzy part number for incompatible passives', () => {
  expect(pick({ mpn: '10uH 0805 2A' }, [
    { description: '10uF 0805' }, { description: '10uH 0603 2A' },
    { description: '10uH 0805 1A' }, { description: '100uH 0805 2A' },
  ]).suggestion).toBeUndefined()
})

it('prefers available quantity and flags missing specification data', () => {
  const result = pick({ mpn: '10k 1% 0603' }, [
    { description: 'RES 10k 0603', qty: 1 }, { description: 'RES 10k 0603', qty: 4 },
  ])
  expect(result.suggestion?.id).toBe('1')
  expect(result.comparison?.checks).toContain('tolerance unknown')
})

it('preserves an exact short part and offers a stocked alternative', () => {
  const result = pick({ mpn: 'ORIGINAL' }, [
    { mpn: 'ORIGINAL', description: 'RES 0R 0603', qty: 1 },
    { description: 'RES 0Ω 0603' },
  ])
  expect(result.part?.mpn).toBe('ORIGINAL')
  expect(result.status).toBe('short')
  expect(result.suggestion?.id).toBe('1')
})

it('keeps manual links and non-passive text search', () => {
  const parts = [{ mpn: 'LM358DR' }, { mpn: 'LM358P', qty: 1 }]
  expect(pick({ mpn: 'LM358' }, parts).suggestion?.mpn).toBe('LM358DR')
  expect(pick({ mpn: 'LM358', partId: '1' }, parts).part?.mpn).toBe('LM358P')
})

it('does not treat a decimal-stripped value as an exact part number', () => {
  const result = pick({ mpn: '1.0uF', refs: 'C1' }, [
    { mpn: '10uF' }, { mpn: 'ALT', specs: { Capacitance: '1000nF' } },
  ])
  expect(result.part).toBeUndefined()
  expect(result.suggestion?.mpn).toBe('ALT')
})

it('uses explicit column units and compares size codes against dimensions', () => {
  const [line] = parseBom('Ref,Inductance (uH),Current (mA),Package\nL1,4.7,1200,4040')
  expect(line.mpn).toBe('4.7uH 4040 1200mA')
  const result = pick(line, [
    { description: 'IND 4.7uH 900mA 4040' }, { description: 'IND 4.7uH 2A 4x4mm' },
  ])
  expect(result.suggestion?.id).toBe('1')
  expect(result.comparison?.checks).toEqual([])
})

it('keeps different specs separate and distinguishes metric 0603 from imperial 0603', () => {
  const lines = parseBom('Ref,MPN,Capacitance (nF),Voltage,Footprint\nC1,ABC,100,10,0603 Metric\nC2,ABC,100,25,0603')
  expect(lines).toHaveLength(2)
  const parts = [{ description: 'CAP 100nF 25V 0603' }, { description: 'CAP 100nF 16V 0201' }]
  expect(pick(lines[0], parts).suggestion?.id).toBe('1')
  expect(pick(lines[1], parts).suggestion?.id).toBe('0')
})

it('does not recommend an unrelated near-number when a passive has no known value', () => {
  expect(pick({ mpn: 'XYZ', refs: 'R1' }, [{ mpn: 'XYZ1' }]).suggestion).toBeUndefined()
})

it('uses the original rating when an exact part has no stock and the BOM omits it', () => {
  const result = pick({ mpn: 'ORIGINAL', valueAndPackage: '10uF 0805' }, [
    { mpn: 'ORIGINAL', description: '10uF 25V 0805', qty: 0 },
    { description: '10uF 10V 0805' }, { description: '10uF 35V 0805' },
  ])
  expect(result.suggestion?.id).toBe('2')
})

it('breaks otherwise equal ties by the closest sufficient current rating', () => {
  expect(pick({ mpn: '10uH 2A' }, [
    { description: 'IND 10uH 5A' }, { description: 'IND 10uH 2.1A' },
  ]).suggestion?.id).toBe('1')
})
