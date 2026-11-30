// The VM startup script must never format the data disk because of an error.
// Runs infra/prepare-disk.sh with fake system commands that record how they were called.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../infra/prepare-disk.sh', import.meta.url));

// Fake system commands, written once. Each one logs its name and exits with the code
// in its environment variable (blkid reads BLKID_RC, and so on).
const fakes = mkdtempSync(join(tmpdir(), 'prepare-disk-bin-'));
const exitVars = { blkid: 'BLKID_RC', dd: 'DD_RC', 'mkfs.ext4': '', mountpoint: '', mount: '', chown: '' };
for (const [name, envVar] of Object.entries(exitVars)) {
  // mountpoint exits 1 by default: "not mounted yet", so the script calls mount.
  const code = envVar ? `\${${envVar}:-0}` : name === 'mountpoint' ? '1' : '0';
  writeFileSync(join(fakes, name), `#!/bin/sh\necho ${name} >> "$CALLS_LOG"\nexit ${code}\n`);
  chmodSync(join(fakes, name), 0o755);
}
after(() => rmSync(fakes, { recursive: true, force: true }));

function prepare({ blkid = 0, dd = 0, diskExists = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'prepare-disk-'));
  const log = join(dir, 'calls.log');
  const disk = join(dir, 'disk');
  if (diskExists) writeFileSync(disk, '');

  const result = spawnSync(
    'bash',
    ['-c', 'source "$0"; prepare_disk "$1" "$2" 0', script, disk, join(dir, 'mnt')],
    {
      env: { ...process.env, PATH: `${fakes}:${process.env.PATH}`, CALLS_LOG: log, BLKID_RC: blkid, DD_RC: dd },
      encoding: 'utf8',
    },
  );
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  rmSync(dir, { recursive: true, force: true });
  return { status: result.status, calls };
}

test('a blank disk is formatted, then mounted', () => {
  const { status, calls } = prepare({ blkid: 2 });
  assert.equal(status, 0);
  assert.ok(calls.includes('mkfs.ext4'));
  assert.ok(calls.includes('mount'));
});

test('a disk that already has a filesystem is mounted, not formatted', () => {
  const { status, calls } = prepare({ blkid: 0 });
  assert.equal(status, 0);
  assert.ok(!calls.includes('mkfs.ext4'));
  assert.ok(calls.includes('mount'));
});

for (const code of [1, 4, 8]) {
  test(`blkid failing with exit code ${code} stops without formatting`, () => {
    const { status, calls } = prepare({ blkid: code });
    assert.equal(status, 1);
    assert.ok(!calls.includes('mkfs.ext4'));
    assert.ok(!calls.includes('mount'));
  });
}

test('a disk that cannot be read stops before blkid can call it blank', () => {
  const { status, calls } = prepare({ dd: 1, blkid: 2 });
  assert.equal(status, 1);
  assert.ok(!calls.includes('blkid'));
  assert.ok(!calls.includes('mkfs.ext4'));
});

test('a missing disk stops without formatting', () => {
  const { status, calls } = prepare({ diskExists: false });
  assert.equal(status, 1);
  assert.deepEqual(calls, []);
});
