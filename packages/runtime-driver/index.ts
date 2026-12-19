import type { PreflightReport } from '@dsh-cloud/contracts/runtime'
import { processDriver } from './process.ts'

export interface RuntimeEndpoint {
  listen: { host: string; port: number; path: string }
  callbackURL(port: number): string
}

export interface RuntimeInstance {
  exited: Promise<void>
  stop(): Promise<void>
}

export interface RuntimeDriver {
  endpoint(url?: string): RuntimeEndpoint
  install(source: string, artifact: string): Promise<{ log: string; code: number | null }>
  preflight(artifact: string): Promise<PreflightReport>
  startRuntime(artifact: string, connection: { url: string; token: string }): Promise<RuntimeInstance>
}

export function runtimeDriver(name = 'process'): RuntimeDriver {
  if (name === 'process') return processDriver
  throw new Error(`Unsupported RUNTIME_DRIVER: ${name}`)
}
