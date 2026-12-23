import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { z } from 'zod'
import { BASE_VERSION, DSH_VERSION, readProfile } from '@dsh-cloud/platform/profiles'
import { ensureLocalDirectory } from '../project.ts'
import { saveFile } from '../files.ts'
import { archiveProfile } from './archive.ts'
import { Platform, siteOrigin, type Deployment } from './platform.ts'
import { Terminal } from './terminal.ts'

const target = z.object({ site: z.string().transform(siteOrigin), workspaceId: z.uuid(), agentId: z.uuid() })

async function previousTarget(file: string) {
  let text
  try { text = await readFile(file, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  try { return target.parse(JSON.parse(text)) }
  catch { throw new Error('部署目标格式无效，请检查或移除 .dsh-cloud/deploy.json 后重试。') }
}

async function chooseTarget(terminal: Terminal, file: string) {
  const previous = await previousTarget(file)
  const site = siteOrigin(await terminal.ask('平台站点根地址', previous?.site))
  const platform = new Platform(site, terminal)
  const system = await platform.system()
  if (system.dshVersion !== DSH_VERSION || system.profileBaseVersion !== BASE_VERSION) {
    throw new Error('版本不匹配，未修改依赖。请使用与平台匹配的 CLI 和 Profile。\n' +
      'DSH · 本地 ' + DSH_VERSION + '，平台 ' + system.dshVersion + '\n' +
      'profile-base · 本地 ' + BASE_VERSION + '，平台 ' + system.profileBaseVersion)
  }

  const current = previous?.site === site ? previous : undefined
  const workspaces = await platform.workspaces()
  if (!workspaces.length) throw new Error('当前账号没有可用工作空间。')
  const workspace = await terminal.choose('工作空间', workspaces, current?.workspaceId)
  if (workspace.role === 'viewer') throw new Error('当前账号只有查看权限。仅工作空间成员和所有者可以部署。')
  const agents = await platform.agents(workspace.id)
  const chosen = await terminal.choose('Agent', [...agents, { id: '', name: '新建 Agent' }],
    workspace.id === current?.workspaceId ? current.agentId : undefined)
  let agent = chosen
  if (!chosen.id) {
    const name = await terminal.ask('新 Agent 名称')
    if (!name) throw new Error('Agent 名称不能为空。')
    agent = await platform.createAgent(workspace.id, name)
  }
  saveFile(file, JSON.stringify({ site, workspaceId: workspace.id, agentId: agent.id }, null, 2) + '\n')
  return { site, workspace, agent, platform, system }
}

function report(version: Deployment) {
  const report = version.preflightReport
  if (report) {
    console.log('预检阶段 · ' + report.stage)
    const labels = { passed: '通过', failed: '失败', skipped: '跳过' }
    for (const check of report.checks) {
      console.log(stripVTControlCharacters('  ' + labels[check.status] + ' · ' + check.title + ' · ' + check.detail))
    }
    if (report.error && !report.checks.some(check => check.detail === report.error)) {
      console.error(stripVTControlCharacters(report.error))
    }
  }
  if (version.status === 'failed' || report?.ok === false) throw new Error('预检失败，原激活版本保持不变。')
  if (version.status !== 'ready' || !report?.ok) throw new Error('已上传，未激活。请在版本管理页检查预检状态。')
}

export async function deploy(dir: string) {
  await readProfile(dir)
  await ensureLocalDirectory(dir)
  const terminal = new Terminal()
  try {
    const { site, workspace, agent, platform, system } = await chooseTarget(terminal, join(dir, '.dsh-cloud/deploy.json'))
    const { archive, files } = await archiveProfile(dir, system.maxUploadBytes)
    const consoleURL = site + '/console/#/' + workspace.id
    console.log('部署目标 · ' + site + ' / ' + JSON.stringify(workspace.name) + ' / ' + JSON.stringify(agent.name) + ' · ' + agent.id)
    console.log('静态检查通过 · ' + files.length + ' 个文件 · ' + archive.length + ' / ' + system.maxUploadBytes + ' 字节')
    for (const path of files) console.log('  ' + JSON.stringify(path))
    const summary = await terminal.ask('版本说明（可留空）')
    if (!await terminal.confirm('确认上传以上文件？')) {
      console.log('已取消，未上传。')
      return
    }
    console.log('正在上传并等待平台预检…')
    const version = await platform.upload(agent.id, archive, summary)
    console.log('版本 ID · ' + version.id)
    console.log('版本管理 · ' + consoleURL + '/versions/' + agent.id)
    report(version)

    const config = consoleURL + '/config/' + agent.id
    try {
      if (!await platform.hasModels(agent.id)) console.log('未配置模型，激活后暂时无法对话。运行配置 · ' + config)
    } catch (error) {
      throw new Error('已上传，无法查询模型配置。请在版本管理页查看激活状态。' + (error as Error).message, { cause: error })
    }
    if (!version.canActivate && !version.isActive) {
      console.log('已上传，未激活。请绑定可写会话库后，在版本管理页激活本版本，无需再次上传。运行配置 · ' + config)
      return
    }
    if (!version.isActive) {
      if (!await terminal.confirm('激活本次上传的版本？')) {
        console.log('已上传，未激活。')
        return
      }
      try { await platform.activate(agent.id, version.id) }
      catch (error) { throw new Error('已上传，未激活。激活失败。' + (error as Error).message, { cause: error }) }
    }
    console.log('已激活 · ' + version.id)
  } finally {
    terminal.close()
  }
}
