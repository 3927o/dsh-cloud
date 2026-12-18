import type { DatabaseDriver } from './create.ts'
import type { DatabaseConfig, DatabaseOptions } from './types.ts'

export class DatabaseRegistry {
  private readonly drivers = new Map<DatabaseConfig['type'], DatabaseDriver>()

  register(driver: DatabaseDriver) {
    if (this.drivers.has(driver.type)) throw new Error(`Database driver already registered: ${driver.type}`)
    this.drivers.set(driver.type, driver)
    return () => { this.drivers.delete(driver.type) }
  }

  resolve(config: DatabaseConfig) {
    const driver = this.drivers.get(config.type)
    if (!driver) throw new Error(`Database driver not registered: ${config.type}`)
    return driver.prepare(config)
  }

  async open(config: DatabaseConfig, options: DatabaseOptions = {}) {
    return this.resolve(config).open(options)
  }
}
