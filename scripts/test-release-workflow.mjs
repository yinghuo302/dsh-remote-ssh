import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'

const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8'))

test('release is manually orchestrated and derives next dev after verified release', () => {
  assert.equal(workflow.on.push, undefined)
  assert.equal(workflow.on.workflow_dispatch.inputs.release_version.required, true)
  assert.equal(workflow.on.workflow_dispatch.inputs.next_dev_version, undefined)
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.mode.options, ['new', 'resume'])
  assert.equal(workflow.concurrency.group, 'release-${{ github.repository }}')
  assert.equal(workflow.concurrency['cancel-in-progress'], false)
  assert.equal(workflow.permissions.contents, 'read')
  const prepare = workflow.jobs.prepare.steps.find(step => step.id === 'release').run
  assert.match(prepare, /git push --atomic/)
  assert.match(prepare, /release-version\.mjs derive/)
  assert.match(prepare, /Release tag already exists/)
  assert.doesNotMatch(prepare, /git push .*--force/)
  assert.equal(workflow.jobs.verify.steps.find(step => step.uses === 'actions/checkout@v4').with.ref, 'refs/tags/${{ needs.prepare.outputs.tag }}')
  assert.deepEqual(workflow.jobs.release.needs, ['prepare', 'verify', 'serial-windows'])
  assert.equal(workflow.jobs['serial-windows']['runs-on'], 'windows-latest')
  assert.match(workflow.jobs.verify.steps.find(step => step.name === 'Test serial and workbench').run, /npm run test:serial/)
  assert.match(workflow.jobs.verify.steps.find(step => step.name === 'End-to-end integration').run, /integration\.mjs/)
  assert.deepEqual(workflow.jobs['next-dev'].needs, ['prepare', 'release'])
  const asset = workflow.jobs.verify.steps.find(step => step.uses === 'actions/upload-artifact@v4').with.path
  assert.match(asset, /needs\.prepare\.outputs\.asset/)
  assert.match(prepare, /dsh-remote-ssh-\$RELEASE_VERSION\.tgz/)
  const publish = workflow.jobs.release.steps.find(step => step.name === 'Create GitHub Release')
  assert.match(publish.run, /gh release create/)
  assert.equal(publish.if, "steps.existing.outputs.exists == 'false'")
  const recovery = workflow.jobs.release.steps.find(step => step.id === 'existing').run
  assert.match(recovery, /gh release upload/)
  assert.match(recovery, /gh release edit .*--draft=false/)
  assert.doesNotMatch(recovery, /--clobber/)
  assert.match(workflow.jobs['next-dev'].steps.at(-1).run, /Default branch advanced/)
  assert.equal(workflow.jobs['publish-npm'], undefined)
})
