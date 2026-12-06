/**
 * @fileoverview Lists for the writing view: how runs of list items nest,
 * the list elements they are rendered in, list items with their
 * checkboxes, and the re-rendering of the runs a change touches.
 */

import { renderInlineContent } from './inline.js';

/**
 * @param {Element} el
 * @returns {boolean}
 */
export function isListElement(el) {
  return el.tagName === `UL` || el.tagName === `OL`;
}

/**
 * @param {Element} el
 * @returns {boolean}
 */
export function isListPart(el) {
  return isListElement(el) || el.tagName === `LI`;
}

/**
 * @param {Element} el
 * @param {Element} blockParent
 */
export function removeEmptyLists(el, blockParent) {
  /** @type {Element | null} */
  let current = el;
  while (current && current !== blockParent) {
    if (!isListElement(current) || current.querySelector(`li`)) break;
    /** @type {Element | null} */
    const parent = current.parentElement;
    current.remove();
    current = parent;
  }
}

/**
 * Computes, for each item of a run of consecutive list items, how deep
 * it nests and whether it starts a new list.  An item indented further
 * than the previous one opens a list inside the previous item; an item
 * indented less closes lists until the depth matches; a change between
 * ordered and unordered at the same depth starts a sibling list.
 *
 * @param {SyntaxNode[]} items
 * @returns {ListLayoutEntry[]}
 */
function layoutListRun(items) {
  /** @type {{ indent: number, ordered: boolean }[]} */
  const stack = [];
  /** @type {ListLayoutEntry[]} */
  const entries = [];
  for (const node of items) {
    const indent = node.attributes.indent || 0;
    const ordered = !!node.attributes.ordered;
    while (stack.length > 0 && stack[stack.length - 1].indent > indent) {
      stack.pop();
    }
    const top = stack[stack.length - 1];
    let startsList = false;
    if (top && top.indent === indent && top.ordered !== ordered) {
      stack.pop();
      stack.push({ indent, ordered });
      startsList = true;
    } else if (!top || top.indent < indent) {
      stack.push({ indent, ordered });
      startsList = true;
    }
    entries.push({ node, depth: stack.length, ordered, startsList });
  }
  return entries;
}

/**
 * @param {import('./index.js').WritingRenderer} renderer
 * @param {SyntaxNode[]} items
 * @param {string | undefined} currentNodeId - The focused node's id
 * @returns {HTMLElement[]} The top-level list elements
 */
export function renderListRun(renderer, items, currentNodeId) {
  /** @type {HTMLElement[]} */
  const roots = [];
  /** @type {HTMLElement[]} open list elements, index = depth - 1 */
  const lists = [];
  for (const entry of layoutListRun(items)) {
    if (entry.startsList) {
      lists.length = entry.depth - 1;
      const list = document.createElement(entry.ordered ? `ol` : `ul`);
      if (entry.depth === 1) {
        roots.push(list);
      } else {
        const parentList = lists[entry.depth - 2];
        (parentList.lastElementChild ?? parentList).appendChild(list);
      }
      lists.push(list);
    } else {
      lists.length = entry.depth;
    }
    const li = renderer.renderNode(entry.node, entry.node.id === currentNodeId);
    if (li) lists[entry.depth - 1].appendChild(li);
  }
  return roots;
}

/**
 * Counted from 1.
 *
 * @param {SyntaxNode[]} siblings
 * @param {SyntaxNode} node
 * @returns {number}
 */
function computeListDepth(siblings, node) {
  const idx = siblings.indexOf(node);
  let start = idx;
  while (start > 0 && siblings[start - 1].type === `list-item`) start--;
  const entries = layoutListRun(siblings.slice(start, idx + 1));
  return entries[entries.length - 1].depth;
}

/**
 * Counted from 1.
 *
 * @param {Element} li
 * @returns {number}
 */
function domListDepth(li) {
  let depth = 0;
  /** @type {Element | null} */
  let el = li.parentElement;
  while (el && isListPart(el)) {
    if (isListElement(el)) depth++;
    el = el.parentElement;
  }
  return depth;
}

/**
 * @param {SyntaxTree} tree
 * @param {SyntaxNode} node
 * @param {Element} existing
 * @returns {boolean}
 */
export function listShapeUnchanged(tree, node, existing) {
  const parentList = existing.parentElement;
  if (!parentList || !isListElement(parentList)) return false;
  const ordered = !!node.attributes.ordered;
  if (parentList.tagName !== (ordered ? `OL` : `UL`)) return false;
  const siblings = node.parent ? node.parent.children : tree.children;
  return computeListDepth(siblings, node) === domListDepth(existing);
}

