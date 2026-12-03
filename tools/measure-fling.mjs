/* Measure the native (Chrome) fling curve on the Android emulator via CDP.
 *
 * Usage:
 *   node tools/measure-fling.mjs [url] [--serial=emulator-5556] [--secs=25]
 *
 * How it works: Chrome on the emulator exposes a DevTools socket
 * (`chrome_devtools_remote`) whenever it runs. The script forwards it with
 * `adb forward`, connects over raw CDP (no deps — global WebSocket) to EVERY
 * page target on the dev URL (tab stacks grow when `am start` reopens it —
 * the foreground one can't be identified from /json/list), installs a
 * requestAnimationFrame sampler that records [t, scrollTop] in each, and
 * reports from the tab that actually moved. Then fire a REAL flick on the
 * device (`input swipe x1 y1 x2 y2 150` — single-process, actually fast;
 * sendevent frames are ~100ms apart on the emulator and too slow) within
 * --secs. It reports:
 *
 *   v0        max velocity over any sliding 90ms window (px/ms)
 *   dist      total px scrolled during the recorded window
 *   profile   velocity at each decile of the movement
 *
 * Flick over rows: with the app's touchmove blocker Gecko-gated, Chrome
 * pans natively and flings — that native curve is the tuning target for
 * FLING_DECEL in BlogMember.svelte.
 */
const ARGS = process.argv.slice(2)
const SERIAL = (ARGS.find((a) => a.startsWith('--serial=')) || '--serial=emulator-5556').slice(9)
const SECS = Number((ARGS.find((a) => a.startsWith('--secs=')) || '--secs=25').slice(7)) * 1000
const URL = ARGS.find((a) => !a.startsWith('--')) || 'http://10.0.2.2:5173/?r=15#/blog/3期生リレー'
const PORT = 9222

const { execFileSync } = await import('node:child_process')
const adb = (...args) => execFileSync('adb', ['-s', SERIAL, ...args], { stdio: 'pipe' }).toString()

adb('forward', `tcp:${PORT}`, 'localabstract:chrome_devtools_remote')
await new Promise((r) => setTimeout(r, 300))

const SAMPLER = `(() => {
  const scr = document.querySelector('.screen')
  if (!scr) return 'no .screen'
  window.__t = []
  window.__up = 0
  const up = () => { window.__up = performance.now() }
  addEventListener('pointerup', up, { capture: true, passive: true })
  addEventListener('pointercancel', up, { capture: true, passive: true })
  const tick = () => { window.__t.push([performance.now(), scr.scrollTop]); requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  return 'ok'
})()`

const targets = []
for (let i = 0; i < 30 && !targets.length; i++) {
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
    const base = decodeURIComponent(URL).split('#')[0]
    const pages = list.filter((t) => t.type === 'page' && decodeURIComponent(t.url ?? '').includes(base.split('/#')[0].replace(/\/$/, '')))
    for (const page of pages.slice(0, 4)) {
      try {
        const ws = new WebSocket(page.webSocketDebuggerUrl)
        await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
        targets.push({ ws, url: page.url })
      } catch {}
    }
  } catch {}
  if (!targets.length) await new Promise((r) => setTimeout(r, 300))
}
if (!targets.length) {
  console.error('no CDP targets — is Chrome on the emulator running with the page open?')
  process.exit(1)
}

function connect({ ws }) {
  let id = 0
  const pend = new Map()
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pend.has(m.id)) {
      const { resolve, reject } = pend.get(m.id)
      pend.delete(m.id)
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id
      pend.set(n, { resolve, reject })
      ws.send(JSON.stringify({ id: n, method, params }))
    })
  const js = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
    return r.result?.value
  }
  return { send, js }
}

const conns = targets.map((t) => ({ ...t, ...connect(t) }))

