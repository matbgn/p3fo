import { createContext } from 'react';
import type { CircleEntity } from '@/lib/persistence-types';
import type {
  AccessGrantEntity,
  AccessLevel,
  AccessResource,
  AccessRoleEntity,
} from '@/lib/access';

export interface AccessContextValue {
  loading: boolean;
  error: string | null;
  roles: AccessRoleEntity[];
  grants: AccessGrantEntity[];
  circles: CircleEntity[];
  rootScopeId: string;
  can: (resource: AccessResource, level: AccessLevel, scopeId?: string) => boolean;
  saveRole: (role: AccessRoleEntity) => Promise<void>;
  deleteRole: (roleId: string) => Promise<void>;
  saveGrant: (grant: AccessGrantEntity) => Promise<void>;
  deleteGrant: (grantId: string) => Promise<void>;
}

export const AccessContext = createContext<AccessContextValue | undefined>(undefined);
