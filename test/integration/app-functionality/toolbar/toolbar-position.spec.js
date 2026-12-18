/**
 * @fileoverview Integration tests for the toolbar's preferences and the
 * room it needs. It is hidden while "Show content button bar" is unticked,
 * and the position stays changeable then. The window cannot get smaller,
 * and the table of contents cannot get wider, than leaves the document
 * area room for the toolbar with `--button-margin` on every side, and the
 * toolbar's position and whether it shows are kept for the next launch.
 * With "Dock bar to edge" ticked, it spans the edge of the document area it
 * is at, with its buttons centred in it and the document beside it.
 */

import { expect, test } from '@playwright/test';
import {
  closeApp,
  expectToolbarToFit,
  launchApp,
  pageMargins,
  pageMisfit,
  toolbarLayout,
} from '../../test-utils.js';

/** @type {import('../../tauri-app.js').TauriApp} */
let app;

/** @type {import('@playwright/test').Page} */
let page;

test.beforeAll(async () => {
  ({ app, page } = await launchApp([], { keepWindowSize: true }));
});

test.afterAll(async () => {
  await closeApp(app);
});

/**
 * Sets the toolbar preferences through the preferences dialog.
 * @param {{ visible?: boolean, position?: ToolbarPosition, docked?: boolean }} settings
 */
async function setToolbarPreferences({ visible, position, docked }) {
  await app.sendMenuAction(`edit:preferences`);
  const dialog = page.locator(`dialog.preferences-dialog`);
  await expect(dialog).toBeVisible();
  if (visible !== undefined) await page.locator(`#toolbar-visible`).setChecked(visible);
  if (position) await page.locator(`#toolbar-position-select`).selectOption(position);
  if (docked !== undefined) await page.locator(`#toolbar-docked`).setChecked(docked);
  await dialog.locator(`.preferences-btn--save`).click();
  await expect(dialog).toBeHidden();
}

/**
 * The edge across from each edge the toolbar can be at.
 * @type {Record<ToolbarPosition, ToolbarPosition>}
 */
const OPPOSITE = { top: `bottom`, right: `left`, bottom: `top`, left: `right` };

/**
 * How far the toolbar and the area the document scrolls in are from each
 * edge of the document area, how far the toolbar's buttons are from each of
 * its edges, and the toolbar's size, in whole CSS pixels.
 */
function dockedLayout() {
  return page.evaluate(() => {
    const box = (/** @type {string} */ selector) =>
      /** @type {HTMLElement} */ (document.querySelector(selector)).getBoundingClientRect();
    const gaps = (
      /** @type {Record<ToolbarPosition, number>} */ inner,
      /** @type {Record<ToolbarPosition, number>} */ outer,
    ) => ({
      top: Math.round(inner.top - outer.top) + 0,
      right: Math.round(outer.right - inner.right) + 0,
      bottom: Math.round(outer.bottom - inner.bottom) + 0,
      left: Math.round(inner.left - outer.left) + 0,
    });
    const area = box(`.document-area`);
    const bar = box(`.toolbar`);
    const buttons = [...document.querySelectorAll(`.toolbar > .toolbar-button`)].map((button) =>
      button.getBoundingClientRect(),
    );
    const extent = {
      top: Math.min(...buttons.map((button) => button.top)),
      right: Math.max(...buttons.map((button) => button.right)),
      bottom: Math.max(...buttons.map((button) => button.bottom)),
      left: Math.min(...buttons.map((button) => button.left)),
    };
    return {
      bar: gaps(bar, area),
      scroller: gaps(box(`.editor-container`), area),
      buttons: gaps(extent, bar),
      width: Math.round(bar.width),
      height: Math.round(bar.height),
    };
  });
}

/**
 * Waits for the docked toolbar to be inside the document area and its
 * buttons inside the toolbar, and fails with its layout when it does not
 * get there.
 */
async function expectDockedToolbarToFit() {
  await expect
    .poll(async () => {
      const layout = await dockedLayout();
      const edges = [...Object.values(layout.bar), ...Object.values(layout.buttons)];
      return Math.min(...edges) >= 0 || JSON.stringify(layout);
    })
    .toBe(true);
}

/**
 * Makes the window as small as it allows, asking again until it has got
 * smaller than it was.
 * @param {{ innerWidth: number }} before - The window's state before.
 */
async function shrinkWindow(before) {
  await expect
    .poll(async () => {
      await app.setWindowBounds({ width: 400, height: 300 });
      return (await app.windowState()).innerWidth;
    })
    .toBeLessThan(before.innerWidth);
}

