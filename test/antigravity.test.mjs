import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, vi } from 'vitest';
import { repo, tmp, modeFile, MARKER, FEEDBACK, project, runHook, poshBin, gemDir, prompt } from './support/plugin-fixture.mjs';

const antigravityManifest = JSON.parse(fs.readFileSync(path.join(repo, '.antigravity-plugin/plugin.json'), 'utf8'));
const antigravityHooks = JSON.parse(fs.readFileSync(path.join(repo, 'hooks.json'), 'utf8'));
const poshHooks = antigravityHooks.posh;

function runAntigravityProcess(event, cwd, input = {}, extraEnv = {}) {
  const { CLAUDE_PLUGIN_DATA, COPILOT_PLUGIN_DATA, ...env } = process.env;
  const command = event === 'PreToolUse'
    ? poshHooks.PreToolUse[0].hooks[0].command
    : poshHooks[event][0].command;
  const pluginRoot = extraEnv.PLUGIN_ROOT ?? repo;
  const result = execFileSync('sh', ['-c', command], {
    cwd: pluginRoot,
    env: {
      ...env,
      PLUGIN_ROOT: pluginRoot,
      PLUGIN_DATA: fs.mkdtempSync(path.join(tmp, 'agy-data-')),
      PATH: `${poshBin}:${env.PATH}`,
      FAKE_POSH_PROJECT_JSON: JSON.stringify(cwd),
      ...extraEnv,
    },
    input: typeof input === 'string' ? input : JSON.stringify({
      conversationId: 'conv-native', cwd, hookEventName: event, ...input,
    }),
    encoding: 'utf8',
  });
  return result ? JSON.parse(result) : null;
}

