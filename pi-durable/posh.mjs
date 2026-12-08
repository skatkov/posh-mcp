// POSH extension for pi-durable (@earendil-works/pi-durable): registers POSH tools,
// injects a dynamic <posh> system prompt section, and redirects gem source reads via ToolTask.beforeTool.

import { guidance } from '../shared/agent-lifecycle.mjs';
import {
  buildPoshArgs,
  missingPoshMessage,
  poshTools,
  redirectPiToolCall,
  runPoshTool,
} from '../shared/posh-tools.mjs';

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

async function runInEnv(env, spec, args, cwd, context) {
  let stdout = '';
  let stderr = '';
  const result = await env.exec(
    ['posh', ...buildPoshArgs(spec, args)],
    {
      cwd,
      inheritEnv: true,
      onOutput: (chunk, _ctx, info) => {
        if (info.stream === 'stderr') stderr += chunk;
        else stdout += chunk;
      },
    },
    context,
  );
  if (!result.ok) {
    if (context.abortSignal?.aborted) throw result.error;
    if (result.error.code === 'spawn_error') return { text: missingPoshMessage, isError: true };
    return { text: stderr.trim() || stdout.trim() || result.error.message, isError: true };
  }
  if (result.value.exitCode !== 0) {
    return {
      text: stderr.trim() || stdout.trim() || `Command exited with code ${result.value.exitCode}`,
      isError: true,
    };
  }
  return { text: stdout.trimEnd(), isError: false };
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
        const result = api.env?.exec
          ? await runInEnv(api.env, spec, args, cwd, context)
          : await runPoshTool(spec, args, { cwd, signal: context.abortSignal });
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
              sessionId: api?.conversationId ? `pi-durable-${api.conversationId}` : null,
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
