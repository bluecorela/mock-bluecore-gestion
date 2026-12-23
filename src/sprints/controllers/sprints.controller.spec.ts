import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { ForbiddenException } from '@nestjs/common';
import { SprintsController } from './sprints.controller';
import { SprintsService } from '../services/sprints.service';
import { OrganizationService } from '../../organization/services/organization.service';
import { AuthGuard } from '../../auth/auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import type { ExecutionContext } from '@nestjs/common';
import type { AuthenticatedUser } from '../../auth/interfaces/auth-user.interface';

describe('SprintsController lectura de avisos', () => {
  const service = {
    dashboard: jest.fn(),
    initialContext: jest.fn(),
  };
  const organization = {
    assertTeamAccess: jest.fn().mockResolvedValue({
      leaders: { architect: { id: 'architect' }, scrumMaster: { id: 'sm' } },
    }),
  };
  let controller: SprintsController;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      controllers: [SprintsController],
      providers: [
        { provide: SprintsService, useValue: service },
        { provide: OrganizationService, useValue: organization },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get(SprintsController);
  });

  it.each([
    ['Admin', 'admin', true],
    ['Arquitecto', 'architect', true],
    ['Scrum Master', 'sm', true],
    ['Arquitecto', 'member', false],
    ['Ingeniero de Software', 'replacement', false],
  ])(
    'delega el dashboard de %s (%s) con permiso de coberturas %s',
    async (role, employeeId, includeCoverageDetails) => {
      const user = { role, employeeId } as AuthenticatedUser;
      await controller.dashboard('team', 'sprint', user);
      expect(organization.assertTeamAccess).toHaveBeenCalledTimes(1);
      expect(organization.assertTeamAccess).toHaveBeenCalledWith('team', user);
      expect(service.dashboard).toHaveBeenCalledWith('team', 'sprint', {
        includeCoverageDetails,
      });
    },
  );

  it.each([
    ['Admin', true],
    ['Arquitecto', true],
    ['Scrum Master', true],
    ['Ingeniero de Software', false],
  ])(
    'hereda el permiso de clase para %s en contexto inicial y dashboard',
    (role, allowed) => {
      const guard = new RolesGuard(new Reflector());
      for (const method of ['initialContext', 'dashboard'] as const) {
        const context = {
          getHandler: () => SprintsController.prototype[method],
          getClass: () => SprintsController,
          switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
        } as unknown as ExecutionContext;
        if (allowed) expect(guard.canActivate(context)).toBe(true);
        else
          expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
      }
    },
  );

  it('delega la identidad al contexto inicial', async () => {
    const user = { role: 'Arquitecto' } as AuthenticatedUser;
    await controller.initialContext('team', { today: '2026-12-18' }, user);
    expect(service.initialContext).toHaveBeenCalledWith(
      'team',
      user,
      '2026-12-18',
    );
  });
});

describe('SprintsController listado', () => {
  it('permite el atajo de sprint al Arquitecto designado con otro rol y rechaza a un integrante sin designación', async () => {
    const service = { findByTeam: jest.fn().mockResolvedValue([]) };
    const organization = {
      assertTeamLeader: jest.fn(),
      assertTeamAccess: jest.fn(),
    };
    const module = await Test.createTestingModule({
      controllers: [SprintsController],
      providers: [
        { provide: SprintsService, useValue: service },
        { provide: OrganizationService, useValue: organization },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const controller = module.get(SprintsController);
    const user = { role: 'Ingeniero de Software' } as AuthenticatedUser;
    const context = {
      getHandler: () => SprintsController.prototype.findByTeam,
      getClass: () => SprintsController,
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    } as unknown as ExecutionContext;
    expect(new RolesGuard(new Reflector()).canActivate(context)).toBe(true);
    await expect(controller.findByTeam('team', {}, user)).resolves.toEqual([]);
    expect(organization.assertTeamLeader).toHaveBeenCalledWith('team', user, [
      'ARCHITECT',
    ]);
    expect(organization.assertTeamAccess).toHaveBeenCalledWith('team', user);
    expect(service.findByTeam).toHaveBeenCalledTimes(1);

    organization.assertTeamLeader.mockRejectedValue(new ForbiddenException());
    await expect(controller.findByTeam('other', {}, user)).rejects.toThrow(
      ForbiddenException,
    );
    expect(service.findByTeam).toHaveBeenCalledTimes(1);
  });
});

describe('SprintsController eliminar', () => {
  it('verifica equipo antes de delegar', async () => {
    const service = { remove: jest.fn() };
    const organization = { assertTeamLeader: jest.fn() };
    const module = await Test.createTestingModule({
      controllers: [SprintsController],
      providers: [
        { provide: SprintsService, useValue: service },
        { provide: OrganizationService, useValue: organization },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    const controller = module.get(SprintsController);
    const user = { role: 'Arquitecto' } as AuthenticatedUser;
    await controller.remove('team', 'sprint', user);
    expect(organization.assertTeamLeader).toHaveBeenCalledWith('team', user, [
      'ARCHITECT',
    ]);
    expect(service.remove).toHaveBeenCalledWith('team', 'sprint');
    service.remove.mockClear();
    organization.assertTeamLeader.mockRejectedValue(new ForbiddenException());
    await expect(controller.remove('otro', 'sprint', user)).rejects.toThrow(
      ForbiddenException,
    );
    expect(service.remove).not.toHaveBeenCalled();
  });
  it.each(['Admin', 'Arquitecto', 'Scrum Master'])(
    'permisos de DELETE: %s',
    (role) => {
      const context = {
        getHandler: () => SprintsController.prototype.remove,
        getClass: () => SprintsController,
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      } as unknown as ExecutionContext;
      const guard = new RolesGuard(new Reflector());
      if (role === 'Scrum Master')
        expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
      else expect(guard.canActivate(context)).toBe(true);
    },
  );
});
