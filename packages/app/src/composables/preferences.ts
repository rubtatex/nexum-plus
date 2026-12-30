/** Per-browser preferences. Storage may be unavailable (private browsing): then nothing is kept. */
export function readPreference(name: string): string | null {
  try {
    return localStorage.getItem(`nexum.${name}`);
  } catch {
    return null;
  }
}

export function writePreference(name: string, value: string): void {
  try {
    localStorage.setItem(`nexum.${name}`, value);
  } catch {
    // The choice still applies until the page is closed.
  }
}
