# Dynamic Cosmonauts Agents Investigation and Proposal

Status: Proposal for discussion; no runtime changes implemented.
Date: 2026-10-19.

Cosmonauts should support agents assembled at runtime from custom instructions,
selected tools, capabilities, skills, and delegation permissions. These agents
should use the same session machinery as built-in agents, without requiring a
TypeScript definition or a persona file in a domain directory.

The recommended approach is to extend the existing agent definition and
resolution pipeline. Pi already supplies sessions, prompt loading, extension
registration, active tool selection, streaming, and compaction. Cosmonauts needs
to resolve dynamic definitions into those facilities and carry their identity
and permissions across its orchestration boundaries.

## Current implementation

### Agent definitions and registration

[`AgentDefinition`](../../lib/agents/types.ts) declares identity, capabilities,
model, a built-in tool preset, extensions, skills, allowed subagents, project
context, session persistence, looping, and thinking level.

Domain loading imports definitions from `agents/*.ts` and attaches the domain
identity. [`AgentRegistry`](../../lib/agents/resolver.ts) already supports runtime
registration, qualified names, domain visibility, and binding-aware resolution.
Its `register()` method adds or overwrites definitions; it does not establish a
separate lifetime or collision policy for temporary agents.

This makes the registry a useful foundation, but registering a definition alone
does not solve prompt loading, permissions, or visibility in another runtime.

### Prompt composition

[`assemblePrompts()`](../../lib/domains/prompt-assembly.ts) loads four layers:

1. The framework base prompt.
2. Capability Markdown files in the declared order.
3. A required persona file at `{domain}/prompts/{agent-id}.md`.
4. The runtime overlay for a spawned subagent, when applicable.

[`buildSessionParams()`](../../lib/agents/session-assembly.ts) then appends an
identity marker and resolves extensions, skills, tools, and model settings.

The mandatory persona file is the immediate obstacle to an agent created wholly
in memory. A runtime registry entry with a new ID still attempts to load that
ID's persona file.

There is also a composition difference between launch paths. The
[`CLI`](../../cli/session.ts) passes the assembled Cosmonauts prompt through
`appendSystemPrompt`, whereas the
[`spawned session factory`](../../lib/orchestration/session-factory.ts) passes it
through `systemPrompt`. A dynamic definition should have consistent semantics
across both paths.

### Capabilities and executable tools

Capabilities are instructions loaded from Markdown. Selecting `tasks`, for
example, does not itself register task tools. Extensions register executable
tools and may also install lifecycle hooks, commands, or other session behavior.
Skills provide discoverable knowledge and are filtered separately.

[`definition-resolution.ts`](../../lib/orchestration/definition-resolution.ts)
provides four built-in tool presets:

| Preset | Built-in tools |
| --- | --- |
| `coding` | `read`, `bash`, `edit`, `write` |
| `readonly` | `read`, `grep`, `find`, `ls` |
| `verification` | `read`, `bash`, `grep`, `find`, `ls` |
| `none` | No built-in tools |

`buildToolAllowlist()` adds every tool registered by every loaded extension to
that preset. Consequently, `tools: "none"` can still expose extension tools.
Loading the tasks extension currently enables its creation, inspection, editing,
search, and deletion tools together. There is no definition-level selection of
only `task_list` and `task_view`.

### Delegation and runtime identity

The [`spawn tool`](../../domains/shared/extensions/orchestration/spawn-tool.ts)
extracts the caller ID from the effective system prompt, resolves both caller
and target through the runtime registry, and checks delegation rules.
[`authorization.ts`](../../domains/shared/extensions/orchestration/authorization.ts)
uses the caller's `subagents` allowlist and domain visibility.

Some privileges are also tied to particular agent IDs. Session assembly checks
`main/cosmo` for authored memory access, `coding/distiller` for proposals, and a
fixed set of coding agents for architecture access. Quality review has dedicated
execution rules as well. A dynamic definition cannot assume that loading an
extension grants all of its operations.

### Separate registries across runtime boundaries

The [`orchestration extension`](../../domains/shared/extensions/orchestration/index.ts)
creates and caches its own `CosmonautsRuntime` by working directory. The
[`runtime`](../../lib/runtime.ts) constructs a registry from loaded domains.

A temporary definition registered only in the CLI registry therefore does not
automatically exist in the registry consulted by `spawn_agent`. Both dynamic
callers and dynamic targets need to be available to the runtime performing
authorization and execution.

### Existing package definitions

[`AgentPackageDefinition`](../../lib/agent-packages/types.ts) already models
inline and file prompt sources. It is designed for external runtime exports,
requires project context to be omitted, and does not describe live Cosmonauts
extension access or delegation. Its prompt-source vocabulary is useful, but the
export contract should not become the dynamic runtime contract.

