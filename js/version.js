// Bump both when you ship. The script version must match SCRIPT_VERSION in apps-script/Code.gs.
export const APP_VERSION = '2026-12-20.6';
export const EXPECTED_SCRIPT_VERSION = '2026-12-20.6';
export const UPDATE_STEPS = 'In Apps Script paste the latest Code.gs and press Ctrl+S, then Deploy > Manage deployments > pencil icon > Version: New version > Deploy.';

// 'ok', 'old' (script older than the app expects), 'unknown' (script too old to report a version) or 'newer'.
export function compareScript(reported) {
  if (!reported) return 'unknown';
  if (reported === EXPECTED_SCRIPT_VERSION) return 'ok';
  return reported < EXPECTED_SCRIPT_VERSION ? 'old' : 'newer';
}
