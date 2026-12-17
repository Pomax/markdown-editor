/**
 * @fileoverview Temporary integration tests on the markdown file named by
 * the MERMAID_DOC environment variable: reopened with the cursor on its
 * "Logging in" heading at the top of the view, it keeps that heading where
 * it is in every frame drawn while the diagrams of its mermaid blocks are
 * drawn, and draws the diagrams in view before the others; closing the app
 * while they are drawn closes it at once; with it open nothing but the ToC
 * and the document can scroll; and the page never stops answering for
 * 100 ms or more while they are drawn. The others measure, without
 * asserting: what can scroll while mermaid draws its diagrams in the
 * editor's own page, how long a busy iframe or a busy second window stops
 * the editor's page from answering, and what inserting a drawn diagram
 * costs.
 */

import { expect, test } from '@playwright/test';
import {
  clickTopRowButton,
  closeApp,
  launchApp,
  setWritingView,
  styleEditorPage,
} from '../../test-utils.js';

const DOC = process.env.MERMAID_DOC;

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
    /** @type {(Element | null)[]} */
    const allowed = [
      document.getElementById(`toc-sidebar`),
      document.getElementById(`editor-container`),
    ];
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
        if (allowed.includes(child)) continue;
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
  test.skip(!DOC, `MERMAID_DOC is not set`);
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
    console.log(
      `saved open files: ${JSON.stringify(openFiles, (key, value) => (key === `path` || key === `filePath` ? `-` : value))}`,
    );
  } finally {
    await closeApp(first.app);
  }

  const { app, page } = await launchApp();
  /** @type {string[]} */
  const errors = [];
  page.on(`console`, (message) => {
    if (message.type() === `error`) errors.push(message.text());
  });
  try {
    await page.waitForFunction(() => !!window.editorAPI);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.paints = [];
      w.watchedHeading = undefined;
      w.drawn = {};
      w.inViewAtLoad = undefined;
      w.events = [];
      const start = performance.now();
      const now = () => Math.round(performance.now() - start);
      w.overflow = undefined;
      setInterval(() => {
        const scroller = w.__editor?.container.parentElement;
        if (!scroller || w.overflow || scroller.scrollWidth <= scroller.clientWidth) return;
        const right = scroller.getBoundingClientRect().left + scroller.clientWidth;
        const wide = [...scroller.querySelectorAll(`*`)].filter(
          (element) => element.getBoundingClientRect().right > right + 1,
        );
        const sticking = new Set(wide);
        w.overflow = {
          t: now(),
          scrollWidth: scroller.scrollWidth,
          clientWidth: scroller.clientWidth,
          outermost: wide
            .filter((element) => !sticking.has(element.parentElement))
            .slice(0, 8)
            .map((element) => ({
              past: Math.round(element.getBoundingClientRect().right - right),
              html: element.outerHTML.slice(0, 160),
            })),
        };
      }, 16);
      const where = () => {
        const editor = w.__editor;
        const scroller = editor.container.parentElement;
        const heading = editor.syntaxTree?.children.find(
          (/** @type {any} */ node) =>
            node.type.startsWith(`heading`) && node.content.trim() === `Logging in`,
        );
        const element = heading && editor.container.querySelector(`[data-node-id="${heading.id}"]`);
        return {
          scrollTop: Math.round(scroller?.scrollTop ?? -1),
          headingTop: element
            ? Math.round(element.getBoundingClientRect().top - scroller.getBoundingClientRect().top)
            : null,
        };
      };
      const renderer = w.__editor.writingRenderer;
      const pick = renderer.nearestWaitingMermaid.bind(renderer);
      renderer.nearestWaitingMermaid = () => {
        const source = pick();
        const editor = w.__editor;
        const scroller = editor.container.parentElement;
        const box = [
          ...editor.container.querySelectorAll(`[data-node-id] > .md-mermaid[data-drawing]`),
        ].find(
          (element) =>
            editor.syntaxTree.findNodeById(element.parentElement.dataset.nodeId)?.content ===
            source,
        );
        const cursorId = editor.syntaxTree?.treeCursor?.nodeId;
        const cursorElement =
          cursorId && editor.container.querySelector(`[data-node-id="${cursorId}"]`);
        w.events.push({
          t: now(),
          what: `pick`,
          boxTop: box
            ? Math.round(box.getBoundingClientRect().top - scroller.getBoundingClientRect().top)
            : null,
          cursor: cursorId ? editor.syntaxTree.findNodeById(cursorId)?.content.slice(0, 20) : null,
          cursorTop: cursorElement
            ? Math.round(
                cursorElement.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
              )
            : null,
          ...where(),
        });
        return source;
      };
      /** @type {WeakMap<Element, number>} */
      const heights = new WeakMap();
      /** @type {WeakSet<Element>} */
      const observed = new WeakSet();
      const resizes = new ResizeObserver((entries) => {
        if (w.inViewAtLoad === undefined) return;
        const scroller = w.__editor.container.parentElement;
        for (const entry of entries) {
          const element = /** @type {HTMLElement} */ (entry.target);
          const height = Math.round(element.getBoundingClientRect().height);
          const before = heights.get(element);
          heights.set(element, height);
          if (before === undefined || before === height) continue;
          w.events.push({
            t: now(),
            what: `resize`,
            block: element.className,
            tag: element.tagName,
            html: element.outerHTML.slice(0, 160),
            top: Math.round(
              element.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
            ),
            from: before,
            to: height,
            ...where(),
          });
        }
      });
      setInterval(() => {
        for (const element of w.__editor.container.querySelectorAll(`:scope > [data-node-id]`)) {
          if (observed.has(element)) continue;
          observed.add(element);
          heights.set(element, Math.round(element.getBoundingClientRect().height));
          resizes.observe(element);
        }
      }, 16);
      const redraw = renderer.renderDrawnMermaid.bind(renderer);
      renderer.renderDrawnMermaid = (/** @type {string} */ source) => {
        const before = where();
        redraw(source);
        w.events.push({ t: now(), what: `redraw`, before, after: where() });
      };
      w.__editor.container.parentElement.addEventListener(`scroll`, () =>
        w.events.push({ t: now(), what: `scroll`, ...where() }),
      );
      const fullRender = w.__editor.fullRender.bind(w.__editor);
      w.__editor.fullRender = (/** @type {any[]} */ ...args) => {
        const result = fullRender(...args);
        const tree = w.__editor.syntaxTree;
        const cursorId = tree?.treeCursor?.nodeId;
        w.events.push({
          t: now(),
          what: `fullRender`,
          cursor: cursorId ? tree.findNodeById(cursorId)?.content.slice(0, 20) : null,
          ...where(),
        });
        return result;
      };
      const callers = () => new Error().stack?.split(`\n`).slice(2, 7).join(` | `);
      const scrollIntoView = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (/** @type {any} */ options) {
        const before = where();
        scrollIntoView.call(this, options);
        w.events.push({
          t: now(),
          what: `scrollIntoView`,
          target: this.outerHTML.slice(0, 80),
          options,
          before,
          after: where(),
          callers: callers(),
        });
      };
      const scrollTop = /** @type {PropertyDescriptor} */ (
        Object.getOwnPropertyDescriptor(Element.prototype, `scrollTop`)
      );
      Object.defineProperty(Element.prototype, `scrollTop`, {
        ...scrollTop,
        set(/** @type {number} */ value) {
          if (this !== w.__editor?.container.parentElement) {
            scrollTop.set?.call(this, value);
            return;
          }
          const before = where();
          scrollTop.set?.call(this, value);
          w.events.push({
            t: now(),
            what: `scrollTop set`,
            value: Math.round(value),
            before,
            after: where(),
            callers: callers(),
          });
        },
      });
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
            const boxes = document.querySelectorAll(`#editor [data-node-id] > .md-mermaid`);
            return (
              boxes.length > 0 &&
              [...boxes].every((box) => (box.shadowRoot ?? box).querySelector(`svg`))
            );
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
    await page.waitForTimeout(1000);
    const { paints, drawn, inViewAtLoad, events, overflow } = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return {
        paints: w.paints,
        drawn: w.drawn,
        inViewAtLoad: w.inViewAtLoad,
        events: w.events,
        overflow: w.overflow,
      };
    });
    console.log(`horizontal overflow: ${JSON.stringify(overflow)}`);
    console.log(events.map((/** @type {any} */ event) => JSON.stringify(event)).join(`\n`));
    const placedAt = paints.findIndex(
      (/** @type {{ top: number }} */ paint) => Math.abs(paint.top) <= 1,
    );
    /** @type {{ t: number, top: number }[]} */
    const placed = placedAt < 0 ? [] : paints.slice(placedAt);
    const inViewTimes = inViewAtLoad.map((/** @type {string} */ id) => drawn[id]);
    const otherTimes = Object.entries(drawn)
      .filter(([id]) => !inViewAtLoad.includes(id))
      .map(([, t]) => t);
    console.log(`heading top in the frames drawn: ${JSON.stringify(paints)}`);
    console.log(`drawn in view at load: ${JSON.stringify(inViewTimes)}`);
    console.log(`drawn out of view at load: ${JSON.stringify(otherTimes)}`);
    expect(placed.length).toBeGreaterThan(0);
    expect(placed.filter((paint) => Math.abs(paint.top) > 1)).toEqual([]);
    expect(inViewTimes.length).toBeGreaterThan(0);
    expect(Math.max(...inViewTimes)).toBeLessThanOrEqual(Math.min(...otherTimes));
  } finally {
    if (errors.length > 0) console.log(errors.join(`\n`));
    await closeApp(app);
  }
});

