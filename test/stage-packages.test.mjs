import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, test } from 'vitest';
import { parse } from 'yaml';
import { repo } from './support/plugin-fixture.mjs';
import { stagePackages } from '../scripts/stage-packages.mjs';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posh-stage-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
});

test('stagePackages produces self-contained pi-posh and pi-durable-posh packages', async () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  const outDir = makeTempDir();

  const staged = stagePackages(outDir);
  assert.deepEqual(staged.map((pkg) => pkg.name), ['pi-posh', 'pi-durable-posh']);

  const piDir = path.join(outDir, 'pi-posh');
  const piPkg = JSON.parse(fs.readFileSync(path.join(piDir, 'package.json'), 'utf8'));
  assert.equal(piPkg.name, 'pi-posh');
  assert.equal(piPkg.version, rootPkg.version);
  assert.equal(piPkg.description, rootPkg.description);
  assert.equal(piPkg.license, rootPkg.license);
  assert.deepEqual(piPkg.repository, rootPkg.repository);
  assert.equal(piPkg.main, './pi/posh.mjs');
  assert.deepEqual(piPkg.exports, { '.': './pi/posh.mjs' });
  assert.deepEqual(piPkg.pi, { extensions: ['./pi/posh.mjs'] });
  assert.deepEqual(piPkg.files, ['pi/', 'shared/', 'skills/', 'CHANGELOG.md', 'LICENSE-POSH']);
  assert.equal(piPkg.dependencies, undefined);
  assert.equal(piPkg.peerDependencies, undefined);
  assert.ok(fs.existsSync(path.join(piDir, 'pi/posh.mjs')));
  assert.ok(fs.existsSync(path.join(piDir, 'shared/posh-tools.mjs')));
  assert.ok(fs.existsSync(path.join(piDir, 'skills/posh/SKILL.md')));
  assert.ok(fs.existsSync(path.join(piDir, 'README.md')));
  assert.ok(fs.existsSync(path.join(piDir, 'LICENSE')));
  assert.ok(!fs.existsSync(path.join(piDir, 'opencode')));
  assert.ok(!fs.existsSync(path.join(piDir, 'pi-durable')));

  const durableDir = path.join(outDir, 'pi-durable-posh');
  const durablePkg = JSON.parse(fs.readFileSync(path.join(durableDir, 'package.json'), 'utf8'));
  assert.equal(durablePkg.name, 'pi-durable-posh');
  assert.equal(durablePkg.version, rootPkg.version);
  assert.equal(durablePkg.main, './pi-durable/posh.mjs');
  assert.deepEqual(durablePkg.exports, { '.': './pi-durable/posh.mjs' });
  assert.equal(durablePkg.pi, undefined);
  assert.deepEqual(durablePkg.files, ['pi-durable/', 'shared/', 'skills/', 'CHANGELOG.md', 'LICENSE-POSH']);
  assert.equal(durablePkg.dependencies, undefined);
  assert.equal(durablePkg.peerDependencies, undefined);
  assert.ok(fs.existsSync(path.join(durableDir, 'pi-durable/posh.mjs')));
  assert.ok(!fs.existsSync(path.join(durableDir, 'pi')));
  assert.ok(!fs.existsSync(path.join(durableDir, 'opencode')));

  // Import both directly from the isolated staging tree to verify relative imports and skill reads.
  const piMod = await import(pathToFileURL(path.join(piDir, 'pi/posh.mjs')).href);
  assert.equal(typeof piMod.default, 'function');

  const durableMod = await import(pathToFileURL(path.join(durableDir, 'pi-durable/posh.mjs')).href);
  assert.equal(typeof durableMod.createPoshExtension, 'function');
  assert.equal(durableMod.default, durableMod.poshExtension);
  assert.equal(durableMod.poshExtension.tools.length, 6);
});

test('stagePackages clears stale files and rejects missing or repository-root paths', () => {
  const outDir = makeTempDir();
  const stale = path.join(outDir, 'pi-posh', 'stale.txt');
  fs.mkdirSync(path.dirname(stale), { recursive: true });
  fs.writeFileSync(stale, 'old');

  stagePackages(outDir);
  assert.ok(!fs.existsSync(stale));

  assert.throws(() => stagePackages(), /Usage:/);
  assert.throws(() => stagePackages(repo), /must differ from the repository root/);
});

test('publish workflow publishes opencode-posh, pi-posh, and pi-durable-posh', () => {
  const workflow = parse(fs.readFileSync(path.join(repo, '.github/workflows/publish.yml'), 'utf8'));
  assert.deepEqual(workflow.jobs.publish.strategy.matrix.package, [
    'opencode-posh',
    'pi-posh',
    'pi-durable-posh',
  ]);
});
