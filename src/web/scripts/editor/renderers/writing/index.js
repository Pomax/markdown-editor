/**
 * @fileoverview Writing Renderer for WYSIWYG-style editing.
 * Hides markdown syntax unless the cursor is on a specific element.
 */

import { highlight } from '../../syntax-highlighter/index.js';
import { cursorToAbsoluteOffset } from '../../managers/cursor-persistence.js';
import { WritingRendererData } from '../../types.js';
import { ownHtmlContent, renderHtmlBlock, renderOwnHtml } from './html-blocks.js';
import { renderInlineContent } from './inline.js';
import {
  isListElement,
  isListPart,
  listShapeUnchanged,
  rebuildListRegions,
  removeEmptyLists,
  renderListItem,
  renderListRun,
} from './lists.js';
import { renderedMath } from './math.js';
import { INVALID_MERMAID, mermaidDiagram, mermaidDrawing } from './mermaid.js';

/**
 * How long the renderer rests after a diagram is drawn before it copies
 * it into the document, in ms.
 */
const MERMAID_REST = 50;

/**
 * How long after the last key pressed the renderer waits before it copies
 * a drawn diagram into the document, in ms.
 */
const MERMAID_TYPING_PAUSE = 500;
import { renderTable } from './table.js';

/**
 * Makes an element match a freshly rendered one of the same tag, in place:
 * its attributes are copied, an input's checked state too, its text nodes
 * take the new text, and its child elements of the same tag are updated the
 * same way, so that only children of a different kind are replaced. A
 * child with a shadow root, old or new, is replaced, as a shadow root
 * cannot be copied.
 * @param {Element} existing
 * @param {Element} fresh
 */
function updateElement(existing, fresh) {
  copyAttributes(existing, fresh);
  if (existing instanceof HTMLInputElement && fresh instanceof HTMLInputElement) {
    existing.checked = fresh.checked;
  }
  const before = [...existing.childNodes];
  const after = [...fresh.childNodes];
  after.forEach((node, i) => {
    const old = before[i];
    if (!old) {
      existing.appendChild(node);
    } else if (
      (old instanceof Element && old.shadowRoot) ||
      (node instanceof Element && node.shadowRoot)
    ) {
      old.replaceWith(node);
    } else if (old instanceof Element && node instanceof Element && old.tagName === node.tagName) {
      updateElement(old, node);
    } else if (old.nodeType === Node.TEXT_NODE && node.nodeType === Node.TEXT_NODE) {
      if (old.nodeValue !== node.nodeValue) old.nodeValue = node.nodeValue;
    } else if (!old.isEqualNode(node)) {
      old.replaceWith(node);
    }
  });
  for (const old of before.slice(after.length)) old.remove();
}

/**
 * Gives an element exactly the attributes of another, except that it
 * keeps its `data-load-failed` mark while its `src` stays the same, as it
 * does not load that source again.
 * @param {Element} target
 * @param {Element} source
 */
function copyAttributes(target, source) {
  const sameSource = target.getAttribute(`src`) === source.getAttribute(`src`);
  for (const { name } of [...target.attributes]) {
    if (source.hasAttribute(name) || (name === `data-load-failed` && sameSource)) continue;
    target.removeAttribute(name);
  }
  for (const { name, value } of [...source.attributes]) {
    if (target.getAttribute(name) !== value) target.setAttribute(name, value);
  }
}

/**
 * Renders the syntax tree in writing mode.
 */
export class WritingRenderer extends WritingRendererData {
  /** Whether the renderer is having mermaid draw the waiting diagrams. */
  drawingMermaid = false;

  /**
   * @param {Editor} editor - The editor instance
   */
  constructor(editor) {
    super();
    this.editor = editor;
    this.noteKey = () => {
      this.lastKeyTime = performance.now();
    };
    document.addEventListener(`keydown`, this.noteKey, true);
  }

  /**
   * Stops the renderer: it no longer notes key presses, follows the sizes
   * of the document's media, or has diagrams drawn. Call this when the
   * renderer's document closes.
   */
  destroy() {
    document.removeEventListener(`keydown`, this.noteKey, true);
    this.mediaResizes?.disconnect();
    this.mermaidWaits.clear();
  }

