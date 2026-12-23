import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { initProfile } from './project.ts'

const usage = `dsc init <目录>
在新目录或空目录中创建 DSH Profile，安装依赖并执行静态检查。

dsc dev
在当前 Profile 目录启动本地开发工作台。

dsc deploy
选择目标平台和 Agent，检查并上传当前 Profile，预检通过后可选择激活。`

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h' } },
  })
  if (values.help || !positionals.length) {
    console.log(usage)
    return
  }
  const [command, target] = positionals
  if (command === 'dev' && positionals.length === 1) {
    const { dev } = await import('./local/server.ts')
    return dev(process.cwd())
  }
  if (command === 'deploy' && positionals.length === 1) {
    const { deploy } = await import('./deploy/index.ts')
    return deploy(process.cwd())
  }
  if (command !== 'init' || positionals.length !== 2 || !target) throw new Error(usage)
  const dir = resolve(target)
  await initProfile(dir)
  console.log(`已创建 Profile 并通过静态检查。项目目录为 ${dir}`)
  console.log('在 cordis.patch.yml 修改系统提示词，在 plugins/count-characters.ts 修改示例工具。')
}

try { await main() }
catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
