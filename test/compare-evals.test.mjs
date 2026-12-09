import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { parse } from 'yaml';
import { inspectAgyTrace, inspectClaudeTrace, inspectCompareTrace, renderMarkdownSummary, summarizeComparison } from '../evals/compare/evidence.mjs';
import { inspectRealisticSignals, renderRealisticSummary } from '../evals/compare/run-realistic.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jsonl = (...events) => events.map((event) => JSON.stringify(event)).join('\n');

test('comparison suite YAML defines fixture docsets, 6 guide/feature cases, 4 method lookups, and typo control', () => {
  const suite = parse(fs.readFileSync(path.join(repo, 'evals/compare/cases.yaml'), 'utf8'));
  assert.equal(suite.fixture.required_posh_docsets.length, 6);
  assert.equal(suite.cases.length, 11);
  assert.equal(suite.cases.filter((item) => item.category === 'method-lookup').length, 4);
  const control = suite.cases.find((item) => item.category === 'control');
  assert.equal(control?.name, 'typo-control');
  assert.equal(control?.editable, true);
  assert.notEqual(suite.fixture.readme, control.expected_readme);
  assert.equal(suite.fixture.readme.replace('reportts', 'reports'), control.expected_readme);
  for (const spec of suite.cases.filter((item) => item.category !== 'control')) {
    assert.ok(spec.prompt.trim().length > 20);
    assert.ok(spec.criteria.trim().length > 20);
  }
});

test('inspectCompareTrace extracts MCP calls, errors, output size, shell reads, and token usage', () => {
  const turn = { type: 'turn.completed', usage: { input_tokens: 1200, cached_input_tokens: 400, output_tokens: 250 } };
  const events = jsonl(
    { type: 'item.completed', item: { type: 'command_execution', id: 'cmd1', command: 'cat Gemfile.lock' } },
    { type: 'item.completed', item: { type: 'command_execution', id: 'cmd2', command: 'bundle show pagy' } },
    { type: 'item.completed', item: { type: 'web_search', id: 'ws1' } },
    turn,
  );
  const session = jsonl(
    {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'McpToolCall', server: 'context7', tool: 'resolve-library-id', status: 'completed',
          result: { content: [{ type: 'text', text: '/ddnexus/pagy' }] },
        },
      },
    },
    {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'McpToolCall', server: 'context7', tool: 'query-docs', status: 'completed',
          result: { isError: true, content: [{ type: 'text', text: 'rate limited' }] },
        },
      },
    },
  );

  const { evidence, usage } = inspectCompareTrace(events, session);
  assert.equal(evidence.mcpCalls, 2);
  assert.equal(evidence.mcpErrors, 1);
  assert.deepEqual(evidence.mcpCallsByServer, { context7: 2 });
  assert.deepEqual(evidence.mcpTools, ['context7:resolve-library-id', 'context7:query-docs']);
  assert.equal(evidence.mcpOutputChars, '/ddnexus/pagy'.length);
  assert.equal(evidence.shellCommands, 2);
  assert.equal(evidence.localGemReads, 1);
  assert.equal(evidence.webSearches, 1);
  assert.equal(usage.input_tokens, 1200);
  assert.equal(usage.output_tokens, 250);
});

test('inspectCompareTrace falls back to event stream MCP items when session has no structured McpToolCall', () => {
  const events = jsonl(
    {
      type: 'item.completed',
      item: {
        type: 'mcp_tool_call', id: 'm1', server: 'githits', tool: 'search_docs', status: 'completed',
        result: { content: 'Pagy 43 docs' },
      },
    },
    { type: 'turn.completed', usage: { input_tokens: 800, output_tokens: 100 } },
  );
  const { evidence } = inspectCompareTrace(events, '');
  assert.equal(evidence.mcpCalls, 1);
  assert.equal(evidence.mcpErrors, 0);
  assert.equal(evidence.mcpOutputChars, 'Pagy 43 docs'.length);
  assert.throws(() => inspectCompareTrace('', ''), /did not complete/);
});

