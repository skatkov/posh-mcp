// POSH extension for Pi (@earendil-works/pi-coding-agent): registers POSH tools,
// injects the POSH ruleset into the system prompt, redirects gem source reads,
// and provides /posh [on|off|feedback].

import { guidance, ruleset, setMode } from '../shared/agent-lifecycle.mjs';
import { poshTools, redirectPiToolCall, runPoshTool } from '../shared/posh-tools.mjs';

const modes = ['on', 'off', 'feedback'];

export default function posh(pi) {
  for (const spec of poshTools) {
    pi.registerTool({
      name: spec.name,
      label: spec.label,
      description: spec.description,
      promptSnippet: spec.promptSnippet,
      parameters: spec.parameters,
      async execute(_toolCallId, params, signal, _onUpdate, ctx) {
        const result = await runPoshTool(spec, params, { cwd: ctx.cwd, signal });
        return {
          content: [{ type: 'text', text: result.text }],
          details: {},
          ...(result.isError ? { isError: true } : {}),
        };
      },
    });
  }

  pi.registerCommand('posh', {
    description: "Check docs for this project's versions first (on, off, feedback)",
    getArgumentCompletions(prefix) {
      const items = modes.filter((mode) => mode.startsWith(prefix)).map((mode) => ({ value: mode, label: mode }));
      return items.length ? items : null;
    },
    async handler(args, ctx) {
      const arg = (args || '').trim();
      const text = setMode(arg || 'on')?.text ?? `${ruleset}\n\n${arg}`;
      pi.sendUserMessage(text, ctx.isIdle() ? undefined : { deliverAs: 'followUp' });
    },
  });

  pi.on('before_agent_start', (event) => {
    const text = guidance();
    if (event.systemPromptOptions?.sections) {
      if (text) event.systemPromptOptions.sections.posh = text;
      else delete event.systemPromptOptions.sections.posh;
      return;
    }
    if (text) return { systemPrompt: `${event.systemPrompt}\n\n${text}` };
  });

  pi.on('tool_call', async (event, ctx) => {
    let sessionId;
    try {
      sessionId = ctx.sessionManager.getSessionId();
    } catch {
      // Missing or broken session state fails open.
    }
    const reason = await redirectPiToolCall({
      toolName: event.toolName,
      input: event.input,
      sessionId: sessionId ? `pi-${sessionId}` : null,
      resolveCwd: () => ctx.cwd,
    });
    if (reason) return { block: true, reason };
  });
}
