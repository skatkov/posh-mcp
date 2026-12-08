import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { repo, tmp, modeFile, MARKER, FEEDBACK, project, poshBin, gemDir } from './support/plugin-fixture.mjs';
import {
  buildPoshArgs,
  poshTools,
  redirectPiToolCall,
  runPoshTool,
} from '../shared/posh-tools.mjs';

const MISSING_POSH =
  'The posh command is not on PATH. Install POSH first: https://poshtui.com/docs/installation/';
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

test('poshTools derives exact metadata, schemas, and replay policies for all six commands', () => {
  assert.deepEqual(
    poshTools.map((tool) => ({
      name: tool.name,
      command: tool.command,
      label: tool.label,
      replay: tool.replay,
      argument: tool.argument,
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
        required: undefined,
        properties: ['filter', 'filter-regexp', 'project'],
      },
      {
        name: 'posh_search',
        command: 'search',
        label: 'POSH Search',
        replay: 'safe',
        argument: 'query',
        required: ['query'],
        properties: ['query', 'ref', 'limit', 'offset', 'project'],
      },
      {
        name: 'posh_list',
        command: 'list',
        label: 'POSH List',
        replay: 'safe',
        argument: 'ref',
        required: ['ref'],
        properties: ['ref', 'limit', 'offset', 'files', 'classes', 'methods', 'project'],
      },
      {
        name: 'posh_outline',
        command: 'outline',
        label: 'POSH Outline',
        replay: 'safe',
        argument: 'ref',
        required: ['ref'],
        properties: ['ref', 'project'],
      },
      {
        name: 'posh_read',
        command: 'read',
        label: 'POSH Read',
        replay: 'safe',
        argument: 'ref',
        required: ['ref'],
        properties: ['ref', 'limit', 'offset', 'project'],
      },
      {
        name: 'posh_sync',
        command: 'sync',
        label: 'POSH Sync',
        replay: 'unsafe',
        argument: undefined,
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
  const byName = Object.fromEntries(poshTools.map((tool) => [tool.name, tool]));
  assert.deepEqual(byName.posh_search.parameters.properties.limit, {
    type: 'integer',
    minimum: 1,
    maximum: 1000,
    description: 'Maximum number of results',
  });
  assert.deepEqual(byName.posh_search.parameters.properties.offset, {
    type: 'integer',
    minimum: 0,
    description: 'Zero-based starting result',
  });
  assert.equal(byName.posh_read.parameters.properties.limit.description, 'Maximum lines to return (default: all)');
  assert.equal(byName.posh_read.parameters.properties.offset.description, 'Lines to skip before returning content');
  assert.equal(byName.posh_list.parameters.properties.files.type, 'boolean');
  assert.equal(byName.posh_list.parameters.properties.classes.type, 'boolean');
  assert.equal(byName.posh_list.parameters.properties.methods.type, 'boolean');
});

test('buildPoshArgs formats markdown, flags, @-prefixed projects, booleans, zero offsets, and positional delimiters', () => {
  const byName = Object.fromEntries(poshTools.map((tool) => [tool.name, tool]));
  assert.deepEqual(buildPoshArgs(byName.posh_docsets), ['docsets', '--markdown']);
  assert.deepEqual(
    buildPoshArgs(byName.posh_docsets, { project: '/app', filter: '@rails', 'filter-regexp': '^gem:rails' }),
    ['docsets', '--markdown', '--filter', '@rails', '--filter-regexp', '^gem:rails', '--project', '/app'],
  );
  assert.deepEqual(
    buildPoshArgs(byName.posh_docsets, { project: '@/app', filter: '', 'filter-regexp': '^gem:rails' }),
    ['docsets', '--markdown', '--filter-regexp', '^gem:rails', '--project', '/app'],
  );
  assert.deepEqual(buildPoshArgs(byName.posh_docsets, { project: '@' }), ['docsets', '--markdown']);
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

test('runPoshTool captures markdown output, errors, whitespace-only stderr, missing binary, and rethrows aborts', async () => {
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

  installToolFixture(`printf '   \\n' >&2; printf '  stdout error  \\n'; exit 1`);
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
    text: MISSING_POSH,
    isError: true,
  });

  installToolFixture(`sleep 5`);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => runPoshTool(byName.posh_sync, {}, { cwd, signal: controller.signal }));
});

test('redirectPiToolCall normalizes leading @ paths, skips non-lookup tools lazily, and rejects invalid inputs', async () => {
  const cwd = project('Gemfile.lock');
  const pluginData = fs.mkdtempSync(path.join(tmp, 'pi-redirect-data-'));
  const customGemHome = path.join(tmp, 'custom-home');
  vi.stubEnv('GEM_HOME', customGemHome);
  vi.stubEnv('PLUGIN_DATA', pluginData);
  vi.stubEnv('FAKE_POSH_PROJECT_JSON', JSON.stringify(cwd));
  vi.stubEnv('PATH', `${poshBin}${path.delimiter}${process.env.PATH}`);

  const atRead = await redirectPiToolCall({
    toolName: 'read',
    input: { path: `@${customGemHome}/gems/kamal-2.12.0/lib/kamal.rb` },
    sessionId: 'at-sess',
    resolveCwd: () => cwd,
  });
  assert.match(atRead, /gem:kamal 2\.12\.0/);

  const atGrep = await redirectPiToolCall({
    toolName: 'grep',
    input: { pattern: 'class', path: `@${customGemHome}/gems/nokogiri-1.19.7` },
    sessionId: 'at-sess',
    resolveCwd: () => cwd,
  });
  assert.match(atGrep, /gem:nokogiri 1\.19\.7/);

  const atFind = await redirectPiToolCall({
    toolName: 'find',
    input: { pattern: '*.rb', path: `@${customGemHome}/gems/activerecord-8.1.4.1` },
    sessionId: 'at-sess',
    resolveCwd: () => cwd,
  });
  assert.match(atFind, /gem:activerecord 8\.1\.4\.1/);

  const atLs = await redirectPiToolCall({
    toolName: 'ls',
    input: { path: `@${customGemHome}/gems/rails-8.1.4.1` },
    sessionId: 'at-sess',
    resolveCwd: () => cwd,
  });
  assert.match(atLs, /gem:rails 8\.1\.4\.1/);

  const untouched = vi.fn(() => cwd);
  for (const name of ['edit', 'write', 'posh_read', 'toString', 'constructor']) {
    assert.equal(
      await redirectPiToolCall({ toolName: name, input: { path: '/a.rb' }, sessionId: 's', resolveCwd: untouched }),
      null,
      name,
    );
  }
  for (const input of [null, undefined, 'string', 42, []]) {
    assert.equal(
      await redirectPiToolCall({ toolName: 'read', input, sessionId: 's', resolveCwd: untouched }),
      null,
    );
  }
  assert.equal(
    await redirectPiToolCall({ toolName: 'read', input: { path: '/a.rb' }, sessionId: null, resolveCwd: untouched }),
    null,
  );
  assert.equal(untouched.mock.calls.length, 0);
  assert.equal(
    await redirectPiToolCall({
      toolName: 'bash',
      input: { command: 'bundle show kamal' },
      sessionId: 'broken-cwd',
      resolveCwd() {
        throw new Error('ENOENT: cwd removed');
      },
    }),
    null,
  );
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
  const success = await host.tools
    .get('posh_read')
    .execute('call-1', { ref: 'gem:rails', limit: 5 }, undefined, undefined, host.ctx);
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

  assert.equal(await toolCall({ toolName: 'edit', input: { path: gemFile } }, host.ctx), undefined);
  assert.equal(
    await toolCall({ toolName: 'read', input: { path: path.join(cwd, 'Gemfile.lock') } }, host.ctx),
    undefined,
  );

  const noSession = setupPi(cwd, { sessionId: '' });
  assert.equal(
    await noSession.handlers.get('tool_call')(
      { toolName: 'bash', input: { command: 'bundle show geneva_drive' } },
      noSession.ctx,
    ),
    undefined,
  );

  const brokenSession = {
    cwd,
    sessionManager: {
      getSessionId() {
        throw new Error('session unavailable');
      },
    },
  };
  assert.equal(
    await toolCall({ toolName: 'bash', input: { command: 'bundle show geneva_drive' } }, brokenSession),
    undefined,
  );

  await host.commands.get('posh').handler('off', host.ctx);
  assert.equal(
    await toolCall({ toolName: 'bash', input: { command: 'bundle show geneva_drive' } }, host.ctx),
    undefined,
  );
});

test('pi-durable extension executes tools through ExecutionEnv when available and falls back locally otherwise', async () => {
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

  const searchTool = ext.tools.find((tool) => tool.name === 'posh_search');
  const docsetsTool = ext.tools.find((tool) => tool.name === 'posh_docsets');
  const syncTool = ext.tools.find((tool) => tool.name === 'posh_sync');

  const execCalls = [];
  const execCtx = { abortSignal: new AbortController().signal };
  const envResult = await searchTool.execute(
    { query: 'has_many', ref: 'gem:activerecord' },
    {
      conversationId: 1,
      env: {
        cwd: envCwd,
        async exec(command, options, context) {
          execCalls.push({ command, cwd: options.cwd, inheritEnv: options.inheritEnv, context });
          options.onOutput('ignored warning\n', context, { stream: 'stderr' });
          options.onOutput('## Result\n\n', context, { stream: 'stdout' });
          return { ok: true, value: { exitCode: 0 } };
        },
      },
    },
    execCtx,
  );
  assert.deepEqual(envResult, { output: [{ type: 'text', text: '## Result' }] });
  assert.equal('isError' in envResult, false);
  assert.deepEqual(execCalls, [
    {
      command: ['posh', 'search', '--markdown', '--ref', 'gem:activerecord', '--', 'has_many'],
      cwd: envCwd,
      inheritEnv: true,
      context: execCtx,
    },
  ]);

  const envStderrFail = await docsetsTool.execute(
    {},
    {
      env: {
        cwd: envCwd,
        async exec(_cmd, options, context) {
          options.onOutput('stderr fail\n', context, { stream: 'stderr' });
          options.onOutput('stdout text\n', context, { stream: 'stdout' });
          return { ok: true, value: { exitCode: 2 } };
        },
      },
    },
    {},
  );
  assert.deepEqual(envStderrFail, { output: [{ type: 'text', text: 'stderr fail' }], isError: true });

  const envStdoutFail = await docsetsTool.execute(
    {},
    {
      env: {
        cwd: envCwd,
        async exec(_cmd, options, context) {
          options.onOutput('  \n', context, { stream: 'stderr' });
          options.onOutput('stdout fail\n', context, { stream: 'stdout' });
          return { ok: true, value: { exitCode: 1 } };
        },
      },
    },
    {},
  );
  assert.deepEqual(envStdoutFail, { output: [{ type: 'text', text: 'stdout fail' }], isError: true });

  const envSilentFail = await docsetsTool.execute(
    {},
    {
      env: {
        cwd: envCwd,
        async exec() {
          return { ok: true, value: { exitCode: 7 } };
        },
      },
    },
    {},
  );
  assert.deepEqual(envSilentFail, { output: [{ type: 'text', text: 'Command exited with code 7' }], isError: true });

  const envMissingBin = await docsetsTool.execute(
    {},
    {
      env: {
        cwd: envCwd,
        async exec() {
          return { ok: false, error: Object.assign(new Error('ENOENT'), { code: 'spawn_error' }) };
        },
      },
    },
    {},
  );
  assert.deepEqual(envMissingBin, { output: [{ type: 'text', text: MISSING_POSH }], isError: true });

  const envNonSignalAbort = await docsetsTool.execute(
    {},
    {
      env: {
        cwd: envCwd,
        async exec() {
          return { ok: false, error: Object.assign(new Error('Command aborted'), { code: 'aborted' }) };
        },
      },
    },
    { abortSignal: new AbortController().signal },
  );
  assert.deepEqual(envNonSignalAbort, { output: [{ type: 'text', text: 'Command aborted' }], isError: true });

  const envTimeoutWithOutput = await docsetsTool.execute(
    {},
    {
      env: {
        cwd: envCwd,
        async exec(_cmd, options, context) {
          options.onOutput('partial err\n', context, { stream: 'stderr' });
          return { ok: false, error: Object.assign(new Error('timed out'), { code: 'timeout' }) };
        },
      },
    },
    {},
  );
  assert.deepEqual(envTimeoutWithOutput, { output: [{ type: 'text', text: 'partial err' }], isError: true });

  const envTimeoutWithStdout = await docsetsTool.execute(
    {},
    {
      env: {
        cwd: envCwd,
        async exec(_cmd, options, context) {
          options.onOutput('partial out\n', context, { stream: 'stdout' });
          return { ok: false, error: Object.assign(new Error('timed out'), { code: 'timeout' }) };
        },
      },
    },
    {},
  );
  assert.deepEqual(envTimeoutWithStdout, { output: [{ type: 'text', text: 'partial out' }], isError: true });

  const envAborted = new AbortController();
  envAborted.abort();
  const abortError = Object.assign(new Error('aborted'), { code: 'aborted' });
  await assert.rejects(
    () =>
      syncTool.execute(
        {},
        {
          env: {
            cwd: envCwd,
            async exec() {
              return { ok: false, error: abortError };
            },
          },
        },
        { abortSignal: envAborted.signal },
      ),
    (err) => err === abortError,
  );

  // Without api.env.exec, falls back to local posh CLI and resolves cwd from env -> pi.agent -> options -> process.cwd.
  installToolFixture(`printf 'cwd=%s args=%s\\n' "$PWD" "$*"`);
  const fromEnvCwd = await docsetsTool.execute({}, { env: { cwd: envCwd }, conversationId: 1 }, {});
  assert.deepEqual(fromEnvCwd, { output: [{ type: 'text', text: `cwd=${envCwd} args=docsets --markdown` }] });

  const snapshotCalls = [];
  const fromAgent = await docsetsTool.execute(
    {},
    {
      conversationId: 7,
      async snapshot(token, conversationId, context) {
        snapshotCalls.push({ token, conversationId, context });
        return { cwd: agentCwd };
      },
    },
    execCtx,
  );
  assert.deepEqual(fromAgent, { output: [{ type: 'text', text: `cwd=${agentCwd} args=docsets --markdown` }] });
  assert.deepEqual(snapshotCalls, [
    {
      token: { definition: { kind: 'pi.agent', version: 1, scope: 'conversation' } },
      conversationId: 7,
      context: execCtx,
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
  const failed = await syncTool.execute({}, { env: { cwd: envCwd } }, {});
  assert.deepEqual(failed, { output: [{ type: 'text', text: 'sync failed' }], isError: true });

  installToolFixture(`sleep 5`);
  const localAborted = new AbortController();
  localAborted.abort();
  await assert.rejects(() => syncTool.execute({}, { env: { cwd: envCwd } }, { abortSignal: localAborted.signal }));
});

test('pi-durable ToolTask beforeTool redirects gem lookups once per conversation and skips snapshot on non-lookup tools', async () => {
  const cwd = project('Gemfile.lock');
  const pluginData = fs.mkdtempSync(path.join(tmp, 'pi-durable-data-'));
  vi.stubEnv('PLUGIN_DATA', pluginData);
  vi.stubEnv('FAKE_POSH_PROJECT_JSON', JSON.stringify(cwd));
  vi.stubEnv('PATH', `${poshBin}${path.delimiter}${process.env.PATH}`);

  const ext = createPoshExtension();
  assert.equal(ext.hooks.length, 1);
  assert.equal(ext.hooks[0].task, 'pi.tool');
  const { beforeTool } = ext.hooks[0].handlers;

  const snapshot = vi.fn(async (token, conversationId) => {
    assert.deepEqual(token, { definition: { kind: 'pi.agent', version: 1, scope: 'conversation' } });
    assert.equal(conversationId, 1);
    return { cwd };
  });
  const api = { conversationId: 1, snapshot };

  const gemFile = `${gemDir('kamal', '2.12.0')}/lib/kamal.rb`;
  assert.equal(await beforeTool({ name: 'write', arguments: { path: gemFile } }, api, {}), undefined);
  assert.equal(snapshot.mock.calls.length, 0);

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
