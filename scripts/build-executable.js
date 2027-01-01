/**
 * @fileoverview Makes the app's icon images from src/tauri/icons/icon.svg
 * with build-icons.js, in a process of its own, then builds the release
 * app with Tauri and copies the result to
 * Markdown-Editor.<ext> in its platform's folder under
 * dist/, touching nothing else there: on Windows the release .exe itself
 * in dist/windows (the frontend is embedded, so there is no bundle), on
 * macOS the .dmg in dist/macos, on Linux the .deb in dist/ubuntu, which
 * has apt install WebKitGTK and the other libraries the app uses. Each
 * platform's file is built on that platform. The platform is given as
 * --win, --mac or --linux and defaults to the one the script runs on.
 * The Tauri CLI is called through its Node API, so no .cmd shim is
 * spawned. On Windows the C runtime is linked statically, so the .exe
 * runs without the Visual C++ runtime installed, and the copy in
 * dist/windows is compressed in place with UPX. On Linux the binary is
 * built without a bundle, compressed in place with UPX, and then bundled
 * into the .deb by Tauri, after which the binary is put back as it was
 * built. UPX has to be on PATH on both. What the build leaves behind is
 * deleted once it is done; Cargo's target/ stays.
 * Run with: npm run build, or npm run dist:win / dist:mac / dist:linux
 */

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { run } from '@tauri-apps/cli';
import { removeBuildLeftovers } from './build-leftovers.js';

const thisFile = fileURLToPath(import.meta.url);
const root = join(dirname(thisFile), `..`);
const dist = join(root, `dist`);
const release = join(root, `target`, `release`);

/**
 * What a platform's build runs and where its result goes: Tauri's build
 * arguments, the environment variables the build gets, the folder the
 * result is left in, the result's file name there, the platform's folder
 * under dist/, the result's name in that folder, the command that
 * compresses the copy there in place, given its path as the last
 * argument, or null when it is not compressed, and how the result is
 * bundled from a compressed binary after the build, or null when the
 * build makes the result itself.
 * @typedef {object} ReleaseTarget
 * @property {string[]} args
 * @property {Record<string, string>} env
 * @property {string} sourceDir
 * @property {string} sourceName
 * @property {string} distDir
 * @property {string} artifact
 * @property {string[] | null} compress
 * @property {CompressedBundle | null} compressedBundle
 */

/**
 * How a bundle is made from a compressed binary: the binary the build
 * leaves, the command that compresses it in place, given its path as the
 * last argument, and Tauri's arguments for bundling it.
 * @typedef {object} CompressedBundle
 * @property {string} binary
 * @property {string[]} compress
 * @property {string[]} args
 */

/**
 * The UPX command that compresses a file in place, given its path as the
 * last argument.
 * @type {string[]}
 */
const UPX = [`upx`, `--best`, `--lzma`];

/**
 * The flag each platform builds for when none is given.
 * @type {Record<string, string>}
 */
const PLATFORM_FLAGS = {
  win32: `--win`,
  darwin: `--mac`,
  linux: `--linux`,
};

/**
 * The flag a run builds for: the one given on the command line, or the
 * current platform's.
 * @param {string[]} argv
 * @param {string} platform
 * @returns {string | undefined}
 */
export function platformFlag(argv, platform) {
  return (
    argv.find((arg) => Object.values(PLATFORM_FLAGS).includes(arg)) ?? PLATFORM_FLAGS[platform]
  );
}

/**
 * What a build makes: the app's product name, its version, and Node's
 * name for the architecture of the machine it is built on.
 * @typedef {object} BuildInfo
 * @property {string} productName
 * @property {string} version
 * @property {string} arch
 */

/**
 * The architecture Tauri puts in a bundle's name, by the bundle's
 * extension and Node's name for the architecture.
 * @type {Record<string, Record<string, string>>}
 */
const BUNDLE_ARCHES = {
  deb: { x64: `amd64`, ia32: `i386`, arm64: `arm64`, riscv64: `riscv64` },
  dmg: { x64: `x64`, arm64: `aarch64` },
};

/**
 * The file name Tauri gives the bundle a build makes:
 * `<product name>_<version>_<architecture>.<extension>`.
 * @param {string} extension
 * @param {BuildInfo} build
 * @returns {string}
 */
function bundleName(extension, build) {
  const arch = BUNDLE_ARCHES[extension][build.arch];
  if (!arch) throw new Error(`No ${extension} for architecture ${build.arch}`);
  return `${build.productName}_${build.version}_${arch}.${extension}`;
}

/**
 * What the build for a flag runs and where its result goes.
 * @param {string} flag
 * @param {BuildInfo} build
 * @returns {ReleaseTarget}
 */
