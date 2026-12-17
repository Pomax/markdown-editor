const { pageToBackendBridge } = window;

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

import { TabBarData } from '../../editor/types.js';

/**
 * The tabs of the open files, which the app draws in its tab bar.
 */
export class TabBar extends TabBarData {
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
   * Puts a tab at a place among the tabs, as a drag in the app's tab bar
   * did.
   * @param {string} id - Tab identifier
   * @param {number} index - The tab's new place
   */
  moveTab(id, index) {
    const from = this.tabs.findIndex((t) => t.id === id);
    if (from === -1) return;
    const [tab] = this.tabs.splice(from, 1);
    this.tabs.splice(index, 0, tab);
    this.render();
  }

  /**
   * Has the app draw the tabs as they are now.
   */
  render() {
    pageToBackendBridge.notifyTabs(this.tabs);
  }
}
