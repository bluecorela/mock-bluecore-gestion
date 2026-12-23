import type { CoverageOptionsDto } from '../../coverages/coverages.dto';
import type { LedTeam } from '../../organization/interfaces/organization.interface';
import { ApiError, type InternalApi } from '../internal-api';
import { PreviewCache } from '../preview-cache';
import { coverageSchemas, createCoverageTools } from './coverage-tools';

const teamId = '11111111-1111-4111-8111-111111111111';
const otherTeam = '22222222-2222-4222-8222-222222222222';
const sprintId = '33333333-3333-4333-8333-333333333333';
const dateArguments = { fecha_inicio: '2026-12-18', fecha_fin: '2026-12-19' };
const coverageDates = { startDate: '2026-12-18', endDate: '2026-12-19' };
const lead: LedTeam = {
  id: teamId,
  code: 'alfa',
  name: 'Alfa',
  role: 'ARCHITECT',
};
const first = {
  id: 'ana',
  name: 'Ana Pérez',
  email: 'ana@example.test',
  available: true,
  reason: null,
};
const second = {
  id: 'eva',
  name: 'Eva Gómez',
  email: 'eva@example.test',
  available: true,
  reason: null,
};
const holder = { id: 'holder', name: 'Luis Díaz', email: 'luis@example.test' };
const vacation = {
  id: 'absence',
  employeeId: holder.id,
  employeeName: holder.name,
  teamId,
  startDate: '2026-12-17',
  endDate: '2026-12-22',
  status: 'active',
};
const support = coverageSchemas.planificar_cobertura.parse({
  equipo_id: teamId,
  motivo: { tipo: 'apoyo' },
  personas: [{ persona: { correo: first.email }, ...dateArguments }],
});
const replaces = {
  ...support,
  motivo: { tipo: 'vacaciones', titular: { nombre: holder.name } } as const,
};
const options: CoverageOptionsDto = {
  teamName: 'Alfa',
  pool: [first, second],
  members: [holder],
  absences: [vacation],
};
const saved = {
  id: 'new',
  employeeId: first.id,
  teamId,
  absenceId: null,
  cancelledAt: null,
  ...coverageDates,
  status: 'planned',
};

function decode(result: { content: { text: string }[] }) {
  return JSON.parse(result.content[0].text) as Record<string, unknown> & {
    vista_previa?: string;
  };
}

