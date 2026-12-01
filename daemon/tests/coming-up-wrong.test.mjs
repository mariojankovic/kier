import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'kier-coming-up-'))
process.env.KIER_DATA_DIR = dir
writeFileSync(join(dir, 'config.json'), JSON.stringify({ me: 'Sam', languages: ['English', 'Croatian'], online: false, workRoots: [] }))
after(() => rmSync(dir, { recursive: true, force: true }))
const { open, addItems, now } = await import('../lib/db.mjs')
const { brief, dayRange, events, hideEvent, plusDays, today } = await import('../lib/tasks.mjs')
const { candidates } = await import('../lib/headsup.mjs')
const { group, parse, plans } = await import('../lib/plans.mjs')

const at = (iso, h = 10) => dayRange(iso)[0] + h * 3600
const row = (item_id, day, what, starts = '', more = {}) =>
  ({ item_id, source: 'whatsapp', thread: 'Fencing club', ts: at(day) - 86400, what, day, starts, ends: '', weekly: 0, cancelled: 0, ...more })

test('two one-off plans on the same weekday that share a word are not a weekly series', () => {
  // A Tuesday meetup at a kindergarten, and five weeks later a different Tuesday "Meeting".
  const [p] = group([row('a', '2028-02-01', 'Meeting at kindergarten', '15:00'), row('b', '2028-03-07', 'Meeting', '12:00')])
  assert.equal(p.weekly, false)
})

test('the same plan named in different weeks still repeats', () => {
  const [p] = group([row('a', '2028-02-04', 'Fencing training', '17:00'), row('b', '2028-02-18', 'Fencing training', '17:00')])
  assert.equal(p.weekly, true)
})

test('a date like 12.12. is not a time that dates a plan to the day it was sent', () => {
  const item = { id: 'x', ts: at('2028-11-14'), text: 'subota 12.12. mi je jedina slobodna do bozica' }
  assert.equal(parse('{"plan": true, "when": "", "start": "12:00", "what": "Meeting"}', item).is_plan, 0)
  const same = { id: 'y', ts: at('2028-11-14'), text: 'Danas trening u 17.30, tko dolazi?' }
  assert.equal(parse('{"plan": true, "when": "", "start": "17:30", "what": "Training"}', same).day, '2028-11-14')
})

function fixture(t) {
  const db = open(':memory:'); t.after(() => db.close())
  const day = plusDays(today(), 2)
  addItems(db, [
    { id: 'bday', source: 'calendar', thread: 'Calendar', ts: dayRange(day)[0], text: 'Ana rođendan', meta: { allDay: true } },
    { id: 'dentist', source: 'calendar', thread: 'Calendar', ts: dayRange(day)[0] + 9 * 3600, text: 'Dentist', meta: { allDay: false } },
  ])
  const id = (text) => db.prepare("select id from items where source = 'calendar' and text = ?").get(text).id
  return { db, day, bday: id('Ana rođendan'), dentist: id('Dentist') }
}

test('a birthday never becomes a heads-up, even one marked important before', (t) => {
  const { db, day, bday, dentist } = fixture(t)
  assert.deepEqual(candidates(db).map((c) => c.key), [`${dentist}@${day}`])
  const keep = db.prepare('insert or replace into heads_up (key, important, label, at) values (?, 1, ?, ?)')
  keep.run(`${bday}@${day}`, 'Ana\'s birthday', now())
  keep.run(`${dentist}@${day}`, 'Dentist', now())
  assert.deepEqual(brief(db).ahead.map((x) => x.id), [dentist])
})

test('Hide takes a calendar event off Kier\'s lists', (t) => {
  const { db, day, dentist } = fixture(t)
  assert.ok(hideEvent(db, dentist))
  assert.ok(!events(db, day, day).some((e) => e.id === dentist))
  assert.equal(hideEvent(db, 'calendar:nothing'), false)
})

test('Hide on a plan Kier misread from a chat removes the whole series', (t) => {
  const db = open(':memory:'); t.after(() => db.close())
  const sent = now() - 2 * 86400
  addItems(db, [{ id: 'm1', source: 'whatsapp', thread: 'Rattus', sender: 'Ivo', fromMe: false, ts: sent, text: 'utorak u 12:00 sastanak' },
    { id: 'm2', source: 'whatsapp', thread: 'Rattus', sender: 'Ivo', fromMe: false, ts: sent + 60, text: 'svaki utorak u 12:00' }])
  const ids = db.prepare("select id from items where thread = 'Rattus' order by ts").all().map((r) => r.id)
  const save = db.prepare("insert into plans (item_id, is_plan, what, day, starts, ends, weekly, cancelled, read_at) values (?, 1, 'Meeting', ?, '12:00', '', 1, 0, ?)")
  for (const id of ids) save.run(id, plusDays(today(), 1), now())
  const [p] = plans(db)
  assert.ok(hideEvent(db, p.id))
  assert.equal(plans(db).length, 0)
})
