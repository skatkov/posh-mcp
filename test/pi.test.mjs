import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { repo, tmp, modeFile, MARKER, FEEDBACK, project, poshBin, gemDir } from './support/plugin-fixture.mjs';
import { buildPoshArgs, mapPiToolCall, poshTools, runPoshTool } from '../shared/posh-tools.mjs';
import piExtension from '../pi/posh.mjs';
import * as piModule from '../pi/posh.mjs';
import defaultDurableExtension, { createPoshExtension, poshExtension } from '../pi-durable/posh.mjs';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function installToolFixture(script) {
  const bin = fs.mkdtempSync(path.join(tmp, 'posh-cli-bin-'));
  fs.writeFileSync(path.join(bin, 'posh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
  return bin;
}

function setupPi(cwd, { sessionId = 'sess-1', idle = true } = {}) {
  const tools = new Map();
  const commands = new Map();
  const handlers = new Map();
  const sent = [];

  piExtension({
    registerTool: (tool) => tools.set(tool.name, tool),
    registerCommand: (name, command) => commands.set(name, command),
    on: (event, handler) => handlers.set(event, handler),
    sendUserMessage: (content, options) => sent.push({ content, options }),
  });

  const ctx = {
    cwd,
    isIdle: () => idle,
    sessionManager: { getSessionId: () => sessionId },
  };

  return { tools, commands, handlers, sent, ctx };
}

test('package.json exposes Pi manifest, exports, keywords, and files cleanly', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.pi, { extensions: ['./pi/posh.mjs'] });
  assert.equal(pkg.exports['./pi'], './pi/posh.mjs');
  assert.equal(pkg.exports['./pi-durable'], './pi-durable/posh.mjs');
  assert.ok(pkg.keywords.includes('pi'));
  assert.ok(pkg.keywords.includes('pi-package'));
  assert.ok(pkg.files.includes('pi/'));
  assert.ok(pkg.files.includes('pi-durable/'));
  assert.ok(pkg.files.includes('CHANGELOG.md'));
  assert.deepEqual(pkg.peerDependenciesMeta, { '@opencode/plugin': { optional: true } });
  assert.ok(fs.existsSync(path.join(repo, pkg.pi.extensions[0])));
  assert.ok(fs.existsSync(path.join(repo, pkg.exports['./pi-durable'])));
  assert.deepEqual(Object.keys(piModule), ['default']);
  assert.equal(defaultDurableExtension, poshExtension);
});

test('poshTools declares exact metadata, schemas, and replay policies for all six commands', () => {
  assert.deepEqual(
    poshTools.map((tool) => ({
      name: tool.name,
      command: tool.command,
      label: tool.label,
      replay: tool.replay,
      argument: tool.argument,
      flags: tool.flags,
      required: tool.parameters.required,
      properties: Object.keys(tool.parameters.properties),
    })),
    [
      {
        name: 'posh_docsets',
        command: 'docsets',
        label: 'POSH Docsets',
        replay: 'safe',
        argument: undefined,
        flags: ['project', 'filter', 'filter-regexp'],
        required: undefined,
        properties: ['project', 'filter', 'filter-regexp'],
      },
      {
        name: 'posh_search',
        command: 'search',
        label: 'POSH Search',
        replay: 'safe',
        argument: 'query',
        flags: ['project', 'ref', 'limit', 'offset'],
        required: ['query'],
        properties: ['query', 'project', 'ref', 'limit', 'offset'],
      },
      {
        name: 'posh_list',
        command: 'list',
        label: 'POSH List',
        replay: 'safe',
        argument: 'ref',
        flags: ['project', 'limit', 'offset', 'files', 'classes', 'methods'],
        required: ['ref'],
        properties: ['ref', 'project', 'limit', 'offset', 'files', 'classes', 'methods'],
      },
      {
        name: 'posh_outline',
        command: 'outline',
        label: 'POSH Outline',
        replay: 'safe',
        argument: 'ref',
        flags: ['project'],
        required: ['ref'],
        properties: ['ref', 'project'],
      },
      {
        name: 'posh_read',
        command: 'read',
        label: 'POSH Read',
        replay: 'safe',
        argument: 'ref',
        flags: ['project', 'limit', 'offset'],
        required: ['ref'],
        properties: ['ref', 'project', 'limit', 'offset'],
      },
      {
        name: 'posh_sync',
        command: 'sync',
        label: 'POSH Sync',
        replay: 'unsafe',
        argument: undefined,
        flags: ['project'],
        required: undefined,
        properties: ['project'],
      },
    ],
  );

  for (const tool of poshTools) {
    assert.equal(tool.parameters.type, 'object');
    assert.equal(tool.parameters.additionalProperties, false);
    assert.ok(tool.promptSnippet.length > 0);
    assert.ok(tool.description.length > 0);
    for (const prop of Object.values(tool.parameters.properties)) {
      assert.ok(prop.type.length > 0);
      assert.ok(prop.description.length > 0);
    }
  }
  const searchProps = poshTools.find((tool) => tool.name === 'posh_search').parameters.properties;
  assert.deepEqual(searchProps.limit, { type: 'integer', minimum: 1, maximum: 1000, description: 'Maximum number of results' });
  assert.deepEqual(searchProps.offset, { type: 'integer', minimum: 0, description: 'Zero-based starting result' });
  const readProps = poshTools.find((tool) => tool.name === 'posh_read').parameters.properties;
  assert.equal(readProps.limit.description, 'Maximum lines to return (default: all)');
  assert.equal(readProps.offset.description, 'Lines to skip before returning content');
  const listProps = poshTools.find((tool) => tool.name === 'posh_list').parameters.properties;
  assert.equal(listProps.files.type, 'boolean');
  assert.equal(listProps.classes.type, 'boolean');
  assert.equal(listProps.methods.type, 'boolean');
});

