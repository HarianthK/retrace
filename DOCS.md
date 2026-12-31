# Notes on Retrace

## Where the sample came from

`samples/weather-agent.json` was not typed by hand. It was produced by the
OpenTelemetry Python SDK with the OpenInference semantic-conventions package,
building five spans the way an instrumentor would and exporting them with
`span.to_json()`. That keeps the sample honest: the timestamps, ids, the
`StatusCode.` prefixes and the attribute names are exactly what a real
export contains. `samples/weather-agent.otlp.json` is the same five spans
rewritten into OTLP by a short script, so the second reader is checked on the
same data and must produce the same tree.

## Telling the shapes apart

Nothing in the file says which exporter wrote it, so the reader looks at the
outline. A document with `resourceSpans` is OTLP. An object with a `name` and
a `context` or `span_id` is one SDK span; a list is many of them; a `data`
or `spans` list is a Phoenix-style envelope. The console exporter prints
objects back to back with no commas, which is not JSON, so there is a small
scanner that walks the text and cuts it at the top-level braces, skipping
braces inside strings. It is only used when `JSON.parse` fails.

## Attribute names come in three styles

The conventions define dotted keys, and the SDK exports them that way. OTLP
wraps every value in a typed object (`{"stringValue": ...}`), and some
exporters nest the keys (`{"llm": {"model_name": ...}}`). Everything is
flattened to dotted keys on the way in, so the rest of the page only knows
one style. Messages are then rebuilt from those keys with one regular
expression per message part, which is the reverse of what an instrumentor
does when it emits them.

## What Phoenix actually exports

The first version guessed that Phoenix nests the attributes. It does not: I
ran Phoenix 20.14 locally, replayed the two sample traces into it over OTLP
and exported them both ways. The REST API (`/v1/projects/<name>/spans`)
returns each span with flat dotted attributes, moves `openinference.span.kind`
out of them into a `span_kind` field, and writes ISO timestamps. The Python
client's dataframe, saved with `to_json(orient="records")`, has
`context.span_id` and `attributes.llm.model_name` as literal column names,
a null in every column a span does not use, and message lists kept as arrays
of `{"message.role": ...}` objects. The reader takes `span_kind` as the kind
when the attribute is missing, and turns a dataframe row into a span by
stripping the `attributes.` prefix and dropping the nulls; the flattener then
handles the message arrays like any other nested value. Both exports are in
`samples/`, and the check script shows the same tree, messages and documents
for them as for the file they were replayed from.

## What gets its own section

Messages come first when they exist, because that is what a person opening
the file wants to read. `input.value` and `output.value` are shown only when
there are no messages, since for an LLM span they hold the same conversation
as raw JSON. Tools offered, invocation parameters and exception events each
get a section. Everything else goes into a plain table at the bottom, minus
the keys already shown, so nothing in the file is hidden.

## Several files, one list

A day of exports is a folder of files, and the same span can appear in two
of them when a collector rotates files mid-trace. Every dropped file is read
on its own, its spans are added to one list, and a span whose trace id and
span id have been seen already is skipped. A file that does not parse is
named in the status line and the rest still load; the page only refuses when
nothing at all was found. The check drops the SDK sample, the RAG sample and
the OTLP copy of the first together and must show two traces of five and
four spans, not three traces or ten spans.

## The check

`scripts/check.mjs` serves the folder, opens the page in headless Chrome and
drops the file in through the same event the drop zone handles, then reads
the tree rows, the facts and the messages back out of the DOM. Both samples
must give the same tree, the second LLM span must show the cache-read count,
and the guardrail span must carry the error flag. That is the only way the
page has been checked, and it was run before every deploy.

## Checked again against Phoenix 20.19

Phoenix released five versions after the readers were fitted to 20.14. Upgrading,
replaying the same two traces and exporting them both ways gave files with the
same fields, and the check script rendered them exactly as it renders the 20.14
samples: the same tree, conversation, tokens and documents, compared line by
line.

