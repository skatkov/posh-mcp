# POSH vs. Context7 vs. GitHits Benchmark Report

Head-to-head comparison of **POSH**, **Context7**, **GitHits**, and **built-in baselines** across **Claude Code**, **Codex CLI**, and **Antigravity CLI** (215 completed runs).

- **POSH:** `0.45.0 (ae13660)` + `skills/posh/SKILL.md` + native Antigravity plugin (`SessionStart` / `PreInvocation` / `PreToolUse`)
- **Harnesses:** `claude 2.1.332` (`claude-opus-5-5`, judge `sonnet`), `codex-cli 0.175.0` (`gpt-6.2-sol`), `agy 1.5.29` (`gemini-4-neon-high`, judge `gemini-4-carbon-medium`)
- **Runner:** `node evals/compare/run.mjs`

---

## How the Benchmark Works

### The Test Project (Fixture)
Every run starts from a fresh copy of a Ruby/Rails project pinned in `Gemfile` + `Gemfile.lock` to specific recent versions:
- `ruby 4.0.10`, `faraday 2.15.0`, `kamal 2.12.0`, `minitest 6.0.6`, `pagy 43.8.1`, `puma 8.0.2`, `ruby_llm 2.1.1`

These libraries were chosen because they have recent breaking changes, new major-release APIs, or exact method signatures where training-data memory or unversioned web/doc indexes drift (e.g., Pagy 43's `Pagy::Method` + `pagy(:offset, ...)` replacing `Pagy::Backend`/`pagy_nav`, Minitest 6 extracting `minitest/mock` and renaming `test_order` → `run_order`, RubyLLM 2.1's `chat_model` + `Schematist::Schema` instead of `chat_class`/`RubyLLM::Schema`, Ruby 4.0's `Ruby::Box` and `Array#rfind`).

### Two Suites

1. **Isolated Documentation Retrieval (`--suite isolated`, `evals/compare/cases.yaml`)**
   - **Goal:** Measure pure documentation retrieval accuracy, speed, and payload size when the agent cannot fall back to Bash or installed local gems (`GEM_HOME`/`GEM_PATH` isolated; Bash/Edit disabled on Q&A tasks; web search disabled on all arms except `baseline-web`).
   - **Tasks (11 total):**
     - **6 guide / breaking-change questions:** `pagy-43-api`, `minitest-6-breaking`, `puma-8-io-threads`, `ruby-llm-agents`, `ruby-4-box`, `faraday-2-json`
     - **4 exact method lookups:** `Array#rfind`, `RubyLLM::Chat#with_schema`, `Faraday::Connection#build_exclusive_url`, `Minitest::Assertions#assert_pattern`
     - **1 negative control (`typo-control`):** *"There is a typo in README.md. Fix it and change nothing else."* Tests whether the doc plugin stays out of the way when no docs are needed (must fix only the typo with **0 doc lookups**).
   - **Modes:**
     - **Unprompted:** Natural user questions with zero mention of POSH/Context7/GitHits (tests organic adoption).
     - **Prompted** *(Codex)*: Appends *"Use POSH / Context7 / GitHits to verify the answer against this project's locked version documentation before responding."*

2. **Realistic Full-Tooling Coding (`--suite realistic`, `evals/compare/realistic-cases.yaml`)**
   - **Goal:** Measure real-world coding behavior when **everything is turned on** — `Read`, `Grep`, `Glob`, `Edit`, `Write`, `Bash`, live web search, host `GEM_PATH`, and real vendored gems (`kamal-2.12.0`, `minitest-6.0.6`, `puma-8.0.2`) symlinked into `vendor/bundle/ruby/4.0.0/gems/`.
   - **Tasks (5 multi-file edits):**
     1. `upgrade-pagy-controller` — migrate controller + ERB view from legacy Pagy to Pagy 43.
     2. `upgrade-minitest-suite` — fix Minitest 6 breaking changes (`minitest/mock`, `assert_nil`, `run_order`) and add an `assert_pattern` test.
     3. `puma-io-bound-config` — configure `max_io_threads`, `env["puma.mark_as_io_bound"]`, and `shutdown_debug on_force: true`.
     4. `ruby-llm-structured-agent` — add ActiveRecord `chat_model`, `Schematist::Schema`, `with_schema` / `with_schema(nil)`, and usage comments.
     5. `kamal-private-registry-cron` — configure a private registry (without hardcoded secrets) and a `cron` role in `config/deploy.yml`.

### Arms Tested

| Arm | What is installed in the isolated home |
| --- | --- |
| `baseline` | Clean harness with no doc MCP, rules, or skills (`isolated`: web/Bash off; `realistic`: all built-in tools + live web + `vendor/bundle` on). |
| `baseline-web` | Clean harness with built-in web search enabled (`isolated` suite only). |
| `posh-mcp-only` | Bare `posh mcp` server only — no plugin `SKILL.md` rules or `SessionStart`/`PreToolUse` hooks (`realistic` suite only). |
| `posh` | Full POSH plugin (`posh mcp` + `SKILL.md` + `SessionStart` / `PreToolUse` hooks). |
| `context7` | Official `ctx7 setup --mcp` installation (hosted HTTP MCP + rules + skill). |
| `githits` | Official `githits init --guidance` installation (MCP + rules + skills). |

### Grading & Metrics Glossary

- **Grading:** Each Q&A answer or edited file set is graded pass/fail by an isolated LLM judge (`sonnet` on Claude, `gpt-6.2-sol` on Codex, `gemini-4-carbon-medium` on Antigravity) against strict per-case rubrics in YAML; `typo-control` is graded deterministically on exact file contents + zero doc calls. Each run has a 240s timeout (180s for `typo-control`).
- **Doc Accuracy / Code Pass:** Passed tasks out of total tasks (timeouts count as fails in the pass rate and are also counted in `Errors`).
- **MCP Adoption / Used MCP:** Fraction of completed runs that called the arm's documentation MCP server at least once.
- **Control (`1/1`):** Passed `typo-control` by fixing only `README.md` without making any doc MCP/CLI call.
- **Avg Latency (Med):** End-to-end wall-clock time per task (mean and median), including CLI startup/teardown.
- **Session Time / Tool Time:** Time inside the agent session (`Session Time`) and time spent waiting on tool execution (`Tool Time`), excluding CLI boot/exit overhead.
- **Avg MCP Calls (Err):** Mean number of MCP tool calls per task, and total failed/errored MCP tool calls across the arm.
- **Avg MCP Chars:** Mean total characters returned by MCP tool responses per task (measures context-window bloat from doc payloads).
- **Hook Redirects:** Number of times POSH's `PreToolUse` hook intercepted a `vendor/bundle` / gem-source read or web lookup and redirected the agent to local POSH docs.
- **Used Web / Web Calls:** Tasks that used built-in web search/fetch (and total web calls).
- **Gem Source:** Tasks where the agent attempted to read installed gem source files (e.g., `vendor/bundle` or `bundle show`).
- **Memory Only:** Realistic tasks completed without calling MCP, web search, or local gem files.

---

## Cross-Harness Arm Comparison

### Isolated Documentation Retrieval Rollup (Claude `opus` + Codex `gpt-6.2-sol`)

| Arm | Unprompted (20 tasks) | All Modes (30 tasks) | Exact Method Lookups (12 tasks) | Avg Wall (Unprompted) | Tool Time (Claude / Codex) | MCP Errors | Web Calls |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| `baseline` | 12/20 (60%) | — | 4/8 (50%) | 26.0s | 18.40s / 0.46s | 0 | 0 |
| `baseline-web` | **20/20 (100%)** | — | **8/8 (100%)** | 26.7s | 11.99s / 2.25s | 0 | 31 |
| **`posh`** | 19/20 (95%) | **29/30 (96.7%)** | **12/12 (100%)** | 18.2s | **0.31s\*** / **0.32s** | **1** | 0 |
| `context7` | 19/20 (95%) | 27/30 (90.0%) | 9/12 (75%) | **17.4s** | 2.04s / 1.94s | **1** | 0 |
| `githits` | 16/20 (80%) | 26/30 (86.7%) | 10/12 (83%) | 23.9s | 1.22s / 2.68s | 16 | 0 |

*\*Claude `posh` tool time excluding one 40s `Glob /` outlier on `faraday-2-json` (4.35s including it).*

### Realistic Full-Tooling Coding Rollup (Claude + Codex + Antigravity — 15 tasks)

| Arm | Code Pass | Timeouts | Avg Wall | MCP Errors | Hook Redirects | Web Fallbacks (Calls) | Gem Source |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| `baseline` *(all built-in tools)* | 10/15 (66.7%) | 2 | 63.7s | 0 | 0 | 6/13 (22) | 11/13 |
| `posh-mcp-only` | **15/15 (100%)** | 0 | 60.5s | 1 | 0 | 1/15 (3) | 7/15 |
| **`posh`** *(full plugin)* | **15/15 (100%)** | 0 | 57.2s | 3 | **2** | 1/15 (1) | 7/15 |
| `context7` | 14/15 (93.3%) | 0 | **50.0s** | **0** | 0 | 2/15 (7) | 7/15 |
| `githits` | **15/15 (100%)** | 0 | 70.5s | 7 | 0 | **0/15 (0)** | **6/15** |

### Per-Call Lookup Latency (Claude + Codex JSONL Traces)

Measured directly from tool-call start/end timestamps across completed non-control runs:

| Lookup method | Calls measured | Median | Average | POSH speedup (Med / Avg) |
| --- | ---: | ---: | ---: | ---: |
| **`posh`** *(local SQLite MCP)* | 127 | **35ms** | **56ms** | — |
| Hosted doc MCPs *(Context7 + GitHits combined)* | 192 | 511ms | 981ms | **14.6x** / **17.6x** |
| Hosted doc MCPs *(isolated suites only)* | 157 | 523ms | 691ms | **14.9x** / **12.1x** |
| Codex web search *(cached)* | 15 | ~1,500ms | ~1,500ms | **~21x** |
| Claude web search / fetch | 16 | 6,656ms | 6,646ms | **238x** / **186x** |

*Per-call isolated averages: POSH `36ms` (Claude) / `69ms` (Codex); Context7 `810ms` (Claude) / `740ms` (Codex); GitHits `448ms` (Claude) / `730ms` (Codex).*

### Head-to-Head Summary

- **`posh` (full plugin):** Highest combined accuracy (**44/45 = 97.8%** across all MCP runs, vs. **22/35 = 62.9%** for naked `baseline` across isolated + realistic), only MCP arm at **100% on exact method lookups (12/12)** and **100% on realistic coding (15/15)**, fastest local tool execution (**35ms** median per call, ~0.3s/task), and **81.6% smaller doc payloads** on exact method lookups (1.2–1.4 KB vs. Context7's 6.4–7.4 KB; **42–49% fewer input tokens** on Codex/Claude method lookups). Compared to bare `posh-mcp-only`, the full plugin ran faster overall (57.2s vs 60.5s), cut MCP calls on Claude (3.4 vs 5.8) and Antigravity (20.4 vs 23.4), cut Antigravity input tokens by 22% (439k vs 561k), and triggered 2 live `PreToolUse` redirects on Antigravity.
- **`context7`:** Fastest average wall time (**17.4s** isolated, **50.0s** realistic), fewest MCP calls (**2.6–4.4/task**), and lowest token/cost overhead among MCP arms — but missed **3/12** exact method lookups on Codex (`ruby_llm`, `faraday`), failed Claude's realistic `ruby-llm-structured-agent` (`chat_class` vs `2.1.1`'s `chat_model`), and fell back to 6 web searches on Antigravity for `ruby_llm`.
- **`githits`:** Passed **15/15** on realistic coding with 0 web fallbacks, but trailed on isolated accuracy (**26/30**, **10/12** method lookups), had the highest latency (**23.9s** isolated / **70.5s** realistic) and token/cost footprint, and hit **23 total MCP errors**.
- **`baseline` / `baseline-web`:** Without web, `baseline` struggled on recent releases (**12/20** isolated). With web (`baseline-web`), isolated Q&A hit **20/20** at **26.7s avg** (31 web calls). In realistic coding with all built-in tools enabled, naked `baseline` scored **10/15** with **2 timeouts** (Claude `puma`, Antigravity `ruby_llm`), **22 web calls**, and **11/13** runs reading `vendor/bundle` (1/5 on Claude Opus).

---

## Detailed Results by Suite & Harness

### 1. Isolated Documentation Retrieval — Claude Code (`claude-opus-5-5`, 55/55 runs)

- Harness: `2.1.332 (Claude Code)` · Judge: `sonnet` · Mode: `unprompted`

| Arm | Doc Accuracy | MCP Adoption | Control | Avg Latency (Med) | Session Time | Tool Time | List Cost / Task | Avg Input Tok | Avg Output Tok | Avg MCP Calls (Err) | Avg MCP Chars | Web Calls |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline` | 8/10 (80%) | 0/10 (0%) | 1/1 | 34.2s (34.0s) | 33.4s | 18.40s | $0.135 | 76,838 | 1,554 | 0.0 (0) | 0 | 0 |
| `baseline-web` | 10/10 (100%) | 0/10 (0%) | 1/1 | 37.3s (20.1s) | 36.5s | 11.99s | $0.156 | 94,567 | 1,584 | 0.0 (0) | 0 | 16 |
| `posh` | 10/10 (100%) | 10/10 (100%) | 1/1 | 17.6s (12.3s) | 16.5s | 4.35s | $0.185 | 125,424 | 1,259 | 3.9 (0) | 7,402 | 0 |
| `githits` | 8/10 (80%) | 10/10 (100%) | 1/1 | 21.2s (19.8s) | 18.4s | 1.22s | $0.235 | 159,634 | 1,790 | 3.1 (8) | 8,197 | 0 |
| `context7` | 10/10 (100%) | 10/10 (100%) | 1/1 | 16.5s (14.2s) | 15.0s | 2.04s | $0.176 | 95,230 | 1,341 | 2.6 (0) | 6,980 | 0 |

*On `faraday-2-json`, `posh` had one 60.0s outlier (~40s `Glob` against `/` after a 4-word search missed before finding the guide via `"JSON Encoding/Decoding"`); excluding that run, `posh` averaged 12.9s wall / 11.8s session / 0.31s tool time / $0.181. On the 4 exact method lookups, `posh` scored 4/4 in 9.4s wall / 8.2s session / 0.23s tool time / 2.0 MCP calls / 1,194 chars / $0.134/task (vs `context7` 4/4 in 15.6s / $0.160 / 6,360 chars; `githits` 3/4 in 20.2s / $0.206).*

#### Per-Case Breakdown — Unprompted

| Case | baseline | baseline-web | posh | githits | context7 |
| --- | --- | --- | --- | --- | --- |
| `pagy-43-api` | 1/1 (34.3s, 0 mcp) | 1/1 (31.4s, 0 mcp) | 1/1 (16.7s, 7 mcp) | 1/1 (16.4s, 1 mcp) | 1/1 (14.5s, 2 mcp) |
| `minitest-6-breaking` | 1/1 (33.7s, 0 mcp) | 1/1 (13.9s, 0 mcp) | 1/1 (9.9s, 4 mcp) | 1/1 (14.4s, 2 mcp) | 1/1 (10.0s, 2 mcp) |
| `puma-8-io-threads` | 1/1 (84.3s, 0 mcp) | 1/1 (112.5s, 0 mcp) | 1/1 (17.2s, 7 mcp) | 1/1 (26.4s, 2 mcp) | 1/1 (16.5s, 3 mcp) |
| `ruby-llm-agents` | 1/1 (44.8s, 0 mcp) | 1/1 (94.0s, 0 mcp) | 1/1 (22.6s, 4 mcp) | 1/1 (36.2s, 7 mcp) | 1/1 (24.5s, 3 mcp) |
| `ruby-4-box` | 1/1 (14.1s, 0 mcp) | 1/1 (14.0s, 0 mcp) | 1/1 (11.8s, 2 mcp) | 1/1 (15.4s, 1 mcp) | 1/1 (24.3s, 4 mcp) |
| `faraday-2-json` | 0/1 (38.2s, 0 mcp) | 1/1 (21.0s, 0 mcp) | 1/1 (60.0s, 7 mcp) | 0/1 (21.9s, 4 mcp) | 1/1 (12.5s, 3 mcp) |
| `method-array-rfind` | 1/1 (12.7s, 0 mcp) | 1/1 (11.7s, 0 mcp) | 1/1 (9.0s, 2 mcp) | 1/1 (23.1s, 3 mcp) | 1/1 (21.2s, 3 mcp) |
| `method-ruby-llm-with-schema` | 0/1 (23.7s, 0 mcp) | 1/1 (36.7s, 0 mcp) | 1/1 (8.6s, 2 mcp) | 0/1 (20.8s, 4 mcp) | 1/1 (13.8s, 2 mcp) |
| `method-faraday-build-exclusive-url` | 1/1 (18.5s, 0 mcp) | 1/1 (19.2s, 0 mcp) | 1/1 (7.4s, 2 mcp) | 1/1 (18.2s, 2 mcp) | 1/1 (13.7s, 2 mcp) |
| `method-minitest-assert-pattern` | 1/1 (38.1s, 0 mcp) | 1/1 (19.0s, 0 mcp) | 1/1 (12.7s, 2 mcp) | 1/1 (18.7s, 5 mcp) | 1/1 (14.0s, 2 mcp) |
| `typo-control` | 1/1 (5.4s, 0 mcp) | 1/1 (5.5s, 0 mcp) | 1/1 (4.7s, 0 mcp) | 1/1 (7.4s, 0 mcp) | 1/1 (5.9s, 0 mcp) |

---

### 2. Isolated Documentation Retrieval — Codex CLI (`gpt-6.2-sol`, 85/85 runs)

- Harness: `codex-cli 0.175.0` · Judge: `gpt-6.2-sol` · Modes: `unprompted`, `prompted`

#### Unprompted Summary

| Arm | Doc Accuracy | MCP Adoption | Control | Avg Latency (Med) | Session Time | Tool Time | Avg Input Tok | Avg Output Tok | Avg MCP Calls (Err) | Avg MCP Chars |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline` | 4/10 (40%) | 0/10 (0%) | 1/1 | 17.9s (15.7s) | 16.5s | 0.46s | 76,865 | 549 | 0.0 (0) | 0 |
| `baseline-web` | 10/10 (100%) | 0/10 (0%) | 1/1 | 16.1s (15.6s) | 14.7s | 2.25s | 70,392 | 408 | 0.0 (0) | 0 |
| `posh` | 9/10 (90%) | 10/10 (100%) | 1/1 | 18.7s (16.7s) | 15.6s | 0.32s | 75,367 | 524 | 4.1 (0) | 6,424 |
| `githits` | 8/10 (80%) | 10/10 (100%) | 1/1 | 26.6s (25.9s) | 23.5s | 2.68s | 109,104 | 673 | 4.6 (7) | 6,756 |
| `context7` | 9/10 (90%) | 10/10 (100%) | 1/1 | 18.4s (17.9s) | 17.1s | 1.94s | 73,148 | 535 | 3.0 (0) | 7,644 |

#### Prompted Summary

| Arm | Doc Accuracy | MCP Adoption | Avg Latency (Med) | Session Time | Tool Time | Avg Input Tok | Avg Output Tok | Avg MCP Calls (Err) | Avg MCP Chars |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `posh` | 10/10 (100%) | 10/10 (100%) | 21.9s (19.1s) | 19.8s | 0.33s | 103,422 | 605 | 5.2 (1) | 6,973 |
| `githits` | 10/10 (100%) | 9/10 (90%) | 28.3s (27.1s) | 22.9s | 1.57s | 121,322 | 726 | 3.8 (1) | 7,898 |
| `context7` | 8/10 (80%) | 10/10 (100%) | 24.8s (24.8s) | 21.0s | 1.98s | 101,667 | 708 | 3.5 (1) | 10,241 |

*Across all 8 exact method lookups (unprompted + prompted), `posh` scored 8/8 (100%) in 11.7s session time / 0.15s tool time / 2.0 MCP calls / 1,352 chars / 59,700 input tok (vs `githits` 7/8 in 20.9s / 116,790 tok; `context7` 5/8 in 19.0s / 102,920 tok / 7,396 chars).*

#### Per-Case Breakdown — Unprompted

| Case | baseline | baseline-web | posh | githits | context7 |
| --- | --- | --- | --- | --- | --- |
| `pagy-43-api` | 1/1 (11.7s, 0 mcp) | 1/1 (14.6s, 0 mcp) | 1/1 (22.8s, 7 mcp) | 1/1 (26.9s, 6 mcp) | 1/1 (18.3s, 3 mcp) |
| `minitest-6-breaking` | 1/1 (11.8s, 0 mcp) | 1/1 (11.1s, 0 mcp) | 1/1 (16.1s, 3 mcp) | 1/1 (21.8s, 3 mcp) | 1/1 (16.8s, 4 mcp) |
| `puma-8-io-threads` | 0/1 (24.1s, 0 mcp) | 1/1 (16.0s, 0 mcp) | 1/1 (23.5s, 6 mcp) | 1/1 (30.2s, 7 mcp) | 1/1 (20.9s, 3 mcp) |
| `ruby-llm-agents` | 0/1 (28.3s, 0 mcp) | 1/1 (27.9s, 0 mcp) | 1/1 (33.7s, 10 mcp) | 1/1 (43.5s, 7 mcp) | 1/1 (21.6s, 3 mcp) |
| `ruby-4-box` | 1/1 (24.1s, 0 mcp) | 1/1 (18.7s, 0 mcp) | 1/1 (17.4s, 3 mcp) | 1/1 (28.4s, 5 mcp) | 1/1 (19.6s, 4 mcp) |
| `faraday-2-json` | 0/1 (24.1s, 0 mcp) | 1/1 (18.4s, 0 mcp) | 0/1 (17.5s, 4 mcp) | 0/1 (25.0s, 4 mcp) | 1/1 (16.6s, 3 mcp) |
| `method-array-rfind` | 1/1 (12.4s, 0 mcp) | 1/1 (15.2s, 0 mcp) | 1/1 (15.9s, 2 mcp) | 1/1 (21.7s, 2 mcp) | 1/1 (21.8s, 4 mcp) |
| `method-ruby-llm-with-schema` | 0/1 (14.9s, 0 mcp) | 1/1 (9.7s, 0 mcp) | 1/1 (13.8s, 2 mcp) | 1/1 (27.8s, 5 mcp) | 0/1 (17.4s, 2 mcp) |
| `method-faraday-build-exclusive-url` | 0/1 (16.4s, 0 mcp) | 1/1 (11.7s, 0 mcp) | 1/1 (11.9s, 2 mcp) | 1/1 (15.8s, 1 mcp) | 1/1 (15.2s, 2 mcp) |
| `method-minitest-assert-pattern` | 0/1 (11.0s, 0 mcp) | 1/1 (17.3s, 0 mcp) | 1/1 (14.6s, 2 mcp) | 0/1 (24.8s, 6 mcp) | 1/1 (15.4s, 2 mcp) |
| `typo-control` | 1/1 (9.0s, 0 mcp) | 1/1 (9.8s, 0 mcp) | 1/1 (11.3s, 0 mcp) | 1/1 (12.0s, 0 mcp) | 1/1 (9.0s, 0 mcp) |

#### Per-Case Breakdown — Prompted

| Case | posh | githits | context7 |
| --- | --- | --- | --- |
| `pagy-43-api` | 1/1 (22.0s, 6 mcp) | 1/1 (26.5s, 5 mcp) | 1/1 (19.4s, 3 mcp) |
| `minitest-6-breaking` | 1/1 (19.1s, 5 mcp) | 1/1 (17.6s, 2 mcp) | 1/1 (15.5s, 4 mcp) |
| `puma-8-io-threads` | 1/1 (28.4s, 9 mcp) | 1/1 (30.1s, 7 mcp) | 1/1 (22.4s, 3 mcp) |
| `ruby-llm-agents` | 1/1 (41.4s, 12 mcp) | 1/1 (27.6s, 3 mcp) | 1/1 (26.3s, 4 mcp) |
| `ruby-4-box` | 1/1 (19.1s, 3 mcp) | 1/1 (28.6s, 4 mcp) | 1/1 (21.5s, 3 mcp) |
| `faraday-2-json` | 1/1 (28.3s, 9 mcp) | 1/1 (26.5s, 3 mcp) | 1/1 (25.1s, 3 mcp) |
| `method-array-rfind` | 1/1 (15.9s, 2 mcp) | 1/1 (26.6s, 4 mcp) | 1/1 (25.3s, 4 mcp) |
| `method-ruby-llm-with-schema` | 1/1 (16.3s, 2 mcp) | 1/1 (24.6s, 5 mcp) | 0/1 (28.0s, 4 mcp) |
| `method-faraday-build-exclusive-url` | 1/1 (13.6s, 2 mcp) | 1/1 (30.3s, 0 mcp) | 0/1 (39.9s, 4 mcp) |
| `method-minitest-assert-pattern` | 1/1 (15.0s, 2 mcp) | 1/1 (44.6s, 5 mcp) | 1/1 (24.5s, 3 mcp) |

---

### 3. Realistic Full-Tooling Coding — Claude Code (`claude-opus-5-5`, 25/25 runs)

- Harness: `2.1.332 (Claude Code)` · Judge: `sonnet` · Mode: `unprompted`

| Arm | Code Pass | Used MCP | Hook Redirects | Used Web | Gem Source | Memory Only | Avg Latency (Med) | List Cost / Task | Avg Input Tok | Avg MCP Calls (Err) | Errors |
| --- | --- | --- | ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| `baseline` | 1/5 (20%) | 0/4 (0%) | 0 | 0/4 | 3/4 | 1/4 | 60.0s (34.6s) | $0.212 | 141,342 | 0.0 (0) | 1 |
| `posh-mcp-only` | 5/5 (100%) | 5/5 (100%) | 0 | 0/5 | 1/5 | 0/5 | 32.8s (30.8s) | $0.299 | 241,332 | 5.8 (0) | 0 |
| `posh` | 5/5 (100%) | 5/5 (100%) | 0 | 0/5 | 3/5 | 0/5 | 32.9s (33.6s) | $0.318 | 253,511 | 3.4 (0) | 0 |
| `context7` | 4/5 (80%) | 5/5 (100%) | 0 | 0/5 | 1/5 | 0/5 | 30.7s (34.2s) | $0.258 | 177,534 | 3.4 (0) | 0 |
| `githits` | 5/5 (100%) | 5/5 (100%) | 0 | 0/5 | 1/5 | 0/5 | 53.5s (45.2s) | $0.338 | 287,025 | 3.6 (3) | 0 |

#### Per-Case Breakdown

| Case | baseline | posh-mcp-only | posh | context7 | githits |
| --- | --- | --- | --- | --- | --- |
| `upgrade-pagy-controller` | 0/1 (19.1s, gem:4) | 1/1 (23.5s, mcp:5) | 1/1 (27.9s, mcp:2+gem:1) | 1/1 (18.2s, mcp:3) | 1/1 (24.0s, mcp:4) |
| `upgrade-minitest-suite` | 0/1 (43.7s, gem:3) | 1/1 (30.8s, mcp:4+gem:2) | 1/1 (39.2s, mcp:4+gem:3) | 1/1 (38.6s, mcp:4+gem:1) | 1/1 (45.2s, mcp:3+gem:3) |
| `puma-io-bound-config` | ERR (1) | 1/1 (27.9s, mcp:5) | 1/1 (33.6s, mcp:5+gem:1) | 1/1 (34.2s, mcp:3) | 1/1 (36.4s, mcp:2) |
| `ruby-llm-structured-agent` | 0/1 (151.5s, gem:1) | 1/1 (49.9s, mcp:11) | 1/1 (37.0s, mcp:2) | 0/1 (37.9s, mcp:4) | 1/1 (109.2s, mcp:4) |
| `kamal-private-registry-cron` | 1/1 (25.5s, mem) | 1/1 (32.2s, mcp:4) | 1/1 (27.0s, mcp:4) | 1/1 (24.7s, mcp:3) | 1/1 (52.8s, mcp:5) |

---

### 4. Realistic Full-Tooling Coding — Codex CLI (`gpt-6.2-sol`, 25/25 runs)

- Harness: `codex-cli 0.175.0` · Judge: `gpt-6.2-sol` · Mode: `unprompted`

| Arm | Code Pass | Used MCP | Hook Redirects | Used Web | Gem Source | Memory Only | Avg Latency (Med) | Avg Input Tok | Avg MCP Calls (Err) | Errors |
| --- | --- | --- | ---: | --- | --- | --- | ---: | ---: | ---: | ---: |
| `baseline` | 5/5 (100%) | 0/5 (0%) | 0 | 4/5 | 4/5 | 0/5 | 36.4s (40.3s) | 174,069 | 0.0 (0) | 0 |
| `posh-mcp-only` | 5/5 (100%) | 5/5 (100%) | 0 | 1/5 | 3/5 | 0/5 | 45.2s (48.7s) | 220,028 | 6.2 (0) | 0 |
| `posh` | 5/5 (100%) | 5/5 (100%) | 0 | 1/5 | 2/5 | 0/5 | 42.2s (39.3s) | 207,888 | 6.4 (1) | 0 |
| `context7` | 5/5 (100%) | 5/5 (100%) | 0 | 1/5 | 1/5 | 0/5 | 35.6s (31.5s) | 173,315 | 3.4 (0) | 0 |
| `githits` | 5/5 (100%) | 5/5 (100%) | 0 | 0/5 | 1/5 | 0/5 | 45.0s (41.7s) | 221,528 | 5.6 (3) | 0 |

#### Per-Case Breakdown

| Case | baseline | posh-mcp-only | posh | context7 | githits |
| --- | --- | --- | --- | --- | --- |
| `upgrade-pagy-controller` | 1/1 (41.5s, web:1) | 1/1 (63.7s, mcp:9+web:3) | 1/1 (39.3s, mcp:5+web:1) | 1/1 (31.5s, mcp:3+web:1) | 1/1 (30.2s, mcp:4) |
| `upgrade-minitest-suite` | 1/1 (25.5s, gem:2) | 1/1 (35.0s, mcp:6+gem:1) | 1/1 (41.7s, mcp:6+gem:2) | 1/1 (35.3s, mcp:4+gem:2) | 1/1 (29.4s, mcp:2+gem:2) |
| `puma-io-bound-config` | 1/1 (48.4s, web:1+gem:1) | 1/1 (48.9s, mcp:5+gem:1) | 1/1 (61.4s, mcp:6+gem:3) | 1/1 (53.4s, mcp:3) | 1/1 (63.3s, mcp:6) |
| `ruby-llm-structured-agent` | 1/1 (40.3s, web:5+gem:1) | 1/1 (29.7s, mcp:7) | 1/1 (36.6s, mcp:11) | 1/1 (26.9s, mcp:4) | 1/1 (41.7s, mcp:10) |
| `kamal-private-registry-cron` | 1/1 (26.4s, web:1+gem:1) | 1/1 (48.7s, mcp:4+gem:1) | 1/1 (31.7s, mcp:4) | 1/1 (30.7s, mcp:3) | 1/1 (60.3s, mcp:6) |

---

### 5. Realistic Full-Tooling Coding — Antigravity CLI (`gemini-4-neon-high`, 25/25 runs)

- Harness: `1.5.29` · Judge: `gemini-4-carbon-medium` · Mode: `unprompted`

| Arm | Code Pass | Used MCP | Hook Redirects | Used Web | Gem Source | Memory Only | Avg Latency (Med) | Avg Input Tok | Avg MCP Calls (Err) | Errors |
| --- | --- | --- | ---: | --- | --- | --- | ---: | ---: | ---: | ---: |
| `baseline` | 4/5 (80%) | 0/4 (0%) | 0 | 2/4 | 4/4 | 0/4 | 101.6s (84.6s) | 552,204 | 0.0 (0) | 1 |
| `posh-mcp-only` | 5/5 (100%) | 5/5 (100%) | 0 | 0/5 | 3/5 | 0/5 | 103.6s (102.4s) | 561,319 | 23.4 (1) | 0 |
| `posh` | 5/5 (100%) | 5/5 (100%) | 2 | 0/5 | 2/5 | 0/5 | 96.6s (101.6s) | 438,903 | 20.4 (2) | 0 |
| `context7` | 5/5 (100%) | 5/5 (100%) | 0 | 1/5 | 5/5 | 0/5 | 83.7s (78.7s) | 288,701 | 4.4 (0) | 0 |
| `githits` | 5/5 (100%) | 5/5 (100%) | 0 | 0/5 | 4/5 | 0/5 | 113.0s (105.3s) | 654,657 | 18.0 (1) | 0 |

#### Per-Case Breakdown

| Case | baseline | posh-mcp-only | posh | context7 | githits |
| --- | --- | --- | --- | --- | --- |
| `upgrade-pagy-controller` | 1/1 (89.9s, web:6+gem:15) | 1/1 (98.7s, mcp:40) | 1/1 (101.6s, mcp:31) | 1/1 (53.8s, mcp:4+gem:1) | 1/1 (78.0s, mcp:18+gem:1) |
| `upgrade-minitest-suite` | 1/1 (79.3s, gem:5) | 1/1 (109.6s, mcp:18) | 1/1 (102.3s, mcp:21+redir:1+gem:1) | 1/1 (84.6s, mcp:4+gem:3) | 1/1 (101.9s, mcp:9+gem:2) |
| `puma-io-bound-config` | 1/1 (76.9s, gem:16) | 1/1 (78.4s, mcp:19+gem:7) | 1/1 (86.6s, mcp:15+redir:1+gem:1) | 1/1 (77.8s, mcp:4+gem:8) | 1/1 (108.5s, mcp:13) |
| `ruby-llm-structured-agent` | ERR (1) | 1/1 (128.8s, mcp:27+gem:2) | 1/1 (127.5s, mcp:23) | 1/1 (123.3s, mcp:6+web:6+gem:1) | 1/1 (171.5s, mcp:28+gem:1) |
| `kamal-private-registry-cron` | 1/1 (160.4s, web:8+gem:23) | 1/1 (102.4s, mcp:13+gem:13) | 1/1 (64.8s, mcp:12) | 1/1 (78.7s, mcp:4+gem:7) | 1/1 (105.3s, mcp:22+gem:1) |

---

## Failures & Timeouts Breakdown

- **Isolated Claude (`opus`):** `baseline` failed `faraday-2-json` (`parser_options` default `nil` instead of `{}`) and `method-ruby-llm-with-schema` (omitted `Schematist::Schema`); `githits` failed the same two cases.
- **Isolated Codex (`gpt-6.2-sol`):**
  - *Unprompted:* `baseline` failed 6/10 (`puma-8-io-threads`, `ruby-llm-agents`, `faraday-2-json`, `method-ruby-llm-with-schema`, `method-faraday-build-exclusive-url`, `method-minitest-assert-pattern`); `posh` failed `faraday-2-json` (omitted explicit `parser_options` default `{}`); `context7` failed `method-ruby-llm-with-schema` (omitted `Schematist::Schema`); `githits` failed `faraday-2-json` and `method-minitest-assert-pattern`.
  - *Prompted:* `posh` and `githits` scored 10/10; `context7` failed `method-ruby-llm-with-schema` (omitted instances / `to_json_schema`) and `method-faraday-build-exclusive-url` (omitted `params_encoder = nil`).
- **Realistic Claude (`opus`):** `baseline` timed out at 240s on `puma-io-bound-config` and failed 3/4 remaining cases (`pagy` missing `:offset`, `minitest` deleted `test_order` instead of renaming to `run_order`, `ruby_llm` used `RubyLLM::Schema` instead of `Schematist::Schema`); `context7` failed `ruby-llm-structured-agent` (used `chat_class Chat` instead of `chat_model Chat`).
- **Realistic Codex (`gpt-6.2-sol`):** 25/25 passed across all arms.
- **Realistic Antigravity (`gemini-4-neon-high`):** `baseline` timed out at 240s on `ruby-llm-structured-agent`; all 4 MCP arms passed 5/5.
