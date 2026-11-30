import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = mkdtempSync(join(tmpdir(), 'kier-reopened-fixture-'))
process.env.KIER_DATA_DIR = dir
writeFileSync(join(dir, 'config.json'), JSON.stringify({ me: 'Sam', languages: ['English', 'Croatian'], online: false, workRoots: [] }))
after(() => rmSync(dir, { recursive: true, force: true }))
const { open, addItems, now } = await import('../lib/db.mjs')
const { tasks, markTask } = await import('../lib/tasks.mjs')
const { evidence, evidenceUntil, resolvePending } = await import('../lib/resolve.mjs')
const { modelFixture } = await import('./model-fixture.mjs')
await modelFixture({ decision: false })

const DAY = 86400
const date = (ts) => new Date(ts * 1000).toISOString().slice(0, 10)

// A promise to pay in a one-to-one WhatsApp chat with Nika Horvat, days ago.
function promise(t, { age = 5 * DAY, due = null } = {}) {
  const db = open(':memory:'); t.after(() => db.close())
  const ts = now() - age
  addItems(db, [{ id: 'promise', source: 'whatsapp', thread: 'Nika Horvat', sender: 'Sam', fromMe: true, ts, text: 'Platit ću ti račun danas' }])
  const id = db.prepare("select id from items where id like 'promise%'").get().id
  db.prepare("insert into tags(item_id,is_task,summary,due,card,model,tagged_at) values (?,1,'Pay Nika Horvat for the invoice',?,'promise','fixture',?)")
    .run(id, due ?? date(ts), ts)
  return { db, id, card: () => tasks(db, { days: 14 }).find(r => r.id === id) }
}
const mail = (id, ts, text, extra = {}) => ({ id, source: 'mail', thread: 'Ponuda', sender: 'Nika Horvát', fromMe: false, ts, text,
  meta: { client: 'sweep', bodyKind: 'plain', body: text, ownerSent: false, to: [{ name: 'Sam', email: 'sam@example.test' }] }, ...extra })

test('an overdue card keeps reading evidence for three days past its due date', t => {
  const { db, card } = promise(t, { due: date(now() - DAY) })
  assert.ok(evidenceUntil(card()) >= now() - 60)
  addItems(db, [mail('late', now() - 3600, 'Hvala, uplata je stigla.')])
  assert.ok(evidence(db, card()).some(l => l.line.includes('uplata je stigla')))
})

test('mail with the same person counts as evidence, accents and all', t => {
  const { db, card } = promise(t, { age: DAY })
  addItems(db, [mail('offer', now() - 3600, 'Šaljem ponudu, fakturu nakon uplate.'),
    mail('stranger', now() - 3000, 'Newsletter', { sender: 'Someone Else' })])
  const lines = evidence(db, card())
  assert.ok(lines.some(l => l.line.includes('fakturu nakon uplate')))
  assert.ok(!lines.some(l => l.line.includes('Newsletter')))
  assert.equal(lines.filter(l => l.line.includes('fakturu')).length, 1)
})

test('a card the owner reopened is checked again, only against what came after the reopen', async t => {
  const { db, id, card } = promise(t, { age: DAY })
  addItems(db, [mail('before', now() - 7200, 'Old thread about the invoice.')])
  markTask(db, id, 'open')
  db.prepare('update task_state set changed_at = ? where item_id = ?').run(now() - 3600, id)
  addItems(db, [mail('after', now() - 600, 'Hvala, uplata je stigla.')])
  const original = globalThis.fetch; t.after(() => { globalThis.fetch = original })
  let shown = null
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith('/api/version')) return new Response('{}')
    const prompt = JSON.parse(options.body).messages
    if (!shown) shown = prompt[1].content
    return new Response(JSON.stringify({ message: { content: JSON.stringify(shown.includes('uplata je stigla') ? { done: true, line: 1 } : { done: false }) } }))
  }
  await resolvePending(db, 4, { now: true })
  assert.ok(shown, 'the reopened card reached the done-check')
  assert.ok(!shown.includes('Old thread about the invoice'))
  assert.equal(card().state, 'looks_done')
})

test('your reply to their address counts even when the mail has no name for them', t => {
  const { db, card } = promise(t, { age: DAY })
  addItems(db, [{ id: 'reply', source: 'mail', thread: 'Re: Ponuda', sender: 'Sam', fromMe: true, ts: now() - 600, text: 'Re: Ponuda\nBok Nika, plaćeno!',
    meta: { client: 'sweep', bodyKind: 'plain', body: 'Bok Nika, plaćeno!', ownerSent: true, to: [{ email: 'nika.horvat@example.test', name: '' }] } }])
  assert.ok(evidence(db, card()).some(l => l.line.includes('plaćeno')))
})
