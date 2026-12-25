/**
 * @fileoverview The scripts of a document: a script is a `<script>` element
 * with a `src`. A `<script>` element without one is no part of a document,
 * and the parser leaves it out.
 */

/** The `src` attribute in an opening tag, quoted either way or unquoted. */
const SRC_ATTRIBUTE = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/** A script element written in raw HTML, with the line break before it. */
const RAW_SCRIPT_ELEMENT = /\n?(<script\b[^>]*>)[\s\S]*?<\/script\s*>/gi;

/**
 * The `src` of a script element, from its opening tag, or an empty string
 * when it has none.
 * @param {string} openingTag - e.g. `<script src="a.js" async>`
 * @returns {string}
 */
export function scriptSource(openingTag) {
  const found = SRC_ATTRIBUTE.exec(openingTag);
  return (found?.[1] ?? found?.[2] ?? found?.[3] ?? ``).trim();
}

/**
 * The opening tag of each script element in raw HTML, in order.
 * @param {string} html
 * @returns {string[]}
 */
function rawScriptTags(html) {
  return [...html.matchAll(RAW_SCRIPT_ELEMENT)].map((found) => found[1]);
}

/**
 * Raw HTML without its script elements that have no `src`.
 * @param {string} html
 * @returns {string}
 */
function withoutSourcelessScripts(html) {
  return html.replace(RAW_SCRIPT_ELEMENT, (element, /** @type {string} */ openingTag) =>
    scriptSource(openingTag) ? element : ``,
  );
}

/**
 * The raw HTML a node holds: the HTML of an HTML block, or the bare text
 * of an HTML element's own content.
 * @param {SyntaxNode} node
 * @returns {'html' | 'content' | undefined} Where the node holds it.
 */
function rawHtmlOf(node) {
  if (node.type === `html-block` && node.attributes.html) return `html`;
  if (node.attributes.bareText && node.parent?.type === `html-block`) return `content`;
  return undefined;
}

/**
 * Takes the script elements without a `src` out of the raw HTML in a tree,
 * at any depth.
 * @param {SyntaxTree} tree
 */
export function dropSourcelessScripts(tree) {
  /** @param {SyntaxNode[]} nodes */
  const visit = (nodes) => {
    for (const node of nodes) {
      const held = rawHtmlOf(node);
      if (held === `html`) {
        node.attributes.html = withoutSourcelessScripts(node.attributes.html ?? ``);
      } else if (held === `content`) {
        node.content = withoutSourcelessScripts(node.content);
      }
      visit(node.children);
    }
  };
  visit(tree.children);
}

/**
 * A script of a document: its `src` as written, and its opening tag.
 * @typedef {{ src: string, openingTag: string }} DocumentScript
 */

/**
 * The scripts in a tree, at any depth, in document order. A `src` named
 * more than once is one script, with the opening tag written first.
 * @param {SyntaxTree} tree
 * @returns {DocumentScript[]}
 */
export function documentScripts(tree) {
  /** @type {Map<string, DocumentScript>} */
  const scripts = new Map();
  /** @param {string} openingTag */
  const add = (openingTag) => {
    const src = scriptSource(openingTag);
    if (src && !scripts.has(src)) scripts.set(src, { src, openingTag });
  };
  /** @param {SyntaxNode[]} nodes */
  const visit = (nodes) => {
    for (const node of nodes) {
      if (node.type === `html-block` && node.attributes.tagName === `script`) {
        add(node.attributes.openingTag ?? ``);
      }
      const held = rawHtmlOf(node);
      const html = held === `html` ? node.attributes.html : held ? node.content : ``;
      for (const openingTag of rawScriptTags(html ?? ``)) add(openingTag);
      visit(node.children);
    }
  };
  visit(tree.children);
  return [...scripts.values()];
}
