import {
  checkTeamInput,
  planTeam,
  projectExamples,
  type TeamPlanningContext,
} from './team-admin.planner';
import type { Person, PlanContext } from '../user-admin/user-admin.types';

function fixture() {
  const ana: Person = {
    id: 'ana',
    name: 'Ána Pérez',
    email: 'ana@x.com',
    role: 'Ingeniero de Software',
    teamIds: ['origen'],
    activeRoleCodes: ['SOFTWARE_ENGINEER'],
    authOnly: false,
    onVacationOrCovering: false,
  };
  const summary = (id: string, name: string, code = id) => ({
    id,
    name,
    code,
    status: 'active' as const,
  });
  const destination = summary('destino', 'Destino');
  const origin = summary('origen', 'Origen');
  const pool = summary('pool', 'Pool de Vacaciones', 'pool-de-vacaciones');
  const users: PlanContext = {
    people: new Map([[ana.email, ana]]),
    teams: new Map(
      [destination, origin, pool].map((team) => [
        team.id,
        {
          ...team,
          active: true,
          hasOpenProject: true,
          leaders: { architect: null, scrumMaster: null },
        },
      ]),
    ),
    ambiguousEmails: new Set(),
  };
  const ctx: TeamPlanningContext = {
    users,
    directory: [{ id: ana.id!, name: ana.name, email: ana.email }],
    destination: { ...destination, isPool: false, members: [] },
    teams: [destination, origin, pool],
    projects: [],
    clientOrder: [],
    currentLeadership: new Map(),
  };
  const ref = { nombre: 'ana pérez' };
  return { ana, ctx, ref, destination };
}

