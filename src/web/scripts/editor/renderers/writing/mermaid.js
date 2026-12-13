/**
 * @fileoverview Mermaid for the writing view: loads mermaid the first time
 * a diagram is drawn, draws each diagram source once, and keeps what it
 * drew of it.
 */

const { pageToBackendBridge } = window;

/**
 * The text of the placeholder shown for a diagram mermaid cannot parse.
 */
export const INVALID_MERMAID = `invalid Mermaid diagram`;

/**
 * Where the page loads mermaid from, relative to the page's own URL, not to
 * the `<base>` an open document gives the page.
 */
const MERMAID_SCRIPT = `../lib/mermaid/mermaid.min.js`;

/**
 * Mermaid, loaded the first time a diagram is drawn.
 * @type {Promise<void> | undefined}
 */
let mermaidLoaded;

/**
 * How many diagrams mermaid has been asked to draw, which numbers the id
 * of each drawing.
 */
let mermaidCount = 0;

/**
 * The SVG mermaid drew of each diagram source it has drawn, or null for
 * source it could not parse.
 * @type {Map<string, string | null>}
 */
const mermaidDiagrams = new Map();

/**
 * Mermaid's drawing of each diagram source it has been asked to draw,
 * done once that source is in `mermaidDiagrams`.
 * @type {Map<string, Promise<void>>}
 */
const mermaidDrawings = new Map();

/**
 * Loads mermaid, once, set to draw only the diagrams it is asked to. When
 * the script does not load, rejects with an Error that says what fetching
 * the script's URL again answers.
 * @returns {Promise<void>}
 */
function loadMermaid() {
  mermaidLoaded ??= new Promise((resolve, reject) => {
    const script = document.createElement(`script`);
    script.src = new URL(MERMAID_SCRIPT, location.href).href;
    script.addEventListener(`load`, () => {
      window.mermaid.initialize({ startOnLoad: false });
      resolve();
    });
    script.addEventListener(`error`, async () => {
      const answer = await fetch(script.src).then(
        (response) =>
          `${response.status} ${response.statusText}, content type ${response.headers.get(`content-type`)}`,
        (error) => String(error),
      );
      reject(new Error(`${script.src} did not load. Fetching it again answers: ${answer}`));
    });
    document.head.appendChild(script);
  });
  return mermaidLoaded;
}

/**
 * Whether an error mermaid threw reports source it cannot parse: the
 * UnknownDiagramError for source of no diagram type it knows, the Error
 * with a `hash` its Jison grammars throw, or the MermaidParseError, with
 * the lexer and parser errors in its `result`, its Langium grammars throw.
 * @param {unknown} error
 * @returns {boolean}
 */
function isMermaidParseError(error) {
  if (!(error instanceof Error)) return false;
  const { hash, result } =
    /** @type {Error & { hash?: unknown, result?: { parserErrors?: unknown } }} */ (error);
  return (
    error.name === `UnknownDiagramError` ||
    (typeof hash === `object` && hash !== null) ||
    Array.isArray(result?.parserErrors)
  );
}

/**
 * Has mermaid, loaded in this page, draw a diagram's source: resolves with
 * the SVG it draws, or null for source it cannot parse, removing the
 * drawing it leaves in the page. Any other error is logged, with the
 * diagram's id and source, and thrown on.
 * @param {string} source
 * @returns {Promise<string | null>}
 */
export async function drawInThisPage(source) {
  mermaidCount += 1;
  const id = `mermaid-${mermaidCount}`;
  try {
    await loadMermaid();
    const { svg } = await window.mermaid.render(id, source);
    return svg;
  } catch (error) {
    document.getElementById(`d${id}`)?.remove();
    if (!isMermaidParseError(error)) {
      console.error(`Mermaid diagram ${id} could not be drawn:`, error, `\nIts source:\n${source}`);
      throw error;
    }
    return null;
  }
}

/**
 * Has a diagram's source drawn, by the app's drawing window when the page
 * has the app's bridge, so that drawing it never holds up this page, and in
 * this page otherwise, and keeps the SVG drawn in `mermaidDiagrams`, or
 * null for source mermaid cannot parse. Any other error is logged, with
 * the diagram's source, and thrown on.
 * @param {string} source
 * @returns {Promise<void>}
 */
async function drawMermaid(source) {
  const drawElsewhere = pageToBackendBridge.drawMermaid;
  if (!drawElsewhere) {
    mermaidDiagrams.set(source, await drawInThisPage(source));
    return;
  }
  const result = await drawElsewhere(source);
  if (`error` in result) {
    console.error(`Mermaid diagram could not be drawn: ${result.error}\nIts source:\n${source}`);
    throw new Error(result.error);
  }
  mermaidDiagrams.set(source, result.svg);
}

/**
 * The SVG mermaid drew of a diagram's source, null for source mermaid
 * cannot parse, or undefined while it has not drawn it.
 * @param {string} source
 * @returns {string | null | undefined}
 */
export function mermaidDiagram(source) {
  return mermaidDiagrams.get(source);
}

/**
 * Mermaid's drawing of a diagram's source, started the first time it is
 * asked for: done once `mermaidDiagram` has the source's result, or failed,
 * with the error logged.
 * @param {string} source
 * @returns {Promise<void>}
 */
export function mermaidDrawing(source) {
  let drawing = mermaidDrawings.get(source);
  if (!drawing) {
    drawing = drawMermaid(source);
    mermaidDrawings.set(source, drawing);
  }
  return drawing;
}
