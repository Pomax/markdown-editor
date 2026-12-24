/**
 * @fileoverview The modal dialog for inserting or editing an image, a
 * video or an audio element. It takes a path typed or browsed for, a new
 * file name, a class and a style, for an image also alt text and an
 * optional link URL, and previews the file.  Editing an element, it also
 * has a Delete button.
 */

/// <reference path="../../../../../types.d.ts" />

import { BaseModal } from '../../../utility/modal/base-modal.js';

const { pageToBackendBridge } = window;

/** @typedef {'image' | 'video' | 'audio'} MediaKind */

/** @type {Record<MediaKind, string>} */
const NAMES = { image: `Image`, video: `Video`, audio: `Audio` };

/**
 * A modal dialog for inserting or editing one kind of media. Its ids and
 * class names start with the kind, as `video-src` and `video-dialog`.
 * @extends {BaseModal}
 */
export class MediaModal extends BaseModal {
  /** @param {MediaKind} kind */
  constructor(kind) {
    super();
    this.kind = kind;
  }

  get prefix() {
    return this.kind;
  }

  get name() {
    return NAMES[this.kind];
  }

  get ariaLabel() {
    return `Insert ${this.name}`;
  }

  getTemplate() {
    const p = this.prefix;
    const preview =
      this.kind === `image`
        ? `<img id="${p}-preview" class="${p}-preview" alt="">`
        : `<${p} id="${p}-preview" class="${p}-preview" controls></${p}>`;
    const imageFields =
      this.kind === `image`
        ? `
                    <div class="${p}-field">
                        <label for="${p}-alt">Alt text</label>
                        <input type="text" id="${p}-alt" name="${p}Alt" autocomplete="off">
                    </div>
                    <div class="${p}-field">
                        <label for="${p}-href">Link URL <span class="${p}-field-hint">(optional)</span></label>
                        <input type="text" id="${p}-href" name="${p}Href" autocomplete="off">
                    </div>`
        : ``;
    return `
            <form method="dialog" class="${p}-form">
                <header class="${p}-dialog-header">
                    <h2>Insert ${this.name}</h2>
                    <button type="button" class="${p}-dialog-close" aria-label="Close">&times;</button>
                </header>
                <div class="${p}-dialog-body">
                    <div class="${p}-field">
                        <label for="${p}-src">${this.name} location</label>
                        <div class="${p}-src-group">
                            <input type="text" id="${p}-src" name="${p}Src" placeholder="Path or URL" autocomplete="off">
                            <button type="button" class="${p}-browse-btn">Browse…</button>
                        </div>
                    </div>
                    <div class="${p}-field">
                        <label for="${p}-rename">Filename</label>
                        <input type="text" id="${p}-rename" name="${p}Rename" placeholder="Rename the ${p} file" autocomplete="off">
                    </div>${imageFields}
                    <div class="${p}-field">
                        <label for="${p}-class">Class <span class="${p}-field-hint">(optional)</span></label>
                        <input type="text" id="${p}-class" name="${p}Class" autocomplete="off">
                    </div>
                    <div class="${p}-field">
                        <label for="${p}-style">Style <span class="${p}-field-hint">(optional)</span></label>
                        <input type="text" id="${p}-style" name="${p}Style" autocomplete="off">
                    </div>
                    <div class="${p}-preview-container" id="${p}-preview-container">
                        ${preview}
                    </div>
                </div>
                <footer class="${p}-dialog-footer">
                    <button type="button" class="${p}-btn ${p}-btn--delete">Delete</button>
                    <button type="button" class="${p}-btn ${p}-btn--cancel">Cancel</button>
                    <button type="submit" class="${p}-btn ${p}-btn--insert">Insert</button>
                </footer>
            </form>
        `;
  }

  afterBuild() {
    if (!this.dialog) return;

    // Browse button
    const browseBtn = this.dialog.querySelector(`.${this.prefix}-browse-btn`);
    if (browseBtn) {
      browseBtn.addEventListener(`click`, () => this.browse());
    }

    this.dialog
      .querySelector(`.${this.prefix}-btn--delete`)
      ?.addEventListener(`click`, () => this.closeWithResult({ delete: true }));

    // Preview on src change
    const srcInput = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#${this.prefix}-src`)
    );
    if (srcInput) {
      srcInput.addEventListener(`input`, () => {
        this.updatePreview();
        this.updateRename();
      });
    }

