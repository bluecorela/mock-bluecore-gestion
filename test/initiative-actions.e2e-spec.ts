import { randomUUID } from 'node:crypto';
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { OrganizationService } from '../src/organization/services/organization.service';
import { SprintItemsController } from '../src/sprints/controllers/sprint-items.controller';
import { TeamInitiativesController } from '../src/sprints/controllers/team-initiatives.controller';
import { SprintItemsService } from '../src/sprints/services/sprint-items.service';
import { SprintsService } from '../src/sprints/services/sprints.service';
import { sprintErrorException } from '../src/sprints/sprint-error-codes';

describe('API de acciones sobre iniciativas', () => {
  const teamId = randomUUID();
  const initiativeId = randomUUID();
  const master = `/api/v2/teams/${teamId}/initiatives/${initiativeId}`;
  const copy = `/api/v2/teams/${teamId}/sprints/${randomUUID()}/initiatives/${randomUUID()}`;
  const cancelTeamInitiative = jest.fn();
  const updateTeamInitiative = jest.fn();
  const remove = jest.fn();
  let app: INestApplication<App>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [TeamInitiativesController, SprintItemsController],
      providers: [
        {
          provide: SprintsService,
          useValue: { cancelTeamInitiative, updateTeamInitiative },
        },
        { provide: SprintItemsService, useValue: { remove } },
        {
          provide: OrganizationService,
          useValue: { assertTeamLeader: jest.fn() },
        },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest<{
            headers: { authorization?: string };
            user?: { role: string };
          }>();
          if (!req.headers.authorization) throw new UnauthorizedException();
          req.user = { role: req.headers.authorization };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  beforeEach(() => jest.resetAllMocks());

  afterAll(async () => {
    await app?.close();
  });

  it('POST /cancel requiere autenticación y rol autorizado', async () => {
    await request(app.getHttpServer()).post(`${master}/cancel`).expect(401);
    await request(app.getHttpServer())
      .post(`${master}/cancel`)
      .set('Authorization', 'Ingeniero')
      .expect(403);
    expect(cancelTeamInitiative).not.toHaveBeenCalled();
  });

  it('POST /cancel responde 204 sin cuerpo', async () => {
    await request(app.getHttpServer())
      .post(`${master}/cancel`)
      .set('Authorization', 'Arquitecto')
      .expect(204, '');
    expect(cancelTeamInitiative).toHaveBeenCalledWith(teamId, initiativeId);
  });

  it.each([
    ['TEAM_INITIATIVE_NOT_FOUND', 404],
    ['INITIATIVE_ALREADY_COMPLETED', 409],
  ] as const)('POST /cancel conserva el código %s', async (code, status) => {
    cancelTeamInitiative.mockRejectedValue(sprintErrorException(code));
    const response = await request(app.getHttpServer())
      .post(`${master}/cancel`)
      .set('Authorization', 'Scrum Master')
      .expect(status);
    expect(response.body).toMatchObject({ statusCode: status, code });
  });

  it('PATCH conserva el código 404 de la maestra y rechaza propiedades desconocidas', async () => {
    updateTeamInitiative.mockRejectedValue(
      sprintErrorException('TEAM_INITIATIVE_NOT_FOUND'),
    );
    const response = await request(app.getHttpServer())
      .patch(master)
      .set('Authorization', 'Arquitecto')
      .send({ plannedEndDate: '2026-12-31' })
      .expect(404);
    expect(response.body).toMatchObject({
      statusCode: 404,
      code: 'TEAM_INITIATIVE_NOT_FOUND',
    });
    await request(app.getHttpServer())
      .patch(master)
      .set('Authorization', 'Arquitecto')
      .send({ planned_end_date: '2026-12-31' })
      .expect(400);
    expect(updateTeamInitiative).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    'DELETE de una copia responde 200 con masterCancelled=%s',
    async (masterCancelled) => {
      remove.mockResolvedValue({ masterCancelled });
      await request(app.getHttpServer())
        .delete(copy)
        .set('Authorization', 'Arquitecto')
        .expect(200, { masterCancelled });
    },
  );
});
