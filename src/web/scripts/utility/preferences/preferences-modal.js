/**
 * @fileoverview Preferences modal dialog.
 * Displays a modal overlay that lets the user adjust application settings.
 * Settings are persisted to SQLite via the main-process IPC bridge.
 */

/// <reference path="../../../../types.d.ts" />

/**
 * Default view mode for the editor on startup.
 * @type {ViewMode}
 */
const DEFAULT_VIEW_MODE = `writing`;

/**
 * Default page-width values matching the CSS default (A4 = 210 mm fixed).
 * @type {{ useFixed: boolean, width: number, unit: 'px' | 'mm' }}
 */
const DEFAULT_PAGE_WIDTH = { useFixed: true, width: 210, unit: `mm` };

/**
 * Default margin values (in mm) matching the CSS defaults.
 * @type {{ top: number, right: number, bottom: number, left: number }}
 */
const DEFAULT_MARGINS = { top: 25, right: 25, bottom: 25, left: 25 };

/**
 * Default page colors matching the CSS defaults.
 * @type {{ pageBg: string, pageText: string }}
 */
const DEFAULT_COLORS = { pageBg: `#ffffff`, pageText: `#212529` };

/**
 * Default TOC visibility (enabled by default).
 * @type {boolean}
 */
const DEFAULT_TOC_VISIBLE = true;

/**
 * Default TOC sidebar position.
 * @type {TocPosition}
 */
const DEFAULT_TOC_POSITION = `left`;

/**
 * Default toolbar visibility (shown by default).
 * @type {boolean}
 */
const DEFAULT_TOOLBAR_VISIBLE = true;

/**
 * Default toolbar position.
 * @type {ToolbarPosition}
 */
const DEFAULT_TOOLBAR_POSITION = `bottom`;

/**
 * The positions the toolbar can have.
 * @type {ToolbarPosition[]}
 */
const TOOLBAR_POSITIONS = [`top`, `right`, `bottom`, `left`];

/**
 * Default setting for whether the toolbar is docked to its edge.
 * @type {boolean}
 */
const DEFAULT_TOOLBAR_DOCKED = false;

/**
 * Default setting for automatic local image path rewriting.
 * @type {boolean}
 */
const DEFAULT_ENSURE_LOCAL_PATHS = true;

/**
 * Default setting for whether the block the cursor is in is highlighted.
 * @type {boolean}
 */
const DEFAULT_HIGHLIGHT_ACTIVE_ELEMENT = true;

/**
 * Default setting for whether &lt;details&gt; blocks load closed.
 * @type {boolean}
 */
const DEFAULT_DETAILS_CLOSED = false;

/**
 * Default setting for whether the headings show their section numbers.
 * @type {boolean}
 */
const DEFAULT_SECTION_NUMBERING = true;

/**
 * Default setting for whether the table of contents shows section numbers.
 * @type {boolean}
 */
const DEFAULT_TOC_NUMBERING = true;

/**
 * Default setting for whether a table of contents written in a document is
 * shown as one.
 * @type {boolean}
 */
const DEFAULT_INLINE_TOC = true;

/**
 * Default setting for whether the table of contents starts with the
 * document's title.
 * @type {boolean}
 */
const DEFAULT_TOC_TITLE = true;

/**
 * Default setting for whether a table of contents written in a document
 * starts with the document's title.
 * @type {boolean}
 */
const DEFAULT_INLINE_TOC_TITLE = false;

/**
 * Default setting for whether a table of contents written in a document
 * has a heading over its list.
 * @type {boolean}
 */
const DEFAULT_INLINE_TOC_HEADING = true;

/**
 * Default setting for the text of the heading over the list of a table of
 * contents written in a document.
 * @type {string}
 */
const DEFAULT_INLINE_TOC_HEADING_TEXT = `Table of contents`;

/**
 * Default setting for the deepest heading level a table of contents
 * written in a document lists.
 * @type {number}
 */
const DEFAULT_INLINE_TOC_DEPTH = 3;

/**
 * Default setting for whether Shift+Z redoes, rather than Y.
 * @type {boolean}
 */
const DEFAULT_REDO_WITH_SHIFT_Z = true;

/**
 * Default setting for whether a document's scripts can be allowed to run.
 * @type {boolean}
 */
const DEFAULT_ALLOW_SCRIPTS = true;

import { PreferencesModalData } from '../../editor/types.js';
import { isMac } from '../toolbar/toolbar-button.js';

const { pageToBackendBridge } = window;

/**
 * The modifier key of shortcuts, as the Undo section names it.
 * @type {string}
 */
const MOD_KEY = isMac ? `cmd` : `ctrl`;

/**
 * A modal dialog for editing application preferences.
 */
export class PreferencesModal extends PreferencesModalData {
  /** @type {boolean} */
  built = false;

  /**
   * @param {AppSettings} [settings] - The app's settings, shared with the rest of the page
   */
  constructor(settings = {}) {
    super();
    this.settings = settings;
  }

