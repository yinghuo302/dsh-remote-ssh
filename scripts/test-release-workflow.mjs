import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'

const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8'))
test('release verifies the exact tag before publishing the verified artifact', () => {
  assert.deepEqual(workflow.on.push.tags, ['v*'])
  assert.equal(workflow.on.workflow_dispatch.inputs.tag.required, true)
  assert.equal(workflow.jobs.verify.steps.find(step => step.uses === 'actions/checkout@v4').with.ref, 'refs/tags/${{ env.RELEASE_TAG }}')
  assert.equal(workflow.jobs.release.needs, 'verify')
  const release = workflow.jobs.release.steps.find(step => step.uses?.startsWith('softprops/action-gh-release@'))
  assert.match(release.uses, /@[a-f0-9]{40}$/)
  assert.ok(workflow.jobs.release.steps.some(step => step.name === 'Confirm tag still points to verified commit'))
  assert.equal(release.with.tag_name, '${{ env.RELEASE_TAG }}')
  assert.equal(release.with.files, '${{ runner.temp }}/release-bundle/dsh-remote-ssh.tgz')
  assert.equal(release.with['fail_on_unmatched_files'], true)
  assert.equal(workflow.jobs['publish-npm'], undefined)
  assert.equal(workflow.permissions.contents, 'read')
  assert.equal(workflow.jobs.release.permissions.contents, 'write')
})
