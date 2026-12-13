// Run against the existing DSH GUI. Serial RPCs are intercepted: no hardware is opened.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const modulePath = process.env.PLAYWRIGHT_MODULE || 'playwright'
const { chromium } = await import(modulePath)
const url = process.env.DSH_GUI_URL || 'http://127.0.0.1:10162'
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
await page.addInitScript(() => {
  const NativeEventSource = window.EventSource
  const sources = new Set()
  window.EventSource = class {
    constructor(url, options) {
      if (!String(url).endsWith('/dsh-remote-ssh/events')) return new NativeEventSource(url, options)
      this.readyState = 1
      sources.add(this)
      setTimeout(() => this.onopen?.(), 0)
    }
    close() { this.readyState = 2; sources.delete(this) }
  }
  window.__testSerialEvent = event => { for (const source of sources) source.onmessage?.({ data: JSON.stringify(event) }) }
})
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
const bundle = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
if (process.env.DSH_INJECT_CLIENT === '1') {
  await page.route('**/*dsh-remote-ssh/client.js*', async route => {
    const response = await route.fetch()
    const text = await response.text()
    const marker = '// dsh-remote-ssh 1.3.1-dev.0 — 由 scripts/build.mjs 生成，请勿手改。'
    const ending = "\n    return Object.defineProperty({ ...module.exports }, Symbol.toStringTag, { value: 'Module' });\n  }\n});"
    const start = text.indexOf(marker)
    const end = text.indexOf(ending, start) + ending.length
    assert.ok(start >= 0 && end > start && text.indexOf(marker, start + 1) < 0, 'page must contain exactly one identifiable plugin bundle')
    const headers = { ...response.headers() }
    delete headers['content-length']
    delete headers['content-encoding']
    await route.fulfill({ response, headers, body: text.slice(0, start) + bundle + text.slice(end) })
  })
}
let session = null
let revision = 0
let cursor = 0
let dataVersion = 0
let written = ''
let queuedOutput = ''
let signalOutputRead
const outputRead = new Promise(resolve => { signalOutputRead = resolve })
const readTimes = []
let signalReadAfterWrite
const readAfterWrite = new Promise(resolve => { signalReadAfterWrite = resolve })
let signalWrite
const wrote = new Promise(resolve => { signalWrite = resolve })
let signalClose
const closed = new Promise(resolve => { signalClose = resolve })
await page.route('**/dsh-remote-ssh/api', async route => {
  const body = route.request().postDataJSON()
  if (body?.endpoint === 'debug.report') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value: { logged: true } }) })
  if (!body?.endpoint?.startsWith('serial.')) return route.continue()
  assert.equal(route.request().headers().origin, new URL(url).origin, 'serial RPC must carry its same-origin browser header')
  let value
  switch (body.endpoint) {
    case 'serial.ports': value = { ports: [{ path: '/dev/ttyUSB0', label: 'test port' }] }; break
    case 'serial.sessions': value = { sessions: session ? [session] : [], epoch: 'browser-test', revision, outputNotifications: 1 }; break
    case 'serial.open':
      assert.equal(body.payload.path, '/dev/ttyUSB0')
      assert.equal(body.payload.baudRate, 115200)
      session = { id: 'serial-browser-test', path: body.payload.path, baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false, status: 'connected', error: null, startCursor: 0, endCursor: 0 }
      revision++
      value = session
      break
    case 'serial.read': {
      readTimes.push(Date.now())
      if (written) signalReadAfterWrite()
      const text = cursor === 0 ? 'ready\r\n' : queuedOutput
      if (cursor === 0) dataVersion = 1
      if (queuedOutput) { queuedOutput = ''; signalOutputRead() }
      cursor += Buffer.byteLength(text)
      value = { id: session?.id, data: Buffer.from(text).toString('base64'), cursor, endCursor: cursor, dropped: false, more: false, dataVersion }
      break
    }
    case 'serial.write': written += Buffer.from(body.payload.data, 'base64').toString('utf8'); signalWrite(); value = { id: session?.id, bytes: Buffer.from(body.payload.data, 'base64').length }; break
    case 'serial.close': session = null; revision++; signalClose(); value = { closed: true }; break
    default: throw new Error('Unexpected serial RPC: ' + body.endpoint)
  }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value }) })
})
try {
  const response = page.waitForResponse(item => item.url().includes('dsh-remote-ssh/client.js'), { timeout: 30000 })
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const delivered = await (await response).text()
  assert.ok(delivered.includes(bundle), 'the page must receive the newly built plugin bundle')
  await page.getByRole('button', { name: '远程服务器', exact: true }).click({ timeout: 30000 })
  await page.getByRole('button', { name: '串口', exact: true }).click({ timeout: 30000 })
  const dialog = page.getByRole('dialog', { name: '连接宿主串口' })
  await dialog.waitFor()
  await dialog.getByLabel('串口设备').fill('/dev/ttyUSB0')
  assert.equal(await dialog.getByLabel('波特率').inputValue(), '115200')
  assert.equal(await dialog.getByLabel('数据位').inputValue(), '8')
  await dialog.getByRole('button', { name: '连接', exact: true }).click()
  await page.getByRole('tab', { name: /ttyUSB0/ }).waitFor()
  const terminal = page.locator('.lssh-serial-terminal .xterm-helper-textarea')
  await terminal.waitFor()
  await page.waitForTimeout(8200)
  const recentReads = readTimes.filter(time => time >= Date.now() - 4000)
  assert.ok(recentReads.length <= 1, `idle polling should back off to about once per 5 seconds: ${recentReads.length} reads in 4s`)
  queuedOutput = 'async output\r\n'
  dataVersion++
  await page.evaluate(version => window.__testSerialEvent({ type: 'serial-output', id: 'serial-browser-test', version }), dataVersion)
  await Promise.race([outputRead, new Promise((_, reject) => setTimeout(() => reject(new Error('serial output notification did not wake the reader')), 800))])
  await terminal.focus()
  await page.keyboard.type('x')
  await Promise.race([wrote, new Promise((_, reject) => setTimeout(() => reject(new Error('serial write timed out')), 5000))])
  assert.equal(written, 'x')
  await Promise.race([readAfterWrite, new Promise((_, reject) => setTimeout(() => reject(new Error('serial read was not woken by input')), 800))])
  for (const scheme of ['dark', 'light']) {
    await page.evaluate(value => { document.documentElement.style.colorScheme = value }, scheme)
    assert.equal(await page.locator('.lssh-serial-workspace:not([hidden])').count(), 1)
    assert.ok((await page.locator('.lssh-serial-terminal').boundingBox()).height > 300)
  }
  await page.getByRole('button', { name: '关闭串口会话' }).click()
  await page.getByRole('dialog', { name: '关闭串口会话' }).getByRole('button', { name: '关闭串口' }).click()
  await Promise.race([closed, new Promise((_, reject) => setTimeout(() => reject(new Error('serial close timed out')), 5000))])
  assert.deepEqual(pageErrors, [])
  console.log('DSH browser serial UI passed with mocked hardware (light and dark)')
} finally { await browser.close() }