  /**
   * Lazily builds the dialog DOM the first time it is needed.
   */
  build() {
    if (this.built) return;
    this.built = true;

    const dialog = document.createElement(`dialog`);
    dialog.className = `preferences-dialog`;
    dialog.setAttribute(`aria-label`, `Preferences`);

    dialog.innerHTML = `
            <form method="dialog" class="preferences-form">
                <header class="preferences-header">
                    <h2>Preferences</h2>
                    <button type="button" class="preferences-close" aria-label="Close">&times;</button>
                </header>
                <div class="preferences-layout">
                    <nav class="preferences-nav">
                        <ul class="preferences-nav-list">
                            <li><a href="" class="preferences-nav-link active" data-section="pref-colors">Colors</a></li>
                            <li><a href="" class="preferences-nav-link" data-section="pref-content">Content</a></li>
                            <li><a href="" class="preferences-nav-link" data-section="pref-toolbar">Content Button Bar</a></li>
                            <li><a href="" class="preferences-nav-link" data-section="pref-default-view">Default View</a></li>
                            <li><a href="" class="preferences-nav-link" data-section="pref-images">Image Handling</a></li>
                            <li><a href="" class="preferences-nav-link" data-section="pref-margins">Margins</a></li>
                            <li><a href="" class="preferences-nav-link" data-section="pref-page-width">Page Width</a></li>
                            <li><a href="" class="preferences-nav-link" data-section="pref-scripts">Scripts</a></li>
                            <li><a href="" class="preferences-nav-link" data-section="pref-toc">Table of Contents</a></li>
                            <li><a href="" class="preferences-nav-link" data-section="pref-undo">Undo</a></li>
                        </ul>
                    </nav>
                    <div class="preferences-body">
                    <fieldset class="preferences-fieldset" id="pref-colors">
                        <legend>Colors</legend>
                        <div class="colors-grid">
                            <div class="color-field">
                                <label for="color-page-bg">Page background</label>
                                <div class="color-input-group">
                                    <input type="color" id="color-page-bg" name="colorPageBg">
                                    <input type="text" id="color-page-bg-hex" class="color-hex-input" maxlength="7" placeholder="#ffffff">
                                </div>
                            </div>
                            <div class="color-field">
                                <label for="color-page-text">Text</label>
                                <div class="color-input-group">
                                    <input type="color" id="color-page-text" name="colorPageText">
                                    <input type="text" id="color-page-text-hex" class="color-hex-input" maxlength="7" placeholder="#212529">
                                </div>
                            </div>
                        </div>
                    </fieldset>
                    <fieldset class="preferences-fieldset" id="pref-content">
                        <legend>Content</legend>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="highlight-active-element">
                                <span>Highlight active element</span>
                            </label>
                            <p class="preferences-hint">When enabled, the block element that the cursor is in gets highlighted as a visual aid. When disabled, no special styling is applied.</p>
                        </div>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="details-closed">
                                <span>Load &lt;details&gt; closed</span>
                            </label>
                            <p class="preferences-hint">When enabled, &lt;details&gt; blocks are initially collapsed in writing view. Click the disclosure triangle to expand or collapse them.</p>
                        </div>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="section-numbering">
                                <span>Show section numbering</span>
                            </label>
                        </div>
                    </fieldset>
                    <fieldset class="preferences-fieldset" id="pref-toolbar">
                        <legend>Content Button Bar</legend>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="toolbar-visible" checked>
                                <span>Show content button bar</span>
                            </label>
                        </div>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="toolbar-docked">
                                <span>Dock bar to edge</span>
                            </label>
                        </div>
                        <div class="toolbar-position-row">
                            <label for="toolbar-position-select">Bar position</label>
                            <select id="toolbar-position-select" name="toolbarPosition">
                                <option value="top">Top</option>
                                <option value="right">Right</option>
                                <option value="bottom">Bottom</option>
                                <option value="left">Left</option>
                            </select>
                        </div>
                    </fieldset>
                    <fieldset class="preferences-fieldset" id="pref-default-view">
                            <legend>Default View</legend>
                        <div class="default-view-row">
                            <label for="default-view-select">View mode on startup</label>
                            <select id="default-view-select" name="defaultView">
                                <option value="writing">Writing</option>
                                <option value="source">Source</option>
                            </select>
                        </div>
                    </fieldset>
                    <fieldset class="preferences-fieldset" id="pref-images">
                        <legend>Image Handling</legend>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="ensure-local-paths">
                                <span>Ensure local paths</span>
                            </label>
                            <p class="preferences-hint">When enabled, absolute image paths that point to files inside the document's folder are automatically rewritten to relative paths.</p>
                        </div>
                    </fieldset>
                    <fieldset class="preferences-fieldset" id="pref-margins">
                        <legend>Margins</legend>
                        <div class="margins-grid">
                            <div class="margin-field margin-field--top">
                                <label for="margin-top">Top</label>
                                <div class="margin-input-group">
                                    <input type="number" id="margin-top" name="marginTop" min="0" max="100" step="1">
                                    <span class="margin-unit">mm</span>
                                </div>
                            </div>
                            <div class="margin-field margin-field--left">
                                <label for="margin-left">Left</label>
                                <div class="margin-input-group">
                                    <input type="number" id="margin-left" name="marginLeft" min="0" max="100" step="1">
                                    <span class="margin-unit">mm</span>
                                </div>
                            </div>
                            <div class="margin-field margin-field--right">
                                <label for="margin-right">Right</label>
                                <div class="margin-input-group">
                                    <input type="number" id="margin-right" name="marginRight" min="0" max="100" step="1">
                                    <span class="margin-unit">mm</span>
                                </div>
                            </div>
                            <div class="margin-field margin-field--bottom">
                                <label for="margin-bottom">Bottom</label>
                                <div class="margin-input-group">
                                    <input type="number" id="margin-bottom" name="marginBottom" min="0" max="100" step="1">
                                    <span class="margin-unit">mm</span>
                                </div>
                            </div>
                        </div>
                        <div class="margins-links">
                            <label class="link-toggle">
                                <input type="checkbox" id="link-top-bottom">
                                <span>Link top &amp; bottom</span>
                            </label>
                            <label class="link-toggle">
                                <input type="checkbox" id="link-left-right">
                                <span>Link left &amp; right</span>
                            </label>
                            <label class="link-toggle">
                                <input type="checkbox" id="link-all">
                                <span>Link all</span>
                            </label>
                        </div>
                    </fieldset>
                    <fieldset class="preferences-fieldset" id="pref-page-width">
                        <legend>Page Width</legend>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="page-width-fixed" checked>
                                <span>Use fixed width (A4 – 210 mm)</span>
                            </label>
                        </div>
                        <div class="page-width-custom" id="page-width-custom">
                            <label for="page-width-value">Width</label>
                            <div class="page-width-input-group">
                                <input type="number" id="page-width-value" name="pageWidthValue" min="100" max="2000" step="1">
                                <select id="page-width-unit" name="pageWidthUnit">
                                    <option value="mm">mm</option>
                                    <option value="px">px</option>
                                </select>
                            </div>
                        </div>
                    </fieldset>
                    <fieldset class="preferences-fieldset" id="pref-scripts">
                        <legend>Scripts</legend>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="allow-scripts">
                                <span>Allow scripts</span>
                            </label>
                            <p class="preferences-hint">When enabled, a document's scripts run, unless another choice was made for a script with the Allow Scripts button. When disabled, no script in any document runs.</p>
                        </div>
                    </fieldset>
                    <fieldset class="preferences-fieldset" id="pref-toc">
                        <legend>Table of Contents</legend>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="toc-visible" checked>
                                <span>Show table of contents</span>
                            </label>
                        </div>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="toc-title" checked>
                                <span>Show document title</span>
                            </label>
                        </div>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="toc-numbering">
                                <span>Show section numbering</span>
                            </label>
                        </div>
                        <div class="toc-position-row preferences-row">
                            <label for="toc-position-select">Sidebar ToC position</label>
                            <select id="toc-position-select" name="tocPosition">
                                <option value="left">Left</option>
                                <option value="right">Right</option>
                            </select>
                        </div>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="inline-toc">
                                <span>Enable inline table of contents</span>
                            </label>
                        </div>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="inline-toc-title">
                                <span>Show document title</span>
                            </label>
                        </div>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="inline-toc-heading" checked>
                                <span>Use table of contents heading</span>
                            </label>
                        </div>
                        <div class="preferences-row" id="inline-toc-heading-row">
                            <input type="text" id="inline-toc-heading-text" name="inlineTocHeadingText">
                        </div>
                        <div class="toc-position-row">
                            <label for="inline-toc-depth-select">Inline ToC depth</label>
                            <select id="inline-toc-depth-select" name="inlineTocDepth">
                                <option value="1">1</option>
                                <option value="2">2</option>
                                <option value="3">3</option>
                                <option value="4">4</option>
                                <option value="5">5</option>
                                <option value="6">6</option>
                            </select>
                        </div>
                    </fieldset>
                    <fieldset class="preferences-fieldset" id="pref-undo">
                        <legend>Undo</legend>
                        <div class="preferences-row">
                            <label class="preferences-checkbox">
                                <input type="checkbox" id="redo-with-shift-z">
                                <span>use ${MOD_KEY}+shift+Z instead of ${MOD_KEY}+Y for redo</span>
                            </label>
                        </div>
                    </fieldset>
                    </div>
                </div>
                <footer class="preferences-footer">
                    <button type="button" class="preferences-btn preferences-btn--cancel">Cancel</button>
                    <button type="submit" class="preferences-btn preferences-btn--save">Save</button>
                </footer>
            </form>
        `;

    // Close on × or Cancel
    const closeBtn = dialog.querySelector(`.preferences-close`);
    if (closeBtn) {
      closeBtn.addEventListener(`click`, () => this.close());
    }
    const cancelBtn = dialog.querySelector(`.preferences-btn--cancel`);
    if (cancelBtn) {
      cancelBtn.addEventListener(`click`, () => this.close());
    }

    // Save handler
    const form = dialog.querySelector(`form`);
    if (form) {
      form.addEventListener(`submit`, (e) => {
        e.preventDefault();
        this.save();
      });
    }

    // Close on backdrop click
    dialog.addEventListener(`click`, (e) => {
      if (e.target === dialog) {
        this.close();
      }
    });

    // Close on Escape key
    dialog.addEventListener(`cancel`, () => {
      this.close();
    });

    // Wire up link toggles
    this.setupLinkToggles(dialog);

    // Wire up margin input syncing
    this.setupMarginInputs(dialog);

    // Wire up color input syncing
    this.setupColorInputs(dialog);

    // Wire up page-width toggle
    this.setupPageWidth(dialog);

    this.setupInlineTocHeading(dialog);

    // Wire up sidebar navigation links
    this.setupNavLinks(dialog);

    document.body.appendChild(dialog);
    this.dialog = dialog;
  }

