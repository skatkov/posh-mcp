// POSH extension for pi-durable (@earendil-works/pi-durable): registers POSH tools,
// injects a dynamic <posh> system prompt section, and redirects gem source reads via ToolTask.beforeTool.

import { guidance } from '../shared/agent-lifecycle.mjs';
import { poshRedirect } from '../shared/lookup-policy.mjs';
import { mapPiToolCall, poshTools, runPoshTool } from '../shared/posh-tools.mjs';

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
            const mapped = mapPiToolCall(call?.name, call?.arguments);
            if (!mapped || !api?.conversationId) return;
            const cwd = await resolveCwd(api, context, options.cwd);
            const reason = await poshRedirect({
              session_id: `pi-durable-${api.conversationId}`,
              cwd,
              ...mapped,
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
