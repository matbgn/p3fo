import { createContext } from 'react';
import type { CircleEntity } from '@/lib/persistence-types';

export interface ScopeContextValue {
  scopeId: string;
  rootScopeId: string;
  scope: CircleEntity | null;
  scopePath: CircleEntity[];
  visibleScopes: CircleEntity[];
  setScope: (scopeId: string) => void;
  ready: boolean;
}

export const ScopeContext = createContext<ScopeContextValue | undefined>(undefined);
