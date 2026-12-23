import { InternalApi, ApiError } from '../internal-api';
import { PreviewCache } from '../preview-cache';
import {
  createWriteTools,
  CONFIRMATION_INSTRUCTIONS,
  writeDescriptions,
  writeSchemas,
} from './write-tools';

const missing =
  'Primero genera la vista previa (confirmar=false) con estos mismos datos';
const input = {
  plataforma: 'ninguna' as const,
  equipo_id: 't',
  sprint_id: '11111111-1111-4111-8111-111111111111',
  historias: [
    { nombre: 'Historia', puntos: 3, estado: 'En progreso' as const },
  ],
};
const sprintInput = {
  equipo_id: 't',
  proyecto_id: 'p',
  fecha_inicio: '2026-11-10',
  fecha_fin: '2026-11-20',
};
const sprintPreview = (displayNumber: number) => ({
  name: `Sprint-${displayNumber}`,
  displayNumber,
  projectId: 'p',
  architect: { id: 'a', name: 'Arquitecto' },
});
function previewId(text: string) {
  const id = text.match(/^preview_id: (\S+)$/m)?.[1];
  expect(id).toBeDefined();
  return id;
}

function setup(preview = {}) {
  const fetchFn = jest.fn().mockImplementation(async (url: string) =>
    Response.json(
      url.endsWith('/preview')
        ? {
            creates: [{ row: 1, code: 'HU-7', name: 'Historia' }],
            updates: [],
            errors: [],
            confirmationToken: 'token',
            expiresAt: new Date(Date.now() + 600000).toISOString(),
            ...preview,
          }
        : { ok: true },
    ),
  );
  const api = new InternalApi(
    'http://x/api',
    't',
    { name: 'x-bluecore-mcp-internal', value: 'secret' },
    fetchFn,
  );
  const cache = new PreviewCache();
  return {
    fetchFn,
    api,
    cache,
    tools: createWriteTools(api, cache, 'a'),
  };
}
it('rechaza confirmar sin vista previa sin llamar al back', async () => {
  const { tools, fetchFn } = setup();
  expect(await tools.cargar_historias({ ...input, confirmar: true })).toEqual({
    isError: true,
    content: [{ type: 'text', text: missing }],
  });
  expect(fetchFn).not.toHaveBeenCalled();
});
it('confirma datos iguales, traduce estado y consume el token', async () => {
  const { tools, fetchFn } = setup();
  expect((await tools.cargar_historias(input)).content[0].text).toContain(
    'Se crearán 1',
  );
  await tools.cargar_historias({ ...input, confirmar: true });
  expect(fetchFn).toHaveBeenLastCalledWith(
    'http://x/api/v2/teams/t/sprints/11111111-1111-4111-8111-111111111111/stories/bulk',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        stories: [{ name: 'Historia', storyPoints: 3, status: 'in_progress' }],
        confirmationToken: 'token',
      }),
    }),
  );
  expect(
    (await tools.cargar_historias({ ...input, confirmar: true })).isError,
  ).toBe(true);
  expect(fetchFn).toHaveBeenCalledTimes(2);
});
it('rechaza cambios de puntos', async () => {
  const { tools, fetchFn } = setup();
  await tools.cargar_historias(input);
  expect(
    (
      await tools.cargar_historias({
        ...input,
        historias: [{ nombre: 'Historia', puntos: 5 }],
        confirmar: true,
      })
    ).isError,
  ).toBe(true);
  expect(fetchFn).toHaveBeenCalledTimes(1);
});
it('no guarda una vista previa con errores', async () => {
  const { tools, fetchFn } = setup({
    errors: [{ row: 1, code: 'HU-7', message: 'Completada' }],
  });
  expect((await tools.cargar_historias(input)).content[0].text).toContain(
    'Fila 1 (HU-7): Completada',
  );
  expect(
    (await tools.cargar_historias({ ...input, confirmar: true })).isError,
  ).toBe(true);
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(
    fetchFn.mock.calls.some(([url]) => String(url).endsWith('/bulk')),
  ).toBe(false);
});
it('no confirma con un token vencido y no llama a /bulk', async () => {
  jest.useFakeTimers();
  try {
    const { tools, fetchFn } = setup();
    await tools.cargar_historias(input);
    jest.advanceTimersByTime(601000);
    expect(
      (await tools.cargar_historias({ ...input, confirmar: true })).isError,
    ).toBe(true);
    expect(
      fetchFn.mock.calls.some(([url]) => String(url).endsWith('/bulk')),
    ).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});
it('envía exactamente un POST a /bulk al confirmar', async () => {
  const { tools, fetchFn } = setup();
  await tools.cargar_historias(input);
  await tools.cargar_historias({ ...input, confirmar: true });
  const bulks = fetchFn.mock.calls.filter(
    ([url, init]) =>
      String(url).endsWith('/stories/bulk') && init.method === 'POST',
  );
  expect(bulks).toHaveLength(1);
});
it.each([undefined, 15, '15'])(
  'crea sprint sin historias con numero=%s y conserva la N de la vista previa',
  async (numero) => {
    const requestedNumber = numero === undefined ? undefined : Number(numero);
    const displayNumber = requestedNumber ?? 26;
    const { tools, fetchFn } = setup({
      confirmationToken: null,
      sprint: sprintPreview(displayNumber),
    });
    const data = { ...sprintInput, numero };
    const preview = (await tools.crear_sprint(data)).content[0].text;
    expect(preview).toContain(`Sprint-${displayNumber}`);
    expect(
      JSON.parse(String(fetchFn.mock.calls[0][1].body)).displayNumber,
    ).toBe(requestedNumber);
    await tools.crear_sprint({
      ...data,
      numero: requestedNumber,
      confirmar: true,
      preview_id: previewId(preview),
    });
    expect(fetchFn.mock.calls[1][0]).toBe('http://x/api/v2/teams/t/sprints');
    expect(JSON.parse(String(fetchFn.mock.calls[1][1].body))).toEqual({
      projectId: 'p',
      startDate: data.fecha_inicio,
      endDate: data.fecha_fin,
      displayNumber,
    });
  },
);

it('informa el conflicto de número en la vista previa de crear_sprint', async () => {
  const { tools, fetchFn } = setup();
  const code = 'SPRINT_NUMBER_TAKEN';
  const message = 'Ya existe Sprint-5 en este equipo';
  fetchFn.mockResolvedValueOnce(
    Response.json({ code, message }, { status: 409 }),
  );

  expect(await tools.crear_sprint({ ...sprintInput, numero: 5 })).toEqual({
    isError: true,
    content: [{ type: 'text', text: message }],
    structuredContent: { code },
  });
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(fetchFn.mock.calls[0][0]).toBe(
    'http://x/api/v2/teams/t/sprints/preview',
  );
});

it('confirma cada vista previa de alta con la N y el token que mostró', async () => {
  const { tools, fetchFn } = setup();
  const data = {
    ...sprintInput,
    plataforma: 'ninguna' as const,
    historias: [{ nombre: 'Historia', puntos: 3, estado: 'Planificada' }],
  };
  for (const displayNumber of [26, 27]) {
    fetchFn.mockResolvedValueOnce(
      Response.json({
        errors: [],
        sprint: sprintPreview(displayNumber),
        confirmationToken: `token-${displayNumber}`,
        expiresAt: new Date(Date.now() + 600000).toISOString(),
      }),
    );
  }

  const first = (await tools.crear_sprint(data)).content[0].text;
  const second = (await tools.crear_sprint(data)).content[0].text;
  expect(first).toContain('Sprint-26');
  expect(second).toContain('Sprint-27');
  expect(previewId(first)).not.toBe(previewId(second));

  const confirmFirst = {
    ...data,
    confirmar: true,
    preview_id: previewId(first),
  };
  expect((await tools.crear_sprint(confirmFirst)).isError).toBeUndefined();
  expect((await tools.crear_sprint(confirmFirst)).isError).toBe(true);
  expect(
    (
      await tools.crear_sprint({
        ...data,
        confirmar: true,
        preview_id: previewId(second),
      })
    ).isError,
  ).toBeUndefined();

  expect(fetchFn).toHaveBeenCalledTimes(4);
  expect(JSON.parse(String(fetchFn.mock.calls[2][1].body))).toMatchObject({
    displayNumber: 26,
    confirmationToken: 'token-26',
  });
  expect(JSON.parse(String(fetchFn.mock.calls[3][1].body))).toMatchObject({
    displayNumber: 27,
    confirmationToken: 'token-27',
  });
});

it('exige el identificador de alta y lo vincula a usuario, equipo y contenido', async () => {
  const { api, fetchFn } = setup({ sprint: sprintPreview(26) });
  const cache = new PreviewCache();
  const a = createWriteTools(api, cache, 'a');
  const b = createWriteTools(api, cache, 'b');
  const preview = (await a.crear_sprint(sprintInput)).content[0].text;
  const confirm = {
    ...sprintInput,
    confirmar: true,
    preview_id: previewId(preview),
  };

  expect(
    (await a.crear_sprint({ ...confirm, preview_id: undefined })).isError,
  ).toBe(true);
  expect((await b.crear_sprint(confirm)).isError).toBe(true);
  expect(
    (await a.crear_sprint({ ...confirm, equipo_id: 'otro' })).isError,
  ).toBe(true);
  expect(
    (await a.crear_sprint({ ...confirm, objetivo: 'Cambio' })).isError,
  ).toBe(true);
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect((await a.crear_sprint(confirm)).isError).toBeUndefined();
});

it('no permite confirmar un alta vacía sin número en la vista previa', async () => {
  const { tools } = setup({ confirmationToken: null });
  const preview = (await tools.crear_sprint(sprintInput)).content[0].text;
  expect(preview).toContain('la vista previa no incluye el número de sprint');
  expect(preview).not.toContain('preview_id');
});
it('muestra las HU bloqueadas y omitidas sin invalidar el resto de la carga', async () => {
  const { tools, fetchFn } = setup({
    blocked: [{ row: 2, code: null, message: 'Responsable bloqueado' }],
    skipped: [{ row: 3, code: 'HU-9', message: 'HU-9 pertenece al Sprint-4' }],
  });
  const preview = (await tools.cargar_historias(input)).content[0].text;
  expect(preview).toContain('No se van a subir');
  expect(preview).toContain('Fila 2: Responsable bloqueado');
  expect(preview).toContain('Fila 3 (HU-9): HU-9 pertenece al Sprint-4');
  expect(
    (await tools.cargar_historias({ ...input, confirmar: true })).isError,
  ).toBeUndefined();
  expect(fetchFn).toHaveBeenCalledTimes(2);
});

it('actualiza por código normalizado con PATCH y token', async () => {
  const { tools, fetchFn } = setup({
    changes: { storyPoints: { from: 3, to: 5 } },
    story: { code: 'HU-7', sprintName: 'Sprint-4', teamName: 'Alfa' },
  });
  const data = { codigo: ' hu-7 ', puntos: 5 };
  const preview = await tools.actualizar_historia(data);
  expect(preview.content[0].text).toContain('Sprint-4');
  await tools.actualizar_historia({ ...data, confirmar: true });
  expect(fetchFn).toHaveBeenLastCalledWith(
    'http://x/api/v2/stories/by-code/HU-7',
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ storyPoints: 5, confirmationToken: 'token' }),
    }),
  );
});
it.each([
  'Solo el Arquitecto del equipo puede realizar esta acción',
  'Solo los líderes del equipo pueden realizar esta acción',
])('conserva el 403: %s', async (message) => {
  const { tools, fetchFn } = setup();
  expect(
    (await tools.actualizar_historia({ codigo: 'HU-7' })).content[0].text,
  ).toBe('Indica al menos un campo a cambiar');
  fetchFn.mockResolvedValue(Response.json({ message }, { status: 403 }));
  expect((await tools.cargar_historias(input)).content[0].text).toBe(message);
});
it.each(['Scrum Master', 'Arquitecto'])(
  'registra permisos y descripciones: %s',
  async (role) => {
    for (const name of [
      'cargar_historias',
      'actualizar_historia',
      ...(role === 'Arquitecto' ? ['crear_sprint'] : []),
    ] as (keyof typeof writeDescriptions)[]) {
      expect(
        writeDescriptions[name].startsWith(CONFIRMATION_INSTRUCTIONS),
      ).toBe(true);
    }
    expect(
      writeDescriptions.crear_sprint.endsWith(
        'Si el sprint ya existe, no lo crees: usa listar_sprints y cargar_historias.',
      ),
    ).toBe(true);
    expect(CONFIRMATION_INSTRUCTIONS).toBe(
      'Primero llama con confirmar=false y muestra al usuario la vista previa completa. Espera a que responda "sí". Solo entonces llama de nuevo con confirmar=true y exactamente los mismos datos. El usuario siempre indica el sprint destino: si no lo indicó, pregúntale; nunca asumas el sprint actual.',
    );
  },
);

