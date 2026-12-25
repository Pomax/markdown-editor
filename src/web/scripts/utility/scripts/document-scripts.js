/// <reference path="../../../../types.d.ts" />

/**
 * @fileoverview The scripts of the page's document: each `<script src>` in
 * it runs only when the user allowed it for the document. The backend keeps
 * what was chosen for each script; this asks it, puts the allowed scripts
 * in the page, and shows the Allow Scripts dialog, where each script's
 * choice is made and changed.
 */

import {
  documentScripts,
  isFullPath,
  relativeScriptSource,
} from '../../../../parser/script-source.js';
import { ScriptPermissionsModal } from './script-permissions-modal.js';

const { pageToBackendBridge } = window;

/**
 * How long, in milliseconds, the document is left alone after it is drawn
 * before its scripts are looked at again.
 */
const LOOK_DELAY = 300;

/**
 * A script of the document and what was chosen for it, if anything.
 * @typedef {import('../../../../parser/script-source.js').DocumentScript & { choice: ScriptChoice | null }} ScriptPermission
 */

/**
 * The document's scripts and what was chosen for each, whether the app's
 * settings allow scripts, and whether a choice can be kept for the
 * document.
 * @typedef {{ allowed: boolean, canKeep: boolean, scripts: ScriptPermission[] }} ScriptPermissions
 */

/**
 * The attributes written in an opening tag, without its `src` and without
 * any event handler.
 * @param {string} openingTag - e.g. `<script src="a.js" type="module">`
 * @returns {Attr[]}
 */
function tagAttributes(openingTag) {
  const written = openingTag.replace(/^<[a-zA-Z][a-zA-Z0-9-]*/, ``).replace(/>$/, ``);
  const holder = document.createElement(`div`);
  holder.innerHTML = `<span ${written}></span>`;
  return [...(holder.firstElementChild?.attributes ?? [])].filter(
    (attribute) => attribute.name !== `src` && !attribute.name.startsWith(`on`),
  );
}

/**
 * Runs the allowed scripts of one document, and has the user choose which
 * are allowed.
 */
export class DocumentScripts {
  /**
   * @param {Editor} editor
   */
  constructor(editor) {
    /** @type {Editor} */
    this.editor = editor;
    /** The `src` of each script that was put in the page. */
    this.running = new Set();
    /** What the backend was last asked about, as text. */
    this.asked = ``;
    /** Whether the backend was asked for a new page, without this page's scripts. */
    this.scrubbing = false;
    /** Counts the questions to the backend, so a late answer is left out. */
    this.turn = 0;
    /** @type {ScriptPermissions} */
    this.permissions = { allowed: false, canKeep: false, scripts: [] };
    this.modal = new ScriptPermissionsModal();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.lookTimer = undefined;

    document.addEventListener(`editor:renderComplete`, (event) => {
      if (event.target === this.editor.container) this.lookLater();
    });
    document.addEventListener(`editor:fileStateChanged`, () => this.lookLater());
    document.addEventListener(`settings:changed`, () => this.refresh());
  }

  /**
   * Looks at the document's scripts once it has been left alone for a
   * moment, when they, the document's file or the scripts setting changed.
   */
  lookLater() {
    clearTimeout(this.lookTimer);
    this.lookTimer = setTimeout(() => this.refresh({ onlyWhenChanged: true }), LOOK_DELAY);
  }

  /**
   * Asks the backend what was chosen for each of the document's scripts,
   * and puts the allowed ones in the page. With `ask`, the dialog is shown
   * when nothing was chosen yet for one of them. When a script that was put
   * in the page is not allowed any more, or is no longer in the document,
   * the backend is asked for a new page instead, with the document in it as
   * it is: a script that has run cannot be taken out of a page.
   * @param {{ ask?: boolean, onlyWhenChanged?: boolean }} [options]
   */
  async refresh({ ask = false, onlyWhenChanged = false } = {}) {
    const tree = this.editor.syntaxTree;
    if (!tree || !pageToBackendBridge?.scriptPermissions || this.scrubbing) return;
    const scripts = documentScripts(tree);
    const sources = scripts.map((script) => script.src);
    const asked = JSON.stringify([
      this.editor.currentFilePath,
      this.editor.settings.allowScripts,
      sources,
    ]);
    if (onlyWhenChanged && asked === this.asked) return;
    this.asked = asked;
    const turn = ++this.turn;
    const answer = await pageToBackendBridge.scriptPermissions(sources);
    if (turn !== this.turn) return;
    this.permissions = {
      allowed: answer.allowed,
      canKeep: answer.canKeep,
      scripts: scripts.map((script, index) => ({
        ...script,
        choice: answer.choices[index] ?? null,
      })),
    };
    const allowed = this.permissions.scripts.filter(
      (script) => answer.allowed && (script.choice === `always` || script.choice === `allow-once`),
    );
    const stillAllowed = new Set(allowed.map((script) => script.src));
    if ([...this.running].some((src) => !stillAllowed.has(src))) {
      this.scrubbing = true;
      pageToBackendBridge.scrubScripts();
      return;
    }
    if (!answer.allowed) return;
    for (const script of allowed) this.run(script);
    if (ask && this.permissions.scripts.some((script) => !script.choice)) this.choose();
  }