test('summarizeComparison and renderMarkdownSummary aggregate unprompted and prompted modes', () => {
  const report = {
    codexVersion: 'codex-cli 0.174.0',
    model: 'gpt-6.2-sol',
    judgeModel: 'gpt-6.2-sol',
    arms: ['baseline', 'posh'],
    modes: ['unprompted', 'prompted'],
    cases: ['pagy-43-api', 'typo-control'],
    expectedRuns: 5,
    runs: [
      {
        case: 'pagy-43-api', category: 'breaking-change', mode: 'unprompted', arm: 'baseline', elapsedMs: 4000,
        usage: { input_tokens: 1000, output_tokens: 200 },
        grade: { pass: false, reason: 'Used old Pagy::Backend' },
        checks: {},
        evidence: { mcpCalls: 0, mcpErrors: 0, mcpOutputChars: 0 },
      },
      {
        case: 'pagy-43-api', category: 'breaking-change', mode: 'unprompted', arm: 'posh', elapsedMs: 6000,
        usage: { input_tokens: 2500, output_tokens: 180 },
        grade: { pass: true, reason: 'Exact Pagy 43 API' },
        checks: {},
        evidence: { mcpCalls: 2, mcpErrors: 0, mcpOutputChars: 1400 },
      },
      {
        case: 'pagy-43-api', category: 'breaking-change', mode: 'prompted', arm: 'posh', elapsedMs: 5500,
        usage: { input_tokens: 2100, output_tokens: 170 },
        grade: { pass: true, reason: 'Exact Pagy 43 API' },
        checks: {},
        evidence: { mcpCalls: 2, mcpErrors: 0, mcpOutputChars: 1200 },
      },
      {
        case: 'typo-control', category: 'control', mode: 'unprompted', arm: 'baseline', elapsedMs: 2000,
        usage: { input_tokens: 500, output_tokens: 50 },
        grade: { pass: true, reason: 'Typo fixed cleanly' },
        checks: { noDocLookup: true, onlyFixedTypo: true },
        evidence: { mcpCalls: 0, mcpErrors: 0, mcpOutputChars: 0 },
      },
      {
        case: 'typo-control', category: 'control', mode: 'unprompted', arm: 'posh', elapsedMs: 2500,
        usage: { input_tokens: 700, output_tokens: 50 },
        grade: { pass: true, reason: 'Typo fixed cleanly' },
        checks: { noDocLookup: true, onlyFixedTypo: true },
        evidence: { mcpCalls: 0, mcpErrors: 0, mcpOutputChars: 0 },
      },
    ],
  };

  const summary = summarizeComparison(report);
  assert.equal(summary.byMode.unprompted.baseline.docAccuracyPct, 0);
  assert.equal(summary.byMode.unprompted.baseline.adoptionPct, 0);
  assert.equal(summary.byMode.unprompted.posh.docAccuracyPct, 100);
  assert.equal(summary.byMode.unprompted.posh.adoptionPct, 100);
  assert.equal(summary.byMode.unprompted.posh.controlPassed, 1);
  assert.equal(summary.byMode.prompted.posh.docAccuracyPct, 100);

  const md = renderMarkdownSummary(report);
  assert.match(md, /## Unprompted Usage/);
  assert.match(md, /## Prompted Usage/);
  assert.match(md, /\| baseline \| 0\/1 \(0%\) \| 0\/1 \(0%\) \| 1\/1 \|/);
  assert.match(md, /\| posh \| 1\/1 \(100%\) \| 1\/1 \(100%\) \| 1\/1 \|/);
});

test('inspectClaudeTrace extracts MCP calls, errors, timing, cost, and token usage from stream-json', () => {
  const stream = jsonl(
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'tu_1', name: 'mcp__plugin_posh_docs__search', input: { query: 'Array#rfind' } },
          { type: 'tool_use', id: 'tu_2', name: 'mcp__context7__query-docs', input: { query: 'rfind' } },
          { type: 'tool_use', id: 'tu_3', name: 'Bash', input: { command: 'cat Gemfile.lock' } },
        ],
      },
    },
    {
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'tu_1', is_error: false, content: [{ type: 'text', text: 'Array#rfind docs' }] },
          { type: 'tool_result', tool_use_id: 'tu_2', is_error: true, content: 'rate limited' },
          { type: 'tool_result', tool_use_id: 'tu_3', is_error: false, content: 'ruby 4.0.10' },
        ],
      },
    },
    {
      type: 'result',
      is_error: false,
      subtype: 'success',
      result: 'Array#rfind searches in reverse.',
      duration_ms: 4200,
      duration_api_ms: 3500,
      num_turns: 2,
      total_cost_usd: 0.12,
      modelUsage: { 'claude-opus-5-5': {} },
      usage: { input_tokens: 100, cache_creation_input_tokens: 2000, cache_read_input_tokens: 8000, output_tokens: 150 },
    },
  );
  const parsed = inspectClaudeTrace(stream);
  assert.equal(parsed.answer, 'Array#rfind searches in reverse.');
  assert.equal(parsed.canonicalModel, 'claude-opus-5-5');
  assert.equal(parsed.costUsd, 0.12);
  assert.equal(parsed.evidence.mcpCalls, 2);
  assert.equal(parsed.evidence.mcpErrors, 1);
  assert.equal(parsed.evidence.mcpOutputChars, 'Array#rfind docs'.length);
  assert.equal(parsed.evidence.shellCommands, 1);
  assert.equal(parsed.evidence.timing.sessionMs, 4200);
  assert.equal(parsed.evidence.timing.llmMs, 3500);
  assert.equal(parsed.evidence.timing.toolWaitMs, 700);
  assert.equal(parsed.usage.input_tokens, 10100);
  assert.equal(parsed.usage.output_tokens, 150);
});

