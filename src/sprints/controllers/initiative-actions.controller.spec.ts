import { ForbiddenException, RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { AuthGuard } from '../../auth/auth.guard';
import type { AuthenticatedUser } from '../../auth/interfaces/auth-user.interface';
import { RolesGuard } from '../../auth/roles.guard';
import { OrganizationService } from '../../organization/services/organization.service';
import { SprintItemsService } from '../services/sprint-items.service';
import { SprintsService } from '../services/sprints.service';
import { SprintItemsController } from './sprint-items.controller';
import { TeamInitiativesController } from './team-initiatives.controller';

describe('Controllers de acciones sobre iniciativas', () => {
  const user = { role: 'Arquitecto' } as AuthenticatedUser;
  const teamService = { cancelTeamInitiative: jest.fn() };
  const sprintService = { remove: jest.fn() };
  const organization = { assertTeamLeader: jest.fn() };
  let teamController: TeamInitiativesController;
  let sprintController: SprintItemsController;

  beforeEach(async () => {
    jest.resetAllMocks();
    const module = await Test.createTestingModule({
      controllers: [TeamInitiativesController, SprintItemsController],
      providers: [
        { provide: SprintsService, useValue: teamService },
        { provide: SprintItemsService, useValue: sprintService },
        { provide: OrganizationService, useValue: organization },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    teamController = module.get(TeamInitiativesController);
    sprintController = module.get(SprintItemsController);
  });

  it('registra POST /cancel con los guards y roles del PATCH y con HTTP 204', () => {
    const { cancel, update } = TeamInitiativesController.prototype;
    expect(
      Reflect.getMetadata(GUARDS_METADATA, TeamInitiativesController),
    ).toEqual([AuthGuard, RolesGuard]);
    expect(
      Reflect.getMetadata('allowedRoles', TeamInitiativesController),
    ).toEqual(['Admin', 'Scrum Master', 'Arquitecto']);
    for (const key of [GUARDS_METADATA, 'allowedRoles']) {
      expect(Reflect.getMetadata(key, cancel)).toEqual(
        Reflect.getMetadata(key, update),
      );
    }
    expect(Reflect.getMetadata(PATH_METADATA, cancel)).toBe(
      ':initiativeId/cancel',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, cancel)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, cancel)).toBe(204);
  });

  it('cancela únicamente después de verificar el liderazgo del equipo', async () => {
    organization.assertTeamLeader.mockRejectedValueOnce(
      new ForbiddenException(),
    );
    await expect(
      teamController.cancel('team', 'initiative', user),
    ).rejects.toThrow(ForbiddenException);
    expect(teamService.cancelTeamInitiative).not.toHaveBeenCalled();
    expect(organization.assertTeamLeader).toHaveBeenCalledWith('team', user, [
      'ARCHITECT',
      'SCRUM_MASTER',
    ]);

    await expect(
      teamController.cancel('team', 'initiative', user),
    ).resolves.toBeUndefined();
    expect(teamService.cancelTeamInitiative).toHaveBeenCalledWith(
      'team',
      'initiative',
    );
  });

  it('devuelve el resultado del DELETE de iniciativa con HTTP 200', async () => {
    const { deleteInitiative } = SprintItemsController.prototype;
    expect(Reflect.getMetadata(PATH_METADATA, deleteInitiative)).toBe(
      'initiatives/:itemId',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, deleteInitiative)).toBe(
      RequestMethod.DELETE,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, deleteInitiative)).toBe(200);
    sprintService.remove.mockResolvedValue({ masterCancelled: false });

    await expect(
      sprintController.deleteInitiative('team', 'sprint', 'item', user),
    ).resolves.toEqual({
      masterCancelled: false,
    });
    expect(organization.assertTeamLeader).toHaveBeenCalledWith('team', user, [
      'ARCHITECT',
      'SCRUM_MASTER',
    ]);
    expect(sprintService.remove).toHaveBeenCalledWith(
      'team',
      'sprint',
      'item',
      'initiatives',
    );
  });
});
