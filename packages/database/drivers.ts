import { DatabaseRegistry } from '@dsh-cloud/database-client'
import { mysql } from '@dsh-cloud/database-driver-mysql'
import { postgres } from '@dsh-cloud/database-driver-postgres'

export const builtInDrivers = [postgres, mysql] as const

// Runtime plugins register the same drivers in their own Cordis context.
export const platformDrivers = new DatabaseRegistry()
for (const driver of builtInDrivers) platformDrivers.register(driver)