test(`closing the app while the diagrams of a document are drawn closes it at once`, async () => {
  test.skip(!DOC, `MERMAID_DOC is not set`);
  test.setTimeout(120_000);
  const { app, page } = await launchApp([/** @type {string} */ (DOC)]);
  /** @type {string[]} */
  const steps = [];
  page.on(`console`, (message) => {
    if (message.text().startsWith(`CLOSE-STEP`)) steps.push(message.text());
  });
  try {
    await page.waitForFunction(
      () => document.querySelector(`#editor .md-mermaid[data-drawing]`) !== null,
    );
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      const start = performance.now();
      const step = (/** @type {string} */ what) =>
        console.log(`CLOSE-STEP ${what} at ${Math.round(performance.now() - start)} ms`);
      const flush = w.__flushOpenFiles;
      w.__flushOpenFiles = async (/** @type {any[]} */ ...args) => {
        step(`flush called`);
        const result = await flush?.(...args);
        step(`flush done`);
        return result;
      };
      const unsaved = w.editorAPI.hasUnsavedChanges.bind(w.editorAPI);
      w.editorAPI.hasUnsavedChanges = () => {
        step(`hasUnsavedChanges called`);
        return unsaved();
      };
      step(`close asked`);
    });
    const asked = Date.now();
    await app.requestClose({ testing: false });
    await expect
      .poll(async () => (await app.windowCount().catch(() => 0)) > 0, {
        timeout: 90_000,
        intervals: [100],
      })
      .toBe(false);
    const closedAfter = Date.now() - asked;
    console.log(steps.join(`\n`));
    console.log(`the window closed ${closedAfter} ms after the close was asked for`);
    expect(closedAfter).toBeLessThan(1000);
  } finally {
    await closeApp(app).catch(() => {});
  }
});

