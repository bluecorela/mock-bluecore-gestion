import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { OrganizationService } from '../organization/services/organization.service';
import {
  CoverageEvaluationQueryDto,
  CreateCoverageEvaluationDto,
} from './dto/performance-evaluation.dto';
import { PerformanceService } from './performance.service';

@ApiTags('Desempeño de reemplazos')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('v2/coverage-evaluations')
export class CoverageEvaluationsController {
  constructor(
    private readonly organization: OrganizationService,
    private readonly performance: PerformanceService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Consultar el contexto de Desempeño de reemplazos' })
  @ApiResponse({
    status: 200,
    description: 'Contexto del ciclo de referencia del equipo destino',
  })
  @ApiResponse({ status: 403, description: 'Sin acceso al equipo destino' })
  @ApiResponse({
    status: 409,
    description: 'Equipo inactivo',
  })
  async getContext(
    @Query() { teamId }: CoverageEvaluationQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.organization.assertTeamLeader(teamId, user, ['ARCHITECT']);
    return this.performance.getCoverageEvaluationContext(teamId, user);
  }

  @Post()
  @ApiOperation({ summary: 'Registrar Desempeño opcional para un reemplazo' })
  @ApiResponse({
    status: 201,
    description: 'Evaluación guardada en el equipo destino',
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos o falta cycleId' })
  @ApiResponse({
    status: 403,
    description: 'Sin acceso al equipo destino o a la cobertura',
  })
  @ApiResponse({
    status: 409,
    description: 'Ciclo no disponible o evaluación duplicada',
  })
  async save(
    @Query() { teamId }: CoverageEvaluationQueryDto,
    @Body() data: CreateCoverageEvaluationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.organization.assertTeamLeader(teamId, user, ['ARCHITECT']);
    return this.performance.saveCoverageEvaluation(teamId, data, user);
  }
}
