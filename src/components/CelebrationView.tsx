import React from 'react';
import { FertilizationView } from './FertilizationView';
import { useViewNavigation } from '@/hooks/useView';

interface CelebrationViewProps {
  onFocusOnTask: (taskId: string) => void;
  isActive?: boolean;
}

const CelebrationView: React.FC<CelebrationViewProps> = ({ onFocusOnTask, isActive = true }) => {
  const { setView, setFocusedTaskId } = useViewNavigation();

  const handlePromoteToKanban = (taskId: string) => {
    setFocusedTaskId(taskId);
    // Navigate to Dream Board which has storyboard for highlighting
    setView('dream');
  };

  return (
    <FertilizationView onPromoteToKanban={handlePromoteToKanban} isActive={isActive} />
  );
};

export default CelebrationView;
