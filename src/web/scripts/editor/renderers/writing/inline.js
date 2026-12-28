/**
 * @fileoverview Inline rendering for the writing view: the elements a
 * block's inline content is rendered as, from its inline SyntaxNode
 * children or, without them, from its tokenized markdown.
 */

import { buildInlineTree, tokenizeInline } from '../../../../../parser/inline-tokenizer.js';
import { displaySrc, setUpMedia } from './media.js';

/**
 * Renders inline content from a SyntaxNode's inline children.
 * Each formatting element gets a `data-node-id` attribute so the
 * cursor manager can resolve the cursor to the correct inline node.
 *
 * @param {Editor} editor
 * @param {SyntaxNode} node - The block-level node
 * @param {HTMLElement} container - The container element
 */
export function renderInlineContent(editor, node, container) {
  if (!node.content) {
    container.appendChild(document.createElement(`br`));
    return;
  }

  if (node.children && node.children.length > 0) {
    renderSyntaxNodeChildren(editor, node.children, container);
  } else {
    // Fallback for nodes without inline children
    renderInlineParts(editor, node.content, container);
  }
}

/**
 * Renders inline content from a raw string (no SyntaxNode children
 * available).  Used for table cells whose content is extracted from
 * the raw table markdown.
 *
 * @param {Editor} editor
 * @param {string} content - The raw inline text
 * @param {HTMLElement} container - The container element
 */
export function renderInlineString(editor, content, container) {
  if (!content) {
    container.appendChild(document.createElement(`br`));
    return;
  }
  renderInlineParts(editor, content, container);
}

/**
 * Tokenizes inline markdown + HTML and appends rendered DOM nodes.
 * @param {Editor} editor
 * @param {string} content - The raw inline markdown text
 * @param {HTMLElement} container - The element to append rendered nodes to
 */
function renderInlineParts(editor, content, container) {
  const tokens = tokenizeInline(content);
  const tree = buildInlineTree(tokens);
  appendSegments(editor, tree, container);
}

/**
 * Recursively renders inline SyntaxNode children into the DOM.
 * Formatting elements receive `data-node-id` so that cursor tracking
 * can resolve to the correct inline node.
 *
 * @param {Editor} editor
 * @param {SyntaxNode[]} children
 * @param {HTMLElement} container
 */
function renderSyntaxNodeChildren(editor, children, container) {
  for (const child of children) {
    switch (child.type) {
      case `text`:
        container.appendChild(document.createTextNode(child.content));
        break;
      case `inline-code`: {
        const code = document.createElement(`code`);
        code.dataset.nodeId = child.id;
        code.textContent = child.content;
        container.appendChild(code);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `inline-image`: {
        const img = document.createElement(`img`);
        img.dataset.nodeId = child.id;
        img.alt = child.attributes.alt ?? ``;
        img.src = displaySrc(child.attributes.src ?? ``);
        container.appendChild(img);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `bold`: {
        const strong = document.createElement(`strong`);
        strong.dataset.nodeId = child.id;
        renderSyntaxNodeChildren(editor, child.children, strong);
        container.appendChild(strong);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `bold-italic`: {
        const strong = document.createElement(`strong`);
        strong.dataset.nodeId = child.id;
        const em = document.createElement(`em`);
        renderSyntaxNodeChildren(editor, child.children, em);
        strong.appendChild(em);
        container.appendChild(strong);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `italic`: {
        const em = document.createElement(`em`);
        em.dataset.nodeId = child.id;
        renderSyntaxNodeChildren(editor, child.children, em);
        container.appendChild(em);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `strikethrough`: {
        const del = document.createElement(`del`);
        del.dataset.nodeId = child.id;
        renderSyntaxNodeChildren(editor, child.children, del);
        container.appendChild(del);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `link`: {
        const a = document.createElement(`a`);
        a.dataset.nodeId = child.id;
        a.href = child.attributes.href ?? ``;
        a.title = child.attributes.href ?? ``;
        renderSyntaxNodeChildren(editor, child.children, a);
        container.appendChild(a);
        container.appendChild(document.createTextNode(``));
        break;
      }
      default: {
        // HTML inline tags (sub, sup, mark, u, img, etc.)
        if (child.attributes.tag) {
          const el = document.createElement(child.attributes.tag);
          setInlineAttributes(editor, el, child.attributes.attrs);
          el.dataset.nodeId = child.id;
          renderSyntaxNodeChildren(editor, child.children, el);
          container.appendChild(el);
          container.appendChild(document.createTextNode(``));
        }
        break;
      }
    }
  }
}

/**
 * Gives an inline HTML element the attributes its tag was written with.
 * The `src` of an `<img>` goes through `displaySrc`, as the source of a
 * markdown image does, and a `<video>` or `<audio>` gets `controls`.
 * @param {Editor} editor
 * @param {HTMLElement} el
 * @param {Record<string, string> | undefined} attrs
 */
function setInlineAttributes(editor, el, attrs) {
  setUpMedia(editor, el);
  if (!attrs) return;
  for (const [name, value] of Object.entries(attrs)) {
    const source = el instanceof HTMLImageElement && name === `src`;
    el.setAttribute(name, source ? displaySrc(value) : value);
  }
}

/**
 * Recursively walks an InlineSegment tree and appends DOM nodes.
 * Used as fallback when SyntaxNode children are not available.
 * @param {Editor} editor
 * @param {InlineSegment[]} segments
 * @param {HTMLElement} container
 */
function appendSegments(editor, segments, container) {
  for (const seg of segments) {
    switch (seg.type) {
      case `text`:
        container.appendChild(document.createTextNode(seg.text ?? ``));
        break;
      case `code`: {
        const code = document.createElement(`code`);
        code.textContent = seg.content ?? ``;
        container.appendChild(code);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `bold`: {
        const strong = document.createElement(`strong`);
        appendSegments(editor, seg.children ?? [], strong);
        container.appendChild(strong);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `bold-italic`: {
        const strong = document.createElement(`strong`);
        const em = document.createElement(`em`);
        appendSegments(editor, seg.children ?? [], em);
        strong.appendChild(em);
        container.appendChild(strong);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `italic`: {
        const em = document.createElement(`em`);
        appendSegments(editor, seg.children ?? [], em);
        container.appendChild(em);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `strikethrough`: {
        const del = document.createElement(`del`);
        appendSegments(editor, seg.children ?? [], del);
        container.appendChild(del);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `link`: {
        const a = document.createElement(`a`);
        a.href = seg.href ?? ``;
        a.title = seg.href ?? ``;
        appendSegments(editor, seg.children ?? [], a);
        container.appendChild(a);
        container.appendChild(document.createTextNode(``));
        break;
      }
      case `image`: {
        const img = document.createElement(`img`);
        img.alt = seg.alt ?? ``;
        img.src = displaySrc(seg.src ?? ``);
        container.appendChild(img);
        container.appendChild(document.createTextNode(``));
        break;
      }
      default: {
        // HTML inline tags (sub, sup, mark, span, br, etc.)
        if (seg.tag) {
          const el = document.createElement(seg.tag);
          setInlineAttributes(editor, el, seg.attrs);
          appendSegments(editor, seg.children ?? [], el);
          container.appendChild(el);
          container.appendChild(document.createTextNode(``));
        }
        break;
      }
    }
  }
}
