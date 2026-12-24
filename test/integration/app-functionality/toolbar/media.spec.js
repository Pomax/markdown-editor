/**
 * @fileoverview Integration tests for video and audio: the toolbar holds
 * the image, video and audio buttons in that order; Ctrl+Shift+V and
 * Ctrl+Shift+A open the video and audio modals, and the buttons' tooltips
 * show those keys; the image, video and audio modals give their preview
 * the class and style typed into them; the video and audio buttons open
 * their modals and insert a tag; clicking a video or audio element opens
 * its edit modal, which rewrites its source, or that of its
 * `<source>`, keeps its other attributes, and works inline too; clicking
 * a video that can play, outside its controls, opens that modal and
 * leaves it paused; clicking an audio element's play button plays it
 * and opens no modal; and the red Delete button of the video and audio
 * modals removes the element, written as a block or inline, with the block
 * it leaves empty, and its file from disk.
 */

import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  MOD,
  MOD_LABEL,
  clickInEditor,
  closeApp,
  launchApp,
  openDocumentWith,
  projectRoot,
  setWritingView,
  topLevelBlocks,
} from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp());
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * Puts markdown in the editor, in writing view.
 * @param {string} content
 */
async function load(content) {
  await page.evaluate((markdown) => window.editorAPI?.setContent(markdown), content);
  await page.waitForSelector(`.editor [data-node-id]`);
  await setWritingView(page);
}

/**
 * @returns {Promise<string | undefined>} The editor's markdown.
 */
function markdown() {
  return page.evaluate(() => window.editorAPI?.getContent());
}

test(`the toolbar holds the image, video and audio buttons in that order`, async () => {
  const ids = await page
    .locator(`[data-button-id]`)
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute(`data-button-id`)));
  const image = ids.indexOf(`image`);
  expect(ids.slice(image, image + 3)).toEqual([`image`, `video`, `audio`]);
});

for (const [kind, name, key] of [
  [`video`, `Video`, `V`],
  [`audio`, `Audio`, `A`],
]) {
  test(`Ctrl+Shift+${key} opens the ${kind} modal, and the ${kind} button's tooltip shows it`, async () => {
    await load(`some text`);
    await clickInEditor(page, page.locator(`.editor [data-node-id]`).first());
    await page.keyboard.press(`${MOD}+Shift+${key}`);

    await expect(page.locator(`.${kind}-dialog[open]`)).toBeVisible();
    await page.locator(`.${kind}-btn--cancel`).click();
    await expect(page.locator(`[data-button-id="${kind}"]`)).toHaveAttribute(
      `data-tooltip`,
      `${name} (${MOD_LABEL}+Shift+${key})`,
    );
  });
}

for (const kind of [`image`, `video`, `audio`]) {
  test(`the ${kind} modal's preview has the class and style typed into the modal`, async () => {
    await load(`some text`);
    await page.locator(`[data-button-id="${kind}"]`).click();
    await expect(page.locator(`.${kind}-dialog[open]`)).toBeVisible();

    await page.fill(`#${kind}-class`, `wide framed`);
    await page.fill(`#${kind}-style`, `width: 123px`);

    const preview = page.locator(`#${kind}-preview`);
    await expect(preview).toHaveClass(`${kind}-preview wide framed`);
    await expect(preview).toHaveAttribute(`style`, `width: 123px`);

    await page.locator(`.${kind}-btn--cancel`).click();
  });
}

for (const [kind, name, file] of [
  [`video`, `Video`, `clip.mp4`],
  [`audio`, `Audio`, `sound.mp3`],
]) {
  test(`the ${kind} button opens the ${kind} modal, and inserting writes a ${kind} tag`, async () => {
    await load(`some text`);
    await page.locator(`[data-button-id="${kind}"]`).click();

    const dialog = page.locator(`.${kind}-dialog`);
    await expect(dialog).toBeVisible();
    await expect(page.locator(`.${kind}-dialog-header h2`)).toHaveText(`Insert ${name}`);
    await expect(page.locator(`.${kind}-browse-btn`)).toBeVisible();

    await page.fill(`#${kind}-src`, file);
    await page.locator(`.${kind}-btn--insert`).click();
    await expect(dialog).not.toBeVisible();

    await expect(page.locator(`.editor ${kind}`)).toHaveCount(1);
    expect(await markdown()).toContain(`<${kind} src="${file}"></${kind}>`);
  });
}

test(`clicking a video opens its edit modal, and updating it rewrites its source and keeps its other attributes`, async () => {
  await load(`some text\n\n<video src="a.mp4" loop></video>`);
  await page.locator(`.editor video`).click({ position: { x: 150, y: 20 } });

  await expect(page.locator(`.video-dialog-header h2`)).toHaveText(`Edit Video`);
  await expect(page.locator(`#video-src`)).toHaveValue(`a.mp4`);
  await page.fill(`#video-src`, `b.mp4`);
  await page.locator(`.video-btn--insert`).click();

  await expect.poll(markdown).toContain(`<video src="b.mp4" loop></video>`);
});

test(`editing a video written with a source element rewrites that source`, async () => {
  await load(`some text\n\n<video><source src="a.mp4"></video>`);
  await page.locator(`.editor video`).click({ position: { x: 150, y: 20 } });

  await expect(page.locator(`#video-src`)).toHaveValue(`a.mp4`);
  await page.fill(`#video-src`, `b.mp4`);
  await page.locator(`.video-btn--insert`).click();

  await expect.poll(markdown).toContain(`<video><source src="b.mp4"></video>`);
});

