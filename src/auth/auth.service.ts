import {
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { inspect } from 'node:util';
import type { User } from '@supabase/supabase-js';
import { SupabaseClient } from '../supabase/supabase.client';
import { SupabaseDataService } from '../supabase/supabase-data.service';
import { AuthenticatedUser } from './interfaces/auth-user.interface';
import { CreateAuthUserDto } from './dto/create-auth-user.dto';
import { UpdateAuthUserDto } from './dto/update-auth-user.dto';
import { LoginDto } from './dto/login.dto';
import { ROLES_REQUIRING_TEAM } from './auth.constants';
import { isLeadershipRole, type LeadershipRole } from './leadership.types';
import type { Personnel } from '../supabase/interfaces/supabase-interface';

type PersonnelAuthMetadata = Pick<Personnel, 'name' | 'role' | 'teamId'> & {
  status: NonNullable<Personnel['status']>;
};

// Solo lee el claim; no verifica la firma ni la vigencia del JWT.
export function readOAuthClientId(token: string): string | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  const claims = JSON.parse(
    Buffer.from(payload, 'base64url').toString('utf8'),
  ) as { client_id?: unknown };
  return typeof claims.client_id === 'string' ? claims.client_id : null;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly supabaseClient: SupabaseClient,
    private readonly supabaseDataService: SupabaseDataService,
  ) {}

  extractBearerToken(authorization?: string): string {
    if (!authorization) {
      throw new UnauthorizedException('Authorization header es obligatorio');
    }

    const [scheme, token] = authorization.split(' ');

    if (scheme !== 'Bearer' || !token) {
      throw new UnauthorizedException(
        'Authorization header debe usar Bearer token',
      );
    }

    return token;
  }

  async loginForApiDocumentation(input: LoginDto) {
    if (process.env.NODE_ENV === 'production') {
      throw new NotFoundException('Endpoint no disponible');
    }

    const { data, error } = await this.supabaseClient
      .getPublicClient()
      .auth.signInWithPassword({
        email: input.email,
        password: input.password,
      });
    if (error || !data.session?.access_token) {
      throw new UnauthorizedException('Correo o contraseña inválidos');
    }

    const user = await this.validateAccessToken(data.session.access_token);
    return {
      accessToken: data.session.access_token,
      tokenType: data.session.token_type || 'bearer',
      expiresAt: data.session.expires_at ?? null,
      user,
    };
  }

  async validateAuthorizationHeader(
    authorization?: string,
    options?: { allowOAuthClient?: boolean },
  ): Promise<AuthenticatedUser> {
    const token = this.extractBearerToken(authorization);
    const user = await this.validateAccessToken(token);
    if (user.oauthClientId !== null && !options?.allowOAuthClient) {
      throw new UnauthorizedException('Este acceso de IA solo sirve en /mcp');
    }
    return user;
  }

  async validateAccessToken(token: string): Promise<AuthenticatedUser> {
    const { data, error } = await this.supabaseClient
      .getClient()
      .auth.getUser(token);

    if (error || !data.user?.email) {
      throw new UnauthorizedException('Token de Supabase inválido o expirado');
    }

    // Supabase ya validó el JWT; aquí solo se lee su payload.
    let oauthClientId: string | null;
    try {
      oauthClientId = readOAuthClientId(token);
    } catch {
      throw new UnauthorizedException('Token de Supabase inválido o expirado');
    }

    let personnel = await this.supabaseDataService.getPersonnelByAuthUserId(
      data.user.id,
    );
    if (!personnel) {
      if (!data.user.email_confirmed_at) {
        throw new UnauthorizedException('Correo no confirmado');
      }
      personnel = await this.supabaseDataService.getPersonnelByEmail(
        data.user.email,
      );
      if (personnel) {
        const linked = await this.supabaseDataService.linkPersonnelToAuthUser(
          personnel.id,
          data.user.id,
        );
        if (!linked)
          throw new UnauthorizedException('Perfil ya asociado a otra cuenta');
      }
    }

    if (!personnel) {
      throw new UnauthorizedException(
        'El usuario no tiene un perfil de personal asociado',
      );
    }

    if (personnel?.status === 'inactivo') {
      throw new UnauthorizedException('Usuario inactivo');
    }

    return {
      supabaseUserId: data.user.id,
      oauthClientId,
      email: data.user.email,
      personnelId: personnel?.id ?? null,
      employeeId: personnel?.employeeId ?? null,
      name: personnel?.name ?? null,
      role: personnel?.role ?? null,
      teamId: personnel?.teamId ?? null,
      teamIds:
        personnel?.teamIds ?? (personnel?.teamId ? [personnel.teamId] : []),
      mustChangePassword: data.user.user_metadata?.mustChangePassword === true,
    };
  }

  async getUsers() {
    return this.supabaseDataService.getPersonnel();
  }

  async getUsersContext() {
    const [users, teams] = await Promise.all([
      this.supabaseDataService.getPersonnel(),
      this.supabaseDataService.getTeams(),
    ]);
    return { users, teams };
  }

  async getBootstrap(user: AuthenticatedUser) {
    const [sidebarModules, maintenance, ledTeams] = await Promise.all([
      user.role
        ? this.supabaseDataService.getModulesByRole(user.role)
        : Promise.resolve([]),
      this.supabaseDataService.getMaintenanceStatus(),
      this.supabaseDataService.findLedTeams(user.employeeId),
    ]);
    return {
      user,
      sidebarModules,
      ledTeams,
      maintenance: { active: maintenance?.active ?? false },
    };
  }

  async getUser(personnelId: string) {
    return this.supabaseDataService.getPersonnelById(personnelId);
  }

  async getLeadershipOptions(
    personnelId: string,
    role: LeadershipRole | null,
    includeTeam?: string,
  ) {
    const options = await this.supabaseDataService.findLeadershipOptions(
      personnelId,
      role,
      includeTeam,
    );
    if (!options) throw new NotFoundException('Usuario no encontrado');
    return options;
  }

  async createUser(data: CreateAuthUserDto & { createdBy?: string }) {
    const existingPersonnel =
      await this.supabaseDataService.getPersonnelByEmail(data.email);

    if (existingPersonnel) {
      throw new BadRequestException(
        'Ya existe un usuario/personal con ese correo',
      );
    }

    const { data: authData, error } = await this.supabaseClient
      .getClient()
      .auth.admin.createUser({
        email: data.email,
        password: data.password,
        email_confirm: data.emailConfirm ?? true,
        user_metadata: {
          name: data.name,
          role: data.role,
          teamId: data.teamId ?? null,
          status: 'activo',
          mustChangePassword: true,
        },
      });

    if (error || !authData.user) {
      throw new BadRequestException(
        error?.message ?? 'No se pudo crear el usuario en Supabase Auth',
      );
    }

    let personnel: { id: string };
    try {
      personnel = await this.supabaseDataService.createPersonnel({
        name: data.name,
        role: data.role,
        email: data.email,
        teamId: data.teamId,
        status: 'activo',
        authUserId: authData.user.id,
        createdBy: data.createdBy,
      });
    } catch (error) {
      const { error: rollbackError } = await this.supabaseClient
        .getClient()
        .auth.admin.deleteUser(authData.user.id);
      if (error instanceof HttpException) {
        if (rollbackError) {
          console.error(
            'No se pudo revertir el usuario de Auth',
            rollbackError.message,
          );
        }
        throw error;
      }
      const detail = rollbackError
        ? ` No se pudo revertir el usuario de Auth: ${rollbackError.message}`
        : '';
      throw new BadRequestException(
        `No se pudo crear el perfil de personal.${detail}`,
      );
    }

    const emailResult =
      data.sendPasswordEmail === false
        ? { sent: false, warning: 'Envío de correo omitido.' }
        : await this.sendUserAccessEmail({
            to: data.email,
            name: data.name,
            password: data.password,
          });

    return {
      ok: true,
      authUserId: authData.user.id,
      personnelId: personnel.id,
      email: authData.user.email,
      emailSent: emailResult.sent,
      warning: emailResult.warning,
    };
  }

  async updateUser(
    personnelId: string,
    data: UpdateAuthUserDto,
    updatedBy?: string,
  ) {
    const currentPersonnel =
      await this.supabaseDataService.getPersonnelById(personnelId);

    if (!currentPersonnel) {
      return null;
    }

    const roleChanges =
      data.role != null && data.role !== currentPersonnel.role;
    if (
      data.designate !== undefined &&
      (!roleChanges || !isLeadershipRole(data.role))
    ) {
      throw new BadRequestException(
        'La designación requiere un cambio de rol a Arquitecto o Scrum Master',
      );
    }
    if (!roleChanges) this.validateTeamAssignment(data, currentPersonnel);

    const personnelData = {
      name: data.name,
      role: roleChanges ? data.role : undefined,
      email: data.email,
      teamId: data.teamId,
      status: data.status,
      createdBy: updatedBy,
    };
    const {
      personnel: updatedPersonnel,
      designation,
      compensation,
      authProfile,
    } = await this.supabaseDataService.changePersonnelRole(
      personnelId,
      personnelData,
      data.designate,
    );
    const previousEmail = compensation.restoreProfile.email;
    const metadata = {
      name: authProfile.name,
      status: authProfile.status,
      role:
        personnelData.role ?? updatedPersonnel?.role ?? currentPersonnel.role,
      teamId: updatedPersonnel
        ? updatedPersonnel.teamId
        : (data.teamId ?? currentPersonnel.teamId),
    };

    try {
      const authUser = await this.findLinkedAuthUser(
        personnelId,
        previousEmail === undefined ? authProfile.email : previousEmail,
      );

      if (authUser) {
        const result = await this.updateExistingAuthUser(
          authUser,
          data,
          authProfile.email,
          metadata,
          updatedPersonnel,
        );
        return { ...result, designation };
      }

      if (data.password) {
        const result = await this.createAuthAccess(
          personnelId,
          authProfile.email,
          data,
          data.password,
          metadata,
          updatedPersonnel,
        );
        return { ...result, designation };
      }

      return {
        ok: true,
        user: updatedPersonnel,
        emailSent: false,
        designation,
        warning: undefined,
      };
    } catch (error) {
      let warning: string | undefined;
      try {
        await this.supabaseDataService.restorePersonnelProfile(
          compensation,
          !designation,
        );
        if (designation) {
          warning =
            'Rol y designación guardados. Se conservaron los datos de acceso anteriores. Vuelve a editar solo los datos de acceso.';
        }
      } catch (restoreError) {
        const response =
          restoreError instanceof HttpException
            ? restoreError.getResponse()
            : null;
        if (
          response &&
          typeof response === 'object' &&
          'code' in response &&
          (response.code === 'PERSON_IS_LEADER' ||
            response.code === 'ROLE_CHANGED' ||
            response.code === 'TEAM_REQUIRED')
        ) {
          try {
            await this.supabaseDataService.restorePersonnelProfile(
              compensation,
              false,
            );
          } catch (profileRestoreError) {
            console.error(
              'No se pudo revertir los datos de acceso',
              profileRestoreError,
            );
          }
        }
        warning = designation
          ? 'Rol y designación guardados; no se pudo actualizar el acceso, revísalo'
          : roleChanges
            ? 'Rol guardado; no se pudo actualizar el acceso, revísalo'
            : 'Perfil guardado; no se pudo actualizar el acceso, revísalo';
      }
      if (!warning && error instanceof BadRequestException) throw error;
      const message =
        error &&
        typeof error === 'object' &&
        'message' in error &&
        typeof error.message === 'string'
          ? error.message
          : this.getErrorMessage(error);
      throw new BadRequestException({
        statusCode: 400,
        ok: false,
        message,
        designation,
        warning,
      });
    }
  }

  private validateTeamAssignment(
    data: UpdateAuthUserDto,
    currentPersonnel: Personnel,
  ): void {
    const role = data.role ?? currentPersonnel.role;
    const teamId =
      data.teamId === undefined ? currentPersonnel.teamId : data.teamId;

    if (
      role &&
      ROLES_REQUIRING_TEAM.some((requiredRole) => requiredRole === role) &&
      !teamId
    ) {
      throw new BadRequestException(`El rol ${role} requiere equipo`);
    }
  }

  private async findLinkedAuthUser(
    personnelId: string,
    currentEmail: string | null,
  ): Promise<User | null> {
    const authUserId =
      await this.supabaseDataService.getPersonnelAuthUserId(personnelId);

    if (authUserId) {
      const authUser = await this.findAuthUserById(authUserId);
      if (!authUser)
        throw new BadRequestException('Usuario de Supabase Auth no encontrado');
      return authUser;
    }
    if (currentEmail) return this.findAuthUserByEmail(currentEmail);
    return null;
  }

  private async updateExistingAuthUser(
    authUser: User,
    data: UpdateAuthUserDto,
    email: string | null,
    metadata: PersonnelAuthMetadata,
    updatedPersonnel: Personnel | null,
  ) {
    const authUpdate: {
      email?: string;
      password?: string;
      email_confirm?: boolean;
      user_metadata: Record<string, unknown>;
      ban_duration?: string;
    } = {
      user_metadata: {
        ...(authUser.user_metadata ?? {}),
        ...metadata,
        mustChangePassword: data.password
          ? true
          : authUser.user_metadata?.mustChangePassword === true,
      },
    };

    if (data.email && email) authUpdate.email = email;
    if (data.password) authUpdate.password = data.password;
    if (data.email && data.emailConfirm !== false)
      authUpdate.email_confirm = true;
    if (data.status)
      authUpdate.ban_duration =
        metadata.status === 'inactivo' ? '876000h' : 'none';

    const { error } = await this.supabaseClient
      .getClient()
      .auth.admin.updateUserById(authUser.id, authUpdate);
    if (error) throw new BadRequestException(error.message);

    const emailResult =
      data.password && data.sendPasswordEmail !== false
        ? await this.sendUserAccessEmail({
            to: email ?? authUser.email ?? '',
            name: metadata.name,
            password: data.password,
          })
        : null;

    return {
      ok: true,
      user: updatedPersonnel,
      emailSent: emailResult?.sent ?? false,
      warning: emailResult?.warning,
    };
  }

  private async createAuthAccess(
    personnelId: string,
    email: string | null,
    data: UpdateAuthUserDto,
    password: string,
    metadata: PersonnelAuthMetadata,
    updatedPersonnel: Personnel | null,
  ) {
    if (!email) {
      throw new BadRequestException(
        'El usuario necesita correo para crear acceso en Supabase Auth',
      );
    }

    const { data: createdAuthData, error } = await this.supabaseClient
      .getClient()
      .auth.admin.createUser({
        email,
        password,
        email_confirm: data.emailConfirm ?? true,
        ...(metadata.status === 'inactivo' ? { ban_duration: '876000h' } : {}),
        user_metadata: {
          ...metadata,
          personnelId,
          mustChangePassword: true,
        },
      });
    if (error || !createdAuthData.user)
      throw new BadRequestException(
        error?.message ?? 'No se pudo crear acceso en Auth',
      );

    try {
      const linked = await this.supabaseDataService.linkPersonnelToAuthUser(
        personnelId,
        createdAuthData.user.id,
      );
      if (!linked)
        throw new BadRequestException('Perfil ya asociado a otra cuenta');
    } catch (error) {
      const { error: deleteError } = await this.supabaseClient
        .getClient()
        .auth.admin.deleteUser(createdAuthData.user.id);
      if (deleteError) {
        console.error(
          'No se pudo eliminar el usuario Auth sin perfil',
          deleteError,
        );
      }
      throw error;
    }

    const emailResult =
      data.sendPasswordEmail === false
        ? { sent: false, warning: 'Envío de correo omitido.' }
        : await this.sendUserAccessEmail({
            to: email,
            name: metadata.name,
            password,
          });

    return {
      ok: true,
      user: updatedPersonnel,
      emailSent: emailResult.sent,
      warning: emailResult.warning,
    };
  }

  async markPasswordChanged(user: AuthenticatedUser, newPassword: string) {
    const authUser = await this.findAuthUserById(user.supabaseUserId);

    if (!authUser) {
      throw new BadRequestException('Usuario de Supabase Auth no encontrado');
    }

    const { error } = await this.supabaseClient
      .getClient()
      .auth.admin.updateUserById(authUser.id, {
        password: newPassword,
        user_metadata: {
          ...(authUser.user_metadata ?? {}),
          mustChangePassword: false,
        },
      });

    if (error) {
      throw new BadRequestException(error.message);
    }

    return { ok: true };
  }

  private async sendUserAccessEmail(data: {
    to: string;
    name?: string | null;
    password: string;
  }) {
    if (process.env.AUTH_EMAIL_PROVIDER === 'supabase') {
      const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:4200';
      try {
        const { error } = await this.supabaseClient
          .getPublicClient()
          .auth.resetPasswordForEmail(data.to, {
            redirectTo: `${frontendUrl}/change-password`,
          });

        if (error) {
          console.error(
            'Supabase resetPasswordForEmail error:',
            inspect(error, { depth: 5 }),
          );

          return {
            sent: false,
            warning: `Usuario creado, pero Supabase no pudo enviar el email: ${this.getErrorMessage(error)}`,
          };
        }

        return { sent: true };
      } catch (error) {
        console.error(
          'Supabase resetPasswordForEmail exception:',
          inspect(error, { depth: 5 }),
        );

        return {
          sent: false,
          warning: `Usuario creado, pero Supabase no pudo enviar el email: ${this.getErrorMessage(error)}`,
        };
      }
    }

    return {
      sent: false,
      warning:
        'AUTH_EMAIL_PROVIDER debe ser supabase para enviar correos desde Supabase Auth.',
    };
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message) {
      return error.message;
    }

    if (typeof error === 'object' && error !== null) {
      const details = [
        this.readErrorProperty(error, 'name'),
        this.readErrorProperty(error, 'message'),
        this.readErrorProperty(error, 'status'),
        this.readErrorProperty(error, 'code'),
        this.readErrorProperty(error, 'hint'),
        this.readErrorProperty(error, 'cause'),
      ].filter(Boolean);

      if (details.length) {
        return details.join(', ');
      }

      const entries = Object.entries(error)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => `${key}: ${String(value)}`);

      if (entries.length) {
        return entries.join(', ');
      }
    }

    return String(error);
  }

  private readErrorProperty(error: object, key: string): string | null {
    const value = (error as Record<string, unknown>)[key];

    if (value === undefined || value === null || value === '') {
      return null;
    }

    if (value instanceof Error) {
      return `${key}: ${value.message}`;
    }

    if (typeof value === 'object') {
      return `${key}: ${inspect(value, { depth: 2 })}`;
    }

    return `${key}: ${String(value)}`;
  }

  private async findAuthUserByEmail(email: string): Promise<User | null> {
    let page = 1;
    const perPage = 100;

    while (page <= 10) {
      const { data, error } = await this.supabaseClient
        .getClient()
        .auth.admin.listUsers({ page, perPage });

      if (error) {
        throw new BadRequestException(error.message);
      }

      const user = data.users.find((item) => item.email === email);

      if (user) {
        return user;
      }

      if (data.users.length < perPage) {
        return null;
      }

      page += 1;
    }

    return null;
  }

  private async findAuthUserById(authUserId: string): Promise<User | null> {
    const { data, error } = await this.supabaseClient
      .getClient()
      .auth.admin.getUserById(authUserId);
    if (error) {
      if (error.status === 404) return null;
      throw new BadRequestException(error.message);
    }
    return data.user ?? null;
  }
}