  /**
   * Sets up the link-toggle checkboxes so they interact correctly.
   * @param {HTMLDialogElement} dialog
   */
  setupLinkToggles(dialog) {
    const linkTB = /** @type {HTMLInputElement} */ (dialog.querySelector(`#link-top-bottom`));
    const linkLR = /** @type {HTMLInputElement} */ (dialog.querySelector(`#link-left-right`));
    const linkAll = /** @type {HTMLInputElement} */ (dialog.querySelector(`#link-all`));

    linkTB.addEventListener(`change`, () => {
      this.linkTopBottom = linkTB.checked;
      if (linkTB.checked) {
        this.syncValue(dialog, `margin-top`, `margin-bottom`);
      }
      if (!linkTB.checked && linkAll.checked) {
        linkAll.checked = false;
        this.linkAll = false;
      }
      this.updateDisabledState(dialog);
    });

    linkLR.addEventListener(`change`, () => {
      this.linkLeftRight = linkLR.checked;
      if (linkLR.checked) {
        this.syncValue(dialog, `margin-left`, `margin-right`);
      }
      if (!linkLR.checked && linkAll.checked) {
        linkAll.checked = false;
        this.linkAll = false;
      }
      this.updateDisabledState(dialog);
    });

    linkAll.addEventListener(`change`, () => {
      this.linkAll = linkAll.checked;
      if (linkAll.checked) {
        linkTB.checked = true;
        linkLR.checked = true;
        this.linkTopBottom = true;
        this.linkLeftRight = true;
        this.syncAllToValue(dialog, this.getInput(dialog, `margin-top`).value);
      } else {
        linkTB.checked = false;
        linkLR.checked = false;
        this.linkTopBottom = false;
        this.linkLeftRight = false;
      }
      this.updateDisabledState(dialog);
    });
  }