test(`with the document open nothing but the ToC and the document can scroll, at the window's starting size and at its smallest`, async () => {
  test.skip(!DOC, `MERMAID_DOC is not set`);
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
            const boxes = document.querySelectorAll(`#editor [data-node-id] > .md-mermaid`);
            return (
              boxes.length > 0 &&
              [...boxes].every((box) => (box.shadowRoot ?? box).querySelector(`svg`))
            );
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
    const windowOverflow = await page.evaluate(() => /** @type {any} */ (window).windowOverflow);
    console.log(measured.map((entry) => JSON.stringify(entry)).join(`\n`));
    console.log(
      `what can scroll besides the ToC and the document: ${JSON.stringify(windowOverflow)}`,
    );
    for (const entry of measured) {
      expect(entry.html.scroll[0]).toBeLessThanOrEqual(entry.inner[0]);
      expect(entry.html.scroll[1]).toBeLessThanOrEqual(entry.inner[1]);
    }
    expect(windowOverflow).toEqual([]);
  } finally {
    await closeApp(app);
  }
});

test(`what can scroll besides the ToC and the document while mermaid draws the document's diagrams in the editor's own page`, async () => {
  test.skip(!DOC, `MERMAID_DOC is not set`);
  test.setTimeout(120_000);
  const { app, page } = await launchApp([/** @type {string} */ (DOC)], { keepWindowSize: true });
  try {
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const boxes = document.querySelectorAll(`#editor [data-node-id] > .md-mermaid`);
            return (
              boxes.length > 0 &&
              [...boxes].every((box) => (box.shadowRoot ?? box).querySelector(`svg`))
            );
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
    await watchScrolling(page);
    const drawn = await page.evaluate(async () => {
      const editor = /** @type {any} */ (window).__editor;
      const sources = new Set(
        [...document.querySelectorAll(`#editor [data-node-id] > .md-mermaid`)].map(
          (box) =>
            editor.syntaxTree.findNodeById(
              /** @type {HTMLElement} */ (box.parentElement).dataset.nodeId,
            )?.content,
        ),
      );
      const url = new URL(`/web/scripts/editor/renderers/writing/mermaid.js`, location.href).href;
      const { drawInThisPage } = await import(url);
      for (const source of sources) await drawInThisPage(source);
      return sources.size;
    });
    await page.waitForTimeout(500);
    const windowOverflow = await page.evaluate(() => /** @type {any} */ (window).windowOverflow);
    console.log(
      `drew ${drawn} diagrams in the editor's own page; what could scroll besides the ToC and the document: ${JSON.stringify(windowOverflow)}`,
    );
  } finally {
    await closeApp(app);
  }
});

