// Build the client first with npm run build:client. Install Playwright separately or set
// PLAYWRIGHT_MODULE to its module path; RPCs are mocked and no real devices are touched.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const buildRoot = resolve(process.env.DSH_SSH_BUILD_ROOT || join(root, 'build-deps'))
const { build } = createRequire(join(buildRoot, 'package.json'))('esbuild')
const runtime = await build({ stdin: { resolveDir: root, contents: `
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  window.__ModuleLoader__ = { load({ factory }) {
    const plugin = factory(() => React)
    plugin.injectStyles()
    createRoot(document.getElementById('app')).render(React.createElement(plugin.PanelRoot))
  } }` }, write: false, bundle: true, nodePaths: [join(buildRoot, 'node_modules')], define: { 'process.env.NODE_ENV': '"production"' } })
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1152, height: 760 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const server = { id: 'mock', name: '测试服务器', host: 'example.invalid', port: 22, username: 'tester', auth: 'password' }
  const serial = { id: 'serial-test', path: '/dev/test', baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', status: 'connected' }
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="app" style="height:95vh"></div>' })
    if (url.pathname === '/dsh-remote-ssh/events') return route.fulfill({ contentType: 'text/event-stream', body: ': mock\n\n' })
    if (url.pathname !== '/dsh-remote-ssh/api') return route.abort()
    const { endpoint } = route.request().postDataJSON()
    let value = {}
    if (endpoint === 'servers.list') value = { servers: [server] }
    if (endpoint === 'ssh.states') value = { states: {}, uiSessions: [], pendings: { hostkeys: [], auths: [] } }
    if (endpoint === 'ui.session.create') value = { connectionId: 'mock-session', serverId: server.id, state: { status: 'connected' } }
    if (endpoint === 'ui.session.openTerminal') value = { terminalId: 'mock-terminal', home: '/home/tester', cwd: '/home/tester' }
    if (endpoint === 'serial.sessions') value = { sessions: [serial], epoch: 'test', revision: 1 }
    if (endpoint === 'serial.read') value = { id: serial.id, data: '', cursor: 0, endCursor: 0, dropped: false, more: false, dataVersion: 0 }
    return route.fulfill({ json: { ok: true, value } })
  })
  await page.goto('http://terminal-test.invalid/')
  await page.addScriptTag({ content: runtime.outputFiles[0].text })
  await page.addScriptTag({ path: root + 'client/client.js' })
  const unrelated = await page.evaluate(() => {
    const parent = document.createElement('div')
    parent.className = 'xterm'
    parent.innerHTML = '<div class="xterm-viewport"></div>'
    document.body.appendChild(parent)
    const background = getComputedStyle(parent.firstElementChild).backgroundColor
    parent.remove()
    return background
  })
  assert.equal(unrelated, 'rgb(0, 0, 0)', 'plugin override must not affect unrelated xterm instances')
  await page.getByTitle('新建 SSH 会话').click()
  await page.getByRole('dialog', { name: '选择服务器' }).getByText('测试服务器').click()
  const ssh = page.locator('.lssh-term-host .xterm-viewport').first()
  const serialViewport = page.locator('.lssh-serial-terminal .xterm-viewport').first()
  await ssh.waitFor()
  const check = async (locator, container, expected) => {
    await locator.waitFor({ state: 'visible' })
    await page.waitForFunction(({ selector, expected }) => getComputedStyle(document.querySelector(selector)).backgroundColor === expected, { selector: container, expected })
    const values = await locator.evaluate(el => ({ viewport: getComputedStyle(el).backgroundColor, host: getComputedStyle(el.closest('.lssh-term-host, .lssh-serial-terminal')).backgroundColor, overflow: getComputedStyle(el).overflowY }))
    assert.equal(values.viewport, expected, 'xterm viewport must match the terminal theme rather than default black')
    assert.equal(values.host, expected, 'unfilled rows and padding must match the terminal theme')
    assert.notEqual(values.overflow, 'hidden', 'scrolling must remain enabled')
  }
  const heights = []
  for (const [scheme, color] of [['light', 'rgb(255, 255, 255)'], ['dark', 'rgb(23, 25, 31)']]) {
    await page.evaluate(value => { document.documentElement.style.colorScheme = value }, scheme)
    for (const [width, height] of [[1152, 760], [780, 513], [633, 447]]) {
      await page.setViewportSize({ width, height })
      await check(ssh, '.lssh-term-host', color)
      heights.push(await ssh.evaluate(el => el.getBoundingClientRect().height))
      await page.getByRole('tab', { name: /\/dev\/test/ }).click()
      await check(serialViewport, '.lssh-serial-terminal', color)
      await page.getByRole('tab', { name: /测试服务器/ }).click()
    }
  }
  assert.ok(new Set(heights).size > 1, 'terminal viewport must actually resize during the test')
  assert.deepEqual(errors, [])
  console.log('SSH and serial terminal theme/resize browser tests passed')
} finally { await browser.close() }