it('muestra historias nuevas sin código', async () => {
  const { tools } = setup({
    creates: [{ row: 1, code: null, name: 'Historia' }],
  });
  expect((await tools.cargar_historias(input)).content[0].text).toContain(
    '(nueva): Historia',
  );
});
it.each([
  { changes: {}, errors: [], count: 0, unchanged: true },
  {
    changes: { storyPoints: { from: 3, to: 5 } },
    errors: ['Sin permiso'],
    count: 0,
    unchanged: false,
  },
  { changes: {}, errors: ['Sin permiso'], count: 0, unchanged: false },
  {
    changes: { storyPoints: { from: 3, to: 5 } },
    errors: [],
    count: 1,
    unchanged: false,
  },
])(
  'cuenta actualizaciones según cambios y errores: %j',
  async ({ changes, errors, count, unchanged }) => {
    const { tools } = setup({ story: { code: 'HU-7' }, changes, errors });
    const text = (
      await tools.actualizar_historia({ codigo: 'HU-7', puntos: 5 })
    ).content[0].text;
    expect(text).toContain('Se actualizarán ' + count);
    expect(
      text.includes('Sin cambios: la historia ya tiene esos valores'),
    ).toBe(unchanged);
  },
);
it.each([
  ['name', 'nombre', 'Antes', 'Después', 'Antes', 'Después'],
  ['description', 'descripcion', null, 'Detalle', '—', 'Detalle'],
  ['storyPoints', 'puntos', 0, 5, '0', '5'],
  ['estimatedWorkDays', 'dias_estimados', 1, 2, '1', '2'],
  ['assigneeEmail', 'responsable', null, 'a@b.com', '—', 'a@b.com'],
  ['assignedEmployeeId', 'responsable', 'id', null, 'id', '—'],
  ['status', 'estado', 'planned', 'in_progress', 'Planificada', 'En progreso'],
  ['status', 'estado', 'blocked', 'completed', 'Bloqueada', 'Completada'],
  ['status', 'estado', 'cancelled', 'unknown', 'Cancelada', 'unknown'],
  ['otro', 'otro', null, 0, '—', '0'],
])(
  'traduce el cambio de %s (%s)',
  async (field, label, from, to, before, after) => {
    const changes = { [field as string]: { from, to } };
    const { tools } = setup({
      story: { code: 'HU-7' },
      changes,
      updates: [{ code: 'HU-8', name: 'Otra', changes }],
    });
    const text = (
      await tools.actualizar_historia({ codigo: 'HU-7', puntos: 5 })
    ).content[0].text;
    expect(
      text.split('  ' + label + ': ' + before + ' → ' + after),
    ).toHaveLength(3);
  },
);
it('muestra valores ausentes como guion', async () => {
  const { tools } = setup({
    story: { code: 'HU-7' },
    changes: { description: { to: 'Detalle' } },
  });
  expect(
    (
      await tools.actualizar_historia({
        codigo: 'HU-7',
        descripcion: 'Detalle',
      })
    ).content[0].text,
  ).toContain('descripcion: — → Detalle');
});

