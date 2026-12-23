import {
  ExecutionContext,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { AdminGuard } from '../auth/admin.guard';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { OrganizationRepository } from '../organization/repositories/organization.repository';
import { OrganizationService } from '../organization/services/organization.service';
import { SupabaseClient } from '../supabase/supabase.client';
import {
  AbsencesController,
  CoveragesController,
} from './coverages.controller';
import { CoveragesService } from './coverages.service';
import {
  CoverageDatesDto,
  EndCoverageDto,
  PlanCoverageDto,
} from './coverages.dto';
import { readCoverageWarnings } from './coverage-reads';

const input = {
  startDate: '2026-12-17',
  endDate: '2026-12-18',
  employeeId: 'replacement',
  teamId: 'a',
};
const user = (role: string, employeeId: string) =>
  ({ role, employeeId, supabaseUserId: 'auth' }) as AuthenticatedUser;
const saved = {
  id: 'coverage',
  team_id: 'a',
  employee_id: 'replacement',
  absence_id: null,
  start_date: input.startDate,
  end_date: input.endDate,
  cancelled_at: null,
};
const architect = user('Arquitecto', 'architect');
const scrum = user('Scrum Master', 'scrum');
const admin = user('Admin', 'admin');

describe('Lectura del aviso de coberturas', () => {
  it.each([
    ['cobertura vencida', 'ended', '2026-12-16'],
    ['sprint desplazado fuera de la cobertura', 'outside_sprint', '2026-12-19'],
    ['cobertura cancelada', 'cancelled', null],
    ['cobertura acortada', 'ended', '2026-12-15'],
    ['dos coberturas vencidas', 'ended', '2026-12-17'],
  ])('mapea una sola HU con %s', async (_case, reason, coverageUntil) => {
    const rpc = jest.fn().mockResolvedValue({
      data: [
        {
          team_id: 'a',
          sprint_id: 'sprint',
          sprint_name: 'Sprint-1',
          story_id: 'story',
          story_code: 'HU-1',
          story_name: 'Historia',
          employee_id: 'replacement',
          employee_name: 'Ana',
          coverage_until: coverageUntil,
          reason,
        },
      ],
      error: null,
    });
    const db = { rpc } as unknown as ReturnType<SupabaseClient['getV2Client']>;
    await expect(readCoverageWarnings(db, ['a'], 'sprint')).resolves.toEqual([
      {
        teamId: 'a',
        sprintId: 'sprint',
        sprintName: 'Sprint-1',
        storyId: 'story',
        storyCode: 'HU-1',
        storyName: 'Historia',
        employeeId: 'replacement',
        employeeName: 'Ana',
        coverageUntil,
        reason,
      },
    ]);
    expect(rpc).toHaveBeenCalledWith('get_coverage_story_warnings', {
      p_team_ids: ['a'],
      p_sprint_id: 'sprint',
    });
  });

  it.each(['integrante vigente', 'líder vigente', 'cobertura que coincide'])(
    'devuelve la lista vacía de la RPC para %s',
    async () => {
      const db = {
        rpc: jest.fn().mockResolvedValue({ data: [], error: null }),
      } as unknown as ReturnType<SupabaseClient['getV2Client']>;
      await expect(readCoverageWarnings(db, ['a'], 'sprint')).resolves.toEqual(
        [],
      );
    },
  );
});

describe('CoveragesService', () => {
  const rpc = jest.fn();
  const from = jest.fn();
  const orgRepository = {
    findTeamLeaders: jest.fn(),
    isEmployeeInTeam: jest.fn(),
  };
  const findTeam = jest.fn();
  let service: CoveragesService;

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-18T00:00:00Z'));
    orgRepository.findTeamLeaders.mockImplementation((id: string) =>
      Promise.resolve({
        architect: { id: id === 'a' ? 'architect' : 'other' },
        scrumMaster: { id: id === 'a' ? 'scrum' : 'other' },
      }),
    );
    orgRepository.isEmployeeInTeam.mockResolvedValue(true);
    findTeam.mockResolvedValue({ data: { id: 'a' }, error: null });
    const module = await Test.createTestingModule({
      providers: [
        CoveragesService,
        OrganizationService,
        { provide: OrganizationRepository, useValue: orgRepository },
        {
          provide: SupabaseClient,
          useValue: { getV2Client: () => ({ rpc, from }) },
        },
      ],
    }).compile();
    service = module.get(CoveragesService);
  });

  afterEach(() => jest.useRealTimers());

  it.each([admin, architect])(
    'planifica un lote autorizado para $role',
    async (actor) => {
      rpc.mockResolvedValue({ data: [saved], error: null });
      await expect(
        service.plan({ coverages: [input] }, actor),
      ).resolves.toMatchObject([{ id: 'coverage', status: 'active' }]);
      expect(rpc).toHaveBeenCalledWith('plan_coverage', {
        p_created_by: 'auth',
        p_payload: {
          absence_id: null,
          coverages: [
            {
              employee_id: 'replacement',
              team_id: 'a',
              start_date: input.startDate,
              end_date: input.endDate,
            },
          ],
        },
      });
    },
  );

  it.each([
    [architect, [{ ...input, teamId: 'b' }]],
    [architect, [input, { ...input, teamId: 'b' }]],
    [scrum, [input]],
    [user('Ingeniero de Software', 'replacement'), [input]],
  ])(
    'rechaza el lote completo si $role no lidera un destino como arquitecto',
    async (actor, coverages) => {
      await expect(service.plan({ coverages }, actor)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  describe('list', () => {
    beforeEach(() => {
      const teamQuery = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        is: jest.fn().mockReturnThis(),
        maybeSingle: findTeam,
      };
      const coverageQuery = {
        select: jest.fn().mockReturnThis(),
        or: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({
            data: [
              {
                ...saved,
                employee: { full_name: 'Ana' },
                team: { name: 'Alfa' },
              },
            ],
            error: null,
          }).then(resolve),
      };
      from.mockImplementation((table: string) =>
        table === 'teams' ? teamQuery : coverageQuery,
      );
      rpc.mockResolvedValue({
        data: [
          {
            story_id: 'hu',
            employee_id: 'replacement',
            reason: 'cancelled',
            coverage_until: null,
          },
        ],
        error: null,
      });
    });

    it.each([admin, architect, scrum])(
      'lee coberturas del equipo como $role designado o Admin',
      async (actor) => {
        await expect(service.list('a', actor)).resolves.toMatchObject({
          coverages: [{ employeeName: 'Ana', teamName: 'Alfa' }],
          warnings: [
            { storyId: 'hu', reason: 'cancelled', coverageUntil: null },
          ],
        });
        expect(rpc).toHaveBeenCalledWith('get_coverage_story_warnings', {
          p_team_ids: ['a'],
          p_sprint_id: null,
        });
      },
    );

    it.each([
      user('Ingeniero de Software', 'member'),
      user('Arquitecto', 'non-designated'),
      user('Ingeniero de Software', 'replacement'),
    ])(
      'deniega la lectura a $employeeId con acceso al equipo',
      async (actor) => {
        await expect(service.list('a', actor)).rejects.toBeInstanceOf(
          ForbiddenException,
        );
        expect(orgRepository.isEmployeeInTeam).not.toHaveBeenCalled();
        expect(from).not.toHaveBeenCalledWith('team_coverage_assignments');
        expect(rpc).not.toHaveBeenCalled();
      },
    );

    it.each([admin, scrum])(
      'conserva TEAM_NOT_FOUND para $role',
      async (actor) => {
        findTeam.mockResolvedValueOnce({ data: null, error: null });
        await expect(service.list('missing', actor)).rejects.toMatchObject({
          status: 404,
          response: { code: 'TEAM_NOT_FOUND' },
        });
        expect(orgRepository.findTeamLeaders).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalled();
      },
    );

    it('exige teamId para un usuario sin rol de Admin', async () => {
      await expect(service.list(undefined, scrum)).rejects.toMatchObject({
        status: 400,
        response: { code: 'TEAM_REQUIRED' },
      });
      expect(from).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    });

    it('permite al Admin consultar todos los equipos', async () => {
      await service.list(undefined, admin);
      expect(rpc).toHaveBeenCalledWith('get_coverage_story_warnings', {
        p_team_ids: null,
        p_sprint_id: null,
      });
    });
  });

  it.each([
    { actor: architect, teamId: 'b' },
    { actor: scrum, teamId: 'b' },
    { actor: user('Arquitecto', 'former-leader'), teamId: 'a' },
    { actor: user('Ingeniero de Software', 'replacement'), teamId: 'a' },
  ])(
    'deniega opciones a $actor.employeeId sin designación en $teamId',
    async ({ actor, teamId }) => {
      await expect(
        service.options(
          { teamId, from: input.startDate, to: input.endDate },
          actor,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(from).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    { actor: admin, forPlanning: undefined },
    { actor: architect, forPlanning: undefined },
    { actor: scrum, forPlanning: undefined },
    { actor: admin, forPlanning: 'true' },
    { actor: architect, forPlanning: 'true' },
  ] as const)(
    'muestra disponibilidad para $actor.role con forPlanning=$forPlanning',
    async ({ actor, forPlanning }) => {
      const query = (rows: unknown[]) => ({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        is: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        lte: jest.fn().mockReturnThis(),
        gte: jest.fn().mockReturnThis(),
        or: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        neq: jest.fn().mockReturnThis(),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve),
      });
      const pool = query(
        ['ana', 'bea', 'carla'].map((id) => ({
          employee_id: id,
          employee: { full_name: id, email: id + '@example.test' },
        })),
      );
      const holders = query([
        {
          employee_id: 'holder',
          employee: { full_name: 'Titular', email: 'titular@example.test' },
        },
      ]);
      const busy = query([{ employee_id: 'bea' }]);
      const absence = query([{ employee_id: 'ana' }]);
      const vacations = query([
        {
          id: 'absence',
          employee_id: 'holder',
          team_id: 'a',
          start_date: '2026-12-18',
          end_date: '2026-12-18',
          status: 'planned',
        },
      ]);
      from
        .mockReturnValueOnce({
          ...query([]),
          maybeSingle: jest.fn().mockResolvedValue({
            data: { status: 'active', code: 'alfa', name: 'Alfa' },
          }),
        })
        .mockReturnValueOnce(pool)
        .mockReturnValueOnce(holders)
        .mockReturnValueOnce(absence)
        .mockReturnValueOnce(busy)
        .mockReturnValueOnce(vacations);
      await expect(
        service.options(
          { teamId: 'a', from: '2026-12-18', to: '2026-12-19', forPlanning },
          actor,
        ),
      ).resolves.toEqual({
        teamName: 'Alfa',
        ...(forPlanning && {
          members: [
            { id: 'holder', name: 'Titular', email: 'titular@example.test' },
          ],
        }),
        pool: [
          {
            id: 'ana',
            name: 'ana',
            ...(forPlanning && { email: 'ana@example.test' }),
            available: false,
            reason: 'MEMBER_ON_VACATION',
          },
          {
            id: 'bea',
            name: 'bea',
            ...(forPlanning && { email: 'bea@example.test' }),
            available: false,
            reason: 'COVERAGE_OVERLAP',
          },
          {
            id: 'carla',
            name: 'carla',
            ...(forPlanning && { email: 'carla@example.test' }),
            available: true,
            reason: null,
          },
        ],
        absences: [
          {
            id: 'absence',
            employeeId: 'holder',
            employeeName: 'Titular',
            teamId: 'a',
            startDate: '2026-12-18',
            endDate: '2026-12-18',
            status: 'planned',
          },
        ],
      });
      expect(pool.lte).toHaveBeenCalledWith('started_at', '2026-12-18');
      expect(vacations.gte).toHaveBeenCalledWith('end_date', '2026-12-17');
      expect(busy.gte).toHaveBeenCalledWith('end_date', '2026-12-18');
      expect(busy.lte).toHaveBeenCalledWith('start_date', '2026-12-19');
    },
  );

  it('deniega las opciones de planificación al SM designado del equipo', async () => {
    await expect(
      service.options(
        {
          teamId: 'a',
          from: input.startDate,
          to: input.endDate,
          forPlanning: 'true',
        },
        scrum,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(from).not.toHaveBeenCalled();
  });

  it('usa el equipo persistido al editar y terminar', async () => {
    const maybeSingle = jest
      .fn()
      .mockResolvedValue({ data: { team_id: 'b' }, error: null });
    from.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      maybeSingle,
    });
    await expect(
      service.updateCoverage('coverage', input, architect),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.endCoverage('coverage', '2026-12-16', architect),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rpc).not.toHaveBeenCalled();
    maybeSingle.mockResolvedValue({ data: { team_id: 'a' }, error: null });
    rpc.mockResolvedValue({
      data: { ...saved, cancelled_at: '2026-12-18T00:00:00Z' },
      error: null,
    });
    await expect(
      service.updateCoverage('coverage', input, architect),
    ).resolves.toMatchObject({ id: 'coverage' });
    await expect(
      service.endCoverage('coverage', '2026-12-16', architect),
    ).resolves.toMatchObject({ status: 'cancelled' });
    expect(rpc).toHaveBeenLastCalledWith('end_coverage', {
      p_coverage_id: 'coverage',
      p_last_day: '2026-12-16',
      p_ended_by: 'auth',
    });
  });

  it.each([
    ['P0001', 'ALREADY_STARTED', 409],
    ['P0001', 'COVERAGE_OVERLAP', 409],
    ['P0001', 'COVERAGE_OUTSIDE_ABSENCE', 409],
    ['P0001', 'INVALID_COVERAGE_DATES', 400],
    ['P0001', 'ABSENCE_NOT_FOUND', 404],
    ['P0001', 'TEAM_INACTIVE', 409],
    ['40001', null, 409],
  ])(
    'traduce %s (%s) al contrato de negocio',
    async (code, details, statusCode) => {
      rpc.mockResolvedValue({
        data: null,
        error: { code, details, message: 'Motivo de la operación' },
      });
      await expect(
        service.plan({ coverages: [input] }, admin),
      ).rejects.toMatchObject({
        response: {
          code: details ?? code,
          statusCode,
          message: 'Motivo de la operación',
        },
      });
    },
  );

  it('registra, edita y termina unas vacaciones sin reemplazo', async () => {
    const absence = {
      ...saved,
      status: 'planned',
      employee_id: 'holder',
      reason: null,
    };
    rpc.mockResolvedValue({ data: absence, error: null });
    await expect(
      service.registerAbsence(
        {
          employeeId: 'holder',
          startDate: input.startDate,
          endDate: input.endDate,
        },
        admin,
      ),
    ).resolves.toMatchObject({ employeeId: 'holder', status: 'active' });
    expect(rpc).toHaveBeenLastCalledWith('register_absence', {
      p_created_by: 'auth',
      p_payload: expect.objectContaining({
        employee_id: 'holder',
        coverages: [],
      }),
    });
    await service.updateAbsence('absence', input, admin);
    expect(rpc).toHaveBeenLastCalledWith('update_absence', {
      p_absence_id: 'absence',
      p_start_date: input.startDate,
      p_end_date: input.endDate,
      p_updated_by: 'auth',
    });
    await service.endAbsence('absence', { lastDay: input.endDate }, admin);
    expect(rpc).toHaveBeenLastCalledWith('end_absence', {
      p_absence_id: 'absence',
      p_last_day: input.endDate,
      p_ended_by: 'auth',
      p_keep_coverages: false,
    });
    await new AbsencesController(service).end(
      'absence',
      { lastDay: input.endDate, keepCoverages: true },
      admin,
    );
    expect(rpc).toHaveBeenLastCalledWith('end_absence', {
      p_absence_id: 'absence',
      p_last_day: input.endDate,
      p_ended_by: 'auth',
      p_keep_coverages: true,
    });
  });

  it('lista el nombre de un equipo inactivo y admite vacaciones sin equipo', async () => {
    const rows = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve({
          data: [
            {
              ...saved,
              team: { name: 'Equipo archivado', status: 'inactive' },
            },
            { ...saved, id: 'without-team', team_id: null, team: null },
          ],
          error: null,
        }).then(resolve),
    };
    from.mockReturnValue(rows);
    await expect(service.listAbsences()).resolves.toMatchObject([
      { teamName: 'Equipo archivado' },
      { teamName: null },
    ]);
    expect(rows.select).toHaveBeenCalledWith(
      expect.stringContaining('team:teams!team_id(name)'),
    );
    expect(rows.eq.mock.calls).toEqual([['absence_type', 'vacation']]);
  });
});

describe('Permisos de ausencias', () => {
  it.each([true, false, undefined, null, 'true'])(
    'valida keepCoverages=%p en el cuerpo de la ruta de vacaciones',
    async (keepCoverages) => {
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      const body = {
        lastDay: input.endDate,
        ...(keepCoverages !== undefined && { keepCoverages }),
      };
      const absencesDto = Reflect.getMetadata(
        'design:paramtypes',
        AbsencesController.prototype,
        'end',
      )[1] as typeof EndCoverageDto;
      const coveragesDto = Reflect.getMetadata(
        'design:paramtypes',
        CoveragesController.prototype,
        'end',
      )[1] as typeof EndCoverageDto;
      const validate = (metatype: typeof EndCoverageDto) =>
        pipe.transform(body, { type: 'body', metatype });
      if (keepCoverages === null || typeof keepCoverages === 'string') {
        await expect(validate(absencesDto)).rejects.toThrow();
      } else {
        await expect(validate(absencesDto)).resolves.toMatchObject(body);
      }
      if (keepCoverages !== undefined)
        await expect(validate(coveragesDto)).rejects.toThrow();
    },
  );

  it.each([
    admin,
    architect,
    scrum,
    user('Ingeniero de Software', 'replacement'),
  ])('aplica el guard de Admin a todas las rutas para $role', (actor) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AbsencesController)).toContain(
      AdminGuard,
    );
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ user: actor }) }),
    } as ExecutionContext;
    const guard = new AdminGuard();
    if (actor.role === 'Admin') expect(guard.canActivate(ctx)).toBe(true);
    else expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });
});

describe('Validación de coberturas', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  it.each(['2026-02-29', '2026-12-17T00:00:00Z', '0000-01-01'])(
    'rechaza la fecha %s',
    async (startDate) => {
      await expect(
        pipe.transform(
          { startDate, endDate: '2026-12-17' },
          { type: 'body', metatype: CoverageDatesDto },
        ),
      ).rejects.toMatchObject({ status: 400 });
    },
  );
  it.each([
    { coverages: [] },
    { coverages: [{ ...input, teamId: 'invalid' }] },
  ])('rechaza un lote vacío o inválido (%j)', async ({ coverages }) => {
    await expect(
      pipe.transform(
        { coverages },
        { type: 'body', metatype: PlanCoverageDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
  it('impide enviar el equipo al editar', async () => {
    await expect(
      pipe.transform(
        { ...input },
        { type: 'body', metatype: CoverageDatesDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