  /**
   * Renders the syntax tree to the container.
   * @param {SyntaxTree} syntaxTree - The syntax tree to render
   * @param {HTMLElement} container - The container element
   */
  fullRender(syntaxTree, container) {
    // Use the tree cursor (the canonical cursor position) to determine
    // which node is focused, rather than the selection manager which
    // may be stale when switching view modes.
    const currentNodeId = this.editor.getFocusedNodeId();

    // Clear and rebuild content
    container.innerHTML = ``;
    container.classList.add(`writing-view`);
    this.tocShown.clear();
    this.noteHeadingIds(syntaxTree);

    const fragment = document.createDocumentFragment();

    for (const element of this.renderBlockSequence(syntaxTree.children, currentNodeId)) {
      fragment.appendChild(element);
    }

    // If empty, add a placeholder paragraph
    if (syntaxTree.children.length === 0) {
      const placeholder = document.createElement(`p`);
      placeholder.className = `md-paragraph writing-placeholder`;
      placeholder.appendChild(document.createElement(`br`));
      fragment.appendChild(placeholder);
    }

    container.appendChild(fragment);

    // Append a phantom paragraph after a trailing code or math block so the
    // user has somewhere to place the cursor.  This element is not
    // backed by a tree node — it is promoted on first interaction.
    this.ensurePhantomParagraph(container, syntaxTree);
    this.watchMediaHeights(container);
  }

  /**
   * Notes the height of each top-level block of a container holding an
   * image, video, audio or iframe, not noted yet, and has
   * {@link keepViewInPlace} look at the block of each one that changes
   * height: when its size becomes known, when it loads, or for any other
   * reason. Each scroll of the view, other than the ones the renderer makes
   * to keep what is in view in place, notes their heights again, as the
   * view is placed by then for the heights they have.
   * @param {HTMLElement} container
   */
  watchMediaHeights(container) {
    const blocksOf = (/** @type {Iterable<Element>} */ media) =>
      new Set(
        [...media]
          .filter((element) => container.contains(element) && element !== container)
          .map((element) => this.topLevelBlockOf(element, container)),
      );
    if (!this.watchedContainers.has(container)) {
      this.watchedContainers.add(container);
      for (const type of [`load`, `loadedmetadata`, `resize`]) {
        container.addEventListener(
          type,
          (event) => this.keepViewInPlace(blocksOf([/** @type {Element} */ (event.target)])),
          true,
        );
      }
      container.parentElement?.addEventListener(`scroll`, (event) => {
        if (this.editor.container !== container) return;
        const scroller = /** @type {HTMLElement} */ (event.currentTarget);
        if (scroller.scrollTop !== this.notedScrollTop) this.noteMediaHeights(container);
      });
    }
    this.mediaResizes ??= new ResizeObserver((entries) =>
      this.keepViewInPlace(
        new Set(
          entries.flatMap((entry) => {
            const owner = this.editor.container;
            return owner.contains(entry.target) ? [this.topLevelBlockOf(entry.target, owner)] : [];
          }),
        ),
      ),
    );
    for (const media of container.querySelectorAll(`img, video, audio, iframe`)) {
      if (media.getClientRects().length === 0) continue;
      this.mediaResizes.observe(media);
      const block = this.topLevelBlockOf(media, container);
      if (!this.mediaBlockHeights.has(block)) {
        this.mediaBlockHeights.set(block, block.getBoundingClientRect().height);
      }
    }
  }

  /**
   * Scrolls the view by as much as the blocks given grew or shrank since
   * their heights were noted, for those wholly above the view, so that what
   * is in view stays where it is on screen, and notes their heights. When
   * the view was scrolled since the heights were noted, it was placed for
   * the heights the blocks have now, so it notes them all again instead.
   * @param {Set<Element>} blocks
   */
  keepViewInPlace(blocks) {
    const container = this.editor.container;
    const scroller = container.parentElement;
    if (!scroller) return;
    if (scroller.scrollTop !== this.notedScrollTop) {
      this.noteMediaHeights(container);
      return;
    }
    const viewTop = scroller.getBoundingClientRect().top;
    let shift = 0;
    for (const block of blocks) {
      const before = this.mediaBlockHeights.get(block);
      if (before === undefined || !container.contains(block)) continue;
      const rect = block.getBoundingClientRect();
      this.mediaBlockHeights.set(block, rect.height);
      const change = rect.height - before;
      if (change !== 0 && rect.bottom - change <= viewTop) shift += change;
    }
    if (shift !== 0) this.shiftView(scroller, shift);
  }

  /**
   * Notes the height of each block of the container whose height is noted,
   * and the view's scroll offset, as the view is placed for the heights the
   * blocks have now: when the view is scrolled, other than by the renderer
   * to keep what is in view in place.
   * @param {HTMLElement} container
   */
  noteMediaHeights(container) {
    for (const media of container.querySelectorAll(`img, video, audio, iframe`)) {
      const block = this.topLevelBlockOf(media, container);
      if (this.mediaBlockHeights.has(block)) {
        this.mediaBlockHeights.set(block, block.getBoundingClientRect().height);
      }
    }
    this.notedScrollTop = container.parentElement?.scrollTop;
  }

  /**
   * Scrolls the view by as much as blocks wholly above it grew, and keeps
   * the media heights noted as noted at the new scroll offset, if they were
   * noted at the offset the view had.
   * @param {HTMLElement} scroller
   * @param {number} shift
   */
  shiftView(scroller, shift) {
    const noted = scroller.scrollTop === this.notedScrollTop;
    scroller.scrollTop = Math.round(scroller.scrollTop + shift);
    if (noted) this.notedScrollTop = scroller.scrollTop;
  }

