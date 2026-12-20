import { AnalyzerError } from '../analyzer/types';

export type LocalErrorContext = 'folder-picker' | 'folder-read' | 'zip';

export const FRIENDLY_FOLDER_PICKER_ERROR =
  'Folder picker could not open. Try again, or upload a .zip instead.';

export const FRIENDLY_FOLDER_READ_ERROR =
  'Could not read that local folder. Try again, or upload a .zip instead.';

export const FRIENDLY_ZIP_ERROR =
  'Could not read that .zip file. Try again, or select a local folder instead.';

/**
 * Converts unknown browser/file-picker exceptions into user-friendly AnalyzerError instances.
 * Intentional AnalyzerError messages (size limits, empty archive, no supported files) are preserved;
 * raw browser DOMException / Error strings (e.g. "Failed to execute 'showDirectoryPicker'...") are never surfaced.
 */
export function toFriendlyLocalError(err: unknown, context: LocalErrorContext): AnalyzerError {
  if (err instanceof AnalyzerError) {
    return err;
  }

  if (context === 'folder-picker') {
    return new AnalyzerError('NO_SUPPORTED_FILES', FRIENDLY_FOLDER_PICKER_ERROR);
  }
  if (context === 'folder-read') {
    return new AnalyzerError('NO_SUPPORTED_FILES', FRIENDLY_FOLDER_READ_ERROR);
  }
  return new AnalyzerError('INVALID_URL', FRIENDLY_ZIP_ERROR);
}