Getting there turned up a flaw in the check script. It served the files it was
given from this folder, so a file anywhere else came back as a missing-page
response, and the page reported "This does not look like JSON" as if Phoenix had
changed its format. The script now reads each file itself, from any path, and a
file it cannot read stops the check with the file's name.

## Counting a trace's tokens once

The heading over the span tree now ends with the tokens the whole trace used,
because the first thing you want from a folder of runs is which one was
expensive. Each model span's total is used, or its prompt plus completion when
there is no total, which is how some instrumentors record it.

Summing every LLM span would be wrong, and plausibly wrong, which is worse. A
framework such as LangChain opens its own LLM span around a call, and the
OpenAI client's instrumentor opens another inside it; both carry the same
counts, so a naive sum doubles that call. The rule is that a span's tokens
count only if no span above it already carries counts, so the outermost record
of each call wins and nested repeats are skipped. Walking up the parents is
bounded by the number of spans, so a file whose parent links form a loop
cannot hang the page.

`scripts/fixtures/wrapped-llm.json` is a chain holding one wrapped call of 100
tokens and one bare call recorded only as 40 + 10, so the right answer is 150.
`check.mjs` gained `--title`, which exits with an error unless the heading
contains the given text; counting the wrapper twice shows 250 and dropping the
prompt-plus-completion fallback shows 100, and both fail it. The weather sample
reads 209 tokens in every format it comes in: SDK JSON, OTLP, and both Phoenix exports.

The same total now sits on each trace's button, "Trace 2: chain (4 spans, 150
tokens)", because with a folder of runs dropped in, the point is to find the
expensive one without opening each. The count moved into one function that both
the heading and the buttons call, so they cannot disagree. `check.mjs` gained
`--traces`, the button row's version of `--title`: loading the weather sample and
the wrapped-call fixture together, it fails if the second button does not read
150 tokens, which happens both when the buttons lose their totals and when the
wrapped call is counted twice.

## The other naming scheme

Retrace was written against OpenInference, the attribute names Phoenix uses.
OpenTelemetry has its own, the GenAI semantic conventions, and OpenLLMetry and
OpenLIT write those: `gen_ai.request.model`, `gen_ai.usage.input_tokens`, and
the conversation as `gen_ai.input.messages` and `gen_ai.output.messages`, each
a JSON list of messages made of typed parts. A trace in that shape used to show
span names and timings and nothing else.

Now each span is translated as it loads: where a span has `gen_ai.*` names and
no OpenInference ones, the OpenInference names are filled in from them. The
detail pane, the token totals, the trace buttons and the find box all work from
those names, so none of them needed changing, and a span that already carries
OpenInference names is left exactly as it was. The translated `gen_ai.*` keys are
hidden from the "Other attributes" table so nothing is shown twice.

The sample is real instrumentor output, not a hand-written guess at the format.
It came from OpenLLMetry's Groq instrumentor, from my own branch adding reasoning
support, driven against a mocked Groq API: a tool call, the tool's result and an
answer with reasoning. Loaded, it reads 104 tokens, 52 for each call, nine of
them reasoning, and the whole conversation. `check.mjs` gained `--messages`,
and not translating at all, dropping tool calls or dropping tool results each
fail it.

Not read yet: conversations sent as log events rather than span attributes. I
have no real sample of that, and this format was only written from one.

## The flat form, from a real old release

OpenLLMetry did not always write a JSON list of messages. Its earlier releases
spread each conversation over one attribute per field: `gen_ai.prompt.0.role`,
`gen_ai.prompt.0.content`, `gen_ai.prompt.2.tool_calls.0.arguments`,
`gen_ai.prompt.3.tool_call_id`, and `gen_ai.completion.0.*` for the answer.
Tokens were `gen_ai.usage.prompt_tokens` and `completion_tokens`, with the total
in `llm.usage.total_tokens`, the kind in `llm.request.type`, and the tools
offered in `llm.request.functions.N.name`, `.description` and `.parameters`.
Traces like this are still sitting in files from that time.

