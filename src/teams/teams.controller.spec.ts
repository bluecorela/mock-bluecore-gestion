import { HttpStatus } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { TeamsController } from './teams.controller';
import { TeamsService } from './teams.service';
import { AdminGuard } from '../auth/admin.guard';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';

describe('TeamsController', () => {
  describe('crear equipo', () => {
    const body = {
      name: 'Mi equipo',
      projectName: 'Mi proyecto',
      clientName: 'Mi cliente',
    };
    const create = jest.fn();
    const controller = new TeamsController({
      create,
    } as unknown as TeamsService);

    it('exige AdminGuard y devuelve el código y nombre con estado 201', async () => {
      const team = { id: 'mi-equipo', name: 'Mi equipo' };
      create.mockResolvedValueOnce(team);

      expect(Reflect.getMetadata(GUARDS_METADATA, controller.create)).toContain(
        AdminGuard,
      );
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, controller.create)).toBe(
        HttpStatus.CREATED,
      );
      await expect(controller.create(body)).resolves.toEqual(team);
      expect(create).toHaveBeenLastCalledWith(body);
    });

    it.each([
      ['PT409', 'Ya existe un equipo con ese nombre', 409],
      ['PT409', 'Ese nombre está reservado para el Pool de Vacaciones', 409],
      ['PT409', 'El cliente Mi cliente está inactivo', 409],
      ['PT400', 'El proyecto no existe o está cerrado', 400],
      ['PT400', 'El cliente no existe', 400],
    ])('traduce %s a HTTP con el mensaje %s', async (code, message, status) => {
      create.mockRejectedValueOnce({ code, message });
      await expect(controller.create(body)).rejects.toMatchObject({
        response: expect.objectContaining({ statusCode: status, message }),
      });
    });

    it('traduce una violación UNIQUE sin exponer el mensaje de Postgres', async () => {
      create.mockRejectedValueOnce({
        code: '23505',
        message: 'duplicate key value',
      });
      await expect(controller.create(body)).rejects.toMatchObject({
        response: expect.objectContaining({
          statusCode: 409,
          message: 'Ya existe un registro con ese código',
        }),
      });
    });
  });

  it('delegates sprint evaluation creation to the service', async () => {
    const teamsService = {
      assertTeamAccess: jest.fn().mockResolvedValue(undefined),
      saveEvaluation: jest
        .fn()
        .mockResolvedValue({ ok: true, sprintClosed: false }),
    } as unknown as TeamsService;
    const controller = new TeamsController(teamsService);
    const body = {
      teamId: 'sgb-evolucion',
      sprintId: 'sprint-17',
      startDate: '2026-08-03',
      endDate: '2026-08-14',
      engineer: 'Ana Pérez',
      metrics: {},
      finalScore: 90,
      ratingLabel: 'Excelente',
    };
    const user = { email: 'architect@bluecorela.com' } as AuthenticatedUser;

    await expect(controller.saveSprintEvaluation(body, user)).resolves.toEqual({
      ok: true,
      sprintClosed: false,
    });
    expect(teamsService.saveEvaluation).toHaveBeenCalledWith({
      ...body,
      evaluatorEmail: user.email,
    });
    expect(teamsService.assertTeamAccess).toHaveBeenCalledWith(
      body.teamId,
      user,
      { leader: ['ARCHITECT'], requireActive: true },
    );
  });
});
