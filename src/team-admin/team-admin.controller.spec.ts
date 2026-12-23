import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AdminGuard } from '../auth/admin.guard';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { TeamAdminErrorFilter } from './team-admin-error.filter';
import { TeamAdminController } from './team-admin.controller';
import { RenameTeamDto, TeamStatusDto } from './team-admin.dto';

import { TeamApplyDto, TeamPreviewDto } from './team-plan.dto';
import type { TeamAdminService } from './team-admin.service';
import type { TeamPlanService } from './team-plan.service';

describe('Contrato de administración de equipos', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  it('protege todas las rutas con autenticación y rol Admin', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, TeamAdminController)).toEqual([
      AuthGuard,
      AdminGuard,
    ]);
  });

  it.each(['preview', 'apply'] as const)(
    '%s rechaza a quien no sea Admin con 403',
    (method) => {
      expect(
        Reflect.getMetadata(
          PATH_METADATA,
          TeamAdminController.prototype[method],
        ),
      ).toBe(method);
      const guards = Reflect.getMetadata(GUARDS_METADATA, TeamAdminController);
      expect(guards).toContain(AdminGuard);
      for (const role of ['Scrum Master', 'Arquitecto', 'Ingeniero de QA']) {
        const context = {
          switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
        } as ExecutionContext;
        expect(() => new AdminGuard().canActivate(context)).toThrow(
          expect.objectContaining({ status: 403 }),
        );
      }
    },
  );

  it('envía el actor autenticado al cambiar el estado', () => {
    const setStatus = jest.fn();
    const controller = new TeamAdminController(
      { setStatus } as unknown as TeamAdminService,
      {} as TeamPlanService,
    );
    const user = {
      supabaseUserId: 'admin-auth',
      employeeId: 'admin-person',
    } as AuthenticatedUser;
    controller.setStatus('equipo', { status: 'inactive' }, user);
    expect(setStatus).toHaveBeenCalledWith(
      'equipo',
      'inactive',
      user.supabaseUserId,
    );
  });

  it.each([
    [{ operation: 'otra', input: {} }, TeamPreviewDto],
    [{ operation: 'team_edit', input: { equipo_id: 'falso' } }, TeamPreviewDto],
    [
      {
        operation: 'team_create',
        input: { miembros: [{ cambiar_rol: 'true' }] },
      },
      TeamPreviewDto,
    ],
    [
      {
        operation: 'team_edit',
        input: { miembros_fuera: [{ accion: 'borrar' }] },
      },
      TeamPreviewDto,
    ],
    [
      { operation: 'team_create', input: { proyecto: { dato: 'extra' } } },
      TeamPreviewDto,
    ],
    [{ operation: 'team_create', input: { miembros: [[{}]] } }, TeamPreviewDto],
    [
      { operation: 'team_create', input: {}, confirmationToken: null },
      TeamApplyDto,
    ],
  ])('valida la entrada y las decisiones anidadas', async (body, metatype) => {
    await expect(
      pipe.transform(body, { type: 'body', metatype }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('acepta 15 personas en miembros_fuera y rechaza 16', async () => {
    const body = (length: number) => ({
      operation: 'team_edit',
      input: {
        miembros: [],
        miembros_fuera: Array.from({ length }, (_, index) => ({
          nombre: `Persona ${index}`,
          accion: 'mantener',
        })),
      },
    });
    const metadata = { type: 'body', metatype: TeamPreviewDto } as const;
    await expect(pipe.transform(body(15), metadata)).resolves.toMatchObject({
      input: body(15).input,
    });
    await expect(pipe.transform(body(16), metadata)).rejects.toMatchObject({
      status: 400,
    });
  });

  it.each([
    [
      new BadRequestException(['El nombre del equipo es obligatorio']),
      {
        code: 'BAD_REQUEST',
        message: 'El nombre del equipo es obligatorio',
        statusCode: 400,
      },
    ],
    [
      new ConflictException({
        code: 'TEAM_HAS_MEMBERS',
        message: 'Hay integrantes',
        statusCode: 409,
      }),
      {
        code: 'TEAM_HAS_MEMBERS',
        message: 'Hay integrantes',
        statusCode: 409,
      },
    ],
  ])(
    'devuelve errores de validación y de dominio con la misma forma',
    (error, expected) => {
      const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      const host = {
        switchToHttp: () => ({ getResponse: () => response }),
      } as unknown as ArgumentsHost;
      new TeamAdminErrorFilter().catch(error, host);
      expect(response.status).toHaveBeenCalledWith(expected.statusCode);
      expect(response.json).toHaveBeenCalledWith(expected);
    },
  );

  it('normaliza el nombre antes de validarlo', async () => {
    await expect(
      pipe.transform(
        { name: '  Equipo  ' },
        { type: 'body', metatype: RenameTeamDto },
      ),
    ).resolves.toEqual({ name: 'Equipo' });
  });

  it.each([
    { name: ' ' },
    { name: 'x'.repeat(151) },
    { name: 3 },
    { name: 'Equipo', code: 'otro' },
  ])('rechaza nombres u otros campos inválidos', async (body) => {
    await expect(
      pipe.transform(body, { type: 'body', metatype: RenameTeamDto }),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([{}, { status: 'archived' }, { status: ['active', 'inactive'] }])(
    'rechaza filtros de estado inválidos',
    async (query) => {
      await expect(
        pipe.transform(query, { type: 'query', metatype: TeamStatusDto }),
      ).rejects.toThrow(BadRequestException);
    },
  );
});
