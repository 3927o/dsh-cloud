import { DatabaseRegistry } from '@dsh-cloud/database-client'
import { mysql } from '@dsh-cloud/database-driver-mysql'
import { postgres } from '@dsh-cloud/database-driver-postgres'
import { sqlite } from '@dsh-cloud/database-driver-sqlite'

export const builtInDrivers = [postgres, mysql, sqlite] as const

// Platform access precedes Worker boot. Runtime slots use a separate registry scoped to Cordis.
export const platformDrivers = new DatabaseRegistry()
for (const driver of builtInDrivers) platformDrivers.register(driver)