async function runAntigravity(event, cwd, input = {}, extraEnv = {}) {
  vi.resetModules();
  for (const [key, value] of Object.entries({
    CLAUDE_PLUGIN_DATA: undefined,
    COPILOT_PLUGIN_DATA: undefined,
    PLUGIN_DATA: fs.mkdtempSync(path.join(tmp, 'agy-direct-')),
    PATH: `${poshBin}:${process.env.PATH}`,
    FAKE_POSH_PROJECT_JSON: JSON.stringify(cwd),
    ...extraEnv,
  })) vi.stubEnv(key, value);
  const stdin = typeof input === 'string' ? input : JSON.stringify({
    conversationId: 'conv-native', cwd, hookEventName: event, ...input,
  });
  const readFile = fs.readFileSync;
  vi.spyOn(fs, 'readFileSync').mockImplementation((file, ...args) =>
    file === 0 ? Buffer.from(stdin) : readFile(file, ...args));
  const output = vi.spyOn(console, 'log').mockImplementation(() => {});
  const argv = process.argv;
  process.argv = [argv[0], path.join(repo, 'hooks/posh-antigravity-hook.mjs'), event];
  try {
    await import('../hooks/posh-antigravity-hook.mjs');
    assert.ok(output.mock.calls.length <= 1);
    return output.mock.calls.length ? JSON.parse(output.mock.calls[0][0]) : null;
  } finally {
    process.argv = argv;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
}

test('Antigravity native plugin ships manifest, MCP config, skill, and root hooks.json schema', () => {
  const mcp = JSON.parse(fs.readFileSync(path.join(repo, 'mcp_config.json'), 'utf8'));
  assert.equal(antigravityManifest.$schema, 'https://antigravity.google/schemas/v1/plugin.json');
  assert.equal(antigravityManifest.name, 'posh');
  assert.equal(antigravityManifest.license, 'MIT');
  assert.deepEqual(antigravityManifest.keywords, ['ruby', 'rails', 'documentation', 'mcp']);
  assert.ok(Array.isArray(antigravityManifest.suggestedPrompts));
  assert.ok(antigravityManifest.suggestedPrompts.length >= 1 && antigravityManifest.suggestedPrompts.length <= 3);
  assert.ok(antigravityManifest.suggestedPrompts.every((p) => typeof p === 'string' && p.trim().length > 0));
  assert.ok(fs.existsSync(path.join(repo, antigravityManifest.logo)));
  assert.ok(fs.existsSync(path.join(repo, 'skills/posh/SKILL.md')));
  assert.deepEqual(mcp.mcpServers.docs, {
    command: 'posh',
    args: ['mcp'],
    tools: { search: { eager: true }, read: { eager: true } },
  });

  // Root hooks.json uses named hooks at top level (no outer "hooks" wrapper).
  assert.deepEqual(Object.keys(antigravityHooks), ['posh']);
  assert.deepEqual(Object.keys(poshHooks), ['SessionStart', 'PreInvocation', 'PreToolUse']);
  // SessionStart and PreInvocation are flat handler arrays; PreToolUse is grouped with matcher + hooks.
  for (const event of ['SessionStart', 'PreInvocation']) {
    assert.equal(poshHooks[event][0].type, 'command');
    assert.equal(poshHooks[event][0].matcher, undefined);
  }
  assert.equal(poshHooks.PreToolUse[0].hooks[0].type, 'command');
  const matcher = new RegExp(`^(?:${poshHooks.PreToolUse[0].matcher})$`);
  for (const name of [
    'read_file', 'view_file', 'grep_search', 'find_by_name', 'list_dir',
    'run_command', 'read_url_content', 'open_browser_url', 'search_web',
  ]) assert.match(name, matcher);
  for (const name of ['edit_file', 'write_file', 'ask_question']) assert.doesNotMatch(name, matcher);
});

test('Antigravity SessionStart emits strict protojson injectSteps and respects shared modes', async () => {
  const cwd = project('package.json');
  const pluginPath = path.join(tmp, 'agy plugin with spaces');
  fs.symlinkSync(repo, pluginPath);

  const out = runAntigravityProcess('SessionStart', cwd, {}, { PLUGIN_ROOT: pluginPath });
  assert.deepEqual(Object.keys(out), ['injectSteps']);
  assert.equal(out.injectSteps.length, 1);
  assert.deepEqual(Object.keys(out.injectSteps[0]), ['systemMessage']);
  assert.deepEqual(Object.keys(out.injectSteps[0].systemMessage), ['systemMessage']);
  const text = out.injectSteps[0].systemMessage.systemMessage;
  assert.ok(text.includes(MARKER));
  assert.ok(!text.includes('argument-hint'));
  assert.ok(!text.includes(FEEDBACK));
  assert.equal(fs.existsSync(modeFile), false);

  runHook('UserPromptSubmit', cwd, prompt('/posh feedback'));
  const fb = await runAntigravity('SessionStart', cwd);
  assert.ok(fb.injectSteps[0].systemMessage.systemMessage.includes(FEEDBACK));

  runHook('UserPromptSubmit', cwd, prompt('/posh off'));
  assert.equal(await runAntigravity('SessionStart', cwd), null);
});

test('Antigravity SessionStart warns when posh is missing from PATH', async () => {
  const cwd = project('Gemfile');
  const out = await runAntigravity('SessionStart', cwd, {}, { PATH: '' });
  const text = out.injectSteps[0].systemMessage.systemMessage;
  assert.ok(text.includes(MARKER));
  assert.match(text, /posh command is not on PATH/);
});

test('Antigravity PreInvocation switches shared modes on turn start and gates follow-up invocations', async () => {
  const cwd = project('Gemfile.lock');
  const invoke = (lastUserInput, extra = {}) =>
    runAntigravity('PreInvocation', cwd, { invocationNum: 0, lastUserInput, ...extra });

  const off = await invoke('/posh off');
  assert.deepEqual(Object.keys(off), ['injectSteps']);
  assert.deepEqual(Object.keys(off.injectSteps[0]), ['systemMessage']);
  assert.deepEqual(Object.keys(off.injectSteps[0].systemMessage), ['systemMessage']);
  const offText = off.injectSteps[0].systemMessage.systemMessage;
  assert.equal(offText, 'POSH is now off. Stop following earlier POSH instructions until the user turns it back on. Confirm in one short line.');
  assert.equal(fs.readFileSync(modeFile, 'utf8'), 'off\n');
  assert.equal(await runAntigravity('SessionStart', cwd), null);
  assert.equal(await runAntigravity('PreToolUse', cwd, {
    toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } },
  }), null);

  // Retired auto mode leaves saved mode off and does not inject the ruleset.
  const retired = (await invoke('/posh auto')).injectSteps[0].systemMessage.systemMessage;
  assert.equal(retired, 'POSH auto mode was removed. Tell the user to choose on or off; no mode was changed.');
  assert.equal(fs.readFileSync(modeFile, 'utf8'), 'off\n');

  // Proto3 JSON may omit default scalar 0 for invocationNum.
  const fb = await runAntigravity('PreInvocation', cwd, { lastUserInput: '/posh:posh feedback' });
  const fbText = fb.injectSteps[0].systemMessage.systemMessage;
  assert.match(fbText, /POSH feedback mode is now on/);
  assert.match(fbText, /Confirm in one short line\.\n\n# POSH:/);
  assert.ok(fbText.includes(FEEDBACK));
  assert.equal(fs.readFileSync(modeFile, 'utf8'), 'feedback\n');

  const on = (await invoke('/posh')).injectSteps[0].systemMessage.systemMessage;
  assert.match(on, /Stop adding the POSH feedback section/);
  assert.match(on, /Confirm in one short line\.\n\n# POSH:/);
  assert.ok(!on.includes(FEEDBACK));
  assert.equal(fs.readFileSync(modeFile, 'utf8'), 'on\n');

  // Follow-up invocations in the same turn and invalid invocationNum values are ignored.
  for (const invocationNum of [1, 2, null, '0']) {
    assert.equal(await runAntigravity('PreInvocation', cwd, { invocationNum, lastUserInput: '/posh off' }), null);
    assert.equal(fs.readFileSync(modeFile, 'utf8'), 'on\n');
  }
});

test('Antigravity PreInvocation accepts all command aliases, trims whitespace, and ignores ordinary prompts', async () => {
  const cwd = project('Gemfile');
  for (const alias of ['/posh', '/posh:posh', '$posh', '$posh:posh', '@posh']) {
    const out = await runAntigravity('PreInvocation', cwd, { invocationNum: 0, lastUserInput: `  ${alias}\t\toff  ` });
    assert.match(out.injectSteps[0].systemMessage.systemMessage, /POSH is now off/, alias);
    assert.equal(fs.readFileSync(modeFile, 'utf8'), 'off\n');
    fs.rmSync(modeFile);
  }
  for (const input of [
    { invocationNum: 0, lastUserInput: 'hello' },
    { invocationNum: 0, lastUserInput: 'posh off' },
    { invocationNum: 0, lastUserInput: 'fix the app' },
    { invocationNum: 0, lastUserInput: 'please /posh off' },
    { invocationNum: 0, lastUserInput: '/posh how does has_many work' },
    { invocationNum: 0, lastUserInput: '/posh $(touch pwned)' },
    { invocationNum: 0, lastUserInput: null },
    { invocationNum: 0, lastUserInput: 42 },
  ]) {
    assert.equal(await runAntigravity('PreInvocation', cwd, input), null, JSON.stringify(input));
    assert.equal(fs.existsSync(modeFile), false);
  }
  assert.equal(fs.existsSync(path.join(cwd, 'pwned')), false);
});

test('Antigravity PreInvocation reports failed mode saves without injecting the requested mode', async ({ onTestFinished }) => {
  const cwd = project('Gemfile');
  fs.mkdirSync(modeFile, { recursive: true });
  onTestFinished(() => fs.rmdirSync(modeFile));
  const out = await runAntigravity('PreInvocation', cwd, { invocationNum: 0, lastUserInput: '/posh feedback' });
  const text = out.injectSteps[0].systemMessage.systemMessage;
  assert.equal(text, 'Could not save the POSH mode. Tell the user the save failed; do not confirm a mode change.');
});

test('Antigravity PreToolUse maps all file, search, command, and web tools to strict protojson deny', async () => {
  const cwd = project('Gemfile.lock');
  const nonRuby = project('package.json');
  const gemFile = `${gemDir('kamal', '2.12.0')}/lib/kamal.rb`;
  const dotBundleFile = './.bundle/ruby/4.0.0/gems/kamal-2.12.0/lib/kamal.rb';
  const relativeGemDir = 'vendor/bundle/ruby/3.4.0/gems/kamal-2.12.0/lib';

  for (const [label, dir, toolCall, expectedRef] of [
    ['read_file', cwd, { name: 'read_file', args: { Path: gemFile } }, /gem:kamal 2\.12\.0/],
    ['read_file .bundle', cwd, { name: 'read_file', args: { Path: dotBundleFile } }, /gem:kamal 2\.12\.0/],
    ['view_file', cwd, { name: 'view_file', args: { AbsolutePath: gemFile } }, /gem:kamal 2\.12\.0/],
    ['grep_search', cwd, { name: 'grep_search', args: { SearchPath: relativeGemDir, Query: 'registry' } }, /gem:kamal 2\.12\.0/],
    ['find_by_name with pattern', cwd, { name: 'find_by_name', args: { SearchDirectory: relativeGemDir, Pattern: '*.rb' } }, /gem:kamal 2\.12\.0/],
    ['find_by_name pattern only', cwd, { name: 'find_by_name', args: { Pattern: '**/.bundle/ruby/4.0.0/gems/kamal-2.12.0/lib/**/*.rb' } }, /gem:kamal 2\.12\.0/],
    ['find_by_name directory only', cwd, { name: 'find_by_name', args: { SearchDirectory: relativeGemDir } }, /gem:kamal 2\.12\.0/],
    ['list_dir', cwd, { name: 'list_dir', args: { DirectoryPath: relativeGemDir } }, /gem:kamal 2\.12\.0/],
    ['run_command', cwd, { name: 'run_command', args: { CommandLine: 'bundle show kamal' } }, /gem:kamal 2\.12\.0/],
    ['run_command with absolute Cwd', nonRuby, { name: 'run_command', args: { CommandLine: 'bundle show kamal', Cwd: cwd } }, /gem:kamal 2\.12\.0/],
    ['run_command with relative Cwd', path.dirname(cwd), { name: 'run_command', args: { CommandLine: 'bundle show kamal', Cwd: path.basename(cwd) } }, /gem:kamal 2\.12\.0/],
    ['read_url_content', cwd, { name: 'read_url_content', args: { Url: 'https://rubydoc.info/gems/kamal/Kamal' } }, /gem:kamal 2\.12\.0/],
    ['open_browser_url', cwd, { name: 'open_browser_url', args: { Url: 'https://rubydoc.info/gems/kamal/Kamal' } }, /gem:kamal 2\.12\.0/],
    ['search_web https query', cwd, { name: 'search_web', args: { query: 'https://rubydoc.info/gems/kamal/Kamal' } }, /gem:kamal 2\.12\.0/],
    ['search_web http query', cwd, { name: 'search_web', args: { query: 'http://rubydoc.info/gems/kamal' } }, /gem:kamal 2\.12\.0/],
    ['search_web uppercase scheme wins over domain', cwd, { name: 'search_web', args: { query: 'HTTPS://rubydoc.info/gems/kamal', domain: 'guides.rubyonrails.org' } }, /gem:kamal 2\.12\.0/],
    ['search_web unrelated URL query falls back to domain', cwd, { name: 'search_web', args: { query: 'https://example.com', domain: 'guides.rubyonrails.org' } }, /gem:rails 8\.1\.4\.1/],
    ['search_web bare domain', cwd, { name: 'search_web', args: { query: 'active record querying', domain: 'guides.rubyonrails.org' } }, /gem:rails 8\.1\.4\.1/],
    ['search_web scheme domain', cwd, { name: 'search_web', args: { query: 'active record querying', domain: 'https://api.rubyonrails.org' } }, /gem:rails 8\.1\.4\.1/],
    ['search_web embedded URL falls back to domain', cwd, { name: 'search_web', args: { query: 'see https://rubydoc.info/gems/kamal', domain: 'guides.rubyonrails.org' } }, /gem:rails 8\.1\.4\.1/],
    ['search_web non-string query falls back to domain', cwd, { name: 'search_web', args: { query: ['https://rubydoc.info/gems/kamal'], domain: 'guides.rubyonrails.org' } }, /gem:rails 8\.1\.4\.1/],
    ['run_command ignores non-string Cwd and uses payload cwd', cwd, { name: 'run_command', args: { CommandLine: 'bundle show kamal', Cwd: null } }, /gem:kamal 2\.12\.0/],
  ]) {
    const out = await runAntigravity('PreToolUse', dir, { toolCall }, {
      POSH_HOOK_DECISION: 'ask',
      FAKE_POSH_PROJECT_JSON: JSON.stringify(cwd),
    });
    assert.deepEqual(Object.keys(out), ['decision', 'reason'], label);
    assert.equal(out.decision, 'deny', label);
    assert.match(out.reason, expectedRef, label);
    assert.ok(out.reason.includes(`"project":${JSON.stringify(cwd)}`), label);
  }
});

test('Antigravity grep_search without SearchPath uses cwd inside an installed gem', async () => {
  const root = project('Gemfile.lock');
  const gemCwd = path.join(root, '.bundle/ruby/4.0.0/gems/kamal-2.12.0');
  fs.mkdirSync(gemCwd, { recursive: true });
  const out = await runAntigravity('PreToolUse', gemCwd, {
    toolCall: { name: 'grep_search', args: { Query: 'perform' } },
  }, { FAKE_POSH_PROJECT_JSON: JSON.stringify(root) });
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /gem:kamal/);
});