## Pi facilities to reuse

The repository pins all four Pi packages to version `1.0.3`. The installed
resource loader and session implementation confirm the relevant facilities;
the local Pi skill's reference to `0.80.6` is older than the installed version.

Pi provides:

- `DefaultResourceLoader` prompt inputs and override callbacks.
- Inline extension factories and extension resource loading.
- Skill and project-context override callbacks.
- Session tool allowlists and active tool selection.
- Session creation, replacement, persistence, streaming, and compaction.

Pi's resource loader accepts prompt text or an existing file path. It also
discovers `SYSTEM.md` and `APPEND_SYSTEM.md`; project-local discovery depends on
project trust. Explicit append sources suppress automatic append-file discovery,
so Cosmonauts should deliberately compose discovered additions with its own
instructions rather than accidentally discard them.

The CLI currently disables both `--system-prompt` and
`--append-system-prompt` in [`pi-flags.ts`](../../cli/pi-flags.ts). Enabling them
would expose prompt control, but would not provide dynamic tool selection,
identity, registry visibility, or delegation.

Upstream references:

- [Pi resource loader](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/resource-loader.ts)
- [Pi SDK examples](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/sdk/README.md)
- [Pi agent session](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/agent-session.ts)

These upstream links track the main branch; implementation work should use the
pinned package API rather than assume every newer documented option exists.

## Recommended design

### One resolved definition for every agent source

Accept built-in definitions, saved custom definitions, and temporary inline
definitions as inputs to one validation and resolution pipeline. All should
produce the same execution configuration consumed by session assembly.

The pipeline should resolve instructions, resource providers, exact tool names,
skill visibility, delegation permissions, model settings, and runtime identity
before launching a session. Errors such as unknown tools, missing capabilities,
or conflicting providers should be reported before the first model request.

Built-in agents should preserve their existing defaults. A saved custom agent
should be an optional persistent form of a temporary definition, rather than a
different kind of executable agent.

### Explicit custom instructions

Add an instructions source supporting inline content and files, with the
existing persona-file convention as the default for current definitions.

The default custom behavior should replace the persona layer while preserving
the framework base, selected capability instructions, and applicable runtime
overlay. This supplies a custom role without losing the instructions that
explain its selected Cosmonauts resources.

An advanced full-prompt replacement mode can follow, with explicit semantics
for capability instructions and runtime context. It should never erase the
host's identity or authorization state. Custom prompt content must not be able
to select a privileged runtime identity by embedding an identity marker.

Identity should ultimately be bound by the host to the session. During migration,
existing marker readers can remain compatible with a host-controlled marker,
but authorization must not treat arbitrary custom prompt text as authority.

### Precise tools and resource discovery

Allow explicit tool names alongside convenient presets. Expand presets and
resolve extension providers into an exact executable tool set. Loading a provider
must not automatically authorize all its tools for a dynamic agent.

Provide a catalog of tools, capabilities, skills, and agents with descriptions,
provider information, visibility, and relevant requirements. This lets humans
and agents discover valid resources before composing a definition.

Capabilities should remain instruction packs. Optional metadata can describe
required tools or providers so validation catches inconsistent selections.
Provider metadata should reuse existing registrations or manifests where
practical. Catalog discovery should not require executing every installed
extension, because extension loading can install hooks and other behavior.

Provider identity must include its domain or origin where names can collide.
Tool resolution should respect domain visibility rather than expose internal
resources through a global catalog.

### Run scoped registration

Introduce a host-owned collection of temporary definitions available to all
authorization and launch paths participating in the run. Resolve how it reaches
the orchestration extension's separately constructed runtime; mutating only the
CLI registry is insufficient.

Separate the agent's runtime identity from the domain used to resolve its
resources. A temporary agent can borrow coding-domain resources without becoming
`coding/worker` or acquiring coding-domain internal visibility by naming that
domain.

Give each temporary definition a unique identity and an immutable revision once
launched. Reject collisions with existing identities. Future edits should create
a new revision; they should not change permissions underneath an active session.
Clean up temporary registrations when their owning run ends, while retaining
the snapshots needed to understand completed sessions.

### Explicit delegation grants

Separate permission to call tools from permission to create or launch children.
The current Cosmo definition demonstrates why: it has no built-in coding tools
but can delegate to coding agents. Intersecting every child's tools with its
parent's directly callable tools would break that model.

Instead, define what child configurations a creator may construct, including
resource selections, nested delegation, and applicable run limits. A child
request must be validated against that grant. Existing named-agent allowlists
should continue to work for built-in agents.

