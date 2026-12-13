import type { DbClient } from './db/index.js';
import type { CircleEntity } from '../src/lib/persistence-types.js';
import { pickOrganizationRootId } from '../src/lib/scope-tree.js';

/**
 * Ensure the workspace has a single organization root circle and return it.
 *
 * Shared by server startup and by destructive workspace resets. Keeping the
 * logic in one place matters: a reset that cleared the hierarchy but did not
 * recreate the root would leave `resolveRootScopeId` falling back to the legacy
 * `'root'` sentinel, so every root grant would point at an id that no longer
 * exists once the next restart created a real root.
 *
 * The check-and-create runs under the bootstrap lock because the root is picked
 * deterministically (smallest organization id) and a rollout must not create a
 * duplicate root. A smaller organization root can still exist from an earlier
 * interrupted startup; that case removes the root this call just created.
 */
export async function ensureWorkspaceRoot(db: DbClient): Promise<CircleEntity> {
  return db.withBootstrapLock(async (): Promise<CircleEntity> => {
    const initialCircles = await db.getCircles();
    // Pick the organization root deterministically (smallest id). Selecting by
    // the smallest id makes every instance, REST and the client
    // (`resolveRootScopeId`) converge on the same room namespace.
    const existingRootId = pickOrganizationRootId(initialCircles);
    const existing = existingRootId
      ? initialCircles.find((circle) => circle.id === existingRootId)
      : undefined;
    if (existing) return existing;

    const createdRoot = await db.createCircle({
      name: 'Organization',
      parentId: null,
      nodeType: 'organization',
      color: null,
      size: 1,
      purpose: null,
      missions: null,
      authorityScope: null,
      order: 0,
      assignments: [],
    });
    const afterCreate = await db.getCircles();
    const createdId = pickOrganizationRootId(afterCreate);
    const chosen =
      (createdId ? afterCreate.find((circle) => circle.id === createdId) : undefined) ??
      createdRoot;
    if (chosen.id !== createdRoot.id) {
      // A smaller organization root already existed (for example left by an
      // earlier interrupted startup). Remove the duplicate this process just
      // created: it has no children or grants yet. Under the bootstrap lock
      // this is leftover cleanup, not a live race.
      try {
        await db.deleteCircle(createdRoot.id);
      } catch (cleanupError) {
        console.warn('Failed to remove duplicate organization root:', cleanupError);
      }
    }
    return chosen;
  });
}
