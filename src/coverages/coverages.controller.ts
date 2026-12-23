import {
  Body,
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
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AdminGuard } from '../auth/admin.guard';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { TeamErrorDto } from '../team-admin/team-admin.dto';
import {
  AbsenceListItemDto,
  AbsenceResponseDto,
  CoverageDatesDto,
  CoverageListDto,
  CoverageOptionsDto,
  CoverageOptionsQuery,
  CoverageResponseDto,
  CoverageTeamQuery,
  EndAbsenceDto,
  EndCoverageDto,
  PlanCoverageDto,
  RegisterAbsenceDto,
} from './coverages.dto';
import { CoveragesService } from './coverages.service';

@ApiTags('Coberturas')
@ApiBearerAuth()
@ApiResponse({
  status: 403,
  description: 'Sin permiso para el equipo o la operación',
})
@ApiResponse({ status: 409, type: TeamErrorDto })
@UseGuards(AuthGuard)
@Controller('v2/coverages')
export class CoveragesController {
  constructor(private readonly service: CoveragesService) {}

  @Get()
  @ApiOperation({ summary: 'Listar coberturas y avisos de HU abiertas' })
  @ApiOkResponse({ type: CoverageListDto })
  list(
    @Query() query: CoverageTeamQuery,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.list(query.teamId, user);
  }

  @Get('options')
  @ApiOperation({
    summary: 'Consultar disponibilidad del Pool y vacaciones abiertas',
    description: 'Disponible para Admin y líderes designados del equipo.',
  })
  @ApiOkResponse({ type: CoverageOptionsDto })
  options(
    @Query() query: CoverageOptionsQuery,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.options(query, user);
  }

  @Post()
  @ApiOperation({ summary: 'Planificar un lote de coberturas' })
  @ApiCreatedResponse({ type: [CoverageResponseDto] })
  plan(@Body() input: PlanCoverageDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.plan(input, user);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Cambiar las fechas de una cobertura' })
  @ApiOkResponse({ type: CoverageResponseDto })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CoverageDatesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateCoverage(id, input, user);
  }

  @Post(':id/end')
  @HttpCode(200)
  @ApiOperation({ summary: 'Terminar o cancelar una cobertura' })
  @ApiOkResponse({ type: CoverageResponseDto })
  end(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: EndCoverageDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.endCoverage(id, input.lastDay, user);
  }
}

@ApiTags('Ausencias')
@ApiBearerAuth()
@ApiResponse({ status: 403, description: 'Solo administradores' })
@ApiResponse({ status: 409, type: TeamErrorDto })
@UseGuards(AuthGuard, AdminGuard)
@Controller('v2/absences')
export class AbsencesController {
  constructor(private readonly service: CoveragesService) {}

  @Get()
  @ApiOperation({ summary: 'Listar vacaciones registradas' })
  @ApiOkResponse({ type: [AbsenceListItemDto] })
  list() {
    return this.service.listAbsences();
  }

  @Post()
  @ApiOperation({ summary: 'Registrar vacaciones con reemplazos opcionales' })
  @ApiCreatedResponse({ type: AbsenceResponseDto })
  register(
    @Body() input: RegisterAbsenceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.registerAbsence(input, user);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Cambiar las fechas de unas vacaciones' })
  @ApiOkResponse({ type: AbsenceResponseDto })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: CoverageDatesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateAbsence(id, input, user);
  }

  @Post(':id/end')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Reintegrar o cancelar vacaciones y elegir si se mantienen las coberturas',
  })
  @ApiOkResponse({ type: AbsenceResponseDto })
  end(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: EndAbsenceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.endAbsence(id, input, user);
  }
}
