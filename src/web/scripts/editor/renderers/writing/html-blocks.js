/**
 * @fileoverview HTML blocks for the writing view: an html-block node
 * rendered as the element it was written as, an element holding its own
 * content, and `<details>` rendered as a disclosure widget of plain divs.
 */

import { renderInlineContent } from './inline.js';
import { displaySrc, setUpMedia } from './media.js';

/**
 * The bare-text node holding an HTML element's own content, when `node`
 * is that element's html-block or that node. The summary of a
 * `<details>` is rendered by the disclosure widget instead.
 * @param {SyntaxNode} node
 * @returns {SyntaxNode | undefined}
 */
export function ownHtmlContent(node) {
  const content = node.type === `html-block` ? node.children[0] : node;
  const block = content?.parent;
  if (
    content?.type !== `paragraph` ||
    !content.attributes.bareText ||
    block?.type !== `html-block` ||
    block.children.length !== 1 ||
    [`summary`, `details`].includes(block.attributes.tagName ?? ``)
  ) {
    return undefined;
  }
  return content;
}

/**
 * Renders an HTML element as written, holding its own content, with the
 * content node's id and the html-block's id.
 * @param {Editor} editor
 * @param {SyntaxNode} content - The bare-text node holding the element's content.
 * @returns {HTMLElement}
 */
export function renderOwnHtml(editor, content) {
  const block = /** @type {SyntaxNode} */ (content.parent);
  const attrs = /** @type {NodeAttributes} */ (block.attributes);
  const element = document.createElement(attrs.tagName || `div`);
  applyHtmlAttributes(editor, element, attrs.openingTag || ``);
  if (element instanceof HTMLIFrameElement) sandboxSameOriginFrame(element);
  element.dataset.nodeId = content.id;
  element.dataset.htmlBlockId = block.id;
  if (content.id === editor.getFocusedNodeId()) element.dataset.hasFocus = ``;
  if (content.content) renderInlineContent(editor, content, element);
  return element;
}

/**
 * Renders an HTML block container node.
 *
 * The container's tag (e.g. `<div>`, `<section>`) is rendered as that
 * HTML element, with the node's data attributes, and the child nodes
 * are rendered inside it as normal markdown nodes.
 *
 * For `<details>` blocks the element is rendered open by default so
 * the user can see and edit the content.  A self-closed `<summary>`
 * child is rendered as a native `<summary>` element with editable
 * inline content.
 *
 * @param {import('./index.js').WritingRenderer} renderer
 * @param {SyntaxNode} node
 * @param {HTMLElement} element - The div rendered for the node, holding its data attributes
 * @param {boolean} isFocused
 * @returns {HTMLElement}
 */
export function renderHtmlBlock(renderer, node, element, isFocused) {
  const attrs = /** @type {NodeAttributes} */ (node.attributes);
  const tagName = attrs.tagName || `div`;

  // For <details> blocks we use a fake disclosure widget built from
  // plain <div>s so we have full control over collapsing without any
  // of the quirky browser behaviour of the native <details> element.
  if (tagName === `details`) {
    return renderFakeDetails(renderer, node, element, isFocused);
  }

  // HTML comments, void elements, and raw content tags have no
  // visual representation in writing mode: hide them entirely.
  const isComment = tagName === `!--`;
  const isVoid = attrs.closingTag === `` && node.children.length === 0;
  const isRawContent = attrs.rawContent !== undefined;

  if (isComment || isVoid || isRawContent) {
    element.hidden = true;
    return element;
  }

  // Create the actual semantic element so tags like <iframe>, <section>,
  // <nav>, etc. render with their native behaviour.
  const container = document.createElement(tagName);

  // Copy attributes from the opening tag onto the semantic element
  applyHtmlAttributes(renderer.editor, container, attrs.openingTag || ``);
  if (container instanceof HTMLIFrameElement) sandboxSameOriginFrame(container);
  Object.assign(container.dataset, element.dataset);

  if (attrs.html) container.appendChild(literalHtml(renderer.editor, attrs.html));

  // Determine which child (if any) is focused
  const currentNodeId = renderer.editor.getFocusedNodeId();

  for (const childElement of renderer.renderBlockSequence(node.children, currentNodeId)) {
    container.appendChild(childElement);
  }

  // If no children, add a placeholder so the element is visible
  if (node.children.length === 0 && !attrs.html) {
    container.appendChild(document.createElement(`br`));
  }

  return container;
}

