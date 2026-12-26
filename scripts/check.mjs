// Serves the folder, opens the page in headless Chrome, loads a sample file, prints what was rendered.
// Run: node scripts/check.mjs [samples/weather-agent.json ...] [--title "209 tokens"] [--rows 5] [--traces "167 tokens"] [--messages "get_weather"] [--facts "131 + 16"] [--headings "Tools offered (1)"] [--exception "KeyError"] [--paste]
import { spawn } from "node:child_process"
import http from "node:http"
import { existsSync, readFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
// --title makes this a check that can fail: the first trace's title must contain that text.
const args = process.argv.slice(2)
const wantTitle = args.includes("--title") ? args.splice(args.indexOf("--title"), 2)[1] : null
// --traces does the same for the row of trace buttons, read as one line of text.
const wantTraces = args.includes("--traces") ? args.splice(args.indexOf("--traces"), 2)[1] : null
// --messages: the second LLM span's conversation, read as one line, must contain the text.
const wantMessages = args.includes("--messages") ? args.splice(args.indexOf("--messages"), 2)[1] : null
// --facts and --headings do the same for that span's facts line and its section headings.
const wantFacts = args.includes("--facts") ? args.splice(args.indexOf("--facts"), 2)[1] : null
const wantHeadings = args.includes("--headings") ? args.splice(args.indexOf("--headings"), 2)[1] : null
// --exception: the first span marked as an error must show an Exception section containing the text.
const wantException = args.includes("--exception") ? args.splice(args.indexOf("--exception"), 2)[1] : null
// --paste: the first file goes in as pasted text instead of a drop, and a paste into the find box must not load.
const viaPaste = args.includes("--paste") ? (args.splice(args.indexOf("--paste"), 1), true) : false
// --find: what to type into the find box; it must match at least two spans of the first trace.
const findText = args.includes("--find") ? args.splice(args.indexOf("--find"), 2)[1] : "get_weather"
// --rows N: the first trace's tree must show exactly N spans.
const wantRows = args.includes("--rows") ? Number(args.splice(args.indexOf("--rows"), 2)[1]) : null
// Each file is read here, from any path, so a file outside this folder works and a missing
// one stops the check with its name instead of rendering an error page as if it were the file.
const samples = (args.length ? args : ["samples/weather-agent.json"]).map((p) => {
  const path = existsSync(p) ? p : join(ROOT, p)
  try { return { name: basename(p), text: readFileSync(path, "utf8") } }
  catch (e) { console.error(`check: cannot read ${p}: ${e.code}`); process.exit(1) }
})
const server = http.createServer((req, res) => {
  const file = req.url.split("?")[0] === "/" ? "/index.html" : decodeURIComponent(req.url.split("?")[0])
  const sample = file.match(/^\/sample\/(\d+)$/)
  if (sample) { res.setHeader("content-type", "application/json"); res.end(samples[Number(sample[1])].text); return }
  try { res.setHeader("content-type", file.endsWith(".js") ? "text/javascript" : file.endsWith(".json") ? "application/json" : "text/html"); res.end(readFileSync(join(ROOT, file))) }
  catch { res.statusCode = 404; res.end() }
}).listen(4178)
const CHROME = process.env.CHROME || "C:/Users/HARIANTH/AppData/Local/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-win64/chrome-headless-shell.exe"
const chrome = spawn(CHROME, ["--headless", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=9334", "http://localhost:4178/"], { stdio: "ignore" })
await new Promise((r) => setTimeout(r, 1500))
const targets = await (await fetch("http://localhost:9334/json")).json()
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl)
let id = 0
const send = (method, params = {}) => new Promise((resolve) => { const me = ++id; const on = (e) => { const m = JSON.parse(e.data); if (m.id === me) { ws.removeEventListener("message", on); resolve(m.result) } }; ws.addEventListener("message", on); ws.send(JSON.stringify({ id: me, method, params })) })
await new Promise((r) => ws.addEventListener("open", r))
await new Promise((r) => setTimeout(r, 800))
// Feed the files through the same load() path the drop zone uses, via a fetch of each served sample.
if (viaPaste) await send("Runtime.evaluate", { expression: `fetch("/sample/0").then(r => r.text()).then(t => { const dt = new DataTransfer(); dt.setData("text/plain", t); document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true })) })`, awaitPromise: true })
else await send("Runtime.evaluate", { expression: `Promise.all(${JSON.stringify(samples.map((s) => s.name))}.map((name, i) => fetch("/sample/" + i).then(r => r.text()).then(t => new File([t], name)))).then(files => { const dt = new DataTransfer(); for (const f of files) dt.items.add(f); document.getElementById("drop").dispatchEvent(new DragEvent("drop", { dataTransfer: dt })) })`, awaitPromise: true })
await new Promise((r) => setTimeout(r, 800))
const r = await send("Runtime.evaluate", { expression: `JSON.stringify({
  status: document.getElementById("status").textContent,
  traces: [...document.querySelectorAll("#traces button")].map(b => b.textContent),
  title: document.getElementById("treeTitle").textContent,
  rows: [...document.querySelectorAll("#tree .span")].map(r => r.querySelector(".kind").textContent + " " + r.querySelector(".name").textContent + " " + r.querySelector(".time").textContent + " @" + r.style.paddingLeft),
  detail: document.querySelector("#detail h2").textContent,
  facts: [...document.querySelectorAll("#detail .facts div")].map(d => d.textContent),
  headings: [...document.querySelectorAll("#detail h3")].map(h => h.textContent),
})`, returnByValue: true })
const out = JSON.parse(r.result.value)
console.log(JSON.stringify(out, null, 1))
if (wantTitle != null && !out.title.includes(wantTitle)) {
  console.error(`check: the title is "${out.title}", which does not contain "${wantTitle}"`)
  chrome.kill(); server.close(); process.exit(1)
}
if (wantRows != null && out.rows.length !== wantRows) {
  console.error(`check: the tree shows ${out.rows.length} spans, not ${wantRows}`)
  chrome.kill(); server.close(); process.exit(1)
}
if (wantTraces != null && !out.traces.join(" | ").includes(wantTraces)) {
  console.error(`check: the traces read "${out.traces.join(" | ")}", which does not contain "${wantTraces}"`)
  chrome.kill(); server.close(); process.exit(1)
}
if (wantException != null) {
  const r5 = await send("Runtime.evaluate", { expression: `[...document.querySelectorAll("#tree .span")].find(r => r.querySelector(".name b"))?.click(); JSON.stringify([...document.querySelectorAll("#detail h3")].filter(h => h.textContent === "Exception").map(h => h.nextElementSibling.textContent))`, returnByValue: true })
  const shown = JSON.parse(r5.result.value)
  console.log(JSON.stringify({ exception: shown.map((t) => t.split(String.fromCharCode(10))[0]) }))
  if (!shown.some((t) => t.includes(wantException))) {
    console.error(`check: the error span's exception reads ${JSON.stringify(shown.map((t) => t.slice(0, 80)))}, which does not contain "${wantException}"`)
    chrome.kill(); server.close(); process.exit(1)
  }
}
// Click the second LLM span and read its messages.
await send("Runtime.evaluate", { expression: `[...document.querySelectorAll("#tree .span")].filter(r => r.querySelector(".kind").textContent === "LLM")[1].click()` })
const r2 = await send("Runtime.evaluate", { expression: `JSON.stringify({ detail: document.querySelector("#detail h2").textContent, facts: [...document.querySelectorAll("#detail .facts div")].map(d => d.textContent), messages: [...document.querySelectorAll("#detail .msg")].map(m => m.textContent.split(String.fromCharCode(10)).join(" ").trim().slice(0, 90)), headings: [...document.querySelectorAll("#detail h3")].map(h => h.textContent) })`, returnByValue: true })
const second = JSON.parse(r2.result.value)
console.log(JSON.stringify(second, null, 1))
if (wantMessages != null && !(second.messages || []).join(" | ").includes(wantMessages)) {
  console.error(`check: the messages read "${(second.messages || []).join(" | ")}", which does not contain "${wantMessages}"`)
  chrome.kill(); server.close(); process.exit(1)
}
for (const [want, got, what] of [[wantFacts, second.facts, "facts"], [wantHeadings, second.headings, "headings"]]) {
  if (want != null && !got.join(" | ").includes(want)) {
    console.error(`check: the ${what} read "${got.join(" | ")}", which do not contain "${want}"`)
    chrome.kill(); server.close(); process.exit(1)
  }
}
if (viaPaste) {
  const before = (await send("Runtime.evaluate", { expression: "document.getElementById('treeTitle').textContent + document.getElementById('status').textContent", returnByValue: true })).result.value
  await send("Runtime.evaluate", { expression: `{ const dt = new DataTransfer(); dt.setData("text/plain", "not a trace"); document.getElementById("find").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true })) }` })
  const after = (await send("Runtime.evaluate", { expression: "document.getElementById('treeTitle').textContent + document.getElementById('status').textContent", returnByValue: true })).result.value
  if (after !== before) {
    console.error(`check: a paste into the find box loaded it as a trace: ${after}`)
    chrome.kill(); server.close(); process.exit(1)
  }
  console.log("a paste into the find box left the trace alone")
}
// Type into the find box and read the dimmed count.
await send("Runtime.evaluate", { expression: `const f = document.getElementById("find"); f.value = ${JSON.stringify(findText)}; f.dispatchEvent(new Event("input"))` })
const r3 = await send("Runtime.evaluate", { expression: `JSON.stringify({ find: document.getElementById("findCount").textContent, dimmed: document.querySelectorAll("#tree .span.dim").length })`, returnByValue: true })
console.log(JSON.stringify(JSON.parse(r3.result.value)))
// Enter, Enter, Shift+Enter in the find box, then Down on the page; the expected rows come from the dimming alone.
const r6 = await send("Runtime.evaluate", { expression: `(() => {
  const f = document.getElementById("find"), rows = [...document.querySelectorAll("#tree .span")]
  const on = () => rows.findIndex((r) => r.classList.contains("on"))
  const press = (target, key, shiftKey = false) => target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }))
  const hits = rows.flatMap((r, i) => (r.classList.contains("dim") ? [] : [i]))
  const start = on(); press(f, "Enter"); const a = on(); press(f, "Enter"); const b = on(); press(f, "Enter", true); const c = on()
  press(document.body, "ArrowDown"); const d = on()
  return JSON.stringify({ hits, start, a, b, c, d, last: rows.length - 1 })
})()`, returnByValue: true })
const nav = JSON.parse(r6.result.value)
const after = (i) => nav.hits.find((h) => h > i) ?? nav.hits[0]
if (nav.hits.length < 2 || nav.a !== after(nav.start) || nav.b !== after(nav.a) || nav.c !== nav.a || nav.d !== Math.min(nav.c + 1, nav.last)) {
  console.error(`check: stepping through matches went wrong: ${JSON.stringify(nav)}`)
  chrome.kill(); server.close(); process.exit(1)
}
console.log(`Enter, Shift+Enter and Down moved through rows ${nav.a}, ${nav.b}, ${nav.c}, ${nav.d}`)
// Folding: Left on the root hides the rest and Right brings it back. Where a span below the root has
// children, its button hides them, Down skips them and Left on its child comes back up to it.
// A find match inside a fold opens it. Each step that goes wrong is named.
const r7 = await send("Runtime.evaluate", { expression: `(() => {
  const f = document.getElementById("find"); f.value = ""; f.dispatchEvent(new Event("input"))
  const rows = [...document.querySelectorAll("#tree .span")], depth = rows.map((r) => parseInt(r.style.paddingLeft))
  const on = () => rows.findIndex((r) => r.classList.contains("on")), shown = () => rows.filter((r) => r.offsetParent).length
  const press = (target, key) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
  const bad = []
  rows[0].click(); press(document.body, "ArrowLeft")
  if (shown() !== 1 || on() !== 0 || rows[0].querySelector(".fold").getAttribute("aria-expanded") !== "false") bad.push("Left on the root")
  press(document.body, "ArrowRight")
  if (shown() !== rows.length) bad.push("Right on the root")
  const mid = rows.findIndex((r, i) => i > 0 && depth[i + 1] > depth[i])
  if (mid > 0) {
    const end = rows.findIndex((r, i) => i > mid && depth[i] <= depth[mid]), size = (end < 0 ? rows.length : end) - mid - 1
    rows[mid + 1].click(); rows[mid].querySelector(".fold").click()
    if (shown() !== rows.length - size || on() !== mid) bad.push("folding row " + mid)
    press(document.body, "ArrowDown")
    if (on() !== (end < 0 ? mid : end)) bad.push("Down past the fold")
    rows[mid].querySelector(".fold").click(); rows[mid + 1].click(); press(document.body, "ArrowLeft")
    if (on() !== mid) bad.push("Left on a leaf")
  }
  rows[0].click(); press(document.body, "ArrowLeft"); f.value = rows.at(-1).querySelector(".name").lastChild.textContent; f.dispatchEvent(new Event("input")); press(f, "Enter")
  if (shown() !== rows.length || on() <= 0) bad.push("find inside a fold")
  f.value = ""; f.dispatchEvent(new Event("input"))
  return JSON.stringify({ rows: rows.length, mid, bad })
})()`, returnByValue: true })
if (!r7.result.value) { console.error("check: the folding script failed", JSON.stringify(r7.exceptionDetails ?? r7)); chrome.kill(); server.close(); process.exit(1) }
const fold = JSON.parse(r7.result.value)
if (fold.bad.length) {
  console.error(`check: folding went wrong: ${fold.bad.join(", ")}`)
  chrome.kill(); server.close(); process.exit(1)
}
console.log(`folding works on ${fold.rows} rows${fold.mid > 0 ? `, row ${fold.mid}'s subtree included` : ""}`)
// If a second trace exists, open it and read the retriever span.
await send("Runtime.evaluate", { expression: `document.querySelectorAll("#traces button")[1]?.click(); [...document.querySelectorAll("#tree .span")].find(r => r.querySelector(".kind").textContent === "RETRIEVER")?.click()` })
const r4 = await send("Runtime.evaluate", { expression: `JSON.stringify({ detail: document.querySelector("#detail h2").textContent, headings: [...document.querySelectorAll("#detail h3")].map(h => h.textContent), docs: [...document.querySelectorAll("#detail .msg .role")].map(d => d.textContent) })`, returnByValue: true })
console.log(JSON.stringify(JSON.parse(r4.result.value)))
chrome.kill(); server.close(); process.exit(0)
