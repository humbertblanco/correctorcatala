/**
 * "build" project: produces the unpacked extension the other specs load.
 *
 *   E2E_SKIP_BUILD=1       reuse the existing .output/chrome-mv3
 *   E2E_EXTENSION_DIR=dir  test another unpacked build (implies no build)
 */
import { test as setup, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { EXTENSION_DIR, EXTENSION_ROOT } from './paths';

setup('build the extension', async () => {
  setup.setTimeout(300_000);
  const manifestPath = path.join(EXTENSION_DIR, 'manifest.json');
  const skip = process.env.E2E_SKIP_BUILD === '1' || !!process.env.E2E_EXTENSION_DIR;

  if (!skip) {
    const bin = path.join(EXTENSION_ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'wxt.cmd' : 'wxt');
    const r = spawnSync(bin, ['build'], {
      cwd: EXTENSION_ROOT,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      env: { ...process.env, FORCE_COLOR: '0' },
    });
    if (r.status !== 0) {
      const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().split('\n').slice(-60).join('\n');
      throw new Error(`wxt build failed (exit ${r.status ?? r.signal}):\n${out}`);
    }
  }

  expect(existsSync(manifestPath), `no manifest at ${manifestPath}`).toBe(true);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    manifest_version?: number;
    background?: { service_worker?: string };
  };
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.background?.service_worker, 'MV3 service worker missing from manifest').toBeTruthy();
});
