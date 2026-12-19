import { DatabaseRegistry } from '@dsh-cloud/database-client'
import { mysql } from '@dsh-cloud/database-driver-mysql'
import { postgres } from '@dsh-cloud/database-driver-postgres'

export const builtInDrivers = [postgres, mysql] as const

// Platform access precedes Worker boot. Runtime slots use a separate registry scoped to Cordis.
export const platformDrivers = new DatabaseRegistry()
for (const driver of builtInDrivers) platformDrivers.register(driver)