test(`while the diagrams of a document are drawn the page never stops answering for 100 ms or more`, async () => {
  test.skip(!DOC, `MERMAID_DOC is not set`);
  test.setTimeout(120_000);
  const { app, page } = await launchApp([/** @type {string} */ (DOC)]);
  try {
    await page.waitForFunction(() => !!(/** @type {any} */ (window).__editor));
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.gaps = [];
      w.renders = [];
      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        if (now - last > 50) w.gaps.push({ at: Math.round(last), ms: Math.round(now - last) });
        last = now;
      }, 10);
      const editor = w.__editor;
      const renderer = editor.writingRenderer;
      let parts = { dom: 0, media: 0, layout: 0 };
      const innerRenderNodes = renderer.renderNodes.bind(renderer);
      renderer.renderNodes = (/** @type {any[]} */ ...args) => {
        const start = performance.now();
        const result = innerRenderNodes(...args);
        const done = performance.now();
        void document.body.offsetHeight;
        parts.dom += done - start;
        parts.layout += performance.now() - done;
        return result;
      };
      const watchMediaHeights = renderer.watchMediaHeights.bind(renderer);
      renderer.watchMediaHeights = (/** @type {any[]} */ ...args) => {
        const start = performance.now();
        const result = watchMediaHeights(...args);
        parts.media += performance.now() - start;
        return result;
      };
      const renderNodes = editor.renderNodes.bind(editor);
      editor.renderNodes = (/** @type {any} */ hints) => {
        const start = performance.now();
        parts = { dom: 0, media: 0, layout: 0 };
        try {
          return renderNodes(hints);
        } finally {
          const ms = performance.now() - start;
          w.renders.push({
            at: Math.round(start),
            ms: Math.round(ms),
            ids: hints?.updated?.length ?? 0,
            domWithMediaMs: Math.round(parts.dom),
            mediaMs: Math.round(parts.media),
            layoutMs: Math.round(parts.layout),
            otherMs: Math.round(ms - parts.dom - parts.layout),
          });
        }
      };
    });
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const boxes = document.querySelectorAll(`#editor [data-node-id] > .md-mermaid`);
            return (
              boxes.length > 0 &&
              [...boxes].every((box) => (box.shadowRoot ?? box).querySelector(`svg`))
            );
          }),
        { timeout: 90_000 },
      )
      .toBe(true);
    /** @type {{ gaps: { at: number, ms: number }[], renders: { at: number, ms: number }[] }} */
    const { gaps, renders } = await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      return { gaps: w.gaps, renders: w.renders };
    });
    const during = (/** @type {{ at: number, ms: number }} */ gap) =>
      renders.filter(
        (/** @type {{ at: number, ms: number }} */ render) =>
          render.at < gap.at + gap.ms && render.at + render.ms > gap.at,
      );
    const longest = [...gaps].sort((a, b) => b.ms - a.ms).slice(0, 12);
    console.log(
      `${gaps.length} gaps over 50 ms, ${gaps.reduce((sum, gap) => sum + gap.ms, 0)} ms in all; ${renders.length} renderNodes calls, ${renders.reduce((sum, render) => sum + render.ms, 0)} ms in all`,
    );
    console.log(
      longest
        .map(
          (gap) =>
            `gap of ${gap.ms} ms at ${gap.at} ms, renderNodes in it: ${JSON.stringify(during(gap))}`,
        )
        .join(`\n`),
    );
    expect(Math.max(0, ...gaps.map((gap) => gap.ms))).toBeLessThan(100);
  } finally {
    await closeApp(app);
  }
});

