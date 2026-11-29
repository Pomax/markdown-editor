/**
 * @fileoverview The image modal: the media modal for images.
 */

import { MediaModal } from '../media/media-modal.js';

/**
 * The modal dialog for inserting or editing an image.
 * @extends {MediaModal}
 */
export class ImageModal extends MediaModal {
  constructor() {
    super(`image`);
  }
}