  /**
   * The URL a script loads from: its `src` when that is an http or https
   * URL, and for a local file, named relative to the document, the URL the
   * backend serves it at, in its own folder, so that what it imports is
   * found beside it. A `src` relative to a document that has no file yet
   * has none, and neither has the full path of a local file, which a
   * script is never named by.
   * @param {string} src
   * @returns {string | null}
   */
  url(src) {
    if (/^(https?:)?\/\//i.test(src)) return src;
    if (isFullPath(src) || /^[a-z][a-z0-9+.-]+:/i.test(src)) return null;
    const documentFolder = pageToBackendBridge.toFolderUrl(this.editor.currentFilePath ?? ``);
    return documentFolder ? new URL(src, documentFolder).href : null;
  }

  /**
   * Puts a script in the page, once, with the attributes it was written
   * with. A script written without `async` runs in the order it was put
   * in.
   * @param {import('../../../../parser/script-source.js').DocumentScript} script
   */
  run(script) {
    if (this.running.has(script.src)) return;
    const url = this.url(script.src);
    if (!url) return;
    this.running.add(script.src);
    const element = document.createElement(`script`);
    for (const attribute of tagAttributes(script.openingTag)) {
      element.setAttribute(attribute.name, attribute.value);
    }
    if (!element.hasAttribute(`async`)) element.async = false;
    element.dataset.documentScript = script.src;
    element.src = url;
    document.head.appendChild(element);
  }

  /**
   * The Allow Scripts button: asks the backend again, and shows the dialog
   * when the settings allow scripts, whether the document has any or not.
   */
  async show() {
    await this.refresh();
    if (this.permissions.allowed) await this.choose();
  }

  /**
   * Shows the dialog with the document's scripts. When it is applied, and
   * only then, the backend is given each choice made in it, the scripts
   * removed from its list are taken out of the document and those added to
   * it are put in, and what is allowed now runs. Cancelling the dialog
   * changes nothing.
   */
  async choose() {
    /** @type {import('./script-permissions-modal.js').ScriptsDialogResult | undefined} */
    const result = await this.modal.open({ ...this.permissions, pick: () => this.pick() });
    if (!result) return;
    for (const { src, choice } of result.chosen) {
      await pageToBackendBridge.decideScript(src, choice);
    }
    this.editor.changeScripts(result);
    await this.refresh();
  }

  /**
   * Has the user pick a `.js` file to add as a script, and gives the `src`
   * that names it relative to the document's folder: a script is never
   * named by its full path. A document that has no file yet, or a file on
   * another drive than the document, has no such `src`; the user is told
   * so, and there is nothing to add.
   * @returns {Promise<string | null>}
   */
  async pick() {
    const documentPath = this.editor.currentFilePath;
    if (!documentPath) {
      await pageToBackendBridge.confirmDialog({
        type: `info`,
        title: `Add script`,
        message: `Save the document before adding a script to it.`,
        buttons: [`OK`],
        cancelId: 0,
      });
      return null;
    }
    const picked = await pageToBackendBridge.browseForScript();
    if (!picked?.success || !picked.filePath) return null;
    const src = relativeScriptSource(picked.filePath, documentPath);
    if (!src) {
      await pageToBackendBridge.confirmDialog({
        type: `info`,
        title: `Add script`,
        message: `A script has to be on the same drive as the document.`,
        buttons: [`OK`],
        cancelId: 0,
      });
    }
    return src;
  }
}
