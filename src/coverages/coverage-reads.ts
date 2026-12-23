import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import {
  hasTeamLeaderRole,
  type TeamLeaders,
} from '../organization/interfaces/organization.interface';
import type { SupabaseClient } from '../supabase/supabase.client';
import type { CoverageWarningDto } from './coverages.dto';

type Database = ReturnType<SupabaseClient['getV2Client']>;

export function canReadCoverageWarnings(
  user: AuthenticatedUser,
  leaders: TeamLeaders,
) {
  return (
    user.role === 'Admin' ||
    hasTeamLeaderRole(leaders, user.employeeId, ['ARCHITECT', 'SCRUM_MASTER'])
  );
}

export interface SprintPerson {
  id: string;
  name: string;
  email: string | null;
  evaluable: boolean;
  kind: 'regular' | 'coverage';
  coverageUntil: string | null;
  onVacation: {
    kind: 'completo' | 'parcial';
    dates: { startDate: string; endDate: string }[];
  } | null;
}

export async function readSprintPeople(
  db: Database,
  teamId: string,
  from: string,
  to: string,
  forAssignment: boolean,
): Promise<SprintPerson[]> {
  const { data, error } = await db.rpc('get_sprint_people', {
    p_team_id: teamId,
    p_from: from,
    p_to: to,
    p_for_assignment: forAssignment,
  });
  if (error) throw error;
  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    kind: row.kind,
    evaluable: row.evaluable,
    coverageUntil: row.coverage_until,
    onVacation: row.vacation_kind
      ? { kind: row.vacation_kind, dates: row.vacation_dates }
      : null,
  }));
}

export async function readCoverageWarnings(
  db: Database,
  teamIds: string[] | null,
  sprintId: string | null = null,
): Promise<CoverageWarningDto[]> {
  if (teamIds?.length === 0) return [];
  const { data, error } = await db.rpc('get_coverage_story_warnings', {
    p_team_ids: teamIds,
    p_sprint_id: sprintId,
  });
  if (error) throw error;
  return (data ?? []).map((row) => ({
    teamId: row.team_id,
    sprintId: row.sprint_id,
    sprintName: row.sprint_name,
    storyId: row.story_id,
    storyCode: row.story_code,
    storyName: row.story_name,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    coverageUntil: row.coverage_until,
    reason: row.reason,
  }));
}

export function partialVacationMessage(name: string | null) {
  return `${name ?? 'La persona'} está de vacaciones durante parte del sprint.`;
}

interface DatedEmployee {
  employee_id: string;
  start_date: string;
  end_date: string;
}

export async function readDashboardCoveragePeriods(
  db: Database,
  teamId: string,
  from: string,
  to: string,
): Promise<DatedEmployee[]> {
  const { data, error } = await db
    .from('team_effective_members')
    .select('employee_id,start_date,end_date')
    .eq('team_id', teamId)
    .eq('kind', 'coverage')
    .lte('start_date', to)
    .gte('end_date', from);
  if (error) throw error;
  return data ?? [];
}

export async function readDashboardVacations(
  db: Database,
  employeeIds: string[],
  from: string,
  to: string,
): Promise<Map<string, DatedEmployee[]>> {
  const byEmployee = new Map<string, DatedEmployee[]>();
  if (!employeeIds.length) return byEmployee;
  const { data, error } = await db
    .from('employee_absences')
    .select('employee_id,start_date,end_date')
    .in('employee_id', employeeIds)
    .eq('absence_type', 'vacation')
    .neq('status', 'cancelled')
    .lte('start_date', to)
    .gte('end_date', from)
    .order('start_date');
  if (error) throw error;
  for (const vacation of (data ?? []) as DatedEmployee[]) {
    const periods = byEmployee.get(vacation.employee_id) ?? [];
    periods.push(vacation);
    byEmployee.set(vacation.employee_id, periods);
  }
  return byEmployee;
}

export function vacationContainsPeriod(
  periods: DatedEmployee[] | undefined,
  from: string,
  to: string,
): boolean {
  let firstUncovered = Date.parse(from);
  for (const period of periods ?? []) {
    if (Date.parse(period.start_date) > firstUncovered) return false;
    if (period.end_date >= to) return true;
    firstUncovered = Math.max(
      firstUncovered,
      Date.parse(period.end_date) + 86_400_000,
    );
  }
  return false;
}
