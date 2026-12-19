/** Isolated boot without database access or deployment credentials. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BASE_VERSION, inspectProfile } from '@dsh-cloud/platform/profiles'
import { AgentRuntime } from './runtime/index.ts'

const logs: { level: string; message: string }[] = []
let runtime: AgentRuntime | undefined
try {
  const profileDir = process.argv[2]!
  const { slots, versions } = await inspectProfile(profileDir)
  const base = JSON.parse(await readFile(join(profileDir, 'node_modules/@dsh-cloud/profile-base/package.json'), 'utf8'))
  if (base.version !== BASE_VERSION) throw new Error(`Installed profile-base version mismatch: ${base.version}`)
  runtime = new AgentRuntime({ profileDir, slots, preflight: true,
    onLog: (level, message) => logs.push({ level, message }) })
  await runtime.init()
  process.send?.({ ok: true, slots, versions, logs })
} catch (error) {
  process.send?.({ ok: false, error: error instanceof Error ? error.message : String(error), logs })
  process.exitCode = 1
} finally {
  await runtime?.dispose()
}
