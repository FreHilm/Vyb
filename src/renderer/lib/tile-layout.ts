// Pure helpers for the tiled agent view (see TiledGrid.tsx).

/** Hard cap on tiles — keeps visible WebGL contexts well under Chromium's
 * ~16-per-page limit. */
export const MAX_TILES = 9;

/** Column count for each row, given n tiles. Rows with fewer tiles stretch
 * their cells to full width. */
export function computeTileRows(n: number): number[] {
  if (n <= 0) return [];
  if (n <= 2) return [n];
  const table: Record<number, number[]> = {
    3: [2, 1],
    4: [2, 2],
    5: [3, 2],
    6: [3, 3],
    7: [3, 2, 2],
    8: [3, 3, 2],
    9: [3, 3, 3],
  };
  return table[Math.min(n, MAX_TILES)];
}

/** View key: `profileId` for a profile's main agent, `profileId|parallelId`
 * for a parallel session — same format App uses for per-view state. */
export function tileKey(profileId: string, parallelId: string | null): string {
  return parallelId ? `${profileId}|${parallelId}` : profileId;
}

export function parseTileKey(key: string): { profileId: string; parallelId: string | null } {
  const i = key.indexOf('|');
  return i === -1
    ? { profileId: key, parallelId: null }
    : { profileId: key.slice(0, i), parallelId: key.slice(i + 1) };
}

/** Badge key used by `hasUpdates` / status maps for a view. */
export function statusKeyForTile(key: string): string {
  const { profileId, parallelId } = parseTileKey(key);
  return parallelId ? `parallel:${parallelId}` : profileId;
}
