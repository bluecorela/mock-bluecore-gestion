import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { LoadConfirmationService } from '../sprints/load/load-confirmation.service';
import { SupabaseDataService } from '../supabase/supabase-data.service';
import { UserAdminRepository } from '../user-admin/user-admin.repository';
import { UserAdminService } from '../user-admin/user-admin.service';
import type { Person } from '../user-admin/user-admin.types';
import type { TeamPlanningContext } from './team-admin.planner';
import { TeamAdminService } from './team-admin.service';
import type { TeamPreviewDto } from './team-plan.dto';
import { TeamPlanRepository } from './team-plan.repository';
import { TeamPlanService } from './team-plan.service';

const admin = {
  supabaseUserId: 'admin-auth',
  employeeId: 'admin-person',
  role: 'Admin',
} as AuthenticatedUser;
const create: TeamPreviewDto = {
  operation: 'team_create',
  input: { nombre: 'Equipo' },
};

describe('Confirmación de equipos', () => {
  let service: TeamPlanService;
  let context: TeamPlanningContext;
  const load = jest.fn();
  const userContext = jest.fn();
  const consume = jest.fn();
  const execute = jest.fn();
  const createTeamWithProject = jest.fn();
  const rename = jest.fn();
  const setStatus = jest.fn();
  const removeMember = jest.fn();

  beforeEach(async () => {
    jest.resetAllMocks();
    context = {
      teams: [],
      projects: [],
      clientOrder: [],
      directory: [],
      currentLeadership: new Map(),
      users: {
        teams: new Map(),
        people: new Map(),
        ambiguousEmails: new Set(),
      },
    };
    load.mockImplementation(() => context);
    userContext.mockImplementation(() => context.users);
    createTeamWithProject.mockResolvedValue({
      teamId: 'nuevo',
      name: 'Equipo',
    });
    rename.mockResolvedValue({ id: 'destino', name: 'Nuevo' });
    const consumed = new Set<string>();
    consume.mockImplementation(async (id: string) => {
      if (consumed.has(id))
        throw new BadRequestException('Esta confirmación ya se usó');
      consumed.add(id);
    });
    const module = await Test.createTestingModule({
      providers: [
        TeamPlanService,
        LoadConfirmationService,
        {
          provide: ConfigService,
          useValue: new ConfigService({
            LOAD_CONFIRMATION_SECRET: 'x'.repeat(32),
          }),
        },
        { provide: TeamPlanRepository, useValue: { load, userContext } },
        {
          provide: UserAdminRepository,
          useValue: { consumeConfirmation: consume },
        },
        { provide: UserAdminService, useValue: { execute } },
        {
          provide: TeamAdminService,
          useValue: { rename, removeMember, setStatus },
        },
        { provide: SupabaseDataService, useValue: { createTeamWithProject } },
      ],
    }).compile();
    service = module.get(TeamPlanService);
  });

  it('verifica actor y entrada, y solo permite aplicar una vez, incluso en paralelo', async () => {
    const preview = await service.preview(create, admin);
    const request = {
      ...create,
      confirmationToken: preview.confirmationToken!,
    };
    await expect(
      service.apply(request, { ...admin, supabaseUserId: 'otro' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.apply({ ...request, input: { nombre: 'EQUIPO' } }, admin),
    ).rejects.toMatchObject({ status: 400 });
    expect(consume).not.toHaveBeenCalled();
    const results = await Promise.allSettled([
      service.apply(request, admin),
      service.apply(request, admin),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(createTeamWithProject).toHaveBeenCalledTimes(1);
    expect(consume).toHaveBeenCalledWith(
      expect.any(String),
      'team_create',
      'admin-person',
    );
  });

  it('envía el actor autenticado al aplicar la desactivación confirmada', async () => {
    const team = {
      id: 'destino',
      name: 'Destino',
      code: 'destino',
      status: 'active' as const,
    };
    context.teams.push(team);
    context.destination = { ...team, isPool: false, members: [] };
    setStatus.mockResolvedValue({
      ...team,
      status: 'inactive',
      movedToPool: [],
    });
    const edit: TeamPreviewDto = {
      operation: 'team_edit',
      input: { equipo_id: team.id, estado: 'inactive' },
    };
    const preview = await service.preview(edit, admin);
    await expect(
      service.apply(
        { ...edit, confirmationToken: preview.confirmationToken! },
        admin,
      ),
    ).resolves.toMatchObject({ resumen: 'Destino está inactivo.' });
    expect(setStatus).toHaveBeenCalledWith(
      team.id,
      'inactive',
      admin.supabaseUserId,
    );
  });

  it('consume la confirmación antes de recalcular y rechaza un plan cambiado sin escribir', async () => {
    const preview = await service.preview(create, admin);
    const request = {
      ...create,
      confirmationToken: preview.confirmationToken!,
    };
    context.projects.push({
      clientId: 'cliente',
      clientName: 'Equipo',
      clientCode: 'equipo',
      clientStatus: 'active',
      projects: [],
    });
    await expect(service.apply(request, admin)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('Genera otra vista previa'),
    });
    expect(consume.mock.invocationCallOrder[0]).toBeLessThan(
      load.mock.invocationCallOrder[1],
    );
    expect(createTeamWithProject).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    await expect(service.apply(request, admin)).rejects.toMatchObject({
      status: 400,
    });
  });

  it('omite el token si quedan preguntas, y no envía el plan interno al cliente', async () => {
    const preview = await service.preview(
      {
        ...create,
        input: { nombre: 'Equipo', miembros: [{ nombre: 'Ana' }] },
      },
      admin,
    );
    expect(preview.confirmationToken).toBeNull();
    expect(preview.filas[0].preguntas).toHaveLength(2);
    expect(preview.filas[0]).not.toHaveProperty('steps');
  });

  it('envía los otros equipos del plan a la RPC de baja', async () => {
    const destination = {
      id: 'destino',
      name: 'Destino',
      code: 'destino',
      status: 'active' as const,
    };
    const person: Person = {
      id: 'ana',
      name: 'Ana',
      email: 'ana@x.com',
      role: 'Ingeniero de Software',
      activeRoleCodes: ['SOFTWARE_ENGINEER'],
      teamIds: ['otro', 'destino'],
      authOnly: false,
      onVacationOrCovering: false,
    };
    context.teams.push(destination);
    context.users.teams.set(destination.id, {
      ...destination,
      active: true,
      hasOpenProject: true,
      leaders: { architect: null, scrumMaster: null },
    });
    context.destination = {
      ...destination,
      isPool: false,
      members: [
        {
          id: person.id!,
          name: person.name,
          role: person.role,
          isMember: true,
          leaderRole: null,
          onVacation: false,
          covering: false,
        },
      ],
    };
    context.directory.push({
      id: 'ana',
      name: person.name,
      email: person.email,
    });
    context.users.people.set(person.email, person);
    removeMember.mockResolvedValue({ employeeId: 'ana', movedToPool: false });
    const edit: TeamPreviewDto = {
      operation: 'team_edit',
      input: {
        equipo_id: destination.id,
        miembros: [],
        miembros_fuera: [{ correo: person.email, accion: 'quitar' }],
      },
    };
    const preview = await service.preview(edit, admin);
    expect(preview.confirmationToken).toEqual(expect.any(String));
    const result = await service.apply(
      { ...edit, confirmationToken: preview.confirmationToken! },
      admin,
    );
    expect(removeMember).toHaveBeenCalledWith(
      destination.id,
      'ana',
      admin.supabaseUserId,
      ['otro'],
    );
    expect(result.filas[0].aplicados).toEqual(['Se quitó del equipo']);
  });

  it('conserva el renombre y el rol aplicado, detiene esa fila y sigue con la siguiente', async () => {
    for (const id of ['destino', 'origen']) {
      const team = { id, name: id, code: id, status: 'active' as const };
      context.teams.push(team);
      context.users.teams.set(id, {
        ...team,
        active: true,
        hasOpenProject: true,
        leaders: { architect: null, scrumMaster: null },
      });
    }
    context.destination = { ...context.teams[0], isPool: false, members: [] };
    for (const name of ['Ana', 'Eva']) {
      const email = `${name.toLowerCase()}@x.com`;
      const person: Person = {
        id: name,
        name,
        email,
        role: 'Ingeniero de Software',
        activeRoleCodes: ['SOFTWARE_ENGINEER'],
        teamIds: ['origen'],
        authOnly: false,
        onVacationOrCovering: false,
      };
      context.directory.push({ id: name, name, email });
      context.users.people.set(email, person);
    }
    const edit: TeamPreviewDto = {
      operation: 'team_edit',
      input: {
        equipo_id: 'destino',
        nombre: 'Nuevo',
        miembros: [
          {
            correo: 'ana@x.com',
            rol: 'Scrum Master',
            cambiar_rol: true,
            designar_como_lider: true,
          },
          { correo: 'eva@x.com' },
        ],
      },
    };
    execute.mockImplementation(
      async (operation: string, plan: { input: { correo: string } }) => {
        const person = context.users.people.get(plan.input.correo)!;
        if (operation === 'user_role') {
          person.role = 'Scrum Master';
          person.activeRoleCodes = ['SCRUM_MASTER'];
          return { estado: 'aplicado' };
        }
        if (person.name === 'Ana')
          return { estado: 'falló', detalle: 'Falló la rotación' };
        return { estado: 'aplicado' };
      },
    );
    const preview = await service.preview(edit, admin);
    expect(preview.confirmationToken).toEqual(expect.any(String));
    const applied = await service.apply(
      { ...edit, confirmationToken: preview.confirmationToken! },
      admin,
    );
    expect(applied.resumen).toContain('ahora se llama Nuevo');
    expect(applied.filas).toMatchObject([
      {
        persona: 'Ana',
        aplicados: [expect.stringContaining('Cambió al rol')],
        error: 'Falló la rotación',
        reintentar: expect.stringContaining('editar_equipo'),
      },
      { persona: 'Eva', aplicados: ['Se movió desde origen'] },
    ]);
    expect(execute.mock.calls.map(([operation]) => operation)).toEqual([
      'user_role',
      'user_move',
      'user_move',
    ]);
    expect(rename.mock.invocationCallOrder[0]).toBeLessThan(
      execute.mock.invocationCallOrder[0],
    );
    expect(userContext).toHaveBeenCalledTimes(3);
  });

  it('designa después de crear, con el UUID real y sin reenviar resultados de Auth', async () => {
    const input: TeamPreviewDto = {
      ...create,
      input: {
        nombre: 'Equipo',
        miembros: [
          {
            nombre: 'Ana',
            correo: 'ana@x.com',
            rol: 'Arquitecto',
            designar_como_lider: true,
          },
        ],
      },
    };
    createTeamWithProject.mockImplementation(async () => {
      context.users.teams.set('nuevo', {
        id: 'nuevo',
        code: 'equipo',
        name: 'Equipo',
        active: true,
        hasOpenProject: true,
        leaders: { architect: null, scrumMaster: null },
      });
      return { teamId: 'nuevo', name: 'Equipo' };
    });
    execute.mockImplementation(async (operation: string) => {
      if (operation === 'user_create') {
        context.users.people.set('ana@x.com', {
          id: 'ana',
          name: 'Ana',
          email: 'ana@x.com',
          role: 'Arquitecto',
          activeRoleCodes: ['ARCHITECT'],
          teamIds: ['nuevo'],
          authOnly: false,
          onVacationOrCovering: false,
        });
        return { estado: 'creada', password: 'valor interno' };
      }
      return { estado: 'aplicado' };
    });
    const preview = await service.preview(input, admin);
    const result = await service.apply(
      { ...input, confirmationToken: preview.confirmationToken! },
      admin,
    );
    expect(
      execute.mock.calls.map(([operation, plan]) => [
        operation,
        plan.input.equipo_id,
      ]),
    ).toEqual([
      ['user_create', 'nuevo'],
      ['leader_designate', 'nuevo'],
    ]);
    expect(result.filas[0].aplicados).toEqual([
      'Se creó a Ana como Arquitecto',
      'Se designó como Arquitecto',
    ]);
    expect(JSON.stringify(result)).not.toContain('valor interno');
  });
});
