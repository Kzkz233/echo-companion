# Execution workspace and worker delivery

## Conversation controls

Companion-managed main conversations use the built-in Pi agent loop; the composer shows the
selected language model rather than an engine switcher. Configure the main model, project
directories and permissions in Edit Companion. Each subtask has its own execution snapshot,
and group members inherit the companion configuration. The public conversation operation cannot bypass this
ownership. Reconnecting the same configured binding and per-chat reasoning controls remain
available. Independent core conversations without a managed companion retain their own
configuration so the kernel can run without Persona.

The inference interface exposes an optional session capability descriptor and structured
execution updates. The workbench renders only supported controls. Pi supports active steering.
ACP workers must advertise steering before Echo offers it. Otherwise, additional
input goes into the durable next-turn queue. Progress comes from host notifications.

Echo persists plans, public reasoning information, tool calls, command output, file changes,
usage and native child-agent activity separately from conversation messages. Native deltas
are coalesced every 120 ms. A run retains at most 256 items, with 64 KiB of text and 32 KiB
of details per item. Long data is visibly marked truncated. Collapsed history loads activity
on demand. Execution logs do not become ordinary chat inputs or Review materials.

Steering targets one existing Echo/native run. The durable submission receipt is written
before dispatch. Acknowledged input joins canonical history as user speech. A timeout or
disconnect remains unknown and is not retried. Users can acknowledge that they checked an
unknown delivery without resending it. Queueing creates a new turn after current work;
queued inputs can be removed before execution. Cancellation is not a promise to undo work.

The composer supports image/text upload, paste/drop, and text references within a configured
project. Images are normalized to JPEG within 1920 px; text is UTF-8 up to 256 KiB. Up to
four attachments are allowed per message, each uploaded file at most 8 MiB. Originals used
for inference are stored separately from transcript metadata, scoped to the conversation,
and included in app backups. Arbitrary PDFs/audio are not advertised as working composer
attachments; the Knowledge/Document Processing plugins own richer document ingestion.

## External workers

Codex, DeepSeek Harness, Antigravity and custom workers share the ACP stdio execution path. The worker plugin checks local launch trust independently of tool permissions. See [External workers](BACKENDS.md#external-workers) for configuration and approval behavior.

Echo negotiates capabilities at launch, prefers session/resume to avoid replay, and accepts session/load when necessary. No model call is made by a connection probe. Check an actual turn separately. Echo does not inject a public MCP endpoint; its local CLI is available for explicit requests. When a DSH SDK conversation receives a new request, Echo starts a fresh ACP session under the same Echo conversation. It can pass up to 32 prior text entries (24,000 characters) as quoted context. The host's private state, images and tool calls are not replayed. Unconfirmed work requires reconciliation.

For files and commands, use the worker's native controls. ACP is a transport, not an operating-system sandbox. The built-in worker retains its own scoped tools and checks. Plugin authors register application operations once. CLI projections, companion lookups and UI pages are separate consumers.

## Subtask authorization and acceptance

The main session supplies a goal, acceptance criteria and task context. The host
checks the principal against the active run. A model never needs to transcribe an
authorization token and cannot request unrestricted access or grant itself tools.

Manage tools once in **Settings → Advanced → Application tools**. The default
preserves existing local restrictions. A new companion inherits the application
defaults. Explicit overrides apply to all companions. A running job cannot gain
additional tools by changing settings. The execution service rechecks active plugins,
workspace scope and approval requirements at use time. Portable packages exclude
local model bindings and directory grants.

Admission is serialized, while permitted executions can run concurrently. Requests are
deduplicated before creating worker identities. Overlapping active writable project roots
are rejected; choose a separately prepared worktree/directory or wait. Echo does not silently
merge concurrent modifications. Native host subagents are activity under their parent task,
not duplicate Echo Worker tasks.

A durable task identity survives multiple execution attempts. Each attempt has its own run,
result, checkpoints and acceptance state. The worker may submit a structured summary,
artifact paths, verification notes and unresolved issues. Echo checks artifact containment,
existence, size and SHA-256 for files up to 8 MiB. This proves file identity, not correctness
of the worker's explanation or success of arbitrary claimed tests. Worker-reported checks
remain distinguishable from program evidence.

Successful execution becomes **completed / awaiting review**. Only the originating companion
or the user can mark that attempt accepted or needing revision. Missing/out-of-root artifacts
block acceptance. Workers cannot accept themselves. Accepted attempts are optional Review
materials. Continuation validates current policy; changed privileges require a new task.

When configured, settlement schedules one application-origin handoff into the originating
conversation. Related concurrent tasks are collected after they settle. Durable outbox and
submission IDs suppress repeat handoffs; unknown execution blocks automatic continuation.
The companion can inspect and accept results during that handoff but cannot recursively start
more workers from it. There is no periodic model call to ask whether a task has finished.
If the parent is a plain API, it can summarize while acceptance remains available in the UI.

## Group context

Groups keep a canonical shared transcript with explicit authorship. Every member uses a
separate host conversation for that group, distinct from its private main conversation.
Context providers are explicitly limited to persona and delegation. Private main histories,
memory recall and knowledge injection are not automatically copied into groups. This is
context isolation, not a multi-tenant security boundary around all host filesystem tools.

The model receives its persona, the group's collaboration instructions/shared background/
roster when those change, and shared messages since that member's last acknowledged cursor.
The window defaults to the latest 40 new records and can be configured from 5 to 100. Full
shared history stays in Echo; the native session retains previously received group turns.
The member's own answers are not sent back as newly received messages. This is bounded
incremental delivery, not an additional model-generated summary or automatic compaction.

The cursor captures the input snapshot before generation and advances only after a confirmed
result. Messages that arrive while a companion speaks remain unread for its next turn. Native
success recovered after a crash restores the reply and cursor without another model call.
Members selected for a turn speak once in the chosen order, with a bounded participant list;
there is no unbounded autonomous chat or extra LLM selecting every speaker.

## References and design choices

- [Codex App Server](https://learn.chatgpt.com/docs/app-server) handles account sign-in. Worker sessions use ACP.
- [DeepSeek subagents](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/subagent.md)
  informed the separation of durable child identity, each activation, caller/parent delivery
  and ownership. [DeepSeek Team](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/team/README.md)
  separates shared task coordination from the child runtime.
- [AutoGen group chat](https://microsoft.github.io/autogen/stable/user-guide/agentchat-user-guide/selector-group-chat.html)
  informed shared message broadcasting, centralized speaker selection and explicit termination.
  Echo currently uses user selection and deterministic ordering, avoiding a selector-model call.
- [Pi SDK](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md)
  documents the event/session boundary; terminal tools are loaded from its official package.

These are design references and public protocol integrations. Echo does not import private
Workspace implementations or embed the complete DeepSeek/AutoGen frameworks.
