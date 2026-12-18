import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectAgyTrace, inspectClaudeTrace, inspectCodexTrace } from './evidence.mjs';

const poshPluginId = 'posh@skatkov';
const isolatedCodexFlags = ['--disable', 'apps', '--disable', 'remote_plugin', '--disable', 'memories'];
const realHome = os.homedir();

export const judgeSchemaObj = {
  type: 'object',
  properties: { pass: { type: 'boolean' }, reason: { type: 'string' } },
  required: ['pass', 'reason'],
  additionalProperties: false,
};

export const canonicalArms = ['baseline', 'baseline-web', 'posh-mcp-only', 'posh', 'context7', 'githits'];

export function normalizeArm(name) {
  return name === 'posh-plugin' ? 'posh' : name;
}

export function executeSync(program, args, { cwd, env = process.env, timeout = 60, allowFail = false } = {}) {
  const result = spawnSync(program, args, {
    cwd, env, timeout: timeout * 1000, killSignal: 'SIGKILL',
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (!allowFail && (result.error || result.status !== 0)) {
    const detail = result.error?.message || result.signal || `exit ${result.status}`;
    const diagnostic = result.stderr?.trim() || result.stdout?.trim();
    throw new Error(`${program} failed (${detail}). ${diagnostic || ''}`.trim());
  }
  return { status: result.status, stdout: result.stdout?.trim() ?? '', stderr: result.stderr?.trim() ?? '' };
}

export function executeAsync(program, args, { cwd, env = process.env, timeout = 240, log } = {}) {
  return new Promise((resolve, reject) => {
    let stdoutFd = null;
    let stderrFd = null;
    const closeFds = () => {
      if (stdoutFd !== null) { fs.closeSync(stdoutFd); stdoutFd = null; }
      if (stderrFd !== null) { fs.closeSync(stderrFd); stderrFd = null; }
    };
    let child;
    try {
      if (log) {
        stdoutFd = fs.openSync(`${log}.jsonl`, 'w');
        stderrFd = fs.openSync(`${log}.stderr`, 'w');
      }
      child = spawn(program, args, {
        cwd, env,
        stdio: ['ignore', stdoutFd ?? 'pipe', stderrFd ?? 'pipe'],
      });
    } catch (error) {
      closeFds();
      reject(new Error(`${program} failed (${error.message})`));
      return;
    }

    let stdout = '';
    let stderr = '';
    if (!log) {
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout * 1000);

    const cleanup = () => {
      clearTimeout(timer);
      closeFds();
    };

    child.on('error', (error) => {
      cleanup();
      reject(new Error(`${program} failed (${error.message})`));
    });
    child.on('close', (code, signal) => {
      cleanup();
      if (code !== 0) {
        const detail = timedOut ? `timeout after ${timeout}s` : (signal || `exit ${code}`);
        const diagnostic = log ? `See ${log}.stderr` : (stderr.trim() || stdout.trim());
        reject(new Error(`${program} failed (${detail}). ${diagnostic || ''}`.trim()));
        return;
      }
      resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

export function buildJobEnv(home, { codexHome, isolateGems = false } = {}) {
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_STATE_HOME: path.join(home, '.local/state'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
  };
  if (codexHome) env.CODEX_HOME = codexHome;
  if (isolateGems) {
    const emptyGems = path.join(home, '.empty-gems');
    fs.mkdirSync(emptyGems, { recursive: true });
    env.GEM_HOME = emptyGems;
    env.GEM_PATH = emptyGems;
  }
  return env;
}

export function symlinkPoshStores(home) {
  for (const kind of ['share', 'state']) {
    const source = path.join(realHome, '.local', kind, 'posh');
    if (!fs.existsSync(source)) {
      throw new Error(`Missing ${source}; install, activate, and sync POSH first.`);
    }
    const parent = path.join(home, '.local', kind);
    fs.mkdirSync(parent, { recursive: true });
    const target = path.join(parent, 'posh');
    if (!fs.existsSync(target)) fs.symlinkSync(source, target);
  }
}

function symlinkGitHitsConfig(home) {
  const realGitHits = path.join(realHome, '.config', 'githits');
  if (!fs.existsSync(realGitHits)) return;
  fs.mkdirSync(path.join(home, '.config'), { recursive: true });
  const target = path.join(home, '.config', 'githits');
  if (!fs.existsSync(target)) fs.symlinkSync(realGitHits, target);
}

function symlinkAgyCli(home) {
  const realAgyCli = path.join(realHome, '.gemini', 'antigravity-cli');
  if (!fs.existsSync(realAgyCli)) {
    throw new Error(`Missing ${realAgyCli}; sign in to Antigravity CLI first.`);
  }
  const parent = path.join(home, '.gemini');
  fs.mkdirSync(parent, { recursive: true });
  const target = path.join(parent, 'antigravity-cli');
  if (!fs.existsSync(target)) fs.symlinkSync(realAgyCli, target);
}

export function preflightPosh(seedProject, requiredDocsets, temp) {
  const home = path.join(temp, 'posh-preflight-home');
  symlinkPoshStores(home);
  const { stdout } = executeSync('posh', ['docsets', '--json', '--project', seedProject], {
    cwd: seedProject, env: buildJobEnv(home),
  });
  const result = JSON.parse(stdout);
  if (result.ok !== true || !Array.isArray(result.data)) {
    throw new Error('POSH preflight failed: posh docsets did not return ok=true (check activation).');
  }
  const missing = requiredDocsets.filter((req) => {
    const row = result.data.find((item) => item.ref === req.ref && item.version === req.version);
    return !row || !Array.isArray(row.kinds) || !row.kinds.includes(req.kind);
  });
  if (missing.length) {
    throw new Error(`POSH preflight missing docsets: ${missing.map((r) => `${r.ref}@${r.version} (${r.kind})`).join(', ')}`);
  }
}

function preflightGitHits(repo) {
  if (process.env.GITHITS_API_TOKEN) return 'env:GITHITS_API_TOKEN';
  const check = executeSync('npx', ['-y', 'githits', 'auth', 'status'], { cwd: repo, allowFail: true, timeout: 60 });
  if (check.status !== 0 || /Not authenticated/i.test(`${check.stdout}\n${check.stderr}`)) {
    throw new Error('GitHits is not authenticated. Run `npx -y githits login` or export GITHITS_API_TOKEN.');
  }
  return 'local-auth';
}

function requireContext7Auth(allowUnauthContext7) {
  const hasKey = Boolean(process.env.CONTEXT7_API_KEY);
  if (!hasKey && !allowUnauthContext7) {
    throw new Error('Context7 requires CONTEXT7_API_KEY (or pass --allow-unauthenticated-context7).');
  }
  return hasKey;
}

function parseJsonGrade(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const grade = JSON.parse(cleaned);
  if (!grade || typeof grade.pass !== 'boolean' || typeof grade.reason !== 'string') {
    throw new Error(`Invalid quality grade from judge: ${cleaned.slice(0, 200)}`);
  }
  return grade;
}

const codexDriver = {
  name: 'codex',
  serial: false,
  defaultModel: 'gpt-6.2-sol',
  defaultJudgeModel: (model) => model,
  version: () => executeSync('codex', ['--version']).stdout,
  resolveAuth() {
    const authPath = path.join(process.env.CODEX_HOME || path.join(realHome, '.codex'), 'auth.json');
    if (!fs.existsSync(authPath) && !process.env.OPENAI_API_KEY && !process.env.CODEX_API_KEY) {
      throw new Error('Codex needs ~/.codex/auth.json or OPENAI_API_KEY/CODEX_API_KEY');
    }
    return authPath;
  },
  setupArm(arm, armHome, { repo, temp, operatorAuth, allowUnauthContext7 }) {
    const codexHome = path.join(armHome, '.codex');
    fs.mkdirSync(codexHome, { mode: 0o700, recursive: true });
    if (fs.existsSync(operatorAuth)) fs.copyFileSync(operatorAuth, path.join(codexHome, 'auth.json'));
    const env = buildJobEnv(armHome, { codexHome });

    if (arm === 'baseline') return { armHome, codexHome };
    if (arm === 'baseline-web') return { armHome, codexHome, allowWeb: true };
    if (arm === 'posh-mcp-only') {
      executeSync('codex', ['mcp', 'add', 'docs', '--', 'posh', 'mcp'], { cwd: repo, env });
      return { armHome, codexHome, linkPoshStores: true };
    }
    if (arm === 'posh') {
      const market = path.join(temp, 'posh-market');
      const manifests = path.join(market, '.agents/plugins');
      const plugin = path.join(market, 'posh');
      fs.mkdirSync(manifests, { recursive: true });
      fs.mkdirSync(plugin, { recursive: true });
      for (const entry of ['.codex-plugin', '.mcp.json', 'hooks', 'shared', 'skills', 'icon.png']) {
        fs.cpSync(path.join(repo, entry), path.join(plugin, entry), { recursive: true });
      }
      const manifest = JSON.parse(fs.readFileSync(path.join(repo, '.agents/plugins/marketplace.json'), 'utf8'));
      const item = manifest.plugins.find(({ name }) => name === 'posh');
      item.source = { source: 'local', path: './posh' };
      manifest.plugins = [item];
      fs.writeFileSync(path.join(manifests, 'marketplace.json'), JSON.stringify(manifest));
      executeSync('codex', ['plugin', 'marketplace', 'add', ...isolatedCodexFlags, market], { cwd: temp, env });
      const { stdout } = executeSync('codex', ['plugin', 'add', ...isolatedCodexFlags, '--json', poshPluginId], { cwd: temp, env });
      const installed = JSON.parse(stdout);
      if (installed.pluginId !== poshPluginId) throw new Error('Codex installed an unexpected POSH plugin');
      return { armHome, codexHome, version: installed.version, bypassHookTrust: true, linkPoshStores: true };
    }
    if (arm === 'githits') {
      const authMode = preflightGitHits(repo);
      executeSync('npx', ['-y', 'githits', 'init', '--install-agents', 'codex-cli', '--guidance', '--skip-login', '--json'], {
        cwd: repo, env, timeout: 120,
      });
      const configPath = path.join(codexHome, 'config.toml');
      let config = fs.readFileSync(configPath, 'utf8');
      if (!config.includes('env_vars')) {
        config = config.replace(
          /(\[mcp_servers\.githits\][\s\S]*?)(\n\[|$)/,
          (_, section, tail) => `${section.trimEnd()}\nenv_vars = ["GITHITS_API_TOKEN", "GITHITS_AUTH_STORAGE", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"]\n${tail}`,
        );
        fs.writeFileSync(configPath, config, { mode: 0o600 });
      }
      return { armHome, codexHome, authMode, agentsDir: path.join(armHome, '.agents'), linkGitHitsConfig: true };
    }
    if (arm === 'context7') {
      const hasKey = requireContext7Auth(allowUnauthContext7);
      executeSync('npx', ['-y', 'ctx7', 'setup', '--codex', '--mcp', '--api-key', 'ctx7-placeholder', '-y'], {
        cwd: repo, env, timeout: 120,
      });
      const configPath = path.join(codexHome, 'config.toml');
      const config = fs.readFileSync(configPath, 'utf8');
      const headerBlock = /\n?\[mcp_servers\.context7\.http_headers\]\nAuthorization\s*=\s*"Bearer ctx7-placeholder"\n?/;
      if (!headerBlock.test(config)) throw new Error(`Unexpected Context7 config.toml layout:\n${config}`);
      fs.writeFileSync(
        configPath,
        config.replace(headerBlock, hasKey ? '\nbearer_token_env_var = "CONTEXT7_API_KEY"\n' : '\n'),
        { mode: 0o600 },
      );
      return { armHome, codexHome, authMode: hasKey ? 'env:CONTEXT7_API_KEY' : 'anonymous', agentsDir: path.join(armHome, '.agents') };
    }
    throw new Error(`Unsupported Codex arm: ${arm}`);
  },
  async run({ cwd, jobHome, setup, prompt, model, timeout, log, allowWeb, editable, isolateGems }) {
    if (setup.linkPoshStores) symlinkPoshStores(jobHome);
    if (setup.linkGitHitsConfig) symlinkGitHitsConfig(jobHome);
    if (setup.agentsDir && fs.existsSync(setup.agentsDir)) {
      fs.cpSync(setup.agentsDir, path.join(jobHome, '.agents'), { recursive: true });
    }
    const finalPath = `${log}.answer`;
    const webMode = allowWeb || setup.allowWeb ? 'live' : 'disabled';
    const args = [
      'exec', '--json', '--skip-git-repo-check', ...isolatedCodexFlags, '--model', model,
      '--sandbox', editable ? 'workspace-write' : 'read-only',
      '-c', 'approval_policy=never',
      '-c', `web_search="${webMode}"`,
      '--output-last-message', finalPath,
    ];
    if (setup.bypassHookTrust) args.push('--dangerously-bypass-hook-trust');
    const start = performance.now();
    await executeAsync('codex', [...args, prompt], {
      cwd, env: buildJobEnv(jobHome, { codexHome: setup.codexHome, isolateGems }), timeout, log,
    });
    const elapsedMs = Math.round(performance.now() - start);
    const answer = fs.readFileSync(finalPath, 'utf8').trim();
    if (!answer) throw new Error('Codex produced an empty final answer');
    const events = fs.readFileSync(`${log}.jsonl`, 'utf8');
    const firstLine = events.split('\n').find((line) => line.trim());
    const thread = firstLine ? JSON.parse(firstLine) : null;
    if (!thread || thread.type !== 'thread.started' || !/^[\da-f-]+$/i.test(thread.thread_id)) {
      throw new Error('Codex did not report a thread ID');
    }
    const sessions = path.join(setup.codexHome, 'sessions');
    const sessionFile = fs.readdirSync(sessions, { recursive: true }).find((n) => n.endsWith(`-${thread.thread_id}.jsonl`));
    if (!sessionFile) throw new Error('Codex session transcript is missing');
    const session = fs.readFileSync(path.join(sessions, sessionFile), 'utf8');
    fs.writeFileSync(`${log}.session.jsonl`, session);
    const { evidence, usage } = inspectCodexTrace(events, session);
    return { answer, elapsedMs, evidence, usage, costUsd: null, canonicalModel: null };
  },
  async judge({ jobDir, model, log, judgePrompt, judgeSchemaFile, operatorAuth }) {
    const judgeJob = path.join(jobDir, 'judge');
    const judgeCodexHome = path.join(judgeJob, '.codex');
    fs.mkdirSync(judgeCodexHome, { mode: 0o700, recursive: true });
    if (fs.existsSync(operatorAuth)) fs.copyFileSync(operatorAuth, path.join(judgeCodexHome, 'auth.json'));
    const finalPath = `${log}.judge.answer`;
    await executeAsync('codex', [
      'exec', '--json', '--skip-git-repo-check', ...isolatedCodexFlags, '--model', model,
      '--sandbox', 'read-only', '-c', 'approval_policy=never', '-c', 'web_search="disabled"',
      '--ephemeral', '--output-schema', judgeSchemaFile, '--output-last-message', finalPath, judgePrompt,
    ], { cwd: judgeJob, env: buildJobEnv(judgeJob, { codexHome: judgeCodexHome }), timeout: 120, log: `${log}.judge` });
    return parseJsonGrade(fs.readFileSync(finalPath, 'utf8'));
  },
};

const claudeDriver = {
  name: 'claude',
  serial: true, // Preserve single-use OAuth refresh tokens across turns.
  defaultModel: 'opus',
  defaultJudgeModel: () => 'sonnet',
  version: () => executeSync('claude', ['--version']).stdout,
  resolveAuth() {
    const credsPath = path.join(realHome, '.claude', '.credentials.json');
    if (!fs.existsSync(credsPath) && !process.env.ANTHROPIC_API_KEY) {
      throw new Error('Claude Code needs ~/.claude/.credentials.json or ANTHROPIC_API_KEY');
    }
    return credsPath;
  },
  setupArm(arm, armHome, { repo, allowUnauthContext7 }) {
    fs.mkdirSync(path.join(armHome, '.claude'), { mode: 0o700, recursive: true });
    if (arm === 'baseline') return { armHome };
    if (arm === 'baseline-web') return { armHome, allowWeb: true };
    if (arm === 'posh-mcp-only') {
      fs.writeFileSync(path.join(armHome, '.claude.json'), JSON.stringify({
        mcpServers: { docs: { type: 'stdio', command: 'posh', args: ['mcp'], env: {} } },
      }, null, 2), { mode: 0o600 });
      return { armHome, linkPoshStores: true };
    }
    if (arm === 'posh') return { armHome, pluginDir: repo, linkPoshStores: true };
    if (arm === 'githits') {
      const authMode = preflightGitHits(repo);
      executeSync('npx', ['-y', 'githits', 'init', '--install-agents', 'claude-code', '--guidance', '--skip-login', '--json'], {
        cwd: repo, env: buildJobEnv(armHome), timeout: 120,
      });
      const claudeJsonPath = path.join(armHome, '.claude.json');
      const cfg = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
      if (process.env.GITHITS_API_TOKEN && cfg.mcpServers?.githits) {
        cfg.mcpServers.githits.env = { ...(cfg.mcpServers.githits.env ?? {}), GITHITS_API_TOKEN: process.env.GITHITS_API_TOKEN };
        fs.writeFileSync(claudeJsonPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
      }
      return { armHome, authMode, linkGitHitsConfig: true };
    }
    if (arm === 'context7') {
      const hasKey = requireContext7Auth(allowUnauthContext7);
      executeSync('npx', ['-y', 'ctx7', 'setup', '--claude', '--mcp', '--api-key', hasKey ? process.env.CONTEXT7_API_KEY : 'ctx7-placeholder', '-y'], {
        cwd: repo, env: buildJobEnv(armHome), timeout: 120,
      });
      const claudeJsonPath = path.join(armHome, '.claude.json');
      if (!hasKey) {
        const cfg = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
        if (cfg.mcpServers?.context7?.headers) delete cfg.mcpServers.context7.headers;
        fs.writeFileSync(claudeJsonPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
      } else {
        fs.chmodSync(claudeJsonPath, 0o600);
      }
      return { armHome, authMode: hasKey ? 'env:CONTEXT7_API_KEY' : 'anonymous' };
    }
    throw new Error(`Unsupported Claude arm: ${arm}`);
  },
  async run({ cwd, jobHome, setup, prompt, model, timeout, log, allowWeb, allowBash, editable, isolateGems, operatorAuth }) {
    fs.mkdirSync(path.join(jobHome, '.claude'), { mode: 0o700, recursive: true });
    if (fs.existsSync(operatorAuth)) {
      fs.symlinkSync(operatorAuth, path.join(jobHome, '.claude', '.credentials.json'));
    }
    if (fs.existsSync(path.join(setup.armHome, '.claude.json'))) {
      fs.copyFileSync(path.join(setup.armHome, '.claude.json'), path.join(jobHome, '.claude.json'));
      fs.chmodSync(path.join(jobHome, '.claude.json'), 0o600);
    }
    for (const entry of ['CLAUDE.md', 'rules', 'skills']) {
      const src = path.join(setup.armHome, '.claude', entry);
      if (fs.existsSync(src)) fs.cpSync(src, path.join(jobHome, '.claude', entry), { recursive: true });
    }
    if (setup.linkPoshStores) symlinkPoshStores(jobHome);
    if (setup.linkGitHitsConfig) symlinkGitHitsConfig(jobHome);

    const disallowed = [];
    if (!allowBash) disallowed.push('Bash');
    if (!allowWeb && !setup.allowWeb) disallowed.push('WebSearch', 'WebFetch');
    if (!editable) disallowed.push('Edit', 'Write', 'NotebookEdit');

    const args = [
      '-p', prompt, '--model', model, '--output-format', 'stream-json', '--verbose',
      '--permission-mode', 'bypassPermissions', '--no-session-persistence',
    ];
    if (disallowed.length) args.push('--disallowedTools', disallowed.join(','));
    if (setup.pluginDir) args.push('--plugin-dir', setup.pluginDir);

    const start = performance.now();
    await executeAsync('claude', args, { cwd, env: buildJobEnv(jobHome, { isolateGems }), timeout, log });
    const elapsedMs = Math.round(performance.now() - start);
    const parsed = inspectClaudeTrace(fs.readFileSync(`${log}.jsonl`, 'utf8'));
    if (!parsed.answer) throw new Error('Claude Code produced an empty final answer');
    fs.writeFileSync(`${log}.answer`, `${parsed.answer}\n`);
    return { ...parsed, elapsedMs };
  },
  async judge({ jobDir, model, log, judgePrompt, operatorAuth }) {
    const judgeHome = path.join(jobDir, 'judge');
    fs.mkdirSync(path.join(judgeHome, '.claude'), { mode: 0o700, recursive: true });
    if (fs.existsSync(operatorAuth)) fs.symlinkSync(operatorAuth, path.join(judgeHome, '.claude', '.credentials.json'));
    const { stdout } = await executeAsync('claude', [
      '-p', judgePrompt, '--model', model, '--output-format', 'json',
      '--json-schema', JSON.stringify(judgeSchemaObj), '--tools', '', '--no-session-persistence',
    ], { cwd: judgeHome, env: buildJobEnv(judgeHome), timeout: 120 });
    fs.writeFileSync(`${log}.judge.json`, `${stdout}\n`);
    const parsed = JSON.parse(stdout);
    const grade = parsed.structured_output ?? parseJsonGrade(parsed.result);
    if (!grade || typeof grade.pass !== 'boolean' || typeof grade.reason !== 'string') {
      throw new Error(`Invalid quality grade from Claude judge: ${stdout.slice(0, 200)}`);
    }
    return grade;
  },
};

function writeAgyPlugin(pluginsRoot, name, { mcpConfig, rulesText, rulesFile, skillsSrc, skillsSubdir = '' }) {
  const dir = path.join(pluginsRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ name }, null, 2));
  fs.writeFileSync(path.join(dir, 'mcp_config.json'), JSON.stringify(mcpConfig, null, 2), { mode: 0o600 });
  if (rulesText !== undefined || rulesFile) {
    fs.mkdirSync(path.join(dir, 'rules'), { recursive: true });
    if (rulesText !== undefined) fs.writeFileSync(path.join(dir, 'rules/AGENTS.md'), rulesText);
    else fs.copyFileSync(rulesFile, path.join(dir, 'rules/AGENTS.md'));
  }
  if (skillsSrc) {
    const dest = path.join(dir, 'skills', skillsSubdir);
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(skillsSrc, dest, { recursive: true });
  }
}

const agyDriver = {
  name: 'agy',
  serial: false,
  defaultModel: 'claude-opus-5-5-medium',
  defaultJudgeModel: () => 'gemini-4-carbon-medium',
  version: () => executeSync('agy', ['--version']).stdout,
  resolveAuth: () => '',
  setupArm(arm, armHome, { repo, allowUnauthContext7 }) {
    const pluginsRoot = path.join(armHome, 'workspace-plugins');
    if (arm === 'baseline' || arm === 'baseline-web') return { armHome, pluginsRoot: null };

    const poshMcp = { mcpServers: { docs: { command: 'posh', args: ['mcp'] } } };
    if (arm === 'posh-mcp-only') {
      writeAgyPlugin(pluginsRoot, 'posh-mcp', { mcpConfig: poshMcp });
      return { armHome, pluginsRoot, linkPoshStores: true };
    }
    if (arm === 'posh') {
      const pluginDir = path.join(pluginsRoot, 'posh');
      fs.mkdirSync(pluginDir, { recursive: true });
      for (const entry of ['.antigravity-plugin', 'hooks.json', 'mcp_config.json', 'hooks', 'shared', 'skills', 'icon.png']) {
        fs.cpSync(path.join(repo, entry), path.join(pluginDir, entry), { recursive: true });
      }
      return { armHome, pluginsRoot, linkPoshStores: true };
    }
    if (arm === 'context7') {
      const hasKey = requireContext7Auth(allowUnauthContext7);
      const stageProj = path.join(armHome, 'ctx7-stage-proj');
      const stageHome = path.join(armHome, 'ctx7-stage-home');
      fs.mkdirSync(stageProj, { recursive: true });
      fs.mkdirSync(stageHome, { recursive: true });
      executeSync('git', ['init', '-q'], { cwd: stageProj });
      executeSync('npx', ['-y', 'ctx7', 'setup', '--antigravity', '--mcp', '-p', '--api-key', hasKey ? process.env.CONTEXT7_API_KEY : 'ctx7-placeholder', '-y'], {
        cwd: stageProj, env: buildJobEnv(stageHome), timeout: 120,
      });
      const mcpConfig = JSON.parse(fs.readFileSync(path.join(stageHome, '.gemini/config/mcp_config.json'), 'utf8'));
      if (!hasKey && mcpConfig.mcpServers?.context7?.headers) delete mcpConfig.mcpServers.context7.headers;
      writeAgyPlugin(pluginsRoot, 'context7', {
        mcpConfig,
        rulesFile: path.join(stageProj, 'GEMINI.md'),
        skillsSrc: path.join(stageProj, '.agent/skills'),
      });
      return { armHome, pluginsRoot, authMode: hasKey ? 'env:CONTEXT7_API_KEY' : 'anonymous' };
    }
    if (arm === 'githits') {
      const authMode = preflightGitHits(repo);
      const stageHome = path.join(armHome, 'gh-stage-home');
      const stageCodex = path.join(stageHome, '.codex');
      fs.mkdirSync(stageCodex, { recursive: true });
      executeSync('npx', ['-y', 'githits', 'init', '--install-agents', 'codex-cli', '--guidance', '--skip-login', '--json'], {
        cwd: repo, env: buildJobEnv(stageHome, { codexHome: stageCodex }), timeout: 120,
      });
      const ghEnv = process.env.GITHITS_API_TOKEN ? { GITHITS_API_TOKEN: process.env.GITHITS_API_TOKEN } : {};
      writeAgyPlugin(pluginsRoot, 'githits', {
        mcpConfig: { mcpServers: { githits: { command: 'npx', args: ['-y', 'githits@latest', 'mcp', 'start'], env: ghEnv } } },
        rulesFile: path.join(stageCodex, 'AGENTS.md'),
        skillsSrc: path.join(stageHome, '.agents/skills'),
      });
      return { armHome, pluginsRoot, authMode, linkGitHitsConfig: true };
    }
    throw new Error(`Unsupported Antigravity arm: ${arm}`);
  },
  async run({ cwd, jobHome, setup, prompt, model, timeout, log, isolateGems }) {
    executeSync('git', ['init', '-q'], { cwd });
    if (setup.pluginsRoot && fs.existsSync(setup.pluginsRoot)) {
      fs.cpSync(setup.pluginsRoot, path.join(cwd, '.agents/plugins'), { recursive: true });
    }
    symlinkAgyCli(jobHome);
    if (setup.linkPoshStores) symlinkPoshStores(jobHome);
    if (setup.linkGitHitsConfig) symlinkGitHitsConfig(jobHome);
    const env = buildJobEnv(jobHome, { isolateGems });
    const start = performance.now();
    await executeAsync('agy', [
      '--print', prompt, '--model', model, '--output-format', 'stream-json',
      '--dangerously-skip-permissions', '--print-timeout', `${timeout}s`,
    ], { cwd, env, timeout: timeout + 30, log });
    const elapsedMs = Math.round(performance.now() - start);
    const parsed = inspectAgyTrace(fs.readFileSync(`${log}.jsonl`, 'utf8'));
    if (!parsed.answer) throw new Error('Antigravity produced an empty final answer');
    fs.writeFileSync(`${log}.answer`, `${parsed.answer}\n`);
    return { ...parsed, elapsedMs };
  },
  async judge({ jobDir, model, log, judgePrompt, judgeSchemaFile }) {
    const judgeDir = path.join(jobDir, 'judge');
    fs.mkdirSync(judgeDir, { recursive: true });
    executeSync('git', ['init', '-q'], { cwd: judgeDir });
    symlinkAgyCli(judgeDir);
    const { stdout } = await executeAsync('agy', [
      '--print', judgePrompt, '--model', model, '--output-format', 'json',
      '--json-schema', judgeSchemaFile, '--dangerously-skip-permissions', '--disable-slash-commands',
    ], { cwd: judgeDir, env: buildJobEnv(judgeDir), timeout: 120 });
    fs.writeFileSync(`${log}.judge.json`, `${stdout}\n`);
    return parseJsonGrade(JSON.parse(stdout).response);
  },
};

export const harnesses = { codex: codexDriver, claude: claudeDriver, agy: agyDriver };
