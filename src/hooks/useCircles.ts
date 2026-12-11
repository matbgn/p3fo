import * as React from "react";
import { eventBus } from "@/lib/events";
import { CircleEntity, CircleNodeType, CircleNodeModifier } from "@/lib/persistence-types";
import { isCollaborationEnabled, initializeCollaboration, onCollaborationReady, ensureCircleScopeRooms, transactResource, yCircles } from "@/lib/collaboration";
import { PERSISTENCE_CONFIG } from "@/lib/persistence-config";
import { getPersistenceAdapter } from "@/lib/persistence-factory";

// Module-level state for circles
let circles: CircleEntity[] = [];

/**
 * Circle ids this client has actually observed in the Yjs aggregate. A circle
 * that is absent from Yjs but was never seen there is still REST-backed (it was
 * loaded before collaboration connected, or it is a path-only ancestor we cannot
 * read), so it must be preserved. A circle we have seen that then disappears was
 * deleted by a peer, so it must be dropped — otherwise a stale local copy would
 * resurrect it on the next `syncCirclesToYjs`.
 */
const circlesSeenInYjs = new Set<string>();

const subscribeToCirclesSnapshot = (callback: () => void): (() => void) => {
  const handler = () => callback();
  eventBus.subscribe('circlesChanged', handler);
  return () => eventBus.unsubscribe('circlesChanged', handler);
};

export const getCirclesSnapshot = (): CircleEntity[] => circles;

/**
 * Cheap read-only circle subscription for components rendered many times
 * (for example a role badge on every task card). Unlike `useCircles`, this
 * does not create a Yjs observer per instance; it relies on the nearest
 * `useCircles` instance to keep the module-level state current.
 */
export const useCirclesSnapshot = (): CircleEntity[] => React.useSyncExternalStore(
  subscribeToCirclesSnapshot,
  getCirclesSnapshot,
  getCirclesSnapshot,
);

// Sync circles to Yjs for real-time collaboration
const syncCirclesToYjs = () => {
  // Try to initialize if not already enabled (e.g. after HMR or lazy load)
  if (!isCollaborationEnabled()) {
    initializeCollaboration();
  }

  if (!isCollaborationEnabled()) return;
  transactResource('circles', () => {
    const currentIds = Array.from(yCircles.keys()) as string[];
    const newIds = circles.map(c => c.id);
    // Remove deleted circles
    currentIds.forEach(id => {
      if (!newIds.includes(id)) {
        yCircles.delete(id);
      }
    });
    // Add/update circles
    circles.forEach(circle => {
      const existing = yCircles.get(circle.id) as CircleEntity | undefined;
      if (!existing || JSON.stringify(existing) !== JSON.stringify(circle)) {
        yCircles.set(circle.id, circle);
      }
    });
  });
};

// Helper to convert raw API response to CircleEntity with proper types
const parseCircleEntity = (data: unknown): CircleEntity => {
  const raw = data as Record<string, unknown>;
  return {
    id: raw.id as string,
    name: raw.name as string,
    parentId: (raw.parentId as string) || null,
    nodeType: raw.nodeType as CircleNodeType,
    modifier: raw.modifier as CircleNodeModifier | undefined,
    color: raw.color as string | undefined,
    size: raw.size as number | undefined,
    purpose: (raw.purpose as string | undefined) || (raw.description as string | undefined),
    missions: (raw.missions as string | undefined) || (raw.accountabilities as string | undefined),
    authorityScope: (raw.authorityScope as string | undefined) || (raw.domains as string | undefined),
    order: raw.order as number | undefined,
    assignments: raw.assignments as import("@/lib/persistence-types").RoleAssignment[] | undefined,
    createdAt: raw.createdAt as string,
    updatedAt: raw.updatedAt as string,
  };
};

// Browser-only persistence helpers
const saveCirclesToBrowser = async () => {
  try {
    const adapter = await getPersistenceAdapter();
    await adapter.importCircles(circles);
  } catch (error) {
    console.error("Error saving circles to browser persistence:", error);
  }
};

// Load circles
const loadCircles = async (): Promise<CircleEntity[]> => {
  try {
    // In browser-only mode, load from localStorage persistence
    if (PERSISTENCE_CONFIG.FORCE_BROWSER) {
      const adapter = await getPersistenceAdapter();
      circles = await adapter.listCircles();
      eventBus.publish("circlesChanged");
      return circles;
    }

    // Always fetch the authoritative circle list once. Circles are the
    // navigation tree itself: the per-scope rooms only carry the readable
    // circles, while a path may include an ancestor the user cannot read. Those
    // ancestors are kept local-only by the routing layer, so a Yjs-only shortcut
    // here could drop them and break the scope breadcrumb. The REST list is then
    // synced into the readable rooms for live collaboration.
    const response = await fetch("/api/circles");
    if (!response.ok) {
      throw new Error(`Failed to load circles: ${response.statusText}`);
    }
    const data = await response.json();
    circles = (data as unknown[]).map(parseCircleEntity);
    eventBus.publish("circlesChanged");
    // Sync loaded circles to Yjs for other clients
    syncCirclesToYjs();
    return circles;
  } catch (error) {
    console.error("Error loading circles:", error);
    return [];
  }
};