it.each([403, 404])(
  'devuelve isError cuando InternalApi lanza ApiError %s',
  async (status) => {
    const api = new InternalApi('http://x/api', 't', {
      name: 'x-bluecore-mcp-internal',
      value: 'secret',
    });
    const message = 'Sin acceso al equipo';
    jest.spyOn(api, 'post').mockRejectedValue(new ApiError(status, message));
    expect(
      await createWriteTools(api, new PreviewCache(), 'a').cargar_historias(
        input,
      ),
    ).toEqual({ isError: true, content: [{ type: 'text', text: message }] });
  },
);

it('no permite confirmar la vista previa de otro usuario', async () => {
  const { api, fetchFn } = setup();
  const cache = new PreviewCache();
  const a = createWriteTools(api, cache, 'a');
  const b = createWriteTools(api, cache, 'b');
  await a.cargar_historias(input);
  expect(await b.cargar_historias({ ...input, confirmar: true })).toEqual({
    isError: true,
    content: [{ type: 'text', text: missing }],
  });
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(
    (await a.cargar_historias({ ...input, confirmar: true })).isError,
  ).toBeUndefined();
});

it.each([0, 1.5, -1, 100000, '0', '1.5', '-1', '100000', '', true])(
  'rechaza el número inválido %p',
  (numero) => {
    expect(
      writeSchemas.crear_sprint.safeParse({
        ...sprintInput,
        equipo_id: input.sprint_id,
        proyecto_id: input.sprint_id,
        numero,
      }).error?.issues,
    ).toContainEqual(expect.objectContaining({ path: ['numero'] }));
  },
);

