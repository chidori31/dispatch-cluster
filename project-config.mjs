import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function projectEnvironment(id, folder, port, base = join(homedir(), '.dispatch-cluster', 'projects')) {
  if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id ?? '') || !folder)
    throw Error('Usage: npm run project -- <id> <existing folder> <port>')
  if (!/^\d+$/.test(port ?? '') || Number(port) < 1024 || Number(port) > 65535 || Number(port) === 41732)
    throw Error('Choose a project port between 1024 and 65535 other than 41732')
  const project = realpathSync(folder)
  if (!statSync(project).isDirectory()) throw Error('Project folder must be a directory')
  const directory = join(base, id)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const manifest = join(directory, 'project.json')
  try {
    writeFileSync(manifest, JSON.stringify({ project }), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  if (JSON.parse(readFileSync(manifest, 'utf8')).project !== project)
    throw Error('This project ID is already bound to another folder')
  return {
    DISPATCH_HOME: directory, DISPATCH_PROJECT: project, DISPATCH_PORT: String(Number(port)),
  }
}