  /**
   * @param {SyntaxNode[]} nodes
   * @param {string | undefined} currentNodeId - The focused node's id
   * @returns {HTMLElement[]} The top-level elements, in order
   */
  renderBlockSequence(nodes, currentNodeId) {
    /** @type {HTMLElement[]} */
    const elements = [];
    let i = 0;
    while (i < nodes.length) {
      if (nodes[i].type === `list-item`) {
        /** @type {SyntaxNode[]} */
        const run = [];
        while (i < nodes.length && nodes[i].type === `list-item`) {
          run.push(nodes[i]);
          i++;
        }
        elements.push(...renderListRun(this, run, currentNodeId));
        continue;
      }
      const element = this.renderNode(nodes[i], nodes[i].id === currentNodeId);
      if (element) elements.push(element);
      i++;
    }
    return elements;
  }

  /**
   * Returns the element whose direct children are the block elements of
   * a sibling sequence: the editor container, or the html-block content
   * element, found by walking out of any enclosing lists.
   *
   * @param {Element} blockEl - A rendered block element
   * @returns {HTMLElement}
   */
  blockParentOf(blockEl) {
    /** @type {Element} */
    let parent = /** @type {Element} */ (blockEl.parentElement);
    while (isListPart(parent)) {
      parent = /** @type {Element} */ (parent.parentElement);
    }
    return /** @type {HTMLElement} */ (parent);
  }

  /**
   * Returns the direct child of `blockParent` that contains `el`: the
   * element itself, or the top-level list it sits in.
   *
   * @param {Element} el
   * @param {Element} blockParent
   * @returns {Element}
   */
  topLevelBlockOf(el, blockParent) {
    let top = el;
    while (top.parentElement && top.parentElement !== blockParent) {
      top = top.parentElement;
    }
    return top;
  }

  /**
   * Incrementally updates the DOM by re-rendering, adding, or removing
   * specific nodes rather than rebuilding the entire document.
   *
   * @param {HTMLElement} container - The editor container
   * @param {{ updated?: string[], added?: string[], removed?: string[] }} hints
   *     - updated: node IDs whose content or focus state changed (re-render in place)
   *     - added:   node IDs that were just inserted into the tree (create & insert DOM element)
   *     - removed: node IDs that were just removed from the tree (delete DOM element)
   */
  renderNodes(container, { updated = [], added = [], removed = [] }) {
    const tree = this.editor.syntaxTree;
    if (!tree) return;

    const currentNodeId = this.editor.getFocusedNodeId();
    this.noteHeadingIds(tree);

    /** @type {Set<string>} node ids whose list run must be re-rendered */
    const listTouched = new Set();

    // 1. Remove DOM elements for deleted nodes.
    for (const nodeId of removed) {
      const el = this.elementOf(container, nodeId);
      if (!el) continue;
      const blockParent = this.blockParentOf(el);
      const top = this.topLevelBlockOf(el, blockParent);
      const items = [...el.querySelectorAll(`li[data-node-id]`)];
      for (const neighbour of [top.previousElementSibling, top.nextElementSibling]) {
        const li =
          neighbour && isListElement(neighbour) && neighbour.querySelector(`li[data-node-id]`);
        if (li) items.push(li);
      }
      for (const li of items) {
        const id = /** @type {HTMLElement} */ (li).dataset.nodeId;
        if (id && tree.findNodeById(id)) listTouched.add(id);
      }
      el.remove();
      removeEmptyLists(top, blockParent);
    }

    // 2. Re-render existing nodes in-place.
    for (const nodeId of updated) {
      const node = tree.findNodeById(nodeId);
      const existing = this.elementOf(container, nodeId);
      if (!node || !existing) continue;
      const isListItem = node.type === `list-item`;
      const wasListItem = existing.tagName === `LI`;
      if (!isListItem && !wasListItem) {
        this.replaceNodeElement(container, tree, nodeId, nodeId === currentNodeId);
        continue;
      }
      if (isListItem && wasListItem && listShapeUnchanged(tree, node, existing)) {
        const fresh = this.renderNode(node, nodeId === currentNodeId);
        if (!fresh) continue;
        const lists = [...existing.children].filter(isListElement);
        for (const list of lists) list.remove();
        updateElement(existing, fresh);
        for (const list of lists) existing.appendChild(list);
        continue;
      }
      listTouched.add(nodeId);
    }

    // 3. Insert DOM elements for newly added nodes.
    for (const nodeId of added) {
      const node = tree.findNodeById(nodeId);
      if (!node) continue;

      const siblings = node.parent ? node.parent.children : tree.children;
      const idx = siblings.indexOf(node);
      const nextToList =
        (idx > 0 && siblings[idx - 1].type === `list-item`) ||
        (idx < siblings.length - 1 && siblings[idx + 1].type === `list-item`);
      // A node after one that waits for its list run to be re-rendered has
      // no element to go after yet, so it is rendered with that run.
      const afterWaiting = idx > 0 && listTouched.has(siblings[idx - 1].id);
      if (node.type === `list-item` || nextToList || afterWaiting) {
        listTouched.add(nodeId);
        continue;
      }

      const element = this.renderNode(node, nodeId === currentNodeId);
      if (!element) continue;

      // Insert after the previous sibling's DOM element.
      if (idx > 0) {
        const prevSibling = siblings[idx - 1];
        const prevEl = this.elementOf(container, prevSibling.id);
        if (prevEl) {
          prevEl.after(element);
          continue;
        }
      }

      if (node.parent?.isContainer()) {
        const parentFocused = node.parent.id === currentNodeId;
        this.replaceNodeElement(container, tree, node.parent.id, parentFocused);
      } else {
        container.prepend(element);
      }
    }

    if (listTouched.size > 0) {
      rebuildListRegions(this, container, tree, listTouched, currentNodeId);
    }

    this.syncHeadingIds(container);
    this.refreshTocs(container, tree);

    // Refresh the phantom paragraph after incremental updates.
    this.ensurePhantomParagraph(container, tree);
    this.watchMediaHeights(container);
  }