test(`how long a busy iframe or a busy second window stops the editor's page from answering`, async () => {
  test.skip(!DOC, `MERMAID_DOC is not set`);
  test.setTimeout(60_000);
  const { app, page } = await launchApp();
  try {
    await page.waitForFunction(() => !!window.editorAPI);
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.longestGap = 0;
      let last = performance.now();
      setInterval(() => {
        const now = performance.now();
        w.longestGap = Math.max(w.longestGap, now - last);
        last = now;
      }, 10);
    });
    const longestGapWhile = async (/** @type {() => Promise<unknown>} */ start) => {
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        /** @type {any} */ (window).longestGap = 0;
      });
      await start();
      await page.waitForTimeout(3000);
      return Math.round(await page.evaluate(() => /** @type {any} */ (window).longestGap));
    };
    const busyFrame = `<script>addEventListener('message', () => { const end = performance.now() + 1500; while (performance.now() < end); });</script>`;
    /** @type {Record<string, number>} */
    const gaps = {};
    for (const [kind, sandbox] of [
      [`same-origin iframe`, ``],
      [`sandboxed iframe`, `allow-scripts`],
    ]) {
      const loaded = await page.evaluate(
        ({ html, sandbox }) => {
          const frame = document.createElement(`iframe`);
          if (sandbox) frame.setAttribute(`sandbox`, sandbox);
          frame.srcdoc = html;
          document.getElementById(`busy-frame`)?.remove();
          frame.id = `busy-frame`;
          document.body.appendChild(frame);
          return new Promise((resolve) => {
            frame.addEventListener(`load`, () => resolve(`loaded`), { once: true });
            setTimeout(() => resolve(`no load event in 5 s`), 5000);
          });
        },
        { html: busyFrame, sandbox },
      );
      console.log(`${kind}: ${loaded}`);
      gaps[kind] = await longestGapWhile(() =>
        page.evaluate(() =>
          /** @type {HTMLIFrameElement} */ (
            document.getElementById(`busy-frame`)
          ).contentWindow?.postMessage(`go`, `*`),
        ),
      );
      console.log(`${kind}: longest gap ${gaps[kind]} ms`);
    }
    await setWritingView(page);
    await clickTopRowButton(app, `edit-style`);
    console.log(`Edit Style clicked`);
    const panel = await styleEditorPage(app);
    console.log(`Edit Style window found`);
    gaps[`second window`] = await longestGapWhile(() =>
      panel.evaluate(() => {
        setTimeout(() => {
          const end = performance.now() + 1500;
          while (performance.now() < end);
        }, 0);
      }),
    );
    gaps[`nothing busy`] = await longestGapWhile(async () => {});
    console.log(`longest gap in the editor's page: ${JSON.stringify(gaps)}`);
  } finally {
    await closeApp(app);
  }
});

test(`what inserting a drawn diagram into the document costs, by how it is inserted`, async () => {
  test.skip(!DOC, `MERMAID_DOC is not set`);
  test.setTimeout(120_000);
  const { app, page } = await launchApp([/** @type {string} */ (DOC)]);
  try {
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const boxes = document.querySelectorAll(`#editor [data-node-id] > .md-mermaid`);
            return (
              boxes.length > 0 &&
              [...boxes].every((box) => (box.shadowRoot ?? box).querySelector(`svg`))
            );
          }),
        { timeout: 90_000 },
      )
      .toBe(true);
    await page.waitForTimeout(1000);
    const costs = await page.evaluate(() => {
      const svg = /** @type {Element} */ (
        document.querySelector(`#editor .md-mermaid`)?.shadowRoot?.querySelector(`svg`)
      ).outerHTML;
      const container = /** @type {HTMLElement} */ (document.querySelector(`#editor`));
      const insert = (/** @type {(holder: HTMLElement) => void} */ fill) => {
        const holder = document.createElement(`div`);
        fill(holder);
        const start = performance.now();
        container.prepend(holder);
        void document.body.offsetHeight;
        const ms = performance.now() - start;
        holder.remove();
        void document.body.offsetHeight;
        return Math.round(ms);
      };
      /** @type {Record<string, number[]>} */
      const result = { svg: [], svgWithoutStyle: [], image: [], shadow: [], paragraph: [] };
      for (let i = 0; i < 3; i++) {
        result.shadow.push(
          insert((holder) => {
            holder.attachShadow({ mode: `open` }).innerHTML = svg;
          }),
        );
        result.svg.push(
          insert((holder) => {
            holder.innerHTML = svg;
          }),
        );
        result.svgWithoutStyle.push(
          insert((holder) => {
            holder.innerHTML = svg;
            holder.querySelector(`style`)?.remove();
          }),
        );
        result.image.push(
          insert((holder) => {
            const image = document.createElement(`img`);
            image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
            holder.appendChild(image);
          }),
        );
        result.paragraph.push(
          insert((holder) => {
            holder.textContent = `a paragraph`;
          }),
        );
      }
      return { svgLength: svg.length, ...result };
    });
    console.log(`ms to insert and lay out: ${JSON.stringify(costs)}`);
  } finally {
    await closeApp(app);
  }
});