/**
 * Gives the window the size it had before, asking again until it has it,
 * and waits for the page to have the size the window leaves it.
 * @param {{ width: number, height: number, innerWidth: number, innerHeight: number }} before - The window's state before.
 */
async function restoreWindow(before) {
  await expect
    .poll(async () => {
      await app.setWindowBounds({ width: before.width, height: before.height });
      const now = await app.windowState();
      return { width: now.innerWidth, height: now.innerHeight };
    })
    .toEqual({ width: before.innerWidth, height: before.innerHeight });
  await expect
    .poll(async () => {
      const misfit = await pageMisfit(app, page);
      return Math.max(misfit.width, misfit.height);
    })
    .toBeLessThanOrEqual(1);
}

test(`unticking Show content button bar hides the toolbar, and leaves the position changeable`, async () => {
  await setToolbarPreferences({ visible: false, position: `bottom` });
  await expect(page.locator(`.toolbar`)).toBeHidden();

  await app.sendMenuAction(`edit:preferences`);
  const dialog = page.locator(`dialog.preferences-dialog`);
  await expect(dialog).toBeVisible();
  await expect(page.locator(`#toolbar-visible`)).not.toBeChecked();
  await expect(page.locator(`#toolbar-position-select`)).toBeEnabled();
  await expect(page.locator(`#toolbar-position-select`)).toHaveValue(`bottom`);
  await dialog.locator(`.preferences-btn--cancel`).click();
  await expect(dialog).toBeHidden();

  await setToolbarPreferences({ visible: true });
  await expect(page.locator(`.toolbar`)).toBeVisible();
});

for (const position of /** @type {ToolbarPosition[]} */ ([`top`, `right`, `bottom`, `left`])) {
  test(`the window cannot get too small for the toolbar at the ${position}`, async () => {
    const before = await app.windowState();
    await setToolbarPreferences({ position });
    try {
      await shrinkWindow(before);
      await expectToolbarToFit(page);
    } finally {
      await setToolbarPreferences({ position: `bottom` });
      await restoreWindow(before);
    }
  });

  test(`docked at the ${position}, the toolbar spans that edge of the document area, with its buttons centred in it and the document beside it`, async () => {
    await setToolbarPreferences({ position, docked: true });
    try {
      const layout = await dockedLayout();
      const message = JSON.stringify(layout);
      const horizontal = position === `top` || position === `bottom`;
      const flush = { top: 0, right: 0, bottom: 0, left: 0 };
      expect({ ...layout.bar, [OPPOSITE[position]]: 0 }, message).toEqual(flush);
      const thickness = horizontal ? layout.height : layout.width;
      expect(layout.scroller, message).toEqual({ ...flush, [position]: thickness });
      const { top, right, bottom, left } = layout.buttons;
      expect(Math.abs(left - right), message).toBeLessThanOrEqual(1);
      expect(Math.abs(top - bottom), message).toBeLessThanOrEqual(1);
    } finally {
      await setToolbarPreferences({ position: `bottom`, docked: false });
    }
  });

  test(`docked at the ${position}, the toolbar adds nothing to the document's margin there`, async () => {
    await setToolbarPreferences({ position, docked: true });
    try {
      const margins = await pageMargins(page);
      const difference = Math.abs(margins[position] - margins[OPPOSITE[position]]);
      expect(difference, JSON.stringify(margins)).toBeLessThanOrEqual(1);
    } finally {
      await setToolbarPreferences({ position: `bottom`, docked: false });
    }
  });

  test(`the window cannot get too small for the toolbar docked at the ${position}`, async () => {
    const before = await app.windowState();
    await setToolbarPreferences({ position, docked: true });
    try {
      await shrinkWindow(before);
      await expectDockedToolbarToFit();
    } finally {
      await setToolbarPreferences({ position: `bottom`, docked: false });
      await restoreWindow(before);
    }
  });
}

test(`unticking Dock bar to edge puts the toolbar back at --button-margin from its edge`, async () => {
  const before = await toolbarLayout(page);
  await setToolbarPreferences({ docked: true });
  try {
    expect((await toolbarLayout(page)).bottom).toBe(0);
  } finally {
    await setToolbarPreferences({ docked: false });
  }
  const after = await toolbarLayout(page);
  expect(after.bottom).toBe(after.margin);
  expect(after).toEqual(before);
});

test(`hiding the docked toolbar gives the document the whole of the document area`, async () => {
  await setToolbarPreferences({ visible: false, docked: true });
  try {
    await expect(page.locator(`.toolbar`)).toBeHidden();
    const { scroller } = await dockedLayout();
    expect(scroller).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  } finally {
    await setToolbarPreferences({ visible: true, docked: false });
  }
});

