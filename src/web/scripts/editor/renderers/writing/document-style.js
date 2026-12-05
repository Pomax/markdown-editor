/**
 * @fileoverview Document styles for the writing view: a document's CSS,
 * scoped to the editor container that shows the document.
 */

let styleScopeCounter = 0;

/**
 * CSS whose rules apply inside the elements a selector matches only.
 * @param {string} css
 * @param {string} scope - The selector of the elements the rules apply in
 * @returns {string}
 */
export function scopedCss(css, scope) {
  return `@scope (${scope}) { ${css} }`;
}

/**
 * Puts CSS in a style element in the page's head, scoped to the editor
 * container, so that its rules apply to the document the container
 * shows only.  Without CSS there is no such element.
 * @param {HTMLElement} container - The editor container
 * @param {string} css
 */
export function applyDocumentStyle(container, css) {
  let style = /** @type {HTMLStyleElement | null} */ (
    document.head.querySelector(`style[data-injected-style]`)
  );
  if (!css) {
    style?.remove();
    return;
  }
  if (!style) {
    style = document.createElement(`style`);
    style.dataset.injectedStyle = `true`;
    document.head.appendChild(style);
  }
  container.dataset.styleScope ||= `${++styleScopeCounter}`;
  style.textContent = scopedCss(css, `.editor[data-style-scope="${container.dataset.styleScope}"]`);
}
