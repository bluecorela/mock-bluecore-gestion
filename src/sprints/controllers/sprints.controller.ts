import {
  Body,
  Delete,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../../auth/auth.guard';
import { CurrentUser } from '../../auth/current-user.decorator';
import type { AuthenticatedUser } from '../../auth/interfaces/auth-user.interface';
import { Roles } from '../../auth/roles.decorator';
import { RolesGuard } from '../../auth/roles.guard';
import { canReadCoverageWarnings } from '../../coverages/coverage-reads';
import { OrganizationService } from '../../organization/services/organization.service';
import {
  CreateSprintDto,
  PreviewSprintDto,
  UpdateSprintDto,
} from '../dto/sprint.dto';
import {
  SprintInitialContextQueryDto,
  SprintListQueryDto,
} from '../dto/sprint-query.dto';
import { SprintsService } from '../services/sprints.service';

const sprintRoles = ['Admin', 'Scrum Master', 'Arquitecto'];

@ApiTags('Sprints')
@ApiBearerAuth()
@UseGuards(AuthGuard, RolesGuard)
@Roles(...sprintRoles)
@Controller('v2/teams/:teamId/sprints')
export class SprintsController {
  constructor(
    private readonly service: SprintsService,
    private readonly organizationService: OrganizationService,
  ) {}

  @Get()
  @Roles()
  @ApiOperation({ summary: 'List a team’s sprints' })
  @ApiQuery({ name: 'status', required: false, example: 'in_progress' })
  async findByTeam(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Query() query: SprintListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (!user.role || !sprintRoles.includes(user.role))
      await this.organizationService.assertTeamLeader(teamId, user, [
        'ARCHITECT',
      ]);
    await this.organizationService.assertTeamAccess(teamId, user);
    return this.service.findByTeam(teamId, query.status);
  }

  @Get('initial-context')
  @ApiOperation({
    summary: 'Get all data required to initialize the sprint screen',
  })
  @ApiQuery({
    name: 'today',
    required: false,
    description:
      'Reference date used to select the current sprint (YYYY-MM-DD)',
    example: '2026-09-09',
  })
  async initialContext(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Query() query: SprintInitialContextQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.initialContext(teamId, user, query.today);
  }

  @Post('preview')
  @HttpCode(200)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Vista previa de un sprint con historias' })
  async preview(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Body() input: PreviewSprintDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.organizationService.assertTeamLeader(teamId, user, [
      'ARCHITECT',
    ]);
    return this.service.preview(teamId, input, user);
  }

  @Get(':sprintId/dashboard')
  @ApiOperation({ summary: 'Get the operational dashboard for a sprint' })
  @ApiParam({ name: 'sprintId', format: 'uuid' })
  async dashboard(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Param('sprintId', new ParseUUIDPipe()) sprintId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const { leaders } = await this.organizationService.assertTeamAccess(
      teamId,
      user,
    );
    return this.service.dashboard(teamId, sprintId, {
      includeCoverageDetails: canReadCoverageWarnings(user, leaders),
    });
  }

  @Get(':sprintId/closure-summary')
  @ApiOperation({
    summary:
      'List open sprint records that must be planned for the next sprint',
  })
  async closureSummary(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Param('sprintId', new ParseUUIDPipe()) sprintId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.organizationService.assertTeamAccess(teamId, user);
    return this.service.closureSummary(teamId, sprintId);
  }

  @Post()
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Configure a planned sprint' })
  async create(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Body() input: CreateSprintDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.organizationService.assertTeamLeader(teamId, user, [
      'ARCHITECT',
    ]);
    return this.service.create(teamId, input, user);
  }

  @Delete(':sprintId')
  @HttpCode(204)
  @Roles('Admin', 'Arquitecto')
  @ApiOperation({
    summary: 'Eliminar un sprint planificado sin historias ni dependencias',
  })
  async remove(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Param('sprintId', new ParseUUIDPipe()) sprintId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.organizationService.assertTeamLeader(teamId, user, [
      'ARCHITECT',
    ]);
    await this.service.remove(teamId, sprintId);
  }

  @Patch(':sprintId')
  @UseGuards(RolesGuard)
  @Roles('Admin', 'Scrum Master', 'Arquitecto')
  @ApiOperation({
    summary: 'Actualiza la configuración o el número del sprint',
  })
  async update(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Param('sprintId', new ParseUUIDPipe()) sprintId: string,
    @Body() input: UpdateSprintDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.organizationService.assertTeamLeader(teamId, user, [
      'ARCHITECT',
      'SCRUM_MASTER',
    ]);
    return this.service.update(teamId, sprintId, input, user);
  }

  @Post(':sprintId/start')
  @UseGuards(RolesGuard)
  @Roles('Admin', 'Arquitecto')
  @ApiOperation({ summary: 'Start a configured sprint' })
  async start(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Param('sprintId', new ParseUUIDPipe()) sprintId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.organizationService.assertTeamLeader(teamId, user, [
      'ARCHITECT',
    ]);
    return this.service.start(teamId, sprintId);
  }

  @Post(':sprintId/complete')
  @UseGuards(RolesGuard)
  @Roles('Admin', 'Arquitecto')
  @ApiOperation({ summary: 'Complete an active sprint' })
  async complete(
    @Param('teamId', new ParseUUIDPipe()) teamId: string,
    @Param('sprintId', new ParseUUIDPipe()) sprintId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.organizationService.assertTeamLeader(teamId, user, [
      'ARCHITECT',
    ]);
    return this.service.complete(teamId, sprintId);
  }
}