  /**
   * Appends (or removes) a phantom paragraph at the end of the container
   * when the last tree node is a code or math block.  The phantom is a
   * presentation-only DOM element — it is not backed by a tree node.
   * When the user interacts with it (clicks, types), it is promoted to
   * a real SyntaxNode by {@link Editor#promotePhantomParagraph}.
   *
   * @param {HTMLElement} container
   * @param {SyntaxTree} tree
   */
  ensurePhantomParagraph(container, tree) {
    const existing = container.querySelector(`[data-is-phantom]`);
    const children = tree.children;
    const last = children.length > 0 ? children[children.length - 1] : undefined;
    const needsPhantom = !!last?.isRawBlock();

    if (needsPhantom && !existing) {
      const phantom = document.createElement(`p`);
      phantom.className = `md-paragraph`;
      phantom.dataset.isPhantom = ``;
      phantom.setAttribute(`contenteditable`, `true`);
      phantom.appendChild(document.createElement(`br`));
      container.appendChild(phantom);
    } else if (!needsPhantom && existing) {
      existing.remove();
    }
  }

  /**
   * Finds a node by id in the syntax tree, renders it, and replaces
   * the corresponding DOM element in the container.
   *
   * @param {HTMLElement} container
   * @param {SyntaxTree} tree
   * @param {string} nodeId
   * @param {boolean} isFocused
   */
  replaceNodeElement(container, tree, nodeId, isFocused) {
    const node = tree.findNodeById(nodeId);
    if (!node) return;

    const existing = this.elementOf(container, nodeId);
    if (!existing) return;

    const updated = this.renderNode(node, isFocused);
    if (!updated) return;
    if (existing.tagName === updated.tagName) updateElement(existing, updated);
    else existing.replaceWith(updated);
  }

  /**
   * @param {SyntaxNode} node
   * @returns {number}
   */
  headingLevel(node) {
    return Number.parseInt(node.type.replace(`heading`, ``), 10);
  }

  /**
   * @param {SyntaxNode} node
   * @returns {string}
   */
  blockTagName(node) {
    switch (node.type) {
      case `heading1`:
      case `heading2`:
      case `heading3`:
      case `heading4`:
      case `heading5`:
      case `heading6`:
        return `h${this.headingLevel(node)}`;
      case `blockquote`:
        return `blockquote`;
      case `code-block`:
      case `math-block`:
        return `pre`;
      case `list-item`:
        return `li`;
      case `horizontal-rule`:
        return `hr`;
      case `table`:
        return `table`;
      case `html-block`:
      case `toc`:
        return `div`;
      default:
        return `p`;
    }
  }

  /**
   * Renders a syntax tree node to an HTML element.
   * @param {SyntaxNode} node - The node to render
   * @param {boolean} isFocused - Whether this node has focus
   * @returns {HTMLElement | undefined}
   */
  renderNode(node, isFocused) {
    const ownHtml = ownHtmlContent(node);
    if (ownHtml) return renderOwnHtml(this.editor, ownHtml);

    const element = document.createElement(this.blockTagName(node));
    element.className = node.type === `html-block` ? `html-element` : `md-${node.type}`;
    element.dataset.nodeId = node.id;

    if (isFocused) {
      element.dataset.hasFocus = ``;
    }

    switch (node.type) {
      case `heading1`:
      case `heading2`:
      case `heading3`:
      case `heading4`:
      case `heading5`:
      case `heading6`:
        return this.renderHeading(node, element, isFocused);

      case `paragraph`:
        return this.renderParagraph(node, element, isFocused);

      case `blockquote`:
        return this.renderBlockquote(node, element, isFocused);

      case `code-block`:
        return this.renderCodeBlock(node, element, isFocused);

      case `math-block`:
        return this.renderMathBlock(node, element, isFocused);

      case `toc`:
        return this.renderToc(node, element, isFocused);

      case `list-item`:
        return renderListItem(this, node, element, isFocused);

      case `horizontal-rule`:
        return this.renderHorizontalRule(node, element);

      case `table`:
        return renderTable(this.editor, node, element);

      case `html-block`:
        return renderHtmlBlock(this, node, element, isFocused);

      default:
        return this.renderParagraph(node, element, isFocused);
    }
  }

