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
  return {
    fetchFn,
    api,
    tools: createWriteTools(api, new PreviewCache(), 'a'),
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
  expect(fetchFn.mock.calls[0][0]).toBe('http://x/api/v2/teams/t/sprints/preview');
});

it('confirma cada vista previa de alta con la N y el token que mostró', async () => {
  const { tools, fetchFn } = setup();
  const data = { ...sprintInput, historias: input.historias };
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

  const confirmFirst = { ...data, confirmar: true, preview_id: previewId(first) };
  expect((await tools.crear_sprint(confirmFirst)).isError).toBeUndefined();
  expect((await tools.crear_sprint(confirmFirst)).isError).toBe(true);
  expect((await tools.crear_sprint({
    ...data,
    confirmar: true,
    preview_id: previewId(second),
  })).isError).toBeUndefined();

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

  expect((await a.crear_sprint({ ...confirm, preview_id: undefined })).isError).toBe(true);
  expect((await b.crear_sprint(confirm)).isError).toBe(true);
  expect((await a.crear_sprint({ ...confirm, equipo_id: 'otro' })).isError).toBe(true);
  expect((await a.crear_sprint({ ...confirm, objetivo: 'Cambio' })).isError).toBe(true);
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect((await a.crear_sprint(confirm)).isError).toBeUndefined();
});

it('no permite confirmar un alta vacía sin número en la vista previa', async () => {
  const { tools } = setup({ confirmationToken: null });
  const preview = (await tools.crear_sprint(sprintInput)).content[0].text;
  expect(preview).toContain('la vista previa no incluye el número de sprint');
  expect(preview).not.toContain('preview_id');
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
