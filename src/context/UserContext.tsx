import React, { createContext, useContext, useEffect, useState, ReactNode, useRef, useCallback } from 'react';
import * as Y from 'yjs';
import Cookies from 'js-cookie';
import { getRandomUsername } from '@/lib/username-generator';
import { getPersistenceAdapter } from '@/lib/persistence-factory';
import { UserSettingsEntity } from '@/lib/persistence-types';
import { eventBus } from '@/lib/events';
import { PERSISTENCE_CONFIG } from '@/lib/persistence-config';
import { isPkceEnabled, resolvePkceUserId } from '@/lib/auth/pkce';
import { probeAuthSession } from '@/lib/auth/login-redirect';
import { isPublicVoteRoute } from '@/lib/public-vote-route';

import { UserContext, UserContextType } from './UserContextDefinition';

const USER_ID_COOKIE_NAME = 'p3fo_user_id';
const COOKIE_EXPIRY_DAYS = 365 * 10; // 10 years

export const UserProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [userId, setUserId] = useState<string | null>(null);
    const [userSettings, setUserSettings] = useState<UserSettingsEntity | null>(null);
    const [loading, setLoading] = useState(true);
    const pendingUpdatesRef = useRef<Set<string>>(new Set());
    const lastUpdateTimestampRef = useRef<Record<string, number>>({});
    const lastOwnUpdateRef = useRef<number>(0);

    // Refresh user settings from persistence
    const refreshUserSettings = useCallback(async () => {
        if (!userId) {
            console.warn('Cannot refresh settings: no user ID');
            return;
        }

        try {
            const adapter = await getPersistenceAdapter();
            const settings = await adapter.getUserSettings(userId);
            if (settings) {
                setUserSettings(prev => {
                    if (!prev) return settings;
                    const pending = pendingUpdatesRef.current;
                    const merged = { ...settings } as Record<string, unknown>;
                    Object.keys(prev).forEach(key => {
                        if (pending.has(key)) {
                            merged[key] = prev[key as keyof UserSettingsEntity];
                        }
                    });
                    return merged as unknown as UserSettingsEntity;
                });
            }
        } catch (error) {
            console.error('Error refreshing user settings:', error);
        }
    }, [userId]);

    // Initialize user identity and settings
    useEffect(() => {
        const initializeUser = async () => {
            try {
                // Check for existing user ID in cookie
                let currentUserId = Cookies.get(USER_ID_COOKIE_NAME);

                // If no cookie exists, check localStorage (legacy/migration) or generate new
                if (!currentUserId) {
                    // Check legacy localStorage ID
                    const legacyId = localStorage.getItem('p3fo_user_id');

                    if (legacyId) {
                        console.log('Found legacy user ID in localStorage:', legacyId);
                        currentUserId = legacyId;
                    } else {
                        currentUserId = crypto.randomUUID();
                        console.log('Generated new user ID:', currentUserId);
                    }

                    // Sync to cookie
                    Cookies.set(USER_ID_COOKIE_NAME, currentUserId, { expires: COOKIE_EXPIRY_DAYS });
                    // Sync to localStorage (ensure it's there for consistency)
                    localStorage.setItem('p3fo_user_id', currentUserId);
                }

                const adapter = await getPersistenceAdapter();
                const publicVoteRoute = isPublicVoteRoute();

                if (publicVoteRoute) {
                    // Public vote/moderation pages are anonymous. Never touch the
                    // authenticated user-settings endpoints here: in OIDC mode the
                    // adapter would 401 and hard-redirect the visitor to /auth/login,
                    // breaking capability links.
                    setUserId(currentUserId);
                    setLoading(false);
                    return;
                }

                if (adapter.mode === 'browser' && isPkceEnabled()) {
                    const pkceUserId = await resolvePkceUserId();
                    if (!pkceUserId) {
                        setLoading(false);
                        return;
                    }
                    currentUserId = pkceUserId;
                } else if (adapter.mode === 'http') {
                    // Shared bootstrap with HttpApiPersistence.ensureAuth: the
                    // same probe applies the OIDC redirect, public-route guard
                    // and returns the canonical user id.
                    const probe = await probeAuthSession(PERSISTENCE_CONFIG.API_URL, currentUserId);
                    if (probe.redirectedToLogin) {
                        setLoading(false);
                        return;
                    }
                    if (probe.ok && probe.userId) currentUserId = probe.userId;
                }

                setUserId(currentUserId);

                // Load user settings from persistence
                let settings = await adapter.getUserSettings(currentUserId);

                // If no settings exist, create default settings with random username
                if (!settings) {
                    const defaultSettings: Partial<UserSettingsEntity> = {
                        userId: currentUserId,
                        username: getRandomUsername(),
                        logo: '',
                        hasCompletedOnboarding: false,
                        workload: 60,
                        splitTime: '13:00',
                    };

                    settings = await adapter.updateUserSettings(currentUserId, defaultSettings);
                    console.log('Created default user settings:', settings);
                }

                setUserSettings(settings);
            } catch (error) {
                console.error('Error initializing user:', error);
            } finally {
                setLoading(false);
            }
        };

        initializeUser();
    }, []);

    // Listen for external settings changes and reload
    useEffect(() => {
        const handleSettingsChanged = async () => {
            if (!userId) return;
            // Skip refresh if this event was likely triggered by our own update within the last 500ms
            if (Date.now() - lastOwnUpdateRef.current < 500) {
                return;
            }
            await refreshUserSettings();
        };

        eventBus.subscribe('userSettingsChanged', handleSettingsChanged);

        return () => {
            eventBus.unsubscribe('userSettingsChanged', handleSettingsChanged);
        };
    }, [userId, refreshUserSettings]);

    // Listen for Yjs user settings changes
    useEffect(() => {
        if (!userId) return;

        import('@/lib/collaboration').then(({ yUserSettings, isCollaborationEnabled }) => {
            if (!isCollaborationEnabled()) return;

            const handleYjsChange = (event: Y.YMapEvent<unknown>) => {
                if (event.transaction.local) return;

                // Check if our user was updated
                if (event.keysChanged && event.keysChanged.has(userId)) {
                    console.log('UserContext: Received Yjs update for current user');
                    refreshUserSettings();
                }
            };

            yUserSettings.observe(handleYjsChange);

            // Cleanup fn
            return () => yUserSettings.unobserve(handleYjsChange);
        });
    }, [userId, refreshUserSettings]);

    // Update user settings
    const updateUserSettings = useCallback(async (patch: Partial<UserSettingsEntity>) => {
        if (!userId) {
            throw new Error('Cannot update settings: no user ID');
        }

        const now = Date.now();
        // Optimistic update using functional form to avoid stale closure
        Object.keys(patch).forEach(key => {
            pendingUpdatesRef.current.add(key);
            lastUpdateTimestampRef.current[key] = now;
        });

        setUserSettings(prev => (prev ? { ...prev, ...patch } : null));

        try {
            const adapter = await getPersistenceAdapter();
            const updated = await adapter.updateUserSettings(userId, patch);
            setUserSettings(updated);

            // Record own update timestamp so listeners can skip self-triggered events
            lastOwnUpdateRef.current = Date.now();

            // Emit event so other components can refresh
            eventBus.publish('userSettingsChanged');

            // Sync to Yjs
            import('@/lib/collaboration').then(({ yUserSettings, isCollaborationEnabled, transactResource }) => {
                if (isCollaborationEnabled()) {
                    transactResource('userSettings', () => {
                        yUserSettings.set(userId, updated);
                    });
                }
            });

        } catch (error) {
            console.error('Error updating user settings:', error);
            // Revert state if needed
            throw error;
        } finally {
            // Keep keys pending for a bit to avoid stale reloads
            setTimeout(() => {
                Object.keys(patch).forEach(key => {
                    if (lastUpdateTimestampRef.current[key] === now) {
                        pendingUpdatesRef.current.delete(key);
                    }
                });
            }, 1000);
        }
    }, [userId]);

    // Change user ID — discard current data and adopt target UUID's workspace
    const changeUserId = async (newUserId: string) => {
        if (!userId) {
            throw new Error('Cannot change user ID: no current user ID');
        }

        try {
            setLoading(true);
            const adapter = await getPersistenceAdapter();

            // Discard old user's data
            await adapter.migrateUser(userId, newUserId);

            // Update cookie and localStorage to point to new UUID
            Cookies.set(USER_ID_COOKIE_NAME, newUserId, { expires: COOKIE_EXPIRY_DAYS });
            localStorage.setItem('p3fo_user_id', newUserId);

            console.log(`Successfully switched from ${userId} to ${newUserId}`);

            // Reload the page to cleanly re-initialize with new UUID context
            window.location.reload();
        } catch (error) {
            console.error('Error changing user ID:', error);
            setLoading(false);
            throw error;
        }
    };

    return (
        <UserContext.Provider
            value={{
                userId,
                userSettings,
                loading,
                updateUserSettings,
                refreshUserSettings,
                changeUserId,
            }}
        >
            {children}
        </UserContext.Provider>
    );
};