  /**
   * The element rendered for a node: the element with its id, or the HTML
   * element an html-block's own content is rendered as.
   * @param {ParentNode} container
   * @param {string} nodeId
   * @returns {Element | null}
   */
  elementOf(container, nodeId) {
    return container.querySelector(`[data-node-id="${nodeId}"], [data-html-block-id="${nodeId}"]`);
  }

  /**
   * Notes the id each heading of a tree has, which headings are rendered
   * with.
   * @param {SyntaxTree} tree
   */
  noteHeadingIds(tree) {
    this.headingIds = new Map(tree.headings().map(({ node, id }) => [node.id, id]));
  }

  /**
   * Gives each heading in a container the id noted for it, and has its
   * anchor link to that id, where it has another: a heading's id changes
   * with its own text, and with the text of the headings before it.
   * @param {HTMLElement} container
   */
  syncHeadingIds(container) {
    for (const heading of container.querySelectorAll(`:is(h1, h2, h3, h4, h5, h6)[data-node-id]`)) {
      const id = this.headingIds.get(/** @type {HTMLElement} */ (heading).dataset.nodeId ?? ``);
      if (id === undefined || heading.id === id) continue;
      heading.id = id;
      heading.querySelector(`:scope > .md-heading-link`)?.setAttribute(`href`, `#${id}`);
    }
  }

  /**
   * Renders a heading node as a link to itself, as the HTML export writes
   * it: the heading has the id noted for it, and holds one anchor, which
   * links to that id and holds the heading's content.
   * @param {SyntaxNode} node
   * @param {HTMLElement} element
   * @param {boolean} isFocused
   * @returns {HTMLElement}
   */
  renderHeading(node, element, isFocused) {
    const id = this.headingIds.get(node.id);
    const link = document.createElement(`a`);
    link.className = `md-heading-link`;
    if (id !== undefined) {
      element.id = id;
      link.setAttribute(`href`, `#${id}`);
    }
    renderInlineContent(this.editor, node, link);
    element.appendChild(link);
    return element;
  }

  /**
   * Renders a paragraph node.
   * @param {SyntaxNode} node
   * @param {HTMLElement} element
   * @param {boolean} isFocused
   * @returns {HTMLElement}
   */
  renderParagraph(node, element, isFocused) {
    renderInlineContent(this.editor, node, element);
    return element;
  }

  /**
   * Renders a blockquote node, with its child blocks rendered inside it.
   * @param {SyntaxNode} node
   * @param {HTMLElement} element
   * @param {boolean} isFocused
   * @returns {HTMLElement}
   */
  renderBlockquote(node, element, isFocused) {
    const currentNodeId = this.editor.getFocusedNodeId();
    for (const childElement of this.renderBlockSequence(node.children, currentNodeId)) {
      element.appendChild(childElement);
    }

    // Apply blockquote styling
    element.style.borderLeft = `3px solid #ccc`;
    element.style.paddingLeft = `1em`;
    element.style.fontStyle = `italic`;

    return element;
  }

  /**
   * Renders a code block node.
   * @param {SyntaxNode} node
   * @param {HTMLElement} element
   * @param {boolean} isFocused
   * @returns {HTMLElement}
   */
  renderCodeBlock(node, element, isFocused) {
    const attrs = /** @type {NodeAttributes} */ (node.attributes);
    const language = attrs.language || ``;
    if (language === `mermaid` && !isFocused) return this.renderMermaidBlock(node, element);

    // Language tag spans are always rendered so the user can click
    // to set or change the language even when none is set yet.
    const tagTop = this.blockTag(`top`, language || `lang`);
    const tagBottom = this.blockTag(`bottom`, language || `lang`);
    if (!language) {
      tagTop.classList.add(`empty`);
      tagBottom.classList.add(`empty`);
    }

    const code = this.rawContentElement(node, isFocused);
    if (!isFocused) {
      code.appendChild(highlight(node.content, language));
    }

    // Only show the bottom tag when the code block is tall (>= 20 lines).
    const lineCount = (node.content.match(/\n/g) || []).length + 1;
    if (lineCount >= 20) {
      element.classList.add(`tall`);
    }

    element.appendChild(tagTop);
    element.appendChild(code);
    element.appendChild(tagBottom);

    return element;
  }

