import {
  Controller,
  Get,
  GoneException,
  Post,
  Body,
  UseGuards,
} from '@nestjs/common';
import { RotationService } from './rotation.service';
import { RotatePersonnelDto } from './dto/rotation.dto';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { TeamErrorDto } from '../team-admin/team-admin.dto';
import { AuthGuard } from '../auth/auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';

@ApiTags('Rotacion')
@Controller('rotation')
@UseGuards(AuthGuard, AdminGuard)
@ApiBearerAuth()
export class RotationController {
  constructor(private readonly rotationService: RotationService) {}

  @Get('context')
  @ApiOperation({ summary: 'Obtener contexto para la pantalla de rotación' })
  async context() {
    return this.rotationService.getContext();
  }

  @Post('rotate')
  @ApiOperation({ summary: 'Rotar personal a otro equipo' })
  @ApiResponse({ status: 200, description: 'Rotación exitosa' })
  @ApiResponse({ status: 409, type: TeamErrorDto })
  async rotar(
    @Body() data: RotatePersonnelDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.rotationService.rotatePersonnel(data, user.supabaseUserId);
  }

  @Post('vacation')
  @ApiOperation({ summary: 'Ruta retirada', deprecated: true })
  @ApiResponse({ status: 410 })
  onVacation() {
    throw new GoneException(
      'Registra las vacaciones desde la sección de Coberturas.',
    );
  }

  @Post('reintegrate')
  @ApiOperation({ summary: 'Ruta retirada', deprecated: true })
  @ApiResponse({ status: 410 })
  reintegrate() {
    throw new GoneException(
      'Cierra las vacaciones desde la sección de Coberturas.',
    );
  }
}
