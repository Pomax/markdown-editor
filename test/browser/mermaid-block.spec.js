/**
 * @fileoverview Browser tests for how mermaid code blocks render in the
 * writing view. A mermaid block the cursor is not on shows the diagram
 * mermaid draws of it, and a placeholder for source mermaid cannot draw;
 * the one the cursor is on shows its source, tagged mermaid; clicking a
 * diagram puts the cursor at the start of its block; a document without a
 * mermaid block does not load mermaid; and every mermaid block of a
 * document shows its diagram without a click, whether the document is
 * loaded before mermaid is or once it is.
 */

import { expect, test } from '@playwright/test';
import {
  clickInEditor,
  countDrawnMermaidRenders,
  DIAGRAMS,
  drawnMermaidRenders,
  loadContent,
  manyDiagrams,
  openServedPage,
  setWritingView,
  treeCursorTextAround,
} from '../integration/test-utils.js';

/** @type {import('@playwright/test').Page} */
let page;

/** @type {() => Promise<void>} */
let close;

test.beforeAll(async ({ browser }) => {
  ({ page, close } = await openServedPage(browser));
});

test.afterAll(async () => {
  await close();
});

/** The source of a diagram mermaid draws. */
const GRAPH = `graph TD; A-->B`;

/** The source of a diagram of each kind the mermaid bundle has. */
const KINDS = {
  flowchart: `flowchart LR\nA@{ shape: circle, label: "One" } -->|to| B["\`**bold**\`"]\nsubgraph S\nB --> C\nend`,
  'flowchart with settings': `---\ntitle: Title\nconfig:\n  look: handDrawn\n  layout: elk\n---\nflowchart TD\nA --> B`,
  sequence: `sequenceDiagram\nAlice->>Bob: Hi\nBob-->>Alice: Hello`,
  class: `classDiagram\nAnimal <|-- Duck\nAnimal : +int age`,
  state: `stateDiagram-v2\n[*] --> Still\nStill --> [*]`,
  er: `erDiagram\nCUSTOMER ||--o{ ORDER : places`,
  gantt: `gantt\ndateFormat YYYY-MM-DD\nsection A\nTask :a1, 2026-01-01, 3d`,
  pie: `pie\n"Dogs" : 3\n"Cats" : 2`,
  git: `gitGraph\ncommit\nbranch dev\ncommit`,
  journey: `journey\ntitle Day\nsection Work\nTea: 5: Me`,
  timeline: `timeline\n2002 : One\n2004 : Two`,
  quadrant: `quadrantChart\nx-axis Low --> High\ny-axis Low --> High\nA: [0.3, 0.6]`,
  xychart: `xychart-beta\nx-axis [a, b]\nbar [1, 2]`,
  requirement: `requirementDiagram\nrequirement r {\nid: 1\ntext: t\nrisk: high\nverifymethod: test\n}`,
  kanban: `kanban\ntodo[Todo]\n  t1[Task]@{ assigned: 'me' }`,
  block: `block-beta\ncolumns 2\na b`,
  packet: `packet-beta\n0-15: "Source"\n16-31: "Target"`,
  sankey: `sankey-beta\nA,B,10`,
  c4: `C4Context\nPerson(a, "A")\nSystem(b, "B")\nRel(a, b, "uses")`,
  radar: `radar-beta\naxis a, b, c\ncurve x{1, 2, 3}`,
  treemap: `treemap-beta\n"A"\n  "B": 10`,
  info: `info`,
  'use case': `usecase-beta\nactor User\nUser --> Login(Log in)`,
  swimlane: `swimlane-beta LR\nsubgraph Lane\nA --> B\nend`,
  agentflow: `agentflow-beta\nA --> B`,
  'tree view': `treeView-beta\n"root"\n  "child"`,
  'event modeling': `eventmodeling\n\ntf 01 ui Screen\ntf 02 cmd Add`,
  ishikawa: `ishikawa-beta\nProblem\n  Cause\n    Detail`,
  venn: `venn-beta\nset A\nset B\nunion A,B`,
  wardley: `wardley-beta\ntitle Map\ncomponent Tea [0.5, 0.5]`,
  cynefin: `cynefin-beta\nclear\n  "Item"`,
  railroad: `railroad-beta\nrule = choice(terminal("a"), terminal("b")) ;`,
  'railroad ebnf': `railroad-ebnf-beta\nrule = "a" | "b" ;`,
  'railroad abnf': `railroad-abnf-beta\nrule = "a" / "b" ;`,
  'railroad peg': `railroad-peg-beta\nrule <- "a" / "b" ;`,
};