To get a real one rather than a guess, I installed release 0.40.14 of its
OpenAI instrumentor with an OpenAI client from the same period, and drove two
chat calls against a mocked API: one that asks for a tool, then one that sees
the tool's result and answers. The current release, 0.62.4, run the same way,
writes the structured form instead, which is how I knew where the line was.
The trace is `samples/openllmetry-flat.json`. Its shape is close to
OpenInference's own, which also gives every field its own key, so the
translation is mostly renaming: a key's index and field are kept and its
prefix swapped. The tools are rebuilt into one JSON schema each, the way the
structured form already shows them.

`check.mjs` gained `--facts` and `--headings`, since nothing yet looked at the
token line or which sections appeared. With all four flags the sample's check
fails on seven of nine breakages: no flat messages at all, the answer not read,
tool calls dropped, their arguments dropped, the old token names ignored, the
tools not read, and the kind not taken from `llm.request.type`. The other two
change nothing a reader sees. Ignoring `llm.usage.total_tokens` loses nothing,
because the total is worked out from the two halves anyway. Numbering every
message one higher leaves a gap at 0 that the renderer drops. The older samples
render exactly as before.

## What a trace cost

OpenLIT 1.45.0, installed and run against a mocked OpenAI API for two chat
calls, writes the structured `gen_ai.input.messages` form, which was already
read, and one more number: `gen_ai.usage.cost`, its own estimate in dollars
from a price table it ships. Retrace hid it. Every `gen_ai.usage.*` key counted
as already shown because of the token counts, so the cost was not in the facts
and not under "Other attributes" either. OpenInference has names for the same
thing, `llm.cost.prompt`, `llm.cost.completion` and `llm.cost.total`.

Cost is now read like tokens: the total if there is one, else the two halves
added, OpenLIT's number copied onto `llm.cost.total`. The trace's heading and
its button add it up with the same rule as the tokens, so a wrapped call is
paid for once, and the shared counting became `traceSum(list, of)`. A dollar
amount under one keeps two significant figures, since a call to a small model
costs $0.00002 and two decimal places would show every one as $0.00.

`scripts/fixtures/wrapped-llm.json` gained costs: the wrapped call at $0.0015
on both its spans, the inner one split into $0.0012 in and $0.0003 out, and
the other call at $0.0006, so the trace is $0.0021 and $0.0036 means it was
counted twice. Five breakages each fail a check: OpenLIT's name not read, the
wrapped call counted twice, the two halves not added, two decimal places, and
the buttons left showing tokens only. Not checked: `llm.cost.*` added to the
keys counted as shown, which only keeps them out of "Other attributes", and
the check can say a heading is there but not that one is missing.

## Exceptions in OTLP files

OpenTelemetry records a raised exception as an event on the span, named
`exception`, with `exception.type`, `exception.message` and
`exception.stacktrace`. The page has shown it since the start, but only ever
saw it from the SDK's `to_json()`, where an event's attributes are a plain
object. In OTLP they are a list of `{key, value}` pairs, the same as the
span's own attributes, and the reader converted the span's but passed the
events through as they were. So an OTLP file showed an Exception heading over
a bare `:`. None of the samples had an event, which is why it went unseen.

`samples/fx-agent-error.otlp.json` is the trace that found it: an agent, a model
call asking for a `convert` tool, and the tool raising `KeyError: 'JPY'`. It
was made by the OpenTelemetry Python SDK 1.45.2, with the span closed by the
SDK's own exception handling, encoded by `opentelemetry-exporter-otlp-proto-common`
and printed with protobuf's `MessageToJson`, which is what the OTLP JSON
exporters write. It was run from a folder with a neutral path, so the stack
trace in the file names nothing personal. The short sleeps in it are only so
the durations are not all 0 ms.

`node scripts/check.mjs samples/fx-agent-error.otlp.json --exception "KeyError: 'JPY'"`
failed before the change, reading `:`, and passes after it. The other nine
samples and fixtures print exactly the same output before and after.

