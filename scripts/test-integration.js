/**
 * @fileoverview Runs the integration specs (`playwright test`, with any
 * arguments given, such as spec files) as three runs: the specs that run
 * beside each other, then the specs that run one at a time, and then the
 * tests that verify that the app is one instance. Each run
 * passes when the arguments select none of its specs. A run that fails
 * ends the script with that run's status, and the run after it does not
 * start.
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const PLAYWRIGHT = fileURLToPath(import.meta.resolve(`@playwright/test/cli`));

for (const project of [`firefox`, `firefox-solo`, `single-instance`]) {
  const result = spawnSync(
    process.execPath,
    [PLAYWRIGHT, `test`, `--project`, project, `--pass-with-no-tests`, ...process.argv.slice(2)],
    { stdio: `inherit` },
  );
  const status = result.status ?? 1;
  if (status !== 0) process.exit(status);
}