console.log(`sampler on in ${conns.length} tab(s) — flick the device now (${SECS / 1000}s window)`)
for (const c of conns) {
  try {
    await c.send('Page.enable')
    await c.send('Page.bringToFront').catch(() => {})
    console.log('  ' + decodeURIComponent(c.url) + ' → ' + (await c.js(SAMPLER)))
  } catch (e) {
    console.log('  ' + decodeURIComponent(c.url) + ' → sampler failed: ' + e.message)
  }
}

// wait for the flick + settle
const t0 = Date.now()
while (Date.now() - t0 < SECS) {
  await new Promise((r) => setTimeout(r, 400))
  let moved = false
  for (const c of conns) {
    try {
      const s = await c.js(`(() => { const t = window.__t ?? [], n = t.length
        return { n, up: window.__up ?? 0, sc: n ? t[n - 1][1] : 0, back: n > 40 ? t[n - 40][1] : 0 } })()`)
      if (s.up > 0 && s.n > 40 && performance.now() - s.up > 1200 && Math.abs(s.sc - s.back) < 0.5) moved = true
    } catch {}
  }
  if (moved) break
}
console.log('settle window elapsed — dumping traces')

const f = (x) => (Math.round(x * 100) / 100).toFixed(2)
for (const c of conns) {
  try {
    const trace = await c.js(`window.__t`)
    if (!trace || trace.length < 20) continue
    let v0 = 0
    for (let i = 1; i < trace.length; i++) {
      const [t1, sc1] = trace[i]
      let j = i - 1
      while (j > 0 && t1 - trace[j][0] < 90) j--
      const [t0, sc0] = trace[j]
      if (t1 > t0) v0 = Math.max(v0, Math.abs(sc1 - sc0) / (t1 - t0))
    }
    const sc0 = trace[0][1]
    const scEnd = trace[trace.length - 1][1]
    const total = Math.abs(scEnd - sc0)
    if (total < 20) continue // this tab never moved
    console.log(`\n=== native fling — ${decodeURIComponent(c.url).slice(0, 60)} (${trace.length} samples) ===`)
    console.log(`v0    ${f(v0)} px/ms (${f(v0 * 1000)} px/s)`)
    console.log(`total ${Math.round(total)} px over ${Math.round(trace[trace.length - 1][0] - trace[0][0])} ms`)
    // decimated velocity profile across the whole recorded movement
    const stepN = Math.max(1, Math.round(trace.length / 40))
    let line = '  '
    trace.forEach(([t, sc], i) => {
      if (i % stepN === 0 && sc !== sc0) line += `${Math.round(t)}:${Math.round(sc)}  `
      if (line.length > 90) { console.log(line); line = '  ' }
    })
    console.log(line)
    const out = []
    const first = trace.findIndex(([t, sc]) => sc !== sc0)
    const span = trace.length - first
    for (let k = 1; k <= 9; k++) {
      const i = first + Math.round((span * k) / 10)
      const a = trace[Math.max(first, i - 3)]
      const b = trace[Math.min(trace.length - 1, i + 3)]
      if (b[0] > a[0]) out.push(`${k * 10}%: ${f(Math.abs((b[1] - a[1]) / (b[0] - a[0])))}`)
    }
    console.log(`v-profile ` + out.join('  '))
    // fine dump: every moving sample (capped), t:sc
    const moving = trace.filter(([, sc]) => sc !== sc0)
    if (moving.length) {
      const ms = Math.max(1, Math.round(moving.length / 40))
      let ln = '  moving: '
      moving.forEach(([t, sc], i) => {
        if (i % ms === 0) ln += `${Math.round(t)}:${Math.round(sc)}  `
        if (ln.length > 90) { console.log(ln); ln = '  ' }
      })
      console.log(ln + `${Math.round(moving[moving.length - 1][0])}:${Math.round(moving[moving.length - 1][1])}`)
    }
  } catch (e) {
    console.log('dump failed: ' + e.message)
  }
  try { c.ws.close() } catch {}
}
process.exit(0)
