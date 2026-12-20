import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectEnvironment } from '../project-config.mjs'

test('named projects persist their workspace and isolate cluster data', t => {
  const temp = mkdtempSync(join(tmpdir(), 'dispatch-project-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const first = mkdirSync(join(temp, 'first'), { recursive: true })
  const second = mkdirSync(join(temp, 'second'), { recursive: true })
  const base = join(temp, 'data')
  const one = projectEnvironment('one', first, '41801', base)
  const two = projectEnvironment('two', second, '41802', base)
  assert.notEqual(one.DISPATCH_HOME, two.DISPATCH_HOME)
  assert.deepEqual(one, projectEnvironment('one', first, '41801', base))
  assert.throws(() => projectEnvironment('one', second, '41801', base), /already bound/)
  assert.throws(() => projectEnvironment('../escape', first, '41801', base), /Usage/)
  assert.throws(() => projectEnvironment('one', first, '41732', base), /project port/)
})