test('Antigravity retries are per project and conversation and use PLUGIN_DATA', async () => {
  const data = fs.mkdtempSync(path.join(tmp, 'agy-retries-'));
  const call = (cwd, conversationId) => runAntigravity('PreToolUse', cwd, {
    conversationId,
    toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } },
  }, { PLUGIN_DATA: data });
  for (const cwd of [project('Gemfile.lock'), project('Gemfile.lock')]) {
    for (const conv of ['conv-1', 'conv-2']) {
      assert.equal((await call(cwd, conv)).decision, 'deny');
      assert.equal(await call(cwd, conv), null);
    }
  }
  const markers = fs.readdirSync(path.join(data, 'nudged'));
  assert.equal(markers.length, 4);
  assert.ok(markers.every((marker) => marker.startsWith('antigravity-')));
});

test('Antigravity ignores ordinary calls, malformed payloads, prototype keys, and unsafe conversation IDs', async () => {
  const cwd = project('Gemfile.lock');
  const gemCwd = path.join(cwd, '.bundle/ruby/4.0.0/gems/kamal-2.12.0');
  fs.mkdirSync(gemCwd, { recursive: true });
  const gemFile = `${gemDir('kamal', '2.12.0')}/lib/kamal.rb`;
  for (const [dir, input] of [
    [cwd, 'not json'],
    [cwd, 'null'],
    [cwd, '[]'],
    [cwd, '{}'],
    [cwd, { toolCall: null }],
    [cwd, { toolCall: { name: 'read_file', args: null } }],
    [cwd, { toolCall: { name: 'read_file', args: { Path: './.bundle/config' } } }],
    [cwd, { toolCall: { name: 'read_file', args: { file_path: gemFile } } }],
    [cwd, { toolCall: { name: 'edit_file', args: { Path: gemFile } } }],
    [cwd, { toolCall: { name: 'toString', args: { Path: gemFile } } }],
    [gemCwd, { toolCall: { name: 'grep_search', args: 'not an object' } }],
    [gemCwd, { toolCall: { name: 'grep_search', args: [] } }],
    [cwd, { toolCall: { name: 'run_command', args: { CommandLine: 'echo bundle show kamal' } } }],
    [project('package.json'), { toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal', Cwd: 42 } } }],
    [cwd, { toolCall: { name: 'search_web', args: { query: 'kamal private registry' } } }],
    [cwd, { toolCall: { name: 'search_web', args: { query: 'kamal', domain: '' } } }],
    [cwd, { toolCall: { name: 'search_web', args: { query: 'kamal', domain: ['guides.rubyonrails.org'] } } }],
    [cwd, { toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } }, conversationId: null }],
    [cwd, { toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } }, conversationId: 42 }],
    [cwd, { toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } }, conversationId: {} }],
    [cwd, { toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } }, conversationId: '' }],
    [cwd, { toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } }, conversationId: '../../escape' }],
  ]) {
    assert.equal(await runAntigravity('PreToolUse', dir, input, {
      FAKE_POSH_PROJECT_JSON: JSON.stringify(cwd),
    }), null, JSON.stringify(input));
  }
});

