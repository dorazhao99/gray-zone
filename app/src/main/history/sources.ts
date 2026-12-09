// Builds HistorySources from a kind + path (+ screenshot mode). Shared by
// history ingestion and onboarding.
import type { ScreenshotMode, SourceSelection } from '../../shared/types';
import { ClaudeCodeSource } from './claudeCodeSource';
import { IMessageSource } from './imessageSource';
import { ScreenshotDirSource } from './screenshotDirSource';
import {
  CaptureFolderSource,
  GrayZoneCaptureSource,
  isCaptureFolder,
} from './transcribedCaptureSource';
import type { HistorySource } from './types';

/** Raw image folder, or transcribed capture folders (auto-detected). */
export function screenshotSource(
  dir: string,
  mode: ScreenshotMode = 'auto',
): HistorySource {
  const resolved =
    mode === 'auto' ? (isCaptureFolder(dir) ? 'transcribed' : 'raw') : mode;
  return resolved === 'transcribed'
    ? new CaptureFolderSource(dir)
    : new ScreenshotDirSource(dir);
}

export function sourceFor(sel: SourceSelection): HistorySource {
  switch (sel.kind) {
    case 'claude_code':
      if (!sel.path) throw new Error('Claude Code source needs a folder');
      return new ClaudeCodeSource(sel.path);
    case 'screenshots':
      if (!sel.path) throw new Error('Screenshot source needs a folder');
      return screenshotSource(sel.path, sel.mode);
    case 'grayzone_captures':
      return new GrayZoneCaptureSource();
    case 'imessage':
      return new IMessageSource(sel.path ?? undefined);
  }
}
