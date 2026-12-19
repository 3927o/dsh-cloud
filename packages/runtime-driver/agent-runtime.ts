import { rm } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

// Either side can be killed. The Worker also removes this workspace after reaping the child.
const home = dirname(process.cwd())
if (!process.env.RUNTIME_TOKEN || !/^dsh-runtime-[a-zA-Z0-9]{6}$/.test(basename(home))) {
  throw new Error('AgentRuntime must be started by the process driver')
}
try {
  await import('../../apps/agent-runtime/main.ts')
} finally {
  process.chdir(dirname(home))
  await rm(home, { recursive: true, force: true })
}