test(`with the button bar hidden, nothing is added to the document's margins`, async () => {
  await setToolbarPreferences({ position: `top` });
  try {
    const { height } = await toolbarLayout(page);
    const marginWithBar = (await pageMargins(page)).top;
    await setToolbarPreferences({ visible: false });
    const margin = (await pageMargins(page)).top;
    const added = marginWithBar - margin;
    expect(Math.abs(added - height), `${margin} to ${marginWithBar}`).toBeLessThanOrEqual(1);
  } finally {
    await setToolbarPreferences({ visible: true, position: `bottom` });
  }
});

test(`the document's resize handles stay at the document's edges when the button bar moves to another edge`, async () => {
  const offsets = () =>
    page.evaluate(() => {
      const paper = /** @type {HTMLElement} */ (document.querySelector(`.editor`));
      const edges = paper.getBoundingClientRect();
      return [edges.left, edges.right].map((edge, i) => {
        const side = i === 0 ? `left` : `right`;
        const handle = /** @type {HTMLElement} */ (
          document.querySelector(`.editor-resize-handle--${side}`)
        ).getBoundingClientRect();
        return Math.round(Math.abs(handle.left + handle.width / 2 - edge));
      });
    });
  try {
    for (const docked of [false, true]) {
      for (const position of /** @type {ToolbarPosition[]} */ ([`left`, `right`, `top`])) {
        await setToolbarPreferences({ position, docked });
        await expect.poll(offsets, `${position}, docked ${docked}`).toEqual([0, 0]);
      }
    }
  } finally {
    await setToolbarPreferences({ position: `bottom`, docked: false });
  }
});

test(`with the toolbar hidden the window can get narrower than the toolbar needs`, async () => {
  const before = await app.windowState();
  try {
    await shrinkWindow(before);
    await expectToolbarToFit(page);
    const shown = await app.windowState();
    await setToolbarPreferences({ visible: false });
    await shrinkWindow(shown);
  } finally {
    await setToolbarPreferences({ visible: true });
    await restoreWindow(before);
  }
});

test(`moving the toolbar to a side of a window too short for it makes the window taller`, async () => {
  const before = await app.windowState();
  try {
    await shrinkWindow(before);
    await expectToolbarToFit(page);
    const shrunk = await app.windowState();
    await setToolbarPreferences({ position: `left` });
    await expect
      .poll(async () => (await app.windowState()).innerHeight)
      .toBeGreaterThan(shrunk.innerHeight);
    await expectToolbarToFit(page);
  } finally {
    await setToolbarPreferences({ position: `bottom` });
    await restoreWindow(before);
  }
});

test(`the toolbar's position, whether it shows and whether it is docked are kept for the next launch`, async () => {
  test.slow();
  await setToolbarPreferences({ visible: false, position: `right`, docked: true });
  await closeApp(app);
  ({ app, page } = await launchApp([], { keepWindowSize: true }));
  try {
    await expect(page.locator(`.toolbar`)).toBeHidden();
    await expect(page.locator(`.toolbar`)).toHaveAttribute(`data-position`, `right`);
    await setToolbarPreferences({ visible: true });
    const { bar } = await dockedLayout();
    expect({ ...bar, left: 0 }).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  } finally {
    await setToolbarPreferences({ visible: true, position: `bottom`, docked: false });
  }
});

for (const docked of [false, true]) {
  test(`the table of contents cannot get wider than leaves room for the ${docked ? `docked ` : ``}toolbar`, async () => {
    const before = await app.windowState();
    const expectToFit = () => (docked ? expectDockedToolbarToFit() : expectToolbarToFit(page));
    await setToolbarPreferences({ docked });
    try {
      await shrinkWindow(before);
      await expectToFit();
      const handle = page.locator(`.toc-resize-handle`);
      const box = await handle.boundingBox();
      if (!box) throw new Error(`.toc-resize-handle not laid out`);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const shrunk = await app.windowState();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 400, y, { steps: 10 });
      await page.mouse.up();

      await expectToFit();
      const after = await app.windowState();
      expect({ width: after.innerWidth, height: after.innerHeight }).toEqual({
        width: shrunk.innerWidth,
        height: shrunk.innerHeight,
      });
    } finally {
      await page.evaluate(() => document.documentElement.style.removeProperty(`--toc-width`));
      await setToolbarPreferences({ docked: false });
      await restoreWindow(before);
    }
  });
}
