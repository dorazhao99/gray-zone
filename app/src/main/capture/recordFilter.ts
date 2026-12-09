import {
  DEFAULT_RECORDER_SETTINGS,
  PROTECTED_BUNDLE_IDS,
  type BridgeEvent,
  type RecorderSettings,
} from './protocol';

export const PROTECTED_BUNDLE_ID_SET = new Set<string>(PROTECTED_BUNDLE_IDS);

export function recordFilter(
  event: BridgeEvent,
  settings: RecorderSettings = DEFAULT_RECORDER_SETTINGS,
): CaptureDisposition {
  const bundleId = event.target?.bundleId?.toLowerCase();
  if (bundleId) {
    if (PROTECTED_BUNDLE_ID_SET.has(bundleId)) {
      return { action: 'suppress', reason: `protected bundle: ${bundleId}` };
    }

    const appDisposition = appRecordingDisposition(bundleId, settings);
    if (appDisposition.action === 'suppress') return appDisposition;
  }

  if (isExcludedAppName(event.target?.appName, settings)) {
    return {
      action: 'suppress',
      reason: `app excluded: ${event.target?.appName}`,
    };
  }

  switch (event.type) {
    case 'keyboard.text_input':
    case 'keyboard.submit':
    case 'keyboard.shortcut':
    case 'keyboard.key_up':
    case 'window.changed':
    case 'mouse.drag':
    case 'mouse.click':
    case 'mouse.context_menu':
    case 'mouse.up':
    case 'mouse.scroll':
      return { action: 'capture' };
    case 'bridge.started':
    case 'bridge.stopped':
      return { action: 'suppress', reason: 'lifecycle event' };
  }
}

function appRecordingDisposition(
  bundleId: string,
  settings: RecorderSettings,
): CaptureDisposition {
  const includedBundleIds = new Set(
    settings.appRecording.includedBundleIds.map((entry) => entry.toLowerCase()),
  );
  const excludedBundleIds = new Set(
    settings.appRecording.excludedBundleIds.map((entry) => entry.toLowerCase()),
  );

  if (
    settings.appRecording.mode === 'only-included' &&
    !includedBundleIds.has(bundleId)
  ) {
    return { action: 'suppress', reason: `app not included: ${bundleId}` };
  }

  if (
    settings.appRecording.mode === 'all-except-excluded' &&
    excludedBundleIds.has(bundleId)
  ) {
    return { action: 'suppress', reason: `app excluded: ${bundleId}` };
  }

  return { action: 'capture' };
}

export type CaptureDisposition =
  | { action: 'capture' }
  | { action: 'suppress'; reason: string };

export function isExcludedAppName(
  appName: string | undefined,
  settings: RecorderSettings,
): boolean {
  if (!appName) return false;
  const name = appName.toLowerCase();
  return (settings.appRecording.excludedAppNames ?? []).some(
    (entry) => entry.toLowerCase() === name,
  );
}
