export function buildSavePayload(form, isEdit, server) {
  const serverPayload = {
    name: String(form.name).trim(),
    host: String(form.host).trim(),
    port: Number(form.port),
    username: String(form.username).trim(),
    auth: form.auth === 'agent' ? 'agent' : form.auth === 'password' ? 'password' : 'key',
    aiExecMode: ['shell', 'shell-pty'].includes(form.aiExecMode) ? form.aiExecMode : 'exec',
    aiPtyWake: form.aiExecMode === 'shell-pty' && form.aiPtyWake === true
  }
  if (isEdit && server?.id) serverPayload.id = server.id
  if (form.auth === 'key' && String(form.keyPath).trim()) serverPayload.keyPath = String(form.keyPath).trim()
  if (form.auth === 'keytext') serverPayload.keyPath = null
  if (form.auth === 'agent') serverPayload.agentSocket = String(form.agentSocket || '').trim() || null
  const payload = { server: serverPayload }
  if (form.auth === 'key' && serverPayload.keyPath) payload.clearPrivateKey = true
  if (form.auth === 'password') {
    if (form.password) payload.password = form.password
  } else if (form.auth !== 'agent') {
    if (form.passphrase) payload.passphrase = form.passphrase
    if (form.auth === 'keytext' && String(form.privateKeyText).trim()) payload.privateKeyText = form.privateKeyText
  }
  if (form.clearStored) {
    payload.clearPassword = true
    payload.clearPassphrase = true
    payload.clearPrivateKey = true
  }
  return { payload, serverPayload }
}