it.each([99999, '99999'])(
  'acepta el número máximo para crear un sprint (%p)',
  (numero) => {
    expect(
      writeSchemas.crear_sprint.safeParse({
        ...sprintInput,
        equipo_id: input.sprint_id,
        proyecto_id: input.sprint_id,
        numero,
      }).success,
    ).toBe(true);
  },
);

it.each(['sPrInT-26', 26])(
  'confirma con el mismo UUID aunque la vista previa haya usado %p',
  async (sprint_id) => {
    const { tools, fetchFn } = setup();
    fetchFn.mockResolvedValueOnce(
      Response.json([
        { id: input.sprint_id, displayNumber: 26, sprintNumber: 2 },
      ]),
    );
    const data = { ...input, equipo_id: input.sprint_id };
    await tools.cargar_historias(
      writeSchemas.cargar_historias.parse({ ...data, sprint_id }),
    );
    await tools.cargar_historias({ ...data, confirmar: true });
    const base = `http://x/api/v2/teams/${data.equipo_id}/sprints`;
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual([
      base,
      `${base}/${data.sprint_id}/stories/bulk/preview`,
      `${base}/${data.sprint_id}/stories/bulk`,
    ]);
    expect(
      JSON.parse(String(fetchFn.mock.calls[2][1].body)).confirmationToken,
    ).toBe('token');
  },
);

it.each([0, -1, 1.5, true])(
  'rechaza la referencia numérica inválida %p',
  (sprint_id) => {
    expect(
      writeSchemas.cargar_historias.safeParse({
        ...input,
        equipo_id: input.sprint_id,
        sprint_id,
      }).error?.issues,
    ).toContainEqual(expect.objectContaining({ path: ['sprint_id'] }));
  },
);

it('agrupa todos los errores locales antes de resolver el sprint por número', async () => {
  const { tools, fetchFn } = setup();
  const result = await tools.cargar_historias({
    ...input,
    sprint_id: '3',
    historias: [
      { estado: 'QA', fecha_inicio: '2026-02-30', fecha_fin: 'ayer' },
      {
        estado: 'Removed',
        fecha_inicio: '2026-12-16',
        fecha_fin: '2026-12-15',
      },
    ],
  });
  expect(result.isError).toBe(true);
  expect(result.content[0].text.split('\n')).toEqual([
    expect.stringContaining('Fila 1: Estado desconocido'),
    expect.stringContaining('Fila 1: fecha_inicio inválida'),
    expect.stringContaining('Fila 1: fecha_fin inválida'),
    expect.stringContaining('Fila 2: Estado desconocido'),
    expect.stringContaining('Fila 2: fecha_fin es anterior'),
  ]);
  expect(fetchFn).not.toHaveBeenCalled();
});

