# POSH plugins + MCP server
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-skatkov-posh-mcp-ccf3fa46/badge.svg)](https://www.tensorblock.co/mcp/servers/github-skatkov-posh-mcp-ccf3fa46)


Agent plugins that give coding agents version-matched Ruby and gem
documentation through [POSH](https://poshtui.com). POSH must be installed and
activated.

- [Installation and agent plugins](https://poshtui.com/docs/installation/#integrations)
- [Activate license](https://poshtui.com/docs/activation/)
- [MCP setup](https://poshtui.com/docs/mcp/)
- [All documentation](https://poshtui.com/docs/)

## Mode commands

| Command | Effect |
| --- | --- |
| `/posh` or `/posh on` | Default. Active in every project, including when the Ruby app sits in a subdirectory |
| `/posh feedback` | Same as `/posh on`, and the agent ends replies that used POSH with a **POSH feedback** section. The feedback stays in the reply; nothing is sent anywhere |
| `/posh off` | Inactive everywhere |

In Codex, use `$posh` in place of `/posh`. An explicit mode choice is saved in
`~/.config/posh/agent-mode` and shared by all agents.

## How the plugins work

The instructions come from [`skills/posh/SKILL.md`](skills/posh/SKILL.md).
OpenCode adds them to the system prompt of every model request. Pi adds them as a
`posh` system-prompt section on `before_agent_start`, and `pi-durable` exposes
them as a dynamic `posh` prompt section. Claude Code and
Codex have no plugin API for the system prompt, so they receive them as hidden
context at session start, after compaction, and when a subagent starts.
Copilot receives them at session start/resume and when supported subagents start.
Its built-in `general-purpose` agent does not emit the subagent-start hook, and
there is no dedicated post-compaction hook. Ordinary prompts receive a short
current-project directive, not another copy of the full ruleset.

Copilot uses its `userPromptTransformed` hook to apply mode changes and supply
the confirmation instructions without replacing the user's original prompt.
Antigravity injects the ruleset at `SessionStart` and handles `/posh` mode
commands on turn start (`invocationNum === 0`) in `PreInvocation`.

### Redirecting gem source reads

Instructions are advisory, and an agent deep in a task tends to read the
installed gem source anyway. In Claude Code, Codex, Antigravity, OpenCode 2, Copilot CLI,
Pi, and `pi-durable` the plugin declines that one
call and says what to run instead: reading a gem's source, or fetching its
documentation over HTTP, is declined once per gem per session when POSH has a
docset for that gem in this project.

The check resolves the Ruby project above the current working directory, stopping
at the Git root, including after entering a worktree. It validates POSH's returned
project against that root, not against an arbitrary subdirectory. It requires a matching locked gem with installed
documentation; private gems with docs are treated the same as public ones.
Redirect instructions pin both search and read to the resolved project, so an MCP
server started in a different project cannot silently select the wrong versions.
Gems with no local docs, git-sourced gems, lookups outside Ruby projects,
and `/posh off` are left alone. A broad search of the gem tree gets one
separate nudge when any locked gem has local docs.

All harnesses run the same JavaScript policy in [`shared/lookup-policy.mjs`](shared/lookup-policy.mjs).
It owns lookup classification, mode and project checks, POSH discovery, redirect
text, and atomic retry markers. The adapters only translate their host contracts:

- Claude Code and Codex use [`hooks/posh-pre-tool-use.mjs`](hooks/posh-pre-tool-use.mjs)
  to turn the shared reason into a `PreToolUse` response. Their shell launcher
  invokes Node only for lookup interception.
- [`opencode/posh.mjs`](opencode/posh.mjs) maps OpenCode's built-in tool inputs,
  resolves the session's current location (or a shell's explicit `workdir`),
  imports the policy directly, and turns its reason into the host SDK's `Tool.Error`.
- [`hooks/posh-copilot-hook.mjs`](hooks/posh-copilot-hook.mjs) maps Copilot's native
  tool inputs and hook responses, uses the payload's current working directory,
  and shares lifecycle guidance and mode changes with OpenCode through
  [`shared/agent-lifecycle.mjs`](shared/agent-lifecycle.mjs). The shell launcher
  only preserves fail-open process behavior; lifecycle responses are serialized once.
  Every transformed prompt refreshes the resolved Ruby project and supersedes
  earlier project paths because Copilot starts plugin MCP servers in the plugin
  directory by default. Without a resolved project, Copilot asks the agent to
  locate the intended Ruby project explicitly instead of reusing an earlier path.
  It emits a native denial for redirects. Its shell launcher exits successfully
  even if Node fails, because Copilot otherwise denies calls on hook crashes.
- [`hooks/posh-antigravity-hook.mjs`](hooks/posh-antigravity-hook.mjs) maps
  Antigravity's camelCase protojson `SessionStart`, `PreInvocation`, and
  `PreToolUse` hook payloads, shares lifecycle guidance and mode switching
  through [`shared/agent-lifecycle.mjs`](shared/agent-lifecycle.mjs), and emits
  strict protojson responses (`injectSteps` or `{ "decision": "deny", "reason": ... }`)
  registered via the root [`hooks.json`](hooks.json) and
  [`.antigravity-plugin/plugin.json`](.antigravity-plugin/plugin.json).
- [`pi/posh.mjs`](pi/posh.mjs) is a Pi package extension (`pi install npm:pi-posh`
  or `pi install git:github.com/skatkov/posh-mcp`). It registers the six `posh_*` tools over the
  local `posh` CLI via [`shared/posh-tools.mjs`](shared/posh-tools.mjs), sets the
  `posh` system prompt section on `before_agent_start`, provides `/posh [on|off|feedback]`,
  and blocks matching `read`, `grep`, `find`, `ls`, and `bash` calls once per gem
  per session in `tool_call`.
- [`pi-durable/posh.mjs`](pi-durable/posh.mjs) exports `poshExtension` (default)
  and `createPoshExtension({ cwd, sessionId })` (`import posh from 'pi-durable-posh'`)
  for `@earendil-works/pi-durable`'s `registry.install(...)`. It provides the same
  local `posh_*` tools, a dynamic `posh` prompt section, and a `ToolTask`
  `beforeTool` redirect hook with no runtime dependency on
  `@earendil-works/pi-durable`.

The policy uses Node's standard library, with no runtime parsing dependencies or
Ruby subprocesses. Claude/Codex interception requires Node 18.3+ on the hook's PATH.
Missing Node, missing or failing POSH, malformed responses, and unwritable
session state all leave normal tool permissions unchanged. A retry of the
same lookup goes through: this is an adoption nudge, not a security boundary
or a ban on implementation-level source inspection. GitHub matching uses
repository names as gem-name hints; it does not cover every repository or
arbitrary shell program.
Shell detection recognizes literal-leading commands (optionally `bundle exec`),
not executable-looking words printed as arguments; compound-command tails are skipped.
Known command options are parsed before classifying operands; search patterns,
scripts, AWK variable values, request bodies and output filenames are not lookup
targets. Unknown option forms are left alone rather than guessing their meaning.
Filesystem detection recognizes Bundler/RubyGems installation layouts and custom
gem homes exported through `GEM_HOME` or `GEM_PATH`; a first-party directory merely
named `gems` is left alone. It does not run `Gem.path`, so arbitrary unexported
RubyGems path overrides are not detected.
Web lookups use the actual URL host and path, not embedded links in a query or fragment.

Claude Code alone supports `POSH_HOOK_DECISION=ask` to request approval instead
of declining the lookup. Codex does not support that response; Codex, Antigravity, Copilot,
OpenCode, Pi, and `pi-durable`
always use a one-time denial followed by an allowed retry. In Codex, review the
new hooks in `/hooks` after updating. Hosted tools such as Codex's web search
do not pass through local tool hooks and are not intercepted.

OpenCode requires the 2.3+ plugin SDK; it supplies the runtime SDK, while the
repository pins a development copy for adapter tests. Claude, Codex, Antigravity, Copilot,
Pi, and `pi-durable` integrations do not need the OpenCode SDK. Claude/Codex lifecycle guidance and mode
commands still work without Node; only their lookup interception is skipped
when it is unavailable. Antigravity and Copilot skip all hooks without Node.

Session markers are scoped by project and gem, and live in the plugin's data
directory (or `$XDG_CACHE_HOME/posh/nudged`, defaulting to
`~/.cache/posh/nudged`). The [live evals](evals/README.md) compare behavior with
and without POSH in Claude Code and Codex.

## Testing

Use Node 22.18+ or Node 24.11+:

```sh
npm ci
npm test
npm run test:mutation
```

Tests use a fake POSH executable and temporary projects, not your license or synced
documentation. Mutation testing requires a 100% score; its HTML report is
`reports/mutation/index.html`. Runs are incremental: add `-- --force` after
changing dependencies, configuration, fixtures, or shared test helpers.

## Releasing

One command bumps every host manifest, writes the changelog entry, tags, and
pushes. The tag is what publishes: `.github/workflows/publish.yml` runs the
tests, publishes [`opencode-posh`](https://www.npmjs.com/package/opencode-posh),
[`pi-posh`](https://www.npmjs.com/package/pi-posh), and
[`pi-durable-posh`](https://www.npmjs.com/package/pi-durable-posh)
to npm through trusted publishing (OIDC, no token in the repository), and opens
the GitHub release from the new changelog entry.

```sh
npm version patch   # or minor, major, or an exact 1.4.0
```

`preversion` runs the tests, `version` mirrors the new number into the Antigravity, Claude,
Codex, Copilot, Cursor, and Gemini manifests and prepends the commits since the last
release to [CHANGELOG.md](CHANGELOG.md), and `postversion` pushes the commit and
its tag. There is no separate confirmation step, so run it only when the release
should go out. npm's first publish of a package cannot use OIDC: publish each
package once from a workstation (staging `pi-posh` and `pi-durable-posh` with
`node scripts/stage-packages.mjs <dir>`), then configure the trusted publisher
on npm with repository `skatkov/posh-mcp` and workflow file `publish.yml`.

## Privacy policy

See [POSH's privacy policy](https://poshtui.com/privacy-policy).

## License and support

This repository's integration code and documentation are MIT licensed; see
[LICENSE](LICENSE). POSH itself is proprietary software: see
[LICENSE-POSH](LICENSE-POSH) and the
[Terms of Service](https://poshtui.com/terms-of-service). The MIT licence covers
this repository only. It grants no rights to POSH or its binaries, and no rights
to the POSH name or logo.

Copyright © 2026 KROONI B.V.

Support: [poshtui.com/contact](https://poshtui.com/contact)
