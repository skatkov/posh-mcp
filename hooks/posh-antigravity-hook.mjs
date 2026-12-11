import fs from 'node:fs';
import path from 'node:path';
import { lookupForUrl, poshRedirect } from '../shared/lookup-policy.mjs';
import { guidance, setMode } from '../shared/agent-lifecycle.mjs';

const inject = (text) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
const commandAliases = ['/posh', '/posh:posh', '$posh', '$posh:posh', '@posh'];

const mappers = Object.assign(Object.create(null), {
  read_file: (args) => ({ tool_name: 'Read', tool_input: { file_path: args.Path } }),
  view_file: (args) => ({ tool_name: 'Read', tool_input: { file_path: args.AbsolutePath } }),
  grep_search: (args) => ({ tool_name: 'Grep', tool_input: { path: args.SearchPath } }),
  find_by_name: (args) => (args.Pattern === undefined
    ? { tool_name: 'Grep', tool_input: { path: args.SearchDirectory } }
    : { tool_name: 'Glob', tool_input: { path: args.SearchDirectory, pattern: args.Pattern } }),
  list_dir: (args) => ({ tool_name: 'Grep', tool_input: { path: args.DirectoryPath } }),
  run_command: (args, cwd) => ({
    cwd: typeof args.Cwd === 'string' ? path.resolve(cwd, args.Cwd) : cwd,
    tool_name: 'Bash',
    tool_input: { command: args.CommandLine },
  }),
  read_url_content: (args) => ({ tool_name: 'WebFetch', tool_input: { url: args.Url } }),
  open_browser_url: (args) => ({ tool_name: 'WebFetch', tool_input: { url: args.Url } }),
  search_web: (args) => ({
    tool_name: 'WebFetch',
    tool_input: {
      url: [args.query, args.domain, typeof args.domain === 'string' ? `https://${args.domain}` : null].find(lookupForUrl),
    },
  }),
});

try {
  const event = process.argv[2];
  let output;
  if (event === 'SessionStart') {
    const text = guidance();
    if (text) output = inject(text);
  } else if (event === 'PreInvocation') {
    const input = JSON.parse(fs.readFileSync(0));
    if (input.invocationNum === 0 || input.invocationNum === undefined) {
      const [command, requested = 'on'] = input.lastUserInput.trim().split(/\s+/);
      if (commandAliases.includes(command)) {
        const reply = setMode(requested);
        const rules = reply.mode ? guidance(reply.mode) : '';
        output = inject(rules ? `${reply.text}\n\n${rules}` : reply.text);
      }
    }
  } else if (event === 'PreToolUse') {
    const input = JSON.parse(fs.readFileSync(0));
    const call = input.toolCall;
    const mapper = mappers[call.name];
    const args = call.args;
    if (mapper && typeof args === 'object' && !Array.isArray(args)) {
      const reason = await poshRedirect({
        cwd: input.cwd,
        session_id: typeof input.conversationId === 'string' && input.conversationId
          ? `antigravity-${input.conversationId}` : null,
        ...mapper(args, input.cwd),
      });
      if (reason) output = { decision: 'deny', reason };
    }
  }
  if (output) console.log(JSON.stringify(output));
} catch {
  // Invalid transport, unavailable POSH and lifecycle failures leave the session alone.
}
