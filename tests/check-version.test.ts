import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-version.mjs');

type Marketplace = { plugins: { name: string; version?: string }[] };

function runVersionCheck(marketplace: Marketplace) {
  const root = mkdtempSync(join(tmpdir(), 'fast-jev-version-'));
  try {
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, '.claude-plugin'));
    copyFileSync(script, join(root, 'scripts', 'check-version.mjs'));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
    writeFileSync(
      join(root, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ version: '1.2.3' }),
    );
    writeFileSync(join(root, '.claude-plugin', 'marketplace.json'), JSON.stringify(marketplace));
    return spawnSync(process.execPath, [join(root, 'scripts', 'check-version.mjs')], {
      encoding: 'utf8',
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('check-version', () => {
  it('passes when all three versions agree', () => {
    const result = runVersionCheck({
      plugins: [{ name: 'fast-jev-compaction', version: '1.2.3' }],
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Version OK: 1.2.3');
  });

  it('names marketplace.json when its version differs', () => {
    const result = runVersionCheck({
      plugins: [{ name: 'fast-jev-compaction', version: '1.2.2' }],
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Version mismatch: package.json 1.2.3 vs .claude-plugin/marketplace.json 1.2.2',
    );
  });

  it.each([
    { plugins: [] },
    { plugins: [{ name: 'fast-jev-compaction' }] },
  ])('reports a missing marketplace entry or version without throwing', (marketplace: Marketplace) => {
    const result = runVersionCheck(marketplace);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.claude-plugin/marketplace.json');
    expect(result.stderr).toContain('missing the fast-jev-compaction entry or its version');
    expect(result.stderr).not.toContain('TypeError');
  });
});