/**
 * Re-renders the stretches of sibling nodes that contain the given
 * nodes, widened to whole runs of list items on both sides.
 *
 * @param {import('./index.js').WritingRenderer} renderer
 * @param {HTMLElement} container
 * @param {SyntaxTree} tree
 * @param {Set<string>} nodeIds
 * @param {string | undefined} currentNodeId
 */
export function rebuildListRegions(renderer, container, tree, nodeIds, currentNodeId) {
  /** @type {Map<SyntaxNode | undefined, SyntaxNode[]>} touched nodes per parent */
  const groups = new Map();
  for (const id of nodeIds) {
    const node = tree.findNodeById(id);
    if (!node) continue;
    const group = groups.get(node.parent) ?? [];
    group.push(node);
    groups.set(node.parent, group);
  }

  for (const [parent, nodes] of groups) {
    const siblings = parent ? parent.children : tree.children;
    let lo = siblings.length;
    let hi = -1;
    for (const node of nodes) {
      const idx = siblings.indexOf(node);
      if (idx < lo) lo = idx;
      if (idx > hi) hi = idx;
    }
    while (lo > 0 && siblings[lo - 1].type === `list-item`) lo--;
    while (hi < siblings.length - 1 && siblings[hi + 1].type === `list-item`) hi++;

    /** @type {HTMLElement | undefined} */
    let blockParent;
    for (let i = lo; i <= hi && !blockParent; i++) {
      const el = renderer.elementOf(container, siblings[i].id);
      if (el) blockParent = renderer.blockParentOf(el);
    }
    if (!blockParent && lo > 0) {
      const prevEl = renderer.elementOf(container, siblings[lo - 1].id);
      if (prevEl) blockParent = renderer.blockParentOf(prevEl);
    }
    if (!blockParent) {
      if (parent?.isContainer()) {
        renderer.replaceNodeElement(container, tree, parent.id, parent.id === currentNodeId);
        continue;
      }
      blockParent = container;
    }

    for (let i = lo; i <= hi; i++) {
      const el = renderer.elementOf(container, siblings[i].id);
      if (el?.isConnected) renderer.topLevelBlockOf(el, blockParent).remove();
    }

    const fresh = renderer.renderBlockSequence(siblings.slice(lo, hi + 1), currentNodeId);
    const prevEl = lo > 0 ? renderer.elementOf(container, siblings[lo - 1].id) : undefined;
    if (prevEl) {
      renderer.topLevelBlockOf(prevEl, blockParent).after(...fresh);
    } else {
      blockParent.prepend(...fresh);
    }
  }
}

/**
 * Renders a list item node.
 * @param {import('./index.js').WritingRenderer} renderer
 * @param {SyntaxNode} node
 * @param {HTMLElement} element
 * @param {boolean} isFocused
 * @returns {HTMLElement}
 */
export function renderListItem(renderer, node, element, isFocused) {
  const editor = renderer.editor;
  const attrs = /** @type {NodeAttributes} */ (node.attributes);
  const isChecklist = typeof attrs.checked === `boolean`;

  /** @type {HTMLInputElement | undefined} */
  let checkbox;

  if (isChecklist) {
    // Checklist: no bullet/number, show a checkbox
    element.classList.add(`md-checklist-item`);

    checkbox = document.createElement(`input`);
    checkbox.type = `checkbox`;
    if (attrs.checked) {
      checkbox.setAttribute(`checked`, `checked`);
    }

    // mousedown guard: prevent caret movement
    checkbox.addEventListener(`mousedown`, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    checkbox.addEventListener(`click`, (e) => {
      e.preventDefault();
      e.stopPropagation();
      const before = editor.getMarkdown();
      node.attributes.checked = !node.attributes.checked;
      editor.undoManager.recordChange({
        type: `checklistToggle`,
        before,
        after: editor.getMarkdown(),
      });
      // A prevented click puts the checkbox's state back once the click
      // is done, so the toggled state is rendered after that.
      setTimeout(() => editor.renderNodesAndPlaceCursor({ updated: [node.id] }));
      editor.setUnsavedChanges(true);
    });

    // Append checkbox AFTER the content so the browser doesn't
    // create a caret position before it. Absolute positioning
    // keeps it visually to the left.
  }

  renderInlineContent(editor, node, element);

  // Append checkbox inside a non-editable wrapper so the browser
  // never creates caret positions around it.
  if (checkbox) {
    const wrapper = document.createElement(`span`);
    wrapper.contentEditable = `false`;
    wrapper.appendChild(checkbox);
    element.appendChild(wrapper);
  }

  return element;
}