describe('Planificación de equipos', () => {
  it('limita miembros_fuera a 15 antes de cargar el contexto', () => {
    const input = {
      equipo_id: 'destino',
      miembros: [],
      miembros_fuera: Array.from({ length: 15 }, (_, index) => ({
        nombre: `Persona ${index}`,
        accion: 'quitar' as const,
      })),
    };
    expect(checkTeamInput('team_edit', input)).toEqual([]);
    input.miembros_fuera.push({ nombre: 'Persona 16', accion: 'quitar' });
    expect(checkTeamInput('team_edit', input)).toEqual([
      'Incluye como máximo 15 personas en miembros_fuera por llamada',
    ]);
  });
  it('crea el proyecto y el cliente automáticos y usa el equipo provisional para las altas', () => {
    const { ctx } = fixture();
    ctx.destination = undefined;
    const plan = planTeam(
      'team_create',
      {
        nombre: 'Nuevo',
        miembros: [
          {
            nombre: 'Eva',
            correo: 'eva@x.com',
            rol: 'Arquitecto',
            designar_como_lider: true,
          },
        ],
      },
      ctx,
    );
    expect(plan.errores).toEqual([]);
    expect(plan.resumen).toBe(
      'Se creará el equipo Nuevo con el proyecto Nuevo (cliente Nuevo)',
    );
    expect(plan.mutation).toMatchObject({
      kind: 'create',
      input: { name: 'Nuevo', projectName: 'Nuevo', clientName: 'Nuevo' },
    });
    expect(plan.filas[0].steps.map(({ operation }) => operation)).toEqual([
      'user_create',
      'leader_designate',
    ]);
    expect(plan.filas[0].errores).toEqual([]);
  });

  it('resuelve proyectos existentes, clientes homónimos y hasta tres ejemplos reales', () => {
    const { ctx } = fixture();
    ctx.destination = undefined;
    ctx.projects = [
      {
        clientId: 'c',
        clientCode: 'nuevo',
        clientName: 'Núevo',
        clientStatus: 'active',
        projects: [1, 2, 3, 4].map((n) => ({
          projectId: `p${n}`,
          projectName: `Proyecto ${n}`,
          projectCode: `p${n}`,
          status: 'active',
          teams: [{ id: 'origen', name: 'Origen' }],
        })),
      },
    ];
    expect(projectExamples(ctx.projects)).toHaveLength(3);
    expect(projectExamples(ctx.projects)[0]).toBe(
      'Cliente Núevo → proyecto Proyecto 1 → equipos Origen',
    );
    expect(planTeam('team_create', { nombre: 'Nuevo' }, ctx)).toMatchObject({
      avisos: ['Se reutilizará el cliente existente Núevo'],
      mutation: { input: { clientId: 'c' } },
    });
    ctx.projects[0].clientStatus = 'inactive';
    expect(planTeam('team_create', { nombre: 'Nuevo' }, ctx).errores).toEqual([
      'El cliente Núevo está inactivo',
    ]);
    expect(
      planTeam(
        'team_create',
        { nombre: 'Nuevo', proyecto: { proyecto_id: 'p1' } },
        ctx,
      ).resumen,
    ).toBe(
      'Se creará el equipo Nuevo con el proyecto Proyecto 1 (cliente Núevo)',
    );
    expect(
      planTeam(
        'team_create',
        { nombre: 'Nuevo', proyecto: { proyecto_id: 'otro' } },
        ctx,
      ).errores,
    ).toEqual(['El proyecto no existe o no está activo ni planificado']);
  });

  it('resuelve por nombre sin tildes ni mayúsculas y describe el equipo de origen', () => {
    const { ctx, ref } = fixture();
    const row = planTeam(
      'team_edit',
      { equipo_id: 'destino', miembros: [ref] },
      ctx,
    ).filas[0];
    expect(row.errores).toEqual([]);
    expect(row.cambios).toContain('Se moverá desde Origen');
    expect(row.steps[0].plan.resolvedMove?.sourceTeamId).toBe('origen');
  });

  it('enumera nombre y correo de todas las coincidencias ambiguas', () => {
    const { ctx, ref } = fixture();
    ctx.directory.push({ id: 'otra', name: 'Ana Pérez', email: 'otra@x.com' });
    expect(
      planTeam('team_edit', { equipo_id: 'destino', miembros: [ref] }, ctx)
        .filas[0].errores[0],
    ).toMatch(/Ána Pérez \(ana@x.com\).*Ana Pérez \(otra@x.com\)/);
  });

  it('pide equipo_origen_id si hay varios equipos y usa el origen que eligió el Admin', () => {
    const { ctx, ref, ana } = fixture();
    ctx.users.teams.set('otro', {
      ...ctx.users.teams.get('origen')!,
      id: 'otro',
      name: 'Otro',
    });
    ana.teamIds.push('otro');
    const preview = (equipo_origen_id?: string) =>
      planTeam(
        'team_edit',
        {
          equipo_id: 'destino',
          miembros: [{ ...ref, equipo_origen_id }],
        },
        ctx,
      ).filas[0];
    expect(preview().preguntas[0]).toContain('equipo_origen_id');
    expect(preview('otro').cambios).toEqual(['Se moverá desde Otro']);
  });

  it('excluye a quien tiene HU activas y permite el resto de las filas', () => {
    const { ctx, ref, ana } = fixture();
    ana.activeStoriesByTeam = new Map([['origen', ['HU-7']]]);
    const plan = planTeam(
      'team_edit',
      {
        equipo_id: 'destino',
        miembros: [
          { ...ref, rol: 'Arquitecto', cambiar_rol: true },
          { nombre: 'Eva', correo: 'eva@x.com', rol: 'Ingeniero de QA' },
        ],
      },
      ctx,
    );
    expect(plan.filas[0]).toMatchObject({
      errores: [],
      preguntas: [],
      steps: [],
      avisos: [
        'Ána Pérez mantiene actualmente 1 historias activas en Origen (HU-7). Se recomienda cerrarlas o reasignarlas antes de cambiarlo de equipo. Habla con el arquitecto de Origen.',
      ],
    });
    expect(plan.filas[1].steps[0].operation).toBe('user_create');
  });

  it('pide correo y rol para un alta y limita miembros y altas', () => {
    const { ctx } = fixture();
    const preview = (miembros: { nombre: string }[]) =>
      planTeam('team_edit', { equipo_id: 'destino', miembros }, ctx);
    expect(preview([{ nombre: 'Eva' }]).filas[0].preguntas).toEqual([
      'Indica el correo para dar de alta a esta persona',
      'Indica el rol para dar de alta a esta persona',
    ]);
    expect(
      preview(
        Array.from({ length: 11 }, (_, index) => ({
          nombre: `Persona ${index}`,
        })),
      ).errores[0],
    ).toContain('10 altas');
    expect(
      preview(
        Array.from({ length: 16 }, (_, index) => ({
          nombre: `Persona ${index}`,
        })),
      ).errores[0],
    ).toContain('15 miembros');
  });

  it('pide la decisión del Pool y distingue traslado definitivo de cobertura', () => {
    const { ana, ctx, ref } = fixture();
    ana.teamIds = ['pool'];
    const preview = (pasa_definitivo?: boolean) =>
      planTeam(
        'team_edit',
        {
          equipo_id: 'destino',
          miembros: [{ ...ref, pasa_definitivo }],
        },
        ctx,
      ).filas[0];
    expect(preview().preguntas).toEqual([
      'Ána Pérez está en el Pool de Vacaciones. ¿Va a cubrir temporalmente en Destino o pasa definitivamente a ese equipo?',
    ]);
    expect(preview(false)).toMatchObject({
      avisos: [expect.stringContaining('planificar_cobertura')],
      steps: [],
    });
    expect(preview(true).cambios).toEqual([
      'Se moverá desde Pool de Vacaciones',
    ]);
  });

  it('pide aprobación del rol y lo aplica antes de mover y designar', () => {
    const { ctx, ref, ana } = fixture();
    const preview = (cambiar_rol?: boolean, designar_como_lider?: boolean) =>
      planTeam(
        'team_edit',
        {
          equipo_id: 'destino',
          miembros: [
            { ...ref, rol: 'Arquitecto', cambiar_rol, designar_como_lider },
          ],
        },
        ctx,
      ).filas[0];
    expect(preview().preguntas).toEqual([
      'Ána Pérez es Ingeniero de Software; la lista dice Arquitecto. ¿Apruebas el cambio?',
    ]);
    expect(preview(false).steps.map(({ operation }) => operation)).toEqual([
      'user_move',
    ]);
    expect(preview(true).steps.map(({ operation }) => operation)).toEqual([
      'user_role',
      'user_move',
    ]);
    expect(preview(true, true)).toMatchObject({
      errores: [],
      steps: [
        { operation: 'user_role', plan: { action: 'cambiar_rol' } },
        { operation: 'user_move', role: 'Arquitecto' },
        { operation: 'leader_designate', role: 'Arquitecto' },
      ],
    });
    expect(ana.role).toBe('Ingeniero de Software');
    expect(ana.activeRoleCodes).toEqual(['SOFTWARE_ENGINEER']);
    ctx.currentLeadership.set(ana.id!, [
      { teamId: 'origen', teamName: 'Origen', role: 'Scrum Master' },
    ]);
    expect(preview(true).errores[0]).toContain('Reemplázala primero');
  });

  it('bloquea mover al líder de origen y permite el cierre previo al designar un SM', () => {
    const { ctx, ref, ana } = fixture();
    const origin = ctx.users.teams.get('origen')!;
    const preview = (designar_como_lider?: boolean) =>
      planTeam(
        'team_edit',
        {
          equipo_id: 'destino',
          miembros: [{ ...ref, designar_como_lider }],
        },
        ctx,
      ).filas[0];
    origin.leaders.architect = ana;
    expect(preview().errores[0]).toContain('designa primero a su reemplazo');
    origin.leaders.architect = null;
    origin.leaders.scrumMaster = ana;
    ana.role = 'Scrum Master';
    ana.activeRoleCodes = ['SCRUM_MASTER'];
    expect(preview().errores[0]).toContain(
      'primero reemplázalo o cierra su cargo',
    );
    const row = preview(true);
    expect(row.errores).toEqual([]);
    expect(row.steps[0].plan.resolvedMove?.closeSourceLeader).toEqual({
      teamId: 'origen',
      employeeId: 'ana',
    });
  });

  it('exige resolver el reemplazo en destino y conserva al líder si la respuesta es no', () => {
    const { ctx, ref, ana } = fixture();
    ana.role = 'Scrum Master';
    ana.activeRoleCodes = ['SCRUM_MASTER'];
    ctx.users.teams.get('destino')!.leaders.scrumMaster = {
      ...ana,
      id: 'otro',
      name: 'Luis',
    };
    const preview = (reemplazar?: boolean) =>
      planTeam(
        'team_edit',
        {
          equipo_id: 'destino',
          miembros: [{ ...ref, designar_como_lider: true, reemplazar }],
        },
        ctx,
      ).filas[0];
    expect(preview().errores[0]).toContain('¿Quieres cambiarlo por Ána Pérez?');
    expect(preview(false).steps.map(({ operation }) => operation)).toEqual([
      'user_move',
    ]);
    expect(
      preview(true).steps[1].plan.resolvedDesignation?.expectedLeaderId,
    ).toBe('otro');
  });

  it('pregunta por omitidos, conserva sin lista y detalla continuar en otro equipo o ir al Pool', () => {
    const { ctx, ana } = fixture();
    ctx.destination!.members.push({
      id: 'ana',
      name: ana.name,
      role: ana.role,
      isMember: true,
      leaderRole: null,
      covering: false,
      onVacation: false,
    });
    ana.teamIds = ['destino'];
    const preview = (accion?: 'quitar' | 'mantener') =>
      planTeam(
        'team_edit',
        {
          equipo_id: 'destino',
          miembros: [],
          miembros_fuera: accion ? [{ correo: ana.email, accion }] : undefined,
        },
        ctx,
      ).filas[0];
    expect(
      planTeam(
        'team_edit',
        { equipo_id: 'destino', nombre: 'Nuevo nombre' },
        ctx,
      ).filas,
    ).toEqual([]);
    expect(preview().preguntas[0]).toContain(
      '¿Quieres quitar o mantener a Ána Pérez?',
    );
    expect(preview('mantener').remove).toBeUndefined();
    expect(preview('quitar').cambios).toContain(
      'Se quita y pasa al Pool de Vacaciones',
    );
    ana.teamIds.push('origen');
    expect(preview('quitar').cambios).toContain('Se quita y sigue en Origen');
  });

  it.each([
    [{ leaderRole: 'Arquitecto' as const }, 'Reemplázalo'],
    [{ onVacation: true }, 'vacaciones'],
    [{ covering: true }, 'cobertura'],
    [{}, 'historias activas'],
  ])(
    'conserva a integrantes protegidos al omitirlos o pedir su baja',
    (flags, warning) => {
      const { ctx, ana } = fixture();
      ana.teamIds = ['destino'];
      ana.activeStoriesByTeam = new Map([['destino', ['HU-1']]]);
      ctx.destination!.members.push({
        id: 'ana',
        name: ana.name,
        role: ana.role,
        isMember: true,
        leaderRole: null,
        covering: false,
        onVacation: false,
        ...flags,
      });
      for (const action of [undefined, 'quitar'] as const) {
        const row = planTeam(
          'team_edit',
          {
            equipo_id: 'destino',
            miembros: [],
            miembros_fuera: action
              ? [{ correo: ana.email, accion: action }]
              : undefined,
          },
          ctx,
        ).filas[0];
        expect(row.preguntas).toEqual([]);
        expect(row.remove).toBeUndefined();
        expect(row.avisos.join(' ')).toContain(warning);
      }
    },
  );

  it('rechaza repetidos por nombre y correo dentro de miembros o entre ambas listas', () => {
    const { ctx, ref, ana } = fixture();
    const repeated = [
      { miembros: [ref, { correo: ana.email }] },
      {
        miembros: [ref],
        miembros_fuera: [{ correo: ana.email, accion: 'mantener' as const }],
      },
    ];
    for (const input of repeated)
      expect(
        planTeam('team_edit', { equipo_id: 'destino', ...input }, ctx).filas[1]
          .errores[0],
      ).toContain('repetida');
  });

  it('previsualiza las restricciones de estado, los efectos y la prohibición de editar el Pool', () => {
    const { ctx, ana } = fixture();
    const input = { equipo_id: 'destino', estado: 'inactive' as const };
    const member = {
      id: 'ana',
      name: ana.name,
      role: ana.role,
      isMember: true,
      leaderRole: null,
      covering: true,
      onVacation: false,
    };
    ctx.destination!.members.push(member);
    ctx.deactivation = {
      sprint: 'Sprint-10',
      absences: [ana.name],
      departing: [],
    };
    expect(planTeam('team_edit', input, ctx).errores).toEqual([
      'Completa o elimina el Sprint-10 primero',
      'Mueve primero a estas personas a otro equipo: Ána Pérez',
      'Primero cierra las vacaciones o coberturas vigentes de Ána Pérez',
    ]);
    expect(
      planTeam('team_edit', { ...input, nombre: 'Otro' }, ctx).errores[0],
    ).toContain('va solo');
    ctx.destination!.members = [
      { ...member, covering: false, leaderRole: 'Scrum Master' },
    ];
    ctx.deactivation = {
      absences: [],
      departing: [{ id: 'ana', name: ana.name }],
    };
    expect(planTeam('team_edit', input, ctx)).toMatchObject({
      resumen: expect.stringContaining(
        'se cerrarán sus membresías, asignaciones y cargos',
      ),
      errores: [],
      avisos: ['Pasarán al Pool de Vacaciones: Ána Pérez'],
    });
    ctx.destination!.status = 'inactive';
    expect(
      planTeam('team_edit', { ...input, estado: 'active' }, ctx).resumen,
    ).toContain('sin arquitecto');
    ctx.destination!.isPool = true;
    expect(planTeam('team_edit', input, ctx).errores).toEqual([
      'El Pool de Vacaciones no se edita',
    ]);
  });

  it('detecta nombres de equipos inactivos e ignora sus códigos históricos', () => {
    const { ctx } = fixture();
    ctx.teams.push({
      id: 'old',
      code: 'anterior',
      name: 'Equipo  Ináctivo',
      status: 'inactive',
    });
    expect(
      planTeam(
        'team_edit',
        { equipo_id: 'destino', nombre: 'Equipo Inactivo' },
        ctx,
      ).errores[0],
    ).toContain('Equipo  Ináctivo');
    for (const deleted of [false, true]) {
      ctx.teams.at(-1)!.deleted = deleted;
      expect(
        planTeam('team_edit', { equipo_id: 'destino', nombre: 'Anterior' }, ctx)
          .errores,
      ).toEqual([]);
    }
  });
});
