/**
 * @fileoverview Math for the writing view: the element showing the math
 * KaTeX makes of a math block's LaTeX.
 */

/**
 * The LaTeX of the placeholder shown for math KaTeX cannot render.
 */
const INVALID_MATH = String.raw`\text{invalid Math LaTeX}`;

/**
 * The HTML of the math KaTeX makes of LaTeX, or of the INVALID_MATH
 * placeholder for LaTeX KaTeX cannot render.
 * @param {string} latex
 * @returns {string}
 */
export function mathHTML(latex) {
  try {
    return window.katex.renderToString(latex, { displayMode: true });
  } catch {
    return window.katex.renderToString(INVALID_MATH, { displayMode: true });
  }
}

/**
 * The math KaTeX makes of LaTeX, not editable, or the INVALID_MATH
 * placeholder for LaTeX KaTeX cannot render.
 * @param {string} latex
 * @returns {HTMLElement}
 */
export function renderedMath(latex) {
  const math = document.createElement(`div`);
  math.className = `md-math`;
  math.contentEditable = `false`;
  math.innerHTML = mathHTML(latex);
  return math;
}
