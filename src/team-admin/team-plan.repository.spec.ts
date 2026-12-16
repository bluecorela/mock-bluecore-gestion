import { Test } from '@nestjs/testing';
import { AuthService } from '../auth/auth.service';
import { OrganizationRepository } from '../organization/repositories/organization.repository';
import { SupabaseClient } from '../supabase/supabase.client';
import { UserAdminRepository } from '../user-admin/user-admin.repository';
import type { Person } from '../user-admin/user-admin.types';
import { TeamAdminService } from './team-admin.service';
import { TeamPlanRepository } from './team-plan.repository';

function query() {
  return {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    in: jest.fn().mockReturnThis(),
    is: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    range: jest.fn(),
    limit: jest.fn(),
  };
}

describe('TeamPlanRepository', () => {
  const from = jest.fn();
  const rpc = jest.fn();
  const list = jest.fn();
  const loadContext = jest.fn();
  const team = {
    id: 'destino',
    name: 'Destino',
    code: 'destino',
    status: 'active',
    deleted_at: null,
  };
  const people: Person[] = [
    ['ana', 'Ana', [team.id], false],
    ['bea', 'Bea', [], false],
    ['eva', 'Eva', [team.id, 'otro'], false],
    ['luz', 'Luz', [], true],
  ].map(
    ([id, name, teamIds, inactive]: [string, string, string[], boolean]) => ({
      id,
      name,
      email: `${id}@example.com`,
      teamIds,
      inactive,
      role: 'Arquitecto',
      activeRoleCodes: ['ARCHITECT'],
      authOnly: false,
      onVacationOrCovering: false,
    }),
  );
  let repository: TeamPlanRepository;

  beforeEach(async () => {
    jest.resetAllMocks();
    loadContext.mockResolvedValue({
      teams: new Map(),
      people: new Map(people.map((person) => [person.email, person])),
      ambiguousEmails: new Set(),
    });
    const module = await Test.createTestingModule({
      providers: [
        TeamPlanRepository,
        {
          provide: SupabaseClient,
          useValue: { getV2Client: () => ({ from, rpc }) },
        },
        { provide: UserAdminRepository, useValue: { loadContext } },
        { provide: TeamAdminService, useValue: { list } },
        { provide: OrganizationRepository, useValue: {} },
        { provide: AuthService, useValue: {} },
      ],
    }).compile();
    repository = module.get(TeamPlanRepository);
  });

  it('pagina las consultas y reúne los hechos de desactivación desde las relaciones del esquema', async () => {
    const teams = query();
    teams.range
      .mockResolvedValueOnce({
        data: Array.from({ length: 1000 }, (_, index) => ({
          ...team,
          id: `anterior-${index}`,
          deleted_at: '2026-12-15',
        })),
        error: null,
      })
      .mockResolvedValueOnce({ data: [team], error: null });
    const sprints = query();
    sprints.limit.mockResolvedValue({
      data: [{ name: 'Sprint en curso' }],
      error: null,
    });
    const absences = query();
    absences.range.mockResolvedValue({
      data: [
        { employee_id: 'eva', replacement_employee_id: 'bea' },
        { employee_id: 'bea', replacement_employee_id: null },
      ],
      error: null,
    });
    const assignments = query();
    assignments.range
      .mockResolvedValueOnce({
        data: Array.from({ length: 1000 }, () => ({ employee_id: 'eva' })),
        error: null,
      })
      .mockResolvedValueOnce({
        data: [{ employee_id: 'bea' }, { employee_id: 'luz' }],
        error: null,
      });
    const employees = query();
    employees.range.mockResolvedValue({
      data: people.map(({ id, name, email }) => ({
        id,
        full_name: name,
        email,
      })),
      error: null,
    });
    const tables = {
      teams,
      sprints,
      team_project_memberships: assignments,
      employees,
    };
    from.mockImplementation((table: keyof typeof tables) => tables[table]);
    rpc.mockReturnValue(absences);
    const leader = { id: 'ana', name: 'Ana', leaderRole: 'Arquitecto' };
    list.mockResolvedValue([{ ...team, isPool: false, members: [leader] }]);

    const context = await repository.load('team_edit', {
      equipo_id: 'DESTINO',
      estado: 'inactive',
    });

    expect(teams.select).toHaveBeenCalledWith('id,name,code,status,deleted_at');
    expect(teams.order).toHaveBeenCalledWith('id');
    expect(teams.range.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(context.teams).toHaveLength(1001);
    expect(context.teams[0].deleted).toBe(true);
    expect(list).toHaveBeenCalledWith('active');

    expect(sprints.select).toHaveBeenCalledWith('name');
    expect(sprints.eq).toHaveBeenCalledWith('team_id', team.id);
    expect(sprints.in).toHaveBeenCalledWith('status', [
      'planned',
      'in_progress',
    ]);
    expect(sprints.order).toHaveBeenCalledWith('id');
    expect(sprints.limit).toHaveBeenCalledWith(1);
    expect(rpc).toHaveBeenCalledWith('active_team_absences', {
      p_team_id: team.id,
    });
    expect(absences.order.mock.calls).toEqual([
      ['employee_id'],
      ['replacement_employee_id'],
    ]);
    expect(absences.range.mock.calls).toEqual([[0, 999]]);

    // En create-bluecore-v2-schema.sql, team_project_id apunta a team_projects(id)
    // y employee_id apunta a employees(id), una FK a cada tabla.
    expect(assignments.select).toHaveBeenCalledWith(
      'employee_id,team_projects!inner(team_id),employees!inner(status,deleted_at)',
    );
    expect(assignments.eq).toHaveBeenCalledWith(
      'team_projects.team_id',
      team.id,
    );
    expect(assignments.eq).toHaveBeenCalledWith('is_active', true);
    expect(assignments.eq).toHaveBeenCalledWith('employees.status', 'active');
    expect(assignments.is).toHaveBeenCalledWith('employees.deleted_at', null);
    expect(assignments.order).toHaveBeenCalledWith('id');
    expect(assignments.range.mock.calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(employees.select).toHaveBeenCalledWith('id,full_name,email');
    expect(employees.in).toHaveBeenCalledWith('id', [
      'ana',
      'eva',
      'bea',
      'luz',
    ]);
    expect(loadContext).toHaveBeenCalledWith({
      emails: people.map(({ email }) => email),
      teamIds: [],
      forRoleChange: true,
    });
    expect(context.deactivation).toEqual({
      sprint: 'Sprint en curso',
      projectMemberIds: ['bea', 'eva', 'luz'],
      absences: ['Bea', 'Eva'],
      departing: [
        { id: 'ana', name: 'Ana' },
        { id: 'bea', name: 'Bea' },
      ],
    });
  });

  it('no consulta los hechos de desactivación al reactivar', async () => {
    const teams = query();
    teams.range.mockResolvedValue({
      data: [{ ...team, status: 'inactive' }],
      error: null,
    });
    from.mockReturnValue(teams);

    const context = await repository.load('team_edit', {
      equipo_id: team.id,
      estado: 'active',
    });

    expect(context.destination).toMatchObject({
      id: team.id,
      status: 'inactive',
    });
    expect(context.deactivation).toBeUndefined();
    expect(from.mock.calls).toEqual([['teams']]);
    expect(rpc).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });
});