  /**
   * Renders a mermaid code block the cursor is not on: the diagram mermaid
   * draws of its source, not editable, or the INVALID_MERMAID placeholder
   * for source mermaid cannot parse. Until mermaid has drawn it the diagram
   * is empty, and once it has, the block is rendered again. A diagram that
   * failed for any other reason stays empty, and its error has been logged.
   * @param {SyntaxNode} node
   * @param {HTMLElement} element
   * @returns {HTMLElement}
   */
  renderMermaidBlock(node, element) {
    const diagram = document.createElement(`div`);
    diagram.className = `md-mermaid`;
    diagram.contentEditable = `false`;
    const svg = mermaidDiagram(node.content);
    if (typeof svg === `string`) {
      diagram.attachShadow({ mode: `open` }).innerHTML = svg;
    } else if (svg === null) {
      diagram.textContent = INVALID_MERMAID;
    } else {
      diagram.dataset.drawing = ``;
      this.mermaidWaits.add(node.content);
      this.drawWaitingMermaid();
    }
    element.appendChild(diagram);
    return element;
  }

  /**
   * Has the diagrams of the mermaid blocks waiting for them drawn, one at a
   * time, each time the one whose block is nearest the cursor, and copies
   * each one into its blocks once it is drawn, after a rest, and not while
   * the user is typing. The first is picked after a rest too, once the
   * render that made a block wait is done.
   */
  async drawWaitingMermaid() {
    if (this.drawingMermaid) return;
    this.drawingMermaid = true;
    try {
      await this.restFromMermaid();
      for (
        let source = this.nearestWaitingMermaid();
        source !== undefined;
        source = this.nearestWaitingMermaid()
      ) {
        this.mermaidWaits.delete(source);
        await mermaidDrawing(source).catch(() => {});
        await this.restFromMermaid();
        this.renderDrawnMermaid(source);
      }
    } finally {
      this.drawingMermaid = false;
    }
  }

  /**
   * Waits MERMAID_REST, and then until MERMAID_TYPING_PAUSE has passed
   * since the last key pressed.
   * @returns {Promise<void>}
   */
  async restFromMermaid() {
    const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
    await pause(MERMAID_REST);
    for (
      let since = performance.now() - this.lastKeyTime;
      since < MERMAID_TYPING_PAUSE;
      since = performance.now() - this.lastKeyTime
    ) {
      await pause(MERMAID_TYPING_PAUSE - since);
    }
  }

