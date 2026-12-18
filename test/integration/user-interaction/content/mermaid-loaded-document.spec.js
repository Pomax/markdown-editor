/**
 * @fileoverview Integration tests on the fixture document with
 * mermaid diagrams: reopened with the cursor on its
 * "Logging in" heading at the top of the view, it keeps that heading where
 * it is in every frame drawn while the diagrams of its mermaid blocks are
 * drawn, and draws the diagrams in view before the others; closing the app
 * while they are drawn closes it at once; with it open nothing but the ToC
 * and the document can scroll; and the page never stops answering for
 * 100 ms or more while they are drawn.
 */

import path from 'node:path';
import { expect, test } from '@playwright/test';
import { closeApp, launchApp, projectRoot } from '../../test-utils.js';

const DOC = path.join(projectRoot, `test`, `fixtures`, `document-with-mermaid-diagrams.md`);

/**
 * Has a page note in `window.windowOverflow`, every 16 ms, each element
 * that can scroll or shows a scrollbar, other than the ToC and the
 * document: the window itself, the body, and every element of the UI
 * outside the ToC and the document, once per element and overflow style.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<void>}
 */
function watchScrolling(page) {
  return page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.windowOverflow = [];
    const start = performance.now();
    const allowed = `.toc-sidebar, .editor-container`;
    /** @type {Set<string>} */
    const seen = new Set();
    const note = (/** @type {Element} */ element, /** @type {string} */ what) => {
      const style = getComputedStyle(element);
      const key = `${what} ${style.overflowX}/${style.overflowY}`;
      if (seen.has(key)) return;
      seen.add(key);
      w.windowOverflow.push({
        t: Math.round(performance.now() - start),
        what: key,
        scroll: [element.scrollWidth, element.scrollHeight],
        client: [element.clientWidth, element.clientHeight],
      });
    };
    const name = (/** @type {Element} */ element) =>
      `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ``}${[...element.classList].map((c) => `.${c}`).join(``)}`;
    const scrolls = (/** @type {Element} */ element) => {
      const style = getComputedStyle(element);
      return (
        style.overflowX === `scroll` ||
        style.overflowY === `scroll` ||
        (style.overflowX === `auto` && element.scrollWidth > element.clientWidth) ||
        (style.overflowY === `auto` && element.scrollHeight > element.clientHeight)
      );
    };
    const walk = (/** @type {Element} */ element) => {
      for (const child of element.children) {
        if (child.matches(allowed)) continue;
        if (scrolls(child)) note(child, name(child));
        walk(child);
      }
    };
    setInterval(() => {
      const html = document.documentElement;
      if (
        html.scrollWidth > html.clientWidth ||
        html.scrollHeight > html.clientHeight ||
        scrollX !== 0 ||
        scrollY !== 0
      ) {
        note(html, `the window`);
      }
      if (scrolls(document.body)) note(document.body, `body`);
      walk(document.body);
    }, 16);
  });
}

