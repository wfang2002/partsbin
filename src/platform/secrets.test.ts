import { expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { secrets } from './secrets'

vi.mock('./env', () => ({ platformKind: 'desktop' }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

it('shares overlapping Keychain requests for each item without retaining credentials', async () => {
  const native = vi.mocked(invoke).mockReset().mockResolvedValue('sample')
  await Promise.all([secrets.get('a'), secrets.get('a'), secrets.get('b')])
  expect(native).toHaveBeenCalledTimes(2)
  await secrets.get('a')
  expect(native).toHaveBeenCalledTimes(3)
})

it('allows a retry after a rejected Keychain request', async () => {
  const native = vi.mocked(invoke).mockReset().mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce(null)
  await expect(secrets.get('key')).rejects.toThrow('Denied')
  await expect(secrets.get('key')).resolves.toBeUndefined()
  expect(native).toHaveBeenCalledTimes(2)
})