test('Antigravity honors off mode, exact project matching, missing POSH, and unwritable PLUGIN_DATA', async () => {
  const cwd = project('Gemfile.lock');
  const input = { toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } } };
  const bin = fs.mkdtempSync(path.join(tmp, 'agy-no-posh-'));
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  for (const env of [
    { FAKE_POSH_PROJECT_JSON: JSON.stringify(project('Gemfile.lock')) },
    { FAKE_POSH_RESPONSE: 'not json' },
    { PATH: `${bin}:/usr/bin:/bin` },
    { PLUGIN_DATA: path.join(cwd, 'Gemfile.lock/cannot-write') },
  ]) assert.equal(await runAntigravity('PreToolUse', cwd, input, env), null);
  runHook('UserPromptSubmit', cwd, prompt('/posh off'));
  assert.equal(await runAntigravity('PreToolUse', cwd, input), null);
  assert.equal(await runAntigravity('PreToolUse', project(), input), null);
});

test('Antigravity ignores unsupported event names', async () => {
  const cwd = project('Gemfile.lock');
  const input = {
    invocationNum: 0,
    lastUserInput: '/posh off',
    toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } },
  };
  assert.equal(await runAntigravity('PostToolUse', cwd, input), null);
  assert.equal(await runAntigravity('PostInvocation', cwd, input), null);
  assert.equal(await runAntigravity('Stop', cwd, input), null);
  assert.equal(fs.existsSync(modeFile), false);
});

test('Antigravity manifest commands and direct adapter return identical protojson responses', async () => {
  const cwd = project('Gemfile.lock');
  for (const [event, input] of [
    ['SessionStart', {}],
    ['PreInvocation', { invocationNum: 0, lastUserInput: '/posh:posh feedback' }],
    ['PreToolUse', { toolCall: { name: 'run_command', args: { CommandLine: 'bundle show kamal' } } }],
  ]) {
    assert.deepEqual(await runAntigravity(event, cwd, input), runAntigravityProcess(event, cwd, input));
  }
});
