import { useEffect, useMemo, useState } from 'react';
import { useTasks, Task } from './useTasks';
import { getPersistenceAdapter } from '@/lib/persistence-factory';
import { convertEntitiesToTasks } from '@/lib/task-conversions';
import { eventBus } from '@/lib/events';
import { filterWorkflowTasks, uniqueTasksById } from '@/lib/recurrence/engine';
import { isScopeInActiveSubtree } from '@/lib/scope-state';

// Several planner surfaces mount this hook at the same time. Share one full
// list read per `tasksChanged` batch (the event bus already coalesces the
// event, so every hook calls fetch in the same tick) and retry once when a
// newer change arrived while the read was in flight.
let fullListVersion = 0;
// Cache the in-flight full read per scope mode. A scoped consumer (active
// subtree) and an all-scope consumer (cross-scope deep links) must not share a
// promise, or one would receive the other's narrower list.
const inFlightFullList = new Map<boolean, { version: number; promise: Promise<Task[]> }>();

eventBus.subscribe('tasksChanged', () => {
    fullListVersion += 1;
});

function fetchFullTaskList(allScopes: boolean): Promise<Task[]> {
    const version = fullListVersion;
    const existing = inFlightFullList.get(allScopes);

    if (!existing) {
        const promise = (async () => {
            const adapter = await getPersistenceAdapter();
            const entities = await adapter.listTasks();
            const tasks = convertEntitiesToTasks(entities);
            // `allScopes` keeps the documented "complete readable workspace"
            // contract; the default stays scoped to the active subtree so the
            // planner views do not pull in sibling branches.
            return allScopes ? tasks : tasks.filter((task) => isScopeInActiveSubtree(task.scopeCircleId));
        })();
        const request = { version, promise };
        inFlightFullList.set(allScopes, request);
        const clear = () => {
            if (inFlightFullList.get(allScopes) === request) inFlightFullList.delete(allScopes);
        };
        promise.then(clear, clear);
    }

    const request = inFlightFullList.get(allScopes)!;
    return request.promise.then((tasks) => (
        version > request.version ? fetchFullTaskList(allScopes) : tasks
    ));
}

export function useAllTasks(options?: { includeRecurring?: boolean; allScopes?: boolean }) {
    const includeRecurring = options?.includeRecurring ?? false;
    // `allScopes` opts out of the active-subtree filter so cross-scope consumers
    // (deep links) can resolve a task in any readable scope. Default stays
    // subtree-scoped for the planner/metrics views.
    const allScopes = options?.allScopes ?? false;
    const { tasks: contextTasks, isFiltered } = useTasks({ includeRecurring });
    const [fetchedTasks, setFetchedTasks] = useState<Task[] | null>(null);
    const [loading, setLoading] = useState(false);

    // The shared store is active-subtree filtered, so an all-scope read can only
    // come from the fetched full list. Otherwise use the (scoped) cached store
    // unless a filtered view already fetched the full list.
    const fetchedSource = (isFiltered || allScopes) && fetchedTasks ? fetchedTasks : null;
    const tasks = useMemo(
        () => fetchedSource
            ? (includeRecurring ? uniqueTasksById(fetchedSource) : filterWorkflowTasks(fetchedSource))
            : contextTasks,
        [contextTasks, includeRecurring, fetchedSource],
    );

    // Effect to handle fetching all tasks when filtered or all-scope.
    useEffect(() => {
        let mounted = true;

        const fetchAllTasks = async () => {
            if (!isFiltered && !allScopes) {
                setFetchedTasks(null);
                return;
            }

            setLoading(true);
            try {
                const tasks = await fetchFullTaskList(allScopes);
                if (mounted) {
                    setFetchedTasks(tasks);
                }
            } catch (error) {
                console.error("Error fetching all tasks:", error);
            } finally {
                if (mounted) {
                    setLoading(false);
                }
            }
        };

        fetchAllTasks();

        // Subscribe to changes to re-fetch while we depend on the full list.
        const onTasksChanged = () => {
            if (isFiltered || allScopes) {
                fetchAllTasks();
            }
        };

        eventBus.subscribe("tasksChanged", onTasksChanged);

        return () => {
            mounted = false;
            eventBus.unsubscribe("tasksChanged", onTasksChanged);
        };
    }, [isFiltered, allScopes]);

    return {
        tasks,
        loading,
        // True when `tasks` is the complete list for this hook's scope mode: the
        // whole workspace readable set with `allScopes`, otherwise the active
        // subtree's full list (not a per-user filtered subset).
        isFullList: allScopes ? Boolean(fetchedTasks) : (!isFiltered || Boolean(fetchedTasks)),
    };
}
