export const CIRCLE_NODE_COLORS = {
  organization: 'rgb(61, 168, 169)',
  circle: 'rgba(255, 255, 255, 0.4)',
  group: 'rgba(0, 0, 0, 0)',
  role: 'rgb(255, 204, 0)',
} as const;

export const resolveCircleNodeColor = (
  nodeType: string,
  explicitColor?: string | null,
): string => {
  if (nodeType === 'role') return explicitColor || CIRCLE_NODE_COLORS.role;
  if (nodeType === 'organization') return CIRCLE_NODE_COLORS.organization;
  if (nodeType === 'group') return CIRCLE_NODE_COLORS.group;
  return CIRCLE_NODE_COLORS.circle;
};