  /**
   * Sets up input event listeners on margin fields for linked syncing.
   * @param {HTMLDialogElement} dialog
   */
  setupMarginInputs(dialog) {
    const ids = [`margin-top`, `margin-right`, `margin-bottom`, `margin-left`];
    for (const id of ids) {
      this.getInput(dialog, id).addEventListener(`input`, () => {
        this.handleMarginInput(dialog, id);
      });
    }
  }

  /**
   * Sets up color picker ↔ hex text input syncing.
   * @param {HTMLDialogElement} dialog
   */
  setupColorInputs(dialog) {
    const pairs = [
      { picker: `color-page-bg`, hex: `color-page-bg-hex` },
      { picker: `color-page-text`, hex: `color-page-text-hex` },
    ];

    for (const { picker, hex } of pairs) {
      const pickerEl = this.getInput(dialog, picker);
      const hexEl = this.getInput(dialog, hex);

      pickerEl.addEventListener(`input`, () => {
        hexEl.value = pickerEl.value;
      });

      hexEl.addEventListener(`input`, () => {
        const expanded = this.expandHex(hexEl.value);
        if (expanded) {
          pickerEl.value = expanded;
        }
      });
    }
  }

  /**
   * Sets up the page-width fixed-toggle so the custom row shows/hides.
   * @param {HTMLDialogElement} dialog
   */
  setupPageWidth(dialog) {
    const fixedCb = /** @type {HTMLInputElement} */ (dialog.querySelector(`#page-width-fixed`));
    const customRow = dialog.querySelector(`#page-width-custom`);

    fixedCb.addEventListener(`change`, () => {
      if (customRow) {
        customRow.classList.toggle(`hidden`, fixedCb.checked);
      }
    });
  }

  /**
   * Shows the field for the text of the inline table of contents heading
   * while its checkbox is ticked, and hides it while it is not.
   * @param {HTMLDialogElement} dialog
   */
  setupInlineTocHeading(dialog) {
    const used = this.getInput(dialog, `inline-toc-heading`);
    const row = dialog.querySelector(`#inline-toc-heading-row`);
    used.addEventListener(`change`, () => row?.classList.toggle(`hidden`, !used.checked));
  }

  /**
   * Sets up the sidebar navigation links so clicking a link scrolls the
   * corresponding fieldset into view and highlights the active link.
   * Also observes scroll position to update the active link automatically.
   * @param {HTMLDialogElement} dialog
   */
  setupNavLinks(dialog) {
    const links = dialog.querySelectorAll(`.preferences-nav-link`);
    const body = dialog.querySelector(`.preferences-body`);
    if (!body) return;

    // Click handler — scroll the target section to the top of the body
    for (const link of links) {
      link.addEventListener(`click`, (e) => {
        e.preventDefault();
        const sectionId = /** @type {HTMLElement} */ (link).dataset.section;
        if (!sectionId) return;
        const section = dialog.querySelector(`#${sectionId}`);
        if (!section) return;

        section.scrollIntoView({ behavior: `instant`, block: `start` });

        // Update active state
        for (const l of links) l.classList.remove(`active`);
        link.classList.add(`active`);
      });
    }

    // Observe scroll to highlight whichever section is currently visible
    body.addEventListener(`scroll`, () => {
      this.updateActiveNavLink(dialog);
    });
  }

