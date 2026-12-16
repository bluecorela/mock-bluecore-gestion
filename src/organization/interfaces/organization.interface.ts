export type RecordStatus = 'active' | 'inactive';
export type ProjectStatus =
  | 'planned'
  | 'active'
  | 'on_hold'
  | 'completed'
  | 'cancelled';

export interface Client {
  id: string;
  code: string;
  name: string;
  status: RecordStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Project {
  id: string;
  clientId: string;
  code: string;
  name: string;
  description: string | null;
  status: ProjectStatus;
  startDate: string | null;
  plannedEndDate: string | null;
  actualEndDate: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Team {
  id: string;
  code: string;
  name: string;
  description: string | null;
  status: RecordStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface TeamProject {
  id: string;
  isPrimary: boolean;
  startedAt: string;
  endedAt: string | null;
  project: Project & { client: Client };
  members: TeamProjectMember[];
}

export interface EmployeeSummary {
  id: string;
  employeeCode: string | null;
  fullName: string;
  email: string;
}

export interface Role {
  id: string;
  code: string;
  name: string;
}

export interface TeamProjectMember {
  id: string;
  startedAt: string;
  endedAt: string | null;
  isActive: boolean;
  employee: EmployeeSummary;
  role: Role;
}

export interface TeamLeaders {
  architect: EmployeeSummary | null;
  scrumMaster: EmployeeSummary | null;
}

export interface TeamLeaderOverview extends TeamLeaders {
  team: Pick<Team, 'id' | 'code' | 'name'>;
}

export interface LeaderCandidates {
  architects: EmployeeSummary[];
  scrumMasters: EmployeeSummary[];
}

export interface ReplaceTeamLeaderResult {
  endedMemberships: number;
  createdMemberships: number;
  updatedPlannedSprints: number;
  sourceLeaderChanged?: boolean;
}

export interface TeamOrganization {
  leaders: TeamLeaders;
  team: Team;
  assignments: TeamProject[];
}

export interface SaveClientData {
  code: string;
  name: string;
  status?: RecordStatus;
}

export interface SaveProjectData {
  clientId: string;
  code: string;
  name: string;
  description?: string | null;
  status?: ProjectStatus;
  startDate?: string | null;
  plannedEndDate?: string | null;
  actualEndDate?: string | null;
}

export interface SaveTeamProjectMembershipData {
  teamProjectId: string;
  employeeId: string;
  roleId: string;
  startedAt: string;
  createdBy: string;
}

export type TeamLeaderRole = 'ARCHITECT' | 'SCRUM_MASTER';

export interface LedTeam {
  id: string;
  code: string;
  name: string;
  role: TeamLeaderRole;
}

export function hasTeamLeaderRole(
  leaders: TeamLeaders,
  employeeId: string | null,
  roles: readonly TeamLeaderRole[],
): boolean {
  return (
    Boolean(employeeId) &&
    roles.some(
      (role) =>
        (role === 'ARCHITECT' ? leaders.architect : leaders.scrumMaster)?.id ===
        employeeId,
    )
  );
}
