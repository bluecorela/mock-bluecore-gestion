import { partialVacationMessage } from '../../coverages/coverage-reads';
import { sprintErrorException } from '../sprint-error-codes';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CreateSprintBugDto,
  CreateSprintInitiativeDto,
  CreateSprintRiskDto,
  CreateSprintUserStoryDto,
  UpdateSprintBugDto,
  UpdateSprintInitiativeDto,
  UpdateSprintRiskDto,
  UpdateSprintUserStoryDto,
} from '../dto/sprint-items.dto';
import { SprintItemsRepository } from '../repositories/sprint-items.repository';
import { SprintsRepository } from '../repositories/sprints.repository';
import { initiativeReferenceDate } from '../mappers/initiative-status.mapper';

const tables = {
  initiatives: 'sprint_initiatives',
  stories: 'sprint_user_stories',
  bugs: 'sprint_bugs',
  risks: 'sprint_risks',
} as const;
type ItemKind = keyof typeof tables;

@Injectable()
export class SprintItemsService {
  constructor(
    private readonly repository: SprintItemsRepository,
    private readonly sprintRepository: SprintsRepository,
  ) {}

  async findAll(teamId: string, sprintId: string, kind: ItemKind) {
    const sprint = await this.requireSprint(teamId, sprintId);
    if (kind === 'initiatives') {
      return this.repository.findAll(
        tables.initiatives,
        sprintId,
        initiativeReferenceDate(sprint),
      );
    }
    return this.repository.findAll(tables[kind], sprintId);
  }

  async create(
    teamId: string,
    sprintId: string,
    kind: ItemKind,
    input:
      | CreateSprintInitiativeDto
      | CreateSprintUserStoryDto
      | CreateSprintBugDto
      | CreateSprintRiskDto,
  ) {
    const sprint = await this.requireWritableSprint(teamId, sprintId);
    if (
      (kind === 'bugs' || kind === 'risks') &&
      sprint.status !== 'in_progress'
    ) {
      throw new BadRequestException(
        'Los bugs, devoluciones, riesgos y bloqueos solo se pueden crear en un sprint en progreso',
      );
    }
    const payload = this.toDatabase(
      kind,
      input as unknown as Record<string, unknown>,
    );
    if (kind === 'initiatives') {
      return this.repository.createInitiative(teamId, sprintId, payload);
    }
    if (kind === 'stories')
      payload.code = await this.repository.nextCode(tables.stories, 'HU');
    if (kind === 'bugs') {
      const type = String(payload.type ?? 'bug');
      payload.code = await this.repository.nextCode(
        tables.bugs,
        type === 'return' ? 'RET' : 'BUG',
      );
    }
    if (kind === 'risks')
      payload.code = await this.repository.nextCode(tables.risks, 'RISK');
    if (
      (payload.status === 'resolved' || payload.status === 'closed') &&
      !payload.resolved_at
    )
      payload.resolved_at = new Date().toISOString();
    if (
      kind === 'stories' &&
      payload.status === 'completed' &&
      !payload.completed_at
    )
      payload.completed_at = new Date().toISOString();
    const warnings =
      kind === 'stories'
        ? await this.assignmentWarnings(sprint, payload.assigned_employee_id)
        : [];
    const row = await this.repository.create(tables[kind], {
      sprint_id: sprintId,
      ...payload,
    });
    return kind === 'stories' ? { ...row, warnings } : row;
  }

