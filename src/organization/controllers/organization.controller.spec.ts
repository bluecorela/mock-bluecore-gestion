import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { AdminGuard } from '../../auth/admin.guard';
import { AuthGuard } from '../../auth/auth.guard';
import { OrganizationController } from './organization.controller';
import type { OrganizationService } from '../services/organization.service';

describe('OrganizationController: catálogo de proyectos', () => {
  it('expone GET v2/projects/overview con AdminGuard antes de las rutas parametrizadas', async () => {
    const overview = [
      {
        clientId: 'cliente',
        clientName: 'Cliente',
        clientCode: 'cliente',
        clientStatus: 'inactive',
        projects: [
          {
            projectId: 'proyecto',
            projectName: 'Proyecto',
            projectCode: 'proyecto',
            status: 'planned',
            teams: [{ id: 'equipo', name: 'Equipo' }],
          },
        ],
      },
    ];
    const service = {
      findProjectsOverview: jest.fn().mockResolvedValue(overview),
    };
    const controller = new OrganizationController(
      service as unknown as OrganizationService,
    );
    const handler = controller.findProjectsOverview;

    expect(Reflect.getMetadata(PATH_METADATA, OrganizationController)).toBe(
      'v2',
    );
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      'projects/overview',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
      AuthGuard,
      AdminGuard,
    ]);
    const methods = Object.getOwnPropertyNames(
      OrganizationController.prototype,
    );
    expect(methods.indexOf('findProjectsOverview')).toBeLessThan(
      methods.indexOf('findProjectsByClient'),
    );
    await expect(controller.findProjectsOverview()).resolves.toBe(overview);
    expect(service.findProjectsOverview).toHaveBeenCalledTimes(1);
  });
});

describe('OrganizationController: rutas de líderes', () => {
  it.each(['findTeamLeaders', 'findLeaderCandidates', 'replaceTeamLeader'])(
    '%s exige AuthGuard y AdminGuard',
    (method) => {
      const handler = (
        OrganizationController.prototype as unknown as Record<string, object>
      )[method];
      const guards = Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[];
      expect(guards).toEqual(expect.arrayContaining([AuthGuard, AdminGuard]));
    },
  );
});