    for (const field of [`class`, `style`]) {
      this.getInput(`${this.prefix}-${field}`)?.addEventListener(`input`, () =>
        this.applyClassAndStyle(),
      );
    }
  }

  /**
   * @param {Partial<ImageData>} [existing]
   */
  populateFields(existing) {
    const p = this.prefix;
    const srcInput = this.getInput(`${p}-src`);
    const renameInput = this.getInput(`${p}-rename`);
    const altInput = this.getInput(`${p}-alt`);
    const hrefInput = this.getInput(`${p}-href`);
    const classInput = this.getInput(`${p}-class`);
    const styleInput = this.getInput(`${p}-style`);
    const insertBtn = this.getInsertBtn();
    const deleteBtn = /** @type {HTMLButtonElement | null | undefined} */ (
      this.dialog?.querySelector(`.${p}-btn--delete`)
    );
    const heading = this.getHeading();

    if (existing?.src || existing?.alt || existing?.href) {
      srcInput.value = existing.src ?? ``;
      renameInput.value = this.extractFilename(existing.src ?? ``);
      if (altInput) altInput.value = existing.alt ?? ``;
      if (hrefInput) hrefInput.value = existing.href ?? ``;
      classInput.value = existing.className ?? ``;
      styleInput.value = existing.style ?? ``;
      if (insertBtn) insertBtn.textContent = `Update`;
      if (deleteBtn) deleteBtn.hidden = false;
      if (heading) heading.textContent = `Edit ${this.name}`;
    } else {
      srcInput.value = ``;
      renameInput.value = ``;
      if (altInput) altInput.value = ``;
      if (hrefInput) hrefInput.value = ``;
      classInput.value = ``;
      styleInput.value = ``;
      if (insertBtn) insertBtn.textContent = `Insert`;
      if (deleteBtn) deleteBtn.hidden = true;
      if (heading) heading.textContent = `Insert ${this.name}`;
    }

    this.updatePreview();
    this.applyClassAndStyle();
  }

  /**
   * @returns {HTMLElement}
   */
  getFocusTarget() {
    return this.getInput(`${this.prefix}-src`);
  }

  submit() {
    const p = this.prefix;
    const src = this.getInput(`${p}-src`).value.trim();
    const rename = this.getInput(`${p}-rename`).value.trim();
    const alt = this.getInput(`${p}-alt`)?.value.trim() ?? ``;
    const href = this.getInput(`${p}-href`)?.value.trim() ?? ``;
    const style = this.getInput(`${p}-style`).value.trim();
    const className = this.getInput(`${p}-class`).value.trim();

    if (!src) {
      this.getInput(`${p}-src`).focus();
      return;
    }

    this.closeWithResult({ alt, src, href, style, className, rename });
  }

  /**
   * Opens a file dialog to browse for a file of the modal's kind.
   */
  async browse() {
    if (!pageToBackendBridge) return;

    const result =
      this.kind === `image`
        ? await pageToBackendBridge.browseForImage()
        : await pageToBackendBridge.browseForMedia(this.kind);
    if (result.success && result.filePath) {
      this.getInput(`${this.prefix}-src`).value = result.filePath;
      this.updateRename();
      this.updatePreview();
    }
  }

  /**
   * Updates the preview.
   */
  updatePreview() {
    if (!this.dialog) return;

    const p = this.prefix;
    const src = this.getInput(`${p}-src`).value.trim();
    const previewContainer = this.dialog.querySelector(`#${p}-preview-container`);
    const preview = /** @type {HTMLImageElement | HTMLMediaElement | null} */ (
      this.dialog.querySelector(`#${p}-preview`)
    );

    if (!previewContainer || !preview) return;

    if (src) {
      preview.src = pageToBackendBridge.toDisplayUrl(src) ?? src;
      if (preview instanceof HTMLImageElement) {
        preview.alt = this.getInput(`${p}-alt`).value.trim() || `Preview`;
      }

      preview.onerror = () => {
        previewContainer.classList.remove(`visible`);
      };
      preview.onload = preview.onloadedmetadata = () => {
        previewContainer.classList.add(`visible`);
      };
    } else {
      previewContainer.classList.remove(`visible`);
    }
  }

  /**
   * Gives the preview the class and style typed into the modal, keeping
   * its own preview class.
   */
  applyClassAndStyle() {
    const p = this.prefix;
    const preview = this.dialog?.querySelector(`#${p}-preview`);
    if (!preview) return;
    preview.className = `${p}-preview ${this.getInput(`${p}-class`).value.trim()}`.trim();
    const style = this.getInput(`${p}-style`).value.trim();
    if (style) preview.setAttribute(`style`, style);
    else preview.removeAttribute(`style`);
  }

  /**
   * Updates the rename field with the filename from the current src value.
   */
  updateRename() {
    if (!this.dialog) return;
    const src = this.getInput(`${this.prefix}-src`).value.trim();
    this.getInput(`${this.prefix}-rename`).value = this.extractFilename(src);
  }

  /**
   * Extracts the filename from a path or URL.
   * @param {string} src - Source path or URL
   * @returns {string} The filename portion, or empty string if none
   */
  extractFilename(src) {
    if (!src) return ``;
    // Strip query string and fragment
    const clean = src.split(`?`)[0].split(`#`)[0];
    // Handle both forward and back slashes
    const parts = clean.split(/[/\\]/);
    return parts[parts.length - 1] || ``;
  }
}