test('buildPoshArgs formats markdown, flags, booleans, zero offsets, and positional delimiters', () => {
  const byName = Object.fromEntries(poshTools.map((tool) => [tool.name, tool]));
  assert.deepEqual(buildPoshArgs(byName.posh_docsets), ['docsets', '--markdown']);
  assert.deepEqual(
    buildPoshArgs(byName.posh_docsets, { project: '/app', filter: '', 'filter-regexp': '^gem:rails' }),
    ['docsets', '--markdown', '--project', '/app', '--filter-regexp', '^gem:rails'],
  );
  assert.deepEqual(
    buildPoshArgs(byName.posh_search, { query: '-v', ref: 'gem:rails', limit: 10, offset: 0 }),
    ['search', '--markdown', '--ref', 'gem:rails', '--limit', '10', '--offset', '0', '--', '-v'],
  );
  assert.deepEqual(
    buildPoshArgs(byName.posh_list, { ref: 'gem:rails/rdoc', files: true, classes: false, methods: undefined }),
    ['list', '--markdown', '--files', '--', 'gem:rails/rdoc'],
  );
  assert.deepEqual(buildPoshArgs(byName.posh_outline, {}), ['outline', '--markdown', '--', '']);
});

test('runPoshTool captures markdown output, errors, missing binary, and rethrows aborts', async () => {
  const byName = Object.fromEntries(poshTools.map((tool) => [tool.name, tool]));
  const cwd = project('Gemfile');

  installToolFixture(`printf 'pwd=%s\\nargs=%s\\n\\n' "$PWD" "$*"`);
  const ok = await runPoshTool(byName.posh_search, { query: 'has_many', ref: 'gem:activerecord' }, { cwd });
  assert.deepEqual(ok, {
    text: `pwd=${cwd}\nargs=search --markdown --ref gem:activerecord -- has_many`,
    isError: false,
  });

  installToolFixture(`printf '  stderr table  \\n' >&2; exit 2`);
  assert.deepEqual(await runPoshTool(byName.posh_docsets, {}, { cwd }), {
    text: 'stderr table',
    isError: true,
  });

  installToolFixture(`printf '  stdout error  \\n'; exit 1`);
  assert.deepEqual(await runPoshTool(byName.posh_docsets, {}, { cwd }), {
    text: 'stdout error',
    isError: true,
  });

  installToolFixture(`exit 7`);
  const silentFailure = await runPoshTool(byName.posh_docsets, {}, { cwd });
  assert.equal(silentFailure.isError, true);
  assert.match(silentFailure.text, /Command failed/);

  vi.stubEnv('PATH', fs.mkdtempSync(path.join(tmp, 'empty-bin-')));
  assert.deepEqual(await runPoshTool(byName.posh_docsets, {}, { cwd }), {
    text: 'The posh command is not on PATH. Install POSH first: https://poshtui.com/docs/installation/',
    isError: true,
  });

  installToolFixture(`sleep 5`);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => runPoshTool(byName.posh_sync, {}, { cwd, signal: controller.signal }));
});

