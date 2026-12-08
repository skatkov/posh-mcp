// POSH extension for pi-durable (@earendil-works/pi-durable): registers POSH tools,
// injects a dynamic <posh> system prompt section, and redirects gem source reads via ToolTask.beforeTool.

import { randomUUID } from 'node:crypto';
import { guidance } from '../shared/agent-lifecycle.mjs';
import { poshTools, redirectPiToolCall, runPoshTool } from '../shared/posh-tools.mjs';

const agentDoc = {
  definition: {
    kind: 'pi.agent',
    version: 1,
    scope: 'conversation',
  },
};

async function resolveCwd(api, context, fallbackCwd) {
  if (api.env?.cwd) return api.env.cwd;
  let agent;
  try {
    agent = await api.snapshot(agentDoc, api.conversationId, context);
  } catch {
    // Missing or unreadable pi.agent falls back to the configured or process directory.
  }
  return agent?.cwd || fallbackCwd || process.cwd();
}

export function createPoshExtension(options = {}) {
  const sessionScope = options.sessionId || randomUUID();
  return {
    name: 'posh',
    namespace: {
      name: 'posh',
      description: 'Version-matched Ruby and gem documentation via POSH.',
    },
    sections: [
      {
        key: 'posh',
        render: () => guidance() || undefined,
      },
    ],
    tools: poshTools.map((spec) => ({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      replay: spec.replay,
      async execute(args, api, context) {
        const cwd = await resolveCwd(api, context, options.cwd);
        const result = await runPoshTool(spec, args, { cwd, signal: context.abortSignal });
        return {
          output: [{ type: 'text', text: result.text }],
          ...(result.isError ? { isError: true } : {}),
        };
      },
    })),
    hooks: [
      {
        task: 'pi.tool',
        handlers: {
          async beforeTool(call, api, context) {
            const reason = await redirectPiToolCall({
              toolName: call?.name,
              input: call?.arguments,
              sessionId: api?.conversationId ? `pi-durable-${sessionScope}-${api.conversationId}` : null,
              resolveCwd: () => resolveCwd(api, context, options.cwd),
            });
            if (reason) return { block: reason };
          },
        },
      },
    ],
  };
}

export const poshExtension = createPoshExtension();
export default poshExtension;