The host must distinguish an operator-supplied definition from one proposed by
an agent. A prompt or model-generated JSON object cannot grant itself additional
authority. Existing quality-review and memory restrictions remain explicit
constraints until intentionally migrated to equivalent host permissions.

### Dynamic selection during a session

Pi can activate tools that are already registered. Use that facility for changes
within an agent's granted resources, and rebuild the effective prompt to match.
Adding a new provider may require rebuilding the session's resources; changing
active names alone does not load an extension.

Active tool selection is not the permission boundary. Framework-controlled
execution must enforce the host's grants even if an extension changes the active
tool list. Extension hooks and commands also need consideration because they
exist outside the model's tool selection.

Tool grants constrain framework exposure; they do not create an operating-system
sandbox. For example, granting `bash` permits actions beyond the names of other
selected tools.

### Persistence and detached execution

Store a resolved definition snapshot with the session or run: instructions,
resource origins, effective tool selection, permissions, model configuration,
and definition revision. Resolve file instructions to content so an edit to the
source file does not silently change a resumed agent.

Resume, fork, and detached execution need to restore that configuration and
verify the required providers remain available. A serialized definition alone
does not preserve extension implementation code; detached runs must integrate
with the existing runtime-freezing mechanisms where applicable.

Until a launch path can carry and restore dynamic definitions, reject that path
with a clear error instead of falling back to an unrelated built-in agent.

## Example experience

The following is illustrative proposed syntax, not an existing API:

```json
{
  "id": "release-investigator",
  "resourceDomain": "coding",
  "instructions": {
    "kind": "inline",
    "content": "Investigate release readiness and report unresolved work."
  },
  "capabilities": ["tasks"],
  "tools": ["read", "grep", "find", "ls", "task_list", "task_view"],
  "skills": ["analysis"],
  "subagents": [],
  "projectContext": true
}
```

The host supplies defaults for omitted model and session settings, resolves the
resource domain within the caller's permitted visibility, validates the
definition, and assigns its runtime identity. It loads the task provider while
exposing only the two requested task tools. Capability metadata must either
permit this inspection-only subset or explain what additional tools are required.

For an agent-facing interface, expose resource discovery and a creation-and-launch
operation. The caller supplies the custom definition and the child's objective;
the host returns the resolved identity, effective resources, and execution
result through the existing spawning lifecycle. Saving the definition for later
reuse is a separate optional operation.

The same definition format can support CLI file input, programmatic calls, and
interactive creation without requiring a new domain directory for each agent.

## Implementation sequence

1. Extend definition validation and prompt assembly with explicit instructions
   and exact tool selection. Preserve existing built-in behavior and align the
   meaning of custom definitions across CLI and spawned sessions.
2. Add resource discovery and a host-owned registry for temporary definitions.
   Connect it to orchestration authorization and ordinary Pi-backed spawning.
3. Expose creation and launch through an agent-facing operation and CLI or SDK
   input. Enforce creator delegation grants and assign distinct runtime identities.
4. Add saved definitions, resume and fork restoration, and chain or detached-run
   snapshots. Reject unsupported paths until restoration is implemented.
5. Add resource changes during an active session, using Pi activation within the
   host's grants and resource rebuilding when providers change.

The first useful release should cover temporary inline agents, exact tool
selection, resource discovery, and ordinary spawning. It should not require a
new agent loop, a replacement skill system, or external export changes.

## Verification criteria

- An inline agent starts without a persona file or a new domain directory.
- Selecting `task_list` and `task_view` does not expose task mutation tools.
- Capabilities do not grant executable tools merely by mentioning them.
- Unknown resources, ambiguous providers, and identity collisions fail before
  execution.
- A dynamic caller and target resolve consistently in orchestration, including
  nested spawning within their granted permissions.
- Custom instructions cannot impersonate a built-in privileged agent.
- Resource-domain selection does not bypass internal domain visibility.
- Tool activation cannot expand the agent's host-granted access.
- Existing built-in agents retain their tool exposure and delegation behavior.
- Supported resume, fork, and detached paths restore the same definition
  revision; unsupported paths fail explicitly.
- The effective prompt, tools, and permissions are inspectable before launch.

Implementation should be scoped into plans and tasks before code changes, then
verified with the repository's required test, lint, and typecheck commands.

## Design choices to settle during planning

The proposed direction supports both operator-authored and agent-created
definitions. Planning should settle the concrete creator-grant schema, how the
host passes temporary definitions across Pi extension loading boundaries, and
the persistent location for saved definitions.

Full prompt replacement and resource changes during an active session should
have separate acceptance criteria from initial dynamic agent creation. This
keeps the first implementation concrete while retaining a path to more flexible
composition.