  /**
   * The diagram source of the waiting mermaid block nearest the block the
   * cursor is in, or the middle of the view when the cursor is in none, or,
   * with none of them in the editor container, of any block still waiting.
   * @returns {string | undefined}
   */
  nearestWaitingMermaid() {
    const scroller = this.editor.container.parentElement;
    const tree = this.editor.syntaxTree;
    if (scroller && tree) {
      const cursorId = tree.treeCursor?.nodeId;
      const cursor = cursorId ? this.elementOf(this.editor.container, cursorId) : null;
      const around = (cursor ?? scroller).getBoundingClientRect();
      const middle = around.top + around.height / 2;
      /** @type {string | undefined} */
      let nearest;
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const box of this.editor.container.querySelectorAll(
        `[data-node-id] > .md-mermaid[data-drawing]`,
      )) {
        const id = /** @type {HTMLElement} */ (box.parentElement).dataset.nodeId ?? ``;
        const source = tree.findNodeById(id)?.content;
        if (source === undefined || !this.mermaidWaits.has(source)) continue;
        const rect = box.getBoundingClientRect();
        const distance = Math.abs(rect.top + rect.height / 2 - middle);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = source;
        }
      }
      if (nearest !== undefined) return nearest;
    }
    return this.mermaidWaits.values().next().value;
  }

  /**
   * Renders again the waiting mermaid blocks of a diagram source mermaid
   * has drawn, and scrolls the view by as much as those wholly above it
   * grew, less what the webview scrolled it by for them itself, so that
   * what is in view stays where it is on screen.
   * @param {string} source
   */
  renderDrawnMermaid(source) {
    if (mermaidDiagram(source) === undefined) return;
    const container = this.editor.container;
    const scroller = container.parentElement;
    const tree = this.editor.syntaxTree;
    const waiting = container.querySelectorAll(`[data-node-id] > .md-mermaid[data-drawing]`);
    const ids = [...waiting].flatMap((diagram) => {
      const id = /** @type {HTMLElement} */ (diagram.parentElement).dataset.nodeId;
      return id && tree?.findNodeById(id)?.content === source ? [id] : [];
    });
    if (ids.length === 0 || !scroller) return;
    const scrolledTo = scroller.scrollTop;
    const before = ids.map((id) => this.elementOf(container, id)?.getBoundingClientRect());
    this.editor.renderNodes({ updated: ids });
    const viewTop = scroller.getBoundingClientRect().top;
    let shift = 0;
    ids.forEach((id, i) => {
      const old = before[i];
      const now = this.elementOf(container, id)?.getBoundingClientRect();
      if (old && now && old.bottom <= viewTop) shift += now.height - old.height;
    });
    shift -= scroller.scrollTop - scrolledTo;
    if (shift !== 0) this.shiftView(scroller, shift);
  }

  /**
   * A tag span at the top or bottom right of a code or math block.  Its
   * mousedown guard (preventDefault + stopPropagation) keeps the browser
   * from moving the caret, which would overwrite the user's cursor offset.
   * @param {string} position - `top` or `bottom`
   * @param {string} text
   * @returns {HTMLSpanElement}
   */
  blockTag(position, text) {
    const tag = document.createElement(`span`);
    tag.className = position;
    tag.dataset.lang = ``;
    tag.textContent = text;
    tag.addEventListener(`mousedown`, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    return tag;
  }

  /**
   * The `code` element holding a code or math block's editable content.
   * When the block is focused it holds the block's text as plain text,
   * so cursor positions map 1:1, plus a trailing newline, so the last
   * line always has visual height (trailing newlines collapse even in
   * <pre>).  Otherwise it is empty.
   * @param {SyntaxNode} node
   * @param {boolean} isFocused
   * @returns {HTMLElement}
   */
  rawContentElement(node, isFocused) {
    const code = document.createElement(`code`);
    code.className = `md-content`;
    if (isFocused) {
      code.textContent = `${node.content}\n`;
    }
    return code;
  }

  /**
   * Renders a math block: its LaTeX source under a `math` tag when
   * focused, and otherwise the math `renderedMath` makes of it.
   * @param {SyntaxNode} node
   * @param {HTMLElement} element
   * @param {boolean} isFocused
   * @returns {HTMLElement}
   */
  renderMathBlock(node, element, isFocused) {
    if (isFocused) {
      element.appendChild(this.blockTag(`top`, `math`));
      element.appendChild(this.rawContentElement(node, true));
      return element;
    }

    element.appendChild(renderedMath(node.content));
    return element;
  }

  /**
   * Renders a table of contents block: the text it is written as when
   * focused, and otherwise the list of links to the document's headings
   * that {@link SyntaxTree#tocHTML} writes, not editable.
   * @param {SyntaxNode} node
   * @param {HTMLElement} element
   * @param {boolean} isFocused
   * @returns {HTMLElement}
   */
  renderToc(node, element, isFocused) {
    if (isFocused) {
      this.tocShown.delete(node.id);
      element.textContent = node.content;
      return element;
    }

    const html = this.editor.syntaxTree.tocHTML(
      this.editor.inlineTocDepth,
      this.editor.inlineTocTitle,
      this.editor.inlineTocHeading,
    );
    const list = document.createElement(`nav`);
    list.contentEditable = `false`;
    list.innerHTML = html;
    element.appendChild(list);
    this.tocShown.set(node.id, html);
    return element;
  }

  /**
   * Gives each table of contents block the cursor is not on the list the
   * document's headings make now, when that is not the list it shows.
   * @param {HTMLElement} container
   * @param {SyntaxTree} tree
   */
  refreshTocs(container, tree) {
    const tocs = container.querySelectorAll(`.md-toc:not([data-has-focus])`);
    if (tocs.length === 0) return;
    const html = tree.tocHTML(
      this.editor.inlineTocDepth,
      this.editor.inlineTocTitle,
      this.editor.inlineTocHeading,
    );
    for (const toc of tocs) {
      const id = /** @type {HTMLElement} */ (toc).dataset.nodeId ?? ``;
      const list = toc.firstElementChild;
      if (!list || this.tocShown.get(id) === html) continue;
      list.innerHTML = html;
      this.tocShown.set(id, html);
    }
  }

  /**
   * Renders a horizontal rule node.
   * @param {SyntaxNode} node
   * @param {HTMLElement} element
   * @returns {HTMLElement}
   */
  renderHorizontalRule(node, element) {
    return element;
  }

  /**
   * The block closest to the middle of the viewport, and how far its top
   * sits below the top of the scroll container.
   * @returns {{ anchorNodeId: string | undefined, savedOffsetFromTop: number | undefined }}
   */
  viewportAnchor() {
    /** @type {string | undefined} */
    let anchorNodeId;
    /** @type {number | undefined} */
    let savedOffsetFromTop;
    const scrollContainer = this.editor.container.parentElement;
    if (!scrollContainer) return { anchorNodeId, savedOffsetFromTop };

    const containerRect = scrollContainer.getBoundingClientRect();
    const centreY = containerRect.top + containerRect.height / 2;
    const nodeEls = this.editor.container.querySelectorAll(`[data-node-id]`);
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const el of nodeEls) {
      const rect = el.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      const dist = Math.abs(mid - centreY);
      if (dist < bestDistance) {
        bestDistance = dist;
        anchorNodeId = /** @type {HTMLElement} */ (el).dataset.nodeId ?? undefined;
        savedOffsetFromTop = rect.top - containerRect.top;
      }
    }
    return { anchorNodeId, savedOffsetFromTop };
  }

  /**
   * Scrolls so that the anchor block's top sits as far below the top of
   * the scroll container as it did when the anchor was taken.
   * @param {{ anchorNodeId?: string, savedOffsetFromTop?: number }} anchor
   */
  restoreViewportAnchor({ anchorNodeId, savedOffsetFromTop }) {
    const scrollContainer = this.editor.container.parentElement;
    if (anchorNodeId && scrollContainer && savedOffsetFromTop !== undefined) {
      const el = this.editor.container.querySelector(`[data-node-id="${anchorNodeId}"]`);
      if (el) {
        const containerRect = scrollContainer.getBoundingClientRect();
        const currentOffsetFromTop = el.getBoundingClientRect().top - containerRect.top;
        scrollContainer.scrollTop += currentOffsetFromTop - savedOffsetFromTop;
      }
    }
  }

  /**
   * Compute the absolute cursor offset and capture the caret's pixel
   * position for scroll-preservation when leaving writing view.
   * @returns {Promise<ViewSwitchData>}
   */
  async leaveView() {
    const editor = this.editor;

    // Compute the absolute cursor offset so we can place the textarea
    // caret in the same position when entering source.
    let absoluteCursorOffset;
    if (editor.syntaxTree?.treeCursor) {
      absoluteCursorOffset = cursorToAbsoluteOffset(
        editor.syntaxTree,
        editor.syntaxTree.treeCursor,
        editor.buildMarkdownLine.bind(editor),
        editor.getPrefixLength.bind(editor),
      );
    }

    // Capture the actual caret pixel position from the browser
    // selection so we can match it after the switch.
    let savedCaretTop;
    const scrollContainer = editor.container.parentElement;
    if (scrollContainer) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        // Firefox returns a zero-height rect for collapsed selections
        // after inline elements (e.g. <em>), producing a bogus top
        // value that would scroll the content off-screen.
        if (rect.height > 0) {
          const containerRect = scrollContainer.getBoundingClientRect();
          savedCaretTop = rect.top - containerRect.top;
        }
      }
    }

    // Anchor on the cursor's node if one exists, since that is what
    // the user is focused on.  Fall back to the node closest to the
    // viewport centre so content doesn't jump when there is no cursor.
    /** @type {string | undefined} */
    let anchorNodeId;
    let savedOffsetFromTop;

    if (scrollContainer) {
      const containerRect = scrollContainer.getBoundingClientRect();

      // Prefer the cursor's node as anchor.
      if (editor.syntaxTree?.treeCursor) {
        const blockId = editor.getBlockNodeId();
        const cursorEl = blockId
          ? editor.container.querySelector(`[data-node-id="${blockId}"]`)
          : undefined;
        if (cursorEl && blockId) {
          anchorNodeId = blockId;
          savedOffsetFromTop = cursorEl.getBoundingClientRect().top - containerRect.top;
        }
      }

      // Fallback: node closest to the viewport centre.
      if (!anchorNodeId) {
        ({ anchorNodeId, savedOffsetFromTop } = this.viewportAnchor());
      }
    }

    return {
      absoluteCursorOffset,
      savedCaretTop,
      anchorNodeId,
      savedOffsetFromTop,
    };
  }

  /**
   * Activate writing view: restore contenteditable, render, restore
   * selection, and scroll-preserve.
   * @param {ViewSwitchData} data
   */
  enterView(data) {
    const editor = this.editor;
    const { savedCaretTop, anchorNodeId, savedOffsetFromTop } = data;
    const scrollContainer = editor.container.parentElement;

    editor.container.setAttribute(`contenteditable`, `true`);

    editor.viewMode = `writing`;
    editor.container.dataset.viewMode = `writing`;
    editor.fullRenderAndPlaceCursor();

    // If the tree owns a non-collapsed selection, rebuild it in the
    // new DOM so the user's selection survives the view-mode switch.
    if (editor.treeRange) {
      editor.placeSelection();
    }

    // Restore scroll so the anchor node sits at the same viewport offset.
    this.restoreViewportAnchor({ anchorNodeId, savedOffsetFromTop });

    // Scroll-preserve for source → writing: match the writing-mode
    // caret position to where it was in the source textarea.
    if (savedCaretTop !== undefined && scrollContainer) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        const containerRect = scrollContainer.getBoundingClientRect();
        const currentOffsetFromTop = rect.top - containerRect.top;
        scrollContainer.scrollTop += currentOffsetFromTop - savedCaretTop;
      }
    }
  }
}
