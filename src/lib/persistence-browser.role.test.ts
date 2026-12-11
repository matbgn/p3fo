import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserJsonPersistence } from './persistence-browser';

const createStorageMock = () => {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
  };
};

describe('BrowserJsonPersistence role link', () => {
  beforeEach(() => {
    const storage = createStorageMock();
    vi.stubGlobal('localStorage', storage);
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: storage,
    });
  });

  it('round-trips roleId through create, update, and clear', async () => {
    const persistence = new BrowserJsonPersistence();

    const created = await persistence.createTask({ title: 'Role task', roleId: 'role-a' });
    expect((await persistence.getTaskById(created.id))?.roleId).toBe('role-a');

    const updated = await persistence.updateTask(created.id, { roleId: 'role-b' });
    expect(updated.roleId).toBe('role-b');
    expect((await persistence.getTaskById(created.id))?.roleId).toBe('role-b');

    await persistence.updateTask(created.id, { roleId: undefined });
    expect((await persistence.getTaskById(created.id))?.roleId).toBeUndefined();
  });

  it('preserves scopeCircleId through create and update', async () => {
    const persistence = new BrowserJsonPersistence();

    const created = await persistence.createTask({
      title: 'Scoped role task',
      roleId: 'role-a',
      scopeCircleId: 'circle-4fin',
    });
    expect((await persistence.getTaskById(created.id))?.scopeCircleId).toBe('circle-4fin');

    const updated = await persistence.updateTask(created.id, { scopeCircleId: 'circle-4fin-child' });
    expect(updated.scopeCircleId).toBe('circle-4fin-child');
    expect((await persistence.getTaskById(created.id))?.scopeCircleId).toBe('circle-4fin-child');
  });

  it('computes person metrics across all local scopes', async () => {
    const persistence = new BrowserJsonPersistence();
    await persistence.updateUserSettings('MBO', {
      userId: 'MBO',
      username: 'MBO',
      workload: 100,
      preferredWorkingDays: { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1 },
    });

    const start = new Date(2024, 0, 2, 9).getTime();
    await persistence.createTask({
      title: 'Finance task',
      userId: 'MBO',
      scopeCircleId: 'circle-4fin',
      timer: [{ startTime: start, endTime: start + 60 * 60 * 1000 }],
      triageStatus: 'Done',
    });
    await persistence.createTask({
      title: 'Engineering task',
      userId: 'MBO',
      scopeCircleId: 'circle-engineering',
      timer: [{ startTime: start, endTime: start + 2 * 60 * 60 * 1000 }],
      triageStatus: 'Done',
    });

    const metrics = await persistence.getIndividualMetrics({ userId: 'MBO', year: 2024, month: 1 });
    expect(metrics.userName).toBe('MBO');
    expect(metrics.workload).toBe(100);
    expect(metrics.projected.totalTimeElapsedForAllMonth).toBe(3);

    const otherMetrics = await persistence.getIndividualMetrics({ userId: 'someone-else', year: 2024, month: 1 });
    expect(otherMetrics.projected.totalTimeElapsedForAllMonth).toBe(0);
  });
});