test('mapPiToolCall maps Pi built-in tools and rejects non-lookup tools or invalid args', () => {
  assert.deepEqual(mapPiToolCall('read', { path: '/a.rb' }), {
    tool_name: 'Read',
    tool_input: { file_path: '/a.rb' },
  });
  assert.deepEqual(mapPiToolCall('grep', { pattern: 'x', path: '/gems' }), {
    tool_name: 'Grep',
    tool_input: { pattern: 'x', path: '/gems' },
  });
  assert.deepEqual(mapPiToolCall('find', { pattern: '*.rb', path: '/gems' }), {
    tool_name: 'Glob',
    tool_input: { pattern: '*.rb', path: '/gems' },
  });
  assert.deepEqual(mapPiToolCall('ls', { path: '/gems' }), {
    tool_name: 'Grep',
    tool_input: { path: '/gems' },
  });
  assert.deepEqual(mapPiToolCall('bash', { command: 'bundle show rails' }), {
    tool_name: 'Bash',
    tool_input: { command: 'bundle show rails' },
  });
  for (const name of ['edit', 'write', 'posh_read', 'toString', 'constructor']) {
    assert.equal(mapPiToolCall(name, { path: '/a.rb' }), null, name);
  }
  for (const args of [null, undefined, 'string', 42, []]) {
    assert.equal(mapPiToolCall('read', args), null);
  }
});

test('Pi extension registers and executes POSH tools with cwd, signal, and error propagation', async () => {
  const cwd = project('Gemfile');
  const host = setupPi(cwd);
  assert.deepEqual([...host.tools.keys()], poshTools.map((tool) => tool.name));
  for (const spec of poshTools) {
    const tool = host.tools.get(spec.name);
    assert.equal(tool.label, spec.label);
    assert.equal(tool.description, spec.description);
    assert.equal(tool.promptSnippet, spec.promptSnippet);
    assert.deepEqual(tool.parameters, spec.parameters);
  }

  installToolFixture(`printf 'cwd=%s args=%s\\n' "$PWD" "$*"`);
  const success = await host.tools.get('posh_read').execute('call-1', { ref: 'gem:rails', limit: 5 }, undefined, undefined, host.ctx);
  assert.deepEqual(success, {
    content: [{ type: 'text', text: `cwd=${cwd} args=read --markdown --limit 5 -- gem:rails` }],
    details: {},
  });
  assert.equal('isError' in success, false);

  installToolFixture(`printf 'license required\\n' >&2; exit 3`);
  const failure = await host.tools.get('posh_docsets').execute('call-2', {}, undefined, undefined, host.ctx);
  assert.deepEqual(failure, {
    content: [{ type: 'text', text: 'license required' }],
    details: {},
    isError: true,
  });

  installToolFixture(`sleep 5`);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() =>
    host.tools.get('posh_sync').execute('call-3', {}, controller.signal, undefined, host.ctx));
});

test('Pi extension manages system prompt section and legacy systemPrompt fallback across modes', async () => {
  const host = setupPi(project('Gemfile'));
  const beforeStart = host.handlers.get('before_agent_start');

  const withSections = { systemPrompt: 'BASE', systemPromptOptions: { sections: {} } };
  assert.equal(beforeStart(withSections), undefined);
  assert.ok(withSections.systemPromptOptions.sections.posh.includes(MARKER));
  assert.ok(!withSections.systemPromptOptions.sections.posh.includes(FEEDBACK));

  const legacyOn = beforeStart({ systemPrompt: 'BASE' });
  assert.ok(legacyOn.systemPrompt.startsWith('BASE\n\n'));
  assert.ok(legacyOn.systemPrompt.includes(MARKER));

  await host.commands.get('posh').handler('feedback', host.ctx);
  beforeStart(withSections);
  assert.ok(withSections.systemPromptOptions.sections.posh.includes(MARKER));
  assert.ok(withSections.systemPromptOptions.sections.posh.includes(FEEDBACK));

  await host.commands.get('posh').handler('off', host.ctx);
  assert.equal(beforeStart(withSections), undefined);
  assert.equal('posh' in withSections.systemPromptOptions.sections, false);
  assert.equal(beforeStart({ systemPrompt: 'BASE' }), undefined);
});

