import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { RolesTable } from './RolesTable';

vi.mock('@/hooks/useCircles', () => ({
  useCircles: vi.fn(),
}));

vi.mock('@/context/UsersContext', () => ({
  useUsersContext: vi.fn(),
}));

vi.mock('@/hooks/useAllTasks', () => ({
  useAllTasks: vi.fn(() => ({ tasks: [] })),
}));

import { useAllTasks } from '@/hooks/useAllTasks';

vi.mock('@/lib/collaboration', () => ({
  doc: { getXmlFragment: vi.fn(() => ({ length: 0 })) },
  isCollaborationEnabled: vi.fn(() => false),
  provider: null,
}));

vi.mock('@blocknote/mantine', () => ({
  BlockNoteView: () => null,
  default: () => null,
}));

import { useCircles } from '@/hooks/useCircles';
import { useUsersContext } from '@/context/UsersContext';

 describe('RolesTable', () => {
  const mockUseCircles = useCircles as unknown as ReturnType<typeof vi.fn>;
  const mockUseUsers = useUsersContext as unknown as ReturnType<typeof vi.fn>;
  const mockUseAllTasks = useAllTasks as unknown as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAllTasks.mockReturnValue({ tasks: [] });
  });

  it('renders roles with mock data', () => {
    mockUseCircles.mockReturnValue({
      circles: [
        {
          id: 'c1', name: 'Engineering', parentId: null,
          nodeType: 'circle', createdAt: '', updatedAt: '',
          assignments: [],
        },
        {
          id: 'r1', name: 'Backend Dev', parentId: 'c1',
          nodeType: 'role', createdAt: '', updatedAt: '',
          assignments: [
            { userId: 'u1', involvementType: 'P' },
            { userId: 'u2', involvementType: 'CP' },
          ],
        },
        {
          id: 'r2', name: 'Frontend Dev', parentId: 'c1',
          nodeType: 'role', createdAt: '', updatedAt: '',
          assignments: [],
        },
      ],
    });

    mockUseUsers.mockReturnValue({
      users: [
        { userId: 'u1', username: 'Alice', trigram: 'ALI' },
        { userId: 'u2', username: 'Bob', trigram: 'BOB' },
      ],
    });

    mockUseAllTasks.mockReturnValue({
      tasks: [
        { id: 't1', title: 'Active', createdAt: 0, triageStatus: 'WIP', roleId: 'r1' },
        { id: 't2', title: 'Ready', createdAt: 0, triageStatus: 'Ready', roleId: 'r1' },
        { id: 't3', title: 'Done', createdAt: 0, triageStatus: 'Done', roleId: 'r1' },
        { id: 't4', title: 'Deleted', createdAt: 0, triageStatus: 'WIP', roleId: 'r1', deletedAt: 1 },
      ],
    });

    render(<RolesTable />);
    expect(screen.getByText('Backend Dev')).toBeTruthy();
    expect(screen.getByText('Frontend Dev')).toBeTruthy();
    // Engineering appears twice as the parent circle for both roles
    expect(screen.getAllByText('Engineering').length).toBe(2);
    expect(screen.getByText('circles.involvement.P')).toBeTruthy();
    expect(screen.getByText('circles.involvement.CP')).toBeTruthy();
    expect(screen.getAllByTitle('roles.linkedTasksHelp').map((badge) => badge.textContent)).toEqual(['2', '0']);
  });

  it('opens the role tasks view when a linked count is clicked', () => {
    mockUseCircles.mockReturnValue({
      circles: [
        { id: 'c1', name: 'Engineering', parentId: null, nodeType: 'circle', createdAt: '', updatedAt: '', assignments: [] },
        { id: 'r1', name: 'Backend Dev', parentId: 'c1', nodeType: 'role', createdAt: '', updatedAt: '', assignments: [] },
      ],
    });
    mockUseUsers.mockReturnValue({ users: [] });
    mockUseAllTasks.mockReturnValue({
      tasks: [
        { id: 't1', title: 'Active', createdAt: 0, triageStatus: 'WIP', roleId: 'r1' },
        { id: 't2', title: 'Ready', createdAt: 0, triageStatus: 'Ready', roleId: 'r1' },
      ],
    });
    const onShowRoleTasks = vi.fn();

    render(<RolesTable onShowRoleTasks={onShowRoleTasks} />);
    fireEvent.click(screen.getByRole('button', { name: '2' }));

    expect(onShowRoleTasks).toHaveBeenCalledWith('r1');
  });

  it('shows search field and toggle buttons', () => {
    mockUseCircles.mockReturnValue({ circles: [] });
    mockUseUsers.mockReturnValue({ users: [] });

    render(<RolesTable />);
    expect(screen.getByPlaceholderText('roles.searchPlaceholder')).toBeTruthy();
    expect(screen.getByText('roles.viewList')).toBeTruthy();
    expect(screen.getByText('roles.viewByUser')).toBeTruthy();
  });

  it('shows no roles message when circles array is empty', () => {
    mockUseCircles.mockReturnValue({ circles: [] });
    mockUseUsers.mockReturnValue({ users: [] });

    render(<RolesTable />);
    expect(screen.getByText('roles.noRolesMatch')).toBeTruthy();
  });
});
