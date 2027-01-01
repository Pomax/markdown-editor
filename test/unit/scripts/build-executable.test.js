/**
 * @fileoverview Unit tests for scripts/build-executable.js: for each of
 * --win, --mac and --linux, the arguments Tauri's build gets, the
 * environment it gets (on Windows, Rust flags that link the C runtime
 * statically), the folder and file it leaves its result in (Cargo's
 * target/ at the project root), the folder under dist/ and the name
 * that result is copied to, the command that compresses that copy (UPX
 * on Windows, none on macOS and Linux), and the binary that is
 * compressed before Tauri bundles it, with the commands for both (on
 * Linux, UPX on the built binary and Tauri's deb bundling); the flag each
 * platform defaults to; and the name Tauri gives the bundle a build
 * makes, from the product name, the version and the architecture.
 */

import assert from 'node:assert';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { platformFlag, releaseTarget } from '../../../scripts/build-executable.js';

const root = join(dirname(fileURLToPath(import.meta.url)), `..`, `..`, `..`);
const release = join(root, `target`, `release`);
const dist = join(root, `dist`);

/** A build of version 3.2.2 on an x64 machine. */
const BUILD = { productName: `Markdown Editor`, version: `3.2.2`, arch: `x64` };

describe(`build-executable`, () => {
  it(`builds the Windows exe without a bundle, names it Markdown-Editor.exe and compresses it with UPX`, () => {
    assert.deepStrictEqual(releaseTarget(`--win`, BUILD), {
      args: [`build`, `--no-bundle`],
      env: { CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS: `-C target-feature=+crt-static` },
      sourceDir: release,
      sourceName: `markdown-editor.exe`,
      distDir: join(dist, `windows`),
      artifact: `Markdown-Editor.exe`,
      compress: [`upx`, `--best`, `--lzma`],
      compressedBundle: null,
    });
  });

  it(`builds the macOS dmg and names it Markdown-Editor.dmg`, () => {
    assert.deepStrictEqual(releaseTarget(`--mac`, BUILD), {
      args: [`build`, `--bundles`, `dmg`],
      env: {},
      sourceDir: join(release, `bundle`, `dmg`),
      sourceName: `Markdown Editor_3.2.2_x64.dmg`,
      distDir: join(dist, `macos`),
      artifact: `Markdown-Editor.dmg`,
      compress: null,
      compressedBundle: null,
    });
  });

  it(`builds the Linux binary without a bundle, compresses it with UPX, bundles it into a deb and names that Markdown-Editor.deb`, () => {
    assert.deepStrictEqual(releaseTarget(`--linux`, BUILD), {
      args: [`build`, `--no-bundle`],
      env: {},
      sourceDir: join(release, `bundle`, `deb`),
      sourceName: `Markdown Editor_3.2.2_amd64.deb`,
      distDir: join(dist, `ubuntu`),
      artifact: `Markdown-Editor.deb`,
      compress: null,
      compressedBundle: {
        binary: join(release, `markdown-editor`),
        compress: [`upx`, `--best`, `--lzma`],
        args: [`bundle`, `--bundles`, `deb`],
      },
    });
  });

  it(`defaults to the current platform's flag, and a given flag wins`, () => {
    assert.strictEqual(platformFlag([`node`, `build-executable.js`], `win32`), `--win`);
    assert.strictEqual(platformFlag([`node`, `build-executable.js`], `darwin`), `--mac`);
    assert.strictEqual(platformFlag([`node`, `build-executable.js`], `linux`), `--linux`);
    assert.strictEqual(
      platformFlag([`node`, `build-executable.js`, `--linux`], `win32`),
      `--linux`,
    );
    assert.strictEqual(platformFlag([`node`, `build-executable.js`], `aix`), undefined);
  });

  it(`names the bundle for the architecture it is built on, as Tauri does`, () => {
    const arm = { ...BUILD, arch: `arm64` };
    assert.strictEqual(releaseTarget(`--mac`, arm).sourceName, `Markdown Editor_3.2.2_aarch64.dmg`);
    assert.strictEqual(releaseTarget(`--linux`, arm).sourceName, `Markdown Editor_3.2.2_arm64.deb`);
    assert.strictEqual(
      releaseTarget(`--linux`, { ...BUILD, arch: `ia32` }).sourceName,
      `Markdown Editor_3.2.2_i386.deb`,
    );
    assert.throws(
      () => releaseTarget(`--mac`, { ...BUILD, arch: `ia32` }),
      /No dmg for architecture ia32/,
    );
  });
});
