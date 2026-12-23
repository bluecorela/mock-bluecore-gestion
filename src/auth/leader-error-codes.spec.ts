import { leaderExceptionFromSupabase } from './leader-error-codes';

it.each([
  [
    'PERSON_IS_LEADER',
    409,
    'Ana es arquitecto de Beta. Reemplázala primero en Equipos.',
  ],
  ['PROFILE_CHANGED', 409, 'El perfil cambió desde que se guardó'],
  ['ROLE_CHANGED', 409, 'El rol cambió desde que se guardó el perfil'],
  ['LEADER_CHANGED', 409, 'El líder de Beta cambió; revisa de nuevo.'],
  [
    'LEADER_IS_ADMIN',
    409,
    'El líder actual de Beta es Admin; cámbialo desde Equipos.',
  ],
  ['TEAM_WITHOUT_PROJECT', 409, 'Beta no tiene un proyecto activo.'],
  ['TEAM_NOT_MEMBER', 400, 'Ana no pertenece a Beta.'],
])('traduce %s con el mensaje de la RPC', (code, statusCode, message) => {
  const exception = leaderExceptionFromSupabase({
    code: 'P0001',
    details: code,
    message,
  });
  expect(exception?.getStatus()).toBe(statusCode);
  expect(exception?.getResponse()).toEqual({ code, message, statusCode });
});

it('deja los errores ajenos al contrato en el flujo de error existente', () => {
  expect(
    leaderExceptionFromSupabase({
      code: 'P0001',
      details: 'otro',
      message: '',
    }),
  ).toBeUndefined();
});
