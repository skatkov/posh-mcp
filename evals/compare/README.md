# POSH vs. GitHits vs. Context7 Benchmarks

Unified multi-arm benchmark runner (`evals/compare/run.mjs`) comparing POSH against GitHits, Context7, and built-in baselines across **Codex CLI**, **Claude Code**, and **Antigravity CLI**.

## Suites (`--suite`)

### 1. `isolated` (`cases.yaml`)
10 version-locked Ruby 4.0 / RubyGems questions (**6 guide/release-note tasks + 4 exact method lookups**) plus `typo-control`, run in both **`unprompted`** and **`prompted`** modes. Web search is disabled on MCP and `baseline` arms (enabled on `baseline-web`), and `GEM_HOME`/`GEM_PATH` are isolated.

### 2. `realistic` (`realistic-cases.yaml`)
5 multi-file Rails/Ruby upgrade and feature tasks with **all standard harness tooling enabled** (`Read`, `Grep`, `Glob`, `Edit`, `Write`, `Bash`, live web search, host `GEM_PATH`, and real vendored gems linked into `vendor/bundle/ruby/4.0.0/gems/`). Compares naked `baseline`, `posh-mcp-only` (bare MCP), `posh` (full plugin + hooks), `context7`, and `githits`, tracking code pass rate alongside actual behavior (MCP calls, POSH `PreToolUse` redirects, web searches, gem-source reads, or memory-only edits).

## Arms (`--arms`)

| Arm | Setup |
| --- | --- |
| `baseline` | Clean home, no doc MCP/skills (standard built-in tooling in `realistic`; web disabled in `isolated`) |
| `baseline-web` | Clean home, no doc MCP/skills, built-in web search enabled |
| `posh-mcp-only` | Bare `posh mcp` server without plugin rules, skills, or hooks |
| `posh` *(alias `posh-plugin`)* | Full POSH plugin (MCP + `SKILL.md` + `SessionStart`/`PreToolUse` hooks) |
| `context7` | Official `ctx7 setup --mcp` (HTTP MCP + rules + skill) |
| `githits` | Official `githits init --guidance` (MCP + rules + skills) |

## Usage

```sh
# Isolated doc + method suite
node evals/compare/run.mjs --suite isolated --harness codex --model gpt-6.2-sol
node evals/compare/run.mjs --suite isolated --harness claude --model opus --judge-model sonnet

# Realistic full-tooling coding suite
node evals/compare/run.mjs --suite realistic --harness codex --model gpt-6.2-sol
node evals/compare/run.mjs --suite realistic --harness claude --model opus --judge-model sonnet
node evals/compare/run.mjs --suite realistic --harness agy --model gemini-4-carbon-medium
```

## Prerequisites

1. **Harness auth:** Codex (`~/.codex/auth.json` or `OPENAI_API_KEY`), Claude Code (`~/.claude/.credentials.json` or `ANTHROPIC_API_KEY`), or Antigravity (`agy`).
2. **POSH:** activated and synced for the fixture versions (`ruby 4.0.10`, `faraday 2.15.0`, `kamal 2.12.0`, `minitest 6.0.6`, `pagy 43.8.1`, `puma 8.0.2`, `ruby_llm 2.1.1`).
3. **GitHits:** authenticated via `npx -y githits login` or `GITHITS_API_TOKEN`.
4. **Context7:** `CONTEXT7_API_KEY` set in environment (or pass `--allow-unauthenticated-context7`).

Reports and transcripts are written atomically to gitignored directories under `evals/results/`.
