import { useEffect, useState } from 'react';
import { awareness, onCollaborationReady } from '@/lib/collaboration';

/**
 * Collaboration is initialized by ScopeProvider after child effects run, so a
 * hook mounted on first render can observe `awareness === null`. Re-run when
 * the presence provider becomes ready instead of latching onto the null value.
 */
export function useCollaborationReady(): boolean {
  const [collaborationReady, setCollaborationReady] = useState(() => Boolean(awareness));

  useEffect(() => {
    if (collaborationReady) return;
    if (awareness) {
      setCollaborationReady(true);
      return;
    }
    return onCollaborationReady(() => setCollaborationReady(true));
  }, [collaborationReady]);

  return collaborationReady;
}
