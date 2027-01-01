/**
 * @fileoverview Non-editing event handlers: click, mousedown, focus, blur,
 * selectionchange, drag-and-drop.
 */

/// <reference path="../../../../types.d.ts" />

import { SyntaxNode } from '../../../../parser/syntax-node.js';
import { CodeLanguageModal } from '../content-types/code-block/code-language/code-language-modal.js';
import { EventHandlerData } from '../types.js';
import { holdsExactly } from './keyboard-handler.js';

const { pageToBackendBridge } = window;

/**
 * The blocks drawn as math, as a mermaid diagram or as a table of contents,
 * which hold no caret.
 */
const DRAWN_BLOCKS = `.md-math-block:not([data-has-focus]), [data-node-id]:has(> .md-mermaid), .md-toc:not([data-has-focus])`;

/**
 * The most moves `moveCaretOnToBlock` makes for one arrow key press.
 * An arrow key can leave the caret in a details block but in neither its
 * summary nor its content, and each move takes the caret one more line or
 * character the way the key went. It can take more than one move to reach
 * a block of text, and the limit stops the moves where there is no block
 * to reach that way.
 */
const MAX_CARET_MOVES_TO_BLOCK = 3;

/**
 * Whether `later` comes after `earlier` in the document, outside it.
 * @param {Node} earlier
 * @param {Node} later
 * @returns {boolean}
 */
