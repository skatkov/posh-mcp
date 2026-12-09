# POSH vs. GitHits vs. Context7 Benchmarks

Multi-arm benchmarks comparing POSH against GitHits, Context7, and built-in baselines across **Codex CLI** and **Claude Code**.

## Suites

### 1. Isolated Documentation Retrieval (`run.mjs` / `run-claude.mjs` + `cases.yaml`)
Tests 10 version-locked Ruby 4.0 / RubyGems questions (**6 guide/release-note tasks + 4 exact method lookups**) plus `typo-control`, in both **`unprompted`** (natural prompts) and **`prompted`** (explicit tool request) modes.

| Arm | Setup |
| --- | --- |
| `baseline` | Clean home, no doc MCP/skills, web search disabled |
| `baseline-web` | Clean home, no doc MCP/skills, built-in web search enabled |
| `posh` | Local POSH plugin (MCP + `SKILL.md` + `SessionStart`/`PreToolUse` hooks) |
| `githits` | Official `githits init --guidance` (MCP + skills + `AGENTS.md`/`CLAUDE.md`) |
| `context7` | Official `ctx7 setup --mcp` (HTTP MCP + skill + `AGENTS.md`/`.claude/rules/context7.md`) |

```sh
# Codex CLI
node evals/compare/run.mjs --model gpt-6.2-sol --runs 1

# Claude Code (runs sequentially with symlinked credentials to preserve OAuth refresh tokens)
node evals/compare/run-claude.mjs --model opus --judge-model sonnet --runs 1
```

### 2. Realistic Full-Tooling Coding Tasks (`run-realistic.mjs` + `realistic-cases.yaml`)
Tests 5 real multi-file Rails/Ruby upgrade and feature tasks with **all standard harness tooling enabled** (`Read`, `Grep`, `Glob`, `Edit`, `Write`, `Bash`, live web search, host `GEM_PATH`, and real vendored gems linked into `vendor/bundle/ruby/4.0.0/gems/`). Directly compares naked baseline, bare POSH MCP, full POSH plugin, Context7, and GitHits, measuring code pass rate alongside **how the agent actually got its information** (MCP, POSH `PreToolUse` redirects, web search, gem source reads, or memory only).

| Arm | Setup |
| --- | --- |
| `baseline` | Naked harness with all standard built-in tooling, no extra MCPs/plugins |
| `posh-mcp-only` | Standard tooling + bare POSH MCP (`posh mcp`), no plugin/hooks/skill |
| `posh-plugin` | Standard tooling + full POSH plugin (MCP + `SKILL.md` + `SessionStart` + `PreToolUse` hooks) |
| `context7` | Standard tooling + full official Context7 setup |
| `githits` | Standard tooling + full official GitHits setup |

```sh
# Codex CLI
node evals/compare/run-realistic.mjs --harness codex --model gpt-6.2-sol --runs 1

# Claude Code
node evals/compare/run-realistic.mjs --harness claude --model opus --judge-model sonnet --runs 1

# Antigravity CLI (any model from `agy models`)
node evals/compare/run-realistic.mjs --harness agy --model gemini-4-carbon-medium --runs 1
```

## Prerequisites

1. **Harness auth:** Codex (`~/.codex/auth.json` or `OPENAI_API_KEY`) and/or Claude Code (`~/.claude/.credentials.json` or `ANTHROPIC_API_KEY`).
2. **POSH:** activated and synced for the fixture versions (`ruby 4.0.10`, `faraday 2.15.0`, `kamal 2.12.0`, `minitest 6.0.6`, `pagy 43.8.1`, `puma 8.0.2`, `ruby_llm 2.1.1`).
3. **GitHits:** authenticated via `npx -y githits login` or `GITHITS_API_TOKEN`.
4. **Context7:** `CONTEXT7_API_KEY` set in environment (or pass `--allow-unauthenticated-context7`).

Reports and transcripts are written to gitignored directories under `evals/results/`.
