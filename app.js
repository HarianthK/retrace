// Reads a trace file in any of the common OpenTelemetry JSON shapes, turns it into
// one flat list of spans, and shows the tree. DOCS.md says why each shape is handled.
const drop = document.getElementById("drop")
const fileBox = document.getElementById("file")
const status = document.getElementById("status")
const tracesBar = document.getElementById("traces")
const work = document.getElementById("work")
const tree = document.getElementById("tree")
const treeTitle = document.getElementById("treeTitle")
const detail = document.getElementById("detail")
const findBox = document.getElementById("find")
const findCount = document.getElementById("findCount")

const KIND_COLOR = { LLM: "var(--llm)", TOOL: "var(--tool)", CHAIN: "var(--chain)", AGENT: "var(--agent)", RETRIEVER: "var(--retriever)", EMBEDDING: "var(--retriever)", RERANKER: "var(--retriever)", GUARDRAIL: "var(--bad)", EVALUATOR: "var(--ok)" }

// ---- reading the file ----------------------------------------------------

// The console exporter prints one JSON object after another with no commas between.
function parseLoose(text) {
  text = text.trim()
  try { return JSON.parse(text) } catch {}
  const objects = []
  let depth = 0, start = -1, inString = false, escape = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) { if (escape) escape = false; else if (c === "\\") escape = true; else if (c === '"') inString = false; continue }
    if (c === '"') inString = true
    else if (c === "{") { if (depth++ === 0) start = i }
    else if (c === "}") { if (--depth === 0) objects.push(JSON.parse(text.slice(start, i + 1))) }
  }
  if (!objects.length) throw new Error("This does not look like JSON.")
  return objects
}

const hex = (v) => (typeof v === "string" ? v.replace(/^0x/, "") : v == null ? null : String(v))
const nanos = (v) => (v == null || v === "" ? NaN : Number(BigInt(v) / 1000000n))
const when = (v) => (typeof v === "string" && /^\d+$/.test(v) ? nanos(v) : typeof v === "number" ? v : Date.parse(v))

// OTLP attribute values are wrapped as {stringValue: ...}; unwrap them.
function otlpValue(v) {
  if (v == null) return null
  if ("stringValue" in v) return v.stringValue
  if ("intValue" in v) return Number(v.intValue)
  if ("doubleValue" in v) return v.doubleValue
  if ("boolValue" in v) return v.boolValue
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(otlpValue)
  if ("kvlistValue" in v) return Object.fromEntries((v.kvlistValue.values || []).map((kv) => [kv.key, otlpValue(kv.value)]))
  return null
}

// Nested attributes ({llm: {model_name}}) become the dotted keys the conventions use.
function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out)
    else if (Array.isArray(v) && v.some((x) => x && typeof x === "object")) v.forEach((x, i) => (x && typeof x === "object" ? flatten(x, `${key}.${i}`, out) : (out[`${key}.${i}`] = x)))
    else out[key] = v
  }
  return out
}

// A Phoenix dataframe row has "context.span_id" and "attributes.x.y" as literal column names, null when unused.
function frameAttrs(row) {
  return Object.fromEntries(Object.entries(row).filter(([k, v]) => k.startsWith("attributes.") && v != null).map(([k, v]) => [k.slice(11), v]))
}

function fromSdk(s) {
  const attrs = flatten(s.attributes ?? frameAttrs(s))
  // Phoenix exports lift the kind out of the attributes into span_kind.
  if (s.span_kind && !attrs["openinference.span.kind"]) attrs["openinference.span.kind"] = s.span_kind
  return {
    id: hex(s.context?.span_id ?? s.span_id ?? s["context.span_id"]), traceId: hex(s.context?.trace_id ?? s.trace_id ?? s["context.trace_id"]), parentId: hex(s.parent_id ?? s.parent_span_id),
    name: s.name, start: when(s.start_time), end: when(s.end_time),
    status: (s.status?.status_code ?? s.status_code ?? "UNSET").replace("StatusCode.", ""), message: s.status?.description ?? s.status_message ?? "",
    attrs, events: s.events || [],
  }
}

