#!/usr/bin/env node
/* Hosted-model notable month mop-up client (docs/search-db.md §7.1).

   Wraps generate-notables-offbox.mjs with a hosted OpenAI-compatible
   chat-completions transport, for the few months a local model repeatedly
   fails validation on. It consumes the same export-notables.mjs jobs and
   writes the same validated rows to the same output JSONL; import-notables.mjs
   revalidates every row against the live store.

   Usage:
     node viewer/scripts/generate-notables-hosted.mjs \
       --input /tmp/notables-jobs.jsonl --output /tmp/notables-out.jsonl \
       --endpoint https://opencode.ai/inference/go/openai/v1/chat/completions \
       --model glm-5.3-flash --api-key "$KEY" \
       --header "x-opencode-session: notables-mopup" \
       --src glm-5.3-flash --concurrency 2

   All non-hosted flags (--input, --output, --src, --site, --month, --from,
   --to, --limit, --concurrency, --config, --public-dir, --force, --dry-run)
   are passed through to generate-notables-offbox.mjs.
*/
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHostedCaller } from './translate-hosted.mjs'
import { runCli as offboxRunCli } from './generate-notables-offbox.mjs'

export const USAGE = `Usage: node scripts/generate-notables-hosted.mjs [options]
  --endpoint <url>        OpenAI-compatible chat URL (default: $HOSTED_TRANSLATE_URL)
  --model <id>            hosted model id (default: $HOSTED_TRANSLATE_MODEL)
  --api-key <key>         bearer token (default: $HOSTED_TRANSLATE_API_KEY / OPENAI_API_KEY)
  --header <Name: Value>  extra request header, repeatable
  --temperature <n>       sampling temperature (default: 0)
  --no-temperature        omit the temperature field
  --extra-body <json>     extra JSON object merged into every request body
  --timeout-ms <n>        per-request timeout (default: $HOSTED_TRANSLATE_TIMEOUT_MS or 180000)
  --max-tokens <n>        completion max tokens (default: $NOTABLES_HOSTED_MAX_TOKENS or 12000)
  Plus generate-notables-offbox.mjs flags: --input, --output, --src, --config,
  --public-dir, --site, --month, --from, --to, --limit, --concurrency, --force,
  --dry-run. --src defaults to --model; server filler labels are rejected.`