## Token counts the detail pane hid

The detail pane leaves out of its "Other attributes" table every key it
already shows somewhere else. That list used to say `llm.token_count.*` and
`llm.cost.*`, which also took in keys it never showed, such as
`llm.token_count.prompt_details.cache_write` and the audio counts. Those
went missing from the page entirely. The tokens line also appeared only when
a span had a total, so a span with only a prompt count showed no tokens at all.

The list now names only the token and cost keys the page actually shows, and
the tokens line appears when any of the prompt, completion or total counts is
there, with `?` for the ones that are missing. `scripts/fixtures/partial-tokens.json`
has a model call with a prompt count and a cache write and nothing else.
`node scripts/check.mjs scripts/fixtures/partial-tokens.json --facts "1200 +"`
and the same with `--headings "Other attributes"` both failed before the
change and pass after it.

## Spans whose parents go round in a circle

The tree is drawn by starting from the spans with no parent in the trace and
walking down. A span that named itself as its parent, or two that named each
other, were never reached that way, so they vanished. The title counted them,
"5 spans", over a tree of two. A broken exporter or a hand-edited file can do
this, and the page is for looking at exactly those files.

After the walk from the top, any span not yet placed now starts a tree of its
own, in start order. Each span is placed once, so a loop cannot repeat. The
token and cost sums had the same blind spot. A span climbing its ancestors
looking for one already counted would come round to itself and decide it was
covered, so the loop's 12 tokens were dropped. The climb now stops when it
gets back to where it started.

`scripts/fixtures/parent-loop.json` has a normal pair, a span that is its own
parent, and a loop of two. `check.mjs` gained `--rows N`, and
`node scripts/check.mjs scripts/fixtures/parent-loop.json --rows 5 --title "42 tokens"`
failed on both counts before and passes after. Each of the two changes, taken
out alone, fails it. Every sample and fixture prints the same as before.

## A cost just under a dollar, and a trace of one span

Costs under a dollar print to two significant figures, so $0.0015 stays
readable. From $0.995 up to $1 those two figures round to 1.0, and the title
said "$1", the one cost shown without cents. Cents now start at $0.995. A trace
holding a single span was titled "1 spans"; it now says "1 span".

`scripts/fixtures/rounding-edge.json` is one span costing $0.9996.
`node scripts/check.mjs scripts/fixtures/rounding-edge.json --title "1 span, 999 ms, 5,000 tokens, $1.00"`
fails before and passes after, and every sample prints the same title as before.

## Cents, and costs too small for plain notation

Costs under a dollar went through `Number(n.toPrecision(2))`, which drops
trailing zeros and lets JavaScript pick the notation. Half a dollar showed as
"$0.5", a dime as "$0.1", and a call costing $0.00000015, a few tokens on a
cheap model, as "$1.5e-7". From a dime up a cost now shows cents, "$0.50".
Below that it keeps two significant figures but is written out in full, as
"$0.00000015", and "$0.000038" and "$0.0015" print as before.

`scripts/fixtures/small-costs.json` has one call at $0.50 and one at
$0.00000015.
`node scripts/check.mjs scripts/fixtures/small-costs.json --title "$0.50" --facts "$0.00000015cost"`
fails before and passes after, and every sample and fixture prints the same
title as before.

## Spans that never ended

A span exported while still running has no end: `end_time: null` in an SDK
or Phoenix export, or no `endTimeUnixNano` in OTLP. In the SDK form the end
became NaN, so the trace header read "NaN ms" and every bar lost its width.
In OTLP, `BigInt(undefined)` threw, and the whole file failed to load. Now a
span with no end is marked open. It is drawn up to the last moment the trace
knows of (the latest end, or the latest start), and its time reads "not
ended" in the tree and in the detail pane. `scripts/fixtures/open-span.json`
has an open root over a finished child, plus an open OTLP span. Run as
`--title "2 spans, 1.50 s" --facts "not ended" --rows 2 --traces otlp-open`,
it passes; the old code loads nothing from that file.