const otlpAttrs = (list) => Object.fromEntries((list || []).map((a) => [a.key, otlpValue(a.value)]))
function fromOtlp(doc) {
  const out = []
  for (const rs of doc.resourceSpans || []) for (const ss of rs.scopeSpans || rs.instrumentationLibrarySpans || []) for (const s of ss.spans || []) {
    const attrs = otlpAttrs(s.attributes)
    // Events carry key/value lists too, so an exception's type and message are read the same way.
    const events = (s.events || []).map((e) => ({ ...e, attributes: otlpAttrs(e.attributes) }))
    const code = { 0: "UNSET", 1: "OK", 2: "ERROR", STATUS_CODE_UNSET: "UNSET", STATUS_CODE_OK: "OK", STATUS_CODE_ERROR: "ERROR" }[s.status?.code ?? 0] ?? "UNSET"
    out.push({ id: s.spanId, traceId: s.traceId, parentId: s.parentSpanId || null, name: s.name, start: nanos(s.startTimeUnixNano), end: nanos(s.endTimeUnixNano), status: code, message: s.status?.message ?? "", attrs, events })
  }
  return out
}

// OpenTelemetry's own GenAI names, as OpenLLMetry writes them, copied onto the OpenInference names the
// rest of the page reads. A span already carrying OpenInference names is left as it is. DOCS.md has both forms.
const FLAT_KIND = { chat: "LLM", completion: "LLM", embedding: "EMBEDDING" }
const GENAI_KIND = { chat: "LLM", text_completion: "LLM", generate_content: "LLM", embeddings: "EMBEDDING", execute_tool: "TOOL", invoke_agent: "AGENT", create_agent: "AGENT" }
function fromGenAI(a) {
  if (a["openinference.span.kind"] || !Object.keys(a).some((k) => k.startsWith("gen_ai."))) return
  const set = (k, v) => { if (v != null && a[k] == null) a[k] = v }
  const text = (v) => (typeof v === "string" ? v : JSON.stringify(v))
  set("openinference.span.kind", GENAI_KIND[a["gen_ai.operation.name"]] ?? FLAT_KIND[a["llm.request.type"]])
  set("llm.model_name", a["gen_ai.response.model"] ?? a["gen_ai.request.model"])
  set("llm.provider", a["gen_ai.provider.name"] ?? a["gen_ai.system"])
  // Releases before the structured messages used the older token names.
  const input = a["gen_ai.usage.input_tokens"] ?? a["gen_ai.usage.prompt_tokens"], output = a["gen_ai.usage.output_tokens"] ?? a["gen_ai.usage.completion_tokens"]
  set("llm.token_count.prompt", input)
  set("llm.token_count.completion", output)
  set("llm.token_count.total", a["gen_ai.usage.total_tokens"] ?? a["llm.usage.total_tokens"] ?? (input != null && output != null ? Number(input) + Number(output) : null))
  set("llm.token_count.completion_details.reasoning", a["gen_ai.usage.reasoning_tokens"])
  set("llm.token_count.prompt_details.cache_read", a["gen_ai.usage.cache_read.input_tokens"])
  set("llm.cost.total", a["gen_ai.usage.cost"])  // OpenLIT's estimate, in dollars
  set("tool.name", a["gen_ai.tool.name"])
  // Messages are a JSON list, each message a role and typed parts.
  for (const [from, to] of [["gen_ai.input.messages", "llm.input_messages"], ["gen_ai.output.messages", "llm.output_messages"]]) {
    let list
    try { list = JSON.parse(a[from]) } catch { continue }
    if (!Array.isArray(list)) continue
    list.forEach((m, i) => {
      const at = `${to}.${i}.message`
      let c = 0, t = 0
      set(`${at}.role`, m.role)
      for (const p of m.parts || []) {
        if (p.type === "text" || p.type === "reasoning" || p.type === "tool_call_response") {
          set(`${at}.contents.${c}.message_content.type`, p.type === "reasoning" ? "reasoning" : "text")
          set(`${at}.contents.${c++}.message_content.text`, text(p.type === "tool_call_response" ? p.response : p.content))
          if (p.id) set(`${at}.tool_call_id`, p.id)
        } else if ((p.type === "uri" || p.type === "blob") && p.modality === "image" && (p.uri || p.content)) {
          // A picture by address, or inline as base64; shown as an OpenInference image block is.
          set(`${at}.contents.${c}.message_content.type`, "image")
          set(`${at}.contents.${c++}.message_content.image.image.url`, p.type === "uri" ? p.uri : `data:${p.mime_type || "image/png"};base64,${p.content}`)
        } else if (p.type === "tool_call") {
          set(`${at}.tool_calls.${t}.tool_call.function.name`, p.name)
          set(`${at}.tool_calls.${t++}.tool_call.function.arguments`, text(p.arguments))
        }
      }
    })
  }
  try { JSON.parse(a["gen_ai.tool.definitions"]).forEach((d, i) => set(`llm.tools.${i}.tool.json_schema`, text(d))) } catch {}
  // The older flat form: gen_ai.prompt.0.role, gen_ai.completion.0.tool_calls.0.name and so on, one key per field.
  for (const [from, to] of [["gen_ai.prompt", "llm.input_messages"], ["gen_ai.completion", "llm.output_messages"]]) {
    for (const [k, v] of Object.entries(a)) {
      const m = k.slice(from.length).match(/^\.(\d+)\.(role|content|tool_call_id|tool_calls\.(\d+)\.(name|arguments|id))$/)
      if (!k.startsWith(from) || !m) continue
      const at = `${to}.${m[1]}.message`
      if (m[3] == null) set(`${at}.${m[2]}`, v)
      else set(`${at}.tool_calls.${m[3]}.tool_call.${m[4] === "id" ? "id" : `function.${m[4]}`}`, v)
    }
  }
  for (let i = 0; a[`llm.request.functions.${i}.name`] != null; i++) {
    let parameters = a[`llm.request.functions.${i}.parameters`]
    try { parameters = JSON.parse(parameters) } catch {}
    set(`llm.tools.${i}.tool.json_schema`, text({ name: a[`llm.request.functions.${i}.name`], description: a[`llm.request.functions.${i}.description`], parameters }))
  }
}

