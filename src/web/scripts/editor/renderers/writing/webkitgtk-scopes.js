/**
 * @fileoverview The rules of the page's `@scope` rules for WebKitGTK 2.52,
 * the webview on Linux, written once more without `@scope`. WebKitGTK 2.52
 * looks for the root of a scope from an element up to the first element
 * that hosts a shadow root, such as a video with controls, an input or a
 * details element, so the rules of a scope around such an element apply
 * neither to it nor to what is in it. The same rules nested in a style
 * rule for the scope's root do. Only the page in that webview loads this
 * module.
 */

/**
 * The selectors of a selector list.
 * @param {string} list
 * @returns {string[]}
 */
function selectorsOf(list) {
  /** @type {string[]} */
  const selectors = [];
  let depth = 0;
  let quote = ``;
  let start = 0;
  for (let index = 0; index < list.length; index++) {
    const character = list[index];
    if (character === `\\`) index++;
    else if (quote) quote = character === quote ? `` : quote;
    else if (character === `"` || character === `'`) quote = character;
    else if (character === `(` || character === `[`) depth++;
    else if (character === `)` || character === `]`) depth--;
    else if (character === `,` && depth === 0) {
      selectors.push(list.slice(start, index).trim());
      start = index + 1;
    }
  }
  selectors.push(list.slice(start).trim());
  return selectors;
}

/**
 * The rules of an `@scope` rule, written to nest in a style rule for the
 * scope's root, where they match what they match in the scope. A selector
 * with `:scope` or `&` in it matches as it is written, on an element in
 * the scope, with `:scope` at the specificity of a pseudo-class. Any other
 * selector is relative to the root, as it is in the scope.
 * @param {CSSRuleList} rules
 * @returns {string}
 */
function nestedInRoot(rules) {
  return [...rules]
    .map((rule) => {
      const text = rule.cssText;
      if (rule instanceof CSSStyleRule) {
        const selectors = selectorsOf(rule.selectorText).map((selector) =>
          /:scope\b|&/.test(selector)
            ? `:is(${selector.replace(/:scope\b/g, `&:is(*, :root)`)}):where(&, & *)`
            : selector,
        );
        return `${selectors.join(`, `)}${text.slice(rule.selectorText.length)}`;
      }
      if (!(rule instanceof CSSGroupingRule) || `start` in rule) return text;
      return `${text.slice(0, text.indexOf(`{`) + 1)} ${nestedInRoot(rule.cssRules)} }`;
    })
    .join(`\n`);
}

/**
 * Whether a style sheet, or one it imports, has an `@import` rule whose
 * style sheet has not loaded.
 * @param {CSSStyleSheet} sheet
 * @returns {boolean}
 */
function hasImportsToLoad(sheet) {
  return [...sheet.cssRules].some(
    (rule) =>
      rule instanceof CSSImportRule && (!rule.styleSheet || hasImportsToLoad(rule.styleSheet)),
  );
}

/**
 * The rules of each `@scope` rule of a style sheet and of the style sheets
 * it imports, those of one scope nested in a style rule for the scope's
 * root, in the layer their style sheet is imported in. A scope with a
 * limit or without a root selector has none.
 * @param {CSSStyleSheet} sheet
 * @returns {string[]}
 */
function rulesOfScopes(sheet) {
  return [...sheet.cssRules].flatMap((rule) => {
    if (rule instanceof CSSImportRule) {
      const rules = rule.styleSheet ? rulesOfScopes(rule.styleSheet) : [];
      return rule.layerName ? rules.map((text) => `@layer ${rule.layerName} { ${text} }`) : rules;
    }
    const { start, end } = /** @type {CSSRule & { start?: string | null, end?: string | null }} */ (
      rule
    );
    if (!(rule instanceof CSSGroupingRule) || !start || end) return [];
    return [`:where(${start}) { ${nestedInRoot(rule.cssRules)} }`];
  });
}

/**
 * Writes the rules of each `@scope` rule of a style sheet, and of the
 * style sheets it imports, once more at the end of the style sheet. They
 * go in the style sheet itself: WebKitGTK does not apply a rule inserted
 * into an imported style sheet until the style sheet importing it changes.
 * A style sheet with imports still to load is done when its element's
 * load event comes.
 * @param {CSSStyleSheet} sheet
 */
function repeatScopedRules(sheet) {
  if (sheet.ownerNode && hasImportsToLoad(sheet)) {
    sheet.ownerNode.addEventListener(`load`, () => repeatScopedRules(sheet), { once: true });
    return;
  }
  for (const rule of rulesOfScopes(sheet)) sheet.insertRule(rule, sheet.cssRules.length);
}

/**
 * Writes the scoped rules of each of the page's style sheets once more,
 * and from then on those of each style element that comes into the page's
 * head or gets new CSS.
 */
export function repeatScopedRulesOfPage() {
  for (const sheet of document.styleSheets) repeatScopedRules(sheet);
  new MutationObserver((records) => {
    /** @type {Set<HTMLStyleElement>} */
    const styles = new Set();
    for (const { target, addedNodes } of records) {
      for (const node of [target, target.parentNode, ...addedNodes]) {
        if (node instanceof HTMLStyleElement) styles.add(node);
      }
    }
    for (const { sheet } of styles) if (sheet) repeatScopedRules(sheet);
  }).observe(document.head, { childList: true, characterData: true, subtree: true });
}
