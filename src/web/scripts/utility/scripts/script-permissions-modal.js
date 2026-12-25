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
 * A dialog that lists a document's scripts with a choice for each.
 */
export class ScriptPermissionsModal extends BaseModal {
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
                    <ul class="scripts-list"></ul>
                    <p class="scripts-note scripts-note--unsaved">A choice can be kept for this document once it has been saved.</p>
                </div>
                <footer class="scripts-dialog-footer">
                    <button type="button" class="scripts-btn scripts-btn--cancel">Cancel</button>
                    <button type="submit" class="scripts-btn scripts-btn--insert">Apply</button>
                </footer>
            </form>
        `;
  }

  /**
   * Lists the scripts, each with its `src` and a choice that shows what
   * was chosen for it. The choices that are kept for the document cannot
   * be made for a document that has no file.
   * @param {import('./document-scripts.js').ScriptPermissions} permissions
   */
  populateFields(permissions) {
    const list = this.dialog?.querySelector(`.scripts-list`);
    if (!list) return;
    list.replaceChildren(
      ...permissions.scripts.map((script) => {
        const item = document.createElement(`li`);
        item.className = `scripts-item`;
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
          option.disabled = choice.kept && !permissions.canKeep;
          select.add(option);
        }
        select.value = script.choice ?? ``;
        item.append(src, select);
        return item;
      }),
    );
    this.dialog
      ?.querySelector(`.scripts-note--unsaved`)
      ?.toggleAttribute(`hidden`, permissions.canKeep);
  }

  getFocusTarget() {
    return /** @type {HTMLElement} */ (this.dialog?.querySelector(`.scripts-choice`));
  }

  /**
   * Closes the dialog with the choices that were made or changed in it.
   */
  submit() {
    /** @type {NodeListOf<HTMLSelectElement>} */
    const selects = /** @type {HTMLDialogElement} */ (this.dialog).querySelectorAll(
      `.scripts-choice`,
    );
    this.closeWithResult(
      [...selects]
        .filter((select) => select.value && select.value !== select.dataset.chosen)
        .map((select) => ({ src: select.dataset.src, choice: select.value })),
    );
  }
}
