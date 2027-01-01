/**
 * @fileoverview Builds a standalone HTML document from the editor's
 * syntax tree: the HTML the tree is written as, with highlighted code,
 * rendered math, drawn charts and each table of contents written in the
 * document as a list of links to its headings, and its CSS in style
 * elements in its head.
 */

/// <reference path="../../../../types.d.ts" />

import { SyntaxNode } from '../../../../parser/syntax-node.js';
import { scopedCss } from '../../editor/renderers/writing/document-style.js';
import { mathHTML } from '../../editor/renderers/writing/math.js';
import {
  INVALID_MERMAID,
  mermaidDiagram,
  mermaidDrawing,
} from '../../editor/renderers/writing/mermaid.js';
import { highlightTokens } from '../../editor/syntax-highlighter/index.js';

/**
 * The page's base stylesheet, which sets the custom properties the other
 * stylesheets use, relative to the page's own URL.
 */
const BASE_STYLESHEET = `styles/main.css`;

/**
 * The stylesheet of the editor's CSS for documents, relative to the
 * page's own URL.
 */
const DOCUMENT_STYLESHEET = `styles/editor.css`;

/**
 * The stylesheet for highlighted code, relative to the page's own URL.
 */
const HIGHLIGHT_STYLESHEET = `styles/syntax-highlight.css`;

/**
 * The stylesheet for math, relative to the page's own URL.
 */
const MATH_STYLESHEET = `../lib/katex/katex.min.css`;

/**
 * CSS custom properties the preferences dialog sets on the root element.
 * @type {string[]}
 */
const PAGE_VARIABLES = [
  `--page-max-width`,
  `--page-padding-top`,
  `--page-padding-right`,
  `--page-padding-bottom`,
  `--page-padding-left`,
  `--page-bg`,
  `--page-text`,
];

/**
 * Returns the document title: the text of the first heading, or the
 * file name without its extension when there is no heading.
 * @param {SyntaxNode[]} nodes - Every node of the document, in document order
 * @param {string} filePath
 * @returns {string}
 */
function documentTitle(nodes, filePath) {
  const heading = nodes.find((node) => /^heading[1-6]$/.test(node.type));
  const text = heading?.toBareText().trim();
  if (text) return text;
  const fileName = filePath.split(/[\\/]/).pop() ?? ``;
  return fileName.replace(/\.[^.]+$/, ``) || `Untitled`;
}

/**
 * The CSS of one of the page's stylesheets as it applies to an exported
 * document: each rule the stylesheet scopes to an element of the editor is
 * scoped to the document's body, and its other rules are as written.
 * @param {string} path - The stylesheet, relative to the page's own URL
 * @returns {Promise<string>}
 */
async function documentCss(path) {
  const rules = [...(await pageStylesheet(path)).cssRules]
    .map((rule) => {
      const scope = /** @type {CSSGroupingRule & { start?: string | null }} */ (rule);
      if (typeof scope.start !== `string`) return rule.cssText;
      return scopedCss([...scope.cssRules].map((inner) => inner.cssText).join(`\n`), `body`);
    })
    .join(`\n`);
  return `${await variablesOf(rules)}\n${rules}`;
}

/**
 * One of the page's stylesheets, parsed.
 * @param {string} path - The stylesheet, relative to the page's own URL
 * @returns {Promise<CSSStyleSheet>}
 */
async function pageStylesheet(path) {
  const response = await fetch(new URL(path, location.href));
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(await response.text());
  return sheet;
}

/**
 * A `:root` rule declaring the custom properties CSS uses, directly or
 * through one another, as the page's base stylesheet sets them.
 * @param {string} css
 * @returns {Promise<string>}
 */
async function variablesOf(css) {
  const base = await pageStylesheet(BASE_STYLESHEET);
  const root = [...base.cssRules].find(
    (rule) => rule instanceof CSSStyleRule && rule.selectorText === `:root`,
  );
  if (!(root instanceof CSSStyleRule)) return ``;
  /** @type {Set<string>} */
  const used = new Set();
  const pending = [css];
  while (pending.length > 0) {
    for (const [, name] of (pending.pop() ?? ``).matchAll(/var\((--[\w-]+)/g)) {
      const value = root.style.getPropertyValue(name);
      if (!value || used.has(name)) continue;
      used.add(name);
      pending.push(value);
    }
  }
  const declarations = [...root.style]
    .filter((name) => used.has(name))
    .map((name) => `${name}: ${root.style.getPropertyValue(name).trim()};`);
  return `:root { ${declarations.join(` `)} }`;
}

/**
 * The content of a URL as a `data:` URL.
 * @param {URL} url
 * @returns {Promise<string>}
 */
async function dataUrl(url) {
  const blob = await (await fetch(url)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener(`load`, () => resolve(String(reader.result)));
    reader.addEventListener(`error`, () => reject(reader.error));
    reader.readAsDataURL(blob);
  });
}

/**
 * The CSS for math, with each font it loads held in the CSS itself.
 * @returns {Promise<string>}
 */
