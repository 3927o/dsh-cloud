import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Entry } from '@napi-rs/keyring'
import { parseCredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { CredentialRequest, MutateRecord } from '@dsh-cloud/contracts/runtime'
import type { SettingsChange } from '@dsh-cloud/contracts/workbench'
import type { ModelProvider } from '@dsh-cloud/contracts'
import { databaseCredential, databaseKey, databaseRecord, databaseSlot, DEFAULT_MODEL, defaultSelection,
  isDatabaseCredential, isManagedCredential, isModelRef, isProviderKey, modelRecord, PlatformError, providerConfig,
  providerKey, resolveModelRef, SecretBox } from '@dsh-cloud/platform'
import { configureProvider, probeDatabase, validateConfig, validateProvider } from '@dsh-cloud/platform/settings'
import { saveFile } from '../files.ts'

type Values = Map<string, CredentialRecord | string>
const invalid = (message: string) => new PlatformError(400, message)

export class LocalSettings {
  private readonly file: string
  private data: Values = new Map()
  private readonly writes = new Map<string, Promise<void>>()
  private keyId = randomUUID()
  private box?: SecretBox

  constructor(dir: string) {
    this.file = join(dir, 'credentials')
    let encoded
    try { encoded = readFileSync(this.file, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    const { keyId, ciphertext } = JSON.parse(encoded)
    const key = new Entry('dsh-cloud.local', keyId).getPassword()
    if (!key) throw new Error('系统凭据存储中缺少本项目的加密密钥，无法读取开发配置。')
    this.keyId = keyId
    this.box = new SecretBox(key)
    this.data = new Map(this.box.decrypt<[string, CredentialRecord | string][]>(ciphertext))
  }

  private save(next: Values) {
    if (!this.box) {
      const key = randomBytes(32).toString('base64')
      new Entry('dsh-cloud.local', this.keyId).setPassword(key)
      this.box = new SecretBox(key)
    }
    saveFile(this.file, JSON.stringify({ keyId: this.keyId, ciphertext: this.box.encrypt([...next]) }))
    this.data = next
  }

  private read(key: string) {
    const value = this.data.get(key)
    return typeof value === 'string' ? undefined : value
  }

  private list() {
    return [...this.data].flatMap(([key, value]) =>
      typeof value === 'string' ? [] : [{ key: parseCredentialKey(key), kind: value.kind }])
  }

  private async resolve(ref: string) {
    const value = isModelRef(ref) ? await resolveModelRef(ref, async key => this.read(key)) : this.data.get(ref)
    if (typeof value === 'string') return { value, source: 'local' }
  }

  async credential(request: CredentialRequest, signal: AbortSignal, mutate: MutateRecord) {
    switch (request.method) {
      case 'resolve': return this.resolve(request.ref)
      case 'listRecords': return this.list()
      case 'readRecord': return this.read(request.key)
    }
    const { key } = request
    if (isManagedCredential(key)) throw invalid('请在开发配置中修改此资源。')
    // Serialize the entire read/modify/write for this key, including the plugin callback.
    const previous = this.writes.get(key)
    const done = Promise.withResolvers<void>()
    this.writes.set(key, done.promise)
    try {
      await previous
      signal.throwIfAborted()
      const current = this.read(key)
      const record = request.method === 'modifyRecord' ? await mutate(current) : undefined
      if (request.method === 'modifyRecord' && !record) return current
      const next = new Map(this.data)
      if (record) next.set(key, record)
      else next.delete(key)
      this.save(next)
      return record
    } finally {
      if (this.writes.get(key) === done.promise) this.writes.delete(key)
      done.resolve()
    }
  }

  summary() {
    const providers: ModelProvider[] = []
    const databases = []
    const secrets = []
    for (const [key, value] of this.data) {
      if (typeof value === 'string') secrets.push(key)
      else if (isProviderKey(key)) {
        const { id, name, protocol, models, baseURL } = providerConfig(value)!
        providers.push({ id, name, protocol, models, baseURL })
      } else if (isDatabaseCredential(key)) {
        const { config, readonly } = databaseCredential(value)
        const url = new URL(config.url)
        databases.push({ slot: databaseSlot(key), type: config.type, readonly, poolSize: config.poolSize ?? 10, target: url.host + url.pathname })
      }
    }
    return { providers, defaultModel: defaultSelection(this.read(DEFAULT_MODEL)) ?? null, databases, secrets }
  }

  async configure(input: SettingsChange) {
    const next = new Map(this.data)
    switch (input.kind) {
      case 'secret':
        if (isModelRef(input.ref)) throw invalid('该凭据名已由模型连接保留。')
        if (input.value === null) next.delete(input.ref)
        else next.set(input.ref, input.value)
        break
      case 'provider': {
        const key = providerKey(input.id)
        if (input.value) {
          validateProvider(input.value)
          next.set(key, modelRecord(configureProvider(input.id, input.value, providerConfig(this.read(key)))))
        } else next.delete(key)
        const selected = defaultSelection(this.read(DEFAULT_MODEL))
        if (selected?.provider === input.id && !input.value?.models.some(m => m.id === selected.model)) next.delete(DEFAULT_MODEL)
        break
      }
      case 'default': {
        const target = input.value
        if (!target) next.delete(DEFAULT_MODEL)
        else {
          const provider = providerConfig(this.read(providerKey(target.provider)))
          if (!provider?.models.some(m => m.id === target.model)) throw invalid('请选择已配置的模型。')
          next.set(DEFAULT_MODEL, modelRecord(target))
        }
        break
      }
      case 'removeDatabase':
        next.delete(databaseKey(input.slot))
        break
      case 'probe':
      case 'database': {
        const key = databaseKey(input.slot)
        const current = this.read(key)
        if (input.kind === 'database') {
          if (input.action === 'add' && current) throw new PlatformError(409, '数据库名称已存在，请编辑已有数据库。')
          if (input.action === 'edit' && !current) throw new PlatformError(409, '数据库已删除，请重新添加。')
        }
        const { type, readonly, poolSize } = input.value
        const url = input.value.url ?? (current && databaseCredential(current).config.url)
        if (!url) throw invalid('请填写数据库连接地址。')
        const config = { type, url, poolSize }
        if (input.kind === 'probe') return probeDatabase(config, readonly)
        validateConfig(config)
        next.set(key, databaseRecord(config, readonly))
      }
    }
    this.save(next)
  }
}