/**
 * The nodes an HTML fragment parses to, with the sources of its images
 * and media given as the renderer gives them to the elements it makes,
 * each `<video>` and `<audio>` given `controls`, and no event handlers.
 * @param {Editor} editor
 * @param {string} html
 * @returns {DocumentFragment}
 */
function literalHtml(editor, html) {
  const template = document.createElement(`template`);
  template.innerHTML = html;
  for (const img of template.content.querySelectorAll(`img[src]`)) {
    img.setAttribute(`src`, displaySrc(img.getAttribute(`src`) ?? ``));
  }
  for (const media of template.content.querySelectorAll(`video, audio`)) {
    setUpMedia(editor, media);
    for (const name of [`src`, `poster`]) {
      const value = media.getAttribute(name);
      if (value !== null) media.setAttribute(name, displaySrc(value));
    }
  }
  for (const frame of template.content.querySelectorAll(`iframe`)) {
    sandboxSameOriginFrame(frame);
  }
  for (const element of template.content.querySelectorAll(`*`)) {
    for (const name of element.getAttributeNames()) {
      if (name.startsWith(`on`)) element.removeAttribute(name);
    }
  }
  return template.content;
}

/**
 * Gives an iframe whose content would share the page's origin a
 * `sandbox` without `allow-same-origin`, so its scripts run in an opaque
 * origin and cannot reach the page. Such content is a `srcdoc`, no `src`
 * (an empty document), or a `src` that is relative, `about:`, `blob:`,
 * `javascript:` or on the page's own origin. The document's other
 * sandbox tokens are kept; a frame without a `sandbox` gets
 * `allow-scripts allow-forms allow-popups`. Frames on other origins are
 * left as written. Called before the frame is in the document, so the
 * sandbox applies to its first load.
 * @param {HTMLIFrameElement} frame
 */
function sandboxSameOriginFrame(frame) {
  const src = frame.getAttribute(`src`)?.trim() ?? ``;
  let sameOrigin = frame.hasAttribute(`srcdoc`) || src === ``;
  if (!sameOrigin) {
    try {
      const url = new URL(src, document.baseURI);
      sameOrigin =
        url.origin === location.origin || [`about:`, `blob:`, `javascript:`].includes(url.protocol);
    } catch {
      sameOrigin = true;
    }
  }
  if (!sameOrigin) return;
  const given = frame.getAttribute(`sandbox`);
  const tokens = (given ?? ``)
    .split(/\s+/)
    .filter((token) => token && token.toLowerCase() !== `allow-same-origin`);
  frame.setAttribute(
    `sandbox`,
    given === null ? `allow-scripts allow-forms allow-popups` : tokens.join(` `),
  );
}

/**
 * Renders a fake &lt;details&gt; disclosure widget using plain divs.
 * The first child that is itself an html-block with tagName "summary"
 * is rendered as the summary row (with a clickable disclosure triangle).
 * All remaining children form the collapsible body.
 *
 * @param {import('./index.js').WritingRenderer} renderer
 * @param {SyntaxNode} node
 * @param {HTMLElement} element
 * @param {boolean} isFocused
 * @returns {HTMLElement}
 */
