// Builds standalone npm package directories for pi-posh and pi-durable-posh
// from the repo root so each publishes without depending on opencode-posh.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sharedEntries = ['shared', 'skills', 'README.md', 'CHANGELOG.md', 'LICENSE', 'LICENSE-POSH'];

const packages = [
  {
    name: 'pi-posh',
    entry: './pi/posh.mjs',
    dir: 'pi',
    keywords: ['ruby', 'rails', 'documentation', 'posh', 'pi', 'pi-package'],
    pi: { extensions: ['./pi/posh.mjs'] },
  },
  {
    name: 'pi-durable-posh',
    entry: './pi-durable/posh.mjs',
    dir: 'pi-durable',
    keywords: ['ruby', 'rails', 'documentation', 'posh', 'pi', 'pi-durable'],
  },
];

export function stagePackages(outDir) {
  if (!outDir) throw new Error('Usage: node scripts/stage-packages.mjs <output-dir>');
  const destRoot = path.resolve(outDir);
  if (destRoot === path.resolve(root)) throw new Error('Output directory must differ from the repository root.');

  const source = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const staged = [];

  for (const spec of packages) {
    const pkgDir = path.join(destRoot, spec.name);
    fs.rmSync(pkgDir, { recursive: true, force: true });
    fs.mkdirSync(pkgDir, { recursive: true });

    for (const entry of [spec.dir, ...sharedEntries]) {
      fs.cpSync(path.join(root, entry), path.join(pkgDir, entry), { recursive: true });
    }

    const manifest = {
      name: spec.name,
      version: source.version,
      description: source.description,
      keywords: spec.keywords,
      license: source.license,
      homepage: source.homepage,
      repository: source.repository,
      bugs: source.bugs,
      type: source.type,
      main: spec.entry,
      exports: { '.': spec.entry },
      ...(spec.pi ? { pi: spec.pi } : {}),
      files: [`${spec.dir}/`, 'shared/', 'skills/', 'CHANGELOG.md', 'LICENSE-POSH'],
    };

    fs.writeFileSync(path.join(pkgDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    staged.push({ name: spec.name, dir: pkgDir, manifest });
  }

  return staged;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const staged = stagePackages(process.argv[2]);
  for (const pkg of staged) console.log(`Staged ${pkg.name}@${pkg.manifest.version} in ${pkg.dir}`);
}
