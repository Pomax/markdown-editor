/**
 * @fileoverview Media for the writing view: the URL an element loads a
 * source through, and what a rendered `<video>` or `<audio>` element gets.
 */

const { pageToBackendBridge } = window;

/**
 * The URL an element loads a source through: the bridge's display URL,
 * which serves a local file through the media protocol, or the source
 * itself where there is no bridge.
 * @param {string} src
 * @returns {string}
 */
export function displaySrc(src) {
  return pageToBackendBridge.toDisplayUrl(src) ?? src;
}

/**
 * Gives a `<video>` or `<audio>` element `controls`, whether or not its
 * tag was written with them. Only the rendered element has them: the
 * markdown keeps the tag as written, and the HTML export, which writes
 * the rendered elements, has them. A click on it opens its edit modal
 * (see `EventHandler.listenForMediaClicks`). A `<video>` gets a `play`
 * event each time it starts loading, so WebKit's controls show their
 * control bar instead of a start button over the video.
 * @param {Editor} editor
 * @param {Element} el
 */
export function setUpMedia(editor, el) {
  if (!(el instanceof HTMLMediaElement)) return;
  el.setAttribute(`controls`, ``);
  editor.eventHandler.listenForMediaClicks(el);
  if (el instanceof HTMLVideoElement) {
    el.addEventListener(`loadstart`, () => el.dispatchEvent(new Event(`play`)));
  }
}