test('Pi /posh command completes modes, persists state, queues when busy, and passes prompts through', async () => {
  const cwd = project();
  const host = setupPi(cwd, { idle: true });
  const command = host.commands.get('posh');
  assert.equal(command.description, "Check docs for this project's versions first (on, off, feedback)");
  assert.deepEqual(command.getArgumentCompletions(''), [
    { value: 'on', label: 'on' },
    { value: 'off', label: 'off' },
    { value: 'feedback', label: 'feedback' },
  ]);
  assert.deepEqual(command.getArgumentCompletions('o'), [
    { value: 'on', label: 'on' },
    { value: 'off', label: 'off' },
  ]);
  assert.deepEqual(command.getArgumentCompletions('f'), [{ value: 'feedback', label: 'feedback' }]);
  assert.equal(command.getArgumentCompletions('z'), null);

  await command.handler('off', host.ctx);
  assert.equal(fs.readFileSync(modeFile, 'utf8').trim(), 'off');
  assert.match(host.sent.at(-1).content, /POSH is now off/);
  assert.equal(host.sent.at(-1).options, undefined);

  await command.handler('auto', host.ctx);
  assert.match(host.sent.at(-1).content, /auto mode was removed/);
  assert.equal(fs.readFileSync(modeFile, 'utf8').trim(), 'off');

  const busy = setupPi(cwd, { idle: false });
  await busy.commands.get('posh').handler('   ', busy.ctx);
  assert.equal(fs.readFileSync(modeFile, 'utf8').trim(), 'on');
  assert.match(busy.sent.at(-1).content, /POSH is now on/);
  assert.deepEqual(busy.sent.at(-1).options, { deliverAs: 'followUp' });

  await command.handler('off', host.ctx);
  await command.handler(undefined, host.ctx);
  assert.equal(fs.readFileSync(modeFile, 'utf8').trim(), 'on');
  assert.match(host.sent.at(-1).content, /POSH is now on/);

  await command.handler('how does has_many work', host.ctx);
  assert.ok(host.sent.at(-1).content.includes(MARKER));
  assert.ok(host.sent.at(-1).content.endsWith('\n\nhow does has_many work'));
});

test('Pi tool_call redirects gem lookups once per gem per session and fails open safely', async () => {
  const cwd = project('Gemfile.lock');
  const pluginData = fs.mkdtempSync(path.join(tmp, 'pi-data-'));
  vi.stubEnv('PLUGIN_DATA', pluginData);
  vi.stubEnv('FAKE_POSH_PROJECT_JSON', JSON.stringify(cwd));
  vi.stubEnv('PATH', `${poshBin}${path.delimiter}${process.env.PATH}`);

  const host = setupPi(cwd, { sessionId: 'pi-test' });
  const toolCall = host.handlers.get('tool_call');

  const gemFile = `${gemDir('kamal', '2.12.0')}/lib/kamal.rb`;
  const blocked = await toolCall({ toolName: 'read', input: { path: gemFile } }, host.ctx);
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /gem:kamal 2\.12\.0/);
  assert.equal(await toolCall({ toolName: 'read', input: { path: gemFile } }, host.ctx), undefined);

  const bashBlocked = await toolCall({ toolName: 'bash', input: { command: 'bundle show rails' } }, host.ctx);
  assert.equal(bashBlocked.block, true);
  assert.match(bashBlocked.reason, /gem:rails 8\.1\.4\.1/);

  const lsBlocked = await toolCall({ toolName: 'ls', input: { path: gemDir('nokogiri', '1.19.7') } }, host.ctx);
  assert.equal(lsBlocked.block, true);
  assert.match(lsBlocked.reason, /gem:nokogiri 1\.19\.7/);

  const findBlocked = await toolCall(
    { toolName: 'find', input: { path: gemDir('activerecord', '8.1.4.1'), pattern: '*.rb' } },
    host.ctx,
  );
  assert.equal(findBlocked.block, true);
  assert.match(findBlocked.reason, /gem:activerecord 8\.1\.4\.1/);

  const untouchedSession = {
    cwd,
    sessionManager: { getSessionId: vi.fn(() => 'unused') },
  };
  assert.equal(await toolCall({ toolName: 'edit', input: { path: gemFile } }, untouchedSession), undefined);
  assert.equal(untouchedSession.sessionManager.getSessionId.mock.calls.length, 0);
  assert.equal(await toolCall({ toolName: 'read', input: { path: path.join(cwd, 'Gemfile.lock') } }, host.ctx), undefined);

  const noSession = setupPi(cwd, { sessionId: '' });
  assert.equal(await noSession.handlers.get('tool_call')({ toolName: 'bash', input: { command: 'bundle show geneva_drive' } }, noSession.ctx), undefined);

  const brokenSession = {
    cwd,
    sessionManager: {
      getSessionId() {
        throw new Error('session unavailable');
      },
    },
  };
  assert.equal(await toolCall({ toolName: 'bash', input: { command: 'bundle show geneva_drive' } }, brokenSession), undefined);

  await host.commands.get('posh').handler('off', host.ctx);
  assert.equal(await toolCall({ toolName: 'bash', input: { command: 'bundle show geneva_drive' } }, host.ctx), undefined);
});

