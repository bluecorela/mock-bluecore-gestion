import {
  normalizeStoryRows,
  planStoryLoad,
  StoryLoadContext,
} from './story-load.planner';
const row = { name: 'Historia', storyPoints: 3 };
const story = {
  id: 's',
  code: 'HU-7',
  status: 'in_progress',
  name: 'Antes',
  storyPoints: 3,
  description: null,
  estimatedWorkDays: null,
  assignedEmployeeId: 'e',
  externalSource: null,
  externalKey: null,
  sprint: { id: 'sprint', name: 'Sprint-1', status: 'planned', teamId: 'team' },
};
const context = (): StoryLoadContext => ({
  sprint: story.sprint,
  stories: [{ ...story }],
  team: [{ id: 'e', email: 'a@b.com', name: 'Ana Pérez' }],
});
describe('story load planner', () => {
  it('normalizes strings, discards empty/null values and preserves order', () => {
    expect(
      normalizeStoryRows([
        {
          ...row,
          code: ' hu-7 ',
          name: ' Historia ',
          assigneeEmail: ' A@B.COM ',
          description: '',
          status: null,
        } as unknown as typeof row,
      ]),
    ).toEqual([{ ...row, code: 'HU-7', assigneeEmail: 'a@b.com' }]);
  });
  it('creates without code or status and leaves placeholders alone', () => {
    const plan = planStoryLoad([row], context());
    expect(plan.creates).toMatchObject([
      {
        row: 1,
        code: null,
        name: row.name,
        dbRow: { name: row.name, story_points: 3, expected_id: null },
      },
    ]);
    expect(plan.updates).toEqual([]);
  });
  it('mixes creates, updates and skipped rows; only changed present fields are listed, comparing employee IDs', () => {
    const ctx = context();
    ctx.stories.push({
      ...story,
      id: 'other',
      code: 'OTHER',
      sprint: { ...story.sprint, id: 's4', name: 'Sprint-4' },
    });
    const plan = planStoryLoad(
      [
        row,
        { ...row, code: 'HU-7', assigneeEmail: 'a@b.com' },
        { ...row, code: 'OTHER' },
      ],
      ctx,
    );
    expect(plan.creates).toHaveLength(1);
    expect(plan.updates[0].changes).toEqual({
      name: { from: 'Antes', to: 'Historia' },
    });
    expect(plan.updates[0].dbRow).toEqual({
      code: 'HU-7',
      name: 'Historia',
      story_points: 3,
      assigned_employee_id: 'e',
      expected_id: 's',
    });
    expect(plan.errors).toEqual([]);
    expect(plan.skipped).toMatchObject([
      {
        row: 3,
        code: 'OTHER',
        reason: 'other_sprint',
        message: 'OTHER pertenece al Sprint-4',
      },
    ]);
  });
  it.each([
    [2, 'filas 1 y 2'],
    [3, 'filas 1, 2 y 3'],
  ])('marks all %i duplicate rows', (count, positions) => {
    const plan = planStoryLoad(
      Array.from({ length: count }, () => ({ ...row, code: 'HU-7' })),
      context(),
    );
    expect(plan.updates).toEqual([]);
    expect(plan.errors.map((e) => e.message)).toEqual(
      Array(count).fill(
        `El código HU-7 está repetido en la carga (${positions})`,
      ),
    );
  });
  it.each([
    [
      { status: 'blocked' },
      'En un sprint planificado las HU solo pueden estar Planificadas',
    ],
  ])('reports invalid row %j', (extra, message) => {
    expect(
      planStoryLoad([{ ...row, ...extra } as typeof row], context()).errors[0]
        .message,
    ).toBe(message);
  });
  it('updates a destination story even if its legacy code also exists elsewhere', () => {
    const ctx = context();
    ctx.stories.push({
      ...story,
      id: 'other',
      sprint: { ...story.sprint, id: 's4', name: 'Sprint-4' },
    });
    const plan = planStoryLoad([{ ...row, code: 'HU-7' }], ctx);
    expect(plan.errors).toEqual([]);
    expect(plan.updates).toHaveLength(1);
  });
  it('hides names of other teams', () => {
    const ctx = context();
    ctx.stories.push({
      ...story,
      code: 'HU-9',
      sprint: {
        ...story.sprint,
        id: 'secret',
        name: 'Secret',
        teamId: 'other',
      },
    });
    expect(
      planStoryLoad([{ ...row, code: 'HU-9' }], ctx).errors[0],
    ).toMatchObject({
      message: 'HU-9 pertenece a otro equipo',
      sprintName: 'Sprint-1',
      storyId: null,
    });
  });
  it.each(['completed', 'cancelled'])(
    'skips finalized %s stories',
    (status) => {
      const ctx = context();
      ctx.stories[0].status = status;
      expect(
        planStoryLoad([{ ...row, code: 'HU-7' }], ctx).skipped[0].message,
      ).toBe('No se puede actualizar una HU finalizada');
    },
  );

  it('rejects unknown portal codes even with a reference', () => {
    const plan = planStoryLoad(
      [{ ...row, code: 'MISS', externalSource: 'jira', externalKey: 'J-1' }],
      context(),
    );
    expect(plan.errors[0].message).toBe(
      'El código MISS no existe; envíalo como referencia externa',
    );
    expect(plan.creates).toEqual([]);
  });
  it('skips a completed reference from another sprint when creating a sprint', () => {
    const ctx = context();
    ctx.sprint = { ...ctx.sprint, id: null, name: 'Sprint-2' };
    ctx.stories[0] = {
      ...story,
      status: 'completed',
      externalSource: 'jira',
      externalKey: 'ABC-9',
    };
    const plan = planStoryLoad(
      [
        { externalSource: 'jira', externalKey: 'ABC-9', status: 'completed' },
        { ...row, externalSource: 'jira', externalKey: 'ABC-10' },
      ],
      ctx,
    );
    expect(plan.errors).toEqual([]);
    expect(plan.updates).toEqual([]);
    expect(plan.skipped).toMatchObject([
      { row: 1, code: 'HU-7', reason: 'finalized', status: 'completed' },
    ]);
    expect(plan.creates).toMatchObject([{ row: 2, externalKey: 'ABC-10' }]);
  });
  it('links legacy Jira, preserves omitted values and shows existing vs proposed data', () => {
    const ctx = context();
    ctx.stories[0] = { ...story, code: 'BELCMW-167', description: 'Guardar' };
    const plan = planStoryLoad(
      [
        {
          externalSource: 'jira',
          externalKey: ' belcmw-167 ',
          estimatedWorkDays: 0,
        },
      ],
      ctx,
    );
    expect(plan.updates[0]).toMatchObject({
      storyId: 's',
      code: 'BELCMW-167',
      name: 'Antes',
      description: 'Guardar',
      storyPoints: 3,
      estimatedWorkDays: 0,
      status: 'in_progress',
      assignee: { id: 'e' },
      externalSource: 'jira',
      externalKey: 'BELCMW-167',
      current: {
        externalSource: null,
        externalKey: null,
        estimatedWorkDays: null,
      },
      changes: {
        externalSource: { from: null, to: 'jira' },
        externalKey: { from: null, to: 'BELCMW-167' },
        estimatedWorkDays: { from: null, to: 0 },
      },
      dbRow: {
        external_source: 'jira',
        external_key: 'BELCMW-167',
        estimated_work_days: 0,
        expected_id: 's',
      },
    });
    expect(plan.warnings).toEqual([
      {
        row: 1,
        message:
          'Ya existe una historia con la referencia BELCMW-167 (BELCMW-167). Se va a sobrescribir',
      },
    ]);
  });
  it('scopes references by team and origin and never links an Azure key as a legacy code', () => {
    const ctx = context();
    ctx.stories.push(
      {
        ...story,
        id: 'foreign',
        code: 'HU-20',
        externalSource: 'azure',
        externalKey: 'HU-7',
        sprint: {
          ...story.sprint,
          id: 'foreign-sprint',
          teamId: 'foreign-team',
        },
      },
      {
        ...story,
        id: 'jira',
        code: 'HU-21',
        externalSource: 'jira',
        externalKey: 'HU-7',
      },
    );
    const plan = planStoryLoad(
      [
        { ...row, externalSource: 'azure', externalKey: 'HU-7' },
        { ...row, externalSource: 'jira', externalKey: 'HU-7' },
      ],
      ctx,
    );
    expect(plan.errors).toEqual([]);
    expect(plan.creates[0]).toMatchObject({
      code: null,
      storyId: null,
      externalSource: 'azure',
    });
    expect(plan.updates[0]).toMatchObject({
      code: 'HU-21',
      storyId: 'jira',
      externalSource: 'jira',
    });
  });
  it.each([
    [{ externalSource: 'jira' }, 'La referencia requiere origen'],
    [{ externalKey: 'J-1' }, 'La referencia requiere origen'],
    [
      { code: 'HU-8', externalSource: 'jira', externalKey: 'J-1' },
      'identifican historias distintas',
    ],
    [
      { code: 'HU-7', externalSource: 'azure', externalKey: 'HT-13' },
      'ya tiene otra referencia externa',
    ],
  ])('reports malformed references and conflicts %j', (input, message) => {
    const ctx = context();
    ctx.stories = [
      { ...story, externalSource: 'jira', externalKey: 'J-1' },
      { ...story, id: 'second', code: 'HU-8' },
    ];
    expect(
      planStoryLoad([{ ...row, ...input } as typeof row], ctx).errors[0]
        .message,
    ).toContain(message);
  });
  it('detects duplicate references and duplicate targets across code and reference', () => {
    const ctx = context();
    ctx.stories[0] = { ...story, externalSource: 'jira', externalKey: 'J-1' };
    const plan = planStoryLoad(
      [
        { code: 'HU-7' },
        { externalSource: 'jira', externalKey: 'J-1' },
        { ...row, externalSource: 'azure', externalKey: 'HT-13' },
        { ...row, externalSource: 'azure', externalKey: ' ht-13 ' },
      ],
      ctx,
    );
    expect(
      plan.errors.map(({ row: position, message }) => [position, message]),
    ).toEqual([
      [1, 'La HU HU-7 está repetida en la carga (filas 1 y 2)'],
      [2, 'La HU HU-7 está repetida en la carga (filas 1 y 2)'],
      [3, 'La referencia HT-13 está repetida en la carga (filas 3 y 4)'],
      [4, 'La referencia HT-13 está repetida en la carga (filas 3 y 4)'],
    ]);
  });
  it('preserves a current assignee on override and sends no auxiliary fields', () => {
    const input = {
      assigneeEmail: 'x@y.com',
      assigneeName: 'Otra Persona',
      withoutAssignee: true as const,
    };
    const plan = planStoryLoad(
      [
        { ...row, ...input },
        { code: 'HU-7', ...input },
      ],
      context(),
    );
    expect(plan.creates[0].assignee).toBeNull();
    expect(plan.updates[0].assignee).toMatchObject({ id: 'e' });
    expect(plan.updates[0].dbRow).toEqual({ code: 'HU-7', expected_id: 's' });
    expect(plan.warnings.map(({ message }) => message)).toEqual([
      expect.stringContaining('Otra Persona · x@y.com'),
      expect.stringContaining('Otra Persona · x@y.com'),
    ]);
  });
});
