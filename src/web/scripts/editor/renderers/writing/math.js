/**
 * @fileoverview Math for the writing view: the element showing the math
 * KaTeX makes of a math block's LaTeX.
 */

/**
 * The factor the size of KaTeX's math is multiplied by.
 */
const MATH_SCALE = 0.85;

/**
 * The LaTeX of the placeholder shown for math KaTeX cannot render.
 */
const INVALID_MATH = String.raw`\text{invalid Math LaTeX}`;

/**
 * The math KaTeX makes of LaTeX, not editable, at `MATH_SCALE` of the text
 * size, or the INVALID_MATH placeholder for LaTeX KaTeX cannot render.
 * @param {string} latex
 * @returns {HTMLElement}
 */
export function renderedMath(latex) {
  const math = document.createElement(`div`);
  math.className = `md-math`;
  math.contentEditable = `false`;
  math.style.fontSize = `${MATH_SCALE}em`;
  try {
    window.katex.render(latex, math, { displayMode: true });
  } catch {
    window.katex.render(INVALID_MATH, math, { displayMode: true });
  }
  return math;
}
