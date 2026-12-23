import {
  HttpException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { OrganizationService } from '../organization/services/organization.service';
import { SupabaseClient } from '../supabase/supabase.client';
import { teamExceptionFromSupabase } from '../team-admin/team-error-codes';
import { readCoverageWarnings } from './coverage-reads';
import type {
  CoverageDatesDto,
  CoverageInputDto,
  CoverageOptionsQuery,
  EndAbsenceDto,
  PlanCoverageDto,
  RegisterAbsenceDto,
} from './coverages.dto';
import { panamaDate } from './panama-date';

interface CoverageRow {
  id: string;
  absence_id: string | null;
  employee_id: string;
  team_id: string;
  start_date: string;
  end_date: string;
  cancelled_at: string | null;
}

interface AbsenceRow {
  id: string;
  employee_id: string;
  team_id: string | null;
  start_date: string | null;
  end_date: string | null;
  reason: string | null;
  status: string;
}

const coverageColumns =
  'id,absence_id,employee_id,team_id,start_date,end_date,cancelled_at';
const absenceColumns =
  'id,employee_id,team_id,start_date,end_date,status,reason';

function state(
  today: string,
  start: string | null,
  end: string | null,
  cancelled: boolean,
) {
  if (cancelled) return 'cancelled';
  if (!start || !end || end < today) return 'completed';
  return start > today ? 'planned' : 'active';
}

function coverageResponse(row: CoverageRow, today: string) {
  return {
    id: row.id,
    absenceId: row.absence_id,
    employeeId: row.employee_id,
    teamId: row.team_id,
    startDate: row.start_date,
    endDate: row.end_date,
    cancelledAt: row.cancelled_at,
    status: state(today, row.start_date, row.end_date, !!row.cancelled_at),
  };
}

function absencePeriod(row: Omit<AbsenceRow, 'reason'>, today: string) {
  return {
    id: row.id,
    employeeId: row.employee_id,
    teamId: row.team_id,
    startDate: row.start_date,
    endDate: row.end_date,
    status:
      row.status === 'completed'
        ? 'completed'
        : state(
            today,
            row.start_date,
            row.end_date,
            row.status === 'cancelled',
          ),
  };
}

function absenceResponse(row: AbsenceRow, today: string) {
  return { ...absencePeriod(row, today), reason: row.reason };
}

function toCoveragePayload(input: CoverageInputDto) {
  return {
    team_id: input.teamId,
    employee_id: input.employeeId,
    start_date: input.startDate,
    end_date: input.endDate,
  };
}

const errors = {
  TEAM_REQUIRED: 400,
  INVALID_ABSENCE_DATES: 400,
  INVALID_COVERAGE_DATES: 400,
  INVALID_COVERAGES: 400,
  ABSENCE_NOT_FOUND: 404,
  COVERAGE_NOT_FOUND: 404,
  TEAM_NOT_FOUND: 404,
  TEAM_INACTIVE: 409,
  TEAM_IS_POOL: 409,
  ABSENCE_NOT_OPEN: 409,
  ALREADY_STARTED: 409,
  COVERAGE_NOT_OPEN: 409,
  ABSENCE_OVERLAP: 409,
  COVERAGE_OVERLAP: 409,
  COVERAGE_OUTSIDE_ABSENCE: 409,
  REPLACEMENT_NOT_IN_POOL: 409,
} as const;

function businessError(code: keyof typeof errors, message: string) {
  const statusCode = errors[code];
  return new HttpException({ code, message, statusCode }, statusCode);
}

interface MemberIdentity {
  full_name: string;
  email: string | null;
}

@Injectable()
export class CoveragesService {
  constructor(
    private readonly supabase: SupabaseClient,
    private readonly organization: OrganizationService,
  ) {}

  async list(teamId: string | undefined, user: AuthenticatedUser) {
    if (!teamId && user.role !== 'Admin')
      throw businessError(
        'TEAM_REQUIRED',
        'Indica el equipo para consultar sus coberturas.',
      );
    const db = this.supabase.getV2Client();
    if (teamId) {
      const { data: team, error } = await db
        .from('teams')
        .select('id')
        .eq('id', teamId)
        .is('deleted_at', null)
        .maybeSingle();
      if (error) throw error;
      if (!team) throw businessError('TEAM_NOT_FOUND', 'El equipo no existe');
      await this.organization.assertTeamLeader(teamId, user, [
        'ARCHITECT',
        'SCRUM_MASTER',
      ]);
    }
    const teamIds = teamId ? [teamId] : null;
    const now = new Date();
    const today = panamaDate(now);
    const cutoff = new Date(`${today}T00:00:00Z`);
    cutoff.setUTCDate(cutoff.getUTCDate() - 30);
    const since = cutoff.toISOString().slice(0, 10);
    const query = db
      .from('team_coverage_assignments')
      .select(
        `${coverageColumns},employee:employees!employee_id(full_name),team:teams!team_id(name)`,
      )
      .or(
        `and(cancelled_at.is.null,end_date.gte.${since}),cancelled_at.gte.${since}T00:00:00Z`,
      )
      .order('start_date', { ascending: false })
      .order('id');
    if (teamIds) query.in('team_id', teamIds);
    const [result, warnings] = await Promise.all([
      query,
      readCoverageWarnings(db, teamIds),
    ]);
    if (result.error) throw result.error;
    return {
      coverages: (result.data ?? [])
        .filter(
          (row) =>
            !row.cancelled_at ||
            panamaDate(Date.parse(String(row.cancelled_at))) >= since,
        )
        .map((row) => ({
          ...coverageResponse(row, today),
          employeeName:
            (row.employee as unknown as { full_name: string } | null)
              ?.full_name ?? '',
          teamName:
            (row.team as unknown as { name: string } | null)?.name ?? '',
        })),
      warnings,
    };
  }

  async options(
    { teamId, from, to, forPlanning }: CoverageOptionsQuery,
    user: AuthenticatedUser,
  ) {
    await this.organization.assertTeamLeader(
      teamId,
      user,
      forPlanning ? ['ARCHITECT'] : ['ARCHITECT', 'SCRUM_MASTER'],
    );
    if (from > to)
      throw businessError(
        'INVALID_COVERAGE_DATES',
        'La fecha final debe ser igual o posterior a la inicial.',
      );
    const db = this.supabase.getV2Client();
    const { data: team, error: teamError } = await db
      .from('teams')
      .select('name,code,status')
      .eq('id', teamId)
      .is('deleted_at', null)
      .maybeSingle();
    if (teamError) throw teamError;
    if (!team) throw businessError('TEAM_NOT_FOUND', 'El equipo no existe');
    if (team.status !== 'active')
      throw businessError(
        'TEAM_INACTIVE',
        `El equipo ${team.name} está inactivo`,
      );
    if (String(team.code).toLowerCase() === 'pool-de-vacaciones')
      throw businessError(
        'TEAM_IS_POOL',
        'El Pool de Vacaciones no puede recibir coberturas',
      );
    const now = new Date();
    const today = panamaDate(now);
    const utc = now.toISOString().slice(0, 10);
    const membership = () =>
      db
        .from('team_memberships')
        .select(
          `employee_id,employee:employees!employee_id!inner(full_name${forPlanning ? ',email' : ''}),team:teams!team_id!inner(code)`,
        )
        .eq('employee.status', 'active')
        .is('employee.deleted_at', null)
        .eq('team.status', 'active')
        .is('team.deleted_at', null)
        .eq('is_active', true)
        .lte('started_at', utc)
        .or(`ended_at.is.null,ended_at.gte.${utc}`);
    const [poolRows, members] = await Promise.all([
      membership().eq('team.code', 'pool-de-vacaciones'),
      membership().eq('team_id', teamId),
    ]);
    if (poolRows.error) throw poolRows.error;
    if (members.error) throw members.error;
    const identities = (rows: NonNullable<typeof poolRows.data>) =>
      new Map(
        rows.map((row) => [
          String(row.employee_id),
          row.employee as unknown as MemberIdentity,
        ]),
      );
    const pool = identities(poolRows.data ?? []);
    const holders = identities(members.data ?? []);
    const poolIds = [...pool.keys()];
    const [absences, busy, vacations] = await Promise.all([
      poolIds.length
        ? db
            .from('employee_absences')
            .select('employee_id')
            .in('employee_id', poolIds)
            .neq('status', 'cancelled')
            .lte('start_date', to)
            .gte('end_date', from)
        : { data: [], error: null },
      poolIds.length
        ? db
            .from('team_coverage_assignments')
            .select('employee_id')
            .in('employee_id', poolIds)
            .is('cancelled_at', null)
            .lte('start_date', to)
            .gte('end_date', from)
        : { data: [], error: null },
      holders.size
        ? db
            .from('employee_absences')
            .select('id,employee_id,team_id,start_date,end_date,status')
            .in('employee_id', [...holders.keys()])
            .eq('absence_type', 'vacation')
            .in('status', ['active', 'planned'])
            .gte('end_date', today)
            .order('start_date')
            .order('id')
        : { data: [], error: null },
    ]);
    for (const result of [absences, busy, vacations])
      if (result.error) throw result.error;
    const absentIds = new Set(absences.data?.map((row) => row.employee_id));
    const busyIds = new Set(busy.data?.map((row) => row.employee_id));
    return {
      teamName: team.name,
      ...(forPlanning && {
        members: [...holders].map(([id, person]) => ({
          id,
          name: person.full_name,
          email: person.email,
        })),
      }),
      pool: [...pool]
        .map(([id, person]) => {
          const reason = absentIds.has(id)
            ? 'MEMBER_ON_VACATION'
            : busyIds.has(id)
              ? 'COVERAGE_OVERLAP'
              : null;
          return {
            id,
            name: person.full_name,
            ...(forPlanning && { email: person.email }),
            available: reason === null,
            reason,
          };
        })
        .sort(
          (a, b) =>
            a.name.localeCompare(b.name, 'es') || a.id.localeCompare(b.id),
        ),
      absences: (vacations.data ?? []).map((row) => ({
        ...absencePeriod(row, today),
        employeeName: holders.get(String(row.employee_id))?.full_name ?? '',
      })),
    };
  }

  async plan(input: PlanCoverageDto, user: AuthenticatedUser) {
    const teamIds = new Set(input.coverages.map(({ teamId }) => teamId));
    for (const id of teamIds)
      await this.organization.assertTeamLeader(id, user, ['ARCHITECT']);
    const rows = await this.write<CoverageRow[]>('plan_coverage', {
      p_payload: {
        absence_id: input.absenceId ?? null,
        coverages: input.coverages.map(toCoveragePayload),
      },
      p_created_by: user.supabaseUserId,
    });
    const today = panamaDate();
    return rows.map((row) => coverageResponse(row, today));
  }

  async updateCoverage(
    id: string,
    input: CoverageDatesDto,
    user: AuthenticatedUser,
  ) {
    await this.authorizeCoverage(id, user);
    return coverageResponse(
      await this.write<CoverageRow>('update_coverage', {
        p_coverage_id: id,
        p_start_date: input.startDate,
        p_end_date: input.endDate,
        p_updated_by: user.supabaseUserId,
      }),
      panamaDate(),
    );
  }

  async endCoverage(id: string, lastDay: string, user: AuthenticatedUser) {
    await this.authorizeCoverage(id, user);
    return coverageResponse(
      await this.write<CoverageRow>('end_coverage', {
        p_coverage_id: id,
        p_last_day: lastDay,
        p_ended_by: user.supabaseUserId,
      }),
      panamaDate(),
    );
  }

  private async authorizeCoverage(id: string, user: AuthenticatedUser) {
    const { data, error } = await this.supabase
      .getV2Client()
      .from('team_coverage_assignments')
      .select('team_id')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    if (!data)
      throw businessError('COVERAGE_NOT_FOUND', 'La cobertura no existe');
    await this.organization.assertTeamLeader(String(data.team_id), user, [
      'ARCHITECT',
    ]);
  }

  async listAbsences() {
    const { data, error } = await this.supabase
      .getV2Client()
      .from('employee_absences')
      .select(
        `${absenceColumns},employee:employees!employee_id(full_name),team:teams!team_id(name)`,
      )
      .eq('absence_type', 'vacation')
      .order('start_date', { ascending: false })
      .order('id');
    if (error) throw error;
    const today = panamaDate();
    return (data ?? []).map((row) => ({
      ...absenceResponse(row, today),
      teamName: (row.team as unknown as { name: string } | null)?.name ?? null,
      employeeName:
        (row.employee as unknown as { full_name: string } | null)?.full_name ??
        '',
    }));
  }

  async registerAbsence(input: RegisterAbsenceDto, user: AuthenticatedUser) {
    return absenceResponse(
      await this.write<AbsenceRow>('register_absence', {
        p_payload: {
          employee_id: input.employeeId,
          team_id: input.teamId ?? null,
          reason: input.reason ?? null,
          start_date: input.startDate,
          end_date: input.endDate,
          coverages: (input.coverages ?? []).map(toCoveragePayload),
        },
        p_created_by: user.supabaseUserId,
      }),
      panamaDate(),
    );
  }

  async updateAbsence(
    id: string,
    input: CoverageDatesDto,
    user: AuthenticatedUser,
  ) {
    return absenceResponse(
      await this.write<AbsenceRow>('update_absence', {
        p_absence_id: id,
        p_start_date: input.startDate,
        p_end_date: input.endDate,
        p_updated_by: user.supabaseUserId,
      }),
      panamaDate(),
    );
  }

  async endAbsence(id: string, input: EndAbsenceDto, user: AuthenticatedUser) {
    return absenceResponse(
      await this.write<AbsenceRow>('end_absence', {
        p_absence_id: id,
        p_last_day: input.lastDay,
        p_ended_by: user.supabaseUserId,
        p_keep_coverages: input.keepCoverages ?? false,
      }),
      panamaDate(),
    );
  }

  private async write<T>(
    rpc: string,
    params: Record<string, unknown>,
  ): Promise<T> {
    const { data, error } = await this.supabase.getV2Client().rpc(rpc, params);
    if (!error) return data as T;
    const teamError = teamExceptionFromSupabase(error);
    if (teamError) throw teamError;
    if (error.code === 'P0001' && Object.hasOwn(errors, error.details))
      throw businessError(error.details as keyof typeof errors, error.message);
    throw new InternalServerErrorException('No se pudo guardar el cambio.');
  }
}
