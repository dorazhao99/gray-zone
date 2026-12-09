// What the detector and proposer see: one closed observation window from the
// activity pipeline (main/activity.ts), logged as an `observations` row.
export interface Observation {
  /** observations.id */
  id: number;
  /** Most recent window screenshot in the observation window, if any. */
  imagePath: string | null;
  app: string | null;
  windowTitle: string | null;
  /** observation_windows.id */
  observationWindowId: string;
  /** Stage-1 operations extracted from this window. */
  operations: string[];
  /** The window as rendered for stage 1: captioned actions + on-screen text. */
  windowText: string;
}
