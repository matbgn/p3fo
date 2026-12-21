/**
 * Cross-reload handoff for a restore that completed but dropped reminder→task
 * links (the referenced tasks no longer existed).
 *
 * The restore reloads the page to rehydrate every store, which would discard a
 * toast shown before the reload. So the warning is queued here and read once on
 * the next app mount, when the operator can actually see it.
 */
export const PENDING_IMPORT_WARNING_KEY = 'p3fo.pendingImportDroppedTaskLinks';

export function queueImportWarning(droppedCount: number): void {
  if (!Number.isFinite(droppedCount) || droppedCount <= 0) return;
  try {
    sessionStorage.setItem(PENDING_IMPORT_WARNING_KEY, String(droppedCount));
  } catch {
    // sessionStorage can be unavailable (private mode, quota). The count is
    // also in the server log and the API response, so the restore still
    // proceeds; only the post-reload toast is lost.
  }
}

/** Read and clear the queued warning, returning the dropped-link count or null. */
export function takeImportWarning(): number | null {
  try {
    const raw = sessionStorage.getItem(PENDING_IMPORT_WARNING_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(PENDING_IMPORT_WARNING_KEY);
    const count = Number(raw);
    return Number.isFinite(count) && count > 0 ? count : null;
  } catch {
    return null;
  }
}
