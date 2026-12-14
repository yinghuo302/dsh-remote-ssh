// Render the packaged client in a browser with an isolated loader and mocked RPCs.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const runtime = await build({ stdin: { resolveDir: root, contents: `
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  window.__ModuleLoader__ = { load({ factory }) {
    const plugin = factory(() => React)
    plugin.injectStyles()
    createRoot(document.getElementById('app')).render(React.createElement(plugin.PanelRoot))
  } }` }, write: false, bundle: true, define: { 'process.env.NODE_ENV': '"production"' } })
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1152, height: 760 } })
  page.setDefaultTimeout(5000)
  const errors = [], deleted = [], created = []
  page.on('pageerror', error => errors.push(error.message))
  let servers = ['生产环境', '测试环境'].map((name, i) => ({ name, id: `s${i}`, username: 'tester', host: `host${i}.invalid`, port: 22, auth: 'password' }))
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="app" style="height:95vh"></div>' })
    if (url.pathname === '/dsh-remote-ssh/events') return route.fulfill({ contentType: 'text/event-stream', body: ': mock\n\n' })
    if (url.pathname !== '/dsh-remote-ssh/api') return route.abort()
    const { endpoint, payload } = route.request().postDataJSON()
    let value = {}
    if (endpoint === 'servers.list') value = { servers }
    if (endpoint === 'ssh.states') value = { states: {}, uiSessions: [], pendings: { hostkeys: [], auths: [] } }
    if (endpoint === 'serial.sessions') value = { sessions: [], epoch: 'mock', revision: 0 }
    if (endpoint === 'servers.delete') {
      deleted.push(payload.id)
      servers = servers.filter(s => s.id !== payload.id)
    }
    if (endpoint === 'ui.session.create') {
      created.push(payload.serverId)
      if (created.length === 1) return route.fulfill({ json: { ok: false, error: { message: '模拟失败' } } })
      value = { connectionId: 'c1', serverId: payload.serverId, state: { status: 'connecting' } }
    }
    return route.fulfill({ json: { ok: true, value } })
  })
  await page.goto('http://ssh-dialog.invalid/')
  await page.addScriptTag({ content: runtime.outputFiles[0].text })
  await page.addScriptTag({ path: root + 'client/client.js' })
  const dialog = name => page.getByRole('dialog', { name, exact: true })
  const manage = dialog('服务器管理'), choose = dialog('选择服务器')
  const plus = page.getByTitle('新建 SSH 会话', { exact: true })
  await page.getByTitle('服务器管理', { exact: true }).click()
  assert.equal(await page.locator('.lssh-drawer').count(), 0)
  await manage.getByLabel('搜索服务器').fill('host1')
  await manage.getByTitle('编辑服务器').click()
  await dialog('编辑服务器').waitFor()
  await page.keyboard.press('Escape')
  await manage.getByTitle('删除服务器').click()
  const confirm = dialog('删除服务器')
  await confirm.getByText('tester@host1.invalid:22').waitFor()
  await confirm.locator('button:focus').waitFor()
  assert.notEqual(await confirm.locator('button:focus').innerText(), '删除')
  await confirm.getByText('取消').click()
  assert.deepEqual(deleted, [])
  await manage.getByTitle('删除服务器').click()
  await confirm.getByRole('button', { name: '删除', exact: true }).click()
  await manage.getByText('没有匹配的服务器').waitFor()
  assert.deepEqual(deleted, ['s1'])
  await page.keyboard.press('Escape')
  await plus.click()
  await choose.getByText('添加服务器').click()
  await dialog('添加服务器').getByText('取消').click()
  await choose.getByText('取消').click()
  assert.deepEqual(created, [])
  await page.setViewportSize({ width: 390, height: 700 })
  await plus.click()
  await choose.waitFor()
  assert.ok(await choose.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
  await choose.getByText('生产环境').click()
  await choose.getByRole('alert').waitFor()
  await choose.getByText('生产环境').click()
  await choose.waitFor({ state: 'hidden' })
  const tab = page.getByRole('tab', { name: /生产环境/ })
  await tab.waitFor()
  await plus.click()
  await page.keyboard.press('Escape')
  await choose.waitFor({ state: 'hidden' })
  assert.equal(await tab.getAttribute('aria-selected'), 'true')
  assert.deepEqual(created, ['s0', 's0'])
  assert.deepEqual(errors, [])
  console.log('Server management, deletion and SSH picker browser tests passed')
} finally { await browser.close() }