const positiveInt = (v, name) => {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} needs a positive integer`)
  return n
}
const finiteNumber = (v, name) => {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`${name} needs a number`)
  return n
}
const parseHeader = (raw) => {
  const s = String(raw)
  const i = s.indexOf(':')
  if (i <= 0) throw new Error('--header needs "Name: Value"')
  return [s.slice(0, i).trim(), s.slice(i + 1).trim()]
}

/** Split hosted flags out of argv; remaining flags go to the offbox runner. */
export function parseHostedArgs(argv, env = process.env) {
  const hosted = {
    endpoint: env.HOSTED_TRANSLATE_URL || env.TRANSLATE_URL || '',
    model: String(env.HOSTED_TRANSLATE_MODEL || '').trim(),
    apiKey: env.HOSTED_TRANSLATE_API_KEY || env.OPENAI_API_KEY || '',
    headers: {},
    src: '',
    temperature: finiteNumber(env.HOSTED_TRANSLATE_TEMPERATURE ?? 0, 'HOSTED_TRANSLATE_TEMPERATURE'),
    omitTemperature: false,
    extraBody: env.HOSTED_TRANSLATE_EXTRA_BODY ? JSON.parse(env.HOSTED_TRANSLATE_EXTRA_BODY) : {},
    timeoutMs: positiveInt(env.HOSTED_TRANSLATE_TIMEOUT_MS ?? 180000, 'HOSTED_TRANSLATE_TIMEOUT_MS'),
    maxTokens: positiveInt(env.NOTABLES_HOSTED_MAX_TOKENS ?? 12000, 'NOTABLES_HOSTED_MAX_TOKENS'),
    help: false,
  }
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const raw = String(argv[i])
    const eq = raw.indexOf('=')
    const a = eq > 0 ? raw.slice(0, eq) : raw
    const inline = eq > 0 ? raw.slice(eq + 1) : null
    const next = () => {
      if (inline != null) return inline
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`)
      return argv[++i]
    }
    if (a === '-h' || a === '--help') hosted.help = true
    else if (a === '--endpoint') hosted.endpoint = next()
    else if (a === '--model') hosted.model = String(next()).trim()
    else if (a === '--api-key') hosted.apiKey = next()
    else if (a === '--header') {
      const [k, v] = parseHeader(next())
      hosted.headers[k] = v
    } else if (a === '--src') {
      hosted.src = String(next()).trim()
      rest.push('--src', hosted.src)
    } else if (a === '--temperature') hosted.temperature = finiteNumber(next(), '--temperature')
    else if (a === '--no-temperature') hosted.omitTemperature = true
    else if (a === '--extra-body') {
      let body
      try {
        body = JSON.parse(next())
      } catch (e) {
        throw new Error(`--extra-body is not valid JSON (${e.message})`)
      }
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw new Error('--extra-body must be a JSON object')
      hosted.extraBody = { ...hosted.extraBody, ...body }
    } else if (a === '--timeout-ms') hosted.timeoutMs = positiveInt(next(), '--timeout-ms')
    else if (a === '--max-tokens') hosted.maxTokens = positiveInt(next(), '--max-tokens')
    else rest.push(raw)
  }
  if (!hosted.src) hosted.src = hosted.model
  return { hosted, rest }
}

export async function runCli(
  argv,
  { env = process.env, log = (...a) => console.log(...a), error = (...a) => console.error(...a) } = {},
) {
  let parsed
  try {
    parsed = parseHostedArgs(argv, env)
  } catch (e) {
    error(`generate-notables-hosted: ${e.message}`)
    return 2
  }
  const { hosted, rest } = parsed
  if (hosted.help) {
    log(USAGE)
    return 0
  }
  const dryRun = rest.includes('--dry-run')
  if (!dryRun && !hosted.endpoint) {
    error('generate-notables-hosted: no endpoint (pass --endpoint or set HOSTED_TRANSLATE_URL)')
    return 2
  }
  if (!dryRun && !hosted.model) {
    error('generate-notables-hosted: no model (pass --model or set HOSTED_TRANSLATE_MODEL)')
    return 2
  }
  if (!hosted.src) {
    error('generate-notables-hosted: pass --src <label> or --model <id>')
    return 2
  }
  if (['fugumt', 'e2b', 'e4b'].includes(hosted.src)) {
    error(`generate-notables-hosted: --src ${hosted.src} is a server filler label; use a model-specific file-tier label`)
    return 2
  }
  const withSrc = rest.includes('--src') ? rest : [...rest, '--src', hosted.src]
  const finalRest = [...withSrc, '--max-tokens', String(hosted.maxTokens)]
  const caller = createHostedCaller({
    endpoint: hosted.endpoint,
    model: hosted.model,
    apiKey: hosted.apiKey,
    headers: hosted.headers,
    temperature: hosted.temperature,
    omitTemperature: hosted.omitTemperature,
    extraBody: hosted.extraBody,
    timeoutMs: hosted.timeoutMs,
  })
  const call = (_endpoint, messages, { maxTokens, schema } = {}) => caller(messages, { maxTokens, schema })
  return offboxRunCli(finalRest, {
    env: { ...env, TRANSLATE_URL: hosted.endpoint || env.TRANSLATE_URL || '' },
    log,
    error,
    call,
  })
}

const isMain = (() => {
  try {
    return process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
  } catch {
    return false
  }
})()

if (isMain) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((e) => {
      console.error(`generate-notables-hosted: ${e.message}`)
      process.exitCode = 1
    })
}
