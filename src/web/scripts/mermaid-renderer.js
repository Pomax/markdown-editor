/**
 * @fileoverview The page of the hidden window that draws mermaid diagrams
 * for the document's page, in a webview of its own, so that drawing them
 * never holds up the document's page: it draws each diagram source it is
 * asked to with mermaid, and posts back the SVG, null for source mermaid
 * cannot parse, or the error that kept it from drawing.
 */

import { drawInThisPage } from './editor/renderers/writing/mermaid.js';

const { invoke } = /** @type {any} */ (window).__TAURI_INTERNALS__;

/**
 * Draws a diagram's source and posts the outcome back under its id.
 * @param {number} id
 * @param {string} source
 */
async function drawDiagram(id, source) {
  try {
    invoke(`mermaid_drawn`, { id, result: { svg: await drawInThisPage(source) } });
  } catch (error) {
    invoke(`mermaid_drawn`, { id, result: { error: String(error) } });
  }
}

/** @type {any} */ (window).drawDiagram = drawDiagram;
invoke(`mermaid_renderer_ready`);