// Create a new circle
const createCircle = async (input: Partial<CircleEntity>): Promise<CircleEntity | null> => {
  try {
    const now = new Date().toISOString();
    const newCircle: CircleEntity = {
      id: input.id || crypto.randomUUID(),
      name: input.name || "New Circle",
      parentId: input.parentId ?? null,
      nodeType: input.nodeType || "circle",
      modifier: input.modifier,
      color: input.color,
      size: input.size ?? 1,
      purpose: input.purpose,
      missions: input.missions,
      authorityScope: input.authorityScope,
      order: input.order,
      assignments: input.assignments,
      createdAt: input.createdAt || now,
      updatedAt: input.updatedAt || now,
    };

    if (PERSISTENCE_CONFIG.FORCE_BROWSER) {
      circles = [...circles, newCircle];
      eventBus.publish("circlesChanged");
      await saveCirclesToBrowser();
      return newCircle;
    }

    const response = await fetch("/api/circles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw new Error(`Failed to create circle: ${response.statusText}`);
    }
    const created = parseCircleEntity(await response.json());
    circles = [...circles, created];
    eventBus.publish("circlesChanged");
    // The access snapshot predates this circle, so its room was never computed.
    // Connect it before syncing the write, otherwise the creation lands in the
    // local-only fallback and peers never receive it from this room.
    ensureCircleScopeRooms([created]);
    syncCirclesToYjs();
    return created;
  } catch (error) {
    console.error("Error creating circle:", error);
    return null;
  }
};

// Update an existing circle
const updateCircle = async (
  id: string,
  data: Partial<CircleEntity>
): Promise<CircleEntity | null> => {
  try {
    if (PERSISTENCE_CONFIG.FORCE_BROWSER) {
      const index = circles.findIndex(c => c.id === id);
      if (index === -1) {
        console.warn("Update circle: not found", id);
        return null;
      }
      const updated = { ...circles[index], ...data, updatedAt: new Date().toISOString() };
      circles = circles.map(c => (c.id === id ? updated : c));
      eventBus.publish("circlesChanged");
      await saveCirclesToBrowser();
      return updated;
    }

    const response = await fetch(`/api/circles/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!response.ok) {
      if (response.status === 404) {
        console.error("Circle not found:", id);
        return null;
      }
      throw new Error(`Failed to update circle: ${response.statusText}`);
    }
    const updatedCircle = parseCircleEntity(await response.json());
    circles = circles.map((c) => (c.id === id ? updatedCircle : c));
    eventBus.publish("circlesChanged");
    syncCirclesToYjs();
    return updatedCircle;
  } catch (error) {
    console.error("Error updating circle:", error);
    return null;
  }
};

// Delete a circle (and its descendants)
const deleteCircle = async (id: string): Promise<boolean> => {
  try {
    // Remove the circle and all descendants from local state regardless of mode
    const idsToRemove = new Set<string>();
    const collectDescendants = (parentId: string) => {
      idsToRemove.add(parentId);
      circles
        .filter((c) => c.parentId === parentId)
        .forEach((c) => { collectDescendants(c.id); });
    };
    collectDescendants(id);
    circles = circles.filter((c) => !idsToRemove.has(c.id));
    eventBus.publish("circlesChanged");

    if (PERSISTENCE_CONFIG.FORCE_BROWSER) {
      await saveCirclesToBrowser();
      return true;
    }

    const response = await fetch(`/api/circles/${id}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      throw new Error(`Failed to delete circle: ${response.statusText}`);
    }
    syncCirclesToYjs();
    return true;
  } catch (error) {
    console.error("Error deleting circle:", error);
    return false;
  }
};

// Clear all circles
const clearAllCircles = async (): Promise<boolean> => {
  try {
    circles = [];
    eventBus.publish("circlesChanged");

    if (PERSISTENCE_CONFIG.FORCE_BROWSER) {
      await saveCirclesToBrowser();
      return true;
    }

    const response = await fetch("/api/circles/clear", {
      method: "POST",
    });
    if (!response.ok) {
      throw new Error(`Failed to clear circles: ${response.statusText}`);
    }
    syncCirclesToYjs();
    return true;
  } catch (error) {
    console.error("Error clearing circles:", error);
    return false;
  }
};

// Helper: Get root circles (no parent)
const getRootCircles = (): CircleEntity[] => {
  return circles.filter((c) => c.parentId === null);
};

// Helper: Get children of a circle
const getChildrenOf = (parentId: string): CircleEntity[] => {
  return circles.filter((c) => c.parentId === parentId);
};

// Helper: Build hierarchical tree structure for D3
export interface CircleTreeNode {
  id: string;
  name: string;
  nodeType: CircleNodeType;
  modifier?: CircleNodeModifier;
  color?: string;
  size: number;
  purpose?: string;
  missions?: string;
  authorityScope?: string;
  assignments?: import("@/lib/persistence-types").RoleAssignment[];
  children?: CircleTreeNode[];
  // D3 computed properties (added by pack layout)
  x?: number;
  y?: number;
  r?: number;
  depth?: number;
  parent?: CircleTreeNode | null;
}