  async update(
    teamId: string,
    sprintId: string,
    itemId: string,
    kind: ItemKind,
    input:
      | UpdateSprintInitiativeDto
      | UpdateSprintUserStoryDto
      | UpdateSprintBugDto
      | UpdateSprintRiskDto,
  ) {
    const sprint = await this.requireWritableSprint(teamId, sprintId);
    let currentAssignee: unknown;
    if (kind === 'stories') {
      const currentItems = await this.repository.findAll(
        tables.stories,
        sprintId,
      );
      const current = currentItems.find((item) => item.id === itemId);
      currentAssignee = current?.assignedEmployeeId;
      const code = (input as UpdateSprintUserStoryDto).code;
      if (current && code !== undefined) {
        if (
          code.trim().toUpperCase() !==
          (current.code ?? '').trim().toUpperCase()
        ) {
          throw new BadRequestException(
            'El código de una HU no se puede cambiar',
          );
        }
        input = { ...input };
        delete (input as UpdateSprintUserStoryDto).code;
      }
      if (current?.status === 'completed') {
        throw new BadRequestException(
          'No se puede actualizar una HU finalizada',
        );
      }
      if (sprint.status === 'planned' && input.status !== undefined) {
        if (current && input.status !== current.status) {
          throw new BadRequestException(
            'No se puede cambiar el estado de una HU en un sprint planificado',
          );
        }
      }
    }
    const payload = this.toDatabase(
      kind,
      input as unknown as Record<string, unknown>,
    );
    if (kind === 'initiatives') {
      const row = await this.repository.updateInitiative(
        teamId,
        sprintId,
        itemId,
        payload,
      );
      if (!row)
        throw new NotFoundException('Registro del sprint no encontrado');
      return row;
    }
    if (
      (payload.status === 'resolved' || payload.status === 'closed') &&
      !payload.resolved_at
    )
      payload.resolved_at = new Date().toISOString();
    if (
      (kind === 'bugs' &&
        ['open', 'in_progress'].includes(String(payload.status))) ||
      (kind === 'risks' &&
        ['open', 'at_risk', 'monitoring'].includes(String(payload.status)))
    )
      payload.resolved_at = null;
    if (
      kind === 'stories' &&
      payload.status === 'completed' &&
      !payload.completed_at
    )
      payload.completed_at = new Date().toISOString();
    const assignee = Object.hasOwn(payload, 'assigned_employee_id')
      ? payload.assigned_employee_id
      : currentAssignee;
    const warnings =
      kind === 'stories' ? await this.assignmentWarnings(sprint, assignee) : [];
    const row = await this.repository.update(
      tables[kind],
      sprintId,
      itemId,
      payload,
    );
    if (!row) throw new NotFoundException('Registro del sprint no encontrado');
    return kind === 'stories' ? { ...row, warnings } : row;
  }

  async remove(
    teamId: string,
    sprintId: string,
    itemId: string,
    kind: ItemKind,
  ) {
    if (kind === 'initiatives') {
      const masterCancelled = await this.repository.deleteInitiative(
        teamId,
        sprintId,
        itemId,
      );
      return { masterCancelled };
    }
    await this.requireWritableSprint(teamId, sprintId);
    if (!(await this.repository.remove(tables[kind], sprintId, itemId)))
      throw new NotFoundException('Registro del sprint no encontrado');
  }

  async moveStory(
    teamId: string,
    sourceSprintId: string,
    storyId: string,
    targetSprintId: string,
  ) {
    const source = await this.requireSprint(teamId, sourceSprintId);
    const target = await this.requireSprint(teamId, targetSprintId);
    if (source.id === target.id)
      throw sprintErrorException(
        'SAME_SOURCE_TARGET',
        'La historia ya pertenece a este sprint',
      );
    const story = await this.repository.moveStory(
      teamId,
      sourceSprintId,
      storyId,
      targetSprintId,
    );
    if (!story) throw sprintErrorException('STORY_NOT_FOUND');
    return story;
  }

  private async assignmentWarnings(
    sprint: Awaited<ReturnType<SprintItemsService['requireSprint']>>,
    assignee: unknown,
  ) {
    if (typeof assignee !== 'string' || !assignee) return [];
    const person = await this.repository.findStoryAssignee(
      sprint.teamId,
      sprint.startDate,
      sprint.endDate,
      assignee,
    );
    return person?.onVacation?.kind === 'parcial'
      ? [
          {
            code: 'ASSIGNEE_PARTIAL_VACATION',
            message: partialVacationMessage(person.name),
          },
        ]
      : [];
  }

  private async requireSprint(teamId: string, sprintId: string) {
    const sprint = await this.sprintRepository.findById(teamId, sprintId);
    if (!sprint) throw sprintErrorException('SPRINT_NOT_FOUND');
    return sprint;
  }

  private async requireWritableSprint(teamId: string, sprintId: string) {
    const sprint = await this.requireSprint(teamId, sprintId);
    if (sprint.status === 'completed' || sprint.status === 'cancelled')
      throw sprintErrorException('SPRINT_COMPLETED');
    return sprint;
  }

  private toDatabase(kind: ItemKind, input: Record<string, unknown>) {
    const fields: Record<ItemKind, Record<string, string>> = {
      initiatives: {
        startDate: 'start_date',
        plannedEndDate: 'planned_end_date',
        actualEndDate: 'actual_end_date',
        progressPercentage: 'progress_percentage',
        ownerId: 'owner_id',
      },
      stories: {
        storyPoints: 'story_points',
        estimatedWorkDays: 'estimated_work_days',
        assignedEmployeeId: 'assigned_employee_id',
      },
      bugs: {
        responsibleEmployeeId: 'responsible_employee_id',
        storyId: 'story_id',
        detectedAt: 'detected_at',
      },
      risks: {
        responsibleEmployeeId: 'responsible_employee_id',
        responsibleName: 'responsible_name',
        mitigationPlan: 'mitigation_plan',
        dueDate: 'due_date',
      },
    };
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input))
      if (value !== undefined) result[fields[kind][key] ?? key] = value;
    return result;
  }
}