  /**
   * Updates the active nav link based on which fieldset is closest to the
   * top of the scrollable body.
   * @param {HTMLDialogElement} dialog
   */
  updateActiveNavLink(dialog) {
    const body = dialog.querySelector(`.preferences-body`);
    if (!body) return;

    const bodyRect = body.getBoundingClientRect();
    const links = dialog.querySelectorAll(`.preferences-nav-link`);
    /** @type {Element | undefined} */
    let closest;
    let closestDist = Number.POSITIVE_INFINITY;

    for (const link of links) {
      const sectionId = /** @type {HTMLElement} */ (link).dataset.section;
      if (!sectionId) continue;
      const section = dialog.querySelector(`#${sectionId}`);
      if (!section) continue;

      const dist = Math.abs(section.getBoundingClientRect().top - bodyRect.top);
      if (dist < closestDist) {
        closestDist = dist;
        closest = link;
      }
    }

    if (closest) {
      for (const l of links) l.classList.remove(`active`);
      closest.classList.add(`active`);
    }
  }

  /**
   * Enables or disables margin inputs based on the current link state.
   * When linked, the secondary input is disabled (bottom follows top,
   * right follows left). When "link all" is on, only top is editable.
   * @param {HTMLDialogElement} dialog
   */
  updateDisabledState(dialog) {
    const bottomInput = this.getInput(dialog, `margin-bottom`);
    const rightInput = this.getInput(dialog, `margin-right`);
    const leftInput = this.getInput(dialog, `margin-left`);

    bottomInput.disabled = this.linkTopBottom || this.linkAll;
    rightInput.disabled = this.linkLeftRight || this.linkAll;
    leftInput.disabled = this.linkAll;
  }

  /**
   * Called when a margin input value changes.
   * @param {HTMLDialogElement} dialog
   * @param {string} changedId
   */
  handleMarginInput(dialog, changedId) {
    const value = this.getInput(dialog, changedId).value;

    if (this.linkAll) {
      this.syncAllToValue(dialog, value);
      return;
    }

    if (this.linkTopBottom && (changedId === `margin-top` || changedId === `margin-bottom`)) {
      const other = changedId === `margin-top` ? `margin-bottom` : `margin-top`;
      this.getInput(dialog, other).value = value;
    }

    if (this.linkLeftRight && (changedId === `margin-left` || changedId === `margin-right`)) {
      const other = changedId === `margin-left` ? `margin-right` : `margin-left`;
      this.getInput(dialog, other).value = value;
    }
  }

  /**
   * Copies the value from one input to another.
   * @param {HTMLDialogElement} dialog
   * @param {string} sourceId
   * @param {string} targetId
   */
  syncValue(dialog, sourceId, targetId) {
    this.getInput(dialog, targetId).value = this.getInput(dialog, sourceId).value;
  }

  /**
   * Sets all four margin inputs to the same value.
   * @param {HTMLDialogElement} dialog
   * @param {string} value
   */
  syncAllToValue(dialog, value) {
    for (const id of [`margin-top`, `margin-right`, `margin-bottom`, `margin-left`]) {
      this.getInput(dialog, id).value = value;
    }
  }

  /**
   * Gets a margin input element by id.
   * @param {HTMLDialogElement} dialog
   * @param {string} id
   * @returns {HTMLInputElement}
   */
  getInput(dialog, id) {
    return /** @type {HTMLInputElement} */ (dialog.querySelector(`#${id}`));
  }

  /**
   * Expands a hex color string to its full 7-character form.
   * Accepts `#rgb` (3-digit shorthand) and `#rrggbb` (full form).
   * Returns the expanded string or `undefined` if the input is not a valid hex color.
   * @param {string} value
   * @returns {string | undefined}
   */
  expandHex(value) {
    if (/^#[0-9a-f]{6}$/i.test(value)) {
      return value.toLowerCase();
    }
    if (/^#[0-9a-f]{3}$/i.test(value)) {
      const [, r, g, b] = value;
      return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
    }
    return;
  }

  /**
   * Opens the preferences modal, filled in from the app's settings.
   */
  open() {
    this.build();
    if (!this.dialog || this.dialog.open) return;

    // Load saved default view setting
    const defaultView = this.loadDefaultView();
    const viewSelect = /** @type {HTMLSelectElement} */ (
      this.dialog.querySelector(`#default-view-select`)
    );
    viewSelect.value = defaultView;

    // Load saved page-width setting
    const pageWidth = this.loadPageWidth();
    const fixedCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#page-width-fixed`)
    );
    fixedCb.checked = pageWidth.useFixed;
    this.getInput(this.dialog, `page-width-value`).value = String(pageWidth.width);
    const unitSelect = /** @type {HTMLSelectElement} */ (
      this.dialog.querySelector(`#page-width-unit`)
    );
    unitSelect.value = pageWidth.unit;
    const customRow = this.dialog.querySelector(`#page-width-custom`);
    if (customRow) {
      customRow.classList.toggle(`hidden`, pageWidth.useFixed);
    }

    // Load saved margins (fall back to CSS defaults)
    const margins = this.loadMargins();

    this.getInput(this.dialog, `margin-top`).value = String(margins.top);
    this.getInput(this.dialog, `margin-right`).value = String(margins.right);
    this.getInput(this.dialog, `margin-bottom`).value = String(margins.bottom);
    this.getInput(this.dialog, `margin-left`).value = String(margins.left);

