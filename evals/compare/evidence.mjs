const localGemPattern = /(?:vendor\/bundle|\/gems\/[a-z0-9_.-]+|bundle\s+(?:show|info)|gem\s+(?:contents|which|info|path)|Gem\.loaded_specs)/i;
const poshCliPattern = /(?:^|[\s'"/;&|])posh\s+(?:docsets|search|list|outline|read|sync)(?:\s|['"]|$)/;
const poshRedirectMarker = 'POSH has local documentation for ';

function parseJsonl(text) {
  if (!text || !text.trim()) return [];
  return text.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

function textLength(value) {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + textLength(item), 0);
  if (value && typeof value === 'object') {
    if (typeof value.text === 'string') return value.text.length;
    return JSON.stringify(value).length;
  }
  return 0;
}

function extractText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((item) => extractText(item)).join('\n');
  if (value && typeof value === 'object' && typeof value.text === 'string') return value.text;
  return '';
}

function createEvidenceAccumulator() {
  return {
    mcpCallsByServer: {},
    mcpTools: [],
    mcpErrors: 0,
    mcpOutputChars: 0,
    shellCommands: 0,
    poshCliCommands: 0,
    localGemReads: 0,
    hookRedirects: 0,
    webSearches: 0,
  };
}

function recordMcpCall(acc, server, tool, { isError, output }) {
  const srv = server || 'unknown';
  acc.mcpCallsByServer[srv] = (acc.mcpCallsByServer[srv] ?? 0) + 1;
  acc.mcpTools.push(`${srv}:${tool || 'unknown'}`);
  if (isError) acc.mcpErrors++;
  else acc.mcpOutputChars += textLength(output);
}

function finalizeEvidence(acc, timing) {
  const mcpCalls = Object.values(acc.mcpCallsByServer).reduce((sum, count) => sum + count, 0);
  return {
    mcpCalls,
    mcpErrors: acc.mcpErrors,
    mcpCallsByServer: acc.mcpCallsByServer,
    mcpTools: acc.mcpTools,
    mcpOutputChars: acc.mcpOutputChars,
    shellCommands: acc.shellCommands,
    poshCliCommands: acc.poshCliCommands,
    localGemReads: acc.localGemReads,
    hookRedirects: acc.hookRedirects,
    webSearches: acc.webSearches,
    timing,
  };
}

function parseCodexTiming(sessionEvents) {
  let sessionMs = null;
  let toolWaitMs = 0;
  let llmMs = null;
  let llmRounds = 0;
  if (sessionEvents.length < 2 || !sessionEvents[0].timestamp || !sessionEvents.at(-1).timestamp) {
    return { sessionMs, toolWaitMs, llmMs, llmRounds };
  }
  const t0 = Date.parse(sessionEvents[0].timestamp);
  const tEnd = Date.parse(sessionEvents.at(-1).timestamp);
  if (!Number.isFinite(t0) || !Number.isFinite(tEnd) || tEnd < t0) {
    return { sessionMs, toolWaitMs, llmMs, llmRounds };
  }
  let tUser = t0;
  let pendingCallStart = null;
  for (const entry of sessionEvents) {
    const t = Date.parse(entry.timestamp);
    if (!Number.isFinite(t)) continue;
    if (entry.type === 'event_msg' && entry.payload?.type === 'item_completed' && entry.payload.item?.type === 'UserMessage') {
      tUser = t;
    }
    if (entry.type === 'response_item' && (entry.payload?.type === 'custom_tool_call' || entry.payload?.type === 'function_call')) {
      pendingCallStart ??= t;
    }
    if (entry.type === 'response_item' && (entry.payload?.type === 'custom_tool_call_output' || entry.payload?.type === 'function_call_output')) {
      if (pendingCallStart !== null) {
        toolWaitMs += Math.max(0, t - pendingCallStart);
        pendingCallStart = null;
      }
    }
    if (entry.type === 'token_usage_record') llmRounds++;
  }
  sessionMs = tEnd - t0;
  llmMs = Math.max(0, (tEnd - tUser) - toolWaitMs);
  return { sessionMs, toolWaitMs, llmMs, llmRounds };
}

export function inspectCodexTrace(eventsText, sessionText) {
  const trace = parseJsonl(eventsText);
  const turn = trace.findLast((event) => event.type === 'turn.completed');
  if (!turn || trace.some((event) => event.type === 'turn.failed')) {
    throw new Error('Codex did not complete the turn');
  }

  const acc = createEvidenceAccumulator();
  const mcpById = new Map();
  const commands = new Map();
  const webSearches = new Set();

  for (const { type, item } of trace) {
    if (type !== 'item.started' && type !== 'item.completed') continue;
    if (item.type === 'mcp_tool_call') mcpById.set(item.id, item);
    else if (item.type === 'command_execution') commands.set(item.id, item);
    else if (item.type === 'web_search') webSearches.add(item.id);
  }

  const sessionEvents = parseJsonl(sessionText);
  let seenStructuredMcp = false;

  for (const { type, payload } of sessionEvents) {
    if (type === 'response_item' && (payload?.type === 'function_call_output' || payload?.type === 'custom_tool_call_output')) {
      if (extractText(payload.output).includes(poshRedirectMarker)) acc.hookRedirects++;
    }
    if (type !== 'event_msg' || payload?.type !== 'item_completed' || payload.item?.type !== 'McpToolCall') continue;
    seenStructuredMcp = true;
    const item = payload.item;
    recordMcpCall(acc, item.server, item.tool, {
      isError: item.status !== 'completed' || Boolean(item.error) || item.result?.isError === true,
      output: item.result?.content ?? item.result?.structuredContent,
    });
  }

  if (!seenStructuredMcp) {
    for (const item of mcpById.values()) {
      recordMcpCall(acc, item.server, item.tool, {
        isError: item.status === 'failed' || Boolean(item.error) || item.result?.isError === true,
        output: item.result?.content ?? item.result?.structuredContent,
      });
    }
  }

  for (const { command } of commands.values()) {
    acc.shellCommands++;
    const cmd = String(command ?? '');
    if (poshCliPattern.test(cmd)) acc.poshCliCommands++;
    if (localGemPattern.test(cmd)) acc.localGemReads++;
  }
  acc.webSearches = webSearches.size;

  return {
    evidence: finalizeEvidence(acc, parseCodexTiming(sessionEvents)),
    usage: turn.usage ?? {},
  };
}

function claudeMcpServerAndTool(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return null;
  const parts = name.slice('mcp__'.length).split('__');
  if (parts.length < 2) return { server: parts[0] || 'unknown', tool: 'unknown' };
  return { server: parts.slice(0, -1).join('__'), tool: parts.at(-1) };
}

export function inspectClaudeTrace(streamText) {
  const events = parseJsonl(streamText);
  const resultEvent = events.findLast((event) => event.type === 'result');
  if (!resultEvent || resultEvent.is_error) {
    throw new Error(`Claude Code did not finish cleanly (${resultEvent?.subtype || 'missing result'})`);
  }

  const acc = createEvidenceAccumulator();
  const pendingMcp = new Map();

  for (const event of events) {
    const blocks = event.message?.content;
    if (!Array.isArray(blocks)) continue;

    if (event.type === 'assistant') {
      for (const block of blocks) {
        if (block?.type !== 'tool_use' || typeof block.id !== 'string') continue;
        const mcp = claudeMcpServerAndTool(block.name);
        if (mcp) {
          pendingMcp.set(block.id, mcp);
        } else if (block.name === 'Bash') {
          acc.shellCommands++;
          const cmd = String(block.input?.command ?? '');
          if (poshCliPattern.test(cmd)) acc.poshCliCommands++;
          if (localGemPattern.test(cmd)) acc.localGemReads++;
        } else if (['Read', 'Grep', 'Glob'].includes(block.name)) {
          if (localGemPattern.test(JSON.stringify(block.input ?? {}))) acc.localGemReads++;
        } else if (block.name === 'WebSearch' || block.name === 'WebFetch') {
          acc.webSearches++;
        }
      }
    } else if (event.type === 'user') {
      for (const block of blocks) {
        if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
        if (block.is_error === true && extractText(block.content).includes(poshRedirectMarker)) {
          acc.hookRedirects++;
        }
        const mcp = pendingMcp.get(block.tool_use_id);
        if (!mcp) continue;
        pendingMcp.delete(block.tool_use_id);
        recordMcpCall(acc, mcp.server, mcp.tool, { isError: block.is_error === true, output: block.content });
      }
    }
  }

  for (const mcp of pendingMcp.values()) {
    recordMcpCall(acc, mcp.server, mcp.tool, { isError: true, output: '' });
  }

  const rawUsage = resultEvent.usage ?? {};
  const cacheRead = rawUsage.cache_read_input_tokens ?? 0;
  const cacheCreate = rawUsage.cache_creation_input_tokens ?? 0;
  const uncachedIn = rawUsage.input_tokens ?? 0;
  const sessionMs = typeof resultEvent.duration_ms === 'number' ? resultEvent.duration_ms : null;
  const llmMs = typeof resultEvent.duration_api_ms === 'number' ? resultEvent.duration_api_ms : null;
  const toolWaitMs = sessionMs !== null && llmMs !== null ? Math.max(0, sessionMs - llmMs) : 0;

  return {
    answer: typeof resultEvent.result === 'string' ? resultEvent.result.trim() : '',
    costUsd: typeof resultEvent.total_cost_usd === 'number' ? resultEvent.total_cost_usd : null,
    canonicalModel: Object.keys(resultEvent.modelUsage ?? {})[0] ?? null,
    evidence: finalizeEvidence(acc, {
      sessionMs,
      toolWaitMs,
      llmMs,
      llmRounds: typeof resultEvent.num_turns === 'number' ? resultEvent.num_turns : 0,
    }),
    usage: {
      input_tokens: uncachedIn + cacheCreate + cacheRead,
      cached_input_tokens: cacheRead,
      cache_creation_input_tokens: cacheCreate,
      uncached_input_tokens: uncachedIn,
      output_tokens: rawUsage.output_tokens ?? 0,
    },
  };
}

export function inspectAgyTrace(streamText) {
  const events = parseJsonl(streamText);
  const resultEvent = events.findLast((event) => event.event === 'result')?.result;
  if (!resultEvent || resultEvent.status !== 'SUCCESS') {
    throw new Error(`Antigravity did not finish cleanly (${resultEvent?.status || 'missing result'})`);
  }

  const acc = createEvidenceAccumulator();
  let toolWaitMs = 0;
  let llmMs = 0;
  let llmRounds = 0;

  for (const event of events) {
    if (event.event !== 'step_update') continue;
    const step = event.step_update;
    if (!step || (step.state !== 'DONE' && step.state !== 'ERROR')) continue;
    const durMs = typeof step.duration_seconds === 'number' ? Math.round(step.duration_seconds * 1000) : 0;

    if (step.step_type === 'agent_response') {
      if (step.state === 'DONE') {
        llmMs += durMs;
        llmRounds++;
      }
      continue;
    }
    if (step.step_type !== 'tool') continue;
    toolWaitMs += durMs;

    const name = step.tool_name || step.tool_info?.name || '';
    const params = step.tool_info?.parameters ?? {};
    const output = step.tool_info?.output ?? '';
    const errMsg = typeof step.tool_info?.error === 'string'
      ? step.tool_info.error
      : (step.tool_info?.error?.message ?? step.error ?? '');
    if (String(output).includes(poshRedirectMarker) || String(errMsg).includes(poshRedirectMarker)) {
      acc.hookRedirects++;
    }

    if (name === 'call_mcp_tool' || name.startsWith('mcp_')) {
      const parts = name.slice('mcp_'.length).split('_');
      const server = name === 'call_mcp_tool' ? String(params.ServerName || 'unknown') : (parts.slice(0, -1).join('_') || 'unknown');
      const tool = name === 'call_mcp_tool' ? String(params.ToolName || 'unknown') : (parts.at(-1) || 'unknown');
      recordMcpCall(acc, server, tool, {
        isError: step.state === 'ERROR' || Boolean(step.error) || Boolean(step.tool_info?.error) || /^Error:/i.test(String(output)),
        output,
      });
    } else if (name === 'run_command') {
      acc.shellCommands++;
      const cmd = String(params.CommandLine ?? '');
      if (poshCliPattern.test(cmd)) acc.poshCliCommands++;
      if (localGemPattern.test(cmd)) acc.localGemReads++;
    } else if (['search_web', 'read_url_content', 'open_browser_url'].includes(name)) {
      acc.webSearches++;
    } else if (['read_file', 'view_file', 'grep_search', 'find_by_name', 'list_dir'].includes(name)) {
      if (localGemPattern.test(JSON.stringify(params))) acc.localGemReads++;
    }
  }

  const rawUsage = resultEvent.usage ?? {};
  const cacheRead = rawUsage.cache_read_tokens ?? 0;
  const uncachedIn = rawUsage.input_tokens ?? 0;
  const sessionMs = typeof resultEvent.duration_seconds === 'number' ? Math.round(resultEvent.duration_seconds * 1000) : null;

  return {
    answer: typeof resultEvent.response === 'string' ? resultEvent.response.trim() : '',
    costUsd: null,
    canonicalModel: null,
    evidence: finalizeEvidence(acc, { sessionMs, toolWaitMs, llmMs, llmRounds }),
    usage: {
      input_tokens: uncachedIn + cacheRead,
      cached_input_tokens: cacheRead,
      uncached_input_tokens: uncachedIn,
      output_tokens: rawUsage.output_tokens ?? 0,
      thinking_tokens: rawUsage.thinking_tokens ?? 0,
    },
  };
}

function mean(values) {
  return values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : 0;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function summarizeArmRows(armRows) {
  const docRows = armRows.filter((row) => row.category !== 'control');
  const controlRows = armRows.filter((row) => row.category === 'control');
  const okDocRows = docRows.filter((row) => !row.error);

  const docPassed = docRows.filter((row) => row.grade?.pass === true).length;
  const adopted = okDocRows.filter((row) => (row.evidence?.mcpCalls ?? 0) > 0).length;
  const controlPassed = controlRows.filter((row) => row.grade?.pass === true && row.checks?.noDocLookup === true).length;
  const latencies = okDocRows.map((row) => row.elapsedMs).filter((n) => typeof n === 'number');
  const toolWaits = okDocRows.map((row) => row.evidence?.timing?.toolWaitMs).filter((n) => typeof n === 'number');
  const llmTimes = okDocRows.map((row) => row.evidence?.timing?.llmMs).filter((n) => typeof n === 'number');

  return {
    runs: armRows.length,
    errors: armRows.filter((row) => Boolean(row.error)).length,
    docPassed,
    docTotal: docRows.length,
    docAccuracyPct: docRows.length ? Math.round((docPassed / docRows.length) * 1000) / 10 : null,
    adopted,
    adoptionPct: okDocRows.length ? Math.round((adopted / okDocRows.length) * 1000) / 10 : null,
    controlPassed,
    controlTotal: controlRows.length,
    avgLatencyMs: Math.round(mean(latencies)),
    medianLatencyMs: Math.round(median(latencies)),
    avgToolWaitMs: Math.round(mean(toolWaits)),
    avgLlmMs: Math.round(mean(llmTimes)),
    avgInputTokens: Math.round(mean(okDocRows.map((row) => row.usage?.input_tokens ?? 0))),
    avgOutputTokens: Math.round(mean(okDocRows.map((row) => row.usage?.output_tokens ?? 0))),
    avgMcpCalls: Math.round(mean(okDocRows.map((row) => row.evidence?.mcpCalls ?? 0)) * 100) / 100,
    mcpErrors: okDocRows.reduce((sum, row) => sum + (row.evidence?.mcpErrors ?? 0), 0),
    avgMcpOutputChars: Math.round(mean(okDocRows.map((row) => row.evidence?.mcpOutputChars ?? 0))),
    hookRedirects: okDocRows.reduce((sum, row) => sum + (row.evidence?.hookRedirects ?? 0), 0),
    usedWebCount: okDocRows.filter((row) => (row.evidence?.webSearches ?? 0) > 0).length,
    usedGemSourceCount: okDocRows.filter((row) => (row.evidence?.localGemReads ?? 0) > 0).length,
    fromMemoryOnlyCount: okDocRows.filter((row) =>
      (row.evidence?.mcpCalls ?? 0) === 0 &&
      (row.evidence?.webSearches ?? 0) === 0 &&
      (row.evidence?.localGemReads ?? 0) === 0 &&
      (row.evidence?.poshCliCommands ?? 0) === 0,
    ).length,
  };
}

export function summarizeComparison(report) {
  const arms = report.arms ?? [...new Set(report.runs.map((row) => row.arm))];
  const modes = report.modes ?? [...new Set(report.runs.map((row) => row.mode ?? 'unprompted'))];
  const cases = report.cases ?? [...new Set(report.runs.map((row) => row.case))];

  const byMode = {};
  for (const mode of modes) {
    byMode[mode] = {};
    for (const arm of arms) {
      const rows = report.runs.filter((row) => (row.mode ?? 'unprompted') === mode && row.arm === arm);
      if (rows.length) byMode[mode][arm] = summarizeArmRows(rows);
    }
  }

  const byArm = {};
  for (const arm of arms) {
    byArm[arm] = summarizeArmRows(report.runs.filter((row) => row.arm === arm));
  }

  const byCase = {};
  for (const name of cases) {
    byCase[name] = {};
    for (const mode of modes) {
      for (const arm of arms) {
        const rows = report.runs.filter((row) => row.case === name && (row.mode ?? 'unprompted') === mode && row.arm === arm);
        if (!rows.length) continue;
        byCase[name][mode] ??= {};
        const passed = rows.filter((row) => row.grade?.pass === true && (row.category !== 'control' || row.checks?.noDocLookup === true)).length;
        const errors = rows.filter((row) => Boolean(row.error)).length;
        const okRows = rows.filter((row) => !row.error);
        byCase[name][mode][arm] = {
          passed,
          total: rows.length,
          errors,
          adopted: okRows.filter((row) => (row.evidence?.mcpCalls ?? 0) > 0).length,
          avgLatencyMs: Math.round(mean(okRows.map((row) => row.elapsedMs))),
          avgMcpCalls: Math.round(mean(okRows.map((row) => row.evidence?.mcpCalls ?? 0)) * 10) / 10,
          hookRedirects: okRows.reduce((sum, row) => sum + (row.evidence?.hookRedirects ?? 0), 0),
          webSearches: okRows.reduce((sum, row) => sum + (row.evidence?.webSearches ?? 0), 0),
          localGemReads: okRows.reduce((sum, row) => sum + (row.evidence?.localGemReads ?? 0), 0),
        };
      }
    }
  }

  return { byMode, byArm, byCase };
}

function renderArmTable(title, armStats, arms, { includeControl, realistic }) {
  const headers = realistic
    ? ['Arm', 'Code Pass', 'Used MCP', 'Hook Redirects', 'Used Web', 'Gem Source', 'Memory Only', 'Avg Latency', 'Avg Input Tok', 'Avg MCP Calls (Err)', 'Errors']
    : [
        'Arm', 'Doc Accuracy', 'MCP Adoption', ...(includeControl ? ['Control'] : []),
        'Avg Latency', 'Median Latency', 'Avg Input Tok', 'Avg Output Tok', 'Avg MCP Calls', 'MCP Errors', 'Avg MCP Chars', 'Errors',
      ];
  const lines = [
    `## ${title}`,
    '',
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
  ];

  for (const arm of arms) {
    const s = armStats[arm];
    if (!s) continue;
    const okCount = s.docTotal - s.errors;
    const acc = s.docTotal ? `${s.docPassed}/${s.docTotal} (${s.docAccuracyPct}%)` : '—';
    const adopt = s.docTotal ? `${s.adopted}/${okCount} (${s.adoptionPct ?? 0}%)` : '—';
    if (realistic) {
      lines.push(
        `| ${arm} | ${acc} | ${adopt} | ${s.hookRedirects} | ${s.usedWebCount}/${okCount} | ${s.usedGemSourceCount}/${okCount} | ${s.fromMemoryOnlyCount}/${okCount} | ${(s.avgLatencyMs / 1000).toFixed(1)}s | ${s.avgInputTokens} | ${s.avgMcpCalls} (${s.mcpErrors}) | ${s.errors} |`,
      );
      continue;
    }
    const ctrl = s.controlTotal ? `${s.controlPassed}/${s.controlTotal}` : '—';
    const cells = [
      arm, acc, adopt, ...(includeControl ? [ctrl] : []),
      `${(s.avgLatencyMs / 1000).toFixed(1)}s`, `${(s.medianLatencyMs / 1000).toFixed(1)}s`,
      String(s.avgInputTokens), String(s.avgOutputTokens),
      String(s.avgMcpCalls), String(s.mcpErrors), String(s.avgMcpOutputChars), String(s.errors),
    ];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  return lines;
}

export function renderMarkdownSummary(report) {
  const { byMode, byCase } = summarizeComparison(report);
  const arms = report.arms ?? [];
  const modes = report.modes ?? Object.keys(byMode);
  const realistic = report.suite === 'realistic';
  const version = report.harnessVersion ?? report.codexVersion ?? 'unknown';
  const heading = realistic
    ? `# Realistic Full-Tooling Coding Benchmark (${report.harness} · ${report.model})`
    : `# Documentation MCP Comparison (${report.harness ?? 'codex'} · ${report.model})`;

  const lines = [
    heading,
    '',
    `- Harness version: \`${version}\``,
    `- Judge model: \`${report.judgeModel}\``,
    `- Modes: ${modes.map((m) => `\`${m}\``).join(', ')}`,
    ...(realistic
      ? [`- Tooling: all standard tools + live web + vendored gems (${report.linkedGems?.length ? report.linkedGems.map((g) => `\`${g}\``).join(', ') : 'none'})`]
      : [`- Web search: disabled on MCP/baseline arms (enabled on \`baseline-web\`)`]),
    `- Runs recorded: ${report.runs.length}/${report.expectedRuns}`,
    '',
  ];

  if (byMode.unprompted) {
    lines.push(...renderArmTable(realistic ? 'Adoption & Outcome by Arm' : 'Unprompted Usage (Natural Prompts)', byMode.unprompted, arms, { includeControl: !realistic, realistic }), '');
  }
  if (byMode.prompted) {
    lines.push(...renderArmTable('Prompted Usage (Explicit Tool Request)', byMode.prompted, arms, { includeControl: false, realistic }), '');
  }

  for (const mode of modes) {
    const label = realistic
      ? (modes.length > 1 ? `Per-Case Breakdown — ${mode}` : 'Per-Case Breakdown')
      : (mode === 'unprompted' ? 'Per-Case Breakdown — Unprompted' : 'Per-Case Breakdown — Prompted');
    const modeArms = arms.filter((arm) => Object.values(byCase).some((entry) => entry[mode]?.[arm]));
    if (!modeArms.length) continue;
    lines.push(`## ${label}`, '');
    lines.push(`| Case | ${modeArms.join(' | ')} |`);
    lines.push(`| --- | ${modeArms.map(() => '---').join(' | ')} |`);
    for (const [name, modeMap] of Object.entries(byCase)) {
      if (!modeMap[mode]) continue;
      const cells = modeArms.map((arm) => {
        const c = modeMap[mode][arm];
        if (!c || !c.total) return '—';
        if (c.errors === c.total) return `ERR (${c.errors})`;
        if (realistic) {
          const tags = [];
          if (c.avgMcpCalls > 0) tags.push(`mcp:${c.avgMcpCalls}`);
          if (c.hookRedirects > 0) tags.push(`redir:${c.hookRedirects}`);
          if (c.webSearches > 0) tags.push(`web:${c.webSearches}`);
          if (c.localGemReads > 0) tags.push(`gem:${c.localGemReads}`);
          if (!tags.length) tags.push('mem');
          const errTag = c.errors ? `, ${c.errors} err` : '';
          return `${c.passed}/${c.total} (${(c.avgLatencyMs / 1000).toFixed(1)}s, ${tags.join('+')}${errTag})`;
        }
        if (c.errors) return `ERR (${c.errors})`;
        return `${c.passed}/${c.total} (${(c.avgLatencyMs / 1000).toFixed(1)}s, ${c.avgMcpCalls} mcp)`;
      });
      lines.push(`| ${name} | ${cells.join(' | ')} |`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}`;
}
