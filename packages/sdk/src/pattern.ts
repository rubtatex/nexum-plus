/**
 * How a device wants to be fed when a pattern is played on one of its capabilities. Only for hardware that
 * takes several points at once: without it, the server plays patterns on any `level` or `position` with
 * ordinary commands.
 */
export interface PatternSupport {
  /**
   * Milliseconds. For a `level`, the exact length of every point. For a `position`, the shortest move:
   * points closer than that are skipped.
   */
  stepMs: number;
  /** How many points each call to `play` receives. */
  pointsPerFrame: number;
  /**
   * Other numeric capabilities of the device whose value can change along with this one: the frequency of
   * each pulse. Their ranges and limits are those they already have.
   */
  with?: string[];
}

export interface FramePoint {
  /** On a step of the capability, and within every limit. */
  value: number;
  /** For a `level`, how long to hold it: always `stepMs`. For a `position`, how long to take to get there. */
  durationMs: number;
  /**
   * One value per capability of `with`: what the pattern says, otherwise what that capability has. Absent
   * when nobody knows it.
   */
  with: Record<string, number>;
}

/** The next moments of a pattern. The following frame comes when this one is over. */
export interface PatternFrame {
  capability: string;
  points: FramePoint[];
}
