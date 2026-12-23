import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../auth/interfaces/auth-user.interface';
import { SprintsRepository } from '../repositories/sprints.repository';
import { sprintErrorException } from '../sprint-error-codes';
import {
  LoadConfirmationService,
  requireStoryLoadToken,
} from './load-confirmation.service';
import { buildStoryLoadPlan } from './story-load.context';
import { StoryLoadDto } from './story-load.dto';
import {
  canConfirmStoryLoad,
  normalizeStoryRows,
  plannedRows,
  publicStoryLoadPlan,
  type StoryLoadPlan,
  type StoryLoadPreview,
} from './story-load.planner';
import { StoryLoadRepository } from './story-load.repository';

@Injectable()
export class StoryLoadService {
  constructor(
    private readonly repository: StoryLoadRepository,
    private readonly sprintRepository: SprintsRepository,
    private readonly confirmations: LoadConfirmationService,
  ) {}

  async preview(
    teamId: string,
    sprintId: string,
    user: AuthenticatedUser,
    dto: StoryLoadDto,
  ): Promise<StoryLoadPreview> {
    const { input, plan } = await this.prepare(teamId, sprintId, user, dto);
    return this.previewPlan(plan, input);
  }

  async apply(
    teamId: string,
    sprintId: string,
    user: AuthenticatedUser,
    dto: StoryLoadDto,
  ) {
    const { input, plan } = await this.prepare(teamId, sprintId, user, dto);
    const { confirmationId } = this.confirmations.verify(
      requireStoryLoadToken(dto),
      input,
    );
    if (!canConfirmStoryLoad(plan))
      throw sprintErrorException('LOAD_PREVIEW_CHANGED');
    return this.repository.apply(
      teamId,
      sprintId,
      plannedRows(plan).map(({ dbRow }) => dbRow),
      confirmationId,
      input.employeeId,
    );
  }

  async previewNewSprint(
    teamId: string,
    user: AuthenticatedUser,
    sprint: Record<string, unknown> & { displayNumber: number },
    dto: StoryLoadDto,
  ): Promise<StoryLoadPreview> {
    const { input, plan } = await this.prepareNewSprint(
      teamId,
      user,
      sprint,
      dto,
    );
    return this.previewPlan(plan, {
      ...input,
      displayNumber: sprint.displayNumber,
    });
  }

  async applyNewSprint(
    teamId: string,
    user: AuthenticatedUser,
    sprint: Record<string, unknown> & { displayNumber?: number },
    payload: Record<string, unknown>,
    dto: StoryLoadDto,
  ) {
    const token = requireStoryLoadToken(dto);
    const { input, plan } = await this.prepareNewSprint(
      teamId,
      user,
      sprint,
      dto,
    );
    const { confirmationId, displayNumber } = this.confirmations.verify(
      token,
      input,
      sprint.displayNumber === undefined
        ? (number) => ({
            ...input.content,
            sprint: { ...input.content.sprint, displayNumber: number },
          })
        : undefined,
    );
    if (displayNumber === undefined) {
      throw new BadRequestException(
        'La confirmación no incluye el número; genera la vista previa de nuevo',
      );
    }
    if (!canConfirmStoryLoad(plan))
      throw sprintErrorException('LOAD_PREVIEW_CHANGED');
    return this.sprintRepository.createWithStoryLoad(
      teamId,
      { ...payload, display_number: displayNumber },
      plannedRows(plan).map(({ dbRow }) => dbRow),
      confirmationId,
      input.employeeId,
    );
  }

  private previewPlan(
    plan: StoryLoadPlan,
    input: Parameters<LoadConfirmationService['issue']>[0],
  ) {
    const issued = canConfirmStoryLoad(plan)
      ? this.confirmations.issue(input)
      : null;
    return {
      ...publicStoryLoadPlan(plan),
      confirmationToken: issued?.token ?? null,
      expiresAt: issued?.expiresAt ?? null,
    };
  }

  private async prepare(
    teamId: string,
    sprintId: string,
    user: AuthenticatedUser,
    dto: StoryLoadDto,
  ) {
    if (!user.employeeId)
      throw new ForbiddenException('Tu usuario no tiene un empleado asociado');
    const sprint = await this.sprintRepository.findById(teamId, sprintId);
    if (!sprint) throw sprintErrorException('SPRINT_NOT_FOUND');
    if (sprint.status === 'completed' || sprint.status === 'cancelled')
      throw sprintErrorException('SPRINT_COMPLETED');
    const stories = normalizeStoryRows(dto.stories);
    const plan = await buildStoryLoadPlan(
      this.repository,
      { ...sprint, teamId },
      stories,
      [],
      { overwrite: dto.overwrite },
    );
    return {
      plan,
      input: {
        operation: 'stories_bulk' as const,
        target: sprintId,
        employeeId: user.employeeId,
        content: {
          teamId,
          stories,
          ...(dto.overwrite !== undefined && { overwrite: dto.overwrite }),
        },
        plan,
      },
    };
  }

  private async prepareNewSprint(
    teamId: string,
    user: AuthenticatedUser,
    sprint: Record<string, unknown>,
    dto: StoryLoadDto,
  ) {
    if (!user.employeeId)
      throw new ForbiddenException('Tu usuario no tiene un empleado asociado');
    const stories = normalizeStoryRows(dto.stories);
    const plan = await buildStoryLoadPlan(
      this.repository,
      {
        id: null,
        name: 'Sprint nuevo',
        status: 'planned',
        teamId,
        startDate: String(sprint.startDate).trim(),
        endDate: String(sprint.endDate).trim(),
      },
      stories,
    );
    const { architectId, scrumMasterId, ...configuration } = sprint;
    const normalizedSprint = Object.fromEntries(
      Object.entries(configuration)
        .map(([key, value]) => [
          key,
          typeof value === 'string' ? value.trim() : value,
        ])
        .filter(
          ([, value]) => value !== '' && value !== null && value !== undefined,
        ),
    );
    return {
      plan,
      input: {
        operation: 'sprint_create' as const,
        target: teamId,
        employeeId: user.employeeId,
        content: { sprint: normalizedSprint, stories },
        plan: {
          stories: plan,
          architectId,
          scrumMasterId: scrumMasterId ?? null,
        },
      },
    };
  }
}