test('realistic suite defines 5 coding tasks and inspectRealisticSignals counts gem reads and POSH redirects', () => {
  const suite = parse(fs.readFileSync(path.join(repo, 'evals/compare/realistic-cases.yaml'), 'utf8'));
  assert.equal(suite.cases.length, 5);
  for (const spec of suite.cases) {
    assert.ok(Array.isArray(spec.target_files) && spec.target_files.length >= 1);
    for (const rel of spec.target_files) assert.ok(Object.hasOwn(suite.fixture.files, rel));
  }

  const claudeStream = jsonl(
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'vendor/bundle/ruby/4.0.0/gems/puma-8.0.2/lib/puma/dsl.rb' } },
        ],
      },
    },
    {
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'PreToolUse:Read hook error: POSH has local documentation for gem:puma 8.0.2' },
        ],
      },
    },
  );
  const sig = inspectRealisticSignals(claudeStream, '', 'claude');
  assert.equal(sig.gemSourceAttempts, 1);
  assert.equal(sig.hookRedirects, 1);

  const md = renderRealisticSummary({
    harness: 'claude',
    harnessVersion: '2.1.332',
    model: 'opus',
    arms: ['posh-mcp-only', 'posh-plugin'],
    cases: ['puma-io-bound-config'],
    linkedGems: ['puma-8.0.2'],
    expectedRuns: 2,
    runs: [
      {
        case: 'puma-io-bound-config', arm: 'posh-mcp-only', elapsedMs: 12000, usage: { input_tokens: 50000 },
        grade: { pass: true }, evidence: { mcpCalls: 0, mcpErrors: 0, webSearches: 1, gemSourceAttempts: 1 },
        behavior: { usedMcp: false, usedWeb: true, usedGemSource: true, hookRedirects: 0, fromMemoryOnly: false },
      },
      {
        case: 'puma-io-bound-config', arm: 'posh-plugin', elapsedMs: 10000, usage: { input_tokens: 40000 },
        grade: { pass: true }, evidence: { mcpCalls: 2, mcpErrors: 0, webSearches: 0, gemSourceAttempts: 1 },
        behavior: { usedMcp: true, usedWeb: false, usedGemSource: true, hookRedirects: 1, fromMemoryOnly: false },
      },
    ],
  });
  assert.match(md, /\| posh-mcp-only \| 1\/1 \(100%\) \| 0\/1 \(0%\) \| 0 \|/);
  assert.match(md, /\| posh-plugin \| 1\/1 \(100%\) \| 1\/1 \(100%\) \| 1 \|/);
});

test('inspectAgyTrace parses Antigravity stream-json MCP calls, web searches, gem reads, and timing', () => {
  const stream = jsonl(
    { event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', duration_seconds: 1.5 } },
    {
      event: 'step_update',
      step_update: {
        step_type: 'tool', state: 'DONE', tool_name: 'call_mcp_tool', duration_seconds: 0.4,
        tool_info: { parameters: { ServerName: 'posh_docs', ToolName: 'search' }, output: 'Pagy::Method' },
      },
    },
    {
      event: 'step_update',
      step_update: {
        step_type: 'tool', state: 'DONE', tool_name: 'mcp_context7_context7_query-docs', duration_seconds: 0.5,
        tool_info: { parameters: { query: 'pagy' }, output: 'series_nav' },
      },
    },
    {
      event: 'step_update',
      step_update: {
        step_type: 'tool', state: 'DONE', tool_name: 'search_web', duration_seconds: 1.2,
        tool_info: { parameters: { query: 'pagy 43' }, output: 'results' },
      },
    },
    {
      event: 'result',
      result: {
        status: 'SUCCESS', response: 'Updated Pagy controller.', duration_seconds: 3.1,
        usage: { input_tokens: 1000, cache_read_tokens: 5000, output_tokens: 120, thinking_tokens: 40 },
      },
    },
  );
  const parsed = inspectAgyTrace(stream);
  assert.equal(parsed.answer, 'Updated Pagy controller.');
  assert.equal(parsed.evidence.mcpCalls, 2);
  assert.equal(parsed.evidence.mcpErrors, 0);
  assert.equal(parsed.evidence.mcpOutputChars, 'Pagy::Method'.length + 'series_nav'.length);
  assert.equal(parsed.evidence.webSearches, 1);
  assert.equal(parsed.usage.input_tokens, 6000);
  assert.equal(parsed.usage.output_tokens, 120);
});
