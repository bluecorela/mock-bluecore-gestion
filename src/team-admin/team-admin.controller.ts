import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AdminGuard } from '../auth/admin.guard';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import {
  AdminTeamDto,
  AdminTeamSummaryDto,
  RemoveMemberResultDto,
  RenameTeamDto,
  SetTeamStatusResultDto,
  TeamErrorDto,
  TeamStatusDto,
} from './team-admin.dto';
import { TeamAdminErrorFilter } from './team-admin-error.filter';
import { TeamAdminService } from './team-admin.service';

import { TeamPlanService } from './team-plan.service';
import {
  TeamApplyDto,
  TeamApplyResultDto,
  TeamPreviewDto,
  TeamPreviewResultDto,
} from './team-plan.dto';

const uuid = new ParseUUIDPipe({
  exceptionFactory: () =>
    new BadRequestException('El identificador debe ser un UUID válido'),
});

@ApiTags('Administración de equipos')
@ApiBearerAuth()
@ApiBadRequestResponse({ type: TeamErrorDto, description: 'Datos inválidos' })
@ApiForbiddenResponse({
  type: TeamErrorDto,
  description: 'Se requiere el rol Admin',
})
@Controller('v2/admin/teams')
@UseGuards(AuthGuard, AdminGuard)
@UseFilters(TeamAdminErrorFilter)
export class TeamAdminController {
  constructor(
    private readonly teams: TeamAdminService,
    private readonly plans: TeamPlanService,
  ) {}

  @Post('preview')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Preparar la creación o edición de un equipo desde MCP',
  })
  @ApiOkResponse({ type: TeamPreviewResultDto })
  preview(
    @Body() body: TeamPreviewDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.plans.preview(body, user);
  }

  @Post('apply')
  @HttpCode(200)
  @ApiOperation({ summary: 'Aplicar una vista previa confirmada de MCP' })
  @ApiOkResponse({ type: TeamApplyResultDto })
  @ApiConflictResponse({ type: TeamErrorDto })
  apply(@Body() body: TeamApplyDto, @CurrentUser() user: AuthenticatedUser) {
    return this.plans.apply(body, user);
  }

  @Get()
  @ApiOperation({ summary: 'Listar equipos e integrantes por estado' })
  @ApiOkResponse({ type: [AdminTeamDto] })
  list(@Query() query: TeamStatusDto) {
    return this.teams.list(query.status);
  }

  @Patch(':teamId')
  @ApiOperation({ summary: 'Cambiar el nombre del equipo' })
  @ApiOkResponse({ type: AdminTeamSummaryDto })
  @ApiConflictResponse({ type: TeamErrorDto })
  @ApiNotFoundResponse({ type: TeamErrorDto })
  rename(@Param('teamId', uuid) teamId: string, @Body() body: RenameTeamDto) {
    return this.teams.rename(teamId, body.name);
  }

  @Put(':teamId/status')
  @ApiOperation({ summary: 'Desactivar o reactivar un equipo' })
  @ApiOkResponse({ type: SetTeamStatusResultDto })
  @ApiConflictResponse({ type: TeamErrorDto })
  @ApiNotFoundResponse({ type: TeamErrorDto })
  setStatus(
    @Param('teamId', uuid) teamId: string,
    @Body() body: TeamStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.teams.setStatus(teamId, body.status, user.supabaseUserId);
  }

  @Delete(':teamId/members/:employeeId')
  @ApiOperation({ summary: 'Quitar un integrante del equipo' })
  @ApiOkResponse({ type: RemoveMemberResultDto })
  @ApiConflictResponse({ type: TeamErrorDto })
  @ApiNotFoundResponse({ type: TeamErrorDto })
  removeMember(
    @Param('teamId', uuid) teamId: string,
    @Param('employeeId', uuid) employeeId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.teams.removeMember(teamId, employeeId, user.supabaseUserId);
  }
}
