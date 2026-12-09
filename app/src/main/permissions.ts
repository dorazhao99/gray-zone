// macOS privacy permissions needed by the observer (Screen Recording) and the
// computer-use executor (Accessibility). In dev these attach to Electron /
// your terminal, not "Gray Zone".
import { shell, systemPreferences } from 'electron';

export function checkPermissions(prompt = false) {
  if (process.platform !== 'darwin')
    return { screen: 'granted', accessibility: true };
  const screen = systemPreferences.getMediaAccessStatus('screen');
  const accessibility = systemPreferences.isTrustedAccessibilityClient(prompt);
  if (prompt && screen !== 'granted') {
    void shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    );
  }
  return { screen, accessibility };
}