test(`a document reopened at its cursor stays where it is while its diagrams are drawn, those in view first`, async () => {
  test.setTimeout(120_000);

  const first = await launchApp([/** @type {string} */ (DOC)]);
  /** @type {any} */
  let openFiles;
  try {
    await first.page.waitForFunction(() =>
      (window.editorAPI?.getContent() ?? ``).includes(`Logging in`),
    );
    await first.page.evaluate(() => {
      const editor = /** @type {any} */ (window).__editor;
      const heading = editor.syntaxTree.children.find(
        (/** @type {any} */ node) =>
          node.type.startsWith(`heading`) && node.content.trim() === `Logging in`,
      );
      editor.syntaxTree.treeCursor = { nodeId: heading.id, offset: 0 };
      editor.placeCursor();
      const element = editor.container.querySelector(`[data-node-id="${heading.id}"]`);
      const scroller = editor.container.parentElement;
      scroller.scrollTop +=
        element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    });
    await first.page.waitForTimeout(500);
    await first.page.evaluate(() => /** @type {any} */ (window).__flushOpenFiles?.());
    await first.app.saveOpenFiles();
    openFiles = await first.app.settings.get(`openFiles`);
  } finally {
    await closeApp(first.app);
  }

  const { app, page } = await launchApp();
  try {
    await page.waitForFunction(() => !!window.editorAPI);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.paints = [];
      w.watchedHeading = undefined;
      w.drawn = {};
      w.inViewAtLoad = undefined;
      const start = performance.now();
      setInterval(() => {
        const editor = w.__editor;
        const heading = editor?.syntaxTree?.children.find(
          (/** @type {any} */ node) =>
            node.type.startsWith(`heading`) && node.content.trim() === `Logging in`,
        );
        const element = heading && editor.container.querySelector(`[data-node-id="${heading.id}"]`);
        const scroller = editor?.container.parentElement;
        if (!element || !scroller) return;
        if (element !== w.watchedHeading) {
          w.painted?.disconnect();
          w.watchedHeading = element;
          const height = Math.round(element.getBoundingClientRect().height);
          const viewTop = scroller.getBoundingClientRect().top;
          const bandTop = Math.round(viewTop + height / 2);
          w.painted = new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                w.paints.push({
                  t: Math.round(entry.time - start),
                  top: Math.round(entry.boundingClientRect.top - viewTop),
                });
              }
            },
            {
              rootMargin: `${-bandTop}px 0px ${bandTop + height - innerHeight}px 0px`,
              threshold: Array.from({ length: height + 1 }, (_, i) => i / height),
            },
          );
          w.painted.observe(element);
        }
        const view = scroller.getBoundingClientRect();
        const t = Math.round(performance.now() - start);
        const top = Math.round(element.getBoundingClientRect().top - view.top);
        if (w.inViewAtLoad === undefined && (top < 0 || top >= view.height)) return;
        const boxes = [...editor.container.querySelectorAll(`[data-node-id] > .md-mermaid`)];
        const inView = (/** @type {Element} */ box) => {
          const rect = box.getBoundingClientRect();
          return rect.bottom > view.top && rect.top < view.bottom;
        };
        w.inViewAtLoad ??= boxes
          .filter(inView)
          .map((box) => /** @type {HTMLElement} */ (box.parentElement).dataset.nodeId);
        for (const box of boxes) {
          const id = /** @type {HTMLElement} */ (box.parentElement).dataset.nodeId ?? ``;
          if (!w.drawn[id] && (box.shadowRoot ?? box).querySelector(`svg`)) w.drawn[id] = t;
        }
      }, 16);
    });
    await app.restoreOpenFiles(openFiles);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const boxes = document.querySelectorAll(`.editor [data-node-id] > .md-mermaid`);
            return (
              boxes.length > 0 &&
              [...boxes].every((box) => (box.shadowRoot ?? box).querySelector(`svg`))
            );
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
    await page.waitForTimeout(1000);
    const { paints, drawn, inViewAtLoad } = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return { paints: w.paints, drawn: w.drawn, inViewAtLoad: w.inViewAtLoad };
    });
    const placedAt = paints.findIndex(
      (/** @type {{ top: number }} */ paint) => Math.abs(paint.top) <= 1,
    );
    /** @type {{ t: number, top: number }[]} */
    const placed = placedAt < 0 ? [] : paints.slice(placedAt);
    const inViewTimes = inViewAtLoad.map((/** @type {string} */ id) => drawn[id]);
    const otherTimes = Object.entries(drawn)
      .filter(([id]) => !inViewAtLoad.includes(id))
      .map(([, t]) => t);
    expect(placed.length).toBeGreaterThan(0);
    expect(placed.filter((paint) => Math.abs(paint.top) > 1)).toEqual([]);
    expect(inViewTimes.length).toBeGreaterThan(0);
    expect(Math.max(...inViewTimes)).toBeLessThanOrEqual(Math.min(...otherTimes));
  } finally {
    await closeApp(app);
  }
});