export function releaseTarget(flag, build) {
  switch (flag) {
    case `--win`:
      return {
        args: [`build`, `--no-bundle`],
        env: { CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS: `-C target-feature=+crt-static` },
        sourceDir: release,
        sourceName: `markdown-editor.exe`,
        distDir: join(dist, `windows`),
        artifact: `Markdown-Editor.exe`,
        compress: UPX,
        compressedBundle: null,
      };
    case `--mac`:
      return {
        args: [`build`, `--bundles`, `dmg`],
        env: {},
        sourceDir: join(release, `bundle`, `dmg`),
        sourceName: bundleName(`dmg`, build),
        distDir: join(dist, `macos`),
        artifact: `Markdown-Editor.dmg`,
        compress: null,
        compressedBundle: null,
      };
    case `--linux`:
      return {
        args: [`build`, `--no-bundle`],
        env: {},
        sourceDir: join(release, `bundle`, `deb`),
        sourceName: bundleName(`deb`, build),
        distDir: join(dist, `ubuntu`),
        artifact: `Markdown-Editor.deb`,
        compress: null,
        compressedBundle: {
          binary: join(release, `markdown-editor`),
          compress: UPX,
          args: [`bundle`, `--bundles`, `deb`],
        },
      };
    default:
      throw new Error(`No release target for ${flag}`);
  }
}

/**
 * The arguments that make Tauri's build leave out the commands that no
 * capability allows. Tauri looks for capabilities only in a folder beside
 * tauri.conf.json, so the ones in src/tauri/capabilities are passed to it
 * as configuration.
 * @returns {string[]}
 */
export function removeUnusedCommands() {
  const dir = join(root, `src`, `tauri`, `capabilities`);
  const capabilities = readdirSync(dir).map((name) => {
    const capability = JSON.parse(readFileSync(join(dir, name), `utf-8`));
    delete capability.$schema;
    return capability;
  });
  const config = {
    build: { removeUnusedCommands: true },
    app: { security: { capabilities } },
  };
  return [`--config`, JSON.stringify(config)];
}

/**
 * Runs a compression command on a file, and says whether it succeeded.
 * @param {string[]} command
 * @param {string} file
 * @returns {boolean}
 */
function compressFile(command, file) {
  const [name, ...args] = command;
  return spawnSync(name, [...args, file], { stdio: `inherit` }).status === 0;
}

/**
 * Compresses a built binary in place, has Tauri bundle it, and puts the
 * binary back as it was built, so the next build compresses what Cargo
 * made.
 * @param {CompressedBundle} bundle
 * @returns {Promise<void>}
 */
async function bundleCompressed({ binary, compress, args }) {
  const built = `${binary}.built`;
  copyFileSync(binary, built);
  try {
    if (!compressFile(compress, binary)) {
      throw new Error(`Compressing ${basename(binary)} failed`);
    }
    await run(args, `build-executable`);
  } finally {
    renameSync(built, binary);
  }
}

/**
 * Builds the release app for the given or current platform and copies it
 * to that platform's folder under dist/.
 * @returns {Promise<void>}
 */
async function buildExecutable() {
  process.chdir(root);
  const flag = platformFlag(process.argv, process.platform);
  if (!flag) {
    console.error(`No release target for platform ${process.platform}`);
    process.exit(1);
  }
  const { version } = JSON.parse(readFileSync(join(root, `package.json`), `utf-8`));
  const { productName } = JSON.parse(readFileSync(join(root, `tauri.conf.json`), `utf-8`));
  const target = releaseTarget(flag, { productName, version, arch: process.arch });
  const icons = spawnSync(process.execPath, [join(root, `scripts`, `build-icons.js`)], {
    stdio: `inherit`,
  });
  if (icons.status !== 0) {
    console.error(`Making the icon images failed`);
    process.exit(1);
  }
  Object.assign(process.env, target.env);
  try {
    await run([...target.args, ...removeUnusedCommands()], `build-executable`);
    if (target.compressedBundle) await bundleCompressed(target.compressedBundle);
  } finally {
    removeBuildLeftovers();
  }
  const source = join(target.sourceDir, target.sourceName);
  if (!existsSync(source)) {
    console.error(`No ${target.sourceName} in ${target.sourceDir}`);
    process.exit(1);
  }
  mkdirSync(target.distDir, { recursive: true });
  const destination = join(target.distDir, target.artifact);
  copyFileSync(source, destination);
  if (target.compress && !compressFile(target.compress, destination)) {
    console.error(`Compressing ${target.artifact} failed`);
    process.exit(1);
  }
  console.log(`  ${target.artifact}: ${statSync(destination).size} bytes`);
}

if (process.argv[1] === thisFile) {
  await buildExecutable();
}
