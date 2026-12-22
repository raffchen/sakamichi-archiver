#!/usr/bin/env node
/* Local-GPU worker for export/import digest/card song repairs.

   Pair with repair-digest-songs.mjs:
     server: node scripts/repair-digest-songs.mjs --db /data/db/index.sqlite --export jobs.jsonl
     local:  node scripts/repair-digest-local.mjs jobs.jsonl fixed.jsonl \
               [endpoint] [concurrency]
     server: node scripts/repair-digest-songs.mjs --db /data/db/index.sqlite --import fixed.jsonl
   The worker only writes changed jobs; unchanged/empty rows are skipped and
   failures go to <fixed>.fail.jsonl. Endpoint defaults to a local
   llama.cpp server at http://127.0.0.1:8099/v1/chat/completions. */
import fs from 'node:fs'
import { chatCompletion } from './digest-llm.mjs'
import { applyVariantsToJob, buildJobMessages, jobText } from './repair-digest-songs.mjs'

const VARIANTS_SCHEMA = {
  type: 'object',
  properties: {
    variants: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, phrase: { type: 'string' } },
        required: ['title', 'phrase'],
        additionalProperties: false,
      },
    },
  },
  required: ['variants'],
  additionalProperties: false,
}

const [input, output, endpointArg, concArg] = process.argv.slice(2)
if (!input || !output) {
  console.error('Usage: node scripts/repair-digest-local.mjs <jobs.jsonl> <fixed.jsonl> [endpoint] [concurrency]')
  process.exit(2)
}
const endpoint = endpointArg || 'http://127.0.0.1:8099/v1/chat/completions'
const concurrency = Math.max(1, Number(concArg || 4) || 4)
const rows = fs
  .readFileSync(input, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l))
const done = new Set()
if (fs.existsSync(output)) {
  for (const l of fs.readFileSync(output, 'utf8').split('\n')) {
    if (!l.trim()) continue
    try {
      done.add(JSON.parse(l).id)
    } catch {
      /* torn line */
    }
  }
}
const work = rows.filter((r) => !done.has(r.id))
console.log('jobs', rows.length, 'done', done.size, 'work', work.length)
const failStream = fs.createWriteStream(`${output}.fail.jsonl`, { flags: 'a' })
let ok = 0
let unchanged = 0
let fail = 0
let doneN = 0
let next = 0
const t0 = Date.now()

async function processJob(job) {
  const text = jobText(job)
  if ((job.refs || []).every((r) => text.includes(r.title))) return { unchanged: true }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await chatCompletion(endpoint, buildJobMessages(job), {
        maxTokens: 500,
        timeoutMs: 600000,
        schema: VARIANTS_SCHEMA,
      })
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new Error('invalid JSON')
      }
      const res = applyVariantsToJob(job, parsed.variants || [])
      if (res.error) throw new Error(res.error)
      if (res.changed) return { changed: true, job }
      return { unchanged: true }
    } catch (e) {
      if (attempt === 1) throw e
    }
  }
}

async function worker() {
  for (;;) {
    const i = next++
    if (i >= work.length) return
    const job = work[i]
    try {
      const res = await processJob(job)
      if (res.changed) {
        fs.appendFileSync(
          output,
          `${JSON.stringify({ id: job.id, kind: job.kind, member_key: job.member_key, month: job.month, fields: job.fields })}\n`,
        )
        ok++
      } else unchanged++
    } catch (e) {
      fail++
      failStream.write(`${JSON.stringify({ id: job.id, error: String(e.message || e).slice(0, 240) })}\n`)
    }
    doneN++
    if (doneN % 25 === 0 || doneN === work.length) {
      console.log(
        `${doneN}/${work.length} changed=${ok} unchanged=${unchanged} fail=${fail} ${((Date.now() - t0) / 1000).toFixed(0)}s`,
      )
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, () => worker()))
failStream.end()
console.log('DONE', { ok, unchanged, fail, secs: ((Date.now() - t0) / 1000).toFixed(1) })
