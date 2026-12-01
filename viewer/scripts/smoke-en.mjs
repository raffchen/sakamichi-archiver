// Smoke test for the routed EN index (schema v7): mock embedders, temp DB.
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import { openSearchDb, enChunkText, enVectors, SCHEMA_VERSION } from './db.mjs'
import { segJa } from './translate-fugumt.mjs'

const DB = './tmp-smoke.sqlite'
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) fs.rmSync(f, { force: true })

// deterministic mock embedders; dims must match the vec tables (768 JA / 384 EN)
const vec = (seed, dims) => {
  const v = new Float32Array(dims)
  for (let i = 0; i < dims; i++) v[i] = Math.sin(seed + i * 0.01)
  return v
}
const ja = { passage: async (t) => vec(t.length, 768), query: async (t) => vec(t.length, 768) }
const en = { passage: async (t) => vec(t.length * 2, 384), query: async (t) => vec(t.length * 2, 384) }
const log = (m) => console.log('  ', m)

const db = await openSearchDb(DB, log, null, ja)
console.log('schema version:', SCHEMA_VERSION, '| user_version:', new DatabaseSync(DB, { readOnly: true }).prepare('PRAGMA user_version').get().user_version)

// posts
await db.syncBlogPosts(new Map([
  ['五百城_茉央', { site: 'nogizaka', uuid: 'u1', name: '五百城茉央', src_mtime: 1, posts: [
    { id: '101', title: 'はじまるよ五百城 茉央', at: '2026/11/20 10:00:00', body: 'こんにちは。今日は散歩に行きました。空が青かったです。' },
    { id: '102', title: 'はじまるよ五百城 茉央', at: '2026/11/21 10:00:00', body: '最近腱鞘炎が痛むので松葉杖なしで歩いています。' },
  ] }],
  ['cowboyish_rintaro', { site: 'sakurazaka', uuid: 'u2', name: 'Rintaro', src_mtime: 1, posts: [
    { id: '201', title: 'hello', at: '2026/11/22 10:00:00', body: 'Test post with no translation.' },
  ] }],
]))
console.log('posts synced')

// translations (one post intentionally unmatched → orphan)
const tr = new Map([
  ['五百城_茉央/101', { en: 'Hello everyone. Today I went for a walk. The sky was blue. It was a good walk, I enjoyed it very much indeed.', src: 'gemma4' }],
  ['ghost_member/999', { en: 'orphan translation', src: 'gemma4' }],
])
console.log('translations:', JSON.stringify(db.syncTranslations(tr)))
const es = await db.syncEnChunks(en, log)
console.log('en chunks:', JSON.stringify(es))
const es2 = await db.syncEnChunks(en, log)
console.log('re-run (should be all zeros):', JSON.stringify(es2))