    // Reset link toggles
    this.linkTopBottom = false;
    this.linkLeftRight = false;
    this.linkAll = false;
    const linkTB = /** @type {HTMLInputElement} */ (this.dialog.querySelector(`#link-top-bottom`));
    const linkLR = /** @type {HTMLInputElement} */ (this.dialog.querySelector(`#link-left-right`));
    const linkAllEl = /** @type {HTMLInputElement} */ (this.dialog.querySelector(`#link-all`));
    linkTB.checked = false;
    linkLR.checked = false;
    linkAllEl.checked = false;

    // Reset disabled state on all inputs
    this.updateDisabledState(this.dialog);

    // Load saved colors
    const colors = this.loadColors();
    this.getInput(this.dialog, `color-page-bg`).value = colors.pageBg;
    this.getInput(this.dialog, `color-page-bg-hex`).value = colors.pageBg;
    this.getInput(this.dialog, `color-page-text`).value = colors.pageText;
    this.getInput(this.dialog, `color-page-text-hex`).value = colors.pageText;

    // Load TOC settings
    const tocVisible = this.loadTocVisible();
    const tocVisibleCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#toc-visible`)
    );
    tocVisibleCb.checked = tocVisible;

    const tocPosition = this.loadTocPosition();
    const tocPositionSelect = /** @type {HTMLSelectElement} */ (
      this.dialog.querySelector(`#toc-position-select`)
    );
    tocPositionSelect.value = tocPosition;

    this.getInput(this.dialog, `toc-numbering`).checked = this.loadFlag(
      `tocNumbering`,
      DEFAULT_TOC_NUMBERING,
    );

    this.getInput(this.dialog, `inline-toc`).checked = this.loadFlag(
      `inlineToc`,
      DEFAULT_INLINE_TOC,
    );
    this.getInput(this.dialog, `inline-toc-depth-select`).value = String(this.loadInlineTocDepth());
    this.getInput(this.dialog, `toc-title`).checked = this.loadFlag(`tocTitle`, DEFAULT_TOC_TITLE);
    this.getInput(this.dialog, `inline-toc-title`).checked = this.loadFlag(
      `inlineTocTitle`,
      DEFAULT_INLINE_TOC_TITLE,
    );
    const inlineTocHeading = this.loadFlag(`inlineTocHeading`, DEFAULT_INLINE_TOC_HEADING);
    this.getInput(this.dialog, `inline-toc-heading`).checked = inlineTocHeading;
    this.getInput(this.dialog, `inline-toc-heading-text`).value =
      typeof this.settings.inlineTocHeadingText === `string`
        ? this.settings.inlineTocHeadingText
        : DEFAULT_INLINE_TOC_HEADING_TEXT;
    this.dialog
      .querySelector(`#inline-toc-heading-row`)
      ?.classList.toggle(`hidden`, !inlineTocHeading);

    // Load toolbar settings
    const toolbarVisibleCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#toolbar-visible`)
    );
    toolbarVisibleCb.checked = this.loadToolbarVisible();
    const toolbarPositionSelect = /** @type {HTMLSelectElement} */ (
      this.dialog.querySelector(`#toolbar-position-select`)
    );
    toolbarPositionSelect.value = this.loadToolbarPosition();
    this.getInput(this.dialog, `toolbar-docked`).checked = this.loadToolbarDocked();

    // Load image handling settings
    const ensureLocalPaths = this.loadEnsureLocalPaths();
    const ensureLocalPathsCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#ensure-local-paths`)
    );
    ensureLocalPathsCb.checked = ensureLocalPaths;

    // Load content settings
    const highlightCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#highlight-active-element`)
    );
    highlightCb.checked = this.loadHighlightActiveElement();

    const detailsClosed = this.loadDetailsClosed();
    const detailsClosedCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#details-closed`)
    );
    detailsClosedCb.checked = detailsClosed;

    this.getInput(this.dialog, `section-numbering`).checked = this.loadFlag(
      `sectionNumbering`,
      DEFAULT_SECTION_NUMBERING,
    );

    this.getInput(this.dialog, `allow-scripts`).checked = this.loadFlag(
      `allowScripts`,
      DEFAULT_ALLOW_SCRIPTS,
    );

    // Load undo settings
    this.getInput(this.dialog, `redo-with-shift-z`).checked = this.loadRedoWithShiftZ();

    this.dialog.showModal();
  }

  /**
   * Closes the preferences modal.
   */
  close() {
    if (this.dialog?.open) {
      this.dialog.close();
    }
  }

  /**
   * A boolean setting from the app's settings, or its default when it is not set.
   * @param {string} key
   * @param {boolean} fallback
   * @returns {boolean}
   */
  loadFlag(key, fallback) {
    const value = this.settings[key];
    return value === undefined ? fallback : !!value;
  }

  /**
   * The default view mode in the app's settings.
   * @returns {ViewMode}
   */
  loadDefaultView() {
    const value = this.settings.defaultView;
    if (!value) return DEFAULT_VIEW_MODE;
    return value === `source` ? `source` : `writing`;
  }

  /**
   * The page-width setting in the app's settings.
   * @returns {{ useFixed: boolean, width: number, unit: 'px' | 'mm' }}
   */
  loadPageWidth() {
    const value = this.settings.pageWidth;
    if (!value) return { ...DEFAULT_PAGE_WIDTH };
    return {
      useFixed: value.useFixed ?? DEFAULT_PAGE_WIDTH.useFixed,
      width: value.width ?? DEFAULT_PAGE_WIDTH.width,
      unit: value.unit ?? DEFAULT_PAGE_WIDTH.unit,
    };
  }

  /**
   * The margin values in the app's settings.
   * @returns {{ top: number, right: number, bottom: number, left: number }}
   */
  loadMargins() {
    const value = this.settings.margins;
    if (!value) return { ...DEFAULT_MARGINS };
    return {
      top: value.top ?? DEFAULT_MARGINS.top,
      right: value.right ?? DEFAULT_MARGINS.right,
      bottom: value.bottom ?? DEFAULT_MARGINS.bottom,
      left: value.left ?? DEFAULT_MARGINS.left,
    };
  }

  /**
   * The color values in the app's settings.
   * @returns {{ pageBg: string, pageText: string }}
   */
  loadColors() {
    const value = this.settings.colors;
    if (!value) return { ...DEFAULT_COLORS };
    return {
      pageBg: value.pageBg ?? DEFAULT_COLORS.pageBg,
      pageText: value.pageText ?? DEFAULT_COLORS.pageText,
    };
  }

  /**
   * The TOC visibility setting in the app's settings.
   * @returns {boolean}
   */
  loadTocVisible() {
    return this.loadFlag(`tocVisible`, DEFAULT_TOC_VISIBLE);
  }

  /**
   * The TOC position setting in the app's settings.
   * @returns {TocPosition}
   */
  loadTocPosition() {
    const value = this.settings.tocPosition;
    if (!value) return DEFAULT_TOC_POSITION;
    return value === `right` ? `right` : `left`;
  }

  /**
   * The deepest heading level a table of contents written in a document
   * lists, in the app's settings: 1 to 6.
   * @returns {number}
   */
  loadInlineTocDepth() {
    const value = this.settings.inlineTocDepth;
    return [1, 2, 3, 4, 5, 6].includes(value) ? value : DEFAULT_INLINE_TOC_DEPTH;
  }

  /**
   * The toolbar visibility setting in the app's settings.
   * @returns {boolean}
   */
  loadToolbarVisible() {
    return this.loadFlag(`toolbarVisible`, DEFAULT_TOOLBAR_VISIBLE);
  }

  /**
   * The toolbar position setting in the app's settings.
   * @returns {ToolbarPosition}
   */
  loadToolbarPosition() {
    return toolbarPosition(this.settings.toolbarPosition);
  }

  /**
   * Whether the toolbar is docked, in the app's settings.
   * @returns {boolean}
   */
  loadToolbarDocked() {
    return this.loadFlag(`toolbarDocked`, DEFAULT_TOOLBAR_DOCKED);
  }

  /**
   * The "ensure local paths" setting in the app's settings.
   * @returns {boolean}
   */
  loadEnsureLocalPaths() {
    return this.loadFlag(`ensureLocalPaths`, DEFAULT_ENSURE_LOCAL_PATHS);
  }

  /**
   * The highlight-active-element setting in the app's settings.
   * @returns {boolean}
   */
  loadHighlightActiveElement() {
    return this.loadFlag(`highlightActiveElement`, DEFAULT_HIGHLIGHT_ACTIVE_ELEMENT);
  }

  /**
   * The details-closed setting in the app's settings.
   * @returns {boolean}
   */
  loadDetailsClosed() {
    return this.loadFlag(`detailsClosed`, DEFAULT_DETAILS_CLOSED);
  }

  /**
   * The redo key setting in the app's settings.
   * @returns {boolean}
   */
  loadRedoWithShiftZ() {
    return this.loadFlag(`redoWithShiftZ`, DEFAULT_REDO_WITH_SHIFT_Z);
  }

  /**
   * Saves the current form values to the settings store and applies them.
   */
  async save() {
    if (!this.dialog) return;

    const viewSelect = /** @type {HTMLSelectElement} */ (
      this.dialog.querySelector(`#default-view-select`)
    );
    const defaultView = viewSelect.value === `source` ? `source` : `writing`;

    const fixedCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#page-width-fixed`)
    );
    const unitSelect = /** @type {HTMLSelectElement} */ (
      this.dialog.querySelector(`#page-width-unit`)
    );
    const rawWidth = Number(this.getInput(this.dialog, `page-width-value`).value);
    const pageWidth = {
      useFixed: fixedCb.checked,
      width: Number.isNaN(rawWidth) ? DEFAULT_PAGE_WIDTH.width : rawWidth,
      unit: /** @type {'px' | 'mm'} */ (unitSelect.value),
    };

    const rawTop = Number(this.getInput(this.dialog, `margin-top`).value);
    const rawRight = Number(this.getInput(this.dialog, `margin-right`).value);
    const rawBottom = Number(this.getInput(this.dialog, `margin-bottom`).value);
    const rawLeft = Number(this.getInput(this.dialog, `margin-left`).value);

    const margins = {
      top: Number.isNaN(rawTop) ? DEFAULT_MARGINS.top : rawTop,
      right: Number.isNaN(rawRight) ? DEFAULT_MARGINS.right : rawRight,
      bottom: Number.isNaN(rawBottom) ? DEFAULT_MARGINS.bottom : rawBottom,
      left: Number.isNaN(rawLeft) ? DEFAULT_MARGINS.left : rawLeft,
    };

    const colors = {
      pageBg: this.getInput(this.dialog, `color-page-bg`).value || DEFAULT_COLORS.pageBg,
      pageText: this.getInput(this.dialog, `color-page-text`).value || DEFAULT_COLORS.pageText,
    };

    const tocVisibleCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#toc-visible`)
    );
    const tocVisible = tocVisibleCb.checked;

    const tocPositionSelect = /** @type {HTMLSelectElement} */ (
      this.dialog.querySelector(`#toc-position-select`)
    );
    const tocPosition = tocPositionSelect.value === `right` ? `right` : `left`;

    const toolbarVisible = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#toolbar-visible`)
    ).checked;
    const toolbarPositionValue = toolbarPosition(
      /** @type {HTMLSelectElement} */ (this.dialog.querySelector(`#toolbar-position-select`))
        .value,
    );
    const toolbarDocked = this.getInput(this.dialog, `toolbar-docked`).checked;

    const ensureLocalPathsCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#ensure-local-paths`)
    );
    const ensureLocalPaths = ensureLocalPathsCb.checked;

    const highlightCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#highlight-active-element`)
    );
    const highlightActiveElement = highlightCb.checked;

    const detailsClosedCb = /** @type {HTMLInputElement} */ (
      this.dialog.querySelector(`#details-closed`)
    );
    const detailsClosed = detailsClosedCb.checked;

    const redoWithShiftZ = this.getInput(this.dialog, `redo-with-shift-z`).checked;
    const tocNumbering = this.getInput(this.dialog, `toc-numbering`).checked;
    const inlineToc = this.getInput(this.dialog, `inline-toc`).checked;
    const inlineTocDepth = Number(this.getInput(this.dialog, `inline-toc-depth-select`).value);
    const tocTitle = this.getInput(this.dialog, `toc-title`).checked;
    const inlineTocTitle = this.getInput(this.dialog, `inline-toc-title`).checked;
    const inlineTocHeading = this.getInput(this.dialog, `inline-toc-heading`).checked;
    const inlineTocHeadingText = this.getInput(this.dialog, `inline-toc-heading-text`).value;
    const sectionNumbering = this.getInput(this.dialog, `section-numbering`).checked;
    const allowScripts = this.getInput(this.dialog, `allow-scripts`).checked;

    /** @type {AppSettings} */
    const changed = {
      defaultView,
      pageWidth,
      margins,
      colors,
      tocVisible,
      tocPosition,
      tocNumbering,
      tocTitle,
      inlineToc,
      inlineTocDepth,
      inlineTocTitle,
      inlineTocHeading,
      inlineTocHeadingText,
      toolbarVisible,
      toolbarPosition: toolbarPositionValue,
      toolbarDocked,
      ensureLocalPaths,
      highlightActiveElement,
      detailsClosed,
      sectionNumbering,
      allowScripts,
      redoWithShiftZ,
    };
    Object.assign(this.settings, changed);
    if (pageToBackendBridge) {
      for (const [key, value] of Object.entries(changed)) {
        await pageToBackendBridge.setSetting(key, value);
      }
    }
    document.dispatchEvent(new CustomEvent(`settings:changed`));

    this.close();
  }
}