test('pi-durable extension exposes namespace, dynamic section, tools, and cwd resolution order', async () => {
  const envCwd = project('Gemfile');
  const agentCwd = project('Gemfile');
  const optionCwd = project('Gemfile');

  const ext = createPoshExtension({ cwd: optionCwd });
  assert.equal(ext.name, 'posh');
  assert.deepEqual(ext.namespace, {
    name: 'posh',
    description: 'Version-matched Ruby and gem documentation via POSH.',
  });
  assert.equal(ext.sections.length, 1);
  assert.equal(ext.sections[0].key, 'posh');
  assert.ok(ext.sections[0].render().includes(MARKER));

  fs.mkdirSync(path.dirname(modeFile), { recursive: true });
  fs.writeFileSync(modeFile, 'feedback\n');
  assert.ok(ext.sections[0].render().includes(FEEDBACK));
  fs.writeFileSync(modeFile, 'off\n');
  assert.equal(ext.sections[0].render(), undefined);
  fs.rmSync(modeFile);

  assert.deepEqual(ext.tools.map((tool) => [tool.name, tool.replay]), poshTools.map((tool) => [tool.name, tool.replay]));
  for (const spec of poshTools) {
    const tool = ext.tools.find((entry) => entry.name === spec.name);
    assert.equal(tool.description, spec.description);
    assert.deepEqual(tool.parameters, spec.parameters);
  }

  installToolFixture(`printf 'cwd=%s args=%s\\n' "$PWD" "$*"`);
  const docsetsTool = ext.tools.find((tool) => tool.name === 'posh_docsets');

  const fromEnv = await docsetsTool.execute({}, { env: { cwd: envCwd }, conversationId: 1 }, {});
  assert.deepEqual(fromEnv, { output: [{ type: 'text', text: `cwd=${envCwd} args=docsets --markdown` }] });
  assert.equal('isError' in fromEnv, false);

  const snapshotCalls = [];
  const tokenCtx = { abortSignal: new AbortController().signal };
  const fromAgent = await docsetsTool.execute(
    {},
    {
      conversationId: 7,
      async snapshot(token, conversationId, context) {
        snapshotCalls.push({ token, conversationId, context });
        return { cwd: agentCwd };
      },
    },
    tokenCtx,
  );
  assert.deepEqual(fromAgent, { output: [{ type: 'text', text: `cwd=${agentCwd} args=docsets --markdown` }] });
  assert.deepEqual(snapshotCalls, [
    {
      token: { definition: { kind: 'pi.agent', version: 1, scope: 'conversation' } },
      conversationId: 7,
      context: tokenCtx,
    },
  ]);

  const fromOption = await docsetsTool.execute(
    {},
    {
      conversationId: 7,
      async snapshot() {
        return undefined;
      },
    },
    {},
  );
  assert.deepEqual(fromOption, { output: [{ type: 'text', text: `cwd=${optionCwd} args=docsets --markdown` }] });

  const fromBrokenSnapshot = await docsetsTool.execute(
    {},
    {
      conversationId: 7,
      async snapshot() {
        throw new Error('storage read error');
      },
    },
    {},
  );
  assert.deepEqual(fromBrokenSnapshot, { output: [{ type: 'text', text: `cwd=${optionCwd} args=docsets --markdown` }] });

  const defaultDocsets = poshExtension.tools.find((tool) => tool.name === 'posh_docsets');
  const fromProcessCwd = await defaultDocsets.execute({}, {}, {});
  assert.deepEqual(fromProcessCwd, { output: [{ type: 'text', text: `cwd=${process.cwd()} args=docsets --markdown` }] });

  installToolFixture(`printf 'sync failed\\n' >&2; exit 6`);
  const failed = await ext.tools.find((tool) => tool.name === 'posh_sync').execute({}, { env: { cwd: envCwd } }, {});
  assert.deepEqual(failed, { output: [{ type: 'text', text: 'sync failed' }], isError: true });

  installToolFixture(`sleep 5`);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(() =>
    ext.tools.find((tool) => tool.name === 'posh_sync').execute({}, { env: { cwd: envCwd } }, { abortSignal: aborted.signal }));
});

