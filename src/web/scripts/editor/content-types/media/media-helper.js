/**
 * @fileoverview Video and audio elements in the document: finding the
 * markup of one that was clicked or that the cursor is on, reading its
 * source, class and style, rewriting those in its markup while keeping the
 * rest as written, deleting one, and inserting a new one.
 */

/// <reference path="../../../../../types.d.ts" />

import { tokenizeInline } from '../../../../../parser/inline-tokenizer.js';
import { SyntaxNode } from '../../../../../parser/syntax-node.js';
import { MediaModal } from './media-modal.js';

/**
 * @typedef {'video' | 'audio'} MediaKind
 * @typedef {{ kind: MediaKind, markup: string, write: (markup: string) => Promise<void>, remove: () => void }} MediaTarget
 */

/** @type {string[]} */
const KINDS = [`video`, `audio`];

/**
 * The tag name, attributes and inner tokens of an element's markup, as
 * written.
 * @param {string} markup
 */
function tagParts(markup) {
  const tokens = tokenizeInline(markup);
  return { tag: tokens[0]?.tag ?? ``, attrs: tokens[0]?.attrs ?? {}, inner: tokens.slice(1, -1) };
}

/**
 * The source, class and style of a video or audio element's markup. The
 * source is its `src`, or the `src` of its first `<source>` when it has
 * none.
 * @param {string} markup
 * @returns {Partial<ImageData>}
 */
export function mediaData(markup) {
  const { attrs, inner } = tagParts(markup);
  const source = inner.find((token) => token.tag === `source`);
  return {
    src: attrs.src ?? source?.attrs?.src ?? ``,
    className: attrs.class ?? ``,
    style: attrs.style ?? ``,
  };
}

/**
 * An element's markup with the source, class and style that `data` gives.
 * The source goes in its `src`, or in its first `<source>` when it was
 * written with one and without a `src`. Every other attribute and child
 * stays as written, and an empty class or style is left out.
 * @param {string} markup
 * @param {Partial<ImageData>} data
 * @returns {string}
 */
export function mediaMarkup(markup, data) {
  const { tag, attrs, inner } = tagParts(markup);
  const src = data.src ?? ``;
  const source = `src` in attrs ? undefined : inner.find((token) => token.tag === `source`);
  /** @type {Record<string, string>} */
  const opening = { ...attrs };
  if (!source) opening.src = src;
  if (data.className) opening.class = data.className;
  else delete opening.class;
  if (data.style) opening.style = data.style;
  else delete opening.style;
  const content = inner
    .map((token) => {
      if (token !== source) return token.raw;
      const written = SyntaxNode.attributeText(Object.entries({ ...token.attrs, src }));
      return `<source ${written}${token.raw.endsWith(`/>`) ? ` />` : `>`}`;
    })
    .join(``);
  const written = Object.entries(opening);
  const attributes = written.length > 0 ? ` ${SyntaxNode.attributeText(written)}` : ``;
  return `<${tag}${attributes}>${content}</${tag}>`;
}

/**
 * Where each video or audio element written in a block's inline content
 * starts and ends, in order.
 * @param {string} content
 * @returns {{ kind: MediaKind, start: number, end: number }[]}
 */
function inlineSpans(content) {
  const tokens = tokenizeInline(content);
  /** @type {number[]} */
  const starts = [];
  let position = 0;
  for (const token of tokens) {
    starts.push(position);
    position += token.raw.length;
  }
  /** @type {{ kind: MediaKind, start: number, end: number }[]} */
  const spans = [];
  tokens.forEach((token, i) => {
    if (token.type !== `html-open` || !KINDS.includes(token.tag ?? ``)) return;
    const close = tokens.findIndex(
      (other, j) => j > i && other.type === `html-close` && other.tag === token.tag,
    );
    if (close === -1) return;
    spans.push({
      kind: /** @type {MediaKind} */ (token.tag),
      start: starts[i],
      end: starts[close] + tokens[close].raw.length,
    });
  });
  return spans;
}

/**
 * Inserts video and audio elements, and edits the ones in the document
 * through the video and audio modals.
 */
export class MediaHelper {
  /** @param {Editor} editor */
  constructor(editor) {
    this.editor = editor;
    /** @type {Partial<Record<MediaKind, MediaModal>>} */
    this.modals = {};
  }

  /**
   * The modal of a kind, made the first time it is asked for.
   * @param {MediaKind} kind
   */
  getModal(kind) {
    const modal = this.modals[kind] ?? new MediaModal(kind);
    this.modals[kind] = modal;
    return modal;
  }

  /**
   * A video or audio element written as an HTML block. Its markup is
   * rewritten by putting the blocks the new markup parses to in the
   * block's place, and it is removed by taking the block out.
   * @param {SyntaxNode} node
   * @returns {MediaTarget}
   */
  blockTarget(node) {
    return {
      kind: /** @type {MediaKind} */ (node.attributes.tagName),
      markup: node.toMarkdown(),
      write: async (markup) => {
        const tree = this.editor.syntaxTree;
        if (!tree) return;
        const before = tree.toMarkdown();
        const blocks = await this.editor.parseMultiLine(markup);
        this.editor.replaceBlock(node, blocks);
        tree.treeCursor = { nodeId: blocks[0].firstLeaf().id, offset: 0 };
        this.editor.recordAndRender(before, {
          added: blocks.map((block) => block.id),
          removed: [node.id],
        });
      },
      remove: () => {
        const tree = this.editor.syntaxTree;
        if (tree) this.editor.imageHelper.removeBlock(node, tree.toMarkdown());
      },
    };
  }

