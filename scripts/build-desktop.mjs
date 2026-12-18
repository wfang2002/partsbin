import { execFileSync, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

// Keep the release identity stable across local macOS updates. Respect explicit
// signing choices (including Developer ID for distribution) and never guess a team.
const env = { ...process.env }
if (process.platform === 'darwin' && !env.APPLE_SIGNING_IDENTITY && !env.APPLE_CERTIFICATE) {
  const identities = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' })
  const developers = [...identities.matchAll(/\b([A-F0-9]{40}) "Apple Development: [^"]+"/gi)]
  if (developers.length === 1) {
    env.APPLE_SIGNING_IDENTITY = developers[0][1]
    console.log('Signing the local Mac app with the available Apple Development identity.')
  } else {
    console.warn('Set APPLE_SIGNING_IDENTITY for consistent Keychain access across macOS builds.')
  }
}

const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js')
const result = spawnSync(process.execPath, [cli, 'build', ...process.argv.slice(2)], { stdio: 'inherit', env })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