/**
 * A stored toolbar position, or the default for anything else.
 * @param {unknown} value
 * @returns {ToolbarPosition}
 */
export function toolbarPosition(value) {
  return TOOLBAR_POSITIONS.find((position) => position === value) ?? DEFAULT_TOOLBAR_POSITION;
}

/**
 * Applies the page-width setting to the document's CSS custom properties.
 * When `useFixed` is true the default A4 width (210 mm) is used.
 * @param {{ useFixed: boolean, width: number, unit: 'px' | 'mm' }} pageWidth
 */
export function applyPageWidth(pageWidth) {
  const root = document.documentElement;
  if (pageWidth.useFixed) {
    root.style.setProperty(`--page-max-width`, `210mm`);
  } else {
    root.style.setProperty(`--page-max-width`, `${pageWidth.width}${pageWidth.unit}`);
  }
}

/**
 * Applies margin values to the document's CSS custom properties.
 * @param {{ top: number, right: number, bottom: number, left: number }} margins
 */
export function applyMargins(margins) {
  const root = document.documentElement;
  root.style.setProperty(`--page-padding-top`, `${margins.top}mm`);
  root.style.setProperty(`--page-padding-right`, `${margins.right}mm`);
  root.style.setProperty(`--page-padding-bottom`, `${margins.bottom}mm`);
  root.style.setProperty(`--page-padding-left`, `${margins.left}mm`);
}

/**
 * Applies page color values to the document's CSS custom properties.
 * @param {{ pageBg: string, pageText: string }} colors
 */
export function applyColors(colors) {
  const root = document.documentElement;
  root.style.setProperty(`--page-bg`, colors.pageBg);
  root.style.setProperty(`--page-text`, colors.pageText);
}

/**
 * Applies the highlight-active-element setting: the body's
 * `with-highlight` class turns on the styling of the block the cursor is
 * in.
 * @param {boolean} enabled
 */
export function applyHighlightActiveElement(enabled) {
  document.body.classList.toggle(`with-highlight`, enabled);
}
