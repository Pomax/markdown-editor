/**
 * @fileoverview The scripts of a document: a script is a `<script>` element
 * with a `src`. A `<script>` element without one is no part of a document,
 * and the parser leaves it out. A document's scripts are kept by its tree,
 * apart from its content, as its style element is.
 */

import { SyntaxNode } from './syntax-node.js';

/** The `src` attribute in an opening tag, quoted either way or unquoted. */
const SRC_ATTRIBUTE = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/** A script element written in raw HTML, with the line break before it. */
const RAW_SCRIPT_ELEMENT = /\n?(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi;

/**
 * Why a script element was rejected: it has no `src`, or its `src` is the
 * full path of a file on another drive than the document.
 * @typedef {'no-src' | 'other-drive'} ScriptRejection
 */

/**
 * The script elements rejected since they were last taken, each by why.
 * @type {ScriptRejection[]}
 */
let rejected = [];

/**
 * Notes that a script element was rejected, and why.
 * @param {ScriptRejection} reason
 */
export function noteRejectedScript(reason) {
  rejected.push(reason);
}

/**
 * The script elements rejected since this was last called, each by why.
 * @returns {ScriptRejection[]}
 */
export function takeRejectedScripts() {
  const taken = rejected;
  rejected = [];
  return taken;
}

/**
 * What the user is told about script elements that were rejected.
 * @param {ScriptRejection[]} reasons - Why each one was rejected
 * @returns {string}
 */
export function rejectionNotice(reasons) {
  const why = new Set(reasons);
  const which = [
    ...(why.has(`no-src`) ? [`without a src`] : []),
    ...(why.has(`other-drive`) ? [`on another drive than the document`] : []),
  ].join(` or `);
  return reasons.length === 1
    ? `A script element ${which} was rejected`
    : `${reasons.length} script elements ${which} were rejected`;
}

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
 * A script element as a node: an HTML block that holds its tags and what
 * is written between them.
 * @param {string} openingTag
 * @param {string} [rawContent]
 * @param {string} [closingTag]
 * @returns {SyntaxNode}
 */
function scriptNode(openingTag, rawContent = ``, closingTag = `</script>`) {
  const node = new SyntaxNode(`html-block`, ``);
  node.attributes = { tagName: `script`, openingTag, closingTag, rawContent };
  return node;
}

/**
 * A script's opening tag with another `src`, written in double quotes, or
 * in single quotes when it has a double quote in it.
 * @param {string} openingTag - e.g. `<script src="/docs/a.js" defer>`
 * @param {string} src
 * @returns {string}
 */
function withSource(openingTag, src) {
  const quote = src.includes(`"`) ? `'` : `"`;
  return openingTag.replace(SRC_ATTRIBUTE, () => ` src=${quote}${src}${quote}`);
}

/**
 * Names each script of a tree relative to the folder of the document's
 * file: a `src` that is the full path of a local file is rewritten to the
 * path from that folder. A script with a full path that has no such path,
 * one on another drive than the document, is no part of the document, and
 * is taken out of the tree's scripts. Every script is left as it is while
 * the document has no file.
 * @param {SyntaxTree} tree
 * @param {string | undefined} documentPath - The document's full path
 * @returns {boolean} Whether any `src` was rewritten or any script taken out.
 */
export function relativeScripts(tree, documentPath) {
  if (!documentPath) return false;
  let changed = false;
  tree.scripts = tree.scripts.filter((node) => {
    const openingTag = node.attributes.openingTag ?? ``;
    const src = scriptSource(openingTag);
    if (!isFullPath(src)) return true;
    changed = true;
    const relative = relativeScriptSource(src, documentPath);
    if (relative !== null) node.attributes.openingTag = withSource(openingTag, relative);
    else noteRejectedScript(`other-drive`);
    return relative !== null;
  });
  return changed;
}

/** The `defer` attribute in an opening tag, with or without a value. */
const DEFER_ATTRIBUTE = /\sdefer(?=[\s=/>]|$)/i;

/**
 * A script's opening tag with `defer`, which every script of a document
 * is written with: the tag itself when it has the attribute, and otherwise
 * the tag with `defer` as its last attribute.
 * @param {string} openingTag - e.g. `<script src="a.js">`
 * @returns {string}
 */
export function withDefer(openingTag) {
  if (DEFER_ATTRIBUTE.test(openingTag)) return openingTag;
  return openingTag.replace(/\s*\/?>$/, ` defer>`);
}

/**
 * The script element a `src` is added to a document as: one that runs once
 * the page has been read. A `src` with a double quote in it is written in
 * single quotes.
 * @param {string} src
 * @returns {SyntaxNode}
 */
export function deferredScript(src) {
  const quote = src.includes(`"`) ? `'` : `"`;
  return scriptNode(`<script src=${quote}${src}${quote} defer>`);
}

/**
 * Whether a `src` is the full path of a local file: a path from the root,
 * or from a Windows drive or share. A script is never named that way.
 * @param {string} src
 * @returns {boolean}
 */
export function isFullPath(src) {
  return /^[a-z]:[\\/]/i.test(src) || /^\\/.test(src) || (/^\//.test(src) && !/^\/\//.test(src));
}

/**
 * The `src` that names a script file from a document's folder: the file's
 * path relative to that folder, with `/` between its parts, starting with
 * `./` or with a `../` for each folder to go up. Null when there is no
 * such path: the document has no file, or the two are on different Windows
 * drives.
 * @param {string} filePath - The script file's full path
 * @param {string | undefined} documentPath - The document's full path
 * @returns {string | null}
 */
export function relativeScriptSource(filePath, documentPath) {
  if (!documentPath) return null;
  /** @param {string} fullPath */
  const parts = (fullPath) =>
    fullPath
      .replace(/^\\\\\?\\/, ``)
      .split(/[\\/]/)
      .filter((part, index) => part !== `` || index === 0);
  const file = parts(filePath);
  const folder = parts(documentPath).slice(0, -1);
  if (file[0].toLowerCase() !== folder[0].toLowerCase()) return null;
  let shared = 1;
  while (shared < folder.length && shared < file.length - 1 && file[shared] === folder[shared]) {
    shared++;
  }
  const up = folder.length - shared;
  return `${up === 0 ? `./` : `../`.repeat(up)}${file.slice(shared).join(`/`)}`;
}

/**
 * Takes the script elements out of raw HTML, adding a node to `into` for
 * each one that has a `src`.
 * @param {string} html
 * @param {SyntaxNode[]} into
 * @returns {string} The HTML without its script elements.
 */
function takeScriptElements(html, into) {
  return html.replace(
    RAW_SCRIPT_ELEMENT,
    (
      _element,
      /** @type {string} */ open,
      /** @type {string} */ body,
      /** @type {string} */ close,
    ) => {
      if (scriptSource(open)) into.push(scriptNode(open, body.replace(/^\n+|\n+$/g, ``), close));
      else noteRejectedScript(`no-src`);
      return ``;
    },
  );
}

/**
 * Moves every script in a tree, at any depth, into the tree's scripts, in
 * document order, after those the tree has: script blocks, and script
 * elements in the raw HTML of an HTML block. A `src` the tree has a script
 * for is not added again, and a script element without a `src` is left
 * out. Every script the tree takes in gets `defer`, so that is how it is
 * written to markdown, whether it was written with it or not. A quote left
 * with no blocks is removed.
 * @param {SyntaxTree} tree
 * @returns {boolean} Whether the tree's blocks held any script element.
 */
export function collectScripts(tree) {
  /** @type {SyntaxNode[]} */
  const found = [];
  /** @type {SyntaxNode[]} */
  const blocks = [];
  let tookRaw = false;
  /** @param {SyntaxNode[]} nodes */
  const gather = (nodes) => {
    for (const node of nodes) {
      if (node.type === `html-block` && node.attributes.tagName === `script`) {
        blocks.push(node);
        found.push(node);
        continue;
      }
      const ownHtml = node.type === `html-block` ? node.attributes.html : undefined;
      if (ownHtml) {
        const html = takeScriptElements(ownHtml, found);
        if (html !== ownHtml) {
          node.attributes.html = html;
          tookRaw = true;
        }
      }
      if (node.attributes.bareText && node.parent?.type === `html-block`) {
        const content = takeScriptElements(node.content, found);
        if (content !== node.content) {
          node.content = content;
          tookRaw = true;
        }
      }
      gather(node.children);
    }
  };
  gather(tree.children);
  if (blocks.length === 0 && !tookRaw) return false;

  for (const node of blocks) {
    let parent = node.parent;
    const siblings = parent ? parent.children : tree.children;
    siblings.splice(siblings.indexOf(node), 1);
    node.parent = undefined;
    while (parent?.type === `blockquote` && parent.children.length === 0) {
      const holder = parent.parent ? parent.parent.children : tree.children;
      holder.splice(holder.indexOf(parent), 1);
      const outer = parent.parent;
      parent.parent = undefined;
      parent = outer;
    }
  }

  const sources = new Set(documentScripts(tree).map((script) => script.src));
  for (const node of found) {
    const src = scriptSource(node.attributes.openingTag ?? ``);
    if (!src || sources.has(src)) continue;
    sources.add(src);
    node.attributes.openingTag = withDefer(node.attributes.openingTag ?? ``);
    tree.scripts.push(node);
  }
  SyntaxNode.mergeAdjacentQuotes(tree.children);
  return true;
}

/**
 * A script of a document: its `src` as written, and its opening tag.
 * @typedef {{ src: string, openingTag: string }} DocumentScript
 */

/**
 * The scripts a tree keeps, in document order.
 * @param {SyntaxTree} tree
 * @returns {DocumentScript[]}
 */
export function documentScripts(tree) {
  return tree.scripts.map((node) => {
    const openingTag = node.attributes.openingTag ?? ``;
    return { src: scriptSource(openingTag), openingTag };
  });
}
