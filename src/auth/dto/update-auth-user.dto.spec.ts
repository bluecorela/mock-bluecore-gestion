import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreatePersonnelDto } from '../../personnel/dto/create-personnel.dto';
import { CreateAuthUserDto } from './create-auth-user.dto';
import { UpdateAuthUserDto } from './update-auth-user.dto';

describe.each([UpdateAuthUserDto, CreateAuthUserDto, CreatePersonnelDto])(
  '%s: roles vigentes',
  (Dto: ClassConstructor<object>) => {
    it.each(['Pasante', 'Creador de Bienestar', 'Ingeniero QA'])(
      'rechaza el rol retirado %s',
      async (role) => {
        const dto = plainToInstance(Dto, {
          name: 'Persona de prueba',
          email: 'persona@example.com',
          password: 'Cambiar123!',
          role,
        });
        const errors = await validate(dto);
        expect(
          errors.find((error) => error.property === 'role')?.constraints,
        ).toHaveProperty('isIn');
      },
    );

    it('acepta Ingeniero de QA', async () => {
      const dto = plainToInstance(Dto, {
        name: 'Persona de prueba',
        email: 'persona@example.com',
        password: 'Cambiar123!',
        role: 'Ingeniero de QA',
      });
      expect(await validate(dto)).toEqual([]);
    });
  },
);

describe('Designación en PATCH /auth/users/:id', () => {
  const teamId = '11111111-1111-4111-8111-111111111111';

  it.each([null, teamId])(
    'acepta expectedLeaderId=%s',
    async (expectedLeaderId) => {
      expect(
        await validate(
          plainToInstance(UpdateAuthUserDto, {
            role: 'Scrum Master',
            designate: { teamId, replace: false, expectedLeaderId },
          }),
        ),
      ).toEqual([]);
    },
  );

  it.each([
    null,
    [],
    { teamId, replace: false },
    { teamId, expectedLeaderId: null },
    { teamId, replace: 'true', expectedLeaderId: null },
    { teamId: 'equipo', replace: false, expectedLeaderId: null },
    { teamId, replace: true, expectedLeaderId: 'líder' },
  ])('rechaza la designación inválida %j', async (designate) => {
    const errors = await validate(
      plainToInstance(UpdateAuthUserDto, { designate }),
    );
    expect(errors.map((error) => error.property)).toContain('designate');
  });
});
