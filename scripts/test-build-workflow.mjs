import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'

const workflow = parse(readFileSync('.github/workflows/build.yml', 'utf8'))

test('build workflow tests and packs without changing or publishing versions', () => {
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'))
  assert.equal(workflow.on.push, undefined)
  assert.equal(workflow.on.pull_request, undefined)
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
  assert.equal(workflow.permissions.contents, 'read')
  const job = workflow.jobs.build
  assert.deepEqual(job.strategy.matrix.os, ['ubuntu-latest', 'windows-latest'])
  assert.equal(job.steps.find(step => step.uses === 'actions/checkout@v4').with['persist-credentials'], false)
  const run = job.steps.map(step => step.run || '').join('\n')
  for (const command of ['npm run setup:build', 'npm run test:build-setup', 'npm run build', 'npm run test:ai', 'npm run test:serial', 'node scripts/integration.mjs', 'npm pack']) assert.ok(run.includes(command), `missing ${command}`)
  assert.doesNotMatch(run, /\bgit\s+(?:commit|tag|push)\b|\bgh\s+release\b|\bnpm\s+(?:publish|version)\b|release-version\.mjs/)
  assert.match(run, /git diff --exit-code -- package\.json/)
  const artifact = job.steps.find(step => step.uses === 'actions/upload-artifact@v4')
  assert.ok(artifact)
  assert.equal(artifact.with['if-no-files-found'], 'error')
  assert.match(artifact.with.path, /build-artifact\/\*\.tgz/)
})