test.describe(`Mermaid blocks in the writing view`, () => {
  test(`a document without a mermaid block does not load mermaid`, async ({ browser }) => {
    const served = await openServedPage(browser);
    await setWritingView(served.page);
    await loadContent(served.page, `\`\`\`js\nx\n\`\`\`\n\nafter`);

    const editor = served.page.locator(`#editor`);
    await clickInEditor(served.page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    await expect(editor.locator(`.md-code-block code`)).toBeVisible();

    const loaded = await served.page.evaluate(() => ({
      scripts: [...document.scripts].filter((script) => script.src.includes(`mermaid`)).length,
      mermaid: `mermaid` in window,
    }));
    await served.close();
    expect(loaded).toEqual({ scripts: 0, mermaid: false });
  });

  test(`a mermaid block the cursor is not on shows the diagram mermaid draws of it`, async () => {
    await setWritingView(page);
    await loadContent(page, `\`\`\`mermaid\n${GRAPH}\n\`\`\`\n\nafter`);

    const editor = page.locator(`#editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));

    await expect(editor.locator(`.md-code-block .md-mermaid svg`)).toBeVisible();
    await expect(editor.locator(`.md-code-block .md-mermaid`)).toHaveAttribute(
      `contenteditable`,
      `false`,
    );
    await expect(editor.locator(`.md-code-block code`)).toHaveCount(0);
  });

  test(`the bundle draws a diagram of each kind it has`, async () => {
    test.setTimeout(30_000);
    const drawn = await page.evaluate(async (kinds) => {
      /** @type {Record<string, string>} */
      const results = {};
      for (const [index, [kind, source]] of Object.entries(kinds).entries()) {
        try {
          const { svg } = await window.mermaid.render(`kind-${index}`, source);
          results[kind] = svg.startsWith(`<svg`) ? `drawn` : svg;
        } catch (error) {
          results[kind] = String(error);
        }
      }
      return results;
    }, KINDS);
    expect(drawn).toEqual(Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, `drawn`])));
  });

  test(`clicking a diagram puts the cursor at the start of its block, which shows its source tagged mermaid`, async () => {
    await setWritingView(page);
    await loadContent(page, `\`\`\`mermaid\n${GRAPH}\n\`\`\`\n\nafter`);

    const editor = page.locator(`#editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));
    const diagram = editor.locator(`.md-code-block .md-mermaid svg`);
    await expect(diagram).toBeVisible();

    await clickInEditor(page, diagram);

    const block = editor.locator(`.md-code-block[data-has-focus]`);
    await expect(block.locator(`[data-lang].top`)).toHaveText(`mermaid`);
    await expect(block.locator(`code.md-content`)).toHaveText(`${GRAPH}\n`);
    await expect(editor.locator(`.md-mermaid`)).toHaveCount(0);
    expect(await treeCursorTextAround(page, 1, 5)).toEqual({
      type: `code-block`,
      before: ``,
      after: GRAPH.slice(0, 5),
    });
  });

  test(`source mermaid cannot draw shows the invalid Mermaid diagram placeholder`, async () => {
    await setWritingView(page);
    await loadContent(page, `\`\`\`mermaid\nnot a diagram\n\`\`\`\n\nafter`);

    const editor = page.locator(`#editor`);
    await clickInEditor(page, editor.locator(`.md-paragraph`, { hasText: `after` }));

    await expect(editor.locator(`.md-code-block .md-mermaid`)).toHaveText(
      `invalid Mermaid diagram`,
    );
    await expect(editor.locator(`.md-code-block .md-mermaid svg`)).toHaveCount(0);
    expect(await page.locator(`body > [id^="dmermaid-"]`).count()).toBe(0);
  });

  test(`every mermaid block of a document loaded before mermaid is shows its diagram without a click, with one render of its blocks per diagram drawn`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const served = await openServedPage(browser);
    try {
      await setWritingView(served.page);
      expect(await served.page.evaluate(() => `mermaid` in window)).toBe(false);
      await countDrawnMermaidRenders(served.page);
      await loadContent(served.page, manyDiagrams(`Before`));
      await expect(served.page.locator(`#editor .md-mermaid svg`)).toHaveCount(DIAGRAMS, {
        timeout: 15_000,
      });
      expect(await drawnMermaidRenders(served.page)).toBeLessThanOrEqual(DIAGRAMS);
    } finally {
      await served.close();
    }
  });

  test(`every mermaid block of a document loaded once mermaid is ready shows its diagram without a click, with one render of its blocks per diagram drawn`, async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const served = await openServedPage(browser);
    try {
      await setWritingView(served.page);
      await loadContent(served.page, `start\n\n\`\`\`mermaid\n${GRAPH}\n\`\`\``);
      await expect(served.page.locator(`#editor .md-mermaid svg`)).toHaveCount(1);
      expect(await served.page.evaluate(() => `mermaid` in window)).toBe(true);
      await countDrawnMermaidRenders(served.page);
      await loadContent(served.page, manyDiagrams(`After`));
      await expect(served.page.locator(`#editor .md-mermaid svg`)).toHaveCount(DIAGRAMS, {
        timeout: 15_000,
      });
      expect(await drawnMermaidRenders(served.page)).toBeLessThanOrEqual(DIAGRAMS);
    } finally {
      await served.close();
    }
  });
});