function renderFakeDetails(renderer, node, element, isFocused) {
  const editor = renderer.editor;
  const attrs = /** @type {NodeAttributes} */ (node.attributes);
  const defaultOpen = !editor.detailsClosed;

  // Check runtime toggle state stored on the node; fall back to the
  // user preference on first render.
  if (node.attributes.detailsOpen === undefined) {
    node.attributes.detailsOpen = defaultOpen;
  }
  const isOpen = !!node.attributes.detailsOpen;

  element.classList.add(`html-details`);
  if (isOpen) {
    element.dataset.open = ``;
  }

  // Copy any extra attributes from the original opening tag
  applyHtmlAttributes(editor, element, attrs.openingTag || ``);

  const currentNodeId = editor.getFocusedNodeId();

  // Split children into summary child and body children
  /** @type {SyntaxNode | undefined} */
  let summaryNode;
  /** @type {SyntaxNode[]} */
  const bodyChildren = [];

  for (const child of node.children) {
    if (!summaryNode && child.type === `html-block` && child.attributes.tagName === `summary`) {
      summaryNode = child;
    } else {
      bodyChildren.push(child);
    }
  }

  // Summary row
  if (summaryNode) {
    const summaryRow = document.createElement(`div`);
    summaryRow.className = `html-summary`;

    // Disclosure triangle
    const triangle = document.createElement(`span`);
    triangle.className = `dropdown`;
    triangle.textContent = isOpen ? `▼` : `▶`;
    triangle.setAttribute(`role`, `button`);
    triangle.setAttribute(`aria-label`, isOpen ? `Collapse` : `Expand`);
    // Intercept mousedown to prevent the browser from moving the
    // caret into the details body.
    triangle.addEventListener(`mousedown`, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    triangle.addEventListener(`click`, (e) => {
      e.stopPropagation();
      node.attributes.detailsOpen = !node.attributes.detailsOpen;
      editor.renderNodes({ updated: [node.id] });
      editor.placeCursor();
    });
    summaryRow.appendChild(triangle);

    // Render summary content
    const summaryContent = document.createElement(`div`);
    // Render summary's own children (the bareText paragraph)
    for (const scEl of renderer.renderBlockSequence(summaryNode.children, currentNodeId)) {
      summaryContent.appendChild(scEl);
    }
    summaryRow.appendChild(summaryContent);
    element.appendChild(summaryRow);
  }

  // Collapsible body
  const body = document.createElement(`div`);

  for (const childElement of renderer.renderBlockSequence(bodyChildren, currentNodeId)) {
    body.appendChild(childElement);
  }

  if (bodyChildren.length === 0) {
    body.appendChild(document.createElement(`br`));
  }

  element.appendChild(body);
  return element;
}

/**
 * Parses HTML attributes from an opening tag string and applies them
 * to a DOM element (excluding the tag name itself), leaving out event
 * handlers: the only script a document runs is a `<script src>` that was
 * allowed. The `src` and `poster` of a `<video>` or `<audio>` go through
 * `displaySrc`, and a `<video>` or `<audio>` gets `controls`.
 *
 * @param {Editor} editor
 * @param {HTMLElement} el - The element to apply attributes to
 * @param {string} openingTag - e.g. `<div class="note">`
 */
function applyHtmlAttributes(editor, el, openingTag) {
  setUpMedia(editor, el);
  // Strip `<tagName` from the front and `>` from the end
  const withoutBrackets = openingTag
    .replace(/^<[a-zA-Z][a-zA-Z0-9-]*/, ``)
    .replace(/>$/, ``)
    .trim();
  if (!withoutBrackets) return;

  // Use a temporary element to parse attributes safely
  const tmp = document.createElement(`div`);
  tmp.innerHTML = `<span ${withoutBrackets}></span>`;
  const parsed = tmp.firstElementChild;
  if (!parsed) return;

  const media = el instanceof HTMLVideoElement || el instanceof HTMLAudioElement;
  for (const attr of parsed.attributes) {
    if (attr.name.startsWith(`on`)) continue;
    const source = media && (attr.name === `src` || attr.name === `poster`);
    el.setAttribute(attr.name, source ? displaySrc(attr.value) : attr.value);
  }
}
