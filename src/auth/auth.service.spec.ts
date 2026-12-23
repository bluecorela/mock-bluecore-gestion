import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { SupabaseClient } from '../supabase/supabase.client';
import { SupabaseDataService } from '../supabase/supabase-data.service';
import type {
  Personnel,
  SidebarModule,
} from '../supabase/interfaces/supabase-interface';

describe('AuthService', () => {
  const authUser = {
    id: 'auth-user-id',
    email: 'ana@bluecorela.com',
    email_confirmed_at: '2026-09-18T00:00:00Z',
    user_metadata: { mustChangePassword: true },
  };
  const personnel = {
    id: 'px4vN55npYtPR3YnEERp',
    employeeId: '11111111-1111-4111-8111-111111111111',
    name: 'Ana Pérez',
    email: authUser.email,
    role: 'Arquitecto',
    teamId: null,
    status: 'activo',
    onVacation: false,
    replacementStartSprintId: null,
  } satisfies Personnel;
  const version = '2026-12-16T12:00:00.123456+00:00';
  const profileWithoutChanges = {
    authProfile: {
      email: personnel.email,
      name: personnel.name,
      status: personnel.status,
    },
    compensation: { employeeId: personnel.id, version, restoreProfile: {} },
  };
  const authApi = {
    getUser: jest.fn(),
    signInWithPassword: jest.fn(),
    admin: {
      getUserById: jest.fn(),
      listUsers: jest.fn(),
      updateUserById: jest.fn(),
      createUser: jest.fn(),
      deleteUser: jest.fn(),
    },
  };
  const supabaseClient = {
    getClient: jest.fn(() => ({ auth: authApi })),
    getPublicClient: jest.fn(() => ({ auth: authApi })),
  } as unknown as SupabaseClient;
  const dataService = {
    getPersonnelByAuthUserId: jest.fn(),
    getPersonnelByEmail: jest.fn(),
    linkPersonnelToAuthUser: jest.fn(),
    getModulesByRole: jest.fn(),
    getMaintenanceStatus: jest.fn(),
    getPersonnelById: jest.fn(),
    restorePersonnelProfile: jest.fn(),
    changePersonnelRole: jest.fn(),
    findLeadershipOptions: jest.fn(),
    getPersonnelAuthUserId: jest.fn(),
  } as unknown as SupabaseDataService;
  const service = new AuthService(supabaseClient, dataService);

  beforeEach(() => {
    jest.clearAllMocks();
    authApi.getUser.mockResolvedValue({
      data: { user: authUser },
      error: null,
    });
  });

  describe('tokens de clientes OAuth', () => {
    function token(payload: Record<string, unknown>) {
      return `cabecera.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.firma`;
    }

    beforeEach(() => {
      jest
        .spyOn(dataService, 'getPersonnelByAuthUserId')
        .mockResolvedValue(personnel);
    });

    it('rechaza el token de IA por defecto', async () => {
      const jwt = token({ client_id: 'abc' });
      await expect(
        service.validateAuthorizationHeader(`Bearer ${jwt}`),
      ).rejects.toThrow(
        new UnauthorizedException('Este acceso de IA solo sirve en /mcp'),
      );
      expect(authApi.getUser).toHaveBeenCalledWith(jwt);
    });

    it('acepta el token de IA con permiso explícito', async () => {
      await expect(
        service.validateAuthorizationHeader(
          `Bearer ${token({ client_id: 'abc' })}`,
          {
            allowOAuthClient: true,
          },
        ),
      ).resolves.toMatchObject({ oauthClientId: 'abc' });
    });

    it('rechaza un payload no JSON incluso si Supabase acepta el token', async () => {
      await expect(
        service.validateAccessToken('cabecera.bm8tZXMtanNvbg.firma'),
      ).rejects.toThrow(
        new UnauthorizedException('Token de Supabase inválido o expirado'),
      );
      expect(dataService.getPersonnelByAuthUserId).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      'acepta una sesión normal con permiso %s',
      async (allowOAuthClient) => {
        await expect(
          service.validateAuthorizationHeader(
            `Bearer ${token({ sub: authUser.id })}`,
            {
              allowOAuthClient,
            },
          ),
        ).resolves.toMatchObject({ oauthClientId: null });
      },
    );

    it('no acepta un token OAuth rechazado por Supabase aunque tenga permiso', async () => {
      authApi.getUser.mockResolvedValue({
        data: { user: null },
        error: new Error('Token inválido'),
      });
      await expect(
        service.validateAuthorizationHeader(
          `Bearer ${token({ client_id: 'abc' })}`,
          {
            allowOAuthClient: true,
          },
        ),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  it('resolves the profile using the Supabase Auth user ID', async () => {
    jest
      .spyOn(dataService, 'getPersonnelByAuthUserId')
      .mockResolvedValue(personnel);

    await expect(service.validateAccessToken('token')).resolves.toMatchObject({
      supabaseUserId: authUser.id,
      personnelId: personnel.id,
      employeeId: personnel.employeeId,
      role: 'Arquitecto',
      mustChangePassword: true,
    });
    expect(dataService.getPersonnelByEmail).not.toHaveBeenCalled();
  });

  it('links a migrated profile found by email', async () => {
    jest.spyOn(dataService, 'getPersonnelByAuthUserId').mockResolvedValue(null);
    jest.spyOn(dataService, 'getPersonnelByEmail').mockResolvedValue(personnel);
    jest.spyOn(dataService, 'linkPersonnelToAuthUser').mockResolvedValue(true);

    await service.validateAccessToken('token');

    expect(dataService.linkPersonnelToAuthUser).toHaveBeenCalledWith(
      personnel.id,
      authUser.id,
    );
  });

  it('rejects a profile already linked to another Auth account', async () => {
    jest.spyOn(dataService, 'getPersonnelByAuthUserId').mockResolvedValue(null);
    jest.spyOn(dataService, 'getPersonnelByEmail').mockResolvedValue(personnel);
    jest.spyOn(dataService, 'linkPersonnelToAuthUser').mockResolvedValue(false);
    await expect(service.validateAccessToken('token')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('does not link a migrated profile before email confirmation', async () => {
    authApi.getUser.mockResolvedValue({
      data: { user: { ...authUser, email_confirmed_at: null } },
      error: null,
    });
    jest.spyOn(dataService, 'getPersonnelByAuthUserId').mockResolvedValue(null);
    await expect(service.validateAccessToken('token')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(dataService.getPersonnelByEmail).not.toHaveBeenCalled();
  });

  it('rejects an Auth user without a personnel profile', async () => {
    jest.spyOn(dataService, 'getPersonnelByAuthUserId').mockResolvedValue(null);
    jest.spyOn(dataService, 'getPersonnelByEmail').mockResolvedValue(null);

    await expect(service.validateAccessToken('token')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('returns an access token for API documentation outside production', async () => {
    authApi.signInWithPassword.mockResolvedValue({
      data: {
        session: {
          access_token: 'jwt-token',
          token_type: 'bearer',
          expires_at: 123,
        },
      },
      error: null,
    });
    jest
      .spyOn(dataService, 'getPersonnelByAuthUserId')
      .mockResolvedValue(personnel);

    await expect(
      service.loginForApiDocumentation({
        email: authUser.email,
        password: 'Password123!',
      }),
    ).resolves.toMatchObject({
      accessToken: 'jwt-token',
      user: { personnelId: personnel.id },
    });
  });

  it('returns the authenticated application bootstrap in one response', async () => {
    jest.spyOn(dataService, 'getModulesByRole').mockResolvedValue([
      {
        id: 'home',
        name: 'Inicio',
        route: '/home',
        icon: 'home',
        order: 1,
        visible: true,
        permittedRoles: ['Arquitecto'],
      } satisfies SidebarModule,
    ]);
    jest
      .spyOn(dataService, 'getMaintenanceStatus')
      .mockResolvedValue({ active: false });

    const ledTeams = [
      {
        id: 'beta',
        code: 'local-beta',
        name: 'Beta',
        role: 'ARCHITECT' as const,
      },
    ];
    dataService.findLedTeams = jest.fn().mockResolvedValue(ledTeams);

    await expect(
      service.getBootstrap({
        supabaseUserId: authUser.id,
        oauthClientId: null,
        email: authUser.email,
        personnelId: personnel.id,
        employeeId: personnel.employeeId,
        name: personnel.name,
        role: personnel.role,
        teamId: null,
        teamIds: [],
        mustChangePassword: false,
      }),
    ).resolves.toMatchObject({
      sidebarModules: [{ id: 'home' }],
      ledTeams,
      maintenance: { active: false },
      user: { personnelId: personnel.id },
    });
  });

  it('rejects a role that requires a team when no team is assigned', async () => {
    jest.spyOn(dataService, 'getPersonnelById').mockResolvedValue(personnel);

    jest
      .spyOn(dataService, 'changePersonnelRole')
      .mockRejectedValue(
        new BadRequestException('El rol Ingeniero de Software requiere equipo'),
      );

    await expect(
      service.updateUser(personnel.id, {
        role: 'Ingeniero de Software',
        teamId: null,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(dataService.restorePersonnelProfile).not.toHaveBeenCalled();
  });

  describe('cambio de rol con liderazgo', () => {
    const teamId = '22222222-2222-4222-8222-222222222222';
    const designate = { teamId, replace: false, expectedLeaderId: null };
    const designation = {
      teamId,
      teamName: 'Beta',
      role: 'Scrum Master',
      action: 'designated',
    } as const;

    beforeEach(() => {
      jest.spyOn(dataService, 'getPersonnelById').mockResolvedValue(personnel);
    });

    it.each([undefined, 'Arquitecto', 'Admin'] as const)(
      'rechaza una designación si el rol solicitado es %s',
      async (role) => {
        await expect(
          service.updateUser(personnel.id, { role, designate }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(dataService.changePersonnelRole).not.toHaveBeenCalled();
        expect(dataService.restorePersonnelProfile).not.toHaveBeenCalled();
      },
    );

    it('permite guardar el perfil de un líder sin cambiar su rol', async () => {
      jest.spyOn(dataService, 'getPersonnelAuthUserId').mockResolvedValue(null);
      jest.spyOn(dataService, 'changePersonnelRole').mockResolvedValue({
        personnel,
        designation: null,
        ...profileWithoutChanges,
      });
      authApi.admin.listUsers.mockResolvedValue({
        data: { users: [] },
        error: null,
      });
      await expect(
        service.updateUser(personnel.id, { role: 'Arquitecto' }),
      ).resolves.toMatchObject({
        ok: true,
        user: personnel,
        designation: null,
      });
      expect(dataService.changePersonnelRole).toHaveBeenCalledWith(
        personnel.id,
        expect.objectContaining({ role: undefined }),
        undefined,
      );
    });

    it('propaga TEAM_INACTIVE antes de cambiar el usuario de Auth', async () => {
      const conflict = new ConflictException({
        code: 'TEAM_INACTIVE',
        message: 'El equipo Beta está inactivo',
        statusCode: 409,
      });
      jest
        .spyOn(dataService, 'changePersonnelRole')
        .mockRejectedValueOnce(conflict);

      await expect(
        service.updateUser(personnel.id, { teamId: 'beta' }),
      ).rejects.toBe(conflict);
      expect(authApi.admin.updateUserById).not.toHaveBeenCalled();
      expect(dataService.restorePersonnelProfile).not.toHaveBeenCalled();
    });

    it('revierte los datos de acceso, conserva el rol y la designación y devuelve un error con aviso', async () => {
      const updated = {
        ...personnel,
        role: 'Scrum Master',
        email: 'nueva@example.com',
      };
      const compensation = {
        employeeId: personnel.id,
        version,
        restoreProfile: {
          email: personnel.email,
          status: 'leave',
          terminatedAt: null,
          fullName: personnel.name,
        },
      };
      jest.spyOn(dataService, 'changePersonnelRole').mockResolvedValue({
        personnel: updated,
        designation,
        authProfile: {
          email: updated.email,
          name: 'Nombre nuevo',
          status: 'activo',
        },
        compensation,
      });
      jest
        .spyOn(dataService, 'getPersonnelAuthUserId')
        .mockResolvedValue(authUser.id);
      authApi.admin.getUserById.mockResolvedValue({
        data: { user: authUser },
        error: null,
      });
      authApi.admin.updateUserById.mockRejectedValueOnce(
        new Error('Auth no disponible'),
      );

      await expect(
        service.updateUser(personnel.id, {
          role: 'Scrum Master',
          teamId: 'beta',
          email: updated.email,
          name: 'Nombre nuevo',
          status: 'activo',
          designate,
        }),
      ).rejects.toMatchObject({
        response: {
          statusCode: 400,
          ok: false,
          message: 'Auth no disponible',
          designation,
          warning:
            'Rol y designación guardados. Se conservaron los datos de acceso anteriores. Vuelve a editar solo los datos de acceso.',
        },
      });
      expect(dataService.changePersonnelRole).toHaveBeenCalledWith(
        personnel.id,
        expect.objectContaining({ role: 'Scrum Master', teamId: 'beta' }),
        designate,
      );
      expect(dataService.restorePersonnelProfile).toHaveBeenCalledWith(
        compensation,
        false,
      );
    });

    it.each([null, designation])(
      'sincroniza Auth con los valores de la RPC si falla la relectura (%j)',
      async (confirmedDesignation) => {
        const authProfile = {
          email: 'nueva@example.com',
          name: 'Nombre nuevo',
          status: 'activo',
        } as const;
        jest.spyOn(dataService, 'changePersonnelRole').mockResolvedValue({
          ...profileWithoutChanges,
          personnel: null,
          designation: confirmedDesignation,
          authProfile,
        });
        jest
          .spyOn(dataService, 'getPersonnelAuthUserId')
          .mockResolvedValue(authUser.id);
        authApi.admin.getUserById.mockResolvedValue({
          data: { user: authUser },
          error: null,
        });
        authApi.admin.updateUserById.mockResolvedValue({ error: null });

        await expect(
          service.updateUser(personnel.id, {
            role: 'Scrum Master',
            email: 'Nueva@example.com',
            name: ' Nombre nuevo ',
            status: 'activo',
            ...(confirmedDesignation ? { designate } : {}),
          }),
        ).resolves.toEqual({
          ok: true,
          user: null,
          emailSent: false,
          designation: confirmedDesignation,
          warning: undefined,
        });
        expect(authApi.admin.updateUserById).toHaveBeenCalledWith(
          authUser.id,
          expect.objectContaining({
            email: authProfile.email,
            ban_duration: 'none',
            user_metadata: expect.objectContaining({
              name: authProfile.name,
              status: authProfile.status,
              role: 'Scrum Master',
            }),
          }),
        );
        expect(dataService.restorePersonnelProfile).not.toHaveBeenCalled();
      },
    );

    it('devuelve las opciones resueltas para el equipo que se añade en el PATCH', async () => {
      const options = {
        currentLeadership: [],
        teams: [
          {
            teamId,
            teamName: 'Beta',
            hasActiveProject: true,
            currentLeader: null,
          },
        ],
      };
      jest
        .spyOn(dataService, 'findLeadershipOptions')
        .mockResolvedValue(options);
      await expect(
        service.getLeadershipOptions(personnel.id, 'Scrum Master', 'beta'),
      ).resolves.toBe(options);
      expect(dataService.findLeadershipOptions).toHaveBeenCalledWith(
        personnel.id,
        'Scrum Master',
        'beta',
      );
    });
  });

  it('updates an existing Supabase Auth user', async () => {
    const updatedPersonnel = {
      ...personnel,
      name: 'Ana Actualizada',
      status: 'inactivo',
    } satisfies Personnel;
    jest.spyOn(dataService, 'getPersonnelById').mockResolvedValue(personnel);
    jest.spyOn(dataService, 'changePersonnelRole').mockResolvedValue({
      personnel: updatedPersonnel,
      designation: null,
      ...profileWithoutChanges,
      authProfile: updatedPersonnel,
    });
    jest
      .spyOn(dataService, 'getPersonnelAuthUserId')
      .mockResolvedValue(authUser.id);
    authApi.admin.getUserById.mockResolvedValue({
      data: { user: authUser },
      error: null,
    });
    authApi.admin.updateUserById.mockResolvedValue({ error: null });

    await expect(
      service.updateUser(personnel.id, {
        name: updatedPersonnel.name,
        status: 'inactivo',
      }),
    ).resolves.toMatchObject({
      ok: true,
      user: updatedPersonnel,
      emailSent: false,
    });
    expect(authApi.admin.updateUserById).toHaveBeenCalledWith(
      authUser.id,
      expect.objectContaining({
        ban_duration: '876000h',
        user_metadata: expect.objectContaining({
          name: updatedPersonnel.name,
          status: 'inactivo',
        }),
      }),
    );
  });

  it('revierte correo, estado y nombre y devuelve el error de Auth sin designación', async () => {
    jest.spyOn(dataService, 'getPersonnelById').mockResolvedValue(personnel);
    const compensation = {
      employeeId: personnel.id,
      version,
      restoreProfile: {
        fullName: personnel.name,
        email: personnel.email,
        status: 'active',
        terminatedAt: null,
      },
    };
    const authProfile = {
      name: 'Nuevo nombre',
      email: 'nueva@example.com',
      status: 'inactivo',
    } as const;
    jest.spyOn(dataService, 'changePersonnelRole').mockResolvedValue({
      personnel: null,
      designation: null,
      authProfile,
      compensation,
    });
    jest
      .spyOn(dataService, 'getPersonnelAuthUserId')
      .mockResolvedValue(authUser.id);
    authApi.admin.getUserById.mockResolvedValue({
      data: { user: authUser },
      error: null,
    });
    authApi.admin.updateUserById.mockResolvedValue({
      error: new Error('Correo ocupado en Auth'),
    });

    await expect(service.updateUser(personnel.id, authProfile)).rejects.toThrow(
      'Correo ocupado en Auth',
    );
    expect(dataService.restorePersonnelProfile).toHaveBeenCalledWith(
      compensation,
      true,
    );
  });

  it.each([
    ['Pasante', 'INTERN', true],
    ['Creador de Bienestar', 'WELLBEING_CREATOR', true],
    ['Pasante', 'INTERN', false],
    ['Creador de Bienestar', 'WELLBEING_CREATOR', false],
  ] as const)(
    'restaura el rol histórico %s (%s) al fallar Auth (cuenta existente: %s)',
    async (role, roleCode, hasAuthAccess) => {
      const historicalPersonnel = { ...personnel, role };
      const compensation = {
        employeeId: personnel.id,
        version,
        restoreProfile: { roleCode, expectedCurrentRoleCode: 'QA_ENGINEER' },
      };
      const authError = new BadRequestException('Auth no disponible');
      jest
        .spyOn(dataService, 'getPersonnelById')
        .mockResolvedValue(historicalPersonnel);
      jest.spyOn(dataService, 'changePersonnelRole').mockResolvedValueOnce({
        personnel: {
          ...personnel,
          role: 'Ingeniero de QA',
          teamId: 'equipo-qa',
        },
        designation: null,
        authProfile: profileWithoutChanges.authProfile,
        compensation,
      });
      jest
        .spyOn(dataService, 'getPersonnelAuthUserId')
        .mockResolvedValue(hasAuthAccess ? authUser.id : null);
      authApi.admin.getUserById.mockResolvedValue({
        data: { user: authUser },
        error: null,
      });
      authApi.admin.listUsers.mockResolvedValue({
        data: { users: [] },
        error: null,
      });
      const authWrite = hasAuthAccess
        ? authApi.admin.updateUserById
        : authApi.admin.createUser;
      authWrite.mockRejectedValueOnce(authError);

      await expect(
        service.updateUser(personnel.id, {
          role: 'Ingeniero de QA',
          teamId: 'equipo-qa',
          password: 'Temporal123!',
        }),
      ).rejects.toBe(authError);
      expect(dataService.changePersonnelRole).toHaveBeenCalledWith(
        personnel.id,
        expect.objectContaining({ role: 'Ingeniero de QA' }),
        undefined,
      );
      expect(dataService.changePersonnelRole).toHaveBeenCalledTimes(1);
      expect(dataService.restorePersonnelProfile).toHaveBeenCalledWith(
        compensation,
        true,
      );
    },
  );

  it.each([
    'PERSON_IS_LEADER',
    'ROLE_CHANGED',
    'PROFILE_CHANGED',
    'RPC no disponible',
  ])(
    'avisa y conserva el rol guardado si la compensación falla con %s',
    async (error) => {
      const updated = {
        ...personnel,
        role: 'Scrum Master',
        email: 'nueva@example.com',
        status: 'inactivo',
      } as const;
      const compensation = {
        employeeId: personnel.id,
        version,
        restoreProfile: {
          roleCode: 'ARCHITECT',
          expectedCurrentRoleCode: 'SCRUM_MASTER',
          email: personnel.email,
          status: 'active',
          terminatedAt: null,
        },
      };
      jest.spyOn(dataService, 'getPersonnelById').mockResolvedValue(personnel);
      jest.spyOn(dataService, 'changePersonnelRole').mockResolvedValueOnce({
        personnel: updated,
        designation: null,
        authProfile: updated,
        compensation,
      });
      const restore = jest.spyOn(dataService, 'restorePersonnelProfile');
      restore.mockRejectedValueOnce(
        new ConflictException({
          code: error,
          message: 'Hubo una edición posterior',
        }),
      );
      jest
        .spyOn(dataService, 'getPersonnelAuthUserId')
        .mockRejectedValue(new Error('Auth no disponible'));

      await expect(
        service.updateUser(personnel.id, {
          role: 'Scrum Master',
          email: updated.email,
          status: updated.status,
        }),
      ).rejects.toMatchObject({
        response: {
          statusCode: 400,
          ok: false,
          message: 'Auth no disponible',
          designation: null,
          warning: 'Rol guardado; no se pudo actualizar el acceso, revísalo',
        },
      });
      expect(dataService.restorePersonnelProfile).toHaveBeenCalledWith(
        compensation,
        true,
      );
      if (error === 'PERSON_IS_LEADER' || error === 'ROLE_CHANGED') {
        expect(restore).toHaveBeenNthCalledWith(2, compensation, false);
      } else {
        expect(restore).toHaveBeenCalledTimes(1);
      }
    },
  );

  it('changes the password before clearing the initial-change flag', async () => {
    authApi.admin.getUserById.mockResolvedValue({
      data: { user: authUser },
      error: null,
    });
    authApi.admin.updateUserById.mockResolvedValue({ error: null });
    await service.markPasswordChanged(
      { supabaseUserId: authUser.id } as never,
      'NewPassword123!',
    );
    expect(authApi.admin.updateUserById).toHaveBeenCalledWith(
      authUser.id,
      expect.objectContaining({
        password: 'NewPassword123!',
        user_metadata: expect.objectContaining({ mustChangePassword: false }),
      }),
    );
  });

  it('crea y vincula una cuenta bloqueada para un perfil inactivo sin acceso', async () => {
    const updatedPersonnel = {
      ...personnel,
      email: 'new-access@bluecorela.com',
      status: 'inactivo',
    } satisfies Personnel;
    jest.spyOn(dataService, 'getPersonnelById').mockResolvedValue(personnel);
    jest.spyOn(dataService, 'changePersonnelRole').mockResolvedValue({
      personnel: updatedPersonnel,
      designation: null,
      ...profileWithoutChanges,
      authProfile: updatedPersonnel,
    });
    jest.spyOn(dataService, 'getPersonnelAuthUserId').mockResolvedValue(null);
    authApi.admin.listUsers.mockResolvedValue({
      data: { users: [] },
      error: null,
    });
    authApi.admin.createUser.mockResolvedValue({
      data: { user: { id: 'new-auth-user-id' } },
      error: null,
    });
    jest.spyOn(dataService, 'linkPersonnelToAuthUser').mockResolvedValue(true);

    await expect(
      service.updateUser(personnel.id, {
        email: updatedPersonnel.email ?? undefined,
        status: 'inactivo',
        password: 'Temporary123!',
        sendPasswordEmail: false,
      }),
    ).resolves.toMatchObject({
      ok: true,
      user: updatedPersonnel,
      emailSent: false,
      warning: 'Envío de correo omitido.',
    });
    expect(authApi.admin.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: updatedPersonnel.email,
        password: 'Temporary123!',
        ban_duration: '876000h',
      }),
    );
    expect(dataService.linkPersonnelToAuthUser).toHaveBeenCalledWith(
      personnel.id,
      'new-auth-user-id',
    );
  });
  it('revierte el alta en Auth y conserva el conflicto TEAM_INACTIVE', async () => {
    const conflict = new ConflictException({
      code: 'TEAM_INACTIVE',
      message: 'El equipo Equipo está inactivo',
      statusCode: 409,
    });
    const creationData = {
      getPersonnelByEmail: jest.fn().mockResolvedValue(null),
      createPersonnel: jest.fn().mockRejectedValue(conflict),
    };
    const creationService = new AuthService(
      supabaseClient,
      creationData as unknown as SupabaseDataService,
    );
    authApi.admin.createUser.mockResolvedValue({
      data: { user: authUser },
      error: null,
    });
    authApi.admin.deleteUser.mockResolvedValue({ error: null });

    await expect(
      creationService.createUser({
        name: 'Ana',
        email: authUser.email,
        teamId: 'equipo',
        role: 'Arquitecto',
        password: 'ClaveTemporal123!',
      }),
    ).rejects.toBe(conflict);
    expect(authApi.admin.deleteUser).toHaveBeenCalledWith(authUser.id);
  });

  it('propaga createdBy interno al alta de personal sin exponerlo en Auth', async () => {
    const createPersonnel = jest
      .fn()
      .mockResolvedValue({ id: 'new-personnel' });
    const creationData = {
      getPersonnelByEmail: jest.fn().mockResolvedValue(null),
      createPersonnel,
    };
    const creationService = new AuthService(
      supabaseClient,
      creationData as unknown as SupabaseDataService,
    );
    authApi.admin.createUser.mockResolvedValue({
      data: { user: authUser },
      error: null,
    });
    await creationService.createUser({
      name: 'Ana',
      email: authUser.email,
      role: 'Arquitecto',
      password: 'ClaveTemporal123!',
      sendPasswordEmail: false,
      createdBy: 'admin-id',
    });
    expect(createPersonnel).toHaveBeenCalledWith(
      expect.objectContaining({
        createdBy: 'admin-id',
        authUserId: authUser.id,
      }),
    );
    expect(authApi.admin.createUser.mock.calls.at(-1)![0]).not.toHaveProperty(
      'createdBy',
    );
  });
});
