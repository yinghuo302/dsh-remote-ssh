// Run against the existing DSH GUI. Serial RPCs are intercepted: no hardware is opened.
import assert from 'node:assert/strict'
const modulePath = process.env.PLAYWRIGHT_MODULE || 'playwright'
const { chromium } = await import(modulePath)
const url = process.env.DSH_GUI_URL || 'http://127.0.0.1:10162'
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
let session = null
let revision = 0
let cursor = 0
let written = ''
let signalWrite
const wrote = new Promise(resolve => { signalWrite = resolve })
let signalClose
const closed = new Promise(resolve => { signalClose = resolve })
await page.route('**/dsh-remote-ssh/api', async route => {
  const body = route.request().postDataJSON()
  if (!body?.endpoint?.startsWith('serial.')) return route.continue()
  assert.equal(route.request().headers().origin, new URL(url).origin, 'serial RPC must carry its same-origin browser header')
  let value
  switch (body.endpoint) {
    case 'serial.ports': value = { ports: [{ path: '/dev/ttyUSB0', label: 'test port' }] }; break
    case 'serial.sessions': value = { sessions: session ? [session] : [], epoch: 'browser-test', revision }; break
    case 'serial.open':
      assert.equal(body.payload.path, '/dev/ttyUSB0')
      assert.equal(body.payload.baudRate, 115200)
      session = { id: 'serial-browser-test', path: body.payload.path, baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false, status: 'connected', error: null, startCursor: 0, endCursor: 0 }
      revision++
      value = session
      break
    case 'serial.read': {
      const text = cursor === 0 ? 'ready\r\n' : ''
      cursor += Buffer.byteLength(text)
      value = { id: session?.id, data: Buffer.from(text).toString('base64'), cursor, endCursor: cursor, dropped: false, more: false }
      break
    }
    case 'serial.write': written += Buffer.from(body.payload.data, 'base64').toString('utf8'); signalWrite(); value = { id: session?.id, bytes: Buffer.from(body.payload.data, 'base64').length }; break
    case 'serial.close': session = null; revision++; signalClose(); value = { closed: true }; break
    default: throw new Error('Unexpected serial RPC: ' + body.endpoint)
  }
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, value }) })
})
try {
  await page.goto(url, { waitUntil: 'domcontentloaded' })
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
  await terminal.focus()
  await page.keyboard.type('x')
  await Promise.race([wrote, new Promise((_, reject) => setTimeout(() => reject(new Error('serial write timed out')), 5000))])
  assert.equal(written, 'x')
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
