import type { LedTeam } from '../../organization/interfaces/organization.interface';
import { assertMcpTeamAccess } from '../team-access';
import { resolveSprintId, type SprintReference } from './sprint-reference';
import { ApiError, type InternalApi } from '../internal-api';
import { deHistoriaApi, ESTADOS_INVERSOS, type HistoriaApi } from '../labels';

interface Team {
  id: string;
  name: string;
}
interface ListedTeam extends Team {
  status?: 'active' | 'inactive';
}
interface Organization {
  leaders: { architect: Employee | null; scrumMaster: Employee | null };
  assignments: { endedAt: string | null; project: Team }[];
}
interface Sprint extends Team {
  displayNumber: number;
  status: string;
  startDate: string;
  endDate: string;
}
interface Employee {
  id: string;
  email: string;
}

async function result(action: () => Promise<unknown>) {
  try {
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(await action(), null, 2),
        },
      ],
    };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return {
      isError: true,
      content: [{ type: 'text' as const, text: error.message }],
    };
  }
}

export function createReadTools(
  api: InternalApi,
  admin = false,
  ledTeams: readonly LedTeam[] | null = null,
) {
  return {
    listar_equipos: ({
      incluir_inactivos,
    }: { incluir_inactivos?: boolean } = {}) =>
      result(async () => {
        const [active, inactive] = await Promise.all([
          ledTeams ?? api.get<ListedTeam[]>('/v2/teams'),
          admin && incluir_inactivos
            ? api.get<ListedTeam[]>('/v2/admin/teams?status=inactive')
            : [],
        ]);
        const teams: ListedTeam[] = [
          ...new Map(
            [...active, ...inactive].map((team) => [team.id, team]),
          ).values(),
        ];
        return Promise.all(
          teams.map(async (team) => {
            const summary = {
              id: team.id,
              nombre: team.name,
              estado: team.status === 'inactive' ? 'inactivo' : 'activo',
            };
            let org: Organization;
            try {
              org = await api.get<Organization>(
                `/v2/teams/${encodeURIComponent(team.id)}/organization`,
              );
            } catch (error) {
              if (!(error instanceof ApiError)) throw error;
              return { ...summary, proyectos: [] };
            }
            return {
              ...summary,
              proyectos: org.assignments
                .filter((a) => a.endedAt === null)
                .map((a) => ({ id: a.project.id, nombre: a.project.name })),
            };
          }),
        );
      }),
    listar_sprints: ({ equipo_id }: { equipo_id: string }) =>
      result(async () => {
        assertMcpTeamAccess(ledTeams, equipo_id);
        return (
          await api.get<Sprint[]>(
            `/v2/teams/${encodeURIComponent(equipo_id)}/sprints`,
          )
        ).map((s) => ({
          id: s.id,
          nombre: s.name,
          numero: s.displayNumber,
          estado: ESTADOS_INVERSOS[s.status] ?? s.status,
          fecha_inicio: s.startDate,
          fecha_fin: s.endDate,
        }));
      }),
    listar_historias: ({
      equipo_id,
      sprint_id,
    }: {
      equipo_id: string;
      sprint_id: SprintReference;
    }) =>
      result(async () => {
        assertMcpTeamAccess(ledTeams, equipo_id);
        const sprintId = await resolveSprintId(api, equipo_id, sprint_id);
        const [stories, employees, organization] = await Promise.all([
          api.get<HistoriaApi[]>(
            `/v2/teams/${encodeURIComponent(equipo_id)}/sprints/${encodeURIComponent(sprintId)}/stories`,
          ),
          api.get<Employee[]>(
            `/v2/employees?teamId=${encodeURIComponent(equipo_id)}`,
          ),
          api.get<Organization>(
            `/v2/teams/${encodeURIComponent(equipo_id)}/organization`,
          ),
        ]);
        const emails = Object.fromEntries(
          employees.map((e) => [e.id, e.email]),
        );
        for (const leader of [
          organization.leaders.architect,
          organization.leaders.scrumMaster,
        ]) {
          if (leader) emails[leader.id] = leader.email;
        }
        return stories.map((s) => deHistoriaApi(s, emails));
      }),
  };
}
