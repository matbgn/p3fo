import { useContext } from 'react';
import { AccessContext } from '@/context/AccessContextDefinition';

export const useAccess = () => {
  const context = useContext(AccessContext);
  if (!context) throw new Error('useAccess must be used within an AccessProvider');
  return context;
};
