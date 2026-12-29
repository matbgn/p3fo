import { useEffect, useState } from 'react';
import { awareness } from '@/lib/collaboration';
import { useUserSettings } from '@/hooks/useUserSettings';
import { useViewNavigation } from "@/hooks/useView";
import { useCollaborationReady } from '@/hooks/useCollaborationReady';
import { mergeAwarenessUser, pickPresenceColor, readAwarenessCursorIdentity } from '@/lib/board-presence';

// Define the cursor state structure
export type CursorState = {
    x: number;
    y: number;
    user: {
        name: string;
        color: string;
    };
    view?: string;
};


export const useCursors = () => {
    const [cursors, setCursors] = useState<Map<number, CursorState>>(new Map());
    const { userSettings } = useUserSettings();
    const { view } = useViewNavigation();
    const [userColor] = useState(pickPresenceColor);
    const collaborationReady = useCollaborationReady();

    useEffect(() => {
        // Early exit if awareness is not available (browser-only mode)
        if (!awareness) {
            return;
        }

        // Set local user state while preserving fields published by the board
        // presence hook (userId) and any previously chosen color. The avatar is
        // intentionally left out of awareness to avoid rebroadcasting it on
        // every cursor update.
        const existingUser = (awareness.getLocalState()?.user || {}) as Record<string, unknown>;
        const nextUser = mergeAwarenessUser(existingUser, {
            name: userSettings.username,
            color: userColor,
        });
        delete nextUser.logo;
        awareness.setLocalStateField('user', nextUser);
        awareness.setLocalStateField('view', view);

        // Throttle cursor broadcasts: awareness updates rebroadcast the whole
        // local state to every peer, so a raw mousemove listener is too noisy.
        const CURSOR_BROADCAST_INTERVAL_MS = 50;
        let lastBroadcastAt = 0;
        let pendingCursor: { x: number; y: number } | null = null;
        let flushTimer: ReturnType<typeof setTimeout> | null = null;
        const publishCursor = () => {
            if (!pendingCursor) return;
            const cursor = pendingCursor;
            pendingCursor = null;
            lastBroadcastAt = Date.now();
            awareness.setLocalStateField('mouseCursor', cursor);
        };
        const handleMouseMove = (e: MouseEvent) => {
            pendingCursor = { x: e.clientX, y: e.clientY };
            const elapsed = Date.now() - lastBroadcastAt;
            if (elapsed >= CURSOR_BROADCAST_INTERVAL_MS) {
                if (flushTimer) {
                    clearTimeout(flushTimer);
                    flushTimer = null;
                }
                publishCursor();
            } else if (!flushTimer) {
                flushTimer = setTimeout(() => {
                    flushTimer = null;
                    publishCursor();
                }, CURSOR_BROADCAST_INTERVAL_MS - elapsed);
            }
        };

        // Handle awareness updates
        const handleAwarenessUpdate = () => {
            const newCursors = new Map<number, CursorState>();

            awareness.getStates().forEach((state, clientId) => {
                if (clientId === awareness.clientID) return; // Ignore self

                const fields = readAwarenessCursorIdentity(state);
                const cursor = state.mouseCursor;
                if (
                    cursor &&
                    fields &&
                    fields.name &&
                    typeof cursor.x === 'number' &&
                    typeof cursor.y === 'number'
                ) {
                    newCursors.set(clientId, {
                        x: cursor.x,
                        y: cursor.y,
                        user: { name: fields.name, color: fields.color },
                        view: typeof state.view === 'string' && state.view.length <= 32 ? state.view : undefined,
                    });
                }
            });

            setCursors(newCursors);
        };

        window.addEventListener('mousemove', handleMouseMove);
        awareness.on('change', handleAwarenessUpdate);

        // Clean up on unmount
        return () => {
            if (flushTimer) clearTimeout(flushTimer);
            window.removeEventListener('mousemove', handleMouseMove);
            awareness.off('change', handleAwarenessUpdate);
        };
    }, [userSettings.username, userColor, view, collaborationReady]);

    return cursors;
};
