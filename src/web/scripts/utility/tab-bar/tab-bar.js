const { pageToBackendBridge } = window;

/**
 * How far, in CSS pixels, a pressed tab is moved sideways before it is
 * dragged instead of clicked.
 */
const DRAG_DISTANCE = 4;

/**
 * Extracts a filename from a full file path.
 * @param {string} [filePath]
 * @returns {string}
 */
function getFileName(filePath) {
  if (!filePath) return `Untitled`;
  return filePath.split(/[\\/]/).pop() ?? `Untitled`;
}

/**
 * Splits a file path into its segments.
 * @param {string} filePath
 * @returns {string[]}
 */
function getPathSegments(filePath) {
  return filePath.split(/[\\/]/);
}

/**
 * Computes disambiguated display labels for a list of tabs.
 * Tabs with unique filenames get just the filename.  Tabs whose filenames
 * collide get the minimum number of parent directory segments appended
 * (e.g. "README.md — docs") to make them unique.
 * @param {TabInfo[]} tabs
 * @returns {Map<string, string>} Map of tab ID → display label
 */
export function getDisambiguatedLabels(tabs) {
  /** @type {Map<string, string>} */
  const labels = new Map();

  // Group tabs by their base filename
  /** @type {Map<string, TabInfo[]>} */
  const groups = new Map();
  for (const tab of tabs) {
    const name = getFileName(tab.filePath);
    const group = groups.get(name) ?? [];
    group.push(tab);
    groups.set(name, group);
  }

  for (const [name, group] of groups) {
    if (group.length === 1) {
      // Unique filename — no disambiguation needed
      labels.set(group[0].id, name);
      continue;
    }

    // Multiple tabs share the same filename — find the minimum
    // number of parent segments needed to distinguish each one
    const segmentsList = group.map((tab) =>
      tab.filePath ? getPathSegments(tab.filePath) : [name],
    );

    for (let i = 0; i < group.length; i++) {
      const segments = segmentsList[i];
      let depth = 1;
      const maxDepth = segments.length - 1;

      while (depth < maxDepth) {
        const suffix = segments.slice(segments.length - 1 - depth, segments.length - 1).join(`/`);
        const isUnique = segmentsList.every(
          (other, j) =>
            j === i || other.slice(other.length - 1 - depth, other.length - 1).join(`/`) !== suffix,
        );
        if (isUnique) break;
        depth++;
      }

      if (maxDepth > 0) {
        const suffix = segments.slice(segments.length - 1 - depth, segments.length - 1).join(`/`);
        labels.set(group[i].id, `${name} — ${suffix}`);
      } else {
        labels.set(group[i].id, name);
      }
    }
  }

  return labels;
}

/**
 * Creates a close button element for a tab.
 * @returns {HTMLButtonElement}
 */
function createCloseButton() {
  const btn = document.createElement(`button`);
  btn.className = `tab-close`;
  btn.setAttribute(`aria-label`, `Close tab`);
  btn.textContent = `×`;
  return btn;
}

import { TabBarData } from '../../editor/types.js';

/**
 * Tab bar for switching between open files.
 */
export class TabBar extends TabBarData {
  /**
   * @param {HTMLElement} container - The tab bar container element
   */
  constructor(container) {
    super();
    this.container = container;
  }

  /**
   * Initializes the tab bar with event delegation.
   */
  initialize() {
    this.container.addEventListener(`click`, (e) => {
      this.handleClick(e);
    });
    this.container.addEventListener(`contextmenu`, (e) => {
      this.handleContextMenu(e);
    });
    this.container.addEventListener(`pointerdown`, (e) => {
      this.handlePointerDown(e);
    });
    this.container.addEventListener(`pointermove`, (e) => {
      this.handlePointerMove(e);
    });
    window.addEventListener(`pointerup`, () => {
      this.handlePointerUp();
    });
    this.container.addEventListener(`pointercancel`, () => {
      if (this.drag?.settling) return;
      this.drag = undefined;
      this.render();
    });
  }

  /**
   * The tabs' elements, in the order the tab bar shows them.
   * @returns {HTMLElement[]}
   */
  tabButtons() {
    return /** @type {HTMLElement[]} */ ([...this.container.querySelectorAll(`.tab-button`)]);
  }

