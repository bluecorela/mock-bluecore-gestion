import { Test } from '@nestjs/testing';
import { BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserAdminService } from './user-admin.service';
import { UserAdminRepository } from './user-admin.repository';
import { leaderExceptionFromSupabase } from '../auth/leader-error-codes';
import { AuthService } from '../auth/auth.service';
import { RotationService } from '../rotation/rotation.service';
import { OrganizationService } from '../organization/services/organization.service';
import { LoadConfirmationService } from '../sprints/load/load-confirmation.service';
import { CreateRow, Person, PlanContext, RowResult } from './user-admin.types';
import { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';

const admin = { supabaseUserId: 'admin', role: 'Admin' } as AuthenticatedUser;
const input: CreateRow = {
  nombre: 'Ana',
  correo: 'ana@x.com',
  rol: 'Arquitecto',
  equipo_id: 'A',
};
const person: Person = {
  id: 'ana',
  name: 'Ana',
  email: input.correo,
  role: 'Arquitecto',
  teamIds: ['A'],
  activeRoleCodes: ['ARCHITECT'],
  onVacationOrCovering: false,
  authOnly: false,
};
const changed =
  'El movimiento o cargo de origen cambió desde la vista previa; genera la vista previa de nuevo';
const invalid =
  'La confirmación no es válida o venció; genera la vista previa de nuevo';
describe('UserAdminService', () => {
  let service: UserAdminService;
  let ctx: PlanContext;
  const repo = {
    loadContext: jest.fn(),
    findUsers: jest.fn(),
    consumeConfirmation: jest.fn(),
    findCurrentScrumMasterId: jest.fn(),
  };
  const auth = {
    createUser: jest.fn(),
    updateUser: jest.fn(),
    getLeadershipOptions: jest.fn(),
  };
  const rotation = { rotatePersonnel: jest.fn() };
  const org = { replaceTeamLeader: jest.fn() };
  beforeEach(async () => {
    jest.resetAllMocks();
    org.replaceTeamLeader.mockResolvedValue({});
    const used = new Set<string>();
    repo.consumeConfirmation.mockImplementation((id: string) => {
      if (used.has(id))
        throw new BadRequestException(
          'Esta confirmación ya se usó; genera la vista previa de nuevo',
        );
      used.add(id);
      return Promise.resolve();
    });
    ctx = {
      ambiguousEmails: new Set(),
      people: new Map(),
      teams: new Map(
        ['A', 'B'].map((id) => [
          id,
          {
            id,
            name: id,
            code: id,
            active: true,
            hasOpenProject: true,
            leaders: { architect: null, scrumMaster: null },
          },
        ]),
      ),
    };
    repo.loadContext.mockImplementation(() => Promise.resolve(ctx));
    auth.createUser.mockResolvedValue({ personnelId: 'ana', emailSent: true });
    auth.updateUser.mockResolvedValue({ designation: null });
    auth.getLeadershipOptions.mockResolvedValue({
      currentLeadership: [],
      teams: [],
    });
    const module = await Test.createTestingModule({
      providers: [
        UserAdminService,
        LoadConfirmationService,
        { provide: ConfigService, useValue: { get: () => 'a'.repeat(32) } },
        { provide: UserAdminRepository, useValue: repo },
        { provide: AuthService, useValue: auth },
        { provide: RotationService, useValue: rotation },
        { provide: OrganizationService, useValue: org },
      ],
    }).compile();
    service = module.get(UserAdminService);
  });
  const token = async () =>
    (await service.previewCreate([input], admin)).rows[0].confirmationToken!;
  it.each(['mover', 'designar'] as const)(
    'bloquea correo ambiguo al %s, incluso tras emitir token',
    async (operation) => {
      const sm = {
        ...person,
        role: 'Scrum Master',
        activeRoleCodes: ['SCRUM_MASTER'],
      };
      ctx.people.set(input.correo, sm);
      ctx.teams.get('A')!.leaders.scrumMaster = {
        ...sm,
        id: 'otra',
        name: 'Otra Ana',
      };
      const row = {
        correo: input.correo,
        equipo_id: 'B',
        equipo_destino_id: 'B',
        rol: 'Scrum Master' as const,
        designar_como_lider: true,
      };
      const preview = () =>
        operation === 'mover'
          ? service.previewMove(row, admin)
          : service.previewDesignate(row, admin);
      const confirmation = (await preview()).rows[0].confirmationToken!;
      expect(confirmation).toBeTruthy();
      ctx.ambiguousEmails.add(input.correo);
      expect((await preview()).rows[0]).toMatchObject({
        errors: ['Hay varias personas con este correo; corrígelo desde la web'],
        confirmationToken: null,
      });
      const result =
        operation === 'mover'
          ? await service.applyMove(row, confirmation, admin)
          : await service.applyDesignate(row, confirmation, admin);
      expect(result.estado).toBe('falló');
      expect(org.replaceTeamLeader).not.toHaveBeenCalled();
      expect(rotation.rotatePersonnel).not.toHaveBeenCalled();
      expect(auth.updateUser).not.toHaveBeenCalled();
    },
  );
  it('incluye el warning de correo sin exponer la contraseña', async () => {
    auth.createUser.mockImplementation(({ password }: { password: string }) =>
      Promise.resolve({
        personnelId: 'ana',
        emailSent: false,
        warning: 'Correo no disponible: ' + password,
      }),
    );
    const result = await service.applyCreate(input, await token(), admin);
    expect(result).toMatchObject({
      estado: 'creada, correo no enviado',
      detalle: 'Correo no disponible: [contraseña oculta]',
    });
    const payload = auth.createUser.mock.calls[0][0] as { password: string };
    expect(JSON.stringify(result)).not.toContain(payload.password);
  });
  it('un error bloquea los tokens de todo el lote', async () => {
    const result = await service.previewCreate(
      [input, { ...input, correo: 'otro@x.com', equipo_id: 'no' }],
      admin,
    );
    expect(result.errors).toBeGreaterThan(0);
    expect(
      result.rows.every(
        (r) => r.confirmationToken === null && r.expiresAt === null,
      ),
    ).toBe(true);
  });
  it.each(['fila', 'admin', 'contenido', 'operación', 'vencido'])(
    'rechaza token cambiado: %s',
    async (kind) => {
      const confirmation = await token();
      let result: Promise<unknown>;
      if (kind === 'operación')
        result = service.applyRole(
          { correo: input.correo, rol: input.rol },
          confirmation,
          admin,
        );
      else {
        if (kind === 'vencido')
          jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000);
        result = service.applyCreate(
          {
            ...input,
            ...(kind === 'fila'
              ? { correo: 'otra@x.com' }
              : kind === 'contenido'
                ? { nombre: 'Otro' }
                : {}),
          },
          confirmation,
          kind === 'admin' ? { ...admin, supabaseUserId: 'otro' } : admin,
        );
      }
      await expect(result).rejects.toThrow(new BadRequestException(invalid));
      jest.restoreAllMocks();
      expect(auth.createUser).not.toHaveBeenCalled();
    },
  );
  it('no expone contraseña en respuestas, token ni logs y propaga auditoría', async () => {
    const logs = ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'].map(
      (method) =>
        jest
          .spyOn(Logger.prototype, method as 'log')
          .mockImplementation(() => undefined),
    );
    const preview = await service.previewCreate([input], admin);
    const result = await service.applyCreate(
      input,
      preview.rows[0].confirmationToken!,
      admin,
    );
    const payload = auth.createUser.mock.calls[0][0] as { password: string };
    expect(payload.password.length).toBeGreaterThan(20);
    expect(repo.consumeConfirmation.mock.invocationCallOrder[0]).toBeLessThan(
      auth.createUser.mock.invocationCallOrder[0],
    );
    expect(auth.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        createdBy: 'admin',
        emailConfirm: true,
        sendPasswordEmail: true,
      }),
    );
    expect(
      JSON.stringify([preview, result, logs.map((log) => log.mock.calls)]),
    ).not.toContain(payload.password);
    expect(
      Buffer.from(
        preview.rows[0].confirmationToken!.split('.')[0],
        'base64url',
      ).toString(),
    ).not.toContain(payload.password);
    jest.restoreAllMocks();
  });
  it('reporta correo no enviado', async () => {
    auth.createUser.mockResolvedValue({ personnelId: 'ana', emailSent: false });
    expect(
      await service.applyCreate(input, await token(), admin),
    ).toMatchObject({
      estado: 'creada, correo no enviado',
      pendientes: ['reenviar_correo'],
    });
  });
  it('conserva el alta cuando falla la designación', async () => {
    const row = { ...input, designar_como_lider: true };
    const preview = await service.previewCreate([row], admin);
    org.replaceTeamLeader.mockRejectedValue(new Error('No disponible'));
    expect(
      await service.applyCreate(row, preview.rows[0].confirmationToken!, admin),
    ).toMatchObject({
      estado: 'creada, designación fallida',
      detalle: 'No disponible',
      pendientes: ['designar_lider'],
    });
    expect(org.replaceTeamLeader).toHaveBeenCalledWith(
      'A',
      'architect',
      { employeeId: 'ana' },
      admin,
      { expectedLeaderId: null },
    );
    expect(auth.createUser).toHaveBeenCalledTimes(1);
  });
  it('revalida y omite un correo creado después del preview', async () => {
    const confirmation = await token();
    ctx.people.set(input.correo, person);
    expect((await service.applyCreate(input, confirmation, admin)).estado).toBe(
      'omitida',
    );
    expect(auth.createUser).not.toHaveBeenCalled();
  });
  it('continúa las filas independientes tras un fallo', async () => {
    const rows = [
      input,
      { ...input, correo: 'dos@x.com' },
      { ...input, correo: 'tres@x.com' },
    ];
    const preview = await service.previewCreate(rows, admin);
    auth.createUser
      .mockResolvedValueOnce({ personnelId: 'ana', emailSent: true })
      .mockRejectedValueOnce(new Error('Fallo de alta'))
      .mockResolvedValueOnce({ personnelId: 'tres', emailSent: true });
    const results: RowResult[] = [];
    for (const [i, row] of rows.entries())
      results.push(
        await service.applyCreate(
          row,
          preview.rows[i].confirmationToken!,
          admin,
        ),
      );
    expect(results.map((r) => r.estado)).toEqual(['creada', 'falló', 'creada']);
    expect(results[1].detalle).toBe('Fallo de alta');
    expect(results[1]).not.toHaveProperty('stack');
  });
  it('no emite tokens para cambios de rol ni designaciones sin cambios', async () => {
    ctx.people.set(input.correo, person);
    ctx.teams.get('A')!.leaders.architect = person;
    expect(
      (
        await service.previewRole(
          { correo: input.correo, rol: input.rol },
          admin,
        )
      ).rows[0].confirmationToken,
    ).toBeNull();
    expect(
      (
        await service.previewDesignate(
          { correo: input.correo, rol: 'Arquitecto', equipo_id: 'A' },
          admin,
        )
      ).rows[0].confirmationToken,
    ).toBeNull();
  });
  it('omite si el rol ya cambió tras el preview', async () => {
    ctx.people.set(input.correo, person);
    const row = { correo: input.correo, rol: 'Ingeniero de QA' as const };
    const preview = await service.previewRole(row, admin);
    ctx.people.set(input.correo, { ...person, role: row.rol });
    expect(
      (await service.applyRole(row, preview.rows[0].confirmationToken!, admin))
        .estado,
    ).toBe('omitida');
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
  it('cambia el rol usando AuthService', async () => {
    ctx.people.set(input.correo, person);
    const row = { correo: input.correo, rol: 'Ingeniero de QA' as const };
    const preview = await service.previewRole(row, admin);
    expect(
      (await service.applyRole(row, preview.rows[0].confirmationToken!, admin))
        .estado,
    ).toBe('aplicado');
    expect(repo.consumeConfirmation.mock.invocationCallOrder[0]).toBeLessThan(
      auth.updateUser.mock.invocationCallOrder[0],
    );
    expect(auth.updateUser).toHaveBeenCalledWith(
      'ana',
      { role: row.rol },
      'admin',
    );
  });
  describe('confirmación de cambio de rol y designación', () => {
    const teamId = '11111111-1111-4111-8111-111111111111';
    const leaderId = '22222222-2222-4222-8222-222222222222';
    const anotherId = '33333333-3333-4333-8333-333333333333';
    const row = {
      correo: input.correo,
      rol: 'Arquitecto' as const,
      equipo_id: teamId,
      reemplazar: true,
    };
    const options = (id = leaderId) => ({
      currentLeadership: [],
      teams: [
        {
          teamId,
          teamName: 'Beta',
          hasActiveProject: true,
          currentLeader: { id, name: 'Luis', isAdmin: false },
        },
      ],
    });
    const confirmation = async () =>
      (await service.previewRole(row, admin)).rows[0].confirmationToken!;

    beforeEach(() => {
      ctx.people.set(input.correo, { ...person, role: 'Ingeniero de QA' });
      auth.getLeadershipOptions.mockResolvedValue(options());
    });

    it('firma equipo, decisión e identidad del líder y aplica con AuthService', async () => {
      const token = await confirmation();
      const designate = { teamId, replace: true, expectedLeaderId: leaderId };
      expect(
        JSON.parse(Buffer.from(token.split('.')[2], 'base64url').toString()),
      ).toEqual({
        employeeId: person.id,
        designation: designate,
      });
      auth.updateUser.mockResolvedValue({
        designation: {
          teamId,
          teamName: 'Beta',
          role: 'Arquitecto',
          action: 'updated',
        },
      });

      await expect(service.applyRole(row, token, admin)).resolves.toMatchObject(
        {
          estado: 'aplicado',
          detalle: 'Arquitecto actualizado en Beta',
        },
      );
      expect(auth.updateUser).toHaveBeenCalledWith(
        person.id,
        { role: row.rol, designate },
        admin.supabaseUserId,
      );
    });

    it('rechaza si el líder cambió desde la vista previa', async () => {
      const token = await confirmation();
      auth.getLeadershipOptions.mockResolvedValue(options(anotherId));
      await expect(service.applyRole(row, token, admin)).resolves.toMatchObject(
        {
          estado: 'falló',
          detalle: expect.stringContaining('genera la vista previa de nuevo'),
        },
      );
      expect(auth.updateUser).not.toHaveBeenCalled();
    });

    it('rechaza manipular el líder firmado o la decisión de reemplazar', async () => {
      const token = await confirmation();
      const parts = token.split('.');
      parts[2] = Buffer.from(
        JSON.stringify({
          employeeId: person.id,
          designation: { teamId, replace: true, expectedLeaderId: anotherId },
        }),
      ).toString('base64url');
      await expect(
        service.applyRole(row, parts.join('.'), admin),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.applyRole({ ...row, reemplazar: false }, token, admin),
      ).rejects.toThrow(BadRequestException);
      expect(repo.consumeConfirmation).not.toHaveBeenCalled();
    });

    it('propaga PERSON_IS_LEADER de la RPC y consume el token', async () => {
      const token = await confirmation();
      const message =
        'Ana es Scrum Master de Alfa. Reemplázala primero en Equipos.';
      auth.updateUser.mockRejectedValue(
        leaderExceptionFromSupabase({
          code: 'P0001',
          details: 'PERSON_IS_LEADER',
          message,
        }),
      );
      await expect(service.applyRole(row, token, admin)).resolves.toMatchObject(
        {
          estado: 'falló',
          detalle: message,
        },
      );
      await expect(service.applyRole(row, token, admin)).rejects.toThrow(
        'Esta confirmación ya se usó',
      );
      expect(auth.updateUser).toHaveBeenCalledTimes(1);
    });
  });

  describe.each([
    'alta',
    'movimiento',
    'designar con movimiento',
    'designar',
  ] as const)('designación confirmada en %s', (operation) => {
    const teamId = operation === 'alta' || operation === 'designar' ? 'A' : 'B';
    const row = {
      ...input,
      rol: 'Arquitecto' as const,
      equipo_id: teamId,
      equipo_destino_id: teamId,
      designar_como_lider: true,
      reemplazar: true,
    };
    const leader = { ...person, id: 'lider-confirmado', name: 'Luis' };
    const another = { ...person, id: 'otro-lider', name: 'Marta' };
    const setLeader = (current: Person | null) => {
      ctx.teams.get(teamId)!.leaders.architect = current;
    };
    const preview = async () =>
      (operation === 'alta'
        ? await service.previewCreate([row], admin)
        : operation === 'movimiento'
          ? await service.previewMove(row, admin)
          : await service.previewDesignate(row, admin)
      ).rows[0].confirmationToken!;
    const apply = (token: string) =>
      operation === 'alta'
        ? service.applyCreate(row, token, admin)
        : operation === 'movimiento'
          ? service.applyMove(row, token, admin)
          : service.applyDesignate(row, token, admin);

    beforeEach(() => {
      if (operation !== 'alta') ctx.people.set(input.correo, person);
      setLeader(leader);
    });

    it('firma la selección y usa el líder confirmado en el reemplazo', async () => {
      const confirmation = await preview();
      const payload = JSON.parse(
        Buffer.from(confirmation.split('.')[2], 'base64url').toString(),
      );
      expect(payload.designation).toEqual({
        teamId,
        replace: true,
        expectedLeaderId: leader.id,
      });
      await expect(apply(confirmation)).resolves.toMatchObject({
        estado: operation === 'alta' ? 'creada' : 'aplicado',
        detalle: 'Reemplazó a Luis como arquitecto',
      });
      expect(org.replaceTeamLeader).toHaveBeenCalledWith(
        teamId,
        'architect',
        { employeeId: person.id },
        admin,
        { expectedLeaderId: leader.id },
      );
    });

    it.each(['reemplazado', 'vacante', 'ocupado'])(
      'rechaza un cargo %s entre preview y apply antes de escribir',
      async (change) => {
        if (change === 'ocupado') setLeader(null);
        const confirmation = await preview();
        setLeader(change === 'vacante' ? null : another);
        await expect(apply(confirmation)).resolves.toMatchObject({
          estado: 'falló',
          detalle:
            'La designación cambió desde la vista previa; genera la vista previa de nuevo',
        });
        expect(auth.createUser).not.toHaveBeenCalled();
        expect(auth.updateUser).not.toHaveBeenCalled();
        expect(rotation.rotatePersonnel).not.toHaveBeenCalled();
        expect(org.replaceTeamLeader).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['teamId', 'otro-equipo'],
      ['replace', false],
      ['expectedLeaderId', 'otro-lider'],
    ] as const)(
      'rechaza alterar %s en el token antes de consumirlo',
      async (key, value) => {
        const parts = (await preview()).split('.');
        const payload = JSON.parse(
          Buffer.from(parts[2], 'base64url').toString(),
        );
        payload.designation[key] = value;
        parts[2] = Buffer.from(JSON.stringify(payload)).toString('base64url');

        await expect(apply(parts.join('.'))).rejects.toThrow(invalid);
        expect(repo.consumeConfirmation).not.toHaveBeenCalled();
      },
    );

    it('envía la vacante firmada aunque cambie el líder después de replanificar', async () => {
      setLeader(null);
      const confirmation = await preview();
      auth.createUser.mockImplementationOnce(() => {
        setLeader(another);
        return Promise.resolve({ personnelId: person.id, emailSent: true });
      });
      rotation.rotatePersonnel.mockImplementationOnce(() => {
        setLeader(another);
        return Promise.resolve();
      });
      org.replaceTeamLeader.mockRejectedValueOnce(new Error('El líder cambió'));
      await expect(apply(confirmation)).resolves.toMatchObject({
        estado:
          operation === 'alta'
            ? 'creada, designación fallida'
            : operation === 'designar'
              ? 'falló'
              : 'aplicado, designación fallida',
        detalle: expect.stringContaining('El líder cambió'),
      });
      expect(org.replaceTeamLeader).toHaveBeenCalledWith(
        teamId,
        'architect',
        { employeeId: person.id },
        admin,
        { expectedLeaderId: null },
      );
    });
  });
  it('solo un apply concurrente escribe cuando el segundo consumo falla con 23505', async () => {
    const confirmation = await token();
    repo.consumeConfirmation
      .mockReset()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ code: '23505' });

    const results = await Promise.all([
      service.applyCreate(input, confirmation, admin),
      service.applyCreate(input, confirmation, admin),
    ]);

    expect(results.map((result) => result.estado).sort()).toEqual([
      'creada',
      'falló',
    ]);
    expect(repo.consumeConfirmation).toHaveBeenCalledTimes(2);
    expect(repo.consumeConfirmation.mock.calls[0]).toEqual(
      repo.consumeConfirmation.mock.calls[1],
    );
    expect(auth.createUser).toHaveBeenCalledTimes(1);
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(rotation.rotatePersonnel).not.toHaveBeenCalled();
    expect(org.replaceTeamLeader).not.toHaveBeenCalled();
  });
  it.each(['error', 'no-op'])(
    'consume el token aunque el re-plan produzca %s',
    async (outcome) => {
      const confirmation = await token();
      if (outcome === 'error') ctx.teams.get('A')!.active = false;
      else ctx.people.set(input.correo, person);

      const result = await service.applyCreate(input, confirmation, admin);

      expect(result.estado).toBe(outcome === 'error' ? 'falló' : 'omitida');
      expect(repo.consumeConfirmation).toHaveBeenCalledTimes(1);
      expect(repo.consumeConfirmation.mock.invocationCallOrder[0]).toBeLessThan(
        repo.loadContext.mock.invocationCallOrder[1],
      );
      await expect(
        service.applyCreate(input, confirmation, admin),
      ).rejects.toThrow(BadRequestException);
      expect(auth.createUser).not.toHaveBeenCalled();
    },
  );
  it('rechaza mover y designar si cambia de Arquitecto a Scrum Master', async () => {
    ctx.people.set(input.correo, person);
    const row = {
      correo: input.correo,
      equipo_destino_id: 'B',
      designar_como_lider: true,
    };
    const preview = await service.previewMove(row, admin);
    expect(preview.rows[0].resolvedMove).toMatchObject({
      designationRole: 'architect',
    });
    ctx.people.set(input.correo, {
      ...person,
      role: 'Scrum Master',
      activeRoleCodes: ['SCRUM_MASTER'],
    });

    expect(
      await service.applyMove(row, preview.rows[0].confirmationToken!, admin),
    ).toMatchObject({
      estado: 'falló',
      detalle: changed,
    });
    expect(rotation.rotatePersonnel).not.toHaveBeenCalled();
    expect(org.replaceTeamLeader).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    'firma el cargo resuelto de un Scrum Master (designar: %s)',
    async (designate) => {
      ctx.people.set(input.correo, {
        ...person,
        role: 'Scrum Master',
        activeRoleCodes: ['SCRUM_MASTER'],
      });
      const row = {
        correo: input.correo,
        equipo_destino_id: 'B',
        designar_como_lider: designate,
      };
      const preview = await service.previewMove(row, admin);
      const confirmation = preview.rows[0].confirmationToken!;
      const parts = confirmation.split('.');
      const resolved = JSON.parse(
        Buffer.from(parts[2], 'base64url').toString(),
      ) as { designationRole: string | null };
      expect(resolved.designationRole).toBe(designate ? 'scrum-master' : null);
      parts[2] = Buffer.from(
        JSON.stringify({ ...resolved, designationRole: 'architect' }),
      ).toString('base64url');
      await expect(
        service.applyMove(row, parts.join('.'), admin),
      ).rejects.toThrow(BadRequestException);
      expect(repo.consumeConfirmation).not.toHaveBeenCalled();

      expect((await service.applyMove(row, confirmation, admin)).estado).toBe(
        'aplicado',
      );
      if (designate)
        expect(org.replaceTeamLeader).toHaveBeenCalledWith(
          'B',
          'scrum-master',
          { employeeId: 'ana' },
          admin,
          { expectedLeaderId: null },
        );
      else expect(org.replaceTeamLeader).not.toHaveBeenCalled();
    },
  );
  describe.each(['designar', 'mover'] as const)(
    'movimiento con cierre: %s',
    (op) => {
      const row = {
        correo: input.correo,
        equipo_id: 'B',
        equipo_destino_id: 'B',
        rol: 'Scrum Master' as const,
        designar_como_lider: true,
        reemplazar: true,
      };
      const preview = () =>
        op === 'designar'
          ? service.previewDesignate(row, admin)
          : service.previewMove(row, admin);
      const apply = (token: string) =>
        op === 'designar'
          ? service.applyDesignate(row, token, admin)
          : service.applyMove(row, token, admin);
      beforeEach(() => {
        const sm = {
          ...person,
          role: 'Scrum Master',
          activeRoleCodes: ['SCRUM_MASTER'],
        };
        ctx.people.set(input.correo, sm);
        ctx.teams.get('A')!.leaders.scrumMaster = sm;
        repo.findCurrentScrumMasterId.mockResolvedValue(sm.id);
      });
      it('rota, designa y cierra en orden con auditoría', async () => {
        expect(
          await apply((await preview()).rows[0].confirmationToken!),
        ).toMatchObject({ estado: 'aplicado' });
        expect(rotation.rotatePersonnel).toHaveBeenCalledWith(
          { personnelId: 'ana', sourceTeamId: 'A', destinationTeamId: 'B' },
          'admin',
        );
        expect(org.replaceTeamLeader.mock.calls).toEqual([
          [
            'B',
            'scrum-master',
            { employeeId: 'ana' },
            admin,
            { expectedLeaderId: null },
          ],
          [
            'A',
            'scrum-master',
            { employeeId: null },
            admin,
            { expectedLeaderId: 'ana' },
          ],
        ]);
        expect(
          rotation.rotatePersonnel.mock.invocationCallOrder[0],
        ).toBeLessThan(org.replaceTeamLeader.mock.invocationCallOrder[0]);
        expect(org.replaceTeamLeader.mock.invocationCallOrder[0]).toBeLessThan(
          org.replaceTeamLeader.mock.invocationCallOrder[1],
        );
        expect(repo.findCurrentScrumMasterId).not.toHaveBeenCalled();
      });
      it.each([true, false])(
        'el cierre confirmado resuelve un cambio de SM en origen (hay reemplazo: %s)',
        async (sourceLeaderChanged) => {
          const token = (await preview()).rows[0].confirmationToken!;
          org.replaceTeamLeader
            .mockResolvedValueOnce({})
            .mockResolvedValueOnce({ sourceLeaderChanged });

          const result = await apply(token);
          expect(result.estado).toBe('aplicado');
          expect(result.detalle).toBe(
            sourceLeaderChanged
              ? 'El SM de A cambió durante la operación; no se modificó'
              : undefined,
          );
          expect(result.pendientes).toBeUndefined();
          expect(rotation.rotatePersonnel).toHaveBeenCalledTimes(1);
          expect(org.replaceTeamLeader).toHaveBeenNthCalledWith(
            2,
            'A',
            'scrum-master',
            { employeeId: null },
            admin,
            { expectedLeaderId: 'ana' },
          );
          expect(repo.findCurrentScrumMasterId).not.toHaveBeenCalled();
        },
      );
      it.each(['sin cambios', 'otro SM', 'sin titular', 'error de relectura'])(
        'designación fallida con origen: %s',
        async (current) => {
          const token = (await preview()).rows[0].confirmationToken!;
          org.replaceTeamLeader.mockImplementationOnce(() => {
            if (current === 'error de relectura')
              repo.findCurrentScrumMasterId.mockRejectedValue(
                new Error('Consulta no disponible'),
              );
            else
              repo.findCurrentScrumMasterId.mockResolvedValue(
                current === 'sin cambios'
                  ? 'ana'
                  : current === 'otro SM'
                    ? 'nuevo-sm'
                    : null,
              );
            return Promise.reject(new Error('Designación no disponible'));
          });

          const result = await apply(token);
          const pendingSource = current === 'sin cambios';
          const sourceReadFailed = current === 'error de relectura';
          expect(result).toMatchObject({
            estado: 'aplicado, designación fallida',
            pendientes:
              pendingSource || sourceReadFailed
                ? ['designar_lider', 'quitar_sm_origen']
                : ['designar_lider'],
            detalle:
              'Movimiento aplicado, designación fallida: Designación no disponible' +
              (pendingSource
                ? '; además queda pendiente quitar el SM de A en Equipos'
                : sourceReadFailed
                  ? '; además no se pudo verificar el SM de A: revísalo en Equipos'
                  : ''),
          });
          expect(repo.findCurrentScrumMasterId).toHaveBeenCalledTimes(1);
          expect(repo.findCurrentScrumMasterId).toHaveBeenCalledWith('A');
          expect(
            org.replaceTeamLeader.mock.invocationCallOrder[0],
          ).toBeLessThan(
            repo.findCurrentScrumMasterId.mock.invocationCallOrder[0],
          );
          expect(rotation.rotatePersonnel).toHaveBeenCalledTimes(1);
          expect(org.replaceTeamLeader.mock.calls).toEqual([
            [
              'B',
              'scrum-master',
              { employeeId: 'ana' },
              admin,
              { expectedLeaderId: null },
            ],
          ]);
        },
      );
      it.each(['sin cambios', 'otro SM', 'sin titular', 'error de relectura'])(
        'no reemplaza Admin y conserva pendientes según origen: %s',
        async (current) => {
          const token = (await preview()).rows[0].confirmationToken!;
          rotation.rotatePersonnel.mockImplementationOnce(() => {
            if (current === 'error de relectura')
              repo.findCurrentScrumMasterId.mockRejectedValue(
                new Error('Consulta no disponible'),
              );
            else
              repo.findCurrentScrumMasterId.mockResolvedValue(
                current === 'sin cambios'
                  ? 'ana'
                  : current === 'otro SM'
                    ? 'otro'
                    : null,
              );
            return Promise.resolve();
          });
          org.replaceTeamLeader.mockRejectedValueOnce(
            new Error('El líder actual de B es Admin; cámbialo desde la web'),
          );
          expect(await apply(token)).toMatchObject({
            estado: 'aplicado, designación fallida',
            detalle:
              'Movimiento aplicado, designación fallida: El líder actual de B es Admin; cámbialo desde la web' +
              (current === 'sin cambios'
                ? '; además queda pendiente quitar el SM de A en Equipos'
                : current === 'error de relectura'
                  ? '; además no se pudo verificar el SM de A: revísalo en Equipos'
                  : ''),
            pendientes:
              current === 'sin cambios' || current === 'error de relectura'
                ? ['designar_lider', 'quitar_sm_origen']
                : ['designar_lider'],
          });
          expect(repo.findCurrentScrumMasterId).toHaveBeenCalledTimes(1);
          expect(repo.findCurrentScrumMasterId).toHaveBeenCalledWith('A');
          expect(org.replaceTeamLeader).toHaveBeenCalledTimes(1);
        },
      );
      it.each([1, 2, 3])(
        'conserva el resultado parcial al fallar paso %s',
        async (step) => {
          const token = (await preview()).rows[0].confirmationToken!;
          if (step === 1)
            rotation.rotatePersonnel.mockRejectedValue(
              new Error('Movimiento no disponible'),
            );
          else if (step === 2)
            org.replaceTeamLeader.mockRejectedValueOnce(
              new Error('Designación no disponible'),
            );
          else
            org.replaceTeamLeader
              .mockResolvedValueOnce({})
              .mockRejectedValueOnce(new Error('Cierre no disponible'));
          const result = await apply(token);
          expect(result.estado).toBe(
            step === 1
              ? 'falló'
              : step === 2
                ? 'aplicado, designación fallida'
                : 'aplicado, cargo de origen sin cerrar',
          );
          expect(result.detalle).toContain('no disponible');
          if (step === 2)
            expect(result.detalle).toContain(
              '; además queda pendiente quitar el SM de A en Equipos',
            );
          expect(result.pendientes).toEqual(
            step === 1
              ? undefined
              : step === 2
                ? ['designar_lider', 'quitar_sm_origen']
                : ['quitar_sm_origen'],
          );
          expect(org.replaceTeamLeader).toHaveBeenCalledTimes(step - 1);
        },
      );
      it.each(['cambio de SM', 'fallo del cierre'])(
        'conserva el reemplazo en el detalle tras %s',
        async (kind) => {
          ctx.teams.get('B')!.leaders.scrumMaster = {
            ...person,
            id: 'anterior',
            name: 'Luis',
          };
          const token = (await preview()).rows[0].confirmationToken!;
          if (kind === 'cambio de SM')
            org.replaceTeamLeader
              .mockResolvedValueOnce({})
              .mockResolvedValueOnce({ sourceLeaderChanged: true });
          else
            org.replaceTeamLeader
              .mockResolvedValueOnce({})
              .mockRejectedValueOnce(new Error('Cierre no disponible'));
          const result = await apply(token);
          expect(result.detalle).toContain(
            'Reemplazó a Luis como Scrum Master',
          );
        },
      );
      it('rechaza si cambia el cierre del origen', async () => {
        const token = (await preview()).rows[0].confirmationToken!;
        ctx.teams.get('A')!.leaders.scrumMaster = null;
        expect(await apply(token)).toMatchObject({
          estado: 'falló',
          detalle: expect.stringContaining('genera la vista previa de nuevo'),
        });
        expect(rotation.rotatePersonnel).not.toHaveBeenCalled();
      });
      it('rechaza alterar el cierre firmado', async () => {
        const parts = (await preview()).rows[0].confirmationToken!.split('.');
        const resolved = JSON.parse(
          Buffer.from(parts[2], 'base64url').toString(),
        ) as Record<string, unknown>;
        resolved.closeSourceLeader = null;
        parts[2] = Buffer.from(JSON.stringify(resolved)).toString('base64url');
        await expect(apply(parts.join('.'))).rejects.toThrow(
          BadRequestException,
        );
        expect(rotation.rotatePersonnel).not.toHaveBeenCalled();
      });
    },
  );

  it('incorpora sin origen mediante edición existente antes de designar', async () => {
    ctx.people.set(input.correo, { ...person, teamIds: [] });
    ctx.teams.get('B')!.code = 'beta';
    const row = {
      correo: input.correo,
      equipo_id: 'B',
      rol: 'Arquitecto' as const,
    };
    const preview = await service.previewDesignate(row, admin);
    expect(preview.errors).toBe(0);
    expect(
      await service.applyDesignate(
        row,
        preview.rows[0].confirmationToken!,
        admin,
      ),
    ).toMatchObject({ estado: 'aplicado' });
    expect(auth.updateUser).toHaveBeenCalledWith(
      'ana',
      { teamId: 'beta' },
      'admin',
    );
    expect(rotation.rotatePersonnel).not.toHaveBeenCalled();
    expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(
      org.replaceTeamLeader.mock.invocationCallOrder[0],
    );
  });
  it('no firma la salida del arquitecto vigente del origen', async () => {
    ctx.people.set(input.correo, person);
    ctx.teams.get('A')!.leaders.architect = person;
    const preview = await service.previewDesignate(
      { correo: input.correo, equipo_id: 'B', rol: 'Arquitecto' },
      admin,
    );
    expect(preview.rows[0]).toMatchObject({
      confirmationToken: null,
      errors: ['Es el arquitecto de A: designa primero a su reemplazo'],
    });
  });
  it.each(['origen', 'movimiento', 'empleado'])(
    'designar rechaza cambio de %s tras confirmar',
    async (change) => {
      ctx.people.set(input.correo, { ...person });
      const row = {
        correo: input.correo,
        equipo_id: 'B',
        rol: 'Arquitecto' as const,
      };
      const token = (await service.previewDesignate(row, admin)).rows[0]
        .confirmationToken!;
      ctx.people.set(input.correo, {
        ...person,
        ...(change === 'empleado'
          ? { id: 'otro' }
          : { teamIds: change === 'movimiento' ? ['B'] : [] }),
      });
      expect(await service.applyDesignate(row, token, admin)).toMatchObject({
        estado: 'falló',
        detalle: expect.stringContaining('genera la vista previa de nuevo'),
      });
      expect(rotation.rotatePersonnel).not.toHaveBeenCalled();
      expect(org.replaceTeamLeader).not.toHaveBeenCalled();
    },
  );
  it.each(['designar', 'mover'] as const)(
    'no emite token al %s a una persona inactiva',
    async (op) => {
      ctx.people.set(input.correo, { ...person, inactive: true });
      const preview =
        op === 'designar'
          ? await service.previewDesignate(
              { correo: input.correo, equipo_id: 'B', rol: 'Arquitecto' },
              admin,
            )
          : await service.previewMove(
              { correo: input.correo, equipo_destino_id: 'B' },
              admin,
            );
      expect(preview.rows[0]).toMatchObject({
        confirmationToken: null,
        errors: ['La persona está inactiva; actívala desde la web'],
      });
    },
  );
  it('no emite token si el líder actual del destino es Admin', async () => {
    ctx.people.set(input.correo, person);
    ctx.teams.get('B')!.leaders.architect = {
      ...person,
      id: 'jefa',
      name: 'Jefa',
      activeRoleCodes: ['ARCHITECT', 'ADMIN'],
    };
    const preview = await service.previewDesignate(
      { correo: input.correo, equipo_id: 'B', rol: 'Arquitecto' },
      admin,
    );
    expect(preview.rows[0]).toMatchObject({
      confirmationToken: null,
      errors: ['El líder actual de B es Admin; cámbialo desde la web'],
    });
  });
});
