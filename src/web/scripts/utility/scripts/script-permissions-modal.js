/**
 * @fileoverview The Allow Scripts dialog: every script the document uses,
 * each with what the user chose for it, to be changed there.
 */

import { BaseModal } from '../modal/base-modal.js';

/**
 * The choices for a script, in the order the dialog lists them, with
 * whether each is kept for the document.
 * @type {{ value: ScriptChoice, label: string, kept: boolean }[]}
 */
const CHOICES = [
  { value: `never`, label: `Never allow for this document`, kept: true },
  { value: `deny-once`, label: `Don't allow this time`, kept: false },
  { value: `allow-once`, label: `Allow this time`, kept: false },
  { value: `always`, label: `Always allow for this document`, kept: true },
];

/**
 * What the dialog is applied with: the choices made in it, the `src` of
 * each script that was added to its list, and of each that was removed
 * from it.
 * @typedef {{ chosen: { src: string, choice: ScriptChoice }[], added: string[], removed: string[] }} ScriptsDialogResult
 */

/**
 * What the dialog opens with: the document's scripts and what was chosen
 * for each, and how the user picks a script file to add, which gives its
 * `src` or nothing.
 * @typedef {import('./document-scripts.js').ScriptPermissions & { pick: () => Promise<string | null> }} ScriptsDialogData
 */

/**
 * A dialog that lists a document's scripts with a choice for each, where a
 * script can be selected and removed from the list, and one added to it.
 * Nothing in it changes the document until it is applied, and cancelling
 * it changes nothing.
 */
export class ScriptPermissionsModal extends BaseModal {
  /**
   * The `src` of each script the document has, as the dialog opened.
   * @type {string[]}
   */
  original = [];

  /** Whether a choice can be kept for the document. */
  canKeep = false;

  /**
   * How the user picks a script file to add.
   * @type {() => Promise<string | null>}
   */
  pick = async () => null;

  get prefix() {
    return `scripts`;
  }

  get ariaLabel() {
    return `Allow Scripts`;
  }

  getTemplate() {
    return `
            <form method="dialog" class="scripts-form">
                <header class="scripts-dialog-header">
                    <h2>Allow Scripts</h2>
                    <button type="button" class="scripts-dialog-close" aria-label="Close">&times;</button>
                </header>
                <div class="scripts-dialog-body">
                    <p class="scripts-note">The scripts this document uses. A script only runs when it is allowed.</p>
                    <ul class="scripts-list" role="listbox" aria-label="Scripts"></ul>
                    <p class="scripts-note scripts-note--empty">This document has no scripts.</p>
                    <p class="scripts-note scripts-note--unsaved">A choice can be kept for this document once it has been saved.</p>
                    <p class="scripts-note">Nothing changes in the document until you apply.</p>
                </div>
                <footer class="scripts-dialog-footer">
                    <button type="button" class="scripts-btn scripts-btn--add">Add script</button>
                    <button type="button" class="scripts-btn scripts-btn--remove" disabled>Remove script</button>
                    <span class="scripts-dialog-footer-gap"></span>
                    <button type="button" class="scripts-btn scripts-btn--cancel">Cancel</button>
                    <button type="submit" class="scripts-btn scripts-btn--insert">Apply</button>
                </footer>
            </form>
        `;
  }

  /**
   * A click on a script in the list selects it, and a click on the selected
   * one selects none; a click on its choice selects nothing. Add script
   * has the user pick a script file and puts it in the list, unless it is
   * there. Remove script, which can be clicked while a script is selected,
   * takes the selected one off the list. Neither changes the document.
   */
  afterBuild() {
    const dialog = /** @type {HTMLDialogElement} */ (this.dialog);
    const list = /** @type {HTMLElement} */ (dialog.querySelector(`.scripts-list`));
    list.addEventListener(`click`, (event) => {
      const target = /** @type {Element} */ (event.target);
      if (target.closest(`.scripts-choice`)) return;
      const item = /** @type {HTMLElement | null} */ (target.closest(`.scripts-item`));
      if (item) this.select(item.getAttribute(`aria-selected`) === `true` ? undefined : item);
    });
    dialog.querySelector(`.scripts-btn--add`)?.addEventListener(`click`, async () => {
      const src = await this.pick();
      if (!src || !dialog.open || this.listed().includes(src)) return;
      list.append(this.item({ src, choice: null }));
      this.showWhetherEmpty();
    });
    dialog.querySelector(`.scripts-btn--remove`)?.addEventListener(`click`, () => {
      this.selected()?.remove();
      this.select();
      this.showWhetherEmpty();
    });
  }