  /**
   * A video or audio element written in a block's inline content. Its
   * markup is rewritten in place in that content, and removed from it.
   * @param {SyntaxNode} block
   * @param {{ kind: MediaKind, start: number, end: number }} span
   * @returns {MediaTarget}
   */
  inlineTarget(block, span) {
    return {
      kind: span.kind,
      markup: block.content.slice(span.start, span.end),
      write: async (markup) => {
        const tree = this.editor.syntaxTree;
        if (!tree) return;
        const before = tree.toMarkdown();
        block.content = block.content.slice(0, span.start) + markup + block.content.slice(span.end);
        tree.treeCursor = { nodeId: block.id, offset: span.start + markup.length };
        this.editor.recordAndRender(before, { updated: [block.id] });
      },
      remove: () => this.editor.imageHelper.removeMarkup(block, span.start, span.end),
    };
  }

  /**
   * The markup of a rendered video or audio element: its HTML block, or
   * its place in the inline content of the block holding it, found by its
   * position among that block's rendered video and audio elements.
   * @param {HTMLMediaElement} element
   * @returns {MediaTarget | undefined}
   */
  targetOfElement(element) {
    const tree = this.editor.syntaxTree;
    if (!tree) return undefined;
    const blockId = element.dataset.htmlBlockId;
    const html = blockId ? tree.findNodeById(blockId) : undefined;
    if (html && html.attributes.tagName === element.localName) return this.blockTarget(html);
    const owner = element.parentElement?.closest(`[data-node-id]`);
    const ownerId = owner instanceof HTMLElement ? owner.dataset.nodeId : undefined;
    const ownerNode = ownerId ? tree.findNodeById(ownerId) : undefined;
    if (!ownerNode) return undefined;
    const block = ownerNode.getBlockParent();
    const blockElement = element.closest(`[data-node-id="${block.id}"]`);
    if (!blockElement) return undefined;
    const index = [...blockElement.querySelectorAll(`video, audio`)].indexOf(element);
    const span = inlineSpans(block.content)[index];
    return span ? this.inlineTarget(block, span) : undefined;
  }

  /**
   * The video or audio element of a kind that the cursor is on: the HTML
   * block the cursor is in, or one in the cursor's block whose markup the
   * cursor is in or at either end of.
   * @param {MediaKind} kind
   * @returns {MediaTarget | undefined}
   */
  targetAtCursor(kind) {
    const block = this.editor.getCurrentBlockNode();
    const offset = this.editor.syntaxTree?.treeCursor?.offset;
    if (!block || offset === undefined) return undefined;
    const html = block.parent;
    if (
      block.attributes.bareText &&
      html?.type === `html-block` &&
      html.attributes.tagName === kind
    ) {
      return this.blockTarget(html);
    }
    if (!this.editor.cursorManager.hasInlineFormatting(block.type)) return undefined;
    const span = inlineSpans(block.content).find(
      (candidate) =>
        candidate.kind === kind && candidate.start <= offset && offset <= candidate.end,
    );
    return span ? this.inlineTarget(block, span) : undefined;
  }

  /**
   * Updates the element of a kind that the cursor is on, or inserts a new
   * one as a block of its own: after the cursor's block, or in its place
   * when it is an empty paragraph.
   * @param {MediaKind} kind
   * @param {Partial<ImageData>} data
   */
  async insertOrUpdateMedia(kind, data) {
    const target = this.targetAtCursor(kind);
    if (target) {
      await target.write(mediaMarkup(target.markup, data));
      return;
    }
    const tree = this.editor.syntaxTree;
    if (!tree) return;
    const before = tree.toMarkdown();
    const blocks = await this.editor.parseMultiLine(mediaMarkup(`<${kind}></${kind}>`, data));
    const renderHints = this.editor.insertBlocks(blocks);
    tree.treeCursor = { nodeId: blocks[0].firstLeaf().id, offset: 0 };
    this.editor.recordAndRender(before, renderHints);
  }

  /**
   * Removes an element from the document and moves its file to the
   * recycle bin.
   * @param {MediaTarget} target
   */
  async deleteMedia(target) {
    target.remove();
    await this.editor.imageHelper.trashFile(mediaData(target.markup).src ?? ``);
  }

  /**
   * Opens the modal of an element's kind on its source, class and style,
   * and rewrites its markup with what the modal gives back, after renaming
   * the file and making its path relative as for an image, or deletes it.
   * @param {MediaTarget} target
   */
  async openModalFor(target) {
    const result = await this.getModal(target.kind).open(mediaData(target.markup));
    if (!result) return;
    if (result.delete) {
      await this.deleteMedia(target);
      return;
    }
    const src = await this.editor.imageHelper.sourceAfterModal(result);
    await target.write(mediaMarkup(target.markup, { ...result, src }));
  }
}
