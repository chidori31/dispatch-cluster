import { projectEnvironment } from './project-config.mjs'

try {
  Object.assign(process.env, projectEnvironment(...process.argv.slice(2)))
  await import('./server.mjs')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
