import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  NotFoundException,
  BadRequestException,
  ConflictException,
  HttpCode,
  HttpStatus,
  Query,
  UseGuards,
} from '@nestjs/common';
import { TeamsService } from './teams.service';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CreateTeamDto, TeamSummaryDto } from './dto/create-team.dto';
import { AuthGuard } from '../auth/auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { SaveSprintEvaluationDto } from './dto/save-sprint-evaluation.dto';

@ApiTags('Equipos')
@Controller('teams')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class TeamsController {
  constructor(private readonly teamsService: TeamsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthGuard, AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Crear un equipo con su proyecto principal' })
  @ApiResponse({ status: 201, type: TeamSummaryDto })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  @ApiResponse({
    status: 409,
    description:
      'Nombre duplicado o reservado, cliente inactivo o código en conflicto',
  })
  async create(@Body() createTeamDto: CreateTeamDto) {
    try {
      return await this.teamsService.create(createTeamDto);
    } catch (error: unknown) {
      if (typeof error === 'object' && error !== null && 'code' in error) {
        if (error.code === '23505') {
          throw new ConflictException('Ya existe un registro con ese código');
        }
        if ('message' in error && typeof error.message === 'string') {
          if (error.code === 'PT409')
            throw new ConflictException(error.message);
          if (error.code === 'PT400')
            throw new BadRequestException(error.message);
        }
      }
      throw error;
    }
  }

  @Get()
  @ApiOperation({ summary: 'Obtener todos los equipos' })
  @ApiResponse({ status: 200, description: 'Listado de equipos' })
  @ApiResponse({ status: 404, description: 'No existen equipos' })
  async findAll(
    @Query('onlyWithEvaluations') onlyWithEvaluations: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const data = await this.teamsService.findAllForUser(
      user,
      onlyWithEvaluations === 'true',
    );

    if (!data || data.length === 0) {
      throw new NotFoundException('No existen equipos');
    }

    return data;
  }

  @Get('home-context')
  @ApiOperation({
    summary: 'Obtener usuario, equipos disponibles y dashboard inicial',
  })
  async getHomeContext(@CurrentUser() user: AuthenticatedUser) {
    return this.teamsService.getHomeContext(user);
  }

  @Get('overview')
  @ApiOperation({ summary: 'Obtener equipos y sus integrantes' })
  async getOverview(@CurrentUser() user: AuthenticatedUser) {
    return this.teamsService.getOverview(user);
  }

  @Get(':teamId/home-dashboard')
  @ApiOperation({
    summary:
      'Obtener dashboard consolidado operativo y de rendimiento del Home',
  })
  async getHomeDashboard(
    @Param('teamId') teamId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.teamsService.assertTeamAccess(teamId, user);
    const data = await this.teamsService.getHomeDashboard(teamId, user);
    if (!data) throw new NotFoundException('Equipo no encontrado');
    return data;
  }

  @Get(':teamId/sprint-board-context')
  @ApiOperation({
    summary:
      'Obtener equipo, integrantes, rotaciones, sprints y estado de evaluación',
  })
  @ApiResponse({
    status: 200,
    description: 'Contexto consolidado del cuadro de sprints',
  })
  @ApiResponse({ status: 404, description: 'Equipo no encontrado' })
  async getSprintBoardContext(
    @Param('teamId') teamId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.teamsService.assertTeamAccess(teamId, user);
    const context = await this.teamsService.getSprintBoardContext(teamId, user);
    if (!context) throw new NotFoundException('No existe el equipo');
    return context;
  }

  @Get(':teamId/sprints')
  @ApiParam({
    name: 'equipoId',
    type: String,
    example: 'sgb-evolucion',
    description: 'ID del equipo',
  })
  @ApiOperation({ summary: 'Obtener sprints por equipo' })
  @ApiResponse({ status: 200, description: 'Listado de sprints del equipo' })
  @ApiResponse({ status: 400, description: 'equipoId inválido' })
  @ApiResponse({
    status: 404,
    description: 'No existen sprints para este equipo',
  })
  async getSprintsByTeam(
    @Param('teamId') teamId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.teamsService.assertTeamAccess(teamId, user);
    if (!teamId) {
      throw new BadRequestException('equipoId es obligatorio');
    }

    const sprints = await this.teamsService.getSprintsByTeam(teamId);
    return sprints;
  }

  @Get(':teamId/sprints/:sprintId/members')
  @ApiOperation({ summary: 'Obtener integrantes del equipo por sprint' })
  async getMembers(
    @Param('teamId') teamId: string,
    @Param('sprintId') sprintId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.teamsService.assertTeamAccess(teamId, user, {
      leader: ['ARCHITECT', 'SCRUM_MASTER'],
    });
    return this.teamsService.getMembersBySprint(teamId, sprintId);
  }

  @Get(':teamId/sprints/:sprintId/metrics')
  @ApiOperation({ summary: 'Obtener métricas del equipo por sprint' })
  @ApiParam({ name: 'equipoId', type: String })
  @ApiParam({ name: 'sprintId', type: String })
  @ApiResponse({ status: 200 })
  async getMetricas(
    @Param('teamId') teamId: string,
    @Param('sprintId') sprintId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.teamsService.assertTeamAccess(teamId, user, {
      leader: ['ARCHITECT', 'SCRUM_MASTER'],
    });
    if (!teamId || !sprintId) {
      throw new BadRequestException('equipoId y sprintId son obligatorios');
    }

    const metrics = await this.teamsService.getMetricas(teamId, sprintId);

    if (!metrics || metrics.summary.length === 0) {
      throw new NotFoundException('No existen métricas para este sprint');
    }

    return metrics;
  }

  @Get(':teamId/evaluation-status')
  @ApiOperation({
    summary: 'Obtener estado actual de evaluación para el equipo',
  })
  async getEvaluationStatus(
    @Param('teamId') teamId: string,
    @Query('sprintId') sprintId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.teamsService.assertTeamAccess(teamId, user);
    return this.teamsService.getSprintEvaluationStatus(teamId, sprintId);
  }

  @Post('sprint-evaluation')
  @ApiOperation({ summary: 'Guardar evaluación de sprint para un integrante' })
  @ApiResponse({
    status: 201,
    description: 'Evaluación de sprint guardada exitosamente',
  })
  async saveSprintEvaluation(
    @Body() body: SaveSprintEvaluationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.teamsService.assertTeamAccess(body.teamId, user, {
      leader: ['ARCHITECT'],
      requireActive: true,
    });
    return this.teamsService.saveEvaluation({
      ...body,
      evaluatorEmail: user.email,
    });
  }
}