test(`closing the app while the diagrams of a document are drawn closes it at once`, async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp([/** @type {string} */ (DOC)]);
  try {
    await page.waitForFunction(
      () => document.querySelector(`.editor .md-mermaid[data-drawing]`) !== null,
    );
    const asked = Date.now();
    await app.requestClose({ testing: false });
    await expect
      .poll(async () => (await app.windowCount().catch(() => 0)) > 0, {
        timeout: 90_000,
        intervals: [100],
      })
      .toBe(false);
    const closedAfter = Date.now() - asked;
    expect(closedAfter).toBeLessThan(1000);
  } finally {
    await closeApp(app).catch(() => {});
  }
});

test(`with the document open nothing but the ToC and the document can scroll, at the window's starting size and at its smallest`, async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp([/** @type {string} */ (DOC)], { keepWindowSize: true });
  try {
    await page.waitForFunction(() => (window.editorAPI?.getContent() ?? ``).includes(`Logging in`));
    await watchScrolling(page);
    /** @type {any[]} */
    const measured = [];
    for (const size of [undefined, { width: 400, height: 300 }]) {
      if (size) await app.setWindowBounds(size);
      await page.waitForTimeout(1000);
      const { top, tabBarTop } = await app.bars.state();
      await page.setViewportSize({
        width: Math.round(top.width),
        height: Math.round(tabBarTop - top.height),
      });
      await page.waitForTimeout(3000);
      measured.push(
        await page.evaluate(() => {
          /** @type {object[]} */
          const sticking = [];
          const walk = (/** @type {Element} */ element) => {
            for (const child of element.children) {
              const rect = child.getBoundingClientRect();
              const style = getComputedStyle(child);
              if (rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1) {
                sticking.push({
                  tag: child.tagName,
                  id: child.id,
                  className: String(child.className).slice(0, 60),
                  right: Math.round(rect.right),
                  bottom: Math.round(rect.bottom),
                  overflow: style.overflow,
                });
              }
              if (!/auto|scroll|hidden|clip/.test(style.overflow)) walk(child);
            }
          };
          walk(document.body);
          const html = document.documentElement;
          return {
            inner: [innerWidth, innerHeight],
            html: {
              scroll: [html.scrollWidth, html.scrollHeight],
              client: [html.clientWidth, html.clientHeight],
            },
            body: {
              scroll: [document.body.scrollWidth, document.body.scrollHeight],
              client: [document.body.clientWidth, document.body.clientHeight],
            },
            sticking: sticking.slice(0, 15),
          };
        }),
      );
    }
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const boxes = document.querySelectorAll(`.editor [data-node-id] > .md-mermaid`);
            return (
              boxes.length > 0 &&
              [...boxes].every((box) => (box.shadowRoot ?? box).querySelector(`svg`))
            );
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
    const windowOverflow = await page.evaluate(() => /** @type {any} */ (window).windowOverflow);
    for (const entry of measured) {
      expect(entry.html.scroll[0]).toBeLessThanOrEqual(entry.inner[0]);
      expect(entry.html.scroll[1]).toBeLessThanOrEqual(entry.inner[1]);
    }
    expect(windowOverflow).toEqual([]);
  } finally {
    await closeApp(app);
  }
});

test(`while the diagrams of a document are drawn the page never stops answering for 100 ms or more`, async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp([/** @type {string} */ (DOC)]);
  try {
    await page.waitForFunction(() => !!(/** @type {any} */ (window).__editor));
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.gaps = [];
      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        if (now - last > 50) w.gaps.push({ at: Math.round(last), ms: Math.round(now - last) });
        last = now;
      }, 10);
    });
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const boxes = document.querySelectorAll(`.editor [data-node-id] > .md-mermaid`);
            return (
              boxes.length > 0 &&
              [...boxes].every((box) => (box.shadowRoot ?? box).querySelector(`svg`))
            );
          }),
        { timeout: 90_000 },
      )
      .toBe(true);
    /** @type {{ at: number, ms: number }[]} */
    const gaps = await page.evaluate(() => /** @type {any} */ (window).gaps);
    expect(Math.max(0, ...gaps.map((gap) => gap.ms))).toBeLessThan(100);
  } finally {
    await closeApp(app);
  }
});