function normalise(doc) {
  if (Array.isArray(doc)) return doc.flatMap(normalise)
  if (doc.resourceSpans) return fromOtlp(doc)
  if (Array.isArray(doc.data)) return doc.data.flatMap(normalise)
  if (Array.isArray(doc.spans)) return doc.spans.flatMap(normalise)
  if (doc.name && (doc.context || doc.span_id || doc["context.span_id"])) return [fromSdk(doc)]
  return []
}

// ---- the tree ------------------------------------------------------------

let spans = [], selected = null, shown = [], ordered = [], depths = [], folded = new Set()

// A span matches when the text is in its name or in any attribute value.
function matches(s, needle) {
  if (!needle) return true
  if (s.name.toLowerCase().includes(needle)) return true
  return Object.values(s.attrs).some((v) => String(v).toLowerCase().includes(needle))
}

function applyFind() {
  const needle = findBox.value.trim().toLowerCase()
  let hits = 0
  for (const row of tree.children) {
    const s = shown.find((x) => x.id === row.dataset.id)
    const hit = matches(s, needle)
    row.classList.toggle("dim", needle && !hit)
    if (hit) hits++
  }
  findCount.textContent = needle ? `${hits} of ${shown.length}` : ""
}

function traceIds() {
  const seen = new Map()
  for (const s of spans) if (!seen.has(s.traceId)) seen.set(s.traceId, spans.filter((x) => x.traceId === s.traceId))
  return [...seen.entries()].sort((a, b) => Math.min(...a[1].map((s) => s.start)) - Math.min(...b[1].map((s) => s.start)))
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) { if (k === "class") node.className = v; else if (k === "text") node.textContent = v; else if (k === "style") node.style.cssText = v; else if (k.startsWith("on")) node.addEventListener(k.slice(2), v); else node.setAttribute(k, v) }
  node.append(...children)
  return node
}

