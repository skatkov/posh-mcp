const localGemPathPattern = /(?:\/gems\/|bundle\s+(?:show|info)|gem\s+(?:contents|which|info|path)|Gem\.loaded_specs)/i;
const poshCliPattern = /(?:^|[\s'"/;&|])posh\s+(?:docsets|search|list|outline|read|sync)(?:\s|['"]|$)/;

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

export function inspectCompareTrace(eventsText, sessionText) {
  const trace = parseJsonl(eventsText);
  const turn = trace.findLast((event) => event.type === 'turn.completed');
  if (!turn || trace.some((event) => event.type === 'turn.failed')) {
    throw new Error('Codex did not complete the turn');
  }

  const mcpById = new Map();
  const commands = new Map();
  const webSearches = new Set();

  for (const { type, item } of trace) {
    if (type !== 'item.started' && type !== 'item.completed') continue;
    if (item.type === 'mcp_tool_call') {
      mcpById.set(item.id, item);
    } else if (item.type === 'command_execution') {
      commands.set(item.id, item);
    } else if (item.type === 'web_search') {
      webSearches.add(item.id);
    }
  }

  const mcpCallsByServer = {};
  const mcpTools = [];
  let mcpErrors = 0;
  let mcpOutputChars = 0;
  let seenStructuredMcp = false;
  const sessionEvents = parseJsonl(sessionText);
  let sessionMs = null;
  let toolWaitMs = 0;
  let llmMs = null;
  let llmRounds = 0;

  if (sessionEvents.length >= 2 && sessionEvents[0].timestamp && sessionEvents[sessionEvents.length - 1].timestamp) {
    const t0 = Date.parse(sessionEvents[0].timestamp);
    const tEnd = Date.parse(sessionEvents[sessionEvents.length - 1].timestamp);
    if (Number.isFinite(t0) && Number.isFinite(tEnd) && tEnd >= t0) {
      let tUser = t0;
      let pendingCallStart = null;
      for (const entry of sessionEvents) {
        const t = Date.parse(entry.timestamp);
        if (!Number.isFinite(t)) continue;
        if (entry.type === 'event_msg' && entry.payload?.type === 'item_completed' && entry.payload.item?.type === 'UserMessage') {
          tUser = t;
        }
        if (entry.type === 'response_item' && (entry.payload?.type === 'custom_tool_call' || entry.payload?.type === 'function_call')) {
          if (pendingCallStart === null) pendingCallStart = t;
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
    }
  }

  for (const { type, payload } of sessionEvents) {
    if (type !== 'event_msg' || payload?.type !== 'item_completed') continue;
    const item = payload.item;
    if (item?.type !== 'McpToolCall') continue;
    seenStructuredMcp = true;
    const server = item.server || 'unknown';
    mcpCallsByServer[server] = (mcpCallsByServer[server] ?? 0) + 1;
    mcpTools.push(`${server}:${item.tool}`);
    if (item.status !== 'completed' || item.error || item.result?.isError) {
      mcpErrors++;
    } else {
      mcpOutputChars += textLength(item.result?.content ?? item.result?.structuredContent);
    }
  }

  if (!seenStructuredMcp) {
    for (const item of mcpById.values()) {
      const server = item.server || 'unknown';
      mcpCallsByServer[server] = (mcpCallsByServer[server] ?? 0) + 1;
      mcpTools.push(`${server}:${item.tool}`);
      if (item.status === 'failed' || item.error || item.result?.isError) {
        mcpErrors++;
      } else {
        mcpOutputChars += textLength(item.result?.content ?? item.result?.structuredContent);
      }
    }
  }

  const commandList = [...commands.values()];
  const poshCliCommands = commandList.filter(({ command }) => poshCliPattern.test(command || '')).length;
  const localGemReads = commandList.filter(({ command }) => localGemPathPattern.test(command || '')).length;
  const mcpCalls = Object.values(mcpCallsByServer).reduce((sum, count) => sum + count, 0);

  return {
    evidence: {
      mcpCalls,
      mcpErrors,
      mcpCallsByServer,
      mcpTools,
      mcpOutputChars,
      shellCommands: commandList.length,
      poshCliCommands,
      localGemReads,
      webSearches: webSearches.size,
      timing: { sessionMs, toolWaitMs, llmMs, llmRounds },
    },
    usage: turn.usage ?? {},
  };
}

function claudeMcpServerAndTool(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return null;
  const parts = name.slice('mcp__'.length).split('__');
  if (parts.length < 2) return { server: parts[0] || 'unknown', tool: 'unknown' };
  return { server: parts.slice(0, -1).join('__'), tool: parts[parts.length - 1] };
}

export function inspectClaudeTrace(streamText) {
  const events = parseJsonl(streamText);
  const resultEvent = events.findLast((event) => event.type === 'result');
  if (!resultEvent || resultEvent.is_error) {
    throw new Error(`Claude Code did not finish cleanly (${resultEvent?.subtype || 'missing result'})`);
  }

  const pendingCalls = new Map();
  const mcpCallsByServer = {};
  const mcpTools = [];
  let mcpErrors = 0;
  let mcpOutputChars = 0;
  let shellCommands = 0;
  let poshCliCommands = 0;
  let localGemReads = 0;
  let webSearches = 0;

  for (const event of events) {
    const blocks = event.message?.content;
    if (!Array.isArray(blocks)) continue;

    if (event.type === 'assistant') {
      for (const block of blocks) {
        if (block?.type !== 'tool_use' || typeof block.id !== 'string') continue;
        const mcp = claudeMcpServerAndTool(block.name);
        if (mcp) {
          mcpCallsByServer[mcp.server] = (mcpCallsByServer[mcp.server] ?? 0) + 1;
          mcpTools.push(`${mcp.server}:${mcp.tool}`);
          pendingCalls.set(block.id, { kind: 'mcp', ...mcp });
        } else if (block.name === 'Bash') {
          shellCommands++;
          const cmd = String(block.input?.command ?? '');
          if (poshCliPattern.test(cmd)) poshCliCommands++;
          if (localGemPathPattern.test(cmd)) localGemReads++;
          pendingCalls.set(block.id, { kind: 'bash' });
        } else if (block.name === 'WebSearch' || block.name === 'WebFetch') {
          webSearches++;
          pendingCalls.set(block.id, { kind: 'web' });
        }
      }
    } else if (event.type === 'user') {
      for (const block of blocks) {
        if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
        const call = pendingCalls.get(block.tool_use_id);
        pendingCalls.delete(block.tool_use_id);
        if (!call || call.kind !== 'mcp') continue;
        if (block.is_error === true) {
          mcpErrors++;
        } else {
          mcpOutputChars += textLength(block.content);
        }
      }
    }
  }

  // Any unresolved MCP calls count as errors.
  for (const call of pendingCalls.values()) {
    if (call.kind === 'mcp') mcpErrors++;
  }

  const rawUsage = resultEvent.usage ?? {};
  const cacheRead = rawUsage.cache_read_input_tokens ?? 0;
  const cacheCreate = rawUsage.cache_creation_input_tokens ?? 0;
  const uncachedIn = rawUsage.input_tokens ?? 0;
  const totalInputTokens = uncachedIn + cacheCreate + cacheRead;
  const durationMs = typeof resultEvent.duration_ms === 'number' ? resultEvent.duration_ms : null;
  const apiMs = typeof resultEvent.duration_api_ms === 'number' ? resultEvent.duration_api_ms : null;
  const toolWaitMs = durationMs !== null && apiMs !== null ? Math.max(0, durationMs - apiMs) : 0;
  const mcpCalls = Object.values(mcpCallsByServer).reduce((sum, count) => sum + count, 0);

  return {
    answer: typeof resultEvent.result === 'string' ? resultEvent.result.trim() : '',
    costUsd: typeof resultEvent.total_cost_usd === 'number' ? resultEvent.total_cost_usd : null,
    canonicalModel: Object.keys(resultEvent.modelUsage ?? {})[0] ?? null,
    evidence: {
      mcpCalls,
      mcpErrors,
      mcpCallsByServer,
      mcpTools,
      mcpOutputChars,
      shellCommands,
      poshCliCommands,
      localGemReads,
      webSearches,
      timing: {
        sessionMs: durationMs,
        toolWaitMs,
        llmMs: apiMs,
        llmRounds: typeof resultEvent.num_turns === 'number' ? resultEvent.num_turns : 0,
      },
    },
    usage: {
      input_tokens: totalInputTokens,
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

  const mcpCallsByServer = {};
  const mcpTools = [];
  let mcpErrors = 0;
  let mcpOutputChars = 0;
  let shellCommands = 0;
  let poshCliCommands = 0;
  let localGemReads = 0;
  let webSearches = 0;
  let toolWaitMs = 0;
  let llmMs = 0;
  let llmRounds = 0;

  for (const event of events) {
    if (event.event !== 'step_update') continue;
    const step = event.step_update;
    if (!step || step.state !== 'DONE') continue;
    const durMs = typeof step.duration_seconds === 'number' ? Math.round(step.duration_seconds * 1000) : 0;

    if (step.step_type === 'agent_response') {
      llmMs += durMs;
      llmRounds++;
      continue;
    }
    if (step.step_type !== 'tool') continue;
    toolWaitMs += durMs;

    const name = step.tool_name || step.tool_info?.name || '';
    const params = step.tool_info?.parameters ?? {};
    const output = step.tool_info?.output ?? '';

    if (name === 'call_mcp_tool' || name.startsWith('mcp_')) {
      const server = name === 'call_mcp_tool'
        ? String(params.ServerName || 'unknown')
        : name.slice('mcp_'.length).split('_').slice(0, -1).join('_') || 'unknown';
      const tool = name === 'call_mcp_tool'
        ? String(params.ToolName || 'unknown')
        : name.slice('mcp_'.length).split('_').at(-1) || 'unknown';
      mcpCallsByServer[server] = (mcpCallsByServer[server] ?? 0) + 1;
      mcpTools.push(`${server}:${tool}`);
      if (step.error || /^Error:/i.test(String(output))) {
        mcpErrors++;
      } else {
        mcpOutputChars += textLength(output);
      }
    } else if (name === 'run_command') {
      shellCommands++;
      const cmd = String(params.CommandLine ?? '');
      if (poshCliPattern.test(cmd)) poshCliCommands++;
      if (localGemPathPattern.test(cmd)) localGemReads++;
    } else if (name === 'search_web' || name === 'read_url_content' || name === 'open_browser_url') {
      webSearches++;
    } else if (['read_file', 'view_file', 'grep_search', 'find_by_name', 'list_dir'].includes(name)) {
      const raw = JSON.stringify(params);
      if (localGemPathPattern.test(raw)) localGemReads++;
    }
  }

  const rawUsage = resultEvent.usage ?? {};
  const cacheRead = rawUsage.cache_read_tokens ?? 0;
  const uncachedIn = rawUsage.input_tokens ?? 0;
  const totalInputTokens = uncachedIn + cacheRead;
  const sessionMs = typeof resultEvent.duration_seconds === 'number' ? Math.round(resultEvent.duration_seconds * 1000) : null;
  const mcpCalls = Object.values(mcpCallsByServer).reduce((sum, count) => sum + count, 0);

  return {
    answer: typeof resultEvent.response === 'string' ? resultEvent.response.trim() : '',
    evidence: {
      mcpCalls,
      mcpErrors,
      mcpCallsByServer,
      mcpTools,
      mcpOutputChars,
      shellCommands,
      poshCliCommands,
      localGemReads,
      webSearches,
      timing: { sessionMs, toolWaitMs, llmMs, llmRounds },
    },
    usage: {
      input_tokens: totalInputTokens,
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
  const inputTokens = okDocRows.map((row) => row.usage?.input_tokens ?? 0);
  const outputTokens = okDocRows.map((row) => row.usage?.output_tokens ?? 0);
  const mcpCalls = okDocRows.map((row) => row.evidence?.mcpCalls ?? 0);
  const mcpErrors = okDocRows.reduce((sum, row) => sum + (row.evidence?.mcpErrors ?? 0), 0);
  const mcpChars = okDocRows.map((row) => row.evidence?.mcpOutputChars ?? 0);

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
    avgInputTokens: Math.round(mean(inputTokens)),
    avgOutputTokens: Math.round(mean(outputTokens)),
    avgMcpCalls: Math.round(mean(mcpCalls) * 100) / 100,
    mcpErrors,
    avgMcpOutputChars: Math.round(mean(mcpChars)),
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
        const avgMs = Math.round(mean(okRows.map((row) => row.elapsedMs)));
        const avgCalls = Math.round(mean(okRows.map((row) => row.evidence?.mcpCalls ?? 0)) * 10) / 10;
        const adopted = okRows.filter((row) => (row.evidence?.mcpCalls ?? 0) > 0).length;
        byCase[name][mode][arm] = { passed, total: rows.length, errors, adopted, avgLatencyMs: avgMs, avgMcpCalls: avgCalls };
      }
    }
  }

  return { byMode, byArm, byCase };
}

function renderArmTable(modeTitle, armStats, arms, includeControl) {
  const lines = [
    `## ${modeTitle}`,
    '',
    includeControl
      ? '| Arm | Doc Accuracy | MCP Adoption | Control | Avg Latency | Median Latency | Avg Input Tok | Avg Output Tok | Avg MCP Calls | MCP Errors | Avg MCP Chars | Errors |'
      : '| Arm | Doc Accuracy | MCP Adoption | Avg Latency | Median Latency | Avg Input Tok | Avg Output Tok | Avg MCP Calls | MCP Errors | Avg MCP Chars | Errors |',
    includeControl
      ? '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
      : '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const arm of arms) {
    const s = armStats[arm];
    if (!s) continue;
    const acc = s.docTotal ? `${s.docPassed}/${s.docTotal} (${s.docAccuracyPct}%)` : '—';
    const adopt = s.docTotal ? `${s.adopted}/${s.docTotal - s.errors} (${s.adoptionPct ?? 0}%)` : '—';
    const ctrl = s.controlTotal ? `${s.controlPassed}/${s.controlTotal}` : '—';
    const row = includeControl
      ? `| ${arm} | ${acc} | ${adopt} | ${ctrl} | ${(s.avgLatencyMs / 1000).toFixed(1)}s | ${(s.medianLatencyMs / 1000).toFixed(1)}s | ${s.avgInputTokens} | ${s.avgOutputTokens} | ${s.avgMcpCalls} | ${s.mcpErrors} | ${s.avgMcpOutputChars} | ${s.errors} |`
      : `| ${arm} | ${acc} | ${adopt} | ${(s.avgLatencyMs / 1000).toFixed(1)}s | ${(s.medianLatencyMs / 1000).toFixed(1)}s | ${s.avgInputTokens} | ${s.avgOutputTokens} | ${s.avgMcpCalls} | ${s.mcpErrors} | ${s.avgMcpOutputChars} | ${s.errors} |`;
    lines.push(row);
  }
  return lines;
}

export function renderMarkdownSummary(report) {
  const { byMode, byCase } = summarizeComparison(report);
  const arms = report.arms ?? [];
  const modes = report.modes ?? Object.keys(byMode);
  const lines = [
    `# Documentation MCP Comparison (${report.model})`,
    '',
    `- Harness: \`${report.codexVersion}\``,
    `- Judge model: \`${report.judgeModel}\``,
    `- Modes: ${modes.map((m) => `\`${m}\``).join(', ')}`,
    `- Web search: \`disabled\``,
    `- Runs recorded: ${report.runs.length}/${report.expectedRuns}`,
    '',
  ];

  if (byMode.unprompted) {
    lines.push(...renderArmTable('Unprompted Usage (Natural Prompts)', byMode.unprompted, arms, true), '');
  }
  if (byMode.prompted) {
    lines.push(...renderArmTable('Prompted Usage (Explicit Tool Request)', byMode.prompted, arms, false), '');
  }

  for (const mode of modes) {
    const label = mode === 'unprompted' ? 'Per-Case Breakdown — Unprompted' : 'Per-Case Breakdown — Prompted';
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
        if (c.errors) return `ERR (${c.errors})`;
        return `${c.passed}/${c.total} (${(c.avgLatencyMs / 1000).toFixed(1)}s, ${c.avgMcpCalls} mcp)`;
      });
      lines.push(`| ${name} | ${cells.join(' | ')} |`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}`;
}