test(`clicking a video that can play, outside its controls, opens its edit modal and does not play it`, async () => {
  const sound = path.join(projectRoot, `test`, `fixtures`, `sound.wav`);
  await load(`some text\n\n<video src="${sound}"></video>`);
  const video = page.locator(`.editor video`);
  await expect
    .poll(() => video.evaluate((/** @type {HTMLVideoElement} */ element) => element.readyState))
    .toBeGreaterThanOrEqual(1);

  await video.click({ position: { x: 150, y: 20 } });

  await expect(page.locator(`.video-dialog[open] .video-dialog-header h2`)).toHaveText(
    `Edit Video`,
  );
  expect(await video.evaluate((/** @type {HTMLVideoElement} */ element) => element.paused)).toBe(
    true,
  );
  await page.locator(`.video-btn--cancel`).click();
});

test(`clicking an audio element opens its edit modal, and updating it rewrites its source`, async () => {
  await load(`some text\n\n<audio src="a.mp3"></audio>`);
  await page.locator(`.editor audio`).click({ position: { x: 90, y: 10 }, force: true });

  await expect(page.locator(`.audio-dialog[open] .audio-dialog-header h2`)).toHaveText(
    `Edit Audio`,
  );
  await expect(page.locator(`#audio-src`)).toHaveValue(`a.mp3`);
  await page.fill(`#audio-src`, `b.mp3`);
  await page.locator(`.audio-btn--insert`).click();

  await expect.poll(markdown).toContain(`<audio src="b.mp3"></audio>`);
});

test(`editing an inline audio element rewrites it in its paragraph`, async () => {
  await load(`some text\n\nAn inline <audio src="a.mp3"></audio> element.`);
  await page.locator(`.editor audio`).click({ position: { x: 90, y: 10 }, force: true });

  await expect(page.locator(`.audio-dialog[open] .audio-dialog-header h2`)).toHaveText(
    `Edit Audio`,
  );
  await expect(page.locator(`#audio-src`)).toHaveValue(`a.mp3`);
  await page.fill(`#audio-src`, `b.mp3`);
  await page.locator(`.audio-btn--insert`).click();

  await expect.poll(markdown).toContain(`An inline <audio src="b.mp3"></audio> element.`);
});

test(`clicking the play button of an audio element plays it and opens no modal`, async () => {
  const sound = path.join(projectRoot, `test`, `fixtures`, `sound.wav`);
  await load(`some text\n\n<audio src="${sound}"></audio>`);
  const audio = page.locator(`.editor audio`);
  await expect
    .poll(() => audio.evaluate((/** @type {HTMLAudioElement} */ element) => element.readyState))
    .toBeGreaterThanOrEqual(1);

  const box = await audio.boundingBox();
  if (!box) throw new Error(`the audio element has no box`);
  await audio.click({ position: { x: 20, y: box.height / 2 } });

  await expect
    .poll(() => audio.evaluate((/** @type {HTMLAudioElement} */ element) => element.paused))
    .toBe(false);
  await expect(page.locator(`.audio-dialog[open]`)).toHaveCount(0);
});

/**
 * Where a click on a video or audio element opens its modal, as in the
 * tests above.
 * @type {Record<string, { position: { x: number, y: number }, force?: boolean }>}
 */
const MODAL_CLICK = {
  video: { position: { x: 150, y: 20 } },
  audio: { position: { x: 90, y: 10 }, force: true },
};

/**
 * Puts a copy of the sound fixture named `media.wav` next to a file, writes
 * a document holding `content` to the file, and opens it in the writing
 * view.
 * @param {string} file
 * @param {string} content
 */
async function openDocumentWithMedia(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(
    path.join(projectRoot, `test`, `fixtures`, `sound.wav`),
    path.join(path.dirname(file), `media.wav`),
  );
  await setWritingView(page);
  await openDocumentWith(app, page, file, content);
}

/**
 * Clicks Delete in the open modal of a kind, after checking that it is red.
 * @param {string} kind
 */
async function clickRedDelete(kind) {
  const button = page.locator(`.${kind}-dialog[open] .${kind}-btn--delete`);
  expect(await button.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
    `rgb(220, 38, 38)`,
  );
  await button.click();
}

for (const [kind, name] of [
  [`video`, `Video`],
  [`audio`, `Audio`],
]) {
  test(`the red Delete button of the ${kind} modal removes a ${kind} block and its file from disk`, async ({}, testInfo) => {
    const file = testInfo.outputPath(`delete-${kind}-block.md`);
    await openDocumentWithMedia(file, `some text\n\n<${kind} src="./media.wav"></${kind}>\n`);
    await page.locator(`.editor ${kind}`).click(MODAL_CLICK[kind]);
    await expect(page.locator(`.${kind}-dialog[open] .${kind}-dialog-header h2`)).toHaveText(
      `Edit ${name}`,
    );

    await clickRedDelete(kind);

    await expect.poll(markdown).not.toContain(`<${kind}`);
    await expect.poll(() => topLevelBlocks(page)).toEqual([`some text`]);
    await expect.poll(() => fs.existsSync(path.join(path.dirname(file), `media.wav`))).toBe(false);
  });
}

test(`the red Delete button of the audio modal removes an inline audio element from its paragraph and its file from disk`, async ({}, testInfo) => {
  const file = testInfo.outputPath(`delete-inline-audio.md`);
  await openDocumentWithMedia(
    file,
    `some text\n\nAn inline <audio src="./media.wav"></audio> element.\n`,
  );
  await page.locator(`.editor audio`).click(MODAL_CLICK.audio);
  await expect(page.locator(`.audio-dialog[open] .audio-dialog-header h2`)).toHaveText(
    `Edit Audio`,
  );

  await clickRedDelete(`audio`);

  await expect.poll(() => topLevelBlocks(page)).toEqual([`some text`, `An inline  element.`]);
  await expect.poll(() => fs.existsSync(path.join(path.dirname(file), `media.wav`))).toBe(false);
});