const took = (s) => (s.open ? "not ended" : ms(s.end - s.start))
const ms = (n) => (n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(2)} s`)
const kindOf = (s) => (s.attrs["openinference.span.kind"] || "SPAN").toUpperCase()
// The total if recorded, else prompt plus completion if both are; null when the span has none.
function tokensOf(s) {
  const a = s.attrs, total = a["llm.token_count.total"], prompt = a["llm.token_count.prompt"], completion = a["llm.token_count.completion"]
  if (total != null) return Number(total)
  return prompt != null && completion != null ? Number(prompt) + Number(completion) : null
}

// The same for cost in dollars, OpenInference's llm.cost names.
function costOf(s) {
  const a = s.attrs, total = a["llm.cost.total"], prompt = a["llm.cost.prompt"], completion = a["llm.cost.completion"]
  if (total != null) return Number(total)
  return prompt != null && completion != null ? Number(prompt) + Number(completion) : null
}
// Cents from a dime up ($0.50, not $0.5); below that two significant figures, written out, never as 1.5e-7.
function dollars(n) {
  const s = Number(n.toPrecision(2))
  if (s >= 0.1 || !s) return `$${(s >= 0.1 ? n : 0).toFixed(2)}`
  return `$${s.toFixed(1 - Math.floor(Math.log10(s))).replace(/0+$/, "")}`
}

// One model call can show up twice, a framework's span around the client's own; counting
// only spans with no counted ancestor keeps it once. Bounded, in case parents form a loop.
function traceSum(list, of) {
  const byId = new Map(list.map((s) => [s.id, s]))
  const counted = (s) => { let p = byId.get(s.parentId); for (let n = 0; p && p !== s && n < list.length; n++, p = byId.get(p.parentId)) if (of(p) != null) return false; return true }
  return list.filter((s) => of(s) != null && counted(s)).reduce((sum, s) => sum + of(s), 0)
}
// "1,234 tokens, $0.012", or only the part a trace has.
const usage = (list) => { const t = traceSum(list, tokensOf), c = traceSum(list, costOf); return `${t ? `, ${t.toLocaleString("en")} tokens` : ""}${c ? `, ${dollars(c)}` : ""}` }

function showTrace(id, list) {
  // A span exported while still running has no end; it is drawn up to the last moment the trace knows.
  const t0 = Math.min(...list.map((s) => s.start)), t1 = Math.max(...list.map((s) => (s.open ? s.start : s.end)))
  for (const s of list) if (s.open) s.end = t1
  const total = Math.max(1, t1 - t0)
  const byParent = new Map()
  for (const s of list) { const k = list.some((x) => x.id === s.parentId) ? s.parentId : null; if (!byParent.has(k)) byParent.set(k, []); byParent.get(k).push(s) }
  for (const v of byParent.values()) v.sort((a, b) => a.start - b.start)
  const rows = []
  const placed = new Set()
  const walk = (parent, depth) => { for (const s of byParent.get(parent) || []) if (!placed.has(s)) { placed.add(s); rows.push([s, depth]); walk(s.id, depth + 1) } }
  walk(null, 0)
  // A span that is its own parent, or two that are each other's, never reach the top; each left over starts a tree.
  for (const s of [...list].sort((a, b) => a.start - b.start)) if (!placed.has(s)) { placed.add(s); rows.push([s, 0]); walk(s.id, 1) }
  const errors = list.filter((s) => s.status === "ERROR").length
  treeTitle.textContent = `${list.length} ${list.length === 1 ? "span" : "spans"}, ${ms(total)}${usage(list)}${errors ? `, ${errors} with errors` : ""}`
  tree.replaceChildren(...rows.map(([s, depth]) => {
    const kind = kindOf(s)
    const row = el("div", { class: "span", style: `padding-left:${6 + depth * 16}px`, onclick: () => select(s) },
      byParent.get(s.id)?.length ? el("button", { type: "button", class: "fold", "aria-expanded": "true", "aria-label": `Fold ${s.name}`, onclick: (e) => { e.stopPropagation(); fold(s, !folded.has(s)) } }) : el("span"),
      el("span", { class: "kind", style: `background:${KIND_COLOR[kind] || "var(--other)"}`, text: kind }),
      el("span", { class: "name" }, s.status === "ERROR" ? el("b", { text: "! " }) : "", s.name),
      el("span", { class: "time", text: took(s) }),
      el("div", { class: "bar" }, el("i", { style: `left:${((s.start - t0) / total) * 100}%; width:${Math.max(0.5, ((s.end - s.start) / total) * 100)}%` })),
    )
    row.dataset.id = s.id
    return row
  }))
  work.hidden = false
  shown = list
  ordered = rows.map(([s]) => s)
  depths = rows.map(([, depth]) => depth)
  folded = new Set()
  applyFold()
  applyFind()
  select(rows[0]?.[0] ?? null)
}

// ---- the detail pane -----------------------------------------------------

const pretty = (text) => { try { return JSON.stringify(JSON.parse(text), null, 2) } catch { return text } }

// Rebuilds llm.input_messages.N.message.* into a list of messages.
function messages(attrs, prefix) {
  const out = []
  for (const [k, v] of Object.entries(attrs)) {
    const m = k.match(new RegExp(`^${prefix.replace(/\./g, "\\.")}\\.(\\d+)\\.message\\.(.+)$`))
    if (!m) continue
    const msg = (out[+m[1]] ??= { role: "", content: "", contents: [], tool_calls: [] })
    const rest = m[2]
    let mm
    if (rest === "role") msg.role = v
    else if (rest === "content") msg.content = v
    else if ((mm = rest.match(/^contents\.(\d+)\.message_content\.(type|text|image\.image\.url)$/))) (msg.contents[+mm[1]] ??= {})[mm[2]] = v
    else if ((mm = rest.match(/^tool_calls\.(\d+)\.tool_call\.(.+)$/))) (msg.tool_calls[+mm[1]] ??= {})[mm[2]] = v
    else if (rest === "tool_call_id") msg.tool_call_id = v
  }
  return out.filter(Boolean)
}

// An image block shows its address; an inline data: image is only measured, not printed.
const imageNote = (url) => (url.startsWith("data:") ? `[image] ${url.slice(0, url.indexOf(",") + 1)} ${url.length.toLocaleString("en")} characters` : `[image] ${url}`)

function messageBlock(msg) {
  const node = el("div", { class: `msg ${msg.role}` }, el("div", { class: "role", text: msg.role || "message" }))
  for (const c of msg.contents.filter(Boolean)) node.append(el("div", { class: c.type === "reasoning" ? "reasoning" : "", text: c["image.image.url"] != null ? imageNote(c["image.image.url"]) : c.text ?? "" }))
  if (msg.content) node.append(el("div", { text: msg.content }))
  for (const t of msg.tool_calls.filter(Boolean)) node.append(el("div", { class: "call", text: `${t["function.name"] ?? "tool"}(${t["function.arguments"] ?? ""})` }))
  return node
}

function select(s) {
  selected = s
  for (const row of tree.children) row.classList.toggle("on", row.dataset.id === s?.id)
  if (!s) { detail.replaceChildren(el("h2", { text: "Pick a span" })); return }
  const a = s.attrs
  const facts = [[kindOf(s), "kind"], [took(s), "took"], [s.status, "status"]]
  if (a["llm.model_name"]) facts.push([a["llm.model_name"], a["llm.provider"] ? `model, ${a["llm.provider"]}` : "model"])
  if (["prompt", "completion", "total"].some((k) => a[`llm.token_count.${k}`] != null)) facts.push([`${a["llm.token_count.prompt"] ?? "?"} + ${a["llm.token_count.completion"] ?? "?"} = ${tokensOf(s) ?? "?"}`, "tokens, in + out"])
  if (costOf(s) != null) facts.push([dollars(costOf(s)), a["llm.cost.prompt"] != null && a["llm.cost.completion"] != null ? `cost, ${dollars(Number(a["llm.cost.prompt"]))} in + ${dollars(Number(a["llm.cost.completion"]))} out` : "cost"])
  if (a["llm.token_count.prompt_details.cache_read"] != null) facts.push([a["llm.token_count.prompt_details.cache_read"], "from cache"])
  if (a["llm.token_count.completion_details.reasoning"] != null) facts.push([a["llm.token_count.completion_details.reasoning"], "reasoning tokens"])
  if (a["tool.name"]) facts.push([a["tool.name"], "tool"])
  const parts = [el("h2", { text: s.name }), el("div", { class: "facts" }, ...facts.map(([v, l]) => el("div", { class: l === "status" && v === "ERROR" ? "err" : "" }, String(v), el("small", { text: l }))))]
  if (s.message) parts.push(el("pre", { text: s.message }))

  const inMsgs = messages(a, "llm.input_messages"), outMsgs = messages(a, "llm.output_messages")
  if (inMsgs.length) parts.push(el("h3", { text: "Input messages" }), ...inMsgs.map(messageBlock))
  if (outMsgs.length) parts.push(el("h3", { text: "Output messages" }), ...outMsgs.map(messageBlock))
  if (!inMsgs.length && a["input.value"] != null) parts.push(el("h3", { text: "Input" }), el("pre", { text: pretty(String(a["input.value"])) }))
  if (!outMsgs.length && a["output.value"] != null) parts.push(el("h3", { text: "Output" }), el("pre", { text: pretty(String(a["output.value"])) }))

  // Retriever spans carry their hits as retrieval.documents.N.document.*
  const docs = []
  for (const [k, v] of Object.entries(a)) {
    const m = k.match(/^retrieval\.documents\.(\d+)\.document\.(id|content|score)$/)
    if (m) (docs[+m[1]] ??= {})[m[2]] = v
  }
  const hits = docs.filter(Boolean)
  if (hits.length) parts.push(el("h3", { text: `Documents retrieved (${hits.length})` }), ...hits.map((d) => el("div", { class: "msg tool" }, el("div", { class: "role", text: [d.id, d.score != null ? `score ${Number(d.score).toFixed(2)}` : ""].filter(Boolean).join(", ") || "document" }), el("div", { text: d.content ?? "" }))))

  const tools = Object.entries(a).filter(([k]) => /^llm\.tools\.\d+\.tool\.json_schema$/.test(k)).map(([, v]) => v)
  if (tools.length) parts.push(el("h3", { text: `Tools offered (${tools.length})` }), el("pre", { text: tools.map((t) => pretty(String(t))).join("\n\n") }))
  if (a["llm.invocation_parameters"]) parts.push(el("h3", { text: "Invocation parameters" }), el("pre", { text: pretty(String(a["llm.invocation_parameters"])) }))

  const exceptions = s.events.filter((e) => e.name === "exception")
  for (const e of exceptions) { const ea = flatten(e.attributes); parts.push(el("h3", { text: "Exception" }), el("pre", { text: `${ea["exception.type"] ?? ""}: ${ea["exception.message"] ?? ""}\n${ea["exception.stacktrace"] ?? ""}`.trim() })) }

  const shown = /^(openinference\.span\.kind|llm\.(model_name|provider|token_count\.(prompt|completion|total|prompt_details\.cache_read|completion_details\.reasoning)|cost\.(total|prompt|completion)|input_messages\..*|output_messages\..*|tools\..*|invocation_parameters)|input\.(value|mime_type)|output\.(value|mime_type)|tool\.name|retrieval\.documents\..*|gen_ai\.((input|output)\.messages|(prompt|completion)\.\d+\.(role|content|tool_call_id|tool_calls\.\d+\.(name|arguments|id))|usage\..*|(request|response)\.model|provider\.name|system|operation\.name|tool\.(name|definitions))|llm\.(usage\.total_tokens|request\.(type|functions\..*)))$/
  const rest = Object.entries(a).filter(([k]) => !shown.test(k))
  if (rest.length) parts.push(el("h3", { text: "Other attributes" }), el("table", {}, ...rest.map(([k, v]) => el("tr", {}, el("td", { text: k }), el("td", { text: typeof v === "string" ? v : JSON.stringify(v) })))))
  detail.replaceChildren(...parts)
}

// ---- loading -------------------------------------------------------------

// Several files at once (a folder of exports) become one list; a span that
// appears in two files is kept once, so overlapping exports do not double up.
function load(texts, label) {
  const files = Array.isArray(texts) ? texts : [texts]
  const seen = new Set()
  const problems = []
  spans = []
  for (const [i, text] of files.entries()) {
    try {
      for (const s of normalise(parseLoose(text))) {
        if (!s.id || !s.traceId || seen.has(s.traceId + s.id)) continue
        seen.add(s.traceId + s.id)
        fromGenAI(s.attrs)
        s.open = !Number.isFinite(s.end)
        spans.push(s)
      }
    } catch (err) { problems.push(files.length > 1 ? `file ${i + 1}: ${err.message}` : err.message) }
  }
  if (!spans.length) { status.textContent = problems[0] || "No spans found. Retrace reads OpenTelemetry spans as JSON."; return }
  status.textContent = problems.join(" ")
  const traces = traceIds()
  tracesBar.replaceChildren(...(traces.length > 1 ? traces.map(([id, list], i) => el("button", { type: "button", onclick: (e) => { for (const b of tracesBar.children) b.classList.remove("on"); e.currentTarget.classList.add("on"); showTrace(id, list) }, text: `Trace ${i + 1}: ${list.find((s) => !list.some((x) => x.id === s.parentId))?.name ?? id.slice(0, 8)} (${list.length} spans${usage(list)})` })) : []))
  tracesBar.firstChild?.classList.add("on")
  document.title = `Retrace: ${label}`
  showTrace(...traces[0])
}

findBox.addEventListener("input", applyFind)
findBox.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return
  const needle = findBox.value.trim().toLowerCase()
  step((s) => matches(s, needle), e.shiftKey ? -1 : 1)
})

// The next span in tree order that passes the test, wrapping past either end.
function step(test, by) {
  const n = ordered.length, at = ordered.indexOf(selected)
  const from = at >= 0 ? at : by > 0 ? -1 : n
  for (let i = 1; i <= n; i++) { const k = (((from + by * i) % n) + n) % n; if (test(ordered[k])) return go(k) }
}
function go(k) {
  // A match inside a folded span opens the folds above it.
  for (let i = k - 1, d = depths[k]; i >= 0 && d > 0; i--) if (depths[i] < d) { d = depths[i]; folded.delete(ordered[i]) }
  applyFold()
  select(ordered[k])
  tree.children[k]?.scrollIntoView({ block: "nearest" })
}

// Rows under a folded span are hidden; a span with children carries a button that folds them.
function applyFold() {
  let cut = Infinity
  ordered.forEach((s, k) => {
    const row = tree.children[k]
    if (depths[k] <= cut) cut = Infinity
    row.hidden = depths[k] > cut
    if (!row.hidden && folded.has(s)) cut = depths[k]
    const button = row.querySelector(".fold")
    button?.setAttribute("aria-expanded", String(!folded.has(s)))
    button?.setAttribute("aria-label", `${folded.has(s) ? "Unfold" : "Fold"} ${s.name}`)
  })
}
function fold(s, on) {
  const k = ordered.indexOf(s)
  if (on === folded.has(s) || !(depths[k + 1] > depths[k])) return false
  if (on) folded.add(s); else folded.delete(s)
  applyFold()
  // Folding away the selected span selects the one that hid it.
  if (tree.children[ordered.indexOf(selected)]?.hidden) select(s)
  return true
}

// Up and down walk the rows on show; left folds or goes to the parent, right unfolds or goes to the first child.
addEventListener("keydown", (e) => {
  if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key) || work.hidden || e.altKey || e.ctrlKey || e.metaKey) return
  if (e.target.closest?.("input, textarea, select, [contenteditable]")) return
  const at = ordered.indexOf(selected)
  let k = -1
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const by = e.key === "ArrowDown" ? 1 : -1
    for (k = at + by; k >= 0 && k < ordered.length && tree.children[k].hidden; k += by);
  } else if (e.key === "ArrowLeft") {
    if (fold(selected, true)) return e.preventDefault()
    for (k = at - 1; k >= 0 && depths[k] >= depths[at]; k--);
  } else {
    if (fold(selected, false)) return e.preventDefault()
    if (depths[at + 1] > depths[at]) k = at + 1
  }
  if (at < 0 || k < 0 || k >= ordered.length) return
  e.preventDefault()
  go(k)
})
async function loadFiles(list) {
  const files = [...(list || [])].filter((f) => !f.name.startsWith("."))
  if (!files.length) return
  load(await Promise.all(files.map((f) => f.text())), files.length === 1 ? files[0].name : `${files.length} files`)
}
fileBox.addEventListener("change", () => loadFiles(fileBox.files))
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over") })
drop.addEventListener("dragleave", () => drop.classList.remove("over"))
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); loadFiles(e.dataTransfer.files) })
// A trace copied out of a terminal or a log can be pasted anywhere but a text box, as can files.
addEventListener("paste", (e) => {
  if (e.target.closest?.("input, textarea")) return
  const { files } = e.clipboardData
  const text = e.clipboardData.getData("text")
  if (!files.length && !text.trim()) return
  e.preventDefault()
  if (files.length) loadFiles(files)
  else load(text, "pasted trace")
})
document.getElementById("sample").addEventListener("click", async () => load(await (await fetch("samples/weather-agent.json")).text(), "weather agent sample"))
if (new URLSearchParams(location.search).has("sample")) document.getElementById("sample").click()
