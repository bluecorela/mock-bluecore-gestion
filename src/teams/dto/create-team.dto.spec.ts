import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateTeamDto } from './create-team.dto';

const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});
const projectId = 'b65e3b7a-512b-4658-8f22-3e65067d5241';
const clientId = '9ac06dc6-200b-436c-9fdb-cf13c77cb668';
const projectName = 'Proyecto nuevo';
const clientName = 'Cliente nuevo';

function transform(body: object) {
  return pipe.transform(body, { type: 'body', metatype: CreateTeamDto });
}

describe('CreateTeamDto', () => {
  it.each([
    [{ projectId }, { projectId }],
    [
      { projectName: ` ${projectName} `, clientId },
      { projectName, clientId },
    ],
    [
      { projectName, clientName: ` ${clientName} ` },
      { projectName, clientName },
    ],
  ])(
    'acepta la combinación %j y recorta los nombres',
    async (input, expected) => {
      await expect(
        transform({ name: '  Equipo nuevo  ', ...input }),
      ).resolves.toEqual({
        name: 'Equipo nuevo',
        ...expected,
      });
    },
  );

  it.each([
    ['proyecto omitido', {}],
    ['dos opciones de proyecto', { projectId, projectName }],
    ['cliente omitido para proyecto nuevo', { projectName }],
    ['dos opciones de cliente', { projectName, clientId, clientName }],
    ['clientId con proyecto existente', { projectId, clientId }],
    ['clientName con proyecto existente', { projectId, clientName }],
    ['clientId nulo con proyecto existente', { projectId, clientId: null }],
    ['proyecto nulo', { projectId: null }],
    ['cliente nulo', { projectName, clientName: null }],
    ['nombre de equipo omitido', { projectId, name: undefined }],
    ['nombre de equipo en blanco', { projectId, name: '  ' }],
    ['nombre de equipo largo', { projectId, name: 'x'.repeat(151) }],
    ['nombre de proyecto en blanco', { projectName: '  ', clientId }],
    ['nombre de proyecto largo', { projectName: 'x'.repeat(151), clientId }],
    ['nombre de cliente en blanco', { projectName, clientName: '  ' }],
    ['nombre de cliente largo', { projectName, clientName: 'x'.repeat(151) }],
    ['nombre de cliente numérico', { projectName, clientName: 12 }],
    ['projectId inválido', { projectId: 'proyecto' }],
    ['clientId inválido', { projectName, clientId: 'cliente' }],
  ])('rechaza %s', async (_case, input) => {
    await expect(
      transform({ name: 'Equipo', ...input }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
