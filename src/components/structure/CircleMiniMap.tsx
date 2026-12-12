import React, { useMemo, useState } from 'react';
import { hierarchy, pack, type HierarchyNode } from 'd3';
import { useTranslation } from 'react-i18next';
import { useScope } from '@/hooks/useScope';
import { useAccess } from '@/hooks/useAccess';
import { resolveCircleNodeColor } from '@/lib/circle-colors';
import { visibleScopeIds } from '@/lib/scope-tree';

interface MapNode {
  id: string;
  name: string;
  nodeType: string;
  color?: string;
  size?: number;
  children: MapNode[];
}

export const CircleMiniMap: React.FC = () => {
  const { t } = useTranslation();
  const { circles, can } = useAccess();
  const { scopeId, rootScopeId, scope, scopePath, visibleScopes, setScope } = useScope();
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  // Share the single circle-visibility rule with the server and the scope
  // navigator instead of re-deriving it here: the mini-map must draw exactly the
  // readable circles plus the ancestors needed for their path, and nothing the
  // caller cannot navigate to.
  const readableIds = useMemo(
    () => new Set(circles.filter((circle) => can('circles', 'read', circle.id)).map((circle) => circle.id)),
    [circles, can],
  );
  const visibleIds = useMemo(
    () => visibleScopeIds(circles, (id) => readableIds.has(id)),
    [circles, readableIds],
  );
  const byParent = useMemo(() => {
    const map = new Map<string, typeof circles>();
    for (const circle of circles) {
      const key = circle.parentId ?? '__root__';
      const bucket = map.get(key) ?? [];
      bucket.push(circle);
      map.set(key, bucket);
    }
    return map;
  }, [circles]);
  const circleById = useMemo(() => new Map(circles.map((circle) => [circle.id, circle])), [circles]);

  const tree = useMemo<MapNode>(() => {
    const build = (id: string): MapNode => {
      const circle = circleById.get(id);
      const children = (byParent.get(id) ?? [])
        .filter((child) => visibleIds.has(child.id))
        .map((child) => build(child.id));
      return {
        id,
        name: circle?.name ?? t('access.workspaceScope', 'Workspace'),
        nodeType: circle?.nodeType ?? 'organization',
        color: circle?.color,
        size: circle?.size,
        children,
      };
    };

    if (visibleIds.has(rootScopeId)) return build(rootScopeId);
    const topLevel = circles.filter(
      (circle) => visibleIds.has(circle.id) && !visibleIds.has(circle.parentId ?? ''),
    );
    return {
      id: '__virtual__',
      name: t('access.workspaceScope', 'Workspace'),
      nodeType: 'organization',
      children: topLevel.map((circle) => build(circle.id)),
    };
  }, [byParent, circleById, circles, rootScopeId, t, visibleIds]);

  const layout = useMemo(() => {
    const root = hierarchy(tree).sum((node) => node.size ?? 1);
    return pack<MapNode>().size([196, 196]).padding(3)(root);
  }, [tree]);

  const activePathIds = useMemo(() => new Set(scopePath.map((circle) => circle.id)), [scopePath]);
  const activeDescendantIds = useMemo(() => {
    const ids = new Set<string>();
    const walk = (parentId: string) => {
      for (const child of byParent.get(parentId) ?? []) {
        if (!visibleIds.has(child.id)) continue;
        ids.add(child.id);
        walk(child.id);
      }
    };
    walk(scopeId);
    return ids;
  }, [byParent, scopeId, visibleIds]);

  type PackNode = HierarchyNode<MapNode> & { r: number; x: number; y: number };
  const nodes = layout.descendants() as PackNode[];
  return (
    <div className="rounded-lg border bg-card/95 p-2 shadow-sm">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{t('access.activeScope', 'Active circle')}</span>
        <span className="max-w-[120px] truncate text-xs font-semibold" title={scope?.name ?? ''}>
          {scope?.name ?? t('access.workspaceScope', 'Workspace')}
        </span>
      </div>
      <svg
        viewBox="0 0 196 196"
        className="h-[190px] w-[190px]"
        role="img"
        aria-label={t('access.circleMapLabel', 'Circle hierarchy')}
      >
        {nodes.map((node) => {
          if (node.depth === 0 && node.data.id === '__virtual__') return null;
          const isActive = node.data.id === scopeId;
          const inActivePath = activePathIds.has(node.data.id);
          const inActiveSubtree = activeDescendantIds.has(node.data.id);
          const opacity = isActive || inActivePath || inActiveSubtree ? 1 : 0.42;
          const fill = resolveCircleNodeColor(node.data.nodeType, node.data.color);
          const isGroup = node.data.nodeType === 'group';
          const isOrganization = node.data.nodeType === 'organization';
          const isRole = node.data.nodeType === 'role';
          // Ancestors are rendered only so a readable circle's path can be
          // drawn; they are not navigable unless the caller can read them.
          const canNavigate = !isRole && readableIds.has(node.data.id);
          return (
            <circle
              key={node.data.id}
              cx={node.x}
              cy={node.y}
              r={Math.max(1, node.r)}
              fill={fill}
              fillOpacity={isGroup ? 0 : isOrganization ? 0.72 : isRole ? 0.82 : 0.35}
              stroke={isActive ? 'hsl(var(--primary))' : isGroup ? 'rgba(100,116,139,0.8)' : isOrganization ? 'rgba(61,168,169,0.95)' : isRole ? 'rgba(0,0,0,0.18)' : 'rgba(100,116,139,0.55)'}
              strokeOpacity={opacity}
              strokeWidth={isActive ? 2.6 : 1}
              strokeDasharray={isGroup ? '3 3' : undefined}
              role={canNavigate ? 'button' : undefined}
              tabIndex={canNavigate ? 0 : -1}
              aria-label={node.data.name}
              onClick={() => { if (canNavigate) setScope(node.data.id); }}
              onKeyDown={(event) => {
                if (!canNavigate) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  setScope(node.data.id);
                }
              }}
              onMouseEnter={() => setHoveredId(node.data.id)}
              onMouseLeave={() => setHoveredId(null)}
              style={{ cursor: canNavigate ? 'pointer' : 'default', pointerEvents: isRole ? 'none' : 'auto' }}
            />
          );
        })}
        {nodes.map((node) => {
          if (node.depth === 0 && node.data.id === '__virtual__') return null;
          if (hoveredId !== node.data.id) return null;
          return (
            <text
              key={`label-${node.data.id}`}
              x={node.x}
              y={node.y}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={Math.min(14, Math.max(10, node.r / 1.5))}
              fontWeight={700}
              fill="currentColor"
              stroke="hsl(var(--background))"
              strokeWidth={3}
              paintOrder="stroke"
              pointerEvents="none"
            >
              {node.data.name.length > 26 ? `${node.data.name.slice(0, 24)}…` : node.data.name}
            </text>
          );
        })}

      </svg>
      <div className="max-h-36 space-y-1 overflow-auto pt-1">
        {visibleScopes.map((circle) => (
          <button
            key={circle.id}
            type="button"
            onClick={() => setScope(circle.id)}
            aria-current={circle.id === scopeId ? 'true' : undefined}
            className={`block w-full truncate rounded px-2 py-1 text-left text-xs ${circle.id === scopeId ? 'bg-primary/10 font-semibold text-primary' : 'hover:bg-muted'}`}
          >
            {circle.name}
          </button>
        ))}
      </div>
    </div>
  );
};
