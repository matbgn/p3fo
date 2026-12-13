import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Task } from '@/hooks/useTasks';
import { DeepLinkTaskOpener } from './DeepLinkTaskOpener';

// Mutable hook state so a test can model hydration: the filtered subset first,
// then the complete workspace list once the full fetch resolves.
const mockState = vi.hoisted(() => ({
  taskId: 'series-1:2026-03-09',
  allTasks: [] as Task[],
  writableTasks: [] as Task[],
  isFullList: true,
  materialize: vi.fn(async (_seriesId: string, _date: string) => 'series-1:2026-03-09' as string | null),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-router-dom', () => ({
  useMatch: () => ({ params: { taskId: mockState.taskId } }),
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  useNavigate: () => vi.fn(),
}));

vi.mock('@/hooks/useAllTasks', () => ({
  useAllTasks: () => ({
    tasks: mockState.allTasks,
    loading: false,
    isFullList: mockState.isFullList,
  }),
}));

vi.mock('@/hooks/useTasks', () => ({
  useTasks: () => ({
    materializeRecurringOccurrence: mockState.materialize,
  }),
  getAllTasksSnapshot: () => mockState.writableTasks,
}));

const SERIES: Task = {
  id: 'series-1',
  title: 'Weekly series',
  createdAt: 0,
  triageStatus: 'Ready',
  plannedDate: '2026-03-02',
  recurrence: { type: 'weekly', weekdays: [1] },
};

const OCCURRENCE: Task = {
  id: 'series-1:2026-03-09',
  title: 'Weekly series',
  createdAt: 0,
  triageStatus: 'Ready',
  plannedDate: '2026-03-09',
  seriesId: 'series-1',
  occurrenceDate: '2026-03-09',
};

describe('DeepLinkTaskOpener recurring occurrences', () => {
  beforeEach(() => {
    mockState.taskId = 'series-1:2026-03-09';
    mockState.allTasks = [SERIES];
    mockState.writableTasks = [SERIES];
    mockState.isFullList = false;
    mockState.materialize.mockClear();
  });

  it('waits for the full workspace list before materialising', () => {
    render(<DeepLinkTaskOpener />);

    expect(mockState.materialize).not.toHaveBeenCalled();
  });

  it('does not recreate an occurrence that exists outside the active user filter', () => {
    const { rerender } = render(<DeepLinkTaskOpener />);
    // While the filtered view is all we have, the occurrence is invisible; the
    // opener must not materialise from that partial view.
    expect(mockState.materialize).not.toHaveBeenCalled();

    // The full workspace list resolves; the occurrence exists there but is
    // outside the writable filter, so it must be shown as unavailable rather
    // than recreated with a fresh occurrence (which would overwrite its state).
    mockState.allTasks = [SERIES, OCCURRENCE];
    mockState.isFullList = true;
    rerender(<DeepLinkTaskOpener />);

    expect(mockState.materialize).not.toHaveBeenCalled();
    expect(screen.getByText('task.deepLink.notFoundTitle')).toBeInTheDocument();
  });

  it('does not recreate an occurrence that is hidden from the resolved task lookup', () => {
    // A soft-deleted occurrence is filtered out of the `task` lookup but still
    // exists in the full workspace. Checking existence against the full list
    // must stop the opener from creating a duplicate with the same id.
    mockState.allTasks = [SERIES, { ...OCCURRENCE, deletedAt: 1 }];
    mockState.writableTasks = [SERIES];
    mockState.isFullList = true;

    render(<DeepLinkTaskOpener />);

    expect(mockState.materialize).not.toHaveBeenCalled();
    expect(screen.getByText('task.deepLink.notFoundTitle')).toBeInTheDocument();
  });
});