  /**
   * Selects the tab the left button was pressed on, outside its close
   * button, and remembers it as the tab a drag would move, after first
   * putting a tab that is still gliding into place where it was released.
   * @param {PointerEvent} e
   */
  handlePointerDown(e) {
    this.finishDrag();
    const target = /** @type {HTMLElement} */ (e.target);
    const tabId = /** @type {HTMLElement | null} */ (target.closest(`.tab-button`))?.dataset.tabId;
    if (e.button !== 0 || !tabId || target.classList.contains(`tab-close`)) {
      this.drag = undefined;
      return;
    }
    this.drag = { tabId, startX: e.clientX, moved: false, from: 0, target: 0, dx: 0, slots: [] };
    if (tabId !== this.activeTabId) this.onTabSelect?.(tabId);
  }

  /**
   * Starts dragging the pressed tab once it has moved sideways by
   * DRAG_DISTANCE, with the tab bar capturing the pointer, and while
   * dragging, moves the tab with the pointer, kept within the tabs, and
   * works out the slot it would be put in: the slot of the tab its middle
   * is over.
   * @param {PointerEvent} e
   */
  handlePointerMove(e) {
    const drag = this.drag;
    if (!drag || drag.settling) return;
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.startX) < DRAG_DISTANCE) return;
      const buttons = this.tabButtons();
      drag.from = buttons.findIndex((button) => button.dataset.tabId === drag.tabId);
      if (drag.from === -1) {
        this.drag = undefined;
        return;
      }
      drag.slots = buttons.map((button) => {
        const box = button.getBoundingClientRect();
        return { left: box.left, width: box.width };
      });
      drag.moved = true;
      this.container.setPointerCapture(e.pointerId);
    }
    const { slots, from } = drag;
    const first = slots[0];
    const last = slots[slots.length - 1];
    const own = slots[from];
    drag.dx = Math.min(
      Math.max(e.clientX - drag.startX, first.left - own.left),
      last.left + last.width - (own.left + own.width),
    );
    const middle = own.left + own.width / 2 + drag.dx;
    let target = from;
    while (target + 1 < slots.length && middle > slots[target + 1].left) target++;
    while (target > 0 && middle < slots[target - 1].left + slots[target - 1].width) target--;
    drag.target = target;
    this.layoutDrag();
  }

  /**
   * Draws a drag: the dragged tab moved by the pointer, above the others,
   * and every tab between its own slot and the slot it would be put in
   * sliding over by its width to make room.
   */
  layoutDrag() {
    const drag = this.drag;
    if (!drag?.moved) return;
    const { from, target } = drag;
    const width = drag.slots[from].width;
    this.tabButtons().forEach((button, index) => {
      if (index === from) {
        button.style.transition = drag.settling ? `transform var(--transition)` : `none`;
        button.style.transform = `translateX(${drag.dx}px)`;
        button.style.zIndex = `1`;
        return;
      }
      const shift =
        index > from && index <= target ? -width : index < from && index >= target ? width : 0;
      button.style.transition = `transform var(--transition)`;
      button.style.transform = shift ? `translateX(${shift}px)` : ``;
    });
  }

  /**
   * Ends a press on a tab, wherever the button is released, and when the
   * press became a drag, has the tab glide into the slot it is put in, and
   * puts it there once it has.
   */
  handlePointerUp() {
    const drag = this.drag;
    if (drag?.settling) return;
    if (!drag?.moved) {
      this.drag = undefined;
      return;
    }
    const { slots, from, target } = drag;
    drag.dx =
      target > from
        ? slots[target].left + slots[target].width - (slots[from].left + slots[from].width)
        : slots[target].left - slots[from].left;
    drag.settling = true;
    this.layoutDrag();
    const dragged = this.tabButtons()[from];
    const seconds = dragged ? Number.parseFloat(getComputedStyle(dragged).transitionDuration) : 0;
    drag.timer = setTimeout(() => this.finishDrag(), (seconds || 0) * 1000);
  }

  /**
   * Puts a tab that was released after a drag in the slot it glided to,
   * and draws the tabs in their new order.
   */
  finishDrag() {
    const drag = this.drag;
    if (!drag?.settling) return;
    clearTimeout(drag.timer);
    this.drag = undefined;
    const moved = drag.target !== drag.from;
    if (moved) {
      const [tab] = this.tabs.splice(drag.from, 1);
      this.tabs.splice(drag.target, 0, tab);
    }
    this.render();
    if (moved) this.onTabsReordered?.();
  }

  /**
   * Shows a tab's context menu for a right-click on that tab.
   * @param {MouseEvent} e
   */
  handleContextMenu(e) {
    const target = /** @type {HTMLElement} */ (e.target);
    const tabButton = /** @type {HTMLElement | null} */ (target.closest(`.tab-button`));
    if (!tabButton) return;
    e.preventDefault();
    const tab = this.tabs.find((t) => t.id === tabButton.dataset.tabId);
    pageToBackendBridge.showTabContextMenu(tab?.filePath ?? null, e.clientX, e.clientY);
  }

  /**
   * Adds a tab to the bar.
   * @param {string} id - Unique tab identifier
   * @param {string} [filePath] - Full file path, or undefined for untitled
   * @param {boolean} [active=true] - Whether to make this the active tab
   */
  addTab(id, filePath, active = true) {
    const tab = {
      id,
      label: getFileName(filePath),
      filePath,
      modified: false,
      active: false,
    };
    this.tabs.push(tab);
    if (active) {
      this.setActiveTab(id);
    }
    this.render();
  }

  /**
   * Removes a tab from the bar.
   * @param {string} id - Tab identifier to remove
   */
  removeTab(id) {
    const index = this.tabs.findIndex((t) => t.id === id);
    if (index === -1) return;
    this.tabs.splice(index, 1);
    if (this.activeTabId === id && this.tabs.length > 0) {
      const nextIndex = Math.min(index, this.tabs.length - 1);
      this.setActiveTab(this.tabs[nextIndex].id);
    }
    this.render();
  }

  /**
   * Sets the active tab.
   * @param {string} id - Tab identifier to activate
   */
  setActiveTab(id) {
    for (const tab of this.tabs) {
      tab.active = tab.id === id;
    }
    this.activeTabId = id;
    this.render();
  }

  /**
   * Updates a tab's file path and label.
   * @param {string} id - Tab identifier
   * @param {string} [filePath] - New file path
   */
  updateTabPath(id, filePath) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    tab.filePath = filePath;
    tab.label = getFileName(filePath);
    this.render();
  }

  /**
   * Sets the modified indicator on a tab.
   * @param {string} id - Tab identifier
   * @param {boolean} modified - Whether the tab has unsaved changes
   */
  setModified(id, modified) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    tab.modified = modified;
    this.render();
  }

  /**
   * Renders all tabs into the container, and a drag in progress over them,
   * or drops the drag when the tabs it was over have changed.
   */
  render() {
    this.container.innerHTML = ``;
    for (const tab of this.tabs) {
      this.container.appendChild(this.createTabElement(tab));
    }
    const drag = this.drag;
    if (!drag?.moved) return;
    if (this.tabs.length === drag.slots.length && this.tabs[drag.from]?.id === drag.tabId) {
      this.layoutDrag();
    } else {
      clearTimeout(drag.timer);
      this.drag = undefined;
    }
  }

  /**
   * Creates a DOM element for a single tab, labelled with its file's name
   * and titled with its file's full path.
   * @param {TabInfo} tab
   * @returns {HTMLButtonElement}
   */
  createTabElement(tab) {
    const button = document.createElement(`button`);
    button.className = `tab-button`;
    button.dataset.tabId = tab.id;
    button.title = tab.filePath ?? `Untitled`;
    if (tab.active) button.classList.add(`active`);
    if (tab.modified) button.classList.add(`modified`);

    const dot = document.createElement(`span`);
    dot.className = `tab-modified`;
    button.appendChild(dot);

    const label = document.createElement(`span`);
    label.className = `tab-label`;
    label.textContent = tab.label;
    button.appendChild(label);

    const close = createCloseButton();
    button.appendChild(close);

    return button;
  }

  /**
   * Handles click events on the tab bar via delegation.
   * @param {MouseEvent} e
   */
  handleClick(e) {
    const target = /** @type {HTMLElement} */ (e.target);

    // Check for close button click
    if (target.classList.contains(`tab-close`)) {
      const tabButton = target.closest(`.tab-button`);
      const tabId = /** @type {HTMLElement} */ (tabButton)?.dataset.tabId;
      if (tabId && this.onTabClose) {
        this.onTabClose(tabId);
      }
      return;
    }

    // Check for tab button click
    const tabButton = target.closest(`.tab-button`);
    if (tabButton) {
      const tabId = /** @type {HTMLElement} */ (tabButton).dataset.tabId;
      if (tabId && tabId !== this.activeTabId && this.onTabSelect) {
        this.onTabSelect(tabId);
      }
    }
  }
}
