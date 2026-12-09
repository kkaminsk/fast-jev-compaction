// Fails when the npm package, Claude Code plugin manifest, and marketplace
// entry disagree on version, or the marketplace entry or its version is missing.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const plugin = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
const marketplace = JSON.parse(readFileSync(join(root, '.claude-plugin', 'marketplace.json'), 'utf8'));
const marketplacePlugin = Array.isArray(marketplace.plugins)
  ? marketplace.plugins.find((entry) => entry?.name === 'fast-jev-compaction')
  : undefined;
if (!marketplacePlugin || typeof marketplacePlugin.version !== 'string' || !marketplacePlugin.version) {
  console.error(
    'Version check failed: .claude-plugin/marketplace.json is missing the fast-jev-compaction entry or its version',
  );
  process.exit(1);
}

const manifests = [
  { file: '.claude-plugin/plugin.json', version: plugin.version },
  { file: '.claude-plugin/marketplace.json', version: marketplacePlugin.version },
];
const mismatch = manifests.find(({ version }) => version !== pkg.version);

if (mismatch) {
  console.error(`Version mismatch: package.json ${pkg.version} vs ${mismatch.file} ${mismatch.version}`);
  process.exit(1);
}
console.log(`Version OK: ${pkg.version}`);
