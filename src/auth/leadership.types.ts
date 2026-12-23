export const LEADERSHIP_ROLES = ['Arquitecto', 'Scrum Master'] as const;
export type LeadershipRole = (typeof LEADERSHIP_ROLES)[number];

export function isLeadershipRole(role: unknown): role is LeadershipRole {
  return role === 'Arquitecto' || role === 'Scrum Master';
}

export function leadershipRoleName(role: LeadershipRole): string {
  return role === 'Arquitecto' ? 'arquitecto' : 'Scrum Master';
}

export interface LeadershipSelection {
  teamId: string;
  replace: boolean;
  expectedLeaderId: string | null;
}

interface TeamReference {
  teamId: string;
  teamName: string;
}

export interface CurrentLeadership extends TeamReference {
  role: LeadershipRole;
}

export interface LeadershipOptions {
  currentLeadership: CurrentLeadership[];
  teams: (TeamReference & {
    hasActiveProject: boolean;
    currentLeader: { id: string; name: string; isAdmin: boolean } | null;
  })[];
}

export interface LeadershipDesignation extends CurrentLeadership {
  action: 'designated' | 'updated';
}