async function mathCss() {
  const stylesheet = new URL(MATH_STYLESHEET, location.href);
  let css = await (await fetch(stylesheet)).text();
  css = css.replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("[^"]+"\)/g, ``);
  const fonts = new Set(
    [...css.matchAll(/url\((fonts\/[^)]+\.woff2)\)/g)].map((match) => match[1]),
  );
  for (const font of fonts) {
    css = css.replaceAll(`url(${font})`, `url(${await dataUrl(new URL(font, stylesheet))})`);
  }
  return css;
}

/**
 * The CSS of the charts of a document, each chart's rules scoped to the
 * chart by its id.  A rule that several charts have is written once, for
 * all of them.
 * @param {{ id: string, css: string }[]} charts
 * @returns {string}
 */
function chartCss(charts) {
  const own = `\u0000`;
  /** @type {Map<string, string[]>} */
  const shared = new Map();
  for (const { id, css } of charts) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    for (const { cssText } of sheet.cssRules) {
      const rule = cssText.replace(new RegExp(`#${id}(?![\\w-])`, `g`), own);
      const ids = shared.get(rule) ?? [];
      if (!ids.includes(`#${id}`)) ids.push(`#${id}`);
      shared.set(rule, ids);
    }
  }
  return [...shared]
    .map(([rule, ids]) =>
      rule.replaceAll(own, ids.length === 1 ? ids[0] : `:is(${ids.join(`, `)})`),
    )
    .join(`\n`);
}

/**
 * Returns a `:root` rule carrying the page settings currently applied to
 * the editor, or an empty string when none are set.
 * @returns {string}
 */
function pageSettingsCss() {
  const style = document.documentElement.style;
  const declarations = PAGE_VARIABLES.map((name) => [name, style.getPropertyValue(name)])
    .filter(([, value]) => value)
    .map(([name, value]) => `    ${name}: ${value};`);
  if (declarations.length === 0) return ``;
  return `:root {\n${declarations.join(`\n`)}\n}\n`;
}

/**
 * Builds the HTML document for the editor's current content: the HTML its
 * syntax tree is written as, and in its head one style element each for
 * the editor's CSS for documents with the page settings, the CSS for
 * highlighted code, the CSS for math, the CSS of the charts, and the
 * document's own CSS, each of the last four only when the document has
 * any.  The layers the page loads its stylesheets in are kept.
 * @param {Editor} editor
 * @param {string} filePath - The markdown file the export sits next to
 * @returns {Promise<string | undefined>} The HTML, or undefined without a syntax tree
 */
export async function buildHtmlDocument(editor, filePath) {
  const tree = editor.syntaxTree;
  if (!tree) return undefined;

  const nodes = tree.children.flatMap((node) => [node, ...node.descendants()]);
  const drawings = nodes
    .filter((node) => node.type === `code-block` && node.attributes.language === `mermaid`)
    .map((node) => mermaidDrawing(node.content).catch(() => {}));
  await Promise.all(drawings);

  let highlighted = false;
  let hasMath = false;
  /** @type {{ id: string, css: string }[]} */
  const charts = [];

  const body = tree.toHTML({
    code: (source, language) =>
      highlightTokens(source, language)
        .map((token) => {
          const text = SyntaxNode.escapeHTML(token.text);
          if (token.type === `text`) return text;
          highlighted = true;
          return `<span class="sh-${token.type}">${text}</span>`;
        })
        .join(``),
    math: (latex) => {
      hasMath = true;
      return mathHTML(latex);
    },
    chart: (source) => {
      const drawn = mermaidDiagram(source);
      const template = document.createElement(`template`);
      template.innerHTML = drawn ?? ``;
      const svg = template.content.querySelector(`svg`);
      if (!svg) return `<pre>${drawn === null ? INVALID_MERMAID : ``}</pre>`;
      const id = `chart-${charts.length + 1}`;
      const drawnId = svg.id || id;
      svg.id = drawnId;
      const css = [...svg.querySelectorAll(`style`)]
        .map((style) => {
          style.remove();
          return style.textContent ?? ``;
        })
        .join(`\n`);
      charts.push({ id, css: css.replaceAll(drawnId, id) });
      return `<pre>${svg.outerHTML.replaceAll(drawnId, id)}</pre>`;
    },
    toc: () =>
      `<nav>${tree.tocHTML(editor.inlineTocDepth, editor.inlineTocTitle, editor.inlineTocHeading)}</nav>`,
  });

  const documentStyle = editor.documentStyle();
  const styles = [
    `@layer katex, app;\n@layer app {\n${await documentCss(DOCUMENT_STYLESHEET)}\n}\n${pageSettingsCss()}`,
    highlighted ? `@layer app {\n${await documentCss(HIGHLIGHT_STYLESHEET)}\n}` : ``,
    hasMath ? `@layer katex {\n${await mathCss()}\n}` : ``,
    chartCss(charts),
    documentStyle ? scopedCss(documentStyle, `body`) : ``,
  ];

  return [
    `<!DOCTYPE html>`,
    `<html lang="en">`,
    `<head>`,
    `<meta charset="utf-8">`,
    `<title>${SyntaxNode.escapeHTML(documentTitle(nodes, filePath))}</title>`,
    ...styles.filter((css) => css).map((css) => `<style>${css}</style>`),
    `</head>`,
    `<body>`,
    body,
    `</body>`,
    `</html>`,
    ``,
  ].join(`\n`);
}
