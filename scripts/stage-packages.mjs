// Builds standalone npm package directories for pi-posh and pi-durable-posh
// from the repo root so each publishes without depending on opencode-posh.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sharedEntries = ['shared', 'skills', 'README.md', 'CHANGELOG.md', 'LICENSE', 'LICENSE-POSH'];

const packages = [
  { name: 'pi-posh', dir: 'pi', piPackage: true, keywords: ['ruby', 'rails', 'documentation', 'posh', 'pi', 'pi-package'] },
  { name: 'pi-durable-posh', dir: 'pi-durable', keywords: ['ruby', 'rails', 'documentation', 'posh', 'pi', 'pi-durable'] },
];

export function stagePackages(outDir) {
  if (!outDir) throw new Error('Usage: node scripts/stage-packages.mjs <output-dir>');
  const destRoot = path.resolve(outDir);
  if (destRoot === path.resolve(root)) throw new Error('Output directory must differ from the repository root.');

  const source = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

  for (const spec of packages) {
    const pkgDir = path.join(destRoot, spec.name);
    const entry = `./${spec.dir}/posh.mjs`;
    fs.rmSync(pkgDir, { recursive: true, force: true });
    fs.mkdirSync(pkgDir, { recursive: true });

    for (const item of [spec.dir, ...sharedEntries]) {
      fs.cpSync(path.join(root, item), path.join(pkgDir, item), { recursive: true });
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
      main: entry,
      exports: { '.': entry },
      ...(spec.piPackage ? { pi: { extensions: [entry] } } : {}),
      files: [`${spec.dir}/`, 'shared/', 'skills/', 'CHANGELOG.md', 'LICENSE-POSH'],
    };

    fs.writeFileSync(path.join(pkgDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  stagePackages(process.argv[2]);
  console.log(`Staged ${packages.map((p) => p.name).join(', ')} in ${path.resolve(process.argv[2])}`);
}
