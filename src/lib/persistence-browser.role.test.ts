import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserJsonPersistence } from './persistence-browser';

const createStorageMock = () => {
  const store = new Map<string, string>();
  return {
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
});
