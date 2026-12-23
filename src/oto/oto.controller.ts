import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  BadRequestException,
  UseGuards,
} from '@nestjs/common';
import { OtoService } from './oto.service';
import { CreateOtoEvaluationDto } from './dto/create-oto-evaluation.dto';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { SupabaseDataService } from '../supabase/supabase-data.service';

@ApiTags('One to One')
@Controller('oto')
@UseGuards(AuthGuard)
@ApiBearerAuth()
export class OtoController {
  constructor(
    private readonly otoService: OtoService,
    private readonly dataService: SupabaseDataService,
  ) {}

  @Get('config')
  @ApiOperation({
    summary: 'Obtener configuración de secciones y preguntas de One to One',
  })
  @ApiResponse({ status: 200, description: 'Configuración obtenida con éxito' })
  async getConfig() {
    return this.otoService.getConfig();
  }

  @Get('admin-overview')
  @UseGuards(AuthGuard, AdminGuard)
  @ApiOperation({
    summary:
      'Obtener equipos e historial One to One para revisión administrativa',
  })
  getAdminOverview(@CurrentUser() user: AuthenticatedUser) {
    return this.otoService.getAdminOverview(user);
  }

  @Get('context/:teamId')
  @ApiOperation({
    summary: 'Obtener contexto consolidado para evaluación One to One',
  })
  async getContext(
    @Param('teamId') teamId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (!teamId) throw new BadRequestException('El equipoId es obligatorio');
    await this.dataService.assertLegacyTeamAccess(teamId, user, {
      leader: ['ARCHITECT'],
    });
    return this.otoService.getContext(teamId, user);
  }

  @Post('seed')
  @UseGuards(AuthGuard, AdminGuard)
  @ApiOperation({
    summary:
      'Importar configuración inicial de One to One a Supabase (ejecutar una sola vez)',
  })
  @ApiResponse({ status: 201, description: 'Semilla ejecutada con éxito' })
  async seedConfig() {
    return this.otoService.seedConfig();
  }

  @Post()
  @ApiOperation({ summary: 'Guardar una evaluación One to One' })
  @ApiResponse({ status: 201, description: 'Evaluación guardada' })
  @ApiResponse({
    status: 409,
    description: 'El tipo de sesión cambió o el número ya está en uso',
  })
  async save(
    @Body() data: CreateOtoEvaluationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.dataService.assertLegacyTeamAccess(data.teamId, user, {
      leader: ['ARCHITECT'],
      requireActive: true,
    });
    return this.otoService.save(data, user);
  }

  @Get('history/:teamId')
  @ApiOperation({
    summary: 'Obtener historial de evaluaciones One to One por equipo',
  })
  async getHistory(
    @Param('teamId') teamId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (!teamId) throw new BadRequestException('El equipoId es obligatorio');
    await this.dataService.assertLegacyTeamAccess(teamId, user, {
      leader: ['ARCHITECT'],
    });
    return this.otoService.getHistory(teamId, user);
  }
}
