import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../auth/interfaces/auth-user.interface';
import { OrganizationService } from '../../organization/services/organization.service';
import { mapSprintItem } from '../mappers/sprint-item.mapper';
import {
  LoadConfirmationService,
  requireStoryLoadToken,
} from './load-confirmation.service';
import { sprintErrorException } from '../sprint-error-codes';
import { buildStoryLoadPlan } from './story-load.context';
import { UpdateStoryByCodeDto } from './story-load.dto';
import {
  canConfirmStoryLoad,
  normalizeStoryRows,
  publicStoryLoadPlan,
} from './story-load.planner';
import { mapLoadStory, StoryLoadRepository } from './story-load.repository';

@Injectable()
export class StoryUpdateService {
  constructor(
    private readonly repository: StoryLoadRepository,
    private readonly organization: OrganizationService,
    private readonly confirmations: LoadConfirmationService,
  ) {}

  async previewByCode(
    code: string,
    user: AuthenticatedUser,
    dto: UpdateStoryByCodeDto,
  ) {
    const { match, input, plan } = await this.prepare(code, user, dto);
    const issued = canConfirmStoryLoad(plan)
      ? this.confirmations.issue(input)
      : null;
    const {
      updates,
      errors,
      blocked,
      skipped,
      assigneeConfirmations,
      warnings,
    } = publicStoryLoadPlan(plan);
    return {
      story: {
        code: match.code,
        sprintId: match.sprint_id,
        sprintName: match.sprints.name,
        teamId: match.sprints.team_id,
        teamName: match.sprints.teams.name,
      },
      changes: updates[0]?.changes ?? {},
      update: updates[0] ?? null,
      blocked,
      skipped,
      assigneeConfirmations,
      warnings,
      errors,
      confirmationToken: issued?.token ?? null,
      expiresAt: issued?.expiresAt ?? null,
    };
  }

  async applyByCode(
    code: string,
    user: AuthenticatedUser,
    dto: UpdateStoryByCodeDto,
  ) {
    const { match, input, plan } = await this.prepare(code, user, dto);
    const { confirmationId } = this.confirmations.verify(
      requireStoryLoadToken(dto),
      input,
    );
    if (!canConfirmStoryLoad(plan))
      throw sprintErrorException('LOAD_PREVIEW_CHANGED');
    const payload = { ...plan.updates[0].dbRow };
    delete payload.code;
    const result = await this.repository.updateStoryById(
      match.sprints.team_id,
      match.sprint_id,
      match.id,
      payload,
      confirmationId,
      input.employeeId,
    );
    return {
      ...mapSprintItem(result),
      assignedEmployeeName: plan.updates[0].assignee?.name ?? null,
    };
  }

  private async prepare(
    code: string,
    user: AuthenticatedUser,
    dto: UpdateStoryByCodeDto,
  ) {
    if (!user.employeeId)
      throw new ForbiddenException('Tu usuario no tiene un empleado asociado');
    code = code.trim().toUpperCase();
    if (!code || code.length > 60)
      throw new BadRequestException(
        'El código debe tener entre 1 y 60 caracteres',
      );
    // Pick only update fields: neither the path code nor the token are payload changes.
    const [story] = normalizeStoryRows([
      {
        name: dto.name,
        description: dto.description,
        storyPoints: dto.storyPoints,
        estimatedWorkDays: dto.estimatedWorkDays,
        assigneeEmail: dto.assigneeEmail,
        assigneeName: dto.assigneeName,
        withoutAssignee: dto.withoutAssignee,
        externalSource: dto.externalSource,
        externalKey: dto.externalKey,
        status: dto.status,
      },
    ]);
    if (!Object.keys(story).length)
      throw new BadRequestException('No hay cambios para aplicar');
    const teamIds =
      user.role === 'Admin'
        ? null
        : (await this.organization.findLedTeams(user.employeeId)).map(
            ({ id }) => id,
          );
    const matches =
      teamIds?.length === 0
        ? []
        : await this.repository.findOpenStoriesByCode(code, teamIds);
    if (!matches.length)
      throw new NotFoundException(
        `No existe una HU con el código ${code} en un sprint abierto de tus equipos`,
      );
    if (matches.length > 1) {
      const names = matches
        .map(({ sprints }) => sprints.name)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .join(', ');
      throw new ConflictException(
        `El código ${code} aparece en varios sprints (${names}); corrígelo antes de actualizar`,
      );
    }
    const match = matches[0];
    await this.organization.assertTeamLeader(match.sprints.team_id, user, [
      'ARCHITECT',
      'SCRUM_MASTER',
    ]);
    const existing = mapLoadStory(match);
    const plan = await buildStoryLoadPlan(
      this.repository,
      {
        ...existing.sprint,
        startDate: match.sprints.start_date,
        endDate: match.sprints.end_date,
      },
      [{ code, ...story }],
      [existing],
    );
    return {
      match,
      plan,
      input: {
        operation: 'story_update' as const,
        target: code,
        employeeId: user.employeeId,
        content: { story },
        plan,
      },
    };
  }
}