test('pi-durable ToolTask beforeTool redirects gem lookups once per conversation and fails open', async () => {
  const cwd = project('Gemfile.lock');
  const pluginData = fs.mkdtempSync(path.join(tmp, 'pi-durable-data-'));
  vi.stubEnv('PLUGIN_DATA', pluginData);
  vi.stubEnv('FAKE_POSH_PROJECT_JSON', JSON.stringify(cwd));
  vi.stubEnv('PATH', `${poshBin}${path.delimiter}${process.env.PATH}`);

  const ext = createPoshExtension();
  assert.equal(ext.hooks.length, 1);
  assert.equal(ext.hooks[0].task, 'pi.tool');
  const { beforeTool } = ext.hooks[0].handlers;

  const api = {
    conversationId: 1,
    async snapshot(token, conversationId) {
      assert.deepEqual(token, { definition: { kind: 'pi.agent', version: 1, scope: 'conversation' } });
      assert.equal(conversationId, 1);
      return { cwd };
    },
  };

  const gemFile = `${gemDir('kamal', '2.12.0')}/lib/kamal.rb`;
  const blocked = await beforeTool({ name: 'read', arguments: { path: gemFile } }, api, {});
  assert.equal(typeof blocked.block, 'string');
  assert.match(blocked.block, /gem:kamal 2\.12\.0/);
  assert.equal(await beforeTool({ name: 'read', arguments: { path: gemFile } }, api, {}), undefined);

  const otherConversation = await beforeTool(
    { name: 'read', arguments: { path: gemFile } },
    { conversationId: 2, async snapshot() { return { cwd }; } },
    {},
  );
  assert.match(otherConversation.block, /gem:kamal 2\.12\.0/);

  const bashBlocked = await beforeTool({ name: 'bash', arguments: { command: 'bundle show rails' } }, api, {});
  assert.match(bashBlocked.block, /gem:rails 8\.1\.4\.1/);

  assert.equal(await beforeTool({ name: 'write', arguments: { path: gemFile } }, api, {}), undefined);
  assert.equal(await beforeTool(null, api, {}), undefined);
  assert.equal(await beforeTool({ name: 'bash', arguments: { command: 'bundle show nokogiri' } }, { conversationId: undefined }, {}), undefined);
  assert.equal(await beforeTool({ name: 'bash', arguments: { command: 'bundle show nokogiri' } }, undefined, {}), undefined);
  assert.equal(await beforeTool({ name: 'bash', arguments: { command: 'pwd' } }, api, {}), undefined);

  const fallbackExt = createPoshExtension({ cwd });
  const fallbackBlocked = await fallbackExt.hooks[0].handlers.beforeTool(
    { name: 'bash', arguments: { command: 'bundle show nokogiri' } },
    { conversationId: 3, async snapshot() { throw new Error('boom'); } },
    {},
  );
  assert.match(fallbackBlocked.block, /gem:nokogiri 1\.19\.7/);
});
