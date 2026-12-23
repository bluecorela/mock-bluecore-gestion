import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { AuthGuard } from './auth.guard';
import { CurrentUser } from './current-user.decorator';
import type { AuthenticatedUser } from './interfaces/auth-user.interface';
import { AdminGuard } from './admin.guard';
import { CreateAuthUserDto } from './dto/create-auth-user.dto';
import { UpdateAuthUserDto } from './dto/update-auth-user.dto';
import { LeadershipOptionsQueryDto } from './dto/leadership-options.dto';
import { LoginDto } from './dto/login.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { Throttle } from '@nestjs/throttler';
import { AnyAuthenticatedRole, PublicRoute } from './access.decorators';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
  ) {}

  @Get('client-config')
  @PublicRoute()
  @ApiOperation({
    summary: 'Obtener configuración pública del cliente Supabase',
  })
  @ApiResponse({
    status: 200,
    description: 'Configuración pública del cliente',
    schema: {
      type: 'object',
      required: ['supabaseUrl', 'anonKey'],
      properties: {
        supabaseUrl: { type: 'string' },
        anonKey: { type: 'string' },
      },
    },
  })
  @ApiResponse({
    status: 503,
    description: 'Configuración de cliente no disponible',
  })
  clientConfig(): { supabaseUrl: string; anonKey: string } {
    const supabaseUrl = this.configService.get<string>('SUPABASE_URL')?.trim();
    const anonKey = this.configService.get<string>('SUPABASE_ANON_KEY')?.trim();
    if (!supabaseUrl || !anonKey) {
      throw new ServiceUnavailableException(
        'Configuración de cliente no disponible',
      );
    }
    return { supabaseUrl, anonKey };
  }

  @Post('login')
  @PublicRoute()
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Obtener token para probar la API desde Swagger (solo desarrollo y pruebas)',
  })
  @ApiResponse({ status: 201, description: 'Token de acceso generado' })
  @ApiResponse({ status: 401, description: 'Credenciales inválidas' })
  @ApiResponse({
    status: 404,
    description: 'Endpoint deshabilitado en producción',
  })
  login(@Body() body: LoginDto) {
    return this.authService.loginForApiDocumentation(body);
  }

  @Get('validate')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Validar access token de Supabase' })
  @ApiResponse({ status: 200, description: 'Token válido' })
  @ApiResponse({ status: 401, description: 'Token inválido o ausente' })
  validate(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Obtener usuario autenticado y perfil de personal' })
  @ApiResponse({ status: 200, description: 'Usuario autenticado' })
  @ApiResponse({ status: 401, description: 'Token inválido o ausente' })
  me(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }

  @Get('bootstrap')
  @AnyAuthenticatedRole()
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Obtener usuario, módulos del sidebar y estado de mantenimiento',
  })
  @ApiResponse({
    status: 200,
    description: 'Contexto inicial de la aplicación',
  })
  bootstrap(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.getBootstrap(user);
  }

  @Get('users')
  @UseGuards(AuthGuard, AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Listar usuarios/personal para administración' })
  @ApiResponse({ status: 200, description: 'Lista de usuarios' })
  @ApiResponse({ status: 401, description: 'Token inválido o ausente' })
  @ApiResponse({ status: 403, description: 'Solo administradores' })
  getUsers() {
    return this.authService.getUsers();
  }

  @Get('users/context')
  @UseGuards(AuthGuard, AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Obtener usuarios y equipos para administración' })
  getUsersContext() {
    return this.authService.getUsersContext();
  }

  @Get('users/:id/leadership-options')
  @UseGuards(AuthGuard, AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Consultar equipos y líderes vigentes para un cambio de rol',
  })
  @ApiResponse({
    status: 200,
    description: 'Cargos vigentes y opciones de designación',
  })
  @ApiResponse({ status: 404, description: 'Usuario no encontrado' })
  getLeadershipOptions(
    @Param('id') id: string,
    @Query() query: LeadershipOptionsQueryDto,
  ) {
    return this.authService.getLeadershipOptions(
      id,
      query.role,
      query.includeTeam,
    );
  }

  @Get('users/:id')
  @UseGuards(AuthGuard, AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Obtener usuario/personal por ID' })
  @ApiResponse({ status: 200, description: 'Usuario encontrado' })
  @ApiResponse({ status: 404, description: 'Usuario no encontrado' })
  async getUser(@Param('id') id: string) {
    const user = await this.authService.getUser(id);

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return user;
  }

  @Post('users')
  @UseGuards(AuthGuard, AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Crear usuario en Supabase Auth y tabla personal' })
  @ApiResponse({ status: 201, description: 'Usuario creado' })
  @ApiResponse({ status: 401, description: 'Token inválido o ausente' })
  @ApiResponse({ status: 403, description: 'Solo administradores' })
  createUser(@Body() body: CreateAuthUserDto) {
    return this.authService.createUser(body);
  }

  @Patch('password/change-completed')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cambiar contraseña inicial y marcar el cambio como completado',
  })
  @ApiResponse({ status: 200, description: 'Cambio marcado como completado' })
  @ApiResponse({ status: 401, description: 'Token inválido o ausente' })
  markPasswordChanged(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ChangePasswordDto,
  ) {
    return this.authService.markPasswordChanged(user, body.newPassword);
  }

  @Patch('users/:id')
  @UseGuards(AuthGuard, AdminGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Editar usuario/personal y su estado' })
  @ApiResponse({ status: 200, description: 'Usuario actualizado' })
  @ApiResponse({ status: 404, description: 'Usuario no encontrado' })
  @ApiResponse({ status: 401, description: 'Token inválido o ausente' })
  @ApiResponse({ status: 403, description: 'Solo administradores' })
  async updateUser(
    @Param('id') id: string,
    @Body() body: UpdateAuthUserDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    const result = await this.authService.updateUser(
      id,
      body,
      currentUser.supabaseUserId,
    );

    if (!result) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return result;
  }
}
