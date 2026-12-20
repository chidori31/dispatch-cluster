import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { projectEnvironment } from './project-config.mjs'

export function projectManager(root, home, currentPort) {
  const base = join(home, 'projects')
  const opening = new Set()
  const active = new Map()

  function list() {
    if (!existsSync(base)) return []
    return readdirSync(base, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(entry.name))
      .flatMap(entry => {
        try {
          const { project, port } = JSON.parse(readFileSync(join(base, entry.name, 'project.json'), 'utf8'))
          return port ? [{ id: entry.name, folder: project, port }] : []
        } catch { return [] }
      })
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  async function open(id, folder, requestedPort) {
    if (opening.has(id)) throw Error('Проект уже запускается')
    opening.add(id)
    try {
      const entries = list()
      const existing = entries.find(entry => entry.id === id)
      if (folder && existing) throw Error('Такой проект уже существует')
      if (!folder && !existing) throw Error('Проект не найден')
      const port = existing?.port ?? Number(requestedPort)
      if (port === currentPort || entries.some(entry => entry.port === port && entry.id !== id))
        throw Error('Порт уже назначен другому проекту')
      const env = projectEnvironment(id, existing?.folder ?? folder, String(port), base)
      const manifest = join(env.DISPATCH_HOME, 'project.json')
      if (!existing) writeFileSync(manifest, JSON.stringify({ project: env.DISPATCH_PROJECT, port }))
      const activeProject = active.get(id)
      if (activeProject) return { url: activeProject }
      const child = spawn(process.execPath, [join(root, 'server.mjs')], {
        cwd: root,
        env: { ...process.env, ...env, DISPATCH_PROJECT_CHILD: '1', DISPATCH_WRITE: '',
               DISPATCH_MANAGER_PORT: String(currentPort) },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
      })
      child.once('exit', () => active.delete(id))
      const url = await new Promise((resolve, reject) => {
        const failed = () => {
          clearTimeout(timer)
          reject(Error('Сервер проекта не ответил. Проверьте порт и папку проекта'))
        }
        const timer = setTimeout(() => { child.kill(); failed() }, 5000)
        child.once('error', failed)
        child.once('exit', failed)
        child.once('message', message => {
          clearTimeout(timer)
          resolve(message.url)
        })
      })
      active.set(id, url)
      return { url }
    } finally { opening.delete(id) }
  }
  return { list, open }
}