describe('herramientas de coberturas', () => {
  const get = jest.fn();
  const post = jest.fn();
  const api = { get, post } as unknown as InternalApi;
  let cache: PreviewCache;
  let tools: ReturnType<typeof createCoverageTools>;

  beforeEach(() => {
    jest.resetAllMocks();
    cache = new PreviewCache();
    tools = createCoverageTools(api, cache, 'architect', [lead]);
    get.mockResolvedValue(options);
    post.mockResolvedValue([saved]);
  });

  it('bloquea equipos ajenos y el destino donde solo es SM antes de consultar la API', async () => {
    const sm = { ...lead, id: otherTeam, role: 'SCRUM_MASTER' } as const;
    const mixed = createCoverageTools(api, cache, 'architect', [lead, sm]);
    expect(
      await tools.listar_coberturas({ equipo_id: otherTeam }),
    ).toMatchObject({ isError: true });
    for (const tool of [tools, mixed]) {
      expect(
        await tool.planificar_cobertura({ ...support, equipo_id: otherTeam }),
      ).toMatchObject({ isError: true });
    }
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('lista en el ámbito de cada líder y traduce los avisos y estados', async () => {
    get.mockResolvedValue({
      coverages: ['planned', 'active', 'completed', 'cancelled'].map(
        (status) => ({
          ...saved,
          employeeName: first.name,
          teamName: 'Alfa',
          status,
        }),
      ),
      warnings: ['ended', 'cancelled', 'outside_sprint'].map((reason) => ({
        teamId,
        sprintId,
        sprintName: 'Sprint-3',
        storyId: 'hu',
        storyCode: 'HU-1',
        storyName: 'Importación',
        employeeName: first.name,
        coverageUntil: null,
        reason,
      })),
    });
    const scoped = createCoverageTools(api, cache, 'leader', [
      lead,
      { ...lead, role: 'SCRUM_MASTER' },
    ]);
    const result = decode(await scoped.listar_coberturas({}));
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/v2/coverages?teamId=' + teamId);
    expect(result).toMatchObject({
      coberturas: ['Planificada', 'En curso', 'Terminada', 'Cancelada'].map(
        (estado) => ({
          persona: first.name,
          equipo: 'Alfa',
          estado,
          fecha_inicio: coverageDates.startDate,
        }),
      ),
      avisos: [
        { hu: 'HU-1', motivo: 'La cobertura terminó.' },
        { hu: 'HU-1', motivo: 'La cobertura se canceló.' },
        {
          hu: 'HU-1',
          motivo: 'Las fechas del sprint ya no coinciden con la cobertura.',
        },
      ],
      accion: expect.stringContaining('El Arquitecto decide'),
    });
    const admin = createCoverageTools(api, cache, 'admin', null);
    await admin.listar_coberturas({});
    expect(get).toHaveBeenLastCalledWith('/v2/coverages');
  });

  it.each([
    ['MEMBER_ON_VACATION', 'Tiene una ausencia'],
    ['COVERAGE_OVERLAP', 'Tiene otra cobertura'],
  ])(
    'informa indisponibilidad por %s y omite el identificador del lote',
    async (reason, message) => {
      get.mockResolvedValue({
        ...options,
        pool: [{ ...first, available: false, reason }, second],
      });
      const result = decode(
        await tools.planificar_cobertura({
          ...support,
          personas: [
            ...support.personas,
            { persona: { correo: second.email }, ...dateArguments },
          ],
        }),
      );
      expect(result).toMatchObject({
        personas: [
          { disponible: false, problemas: [expect.stringContaining(message)] },
          { disponible: true, problemas: [] },
        ],
      });
      expect(result).not.toHaveProperty('vista_previa');
      expect(post).not.toHaveBeenCalled();
    },
  );

  it('pide el correo si el nombre es ambiguo incluso cuando solo una persona está disponible', async () => {
    get.mockResolvedValue({
      ...options,
      pool: [first, { ...second, name: first.name, available: false }],
    });
    const result = decode(
      await tools.planificar_cobertura({
        ...support,
        personas: [{ persona: { nombre: 'Ana Perez' }, ...dateArguments }],
      }),
    );
    expect(result).toMatchObject({
      personas: [
        {
          disponible: false,
          problemas: [expect.stringContaining('Indica el correo correcto')],
        },
      ],
    });
    expect(result).not.toHaveProperty('vista_previa');
  });

  it('detecta un titular ambiguo aunque solo uno tenga vacaciones', async () => {
    get.mockResolvedValue({
      ...options,
      members: [
        holder,
        { ...holder, id: 'homonym', email: 'otro@example.test' },
      ],
    });
    const result = decode(await tools.planificar_cobertura(replaces));
    expect(result.problemas).toEqual([
      expect.stringContaining('Indica el correo correcto'),
    ]);
    expect(result).not.toHaveProperty('vista_previa');
  });

  it('remite al Admin en Rotación si faltan vacaciones registradas', async () => {
    get.mockResolvedValue({ ...options, absences: [] });
    const result = decode(await tools.planificar_cobertura(replaces));
    expect(result.problemas).toEqual([
      expect.stringContaining('Solo el Admin las registra en Rotación'),
    ]);
    expect(result).not.toHaveProperty('vista_previa');
    expect(post).not.toHaveBeenCalled();
  });

  it('rechaza un identificador ajeno, datos de entrada cambiados y el segundo uso, y confirma el apoyo literal', async () => {
    const otherInput = {
      ...support,
      personas: [{ persona: { correo: second.email }, ...dateArguments }],
    };
    const preview = decode(await tools.planificar_cobertura(support));
    const other = decode(await tools.planificar_cobertura(otherInput));
    expect(preview).toMatchObject({
      motivo: 'apoyo',
      reemplaza_a: null,
      vista_previa: expect.any(String),
    });
    const mismatches: [typeof support, string | undefined][] = [
      [support, undefined],
      [support, other.vista_previa],
      [
        {
          ...support,
          personas: [{ ...support.personas[0], fecha_fin: '2026-12-20' }],
        },
        preview.vista_previa,
      ],
    ];
    for (const [input, id] of mismatches) {
      expect(
        await tools.planificar_cobertura({
          ...input,
          confirmar: true,
          vista_previa: id,
        }),
      ).toMatchObject({ isError: true });
    }
    expect(post).not.toHaveBeenCalled();
    const confirm = {
      ...support,
      confirmar: true,
      vista_previa: preview.vista_previa,
    };
    expect(decode(await tools.planificar_cobertura(confirm))).toMatchObject({
      coberturas: [{ id: 'new', estado: 'Planificada' }],
    });
    expect(post).toHaveBeenCalledWith('/v2/coverages', {
      absenceId: null,
      coverages: [{ teamId, employeeId: first.id, ...coverageDates }],
    });
    expect(await tools.planificar_cobertura(confirm)).toMatchObject({
      isError: true,
    });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('revalida un cambio en las vacaciones aunque las fechas solicitadas sigan siendo válidas', async () => {
    const { vista_previa } = decode(await tools.planificar_cobertura(replaces));
    get.mockResolvedValue({
      ...options,
      absences: [{ ...vacation, endDate: '2026-12-23' }],
    });
    expect(
      await tools.planificar_cobertura({
        ...replaces,
        confirmar: true,
        vista_previa,
      }),
    ).toMatchObject({
      isError: true,
      content: [
        { text: expect.stringContaining('cambió desde la vista previa') },
      ],
    });
    expect(post).not.toHaveBeenCalled();
  });

  it.each([sprintId, 'Sprint-3', 3])(
    'confirma una cobertura de varias personas sobre unas vacaciones usando el sprint %s',
    async (sprint_id) => {
      get.mockImplementation((url: string) =>
        Promise.resolve(
          url.endsWith('/sprints')
            ? [{ id: sprintId, displayNumber: 3, ...coverageDates }]
            : options,
        ),
      );
      const input = {
        ...replaces,
        sprint_id,
        personas: [
          { persona: { nombre: first.name } },
          { persona: { correo: second.email } },
        ],
      };
      const preview = decode(await tools.planificar_cobertura(input));
      expect(preview).toMatchObject({
        reemplaza_a: { nombre: holder.name, ausencia_id: vacation.id },
        personas: expect.arrayContaining([
          {
            persona: first.name,
            correo: first.email,
            ...dateArguments,
            disponible: true,
            problemas: [],
          },
        ]),
        vista_previa: expect.any(String),
      });
      expect(get).toHaveBeenCalledTimes(2);
      await tools.planificar_cobertura({
        ...input,
        confirmar: true,
        vista_previa: preview.vista_previa,
      });
      expect(post).toHaveBeenCalledWith('/v2/coverages', {
        absenceId: vacation.id,
        coverages: [first, second].map(({ id }) => ({
          teamId,
          employeeId: id,
          ...coverageDates,
        })),
      });
    },
  );

  it('exige otra vista previa cuando se desplazan las fechas del sprint', async () => {
    let dates = coverageDates;
    get.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/sprints')
          ? [{ id: sprintId, displayNumber: 3, ...dates }]
          : options,
      ),
    );
    const input = {
      ...support,
      sprint_id: sprintId,
      personas: [{ persona: { correo: first.email } }],
    };
    const { vista_previa } = decode(await tools.planificar_cobertura(input));
    dates = { startDate: '2026-12-19', endDate: '2026-12-20' };
    const result = await tools.planificar_cobertura({
      ...input,
      confirmar: true,
      vista_previa,
    });
    expect(result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('Genera otra vista previa') }],
    });
    expect(get).toHaveBeenLastCalledWith(
      `/v2/coverages/options?teamId=${teamId}&from=2026-12-19&to=2026-12-20&forPlanning=true`,
    );
    expect(post).not.toHaveBeenCalled();
  });

  it('bloquea cruces entre filas del mismo lote', async () => {
    const preview = decode(
      await tools.planificar_cobertura({
        ...support,
        personas: [
          ...support.personas,
          { persona: { nombre: first.name }, ...dateArguments },
        ],
      }),
    );
    expect(preview.personas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          disponible: false,
          problemas: [expect.stringContaining('otra fila')],
        }),
      ]),
    );
    expect(preview).not.toHaveProperty('vista_previa');
  });

  it.each([
    [
      409,
      'COVERAGE_OVERLAP',
      'La persona ya tiene una cobertura que coincide con esas fechas',
    ],
    [404, 'ABSENCE_NOT_FOUND', 'La ausencia no existe'],
    [409, 'TEAM_INACTIVE', 'El equipo está inactivo'],
  ])(
    'muestra HTTP %s y %s devueltos por la API al confirmar',
    async (status, code, message) => {
      const { vista_previa } = decode(
        await tools.planificar_cobertura(support),
      );
      post.mockRejectedValue(new ApiError(status, message, code));
      const result = await tools.planificar_cobertura({
        ...support,
        confirmar: true,
        vista_previa,
      });
      expect(result.isError).toBe(true);
      expect(decode(result)).toMatchObject({
        estado_http: status,
        codigo: code,
        mensaje: expect.stringContaining(message + ' Genera otra vista previa'),
      });
    },
  );
});
