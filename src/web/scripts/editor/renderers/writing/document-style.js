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
 * Puts CSS in a style element of the editor container's own in the
 * page's head, scoped to that container, so that its rules apply to the
 * document the container shows only.  Without CSS the container has no
 * such element.  The element is left as it is when it already holds the
 * CSS, and the elements of containers that are gone are removed.
 * @param {HTMLElement} container - The editor container
 * @param {string} css
 */
export function applyDocumentStyle(container, css) {
  container.dataset.styleScope ||= `${++styleScopeCounter}`;
  const scope = container.dataset.styleScope;
  for (const element of document.head.querySelectorAll(`style[data-injected-style]`)) {
    const owner = /** @type {HTMLElement} */ (element).dataset.styleScope;
    if (!document.querySelector(`.editor[data-style-scope="${owner}"]`)) element.remove();
  }
  let style = /** @type {HTMLStyleElement | null} */ (
    document.head.querySelector(`style[data-injected-style][data-style-scope="${scope}"]`)
  );
  if (!css) {
    style?.remove();
    return;
  }
  if (!style) {
    style = document.createElement(`style`);
    style.dataset.injectedStyle = `true`;
    style.dataset.styleScope = scope;
    document.head.appendChild(style);
  }
  const scoped = scopedCss(css, `.editor[data-style-scope="${scope}"]`);
  if (style.textContent !== scoped) style.textContent = scoped;
}
