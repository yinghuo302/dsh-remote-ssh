// Browser acceptance against the existing DSH page; server RPCs are mocked and no saved server is changed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
let record = { id: 'mock-device', name: '嵌入式测试设备', host: 'mock.invalid', port: 22, username: 'root', auth: 'password', aiExecMode: 'exec' }
let saveCount = 0
const errors = []
page.on('pageerror', error => errors.push(error.message))
await page.route('**/dsh-remote-ssh/api', async route => {
  const body = route.request().postDataJSON()
  let value
  switch (body?.endpoint) {
    case 'servers.list': value = { servers: [record] }; break
    case 'servers.save': record = { ...record, ...body.payload.server }; saveCount++; value = { server: record }; break
    case 'ssh.states': value = { states: {}, uiSessions: [], pendings: { hostkeys: [], auths: [] } }; break
    case 'serial.sessions': value = { sessions: [], epoch: 'test', revision: 0 }; break
    case 'debug.report': value = { logged: true }; break
    default: return route.continue()
  }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value }) })
})
try {
  const response = page.waitForResponse(item => item.url().includes('dsh-remote-ssh/client.js'), { timeout: 30000 })
  await page.goto(process.env.DSH_GUI_URL || 'http://127.0.0.1:10162', { waitUntil: 'domcontentloaded' })
  const delivered = await (await response).text()
  const bundle = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
  assert.ok(delivered.includes(bundle), 'the page must serve the newly built plugin bundle')
  await page.getByRole('button', { name: '远程服务器', exact: true }).click({ timeout: 30000 })
  await page.getByText('嵌入式测试设备', { exact: true }).waitFor()
  await page.getByTitle('编辑服务器').click()
  let dialog = page.getByRole('dialog', { name: '编辑服务器' })
  await dialog.waitFor()
  const mode = dialog.getByLabel('AI 命令执行方式')
  assert.equal(await mode.inputValue(), 'exec')
  await mode.selectOption('shell-pty')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(saveCount, 1)
  assert.equal(record.aiExecMode, 'shell-pty')
  await page.getByTitle('编辑服务器').click()
  dialog = page.getByRole('dialog', { name: '编辑服务器' })
  await dialog.waitFor()
  assert.equal(await dialog.getByLabel('AI 命令执行方式').inputValue(), 'shell-pty')
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.deepEqual(errors, [])
  console.log('DSH server execution mode browser test passed (server data mocked)')
} finally { await browser.close() }