## Pasting a trace

Often the trace is not a file yet: it is JSON a console exporter printed into a terminal, or a block in a log or a bug report. Before, it had to be saved to a file and the file dropped in. Now a paste anywhere on the page loads it, through the same `load()` the drop zone uses, so every shape and every message is the same. Files on the clipboard, copied in a file manager, go through `loadFiles` as a drop would.

A paste into a text box is left alone, so pasting a search term into the find box searches instead of replacing the trace with "This does not look like JSON". `scripts/check.mjs --paste` loads the first file as pasted text, then pastes into the find box and fails if the heading or the status changes. The old page fails it with an empty tree, and a page without the text-box guard fails the second half.

## Stepping through matches

Enter in the find box used to jump to the first match every time, so in a run with a dozen matching calls only the first was a key press away. Now Enter goes to the next match after the selected span and Shift+Enter to the one before, both wrapping, in the order the tree draws them (`ordered`, kept by `showTrace`). The up and down arrows move one row when focus is not in a text field, and stop at the ends rather than wrap. `check.mjs` presses Enter, Enter, Shift+Enter and Down, and works out the rows it expects from which rows are dimmed, not from the page's own stepping code. The old page fails it by landing on the first match three times.

## Folding the tree

An agent run of a few hundred spans is a long list, and most of it is detail under a step you have already understood. Each span with children now has an arrow button, and the keys work as a tree view's do in most file browsers: Left folds the selected span, or goes to its parent when there is nothing to fold; Right unfolds it, or goes to its first child.

The rows stay in one flat list in tree order, with each row's depth kept beside it. A row is hidden when some span above it is folded, which one pass finds: walking down, a folded row that is itself shown sets a cut at its depth, and every following row deeper than the cut is hidden until one comes back up to it. Up and down skip hidden rows. Folding away the selected span selects the span that hid it, so the selection is never invisible. The find box still searches every span, and jumping to a match inside a fold opens each fold above it, since a match you cannot see is no use.

`.span` is a grid, and an author's `display: grid` beats the browser's own `[hidden] { display: none }`, so hidden rows needed their own rule. The check reads what is drawn, `offsetParent`, rather than the `hidden` property, and so catches that rule going missing; it also catches Down walking into a fold and a match not opening one. The arrow fills the row's height and 24 pixels of width, so it is a fair target on a phone.

## Images in a message

OpenInference writes a picture sent to a model as a content block of type
`image`, with its address in `message_content.image.image.url`. Only `type` and
`text` were read, so such a block came out as an empty box between the question
and the answer, and a conversation about a photo looked as if the photo had
never been sent. The block now reads `[image] https://...`. A `data:` URL, which
is the whole file in base64, shows only its media type and its length, because
printing it would push the rest of the conversation off the screen.

`scripts/fixtures/image-message.json` has two model calls in the OpenInference
shape, the second with an inline PNG. `--find ChatOpenAI --messages "[image] data:image/png;base64, 132 characters"`
passes. Two breakages each fail it: the image URL attribute not being read, and
a `data:` URL printed in full.

## Images in OpenTelemetry's GenAI messages

The GenAI message format has its own picture parts: `uri` with an address in `uri`, and `blob` with the file as base64 in `content`, each carrying a `modality` and a `mime_type`. Only text, reasoning, tool calls and tool results were read, so a message with a photo showed only its words. A part with the image modality is now turned into the same image block OpenInference uses, so it reads `[image] https://...`, and a blob becomes a `data:` URL from its media type and shows only its length.

`scripts/fixtures/genai-image.json` has a message with text, an address and a blob. `--find ChatOpenAI --messages "[image] https://example.com/cat.jpg[image] data:image/png;base64, 118 c"` passes; the 118 is the length of the data URL as counted in Python, not by the page. Not reading blobs, printing the raw base64 without its `data:` prefix, and not reading addresses each fail it.