const buildCircleTree = (parentId: string | null = null): CircleTreeNode[] => {
  const children = parentId === null ? getRootCircles() : getChildrenOf(parentId);
  return children
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((circle) => ({
      id: circle.id,
      name: circle.name,
      nodeType: circle.nodeType,
      modifier: circle.modifier,
      color: circle.color,
      size: circle.size ?? 1,
      purpose: circle.purpose,
      missions: circle.missions,
      authorityScope: circle.authorityScope,
      assignments: circle.assignments,
      children: buildCircleTree(circle.id),
    }));
};

// Initialize circles on module load (browser only — skip in Node/test envs)
if (typeof window !== 'undefined') {
  loadCircles();
}

// `loadCircles()` resolves before collaboration is enabled, so seed the
// REST-loaded circles again once the scope and resource rooms exist.
onCollaborationReady(syncCirclesToYjs);

/**
 * React hook for managing circles state.
 * Provides CRUD operations and hierarchical tree building for D3 visualization.
 */
export function useCircles() {
  const [, setForceRender] = React.useState({});
  const [circlesVersion, setCirclesVersion] = React.useState(0);

  // Initialize collaboration on mount
  React.useEffect(() => {
    initializeCollaboration();
  }, []);

  // Subscribe to circles changes (local eventBus + remote Yjs)
  React.useEffect(() => {
    const onCirclesChanged = () => {
      setForceRender({});
      setCirclesVersion((v) => v + 1);
    };
    eventBus.subscribe("circlesChanged", onCirclesChanged);
    return () => {
      eventBus.unsubscribe("circlesChanged", onCirclesChanged);
    };
  }, []);

  // Subscribe to Yjs changes (remote clients)
  React.useEffect(() => {
    // Subscribe unconditionally. Collaboration only becomes enabled after the
    // access model loads, so a one-shot `isCollaborationEnabled()` guard here
    // would skip attaching forever and remote circle updates would never arrive.
    // Seeding/observing is a no-op until the aggregate rooms exist.
    syncCirclesToYjs();

    const observer = () => {
      if (!isCollaborationEnabled()) return;
      // Deep-clone Yjs values to plain objects so downstream code
      // (React, BlockNote, persistence) receives plain strings.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fromYjs = (Array.from(yCircles.values()) as any[]).map(v => {
        if (v && typeof v.toJSON === "function") {
          return v.toJSON();
        }
        // Fallback for plain objects stored without YMap wrapping
        return JSON.parse(JSON.stringify(v));
      }) as CircleEntity[];

      // An empty room can mean "not synced yet", not "everything was deleted";
      // never wipe the REST-loaded list on an empty update.
      if (fromYjs.length === 0) return;

      // A circle the user cannot read is never in a connected room: it is a
      // path-only ancestor kept locally. Preserve those, but let a real remote
      // delete propagate. Room connectivity alone is NOT proof the row is in
      // Yjs: `loadCircles()` runs before collaboration connects and is not
      // re-run, so a readable circle can be REST-backed while its room is
      // connected. Keying preservation on "seen in Yjs" (not on connectivity)
      // keeps those circles and still drops a row a peer deleted.
      const yjsIds = new Set(fromYjs.map((c) => c.id));
      for (const id of yjsIds) circlesSeenInYjs.add(id);
      const localOnly = circles.filter(
        (c) => !yjsIds.has(c.id) && !circlesSeenInYjs.has(c.id),
      );
      circles = localOnly.length > 0 ? [...fromYjs, ...localOnly] : fromYjs;
      eventBus.publish("circlesChanged");
    };

    yCircles.observe(observer);
    return () => {
      yCircles.unobserve(observer);
    };
  }, []);

  return {
    // Raw circles array
    circles,
    circlesVersion,

    // CRUD operations
    loadCircles,
    createCircle,
    updateCircle,
    deleteCircle,
    clearAllCircles,

    // Hierarchy helpers
    getRootCircles,
    getChildrenOf,
    buildCircleTree,

    // Utility: Get a single circle by ID
    getCircleById: React.useCallback((id: string): CircleEntity | undefined => {
      return circles.find((c) => c.id === id);
    }, []),

    // Utility: Reparent a circle
    reparentCircle: React.useCallback(
      async (circleId: string, newParentId: string | null): Promise<boolean> => {
        // Prevent circular references
        if (circleId === newParentId) return false;

        // Check if newParentId is a descendant of circleId
        if (newParentId !== null) {
          let current = circles.find((c) => c.id === newParentId);
          while (current) {
            if (current.parentId === circleId) {
              console.error("Cannot reparent: would create circular reference");
              return false;
            }
            current = current.parentId
              ? circles.find((c) => c.id === current!.parentId)
              : undefined;
          }
        }

        const result = await updateCircle(circleId, { parentId: newParentId });
        return result !== null;
      },
      []
    ),
  };
}
