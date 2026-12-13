/**
 * @fileoverview Table of Contents sidebar.
 * Reads h1–h4 headings from the editor's syntax tree and renders a nested,
 * clickable outline.  Clicking a heading scrolls the editor to that element.
 */

/// <reference path="../../../../types.d.ts" />

import { TableOfContentsData } from '../../editor/types.js';

const { pageToBackendBridge } = window;

/**
 * Table of Contents sidebar component.
 */
export class TableOfContents extends TableOfContentsData {
  /**
   * @param {HTMLElement} container - The TOC sidebar container element
   * @param {Editor} editor - The editor instance
   * @param {AppSettings} [settings] - The app's settings, shared with the rest of the page
   */
  constructor(container, editor, settings = {}) {
    super();
    this.container = container;
    this.editor = editor;
    this.settings = settings;
  }

  /**
   * Shows or hides the table of contents, puts it on its side of the
   * editor and gives it its width, as the app's settings say.
   */
  update() {
    this.setVisible(this.settings.tocVisible !== false);
    this.setPosition(this.settings.tocPosition === `right` ? `right` : `left`);
    if (this.settings.tocWidth) this.setWidth(Number(this.settings.tocWidth));
  }

  /**
   * Builds the initial DOM and sets up observation so the TOC refreshes
   * whenever the editor re-renders.
   */
  initialize() {
    this.update();
    this.container.innerHTML =
      `<div class="toc-resize-handle"></div>` +
      `<h3 class="toc-title">Table of Contents</h3><nav class="toc-nav"></nav>`;

    this.initResizeHandle();

    // Observe changes in the editor container so we can refresh the TOC
    // when a re-render of the document changes its headings.
    this.observer = new MutationObserver(() => this.refreshChangedHeadings());
    this.observed = this.editor.container;
    this.observer.observe(this.observed, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    // Listen for scroll on the editor's scroll container so we can
    // highlight the ToC heading whose section is most visible.
    const scrollContainer = this.editor.container.parentElement;
    if (scrollContainer) {
      this.scrollHandler = () => {
        if (this.programmaticScroll) return;
        // User scrolled — clear the locked heading so normal
        // scroll-based highlighting resumes.
        this.lockedHeadingId = undefined;
        this.updateActiveHeading();
      };
      scrollContainer.addEventListener(`scroll`, this.scrollHandler, { passive: true });
    }

    this.refresh();
  }

  /**
   * Re-attaches the MutationObserver to the editor's current container.
   * Call this after swapping the editor container (e.g. on tab switch).
   * Shows the outline last built for that container, or builds one when
   * there is none. A container that changed without its outline being
   * rebuilt loses its outline. A shown outline marks its active heading
   * in the next frame.
   */
  reobserve() {
    if (this.observer) {
      if (this.observer.takeRecords().length > 0 && this.observed) {
        this.outlines.delete(this.observed);
      }
      this.observer.disconnect();
      this.observed = this.editor.container;
      this.observer.observe(this.observed, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
    const nav = this.container.querySelector(`.toc-nav`);
    const saved = this.outlines.get(this.editor.container);
    if (!nav || !saved) {
      this.refresh();
      return;
    }
    nav.replaceChildren(saved.outline);
    this.nodeToHeadingId = saved.nodeToHeadingId;
    this.nodesChanged = true;
    requestAnimationFrame(() => this.updateActiveHeading());
  }

  /**
   * Re-renders the TOC when the document's h1–h4 headings are not the
   * ones its outline was built from: one was added or removed, or changed
   * its level or its text. Any other change to the document leaves the
   * TOC as it is.
   */
  refreshChangedHeadings() {
    const shown = this.outlines.get(this.editor.container)?.headings;
    if (JSON.stringify(this.extractHeadings()) === shown) this.nodesChanged = true;
    else this.refresh();
  }

  /**
   * Extracts h1–h4 headings from the syntax tree and re-renders the TOC.
   */
  refresh() {
    const nav = this.container.querySelector(`.toc-nav`);
    if (!nav) return;

    const headings = this.extractHeadings();

    if (headings.length === 0) {
      nav.innerHTML = `<p class="toc-empty">No headings</p>`;
      this.saveOutline(nav, headings);
      return;
    }

    this.buildNodeToHeadingMap(headings);
    this.nodesChanged = false;

    const list = this.buildNestedList(headings);
    nav.replaceChildren(list);
    this.saveOutline(nav, headings);

    this.updateActiveHeading();
  }

  /**
   * Keeps the outline in the nav as the editor's current container's,
   * with the headings it was built from.
   * @param {Element} nav
   * @param {TocHeading[]} headings
   */
  saveOutline(nav, headings) {
    const outline = nav.firstElementChild;
    if (!outline) return;
    this.outlines.set(this.editor.container, {
      outline,
      nodeToHeadingId: this.nodeToHeadingId,
      headings: JSON.stringify(headings),
    });
  }

  /**
   * Reads the editor's syntax tree and returns an ordered array of h1–h4
   * headings with their node IDs and plain-text content.
   * @returns {TocHeading[]}
   */
  extractHeadings() {
    const tree = this.editor.syntaxTree;
    if (!tree) return [];

    /** @type {TocHeading[]} */
    const headings = [];
    this.collectHeadings(tree.children, headings);
    return headings;
  }

  /**
   * Recursively collects h1–h4 headings from a list of nodes.
   * Descends into container nodes (e.g. html-block) so that headings
   * nested inside HTML elements appear in the table of contents.
   * @param {SyntaxNode[]} nodes
   * @param {TocHeading[]} headings
   */
  collectHeadings(nodes, headings) {
    for (const node of nodes) {
      const level = this.headingLevel(node.type);
      if (level >= 1 && level <= 4) {
        headings.push({
          id: node.id,
          level,
          text: node.content || `(empty)`,
        });
      }
      // Recurse into container nodes
      if (node.children.length > 0) {
        this.collectHeadings(node.children, headings);
      }
    }
  }

  /**
   * Returns the heading level (1-6) for a node type string, or 0 if it is
   * not a heading.
   * @param {string} type
   * @returns {number}
   */
  headingLevel(type) {
    const match = /^heading(\d)$/.exec(type);
    return match ? Number(match[1]) : 0;
  }

  /**
   * Walks the syntax tree in document order and maps every node ID to
   * the ID of the most recent h1–h4 heading that precedes it.  Nodes
   * that appear before the first heading are mapped to `''` (no heading).
   * @param {TocHeading[]} headings - The heading list produced by
   *   `extractHeadings()` (used to build a fast heading-ID set).
   */
  buildNodeToHeadingMap(headings) {
    this.nodeToHeadingId = new Map();
    const headingIds = new Set(headings.map((h) => h.id));
    const tree = this.editor.syntaxTree;
    if (!tree) return;

    /** @type {string} */
    let currentHeadingId = ``;

    /**
     * @param {SyntaxNode[]} nodes
     */
    const walk = (nodes) => {
      for (const node of nodes) {
        if (headingIds.has(node.id)) {
          currentHeadingId = node.id;
        }
        this.nodeToHeadingId.set(node.id, currentHeadingId);
        if (node.children.length > 0) {
          walk(node.children);
        }
      }
    };
    walk(tree.children);
  }

  /**
   * Determines which ToC heading's section occupies the most visible
   * area in the scroll container and applies the `toc-active` CSS class
   * to the corresponding ToC link.
   */
  updateActiveHeading() {
    // If a heading was locked by a ToC click, keep it highlighted.
    if (this.lockedHeadingId) {
      this.setActiveLink(this.lockedHeadingId);
      return;
    }

    const scrollContainer = this.editor.container.parentElement;
    if (!scrollContainer) return;

    if (this.nodesChanged) {
      this.buildNodeToHeadingMap(this.extractHeadings());
      this.nodesChanged = false;
      const saved = this.outlines.get(this.editor.container);
      if (saved) saved.nodeToHeadingId = this.nodeToHeadingId;
    }

    const containerRect = scrollContainer.getBoundingClientRect();
    const viewTop = containerRect.top;
    const viewBottom = containerRect.bottom;

    /** @type {Map<string, number>} heading ID → visible pixels */
    const visiblePixels = new Map();

    const children = this.editor.container.children;
    for (let i = 0; i < children.length; i++) {
      const el = /** @type {HTMLElement} */ (children[i]);
      const nodeId = el.dataset.nodeId;
      if (!nodeId) continue;

      const headingId = this.nodeToHeadingId.get(nodeId);
      if (headingId === undefined) continue;

      const rect = el.getBoundingClientRect();
      const visTop = Math.max(rect.top, viewTop);
      const visBottom = Math.min(rect.bottom, viewBottom);
      const visible = Math.max(0, visBottom - visTop);
      if (visible > 0) {
        visiblePixels.set(headingId, (visiblePixels.get(headingId) || 0) + visible);
      }
    }

    // Find the heading with the most visible pixels.
    let bestId = ``;
    let bestPixels = 0;
    for (const [id, px] of visiblePixels) {
      if (px > bestPixels) {
        bestId = id;
        bestPixels = px;
      }
    }

    this.setActiveLink(bestId);
  }

  /**
   * Applies the `toc-active` class to the link matching the given
   * heading ID and removes it from all others.  Also scrolls the ToC
   * sidebar so the active link is centred.
   * @param {string} headingId
   */
  setActiveLink(headingId) {
    const links = this.container.querySelectorAll(`.toc-link`);
    for (const link of links) {
      const a = /** @type {HTMLElement} */ (link);
      const isActive = a.dataset.nodeId === headingId;
      a.classList.toggle(`toc-active`, isActive);
      if (isActive) {
        // Scroll the ToC sidebar so the active link is centered
        // vertically within the visible area.
        const tocRect = this.container.getBoundingClientRect();
        const linkRect = a.getBoundingClientRect();
        const linkCenter = linkRect.top + linkRect.height / 2;
        const tocCenter = tocRect.top + tocRect.height / 2;
        const offset = linkCenter - tocCenter;
        this.container.scrollTop += offset;
      }
    }
  }

  /**
   * Builds a nested `<ul>` list from the flat heading array.
   * Lower-level headings (h2 inside h1, h3 inside h2, h4 inside h3) are nested.
   * @param {TocHeading[]} headings
   * @returns {HTMLUListElement}
   */
  buildNestedList(headings) {
    const root = document.createElement(`ul`);
    root.className = `toc-list`;

    /** @type {{ list: HTMLUListElement, level: number }[]} */
    const stack = [{ list: root, level: 0 }];

    const numbers = this.sectionNumbers(headings);

    for (const [index, heading] of headings.entries()) {
      // Pop back up the stack until we find a parent whose level is
      // strictly less than this heading's level.
      while (stack.length > 1 && stack[stack.length - 1].level >= heading.level) {
        stack.pop();
      }

      const parent = stack[stack.length - 1].list;

      const li = document.createElement(`li`);
      li.className = `toc-item toc-level-${heading.level}`;

      const link = document.createElement(`a`);
      link.className = `toc-link`;
      link.href = ``;
      link.textContent = heading.text;
      link.dataset.nodeId = heading.id;
      if (numbers[index]) link.dataset.number = numbers[index];
      // Prevent mousedown from stealing focus away from the editor.
      // Without this, clicking a TOC link fires the editor's
      // handleBlur (which clears treeCursor and re-renders) before
      // scrollToHeading runs, disrupting the scroll.
      link.addEventListener(`mousedown`, (e) => e.preventDefault());
      link.addEventListener(`mouseenter`, () => {
        if (link.scrollWidth > link.clientWidth) link.title = heading.text;
        else link.removeAttribute(`title`);
      });
      link.addEventListener(`click`, (e) => {
        e.preventDefault();
        this.scrollToHeading(heading.id);
      });

      li.appendChild(link);
      parent.appendChild(li);

      // Push a new nesting context for potential children
      const subList = document.createElement(`ul`);
      subList.className = `toc-list`;
      li.appendChild(subList);
      stack.push({ list: subList, level: heading.level });
    }

    // Remove any empty trailing <ul> elements that were never populated
    this.pruneEmptyLists(root);

    return root;
  }

  /**
   * The section number of each heading, as the numbered headings count
   * them: none for a level 1 heading, which starts the count of level 2
   * headings over, and for every other heading the count of each level
   * from 2 down to its own, joined with dots.
   * @param {TocHeading[]} headings
   * @returns {string[]}
   */
  sectionNumbers(headings) {
    const counts = [0, 0, 0, 0, 0, 0];
    return headings.map(({ level }) => {
      if (level > 1) counts[level]++;
      counts[level + 1] = 0;
      return level > 1 ? counts.slice(2, level + 1).join(`.`) : ``;
    });
  }

  /**
   * Shows or hides the section numbers of the headings listed.
   * @param {boolean} numbered
   */
  setNumbered(numbered) {
    this.container.classList.toggle(`toc-numbered`, numbered);
  }

  /**
   * Recursively removes empty `<ul>` elements from the tree.
   * @param {HTMLElement} el
   */
  pruneEmptyLists(el) {
    const lists = el.querySelectorAll(`ul`);
    for (let i = lists.length - 1; i >= 0; i--) {
      const ul = lists[i];
      if (ul.children.length === 0) {
        ul.remove();
      }
    }
  }

  /**
   * Scrolls the editor so that the heading with the given node ID is
   * positioned at the top of the scrollable container, and places the
   * cursor at the start of that heading.
   * @param {string} nodeId
   */
  scrollToHeading(nodeId) {
    // Move the editor cursor to the target heading.  Only re-render
    // the previously-focused node and the new target — there is no
    // reason to rebuild the entire DOM.
    const oldNodeId = this.editor.syntaxTree?.treeCursor?.nodeId;
    if (this.editor.syntaxTree) this.editor.syntaxTree.treeCursor = { nodeId, offset: 0 };
    this.editor.container.focus({ preventScroll: true });

    const updated = [nodeId];
    if (oldNodeId && oldNodeId !== nodeId) updated.push(oldNodeId);
    this.editor.renderNodesAndPlaceCursor({ updated });
    this.editor.lastRenderedNodeId = nodeId;

    // Lock the ToC highlight to the clicked heading until the
    // user scrolls the document themselves.
    this.lockedHeadingId = nodeId;
    this.setActiveLink(nodeId);

    // Defer the scroll to the next animation frame so it runs
    // *after* any browser-initiated scroll-into-view triggered by
    // the selection change above.  This guarantees our scroll
    // position wins.
    this.programmaticScroll = true;
    requestAnimationFrame(() => {
      const target = this.editor.container.querySelector(`[data-node-id="${nodeId}"]`);
      if (!target) return;

      const scrollContainer = this.editor.container.parentElement;
      if (scrollContainer) {
        const containerRect = scrollContainer.getBoundingClientRect();
        const headingRect = target.getBoundingClientRect();
        scrollContainer.scrollTo({
          top: scrollContainer.scrollTop + (headingRect.top - containerRect.top),
          behavior: `instant`,
        });
      }

      // Clear the programmatic-scroll flag after the browser has
      // finished processing the scroll.
      requestAnimationFrame(() => {
        this.programmaticScroll = false;
      });
    });
  }

  /**
   * Shows or hides the TOC sidebar.
   * @param {boolean} visible
   */
  setVisible(visible) {
    this.visible = visible;
    this.container.classList.toggle(`hidden`, !visible);
  }

  /**
   * Returns whether the TOC is currently visible.
   * @returns {boolean}
   */
  isVisible() {
    return this.visible;
  }

  /**
   * Sets the sidebar position (left or right of the editor).
   * @param {TocPosition} position
   */
  setPosition(position) {
    this.position = position;
    const wrapper = this.container.parentElement;
    if (wrapper) {
      wrapper.classList.toggle(`toc-position-left`, position === `left`);
      wrapper.classList.toggle(`toc-position-right`, position === `right`);
    }
  }

  /**
   * Returns the current sidebar position.
   * @returns {TocPosition}
   */
  getPosition() {
    return this.position;
  }

  /**
   * Sets the sidebar width via CSS custom property, no wider than
   * `widthLimit` allows.
   * @param {number} width - Width in pixels
   */
  setWidth(width) {
    const clamped = Math.max(120, Math.min(400, this.widthLimit(), width));
    document.documentElement.style.setProperty(`--toc-width`, `${clamped}px`);
  }

  /**
   * Returns the current sidebar width in pixels.
   * @returns {number}
   */
  getWidth() {
    return this.container.offsetWidth;
  }

  /**
   * Sets up the drag-to-resize handle on the sidebar edge adjacent to the
   * editor.
   */
  initResizeHandle() {
    const handle = this.container.querySelector(`.toc-resize-handle`);
    if (!handle) return;

    /** @type {boolean} */
    let dragging = false;

    /** @param {MouseEvent} e */
    const onMouseMove = (e) => {
      if (!dragging) return;
      e.preventDefault();

      const containerRect = this.container.getBoundingClientRect();
      let newWidth;

      if (this.position === `right`) {
        // Sidebar on the right: drag the left edge
        newWidth = containerRect.right - e.clientX;
      } else {
        // Sidebar on the left: drag the right edge
        newWidth = e.clientX - containerRect.left;
      }

      this.setWidth(newWidth);
    };

    const onMouseUp = () => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove(`dragging`);
      document.body.style.cursor = ``;
      document.body.style.userSelect = ``;
      document.removeEventListener(`mousemove`, onMouseMove);
      document.removeEventListener(`mouseup`, onMouseUp);

      // Persist the final width
      this.persistWidth();
    };

    handle.addEventListener(`mousedown`, (e) => {
      e.preventDefault();
      dragging = true;
      handle.classList.add(`dragging`);
      document.body.style.cursor = `ew-resize`;
      document.body.style.userSelect = `none`;
      document.addEventListener(`mousemove`, onMouseMove);
      document.addEventListener(`mouseup`, onMouseUp);
    });
  }

  /**
   * Saves the current sidebar width to the settings database.
   */
  async persistWidth() {
    if (!pageToBackendBridge) return;
    const width = this.getWidth();
    try {
      await pageToBackendBridge.setSetting(`tocWidth`, width);
    } catch {
      // Non-critical — ignore
    }
  }

  /**
   * Tears down the observer and scroll listener.
   */
  destroy() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = undefined;
    }
    if (this.scrollHandler) {
      const scrollContainer = this.editor.container.parentElement;
      if (scrollContainer) {
        scrollContainer.removeEventListener(`scroll`, this.scrollHandler);
      }
      this.scrollHandler = undefined;
    }
  }
}

/**
 * Applies the TOC visibility setting.
 * @param {boolean} visible
 * @param {TableOfContents} [toc]
 */
export function applyTocVisible(visible, toc) {
  if (toc) {
    toc.setVisible(visible);
  }
}

/**
 * Applies the TOC position setting.
 * @param {TocPosition} position
 * @param {TableOfContents} [toc]
 */
export function applyTocPosition(position, toc) {
  if (toc) {
    toc.setPosition(position);
  }
}

/**
 * Applies the TOC width setting.
 * @param {number} width - Width in pixels
 * @param {TableOfContents} [toc]
 */
export function applyTocWidth(width, toc) {
  if (toc) {
    toc.setWidth(width);
  }
}
