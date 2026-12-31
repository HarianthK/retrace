# Retrace

Drop in a trace of an LLM app and see what it did. The page reads an
OpenTelemetry trace as JSON and shows the spans as a tree with timing, then
for the span you pick: the model, the token counts, the conversation that was
sent and what came back, the tool calls, the tools that were offered, and any
error. Nothing leaves your browser.

Live at [retrace-llm.vercel.app](https://retrace-llm.vercel.app). Press
"Load the sample" to see a small agent run: two model calls, a tool call and
a guardrail that timed out.

## Why

Tracing an LLM app with OpenTelemetry gives you a file full of spans whose
attributes are dotted keys like `llm.input_messages.2.message.tool_calls.0.tool_call.function.name`.
Phoenix and the other observability tools read those beautifully, but they
need a server running, and often what you have is one JSON file from a test
run or a bug report. I wanted to open that file and read the conversation
without setting anything up.

## What it reads

Three shapes, told apart by their outline:

- What the OpenTelemetry Python SDK's `span.to_json()` produces: one object,
  a list of them, or the objects printed one after another by the console
  exporter with nothing between them.
- OTLP JSON, the `resourceSpans` document the collector's file exporter and
  most SDK JSON exporters write.
- A Phoenix export, either the REST answer from `/v1/projects/<name>/spans`
  or a spans dataframe saved with `to_json(orient="records")`. Both came out
  of a local Phoenix 20.14 and are in `samples/`; Phoenix 20.19's exports were
  checked the same way on 2026-10-03 and render identically.

Attributes are read by the [OpenInference](https://github.com/Arize-ai/openinference/blob/main/spec/semantic_conventions.md)
conventions when they are present: span kind, model and provider, token
counts with the cache and reasoning details, input and output messages with
their content blocks and tool calls, the tools offered, and the invocation
parameters. A span without them still shows its name, timing, status and
whatever attributes it has.

Spans written with OpenTelemetry's own GenAI names instead, `gen_ai.*`, as
OpenLLMetry writes them, are read too: the operation, model and provider, the
token counts with reasoning and cache, the input and output messages with
their text, reasoning, tool calls and tool results, and the tools offered.
`samples/openllmetry-groq.json` is such a trace. So is the older flat form
that OpenLLMetry wrote before the structured messages, one key per field, like
`gen_ai.prompt.2.tool_calls.0.name`, with the older token names and the tools
under `llm.request.functions`; `samples/openllmetry-flat.json` came from its
OpenAI instrumentor, release 0.40.14.

A span that failed shows its exception, the type, message and stack trace
from the span's `exception` event, in all three shapes;
`samples/fx-agent-error.otlp.json` is a tool call that raised, written by the
OpenTelemetry SDK's own OTLP encoder.

A trace can be pasted too: copy the JSON out of a terminal or a log and press
Ctrl+V anywhere on the page but the find box. Several files can be dropped at once, a folder of exports for instance; they
become one list of traces, and a span that appears in two files is kept once,
so overlapping exports do not double up. A message with an image, in either naming, shows it as `[image]` and its address; an image sent inline as a `data:` URL is only measured, since printing it would bury the conversation. Retriever spans list the documents
they returned with their scores. The second sample, `refund-rag.json`, is a
retrieval run exported the same way as the first.

Above the tree, each trace's span count and duration come with the tokens it
used across all its model calls, so the expensive run in a folder of exports
stands out, and each trace's button in the list above carries its own total, so
you can see which run to open before opening it. A model call recorded twice, by a framework's span wrapped around
the client library's own, is counted once. When the spans carry a cost, as
OpenInference's `llm.cost.*` or OpenLIT's `gen_ai.usage.cost`, it is added up
the same way and shown next to the tokens, and each model call shows its own.
`samples/openlit-openai.json` came from OpenLIT 1.45.0 driving two OpenAI calls.

The find box above the tree searches span names and every attribute value,
messages included, and dims the spans that do not match. Enter jumps to the
next span that does and Shift+Enter to the one before, wrapping at the ends. In
a long agent run that is how you get from "which call mentioned the refund" to
each call in turn. Outside the box, the up and down arrows walk the tree.

A span with children has a small arrow that folds them away, so a long agent
run can be read one step at a time. Left folds the selected span, or moves to
its parent when it is already folded or has no children; Right unfolds it, or
moves to its first child. Up and down skip what is folded, and a find match
inside a fold opens the folds above it.

## Running it

Static files, no build. Open the folder from any local web server; the sample
is fetched, so `file://` will not load it.

    npx serve .

`node scripts/check.mjs samples/weather-agent.json samples/refund-rag.json` opens
the page in headless Chrome, drops the files in, and prints the traces, the tree,
the detail pane and the retriever's documents as text. With `--title "209 tokens"`
it also fails unless the first trace's heading contains that text, which is how
`scripts/fixtures/wrapped-llm.json` checks that a wrapped call is counted once
(150 tokens, not 250). `--traces` does the same for the row of trace buttons,
and `--messages`, `--facts` and `--headings` for the second model call's
conversation, its facts line and its section headings. `--exception "KeyError"`
fails unless the first failed span shows an exception containing that text.
`scripts/fixtures/image-message.json` has a link and an inline image to check that with `--messages`. `--paste` puts the first file in as pasted text instead of a drop, and fails if
a paste into the find box loads anything. The find steps search for
`get_weather` unless `--find` names another text, which must match at least two
spans; `wrapped-llm.json` uses `--find ChatCompletion`. Every run also folds and unfolds the
tree with the keys and the buttons; `scripts/fixtures/nested-tool.json`, the
weather run with its tool call moved under the first model call, gives it a
subtree below the root to fold.
`node scripts/deploy.mjs` deploys to Vercel and checks the live files match.

## Notes

See [DOCS.md](DOCS.md) for the reasoning.
