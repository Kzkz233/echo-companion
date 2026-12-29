# Backends

See [Execution workspace](EXECUTION.md) for structured native activity, active steering,
attachments, scoped DSH child approvals and optional Pi terminal commands. The Pi terminal
opt-in extends the basic project file tools; it is off by default and approval-gated.

The editor separates **Connections**, **Models** and **Task routes**. Connection setup offers API, Harness and Local Deployment. A local API server remains an API transport; Echo’s optional GGUF and ONNX runtimes are local-runtime adapters. Model configurations independently declare text generation, embeddings and supported input modalities. Multiple models share a connection and its credentials. Active feature plugins contribute task choices; routes show compatible models only. See [Inference architecture](INFERENCE.md) for registration and lifecycle contracts.

## Direct API and local servers

The `api` backend accepts an OpenAI-compatible `/chat/completions` endpoint and an independent `/embeddings` route. Specify a Base URL including `/v1` when required. It accepts streamed SSE or a complete JSON reply. Missing stream completion is an unknown outcome and is not retried automatically.

Examples of possible user-supplied local endpoints include Ollama or llama.cpp with an OpenAI-compatible server. Echo does not install or launch a model server implicitly. Hosted provider model IDs, prices, image support and reasoning options are user selected; no free hosted access is bundled or promised.

Choose the reasoning payload format explicitly: none, `reasoning_effort`, or `enable_thinking`. `inherit` leaves the provider default; observation/query tasks request off using the selected payload format. A backend that lacks an off mode must not be described as proven to disable reasoning.

## Embedded Pi

Echo uses Pi Durable and Pi AI for the main conversation and built-in worker turns.
The model adapter receives the current binding, the authorized registry projection,
and the ordered Echo transcript. Tool calls are not replay-safe by default.
The optional coding toolkit contributes filesystem tools; it does not start the coding CLI.
Auxiliary inference has no tools. Retries follow the runtime default, with no nested
provider retry loop. An already published stream or ambiguous side effect is not replayed.

The reusable dispatch adapter owns background tickets in a separate SQLite file in
the runtime directory. Only task and attempt IDs are scheduled. Actual inputs, grants,
results, conversation entries and delivery receipts remain in Echo's database.
On restart the owner rechecks queued attempts. A started attempt without an observed
result must be reconciled. Restoring a backup does not implicitly replay queue tickets.

Codex, DSH, Antigravity and custom workers use their own sessions. Echo owns the assignment,
not the host's internal tool loop. A task requiring internal registry tools, such as
memory review, must use an executor that can provide those tools.

Within an explicitly selected project, Pi exposes its native `read`, `grep`, `find`
and `ls` tools. `edit`, `write` and the platform shell require write opt-in and an
exact per-call workbench approval. File paths are canonicalized and checked against
the project boundary; a shell is powerful and is never described as a filesystem
sandbox. The conversation inspector lists the actual permission-filtered tools.

## External workers

Codex, DeepSeek Harness, Antigravity and custom workers share the ACP stdio execution path. Codex uses the bundled codex-acp adapter with an installed Codex executable and a per-connection login directory. DSH uses its ACP profile and an isolated DSH home. Antigravity uses the local CLI login and fixed sandbox arguments. Use a custom worker for other programs or custom arguments.

In **Settings → Workers**, connect a worker once to let scheduled and delegated tasks start that configuration on this device. **Manual only** keeps it out of unattended use. A model change on the same connection needs no new launch decision; a different program, arguments or configured directory does. Testing a connection starts the program once without authorizing future launches. Launch choices stay on this device and do not grant access to files, terminals, tools or message delivery.

Echo negotiates capabilities at launch, prefers session/resume to avoid replay, and accepts session/load when necessary. No model call is made by a connection probe. Check an actual turn separately. Echo does not inject a public MCP endpoint; its local CLI is available for explicit requests. Existing SDK records remain readable; an SDK conversation without a confirmed ACP mapping must be continued as a separate task. Never replay unfinished requests automatically.

For a custom worker, open **Settings → Workers → Change model**. **Load worker models** starts the configured program to read the ACP catalog without sending a prompt. Choose the worker default or select a model, then optionally load that model’s reasoning levels. Model IDs in ACP can differ from CLI aliases that include an effort suffix. For hosts without a discoverable catalog, you can still enter a model ID manually. The worker must confirm an explicit selection before Echo sends the task.

For files and commands, use the worker's native controls. ACP is a transport, not an operating-system sandbox. The built-in worker retains its own scoped tools and checks. Plugin authors register application operations once. CLI projections, companion lookups and UI pages are separate consumers.