it('incluye las fechas originales en la confirmación aunque produzcan los mismos días', async () => {
  const { tools, fetchFn } = setup();
  const story = {
    nombre: 'Historia',
    puntos: 2,
    fecha_inicio: '2026-12-18',
    fecha_fin: '2026-12-19',
  };
  await tools.cargar_historias({ ...input, historias: [story] });
  const result = await tools.cargar_historias({
    ...input,
    historias: [{ ...story, fecha_fin: '2026-12-20' }],
    confirmar: true,
  });
  expect(result.content[0].text).toBe(missing);
  expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('muestra la vista previa mixta y mantiene los campos importados en su línea', async () => {
  const person = { id: 'e', name: 'Ana\nDíaz', email: 'ana@bluecore.co' };
  const histories = [
    {
      referencia: '13024',
      nombre: 'Validar acceso\nAvisos',
      puntos: 3,
      estado: 'Resolved',
      fecha_inicio: '2026-12-18',
      fecha_fin: '2026-12-21',
    },
    {
      referencia: 'HT-13',
      puntos: 5,
      responsable_nombre: 'Ana Díaz',
    },
    { referencia: '13025' },
    { responsable_nombre: 'Alex' },
  ] as const;
  const { tools, fetchFn } = setup({
    creates: [
      {
        row: 1,
        code: null,
        externalSource: 'azure',
        externalKey: '13024',
        name: histories[0].nombre,
        storyPoints: 3,
        estimatedWorkDays: 2,
        assignee: null,
        status: 'in_progress',
      },
    ],
    updates: [
      {
        row: 2,
        code: 'HU-900',
        externalSource: 'azure',
        externalKey: 'HT-13',
        name: 'Pruebas',
        assignee: person,
        changes: { storyPoints: { from: 3, to: 5 } },
      },
      {
        row: 3,
        code: 'HU-901',
        externalSource: 'azure',
        externalKey: '13025',
        name: 'Documentar',
        assignee: null,
        changes: {},
      },
    ],
    assigneeConfirmations: [{ row: 2, receivedName: 'Ana Díaz', person }],
    blocked: [
      {
        row: 4,
        code: null,
        message: 'Alex: indica el nombre completo o el correo',
      },
    ],
    warnings: [
      {
        row: 2,
        message:
          'Ya existe una historia con la referencia HT-13 (HU-900). Se va a sobrescribir',
      },
      {
        row: 3,
        message:
          'Ya existe una historia con la referencia 13025 (HU-901). Se va a sobrescribir',
      },
    ],
  });
  const pending = {
    creates: [],
    updates: [],
    errors: [],
    pendingOverwrite: [
      { row: 2, code: 'HU-900', changes: { storyPoints: { from: 3, to: 5 } } },
    ],
    confirmationToken: null,
    expiresAt: null,
  };
  fetchFn.mockResolvedValueOnce(Response.json(pending));
  fetchFn.mockResolvedValueOnce(Response.json(pending));
  const question = await tools.cargar_historias({
    ...input,
    plataforma: 'azure',
    historias: [...histories],
  });
  expect(question.content[0].text).toContain('¿Quieres sobrescribirla?');
  const result = await tools.cargar_historias({
    ...input,
    plataforma: 'azure',
    sobrescribir: true,
    historias: [...histories],
  });
  expect(result.content[0].text).toBe(`Plataforma: azure
Se crearán 1
(nueva) · Azure 13024: Validar acceso Avisos
  puntos: 3
  dias_estimados: 2 (calculado)
  responsable: Sin responsable
  estado: En progreso
Se actualizarán 1
HU-900 · Azure HT-13: Pruebas
  responsable: Ana Díaz · ana@bluecore.co
  puntos: 3 → 5
HU-901 · Azure 13025: Documentar
  responsable: Sin responsable
  Sin cambios: la historia ya tiene esos valores
Errores: 0
Responsables por confirmar
Fila 2: Ana Díaz → Ana Díaz · ana@bluecore.co
No se van a subir
Fila 4: Alex: indica el nombre completo o el correo
Avisos
Fila 2: Ya existe una historia con la referencia HT-13 (HU-900). Se va a sobrescribir
Se espera la confirmación del usuario ("sí") para aplicar esta vista previa.`);
  expect(JSON.parse(String(fetchFn.mock.calls[2][1].body))).toEqual({
    overwrite: true,
    stories: [
      {
        externalSource: 'azure',
        externalKey: '13024',
        name: histories[0].nombre,
        storyPoints: 3,
        estimatedWorkDays: 2,
        status: 'in_progress',
      },
      {
        externalSource: 'azure',
        externalKey: 'HT-13',
        storyPoints: 5,
        assigneeName: 'Ana Díaz',
      },
      { externalSource: 'azure', externalKey: '13025' },
      { assigneeName: 'Alex' },
    ],
  });
});

it('crear_sprint rechaza codigo en el esquema y estados desconocidos en la herramienta', async () => {
  const { tools, fetchFn } = setup({ sprint: sprintPreview(7) });
  const id = input.sprint_id;
  const story = {
    nombre: 'Historia',
    puntos: 2,
    estado: 'New',
    sin_responsable: true,
  } as const;
  expect(
    writeSchemas.crear_sprint.safeParse({
      ...sprintInput,
      plataforma: 'jira' as const,
      equipo_id: id,
      proyecto_id: id,
      historias: [{ ...story, codigo: 'HU-28' }],
    }).success,
  ).toBe(false);
  const invalid = await tools.crear_sprint({
    ...sprintInput,
    plataforma: 'jira' as const,
    historias: [{ ...story, estado: 'In Review' }],
  });
  expect(invalid.isError).toBe(true);
  expect(invalid.content[0].text).toContain('Estado desconocido "In Review"');
  expect(fetchFn).not.toHaveBeenCalled();
  await tools.crear_sprint({
    ...sprintInput,
    plataforma: 'jira' as const,
    historias: [
      { ...story, responsable_nombre: 'Ana Díaz', fecha_inicio: '2026-12-16' },
    ],
  });
  expect(JSON.parse(String(fetchFn.mock.calls[0][1].body)).stories).toEqual([
    {
      name: 'Historia',
      storyPoints: 2,
      status: 'planned',
      withoutAssignee: true,
      assigneeName: 'Ana Díaz',
    },
  ]);
});

it('crear_sprint muestra la HU Done omitida por la API y permite confirmar la carga', async () => {
  const { tools, fetchFn } = setup({
    sprint: sprintPreview(7),
    creates: [
      {
        row: 2,
        code: null,
        name: 'Historia nueva',
        status: 'planned',
        externalKey: 'ABC-10',
      },
    ],
    skipped: [
      {
        row: 1,
        code: 'HU-9',
        status: 'completed',
        reason: 'finalized',
        message: 'No se puede actualizar una HU finalizada',
      },
    ],
  });
  const data = {
    ...sprintInput,
    plataforma: 'jira' as const,
    historias: [
      {
        nombre: 'Historia finalizada',
        puntos: 2,
        referencia: 'ABC-9',
        estado: 'Done',
      },
      {
        nombre: 'Historia nueva',
        puntos: 3,
        referencia: 'ABC-10',
      },
    ],
  };

  const result = await tools.crear_sprint(data);
  expect(result.isError).toBeUndefined();
  const preview = result.content[0].text;
  expect(preview).toContain('Se crearán 1');
  expect(preview).toContain('Historia nueva');
  expect(preview).toContain(
    'Fila 1 (HU-9): No se puede actualizar una HU finalizada',
  );
  expect(JSON.parse(String(fetchFn.mock.calls[0][1].body)).stories).toEqual([
    {
      name: 'Historia finalizada',
      storyPoints: 2,
      externalSource: 'jira',
      externalKey: 'ABC-9',
      status: 'completed',
    },
    {
      name: 'Historia nueva',
      storyPoints: 3,
      externalSource: 'jira',
      externalKey: 'ABC-10',
    },
  ]);
  const confirmation = await tools.crear_sprint({
    ...data,
    confirmar: true,
    preview_id: previewId(preview),
  });
  expect(confirmation.isError).toBeUndefined();
  expect(fetchFn).toHaveBeenCalledTimes(2);
});

it('actualizar_historia conserva los datos del responsable y muestra avisos de fechas', async () => {
  const { tools, fetchFn } = setup({
    story: { code: 'HU-7' },
    warnings: [{ row: 1, message: 'Se conserva el responsable actual' }],
  });
  const result = await tools.actualizar_historia({
    codigo: 'HU-7',
    origen: 'jira',
    referencia: 'SGB-123',
    estado: 'Approved',
    responsable_nombre: 'Ana Díaz',
    sin_responsable: true,
    fecha_fin: '2026-12-16',
  });
  expect(result.content[0].text).toContain(
    'Avisos\nFila 1: Se conserva el responsable actual\nFila 1: Se recibió una sola fecha',
  );
  expect(JSON.parse(String(fetchFn.mock.calls[0][1].body))).toEqual({
    externalSource: 'jira',
    externalKey: 'SGB-123',
    status: 'planned',
    withoutAssignee: true,
    assigneeName: 'Ana Díaz',
  });
});

it('no permite confirmar si todas las filas quedaron bloqueadas', async () => {
  const { tools, fetchFn } = setup({
    creates: [],
    blocked: [{ row: 1, code: null, message: 'No encuentro al responsable' }],
    confirmationToken: null,
  });
  expect((await tools.cargar_historias(input)).content[0].text).toContain(
    'No se van a subir',
  );
  expect(
    (await tools.cargar_historias({ ...input, confirmar: true })).content[0]
      .text,
  ).toBe(missing);
  expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('pide una nueva vista previa si el responsable cambió de equipo al confirmar', async () => {
  const { tools, fetchFn } = setup();
  await tools.cargar_historias(input);
  fetchFn.mockResolvedValueOnce(
    Response.json({ code: 'LOAD_PREVIEW_CHANGED' }, { status: 409 }),
  );
  const result = await tools.cargar_historias({ ...input, confirmar: true });
  expect(result).toMatchObject({
    isError: true,
    structuredContent: { code: 'LOAD_PREVIEW_CHANGED' },
    content: [
      {
        text: expect.stringContaining(
          'Repite la vista previa (confirmar=false)',
        ),
      },
    ],
  });
  expect(
    (await tools.cargar_historias({ ...input, confirmar: true })).content[0]
      .text,
  ).toBe(missing);
});

it('pide la plataforma en ambos esquemas cuando hay historias y rechaza origen por HU', () => {
  const id = input.sprint_id;
  const historias = [{ nombre: 'Historia', puntos: 1 }];

  const args = {
    cargar_historias: { equipo_id: id, sprint_id: id, historias },
    crear_sprint: { ...sprintInput, equipo_id: id, proyecto_id: id, historias },
  };
  for (const name of Object.keys(args) as (keyof typeof args)[]) {
    const schema = writeSchemas[name];
    expect(schema.safeParse(args[name]).error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['plataforma'],
        message: expect.stringContaining('Pregunta al usuario la plataforma'),
      }),
    );
    expect(
      schema.safeParse({
        ...args[name],
        plataforma: 'jira',
        historias: [{ ...historias[0], origen: 'jira' }],
      }).error?.issues,
    ).toContainEqual(
      expect.objectContaining({ path: ['historias', 0], keys: ['origen'] }),
    );
  }
});

it('rechaza referencias con plataforma ninguna en ambas herramientas', async () => {
  const { tools, fetchFn } = setup();
  const historias = [{ nombre: 'Historia', puntos: 1, referencia: 'ABC-7' }];
  for (const result of [
    await tools.cargar_historias({ ...input, historias }),
    await tools.crear_sprint({
      ...sprintInput,
      plataforma: 'ninguna',
      historias,
    }),
  ]) {
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      'Fila 1: no se admite referencia con plataforma ninguna',
    );
  }
  expect(fetchFn).not.toHaveBeenCalled();
});

it('avisa en una línea qué HU nuevas sin referencia se duplicarían', async () => {
  const { tools, fetchFn } = setup({
    creates: [{ row: 1 }, { row: 2, externalKey: 'ABC-2' }, { row: 3 }],
    updates: [{ row: 4, changes: {} }],
  });
  const result = await tools.cargar_historias({
    ...input,
    plataforma: 'jira',
    historias: [
      { nombre: 'Primera', puntos: 1 },
      { nombre: 'Segunda', puntos: 1, referencia: 'ABC-2' },
      { nombre: 'Tercera', puntos: 1 },
      { codigo: 'HU-4' },
    ],
  });
  const lines = result.content[0].text.split('\n');
  expect(lines[0]).toBe('Plataforma: jira');
  expect(lines.filter((line) => line.includes('duplicaría'))).toEqual([
    'HU nuevas sin referencia (filas 1, 3): repetir la carga las duplicaría.',
  ]);
  expect(JSON.parse(String(fetchFn.mock.calls[0][1].body)).stories).toEqual([
    { name: 'Primera', storyPoints: 1 },
    {
      name: 'Segunda',
      storyPoints: 1,
      externalSource: 'jira',
      externalKey: 'ABC-2',
    },
    { name: 'Tercera', storyPoints: 1 },
    { code: 'HU-4' },
  ]);
});

it('muestra la pregunta y los cambios pendientes sin permitir confirmar', async () => {
  const { tools, fetchFn } = setup({
    pendingOverwrite: [
      { row: 2, code: 'HU-7', changes: { storyPoints: { from: 3, to: 5 } } },
    ],
    confirmationToken: null,
    expiresAt: null,
  });
  const {
    content: [{ text }],
  } = await tools.cargar_historias(input);
  expect(text).toContain(
    'Esta información ya existe en la plataforma. ¿Quieres sobrescribirla?\nFila 2: HU-7\n  puntos: 3 → 5',
  );
  expect(text).toContain(
    'sobrescribir=true o false según la respuesta del usuario',
  );
  expect(text).not.toContain('Se va a sobrescribir');
  expect(
    (await tools.cargar_historias({ ...input, confirmar: true })).content[0]
      .text,
  ).toBe(missing);
  expect(fetchFn).toHaveBeenCalledTimes(1);
});

it.each([{ sobrescribir: false }, { plataforma: 'jira' as const }])(
  'rechaza confirmar si cambia %j y conserva la vista previa original',
  async (changed) => {
    const { tools, fetchFn } = setup();
    const data = { ...input, sobrescribir: true };
    const pending = {
      errors: [],
      creates: [],
      updates: [],
      pendingOverwrite: [
        { row: 1, code: 'HU-7', changes: { storyPoints: { from: 1, to: 3 } } },
      ],
      confirmationToken: null,
      expiresAt: null,
    };
    fetchFn.mockResolvedValueOnce(Response.json(pending));
    fetchFn.mockResolvedValueOnce(Response.json(pending));
    expect((await tools.cargar_historias(input)).content[0].text).toContain(
      '¿Quieres sobrescribirla?',
    );
    expect((await tools.cargar_historias(data)).content[0].text).toContain(
      'Se espera la confirmación',
    );
    expect(
      (await tools.cargar_historias({ ...data, ...changed, confirmar: true }))
        .content[0].text,
    ).toBe(missing);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(
      (await tools.cargar_historias({ ...data, confirmar: true })).isError,
    ).toBeUndefined();
    expect(JSON.parse(String(fetchFn.mock.calls[3][1].body))).toMatchObject({
      overwrite: true,
      confirmationToken: 'token',
    });
  },
);

it('rechaza confirmar con overwrite true una vista previa sin overwrite', async () => {
  const { tools, fetchFn } = setup();
  await tools.cargar_historias(input);
  expect(
    (
      await tools.cargar_historias({
        ...input,
        sobrescribir: true,
        confirmar: true,
      })
    ).content[0].text,
  ).toBe(missing);
  expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('exige mostrar la pregunta antes de sobrescribir y permite reutilizarla con filas reordenadas', async () => {
  const { tools, fetchFn, api, cache } = setup();
  const team = 'AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA';
  const data = { ...input, equipo_id: team, sobrescribir: true };
  const rows = [
    {
      row: 1,
      code: 'HU-7',
      storyId: 'old',
      changes: { storyPoints: { from: 3, to: 5 } },
    },
    {
      row: 2,
      code: 'HU-8',
      storyId: 'old2',
      changes: { name: { from: 'A', to: 'B' } },
    },
  ];
  const pending = (pendingOverwrite = rows) =>
    Response.json({
      errors: [],
      creates: [],
      updates: [],
      pendingOverwrite,
      confirmationToken: null,
      expiresAt: null,
    });
  fetchFn.mockResolvedValueOnce(pending());
  expect((await tools.cargar_historias(data)).content[0].text).toContain(
    '¿Quieres sobrescribirla?',
  );
  expect(
    (await tools.cargar_historias({ ...data, confirmar: true })).content[0]
      .text,
  ).toBe(missing);
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(fetchFn.mock.calls[0][0]).toContain(
    '/teams/' + team.toLowerCase() + '/',
  );
  expect(JSON.parse(String(fetchFn.mock.calls[0][1].body))).not.toHaveProperty(
    'overwrite',
  );
  for (let i = 0; i < 2; i++) {
    fetchFn.mockResolvedValueOnce(
      pending([
        { ...rows[1], row: 1 },
        { ...rows[0], row: 2 },
      ]),
    );
    expect(
      (await tools.cargar_historias({ ...data, equipo_id: team.toLowerCase() }))
        .content[0].text,
    ).toContain('Se espera la confirmación');
  }
  expect(fetchFn).toHaveBeenCalledTimes(5);
  expect(
    (await tools.cargar_historias({ ...data, confirmar: true })).isError,
  ).toBeUndefined();
  const other = createWriteTools(api, cache, 'b');
  fetchFn.mockResolvedValueOnce(pending());
  expect((await other.cargar_historias(data)).content[0].text).toContain(
    '¿Quieres sobrescribirla?',
  );
  fetchFn.mockResolvedValueOnce(pending());
  expect(
    (
      await tools.cargar_historias({
        ...data,
        sprint_id: '22222222-2222-4222-8222-222222222222',
      })
    ).content[0].text,
  ).toContain('¿Quieres sobrescribirla?');
  fetchFn.mockResolvedValueOnce(
    pending([
      { ...rows[0], changes: { storyPoints: { from: 3, to: 8 } } },
      rows[1],
    ]),
  );
  expect((await tools.cargar_historias(data)).content[0].text).toContain(
    '¿Quieres sobrescribirla?',
  );
  expect(fetchFn).toHaveBeenCalledTimes(9);
});

it('detiene la primera vista previa con errores al solicitar overwrite', async () => {
  const { tools, fetchFn } = setup({
    errors: [{ row: 1, message: 'Error de identidad' }],
  });
  expect(
    (await tools.cargar_historias({ ...input, sobrescribir: true })).content[0]
      .text,
  ).toContain('Error de identidad');
  expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('informa cuando no quedan historias para cargar', async () => {
  const { tools, fetchFn } = setup({
    creates: [],
    updates: [],
    confirmationToken: null,
    expiresAt: null,
  });
  expect(
    (await tools.cargar_historias({ ...input, sobrescribir: false })).content[0]
      .text,
  ).toContain('No hay historias para cargar.');
  expect(
    (
      await tools.cargar_historias({
        ...input,
        sobrescribir: false,
        confirmar: true,
      })
    ).content[0].text,
  ).toBe(missing);
  expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('ignora campos adicionales de nivel superior en ambos esquemas', () => {
  const id = input.sprint_id;
  expect(
    writeSchemas.cargar_historias.parse({
      ...input,
      equipo_id: id,
      extra: true,
    }),
  ).not.toHaveProperty('extra');
  expect(
    writeSchemas.crear_sprint.parse({
      ...sprintInput,
      equipo_id: id,
      proyecto_id: id,
      extra: true,
    }),
  ).not.toHaveProperty('extra');
});

it('vuelve a mostrar la pregunta de sobrescritura después de diez minutos', async () => {
  jest.useFakeTimers();
  try {
    const { tools, fetchFn } = setup({
      pendingOverwrite: [
        { row: 1, code: 'HU-7', changes: { storyPoints: { from: 1, to: 3 } } },
      ],
      confirmationToken: null,
      expiresAt: null,
    });
    expect((await tools.cargar_historias(input)).content[0].text).toContain(
      '¿Quieres sobrescribirla?',
    );
    jest.advanceTimersByTime(600000);
    expect(
      (await tools.cargar_historias({ ...input, sobrescribir: true }))
        .content[0].text,
    ).toContain('¿Quieres sobrescribirla?');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});