  /**
   * The `src` of each script in the list, in order.
   * @returns {string[]}
   */
  listed() {
    /** @type {NodeListOf<HTMLElement>} */
    const items = /** @type {HTMLDialogElement} */ (this.dialog).querySelectorAll(`.scripts-item`);
    return [...items].map((item) => item.dataset.src ?? ``);
  }

  /**
   * Says that the document has no scripts while the list is empty.
   */
  showWhetherEmpty() {
    this.dialog
      ?.querySelector(`.scripts-note--empty`)
      ?.toggleAttribute(`hidden`, this.listed().length > 0);
  }

  /**
   * The script selected in the list, if any.
   * @returns {HTMLElement | null}
   */
  selected() {
    return /** @type {HTMLElement | null} */ (
      this.dialog?.querySelector(`.scripts-item[aria-selected="true"]`) ?? null
    );
  }

  /**
   * Selects a script in the list, or none, and lets Remove script be
   * clicked only while one is selected.
   * @param {HTMLElement} [item]
   */
  select(item) {
    for (const other of this.dialog?.querySelectorAll(`.scripts-item`) ?? []) {
      other.setAttribute(`aria-selected`, `${other === item}`);
    }
    const remove = /** @type {HTMLButtonElement} */ (
      this.dialog?.querySelector(`.scripts-btn--remove`)
    );
    remove.disabled = !item;
  }

  /**
   * The choices that were made or changed in the dialog.
   * @returns {{ src: string, choice: ScriptChoice }[]}
   */
  chosen() {
    /** @type {NodeListOf<HTMLSelectElement>} */
    const selects = /** @type {HTMLDialogElement} */ (this.dialog).querySelectorAll(
      `.scripts-choice`,
    );
    return [...selects]
      .filter((select) => select.value && select.value !== select.dataset.chosen)
      .map((select) => ({
        src: select.dataset.src ?? ``,
        choice: /** @type {ScriptChoice} */ (select.value),
      }));
  }

  /**
   * A script in the list: its `src`, and a choice that shows what was
   * chosen for it. The choices that are kept for the document cannot be
   * made for a document that has no file.
   * @param {{ src: string, choice: ScriptChoice | null }} script
   * @returns {HTMLElement}
   */
  item(script) {
    const item = document.createElement(`li`);
    item.className = `scripts-item`;
    item.dataset.src = script.src;
    item.setAttribute(`role`, `option`);
    item.setAttribute(`aria-selected`, `false`);
    const src = document.createElement(`code`);
    src.className = `scripts-src`;
    src.textContent = script.src;
    src.title = script.src;
    const select = document.createElement(`select`);
    select.className = `scripts-choice`;
    select.dataset.src = script.src;
    select.dataset.chosen = script.choice ?? ``;
    select.setAttribute(`aria-label`, script.src);
    if (!script.choice) select.add(new Option(`Not chosen yet`, ``));
    for (const choice of CHOICES) {
      const option = new Option(choice.label, choice.value);
      option.disabled = choice.kept && !this.canKeep;
      select.add(option);
    }
    select.value = script.choice ?? ``;
    item.append(src, select);
    return item;
  }

  /**
   * Lists the document's scripts, none of them selected. A document
   * without scripts has an empty list.
   * @param {ScriptsDialogData} data
   */
  populateFields(data) {
    const list = this.dialog?.querySelector(`.scripts-list`);
    if (!list) return;
    this.original = data.scripts.map((script) => script.src);
    this.canKeep = data.canKeep;
    this.pick = data.pick;
    list.replaceChildren(...data.scripts.map((script) => this.item(script)));
    this.select();
    this.showWhetherEmpty();
    this.dialog?.querySelector(`.scripts-note--unsaved`)?.toggleAttribute(`hidden`, data.canKeep);
  }

  getFocusTarget() {
    return /** @type {HTMLElement} */ (
      this.dialog?.querySelector(`.scripts-choice`) ??
        this.dialog?.querySelector(`.scripts-btn--add`)
    );
  }

  /**
   * Closes the dialog with the choices that were made or changed in it,
   * and the scripts that were added to its list and removed from it.
   */
  submit() {
    const listed = this.listed();
    this.closeWithResult({
      chosen: this.chosen(),
      added: listed.filter((src) => !this.original.includes(src)),
      removed: this.original.filter((src) => !listed.includes(src)),
    });
  }
}
