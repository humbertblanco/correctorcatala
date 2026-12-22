import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** extension/ */
export const EXTENSION_ROOT = path.resolve(here, '..');

/**
 * Unpacked extension under test. Override with E2E_EXTENSION_DIR to run the
 * suite against another build (e.g. a copy of an older .output/chrome-mv3).
 */
export const EXTENSION_DIR = process.env.E2E_EXTENSION_DIR
  ? path.resolve(process.env.E2E_EXTENSION_DIR)
  : path.join(EXTENSION_ROOT, '.output', 'chrome-mv3');

export const FIXTURES_DIR = path.join(here, 'fixtures');