function comesAfter(earlier, later) {
  const position = earlier.compareDocumentPosition(later);
  return (
    (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
    (position & Node.DOCUMENT_POSITION_CONTAINED_BY) === 0
  );
}

/**
 * Handles non-editing DOM events for the editor.
 */
export class EventHandler extends EventHandlerData {
  /** @type {boolean} */
  blurredByModal = false;
  /** @type {boolean} */
  blurredByEditor = false;
  /** @type {boolean} */
  blurPending = false;

  /**
   * @param {Editor} editor
   */
  constructor(editor) {
    super();
    this.editor = editor;
  }

  /**
   * Records that the primary pointer is down.  While it is down, focus
   * and cursor changes update state only.
   * @param {PointerEvent} event
   */
  handlePointerDown(event) {
    if (event.button === 0) this.pointerIsDown = true;
  }

  /**
   * Presents the active block once the pointer is released, after the
   * click belonging to this release has been dispatched, unless a plain
   * arrow key has been pressed since: its selectionchange presents the
   * active block, with the tree cursor where the key moved the caret.
   */
  handlePointerUp() {
    if (!this.pointerIsDown) return;
    this.pointerIsDown = false;
    setTimeout(() => {
      if (!this.editor.arrowMove) this.updateActiveBlock();
    });
  }

  /**
   * Re-renders the blocks whose focused presentation no longer matches
   * the editor's focus and tree cursor.  Does nothing while the pointer
   * is down or while the selection is not collapsed.  A table of contents
   * block is as high as its list while the cursor is not on it and one or
   * two lines while it is, so when the cursor moved on to one or off one,
   * the view is scrolled as little as it takes to show the caret.
   */
  updateActiveBlock() {
    const editor = this.editor;
    if (this.pointerIsDown || editor.viewMode !== `writing`) return;

    if (!editor.container.classList.contains(`focused`)) {
      if (!this.blurPending) return;
      this.blurPending = false;
      const blockId = editor.getBlockNodeId();
      if (blockId) {
        editor.renderNodes({ updated: [blockId] });
        this.blurredByEditor = true;
      }
      return;
    }

    if (document.activeElement !== editor.container) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;

    const newNodeId = editor.syntaxTree?.treeCursor?.nodeId;
    const newBlockId = editor.resolveBlockId(newNodeId);
    const oldBlockId = editor.resolveBlockId(editor.lastRenderedNodeId);
    editor.lastRenderedNodeId = newNodeId;
    if (!newBlockId) return;

    const isToc = (/** @type {string | undefined} */ id) =>
      !!id && editor.syntaxTree?.findNodeById(id)?.type === `toc`;

    if (newBlockId !== oldBlockId) {
      this.blurredByEditor = false;
      editor.renderNodesAndPlaceCursor({
        updated: oldBlockId ? [newBlockId, oldBlockId] : [newBlockId],
      });
      if (isToc(newBlockId) || isToc(oldBlockId)) editor.scrollCaretIntoView();
    } else if (this.blurredByEditor) {
      this.blurredByEditor = false;
      editor.renderNodesAndPlaceCursor({ updated: [newBlockId] });
      if (isToc(newBlockId)) editor.scrollCaretIntoView();
    }
  }

  /**
   * Marks an image, video or audio element in an editor that could not
   * load its file with `data-load-failed`, which the stylesheet shows: an
   * image as an "image not found" placeholder, a video or audio element
   * tinted. A `<source>` that could not load marks the element holding it.
   * Listened for on the document while capturing, since load errors do
   * not bubble.
   * @param {Event} event
   */
  handleLoadError(event) {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest(`.editor`)) return;
    const element = target instanceof HTMLSourceElement ? target.parentElement : target;
    if (element instanceof HTMLImageElement || element instanceof HTMLMediaElement) {
      element.dataset.loadFailed = ``;
    }
  }

  /**
   * Takes the `data-load-failed` mark off a video or audio element that loaded
   * a file after all, as one whose first `<source>` failed and a later one
   * loaded.
   * @param {Event} event
   */
  handleMediaLoaded(event) {
    if (event.target instanceof HTMLMediaElement) delete event.target.dataset.loadFailed;
  }

  /**
   * The audio element in the editor whose box holds a mouse event's point.
   * In WebView2 an audio element takes pointer events on its play button
   * only (see the stylesheet), so a click anywhere else on it lands on what
   * is under it.
   * @param {MouseEvent} event
   * @returns {HTMLAudioElement | undefined}
   */
  audioAt(event) {
    return [...this.editor.container.querySelectorAll(`audio`)].find((audio) => {
      const box = audio.getBoundingClientRect();
      return (
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom
      );
    });
  }

  /**
   * Opens the edit modal of a video or audio element that is clicked,
   * unless the click played or paused one that could load its file.
   * Whether it was paused is noted when the pointer goes down, and
   * compared once the click is handled. A `mousedown` on the element goes
   * no further than the element and is handled here as the editor handles
   * it, so WebKit's controls, which play or pause on a click outside their
   * buttons only after seeing its `mousedown`, leave such a click to the
   * modal.
   * @param {HTMLMediaElement} media
   */
  listenForMediaClicks(media) {
    let pausedAtPointerDown = media.paused;
    media.addEventListener(`pointerdown`, () => {
      pausedAtPointerDown = media.paused;
    });
    media.addEventListener(
      `mousedown`,
      (event) => {
        event.stopPropagation();
        this.handleMouseDown(event);
      },
      true,
    );
    media.addEventListener(`click`, () => {
      setTimeout(() => {
        if (this.editor.viewMode !== `writing`) return;
        if (media.paused !== pausedAtPointerDown && !(`loadFailed` in media.dataset)) return;
        const target = this.editor.mediaHelper.targetOfElement(media);
        if (target) this.editor.mediaHelper.openModalFor(target);
      });
    });
  }

  /**
   * Captures the anchor element and language tag (if any) under the
   * pointer at mousedown time.
   * @param {MouseEvent} event
   */
  handleMouseDown(event) {
    if (this.editor.viewMode === `source`) return;

    // Signal that the next selectionchange was caused by an
    // in-editor interaction, so treeRange may be cleared.
    this.editor.editorInteractionPending = true;
    this.editor.arrowMove = undefined;

    this.mouseDownAnchor = this.linkAt(event.target);

    this.mouseDownLanguageTag =
      event.target instanceof HTMLElement && event.target.hasAttribute(`data-lang`)
        ? event.target
        : undefined;
  }

  /**
   * Handles click events: has the backend open what a link links to when
   * it is clicked with Ctrl held, or Cmd on macOS, and otherwise syncs the tree cursor
   * from wherever the user clicked, and opens the image, link or language
   * modal when one of those was clicked, or the audio modal when the click
   * landed on an audio element's box but not on the element.  The active
   * block is re-rendered on pointer up, by updateActiveBlock.
   * @param {MouseEvent} event
   */
  async handleClick(event) {
    const target = /** @type {HTMLElement} */ (event.target);
    if (this.editor.viewMode === `source`) return;

    this.editor.rangeOperations.resetSelectAllLevel();

    // If the click landed on the phantom paragraph (the view-only
    // element after a trailing code block), promote it to a real
    // tree node so the cursor can be placed there.
    this.editor.promotePhantomParagraph();

    // In writing view, clicking an image opens the edit modal directly.
    // Check this before any cursor syncing — void elements like <img>
    // don't hold text selections, so syncCursorFromDOM would resolve
    // to a neighbouring node instead.
    const audio =
      this.editor.viewMode === `writing` && !(target instanceof HTMLAudioElement)
        ? this.audioAt(event)
        : undefined;
    const audioTarget = audio ? this.editor.mediaHelper.targetOfElement(audio) : undefined;
    if (audioTarget) {
      event.preventDefault();
      this.editor.mediaHelper.openModalFor(audioTarget);
      return;
    }
    if (this.editor.viewMode === `writing` && target.tagName === `IMG`) {
      const nodeId = target.dataset.nodeId;
      const node = nodeId ? (this.editor.syntaxTree?.findNodeById(nodeId) ?? undefined) : undefined;
      if (node && this.editor.imageHelper.isImageNode(node)) {
        event.preventDefault();
        this.editor.imageHelper.openImageModalForNode(node);
        return;
      }
    }

    // Clicking a math block's rendered math, a mermaid block's diagram or a
    // table of contents block's list puts the cursor at the start of its
    // block. Ctrl-clicking a link of that list, or Cmd-clicking it on
    // macOS, shows the heading it links to instead.
    const drawn = this.editor.viewMode === `writing` ? target.closest?.(DRAWN_BLOCKS) : null;
    if (drawn instanceof HTMLElement && drawn.dataset.nodeId && this.editor.syntaxTree) {
      const tocLink = target.closest?.(`.md-toc a`);
      if (tocLink) {
        event.preventDefault();
        this.mouseDownAnchor = undefined;
        if (holdsExactly(event, { ctrl: true })) {
          this.followFragment(tocLink.getAttribute(`href`) ?? ``);
          return;
        }
      }
      this.editor.syntaxTree.treeCursor = { nodeId: drawn.dataset.nodeId, offset: 0 };
      this.editor.treeRange = undefined;
      window.getSelection()?.collapse(drawn, 0);
      return;
    }

    // In writing view, clicking a language tag span opens the language
    // editing modal so the user can set or change the code fence language.
    // This check must happen *before* syncCursorFromDOM — the tag span
    // is not a text node, so syncing would fall through to the
    // data-node-id fallback and overwrite treeCursor.offset with 0,
    // losing the user's cursor position inside the code content.
    // Falls back to the reference captured in handleMouseDown.
    if (this.editor.viewMode === `writing`) {
      const langTag =
        (event.target instanceof HTMLElement &&
          event.target.hasAttribute(`data-lang`) &&
          event.target) ||
        this.mouseDownLanguageTag;
      this.mouseDownLanguageTag = undefined;
      if (langTag) {
        event.preventDefault();
        // Resolve the code-block node from the tag's ancestor
        // (we haven't synced the cursor yet, so getCurrentBlockNode
        // would return the previously focused node).
        const codeBlockEl = /** @type {HTMLElement | undefined} */ (
          langTag.closest?.(`.md-code-block`) ?? undefined
        );
        const nodeId = codeBlockEl?.dataset?.nodeId;
        const node = nodeId
          ? (this.editor.syntaxTree?.findNodeById(nodeId) ?? undefined)
          : undefined;
        if (node?.type === `code-block`) {
          this.openCodeLanguageModal(node);
        }
        return;
      }
    }

    const prevCursor = this.editor.syntaxTree?.treeCursor;
    this.editor.syncCursorFromDOM();

    // Clicking on replaced/void elements like <img> or <hr> doesn't
    // create a text selection, so syncCursorFromDOM won't update the
    // cursor.  Fall back to walking up from the click target to find
    // the nearest element with a data-node-id attribute.
    // We compare by reference: syncCursorFromDOM always assigns a new
    // object, so if the reference is unchanged the sync was a no-op.
    if (this.editor.syntaxTree?.treeCursor === prevCursor && event.target instanceof HTMLElement) {
      let el = /** @type {HTMLElement | undefined} */ (event.target);
      while (el && el !== this.editor.container) {
        if (el.dataset?.nodeId) {
          if (this.editor.syntaxTree)
            this.editor.syntaxTree.treeCursor = {
              nodeId: el.dataset.nodeId,
              offset: 0,
            };
          break;
        }
        el = el.parentElement ?? undefined;
      }
    }

    this.editor.selectionManager.updateFromDOM();

    // In writing view, Ctrl-clicking a link, or Cmd-clicking it on macOS,
    // opens what it links to, and clicking it opens the edit modal so the
    // user can change the text or URL.
    // Falls back to the reference captured in handleMouseDown.
    if (this.editor.viewMode === `writing`) {
      if (target.closest?.(`.md-heading-link`)) event.preventDefault();
      const anchor = this.linkAt(target) ?? this.mouseDownAnchor;
      this.mouseDownAnchor = undefined;
      if (anchor) {
        event.preventDefault();
        const node = this.editor.getCurrentBlockNode();
        const link = this.editor.syntaxTree?.findNodeById(anchor.dataset.nodeId ?? ``);
        if (holdsExactly(event, { ctrl: true })) {
          const href = link?.attributes.href ?? ``;

          // A link to a fragment shows what has that id in the document.
          const fragment = [href, link?.attributes.attrs?.href].find((to) => to?.startsWith(`#`));
          if (fragment) return this.followFragment(fragment);

          // Absolute links are bad writing. Ignore them.
          if (href.startsWith(`/`) || href.startsWith(`\\`) || href[1] === `:`) return;

          // URLs get opened in a browser
          if (href.startsWith(`http://`) || href.startsWith(`https://`)) {
            return pageToBackendBridge.openUrl(href);
          }

          // relative markdown links open as new tabs, if not already open,
          // which the backend does
          if (href.endsWith(`.md`) || href.endsWith(`.markdown`)) {
            const documentPath = this.editor.currentFilePath;
            if (!documentPath) return;
            await pageToBackendBridge.loadRelativeDocument(documentPath, href);
          }
        } else if (node) {
          this.editor.linkHelper.openLinkModalForNode(node, anchor);
        }
        return;
      }
    }
  }

  /**
   * The link a pointer event landed on that is a link to edit or follow:
   * an anchor, other than the one a heading holds its content in.
   * @param {EventTarget | null} target
   * @returns {HTMLAnchorElement | undefined}
   */
  linkAt(target) {
    const isLink =
      target instanceof HTMLAnchorElement && !target.classList.contains(`md-heading-link`);
    return isLink ? target : undefined;
  }

  /**
   * Shows what a link to a fragment links to: the element in the document
   * whose id the fragment is, as written or with its percent-encoding
   * decoded. For a heading, an `editor:showHeading` event from the editor's
   * container carries its node id, which puts the cursor in it and scrolls
   * it to the top of the view; any other element is scrolled into view.
   * Does nothing when no element in the document has that id.
   * @param {string} href - The link's `href`: `#` and an id.
   */
  followFragment(href) {
    const { container, syntaxTree } = this.editor;
    const written = href.slice(1);
    let decoded = written;
    try {
      decoded = decodeURIComponent(written);
    } catch {
      decoded = written;
    }
    const target = [written, decoded]
      .filter((id) => id)
      .map((id) => container.querySelector(`#${CSS.escape(id)}`))
      .find((element) => element);
    if (!target) return;

    const nodeId = /** @type {HTMLElement} */ (target).dataset?.nodeId ?? ``;
    if (/^heading[1-6]$/.test(syntaxTree?.findNodeById(nodeId)?.type ?? ``)) {
      container.dispatchEvent(
        new CustomEvent(`editor:showHeading`, { bubbles: true, detail: { nodeId } }),
      );
      return;
    }
    target.scrollIntoView({ block: `start` });
  }

  /**
   * Takes the whitespace that a double-click selects after a word off the
   * selection, in either view, so that the selection is the word alone.
   */
  handleDoubleClick() {
    if (this.editor.viewMode === `source`) {
      const textarea = this.editor.sourceRendererV2.textarea;
      if (!textarea) return;
      const { selectionStart, selectionEnd, value } = textarea;
      const selected = value.slice(selectionStart, selectionEnd);
      const trailing = selected.length - selected.trimEnd().length;
      if (trailing > 0 && trailing < selected.length) {
        textarea.setSelectionRange(selectionStart, selectionEnd - trailing);
      }
      return;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const selected = selection.toString();
    const trailing = selected.length - selected.trimEnd().length;
    if (trailing === 0 || trailing === selected.length) return;
    for (let i = 0; i < trailing; i++) {
      selection.modify(`extend`, `backward`, `character`);
    }
  }

  /**
   * Handles dragover events — allows image files to be dropped.
   * @param {DragEvent} event
   */
  handleDragOver(event) {
    if (!event.dataTransfer) return;

    // Check whether the drag payload contains files
    if (event.dataTransfer.types.includes(`Files`)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = `copy`;
    }
  }

  /**
   * Image file extensions accepted for drag-and-drop.
   * @type {Set<string>}
   */
  static IMAGE_EXTENSIONS = new Set([
    `.png`,
    `.jpg`,
    `.jpeg`,
    `.gif`,
    `.bmp`,
    `.webp`,
    `.svg`,
    `.ico`,
    `.avif`,
  ]);

  /**
   * Handles drop events — loads dropped markdown files or inserts
   * dropped images.
   *
   * If the drop contains any `.md` or `.markdown` files, every
   * markdown file in the drop is opened as a document (each in its
   * own tab) and all other files are ignored. Otherwise, image files
   * are inserted into the current document.
   *
   * @param {DragEvent} event
   */
  async handleDrop(event) {
    if (this.editor.viewMode === `source`) return;

    if (!event.dataTransfer?.files?.length || !this.editor.syntaxTree) return;

    const files = [...event.dataTransfer.files];
    const markdownFiles = files.filter((f) => {
      const ext = f.name.includes(`.`) ? `.${f.name.split(`.`).pop()?.toLowerCase()}` : ``;
      return ext === `.md` || ext === `.markdown`;
    });

    if (markdownFiles.length) {
      event.preventDefault();
      for (const file of markdownFiles) {
        const filePath = pageToBackendBridge.getPathForFile(file) ?? file.name;
        await pageToBackendBridge.loadFilePath(filePath);
      }
      return;
    }

    const imageFiles = files.filter((f) => {
      const ext = f.name.includes(`.`) ? `.${f.name.split(`.`).pop()?.toLowerCase()}` : ``;
      return EventHandler.IMAGE_EXTENSIONS.has(ext);
    });

    if (imageFiles.length === 0) return;

    // We're handling this — prevent the browser from doing anything else.
    event.preventDefault();

    const before = this.editor.syntaxTree.toMarkdown();

    for (const file of imageFiles) {
      // The bridge knows the real filesystem path of a dropped file.
      const filePath = pageToBackendBridge.getPathForFile(file) ?? file.name;

      await this.insertDroppedImage(filePath, file.name);
    }

    this.editor.recordAndRender(before);
  }

  /**
   * Inserts a dropped image into the syntax tree at the current cursor
   * position, ensuring the cursor is on an empty paragraph first and that
   * an empty paragraph follows the image node.
   *
   * @param {string} filePath - Absolute path to the image file
   * @param {string} fileName - The file name (used as fallback alt text)
   */
  async insertDroppedImage(filePath, fileName) {
    if (!this.editor.syntaxTree) return;

    const currentNode = this.editor.getCurrentBlockNode();
    const alt = fileName.replace(/\.[^.]+$/, ``);

    // Use a relative path when the setting is enabled
    const src = this.editor.ensureLocalPaths
      ? await this.editor.imageHelper.toRelativeImagePath(filePath)
      : filePath;

    const imageNode = new SyntaxNode(`paragraph`, SyntaxNode.imageMarkup({ alt, src }));

    if (!currentNode) {
      // No cursor node — append to the tree
      this.editor.syntaxTree.appendChild(imageNode);
    } else if (currentNode.type === `paragraph` && currentNode.content === ``) {
      // Cursor is already on an empty paragraph — replace it
      const siblings = this.editor.getSiblings(currentNode);
      const idx = siblings.indexOf(currentNode);
      siblings.splice(idx, 1, imageNode);
      imageNode.parent = currentNode.parent;
      currentNode.parent = undefined;
    } else {
      // Cursor is on a non-empty element — insert image after it
      const siblings = this.editor.getSiblings(currentNode);
      const idx = siblings.indexOf(currentNode);
      siblings.splice(idx + 1, 0, imageNode);
      imageNode.parent = currentNode.parent;
    }

    // Ensure an empty paragraph follows the image for continued editing
    const imgSiblings = this.editor.getSiblings(imageNode);
    const imgIdx = imgSiblings.indexOf(imageNode);
    const nextNode = imgSiblings[imgIdx + 1];
    if (!nextNode || !(nextNode.type === `paragraph` && nextNode.content === ``)) {
      const trailingParagraph = new SyntaxNode(`paragraph`, ``);
      imgSiblings.splice(imgIdx + 1, 0, trailingParagraph);
      trailingParagraph.parent = imageNode.parent;
    }

    // Place the cursor on the trailing empty paragraph
    const afterNode = imgSiblings[imgIdx + 1];
    this.editor.syntaxTree.treeCursor = { nodeId: afterNode.id, offset: 0 };
  }

  /** Handles focus events. */
  handleFocus() {
    this.editor.container.classList.add(`focused`);

    // When returning from a modal dialog (link/image/table), the
    // tree cursor was intentionally preserved (see handleBlur).
    // Restore the browser caret so the user sees their cursor again.
    // Suppress selectionchange during placement — the DOM→tree
    // round-trip in syncCursorFromDOM is lossy and would overwrite
    // the preserved offset with a slightly different value.
    if (this.blurredByModal) {
      this.blurredByModal = false;
      if (this.editor.syntaxTree?.treeCursor) {
        this.editor.isRendering = true;
        this.editor.placeCursor();
        this.editor.isRendering = false;
      }
    }
  }

  /** Handles blur events — clears the active node highlight.
   *  @param {FocusEvent} event
   */
  handleBlur(event) {
    const related = /** @type {HTMLElement | undefined} */ (event.relatedTarget ?? undefined);
    // When focus moves to a modal dialog (link / image / table edit),
    // preserve the tree cursor and the focused-node rendering so they
    // can be seamlessly restored when the modal closes.
    if (related?.closest?.(`dialog`)) {
      this.blurredByModal = true;
      return;
    }

    this.editor.container.classList.remove(`focused`);
    this.blurPending = true;
    this.updateActiveBlock();
  }

  /**
   * When the plain arrow key just pressed left the caret in a details
   * block but in neither its summary nor its content, so that the caret
   * maps to the details block itself, moves the caret on the way the key
   * went: a line for Up and Down, a character for Left and Right. The
   * selection change of that move is then handled as the key's own.
   * @returns {boolean} Whether the caret was moved on.
   */
  moveCaretOnToBlock() {
    const arrow = this.editor.arrowMove;
    const selection = window.getSelection();
    if (!arrow || !selection?.isCollapsed) return false;
    if (arrow.caretMovesToBlock >= MAX_CARET_MOVES_TO_BLOCK) return false;
    const { anchorNode, anchorOffset } = selection;
    if (!anchorNode) return false;
    const element = anchorNode instanceof Element ? anchorNode : anchorNode.parentElement;
    if (!element?.closest(`[data-node-id]`)?.classList.contains(`html-details`)) return false;
    arrow.caretMovesToBlock++;
    selection.modify(
      `move`,
      arrow.forward ? `forward` : `backward`,
      arrow.byLine ? `line` : `character`,
    );
    return selection.anchorNode !== anchorNode || selection.anchorOffset !== anchorOffset;
  }

  /**
   * When the plain arrow key just pressed moved the caret past drawn math
   * or a drawn mermaid diagram, which hold no caret, puts the tree cursor
   * in the nearest such block instead, as a click on it does: at the
   * block's start when the key moved forward, and at its end when it moved
   * backward.
   * @returns {boolean} Whether the tree cursor was put in a drawn block.
   */
  enterSkippedDrawnBlock() {
    const arrow = this.editor.arrowMove;
    this.editor.arrowMove = undefined;
    const container = this.editor.container;
    const caret = window.getSelection()?.anchorNode;
    if (!arrow?.blockId || !caret || !this.editor.syntaxTree) return false;
    const from = container.querySelector(`[data-node-id="${CSS.escape(arrow.blockId)}"]`);
    if (!from) return false;
    const passed = [...container.querySelectorAll(DRAWN_BLOCKS)].filter((block) =>
      arrow.forward
        ? comesAfter(from, block) && comesAfter(block, caret)
        : comesAfter(block, from) && comesAfter(caret, block),
    );
    const block = /** @type {HTMLElement | undefined} */ (
      arrow.forward ? passed[0] : passed[passed.length - 1]
    );
    const node = block?.dataset.nodeId
      ? this.editor.syntaxTree.findNodeById(block.dataset.nodeId)
      : null;
    if (!node) return false;
    this.editor.syntaxTree.treeCursor = {
      nodeId: node.id,
      offset: arrow.forward ? 0 : node.content.length,
    };
    this.editor.treeRange = undefined;
    return true;
  }

  /** Handles selection change events. */
  async handleSelectionChange() {
    if (this.editor.viewMode === `source`) return;
    if (this.editor.isRendering) return;
    if (document.activeElement === this.editor.container) {
      if (this.moveCaretOnToBlock()) return;
      if (this.enterSkippedDrawnBlock()) {
        this.editor.editorInteractionPending = false;
        this.updateActiveBlock();
        return;
      }

      // If the selection is inside the phantom paragraph (no tree
      // node), skip all cursor syncing — handleClick will promote
      // it when the click event arrives.
      const phantom = this.editor.container.querySelector(`[data-is-phantom]`);
      if (phantom) {
        const sel = window.getSelection();
        if (sel?.anchorNode) {
          let n = /** @type {Node | undefined} */ (sel.anchorNode);
          while (n) {
            if (n === phantom) return;
            n = n.parentNode ?? undefined;
          }
        }
      }

      // Only allow treeRange to be cleared when the selection
      // change was caused by a direct in-editor interaction
      // (mousedown or keydown on the editor container).  External
      // events — toolbar clicks, ToC navigation, menu actions —
      // must never invalidate the tree's selection.
      const fromEditor = this.editor.editorInteractionPending;
      this.editor.editorInteractionPending = false;

      this.editor.syncCursorFromDOM({ preserveRange: !fromEditor });
      this.editor.selectionManager.updateFromDOM();
      this.updateActiveBlock();
    }
  }

  /**
   * Opens the code-language modal for a code-block node and applies
   * the result when the user submits.
   *
   * @param {SyntaxNode} node
   */
  async openCodeLanguageModal(node) {
    if (!this.codeLanguageModal) {
      this.codeLanguageModal = new CodeLanguageModal();
    }

    const attrs = /** @type {NodeAttributes} */ (node.attributes);
    const currentLanguage = attrs.language || ``;

    // Save both the cursor and any active selection *before* the
    // dialog opens.  The dialog steals focus, which eventually
    // triggers a selectionchange whose syncCursorFromDOM round-trip
    // is lossy for code blocks.  We need the pre-dialog state so
    // we can restore it afterward.
    const savedCursor = this.editor.syntaxTree?.treeCursor
      ? { ...this.editor.syntaxTree.treeCursor }
      : undefined;
    const savedRange = this.editor.treeRange ? { ...this.editor.treeRange } : undefined;

    const result = await this.codeLanguageModal.open({
      language: currentLanguage,
    });
    if (!result) {
      // Restore cursor/selection even on cancel — focus
      // restoration may have fired a selectionchange that
      // corrupted the state.
      if (savedCursor && this.editor.syntaxTree) {
        this.editor.syntaxTree.treeCursor = savedCursor;
      }
      this.editor.treeRange = savedRange ?? undefined;
      return;
    }

    if (!this.editor.syntaxTree) return;
    const before = this.editor.syntaxTree.toMarkdown();

    attrs.language = result.language || ``;
    this.editor.recordAndRender(before, { updated: [node.id] });

    // Restore cursor + selection and suppress the pending async
    // selectionchange that placeCursor() will have queued.
    if (savedCursor) {
      this.editor.syntaxTree.treeCursor = savedCursor;
    }
    this.editor.treeRange = savedRange ?? undefined;

    // Rebuild the DOM selection from the restored tree state.
    this.editor.isRendering = true;
    if (savedRange) {
      this.editor.placeSelection();
    } else if (savedCursor) {
      this.editor.placeCursor();
    }
    queueMicrotask(() => {
      this.editor.isRendering = false;
    });
  }
}
