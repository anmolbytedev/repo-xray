import { describe, expect, it } from 'vitest';
import { AnalyzerError } from '../analyzer/types';
import {
  FRIENDLY_FOLDER_PICKER_ERROR,
  FRIENDLY_FOLDER_READ_ERROR,
  FRIENDLY_ZIP_ERROR,
  toFriendlyLocalError,
} from './localErrors';

describe('toFriendlyLocalError', () => {
  it('hides raw showDirectoryPicker browser errors behind a friendly message', () => {
    const rawSecurityErr = new DOMException(
      "Failed to execute 'showDirectoryPicker' on 'Window': Cross origin sub frames aren't allowed to show a file picker.",
      'SecurityError'
    );
    const result = toFriendlyLocalError(rawSecurityErr, 'folder-picker');
    expect(result).toBeInstanceOf(AnalyzerError);
    expect(result.message).toBe(FRIENDLY_FOLDER_PICKER_ERROR);
    expect(result.message).not.toContain('showDirectoryPicker');
    expect(result.message).not.toContain('Cross origin');
  });

  it('returns the friendly message when folder picker is cancelled (AbortError)', () => {
    const abortErr = new DOMException('The user aborted a request.', 'AbortError');
    const result = toFriendlyLocalError(abortErr, 'folder-picker');
    expect(result.message).toBe(FRIENDLY_FOLDER_PICKER_ERROR);
    expect(result.message).not.toContain('aborted');
  });

  it('hides raw zip read exceptions behind a friendly zip message', () => {
    const rawErr = new Error('NotReadableError: The requested file could not be read');
    const result = toFriendlyLocalError(rawErr, 'zip');
    expect(result.code).toBe('INVALID_URL');
    expect(result.message).toBe(FRIENDLY_ZIP_ERROR);
    expect(result.message).not.toContain('NotReadableError');
  });

  it('hides raw folder read exceptions behind a friendly folder-read message', () => {
    const rawErr = new TypeError("Cannot read properties of undefined (reading 'entries')");
    const result = toFriendlyLocalError(rawErr, 'folder-read');
    expect(result.message).toBe(FRIENDLY_FOLDER_READ_ERROR);
    expect(result.message).not.toContain('TypeError');
  });

  it('preserves explicit AnalyzerError messages from local analyzer checks', () => {
    const explicit = new AnalyzerError('INVALID_URL', 'Zip archive "big.zip" exceeds the 50 MB local analysis limit.');
    expect(toFriendlyLocalError(explicit, 'zip')).toBe(explicit);
  });
});