// KNN against both indexes with a latin query vector
const rows = new DatabaseSync(DB, { readOnly: true })
console.log('tables:', rows.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'vec%' OR name LIKE 'post_%' ORDER BY name").all().map(r => r.name).join(' '))
console.log('post_trans:', JSON.stringify(rows.prepare('SELECT src, length(body_en) len, en_md5 IS NOT NULL gated FROM post_trans').all()))
const { load } = await import('sqlite-vec')
const vecDb = new DatabaseSync(DB, { allowExtension: true })
load(vecDb)
console.log('en knn vectors:', vecDb.prepare('SELECT count(*) c FROM vec_posts_en').get())
// and a real KNN query against the EN index (vec0 wants the LIMIT on its own scan)
const qbuf = Buffer.from(vec('hello world'.length * 2, 384).buffer)
const knn = vecDb.prepare('SELECT rowid, distance FROM vec_posts_en WHERE embedding MATCH ? ORDER BY distance LIMIT 3').all(qbuf)
const join = vecDb.prepare('SELECT p.post_id, p.member_key FROM post_chunks_en c JOIN posts p ON p.rowid = c.post_rowid WHERE c.vec_rowid = ?')
console.log('en knn hits:', knn.map((k) => ({ ...join.get(k.rowid), cos: +(1 - k.distance).toFixed(3) })))
vecDb.close()

// orphan cleanup: delete the translated post's member, re-run syncEnChunks
rows.close()
const w = new DatabaseSync(DB)
w.exec("DELETE FROM posts WHERE member_key = '五百城_茉央'")
w.close()
const es3 = await db.syncEnChunks(en, log)
console.log('after post delete (expect orphans=1):', JSON.stringify(es3))
const rows2 = new DatabaseSync(DB, { readOnly: true })
console.log('post_trans rows left (expect 0):', rows2.prepare('SELECT count(*) c FROM post_trans').get())
rows2.close()

// ---- FuguMT filler targets (search-db.md §7.1, schema v8) ----------------
// filler targets = posts with no translation + stale fugumt rows;
// stale gemma4 rows are counted but never handed to the filler.
// (external writes go through one persistent handle — transient handles can
// be GC-finalized before their write settles, which silently lost an UPDATE)
const ext = new DatabaseSync(DB)
let t = db.enFillerTargets()
console.log('filler targets (expect 1: rintaro/201 has no row):', t.todo.map((p) => `${p.member_key}/${p.post_id}`).join(','), '| staleGemma:', t.staleGemma)
db.syncTranslations(new Map([['cowboyish_rintaro/201', { en: 'A filler translation.', src: 'fugumt' }]]))
t = db.enFillerTargets()
console.log('after filler row (expect 0 targets):', t.todo.length)
// simulate an edit on the fugumt-translated post → stale, filler re-takes it
ext.prepare('UPDATE posts SET body_md5 = ? WHERE member_key = ? AND post_id = ?').run('edited-md5', 'cowboyish_rintaro', '201')
t = db.enFillerTargets()
console.log('after edit (expect 1 fugumt target):', t.todo.map((p) => `${p.member_key}/${p.post_id}`).join(','))
// a gemma4 row whose body changes is stale-gemma: counted, NOT a target
// (the gemma row also un-stales the fugumt one by overwriting it — file wins)
db.syncTranslations(new Map([['cowboyish_rintaro/201', { en: 'A gemma upgrade.', src: 'gemma4' }]]))
t = db.enFillerTargets()
console.log('after gemma upgrade (expect 0 targets, row fresh):', t.todo.length, t.staleGemma)
ext.prepare("UPDATE posts SET body_md5 = 'edited-again' WHERE member_key = 'cowboyish_rintaro' AND post_id = '201'").run()
t = db.enFillerTargets()
console.log('after gemma-row edit (expect 0 targets, staleGemma 1):', t.todo.length, t.staleGemma)
// ---- message EN index (search-db.md §7 item 8, schema v9) -----------------
// whole-message EN vectors at vec rowid = message rowid; same gate shapes as
// the posts flow (body_md5 staleness, en_md5 embed gate, orphan sweep)
await db.syncMessages(new Map([
  ['五百城_茉央', [
    { id: 1, at: '2026/11/20 10:00:00', type: 'text', text: '今日は水族館でペンギンを見ました。とても可愛かったです。' },
    { id: 2, at: '2026/11/21 10:00:00', type: 'text', text: 'コーギーが好きです' },
  ]],
]))
console.log('messages synced')
let msgTodo = db.msgFillerTargets()
console.log('msg filler targets (expect 2):', msgTodo.map((m) => `${m.slug}/${m.msg_id}`).join(','))
console.log('msg translations:', JSON.stringify(db.syncMessageTranslations(new Map([
  ['五百城_茉央/1', { en: 'Today I watched the penguins at the aquarium. They were so cute.', src: 'fugumt' }],
  ['ghost_slug/99', { en: 'orphan translation', src: 'fugumt' }],
]))))
const mev = await db.syncMsgEnVectors(en, log)
console.log('msg en vectors:', JSON.stringify(mev))
console.log('msg en re-run (should be all zeros):', JSON.stringify(await db.syncMsgEnVectors(en, log)))
// EN-side KNN: vec_messages_en is keyed by the message rowid directly
const msgVecDb = new DatabaseSync(DB, { allowExtension: true })
load(msgVecDb)
const msgQ = Buffer.from(vec('Today I watched the penguins at the aquarium. They were so cute.'.length * 2, 384).buffer)
const msgKnn = msgVecDb.prepare('SELECT rowid, distance FROM vec_messages_en WHERE embedding MATCH ? ORDER BY distance LIMIT 2').all(msgQ)
const msgJoin = msgVecDb.prepare('SELECT slug, msg_id FROM messages WHERE rowid = ?')
console.log('msg en knn:', msgKnn.map((k) => ({ ...msgJoin.get(k.rowid), cos: +(1 - k.distance).toFixed(3) })))
msgVecDb.close()
// edit staleness: the filler re-takes an edited message
ext.prepare('UPDATE messages SET body_md5 = ? WHERE msg_id = 1').run('edited')
msgTodo = db.msgFillerTargets()
console.log('after msg edit (expect 2: msg 1 edited + msg 2 never translated):', msgTodo.map((m) => `${m.slug}/${m.msg_id}`).join(','))
db.syncMessageTranslations(new Map([['五百城_茉央/1', { en: 'Today I watched penguins at the aquarium — so cute!', src: 'fugumt' }]]))
console.log('after re-translation:', JSON.stringify(await db.syncMsgEnVectors(en, log)))
// deletion sweep: a deleted message drops its translation + vector
ext.exec('DELETE FROM messages WHERE msg_id = 1')
const mev2 = await db.syncMsgEnVectors(en, log)
console.log('after msg delete (expect orphans=1):', JSON.stringify(mev2))
const rows3 = new DatabaseSync(DB, { readOnly: true })
console.log('message_trans left (expect 0: msg 1 swept, msg 2 never had a row):', rows3.prepare('SELECT count(*) c FROM message_trans').get())
rows3.close()

// file-tier semantics (§7 item 8): a gemma4 message row is never re-taken by
// the filler, even when the message was edited afterwards — the next file
// refresh re-confirms it, same as posts
db.syncMessageTranslations(new Map([['五百城_茉央/2', { en: 'I like corgis.', src: 'gemma4' }]]))
msgTodo = db.msgFillerTargets()
console.log('after msg gemma row (expect 0 targets):', msgTodo.length)
ext.prepare('UPDATE messages SET body_md5 = ? WHERE msg_id = 2').run('edited-2')
msgTodo = db.msgFillerTargets()
console.log('after gemma-row msg edit (expect 0 targets, gemma stays):', msgTodo.length, 'src:', new DatabaseSync(DB, { readOnly: true }).prepare('SELECT src FROM message_trans t JOIN messages m ON m.rowid = t.message_rowid WHERE m.msg_id = 2').get().src)

console.log('segJa:', JSON.stringify(segJa('今日は散歩。空が青かった！本当に良い天気でしたか？それでね、' + 'とても長い文章が続いています'.repeat(10))))

console.log('enChunkText sample:', JSON.stringify(enChunkText('First sentence. Second one! Third? And a fourth.')))
console.log('enVectors digest stable:', enVectors('abc').digest === enVectors('abc').digest)
db.close()
ext.close()
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) {
  try {
    fs.rmSync(f, { force: true })
  } catch {
    /* Windows can lag releasing handles; leftovers are harmless */
  }
}
console.log('SMOKE OK')
