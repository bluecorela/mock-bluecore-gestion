import { BadRequestException, Injectable } from '@nestjs/common';
import {
  isLeadershipRole,
  type LeadershipSelection,
} from '../auth/leadership.types';
import { randomBytes } from 'node:crypto';
import { AuthService } from '../auth/auth.service';
import { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { OrganizationService } from '../organization/services/organization.service';
import { RotationService } from '../rotation/rotation.service';
import { LoadConfirmationService } from '../sprints/load/load-confirmation.service';
import { canonicalJson } from '../mcp/canonical-json';
import { UserAdminRepository } from './user-admin.repository';
import {
  normalizeEmail,
  planCreate,
  planDesignate,
  planMove,
  planRole,
} from './user-admin.planner';
import {
  CreateRow,
  DesignateRow,
  MoveRow,
  PlanContext,
  PlannedRow,
  PreviewResponse,
  RoleRow,
  RowResult,
  UserAdminOperation,
  UserResult,
} from './user-admin.types';
type Input = CreateRow | RoleRow | MoveRow | DesignateRow;

@Injectable()
export class UserAdminService {
  constructor(
    private readonly repository: UserAdminRepository,
    private readonly confirmation: LoadConfirmationService,
    private readonly auth: AuthService,
    private readonly rotation: RotationService,
    private readonly organization: OrganizationService,
  ) {}

  findUsers(query: {
    texto?: string;
    equipo_id?: string;
  }): Promise<UserResult[]> {
    return this.repository.findUsers(query);
  }
  async previewCreate(
    rows: CreateRow[],
    admin: AuthenticatedUser,
  ): Promise<PreviewResponse> {
    return this.preview(
      'user_create',
      planCreate(rows, await this.context(rows)),
      admin,
    );
  }
  async previewRole(
    row: RoleRow,
    admin: AuthenticatedUser,
  ): Promise<PreviewResponse> {
    const ctx = await this.roleContext(row);
    return this.preview(
      'user_role',
      [await this.planRole(row, ctx)],
      admin,
      ctx.people.get(normalizeEmail(row.correo))?.id ?? undefined,
    );
  }
  private roleContext(row: RoleRow) {
    return this.repository.loadContext({
      emails: [normalizeEmail(row.correo)],
      teamIds: [],
      forRoleChange: true,
    });
  }

  private async planRole(row: RoleRow, ctx: PlanContext) {
    const email = normalizeEmail(row.correo);
    const person = ctx.people.get(email);
    const currentRole =
      person?.roleForChange === undefined ? person?.role : person.roleForChange;
    const options =
      person?.id && !ctx.ambiguousEmails.has(email) && currentRole !== row.rol
        ? await this.auth.getLeadershipOptions(
            person.id,
            isLeadershipRole(row.rol) ? row.rol : null,
          )
        : undefined;
    return planRole(row, ctx, options);
  }

  async previewMove(
    row: MoveRow,
    admin: AuthenticatedUser,
  ): Promise<PreviewResponse> {
    return this.preview(
      'user_move',
      [planMove(row, await this.context([row]))],
      admin,
    );
  }
  async previewDesignate(
    row: DesignateRow,
    admin: AuthenticatedUser,
  ): Promise<PreviewResponse> {
    const ctx = await this.context([row]);
    return this.preview(
      'leader_designate',
      [planDesignate(row, ctx)],
      admin,
      ctx.people.get(normalizeEmail(row.correo))?.id ?? undefined,
    );
  }
  applyCreate(row: CreateRow, token: string, admin: AuthenticatedUser) {
    return this.apply('user_create', row, token, admin);
  }
  applyRole(row: RoleRow, token: string, admin: AuthenticatedUser) {
    return this.apply('user_role', row, token, admin);
  }
  applyMove(row: MoveRow, token: string, admin: AuthenticatedUser) {
    return this.apply('user_move', row, token, admin);
  }
  applyDesignate(row: DesignateRow, token: string, admin: AuthenticatedUser) {
    return this.apply('leader_designate', row, token, admin);
  }

  private binding(
    operation: UserAdminOperation,
    input: Input,
    admin: AuthenticatedUser,
    resolvedMove?: PlannedRow<Input>['resolvedMove'],
    resolvedEmployeeId?: string,
    resolvedDesignation?: LeadershipSelection,
  ) {
    const designation =
      operation === 'user_role' || resolvedDesignation
        ? { designation: resolvedDesignation ?? null }
        : {};
    return {
      operation,
      employeeId: admin.supabaseUserId,
      target: normalizeEmail(input.correo),
      content: resolvedMove
        ? { input, resolvedMove, ...designation }
        : resolvedEmployeeId
          ? {
              input,
              resolvedEmployee: { employeeId: resolvedEmployeeId },
              ...designation,
              ...(operation === 'leader_designate'
                ? { moveRequired: false }
                : {}),
            }
          : resolvedDesignation
            ? { input, ...designation }
            : input,
    };
  }
  private preview(
    operation: UserAdminOperation,
    rows: PlannedRow<Input>[],
    admin: AuthenticatedUser,
    resolvedEmployeeId?: string,
  ): PreviewResponse {
    const errors = rows.reduce((count, row) => count + row.errors.length, 0);
    return {
      errors,
      rows: rows.map((row) => {
        const resolved =
          row.resolvedMove || resolvedEmployeeId || row.resolvedDesignation
            ? {
                ...(row.resolvedMove ??
                  (resolvedEmployeeId
                    ? { employeeId: resolvedEmployeeId }
                    : {})),
                ...(operation === 'user_role' || row.resolvedDesignation
                  ? { designation: row.resolvedDesignation ?? null }
                  : {}),
              }
            : undefined;
        const issued =
          !errors && !row.noop
            ? this.confirmation.issue(
                this.binding(
                  operation,
                  row.input,
                  admin,
                  row.resolvedMove,
                  resolvedEmployeeId,
                  row.resolvedDesignation,
                ),
              )
            : null;
        return {
          ...row,
          confirmationToken: issued
            ? resolved
              ? `${issued.token}.${Buffer.from(JSON.stringify(resolved)).toString('base64url')}`
              : issued.token
            : null,
          expiresAt: issued?.expiresAt ?? null,
        };
      }),
    };
  }

  private async context(rows: Input[]): Promise<PlanContext> {
    const emails = rows.map((row) => normalizeEmail(row.correo));
    const teamIds = rows.flatMap((row) =>
      'equipo_destino_id' in row
        ? [
            row.equipo_destino_id,
            ...(row.equipo_origen_id ? [row.equipo_origen_id] : []),
          ]
        : 'equipo_id' in row && row.equipo_id && row.equipo_id !== 'ninguno'
          ? [
              row.equipo_id,
              ...('equipo_origen_id' in row && row.equipo_origen_id
                ? [row.equipo_origen_id]
                : []),
            ]
          : [],
    );
    const ctx = await this.repository.loadContext({ emails, teamIds });
    // Las lecturas iniciales revelan los equipos actuales, necesarios para resolver
    // el origen y advertir de líderes que conservan su designación.
    const missing = [
      ...new Set([...ctx.people.values()].flatMap((person) => person.teamIds)),
    ].filter((id) => !ctx.teams.has(id));
    if (missing.length) {
      const extra = await this.repository.loadContext({
        emails: [],
        teamIds: missing,
      });
      for (const [id, team] of extra.teams) ctx.teams.set(id, team);
    }
    return ctx;
  }

  private async apply(
    operation: UserAdminOperation,
    raw: Input,
    token: string,
    admin: AuthenticatedUser,
  ): Promise<RowResult> {
    const input = { ...raw, correo: normalizeEmail(raw.correo) };
    // El contexto resuelto viaja junto al token y su hash está firmado.
    let resolvedMove: PlannedRow<Input>['resolvedMove'];
    let resolvedEmployeeId: string | undefined;
    let resolvedDesignation: LeadershipSelection | undefined;
    let signedToken = token;
    if (
      operation !== 'user_create' ||
      ('designar_como_lider' in input && input.designar_como_lider)
    ) {
      try {
        const parts = token.split('.');
        if (parts.length !== 3) throw new Error();
        const parsed: unknown = JSON.parse(
          Buffer.from(parts[2], 'base64url').toString(),
        );
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          (operation !== 'user_create' &&
            (!('employeeId' in parsed) ||
              typeof parsed.employeeId !== 'string'))
        )
          throw new Error();
        if (
          operation === 'user_move' ||
          (operation === 'leader_designate' && 'sourceTeamId' in parsed)
        ) {
          if (
            !('employeeId' in parsed) ||
            typeof parsed.employeeId !== 'string' ||
            !('sourceTeamId' in parsed) ||
            (parsed.sourceTeamId !== null &&
              typeof parsed.sourceTeamId !== 'string') ||
            !('designationRole' in parsed) ||
            (parsed.designationRole !== null &&
              parsed.designationRole !== 'architect' &&
              parsed.designationRole !== 'scrum-master')
          )
            throw new Error();
          resolvedMove = {
            employeeId: parsed.employeeId,
            sourceTeamId: parsed.sourceTeamId,
            designationRole: parsed.designationRole,
            ...('closeSourceLeader' in parsed
              ? {
                  closeSourceLeader: parsed.closeSourceLeader as {
                    teamId: string;
                    employeeId: string;
                  },
                }
              : {}),
          };
        } else if (
          'employeeId' in parsed &&
          typeof parsed.employeeId === 'string'
        ) {
          resolvedEmployeeId = parsed.employeeId;
        }
        if (operation === 'user_role' && !('designation' in parsed))
          throw new Error();
        if ('designation' in parsed && parsed.designation !== null) {
          const designation = parsed.designation;
          if (
            !designation ||
            typeof designation !== 'object' ||
            !('teamId' in designation) ||
            typeof designation.teamId !== 'string' ||
            !('replace' in designation) ||
            typeof designation.replace !== 'boolean' ||
            !('expectedLeaderId' in designation) ||
            (designation.expectedLeaderId !== null &&
              typeof designation.expectedLeaderId !== 'string')
          )
            throw new Error();
          resolvedDesignation = {
            teamId: designation.teamId,
            replace: designation.replace,
            expectedLeaderId: designation.expectedLeaderId,
          };
        }
        signedToken = parts.slice(0, 2).join('.');
      } catch {
        throw new BadRequestException(
          'La confirmación no es válida o venció; genera la vista previa de nuevo',
        );
      }
    }
    const { confirmationId } = this.confirmation.verify(
      signedToken,
      this.binding(
        operation,
        input,
        admin,
        resolvedMove,
        resolvedEmployeeId,
        resolvedDesignation,
      ),
    );
    const result: RowResult = { row: 1, correo: input.correo, estado: 'falló' };
    try {
      await this.repository.consumeConfirmation(
        confirmationId,
        operation,
        admin.employeeId ?? null,
      );
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      return { ...result, detalle: 'No se pudo consumir la confirmación' };
    }
    let password: string | undefined;
    let replacementDetail: string | undefined;
    try {
      const ctx =
        operation === 'user_role'
          ? await this.roleContext(input as RoleRow)
          : await this.context([input]);
      if (
        resolvedEmployeeId !== undefined &&
        ctx.people.get(input.correo)?.id !== resolvedEmployeeId
      )
        return {
          ...result,
          detalle:
            'La persona cambió desde la vista previa; genera la vista previa de nuevo',
        };
      const planned =
        operation === 'user_create'
          ? planCreate([input as CreateRow], ctx)[0]
          : operation === 'user_role'
            ? await this.planRole(input as RoleRow, ctx)
            : operation === 'user_move'
              ? planMove(input as MoveRow, ctx)
              : planDesignate(input as DesignateRow, ctx);
      if (
        (operation === 'user_move' || operation === 'leader_designate') &&
        canonicalJson(resolvedMove) !== canonicalJson(planned.resolvedMove)
      )
        return {
          ...result,
          detalle:
            'El movimiento o cargo de origen cambió desde la vista previa; genera la vista previa de nuevo',
        };
      if (planned.errors.length)
        return { ...result, detalle: planned.errors[0] };
      if (planned.noop && operation === 'user_create')
        return { ...result, estado: 'omitida' };
      if (
        canonicalJson(resolvedDesignation) !==
        canonicalJson(planned.resolvedDesignation)
      )
        return {
          ...result,
          detalle:
            'La designación cambió desde la vista previa; genera la vista previa de nuevo',
        };
      if (planned.noop) return { ...result, estado: 'omitida' };
      const person = ctx.people.get(input.correo);
      if (operation === 'user_create') {
        const row = input as CreateRow;
        password = randomBytes(24).toString('base64url');
        const created = await this.auth.createUser({
          name: row.nombre,
          email: row.correo,
          role: row.rol,
          teamId: ctx.teams.get(row.equipo_id)!.code,
          password,
          sendPasswordEmail: true,
          emailConfirm: true,
          createdBy: admin.supabaseUserId,
        });
        if (resolvedDesignation) {
          try {
            replacementDetail = await this.designate(
              resolvedDesignation,
              ctx.teams.get(resolvedDesignation.teamId)!,
              row.rol === 'Arquitecto' ? 'architect' : 'scrum-master',
              created.personnelId,
              admin,
            );
          } catch (error) {
            return {
              ...result,
              estado: 'creada, designación fallida',
              detalle: this.message(error, password),
              pendientes: ['designar_lider'],
            };
          }
        }
        return {
          ...result,
          estado: created.emailSent ? 'creada' : 'creada, correo no enviado',
          ...(created.emailSent ? {} : { pendientes: ['reenviar_correo'] }),
          ...(!created.emailSent && created.warning
            ? {
                detalle: [
                  this.message(new Error(created.warning), password),
                  replacementDetail,
                ]
                  .filter(Boolean)
                  .join('; '),
              }
            : replacementDetail
              ? { detalle: replacementDetail }
              : {}),
        };
      }
      if (operation === 'user_role') {
        const updated = await this.auth.updateUser(
          person!.id!,
          {
            role: (input as RoleRow).rol,
            ...(resolvedDesignation ? { designate: resolvedDesignation } : {}),
          },
          admin.supabaseUserId,
        );
        if (updated === null)
          return { ...result, detalle: 'La persona ya no existe' };
        const designation = updated.designation;
        return this.applied(
          result,
          designation
            ? `${designation.role} ${designation.action === 'updated' ? 'actualizado' : 'designado'} en ${designation.teamName}`
            : undefined,
          updated.warning,
        );
      } else {
        const move = planned.resolvedMove;
        const destinationId =
          operation === 'user_move'
            ? (input as MoveRow).equipo_destino_id
            : (input as DesignateRow).equipo_id;
        const destinationTeam = ctx.teams.get(destinationId)!;
        if (move) {
          if (move.sourceTeamId) {
            await this.rotation.rotatePersonnel(
              {
                personnelId: move.employeeId,
                sourceTeamId: ctx.teams.get(move.sourceTeamId)!.code,
                destinationTeamId: destinationTeam.code,
              },
              admin.supabaseUserId,
            );
          } else {
            // Rotación exige origen; la edición de usuario ya incorpora a quien no tiene equipo.
            const updated = await this.auth.updateUser(
              move.employeeId,
              { teamId: destinationTeam.code },
              admin.supabaseUserId,
            );
            if (updated === null)
              return { ...result, detalle: 'La persona ya no existe' };
          }
        }
        const role =
          move?.designationRole ??
          (operation === 'leader_designate'
            ? (input as DesignateRow).rol === 'Arquitecto'
              ? 'architect'
              : 'scrum-master'
            : null);
        if (role && resolvedDesignation) {
          try {
            replacementDetail = await this.designate(
              resolvedDesignation,
              destinationTeam,
              role,
              person!.id!,
              admin,
            );
          } catch (error) {
            if (!move) return { ...result, detalle: this.message(error) };
            const source = move.closeSourceLeader;
            let sourceStillAssigned = false;
            let sourceReadFailed = false;
            if (source) {
              try {
                sourceStillAssigned =
                  (await this.repository.findCurrentScrumMasterId(
                    source.teamId,
                  )) === source.employeeId;
              } catch {
                sourceReadFailed = true;
              }
            }
            const sourceName = source ? ctx.teams.get(source.teamId)!.name : '';
            const pendingSource = sourceStillAssigned
              ? `; además queda pendiente quitar el SM de ${sourceName} en Equipos`
              : sourceReadFailed
                ? `; además no se pudo verificar el SM de ${sourceName}: revísalo en Equipos`
                : '';
            const pendingSourceRemoval =
              sourceStillAssigned || sourceReadFailed;
            return {
              ...result,
              estado: 'aplicado, designación fallida',
              detalle: `Movimiento aplicado, designación fallida: ${this.message(error)}${pendingSource}`,
              pendientes: pendingSourceRemoval
                ? ['designar_lider', 'quitar_sm_origen']
                : ['designar_lider'],
            };
          }
        }
        if (move?.closeSourceLeader) {
          const source = move.closeSourceLeader;
          try {
            const closure = await this.organization.replaceTeamLeader(
              source.teamId,
              'scrum-master',
              { employeeId: null },
              admin,
              { expectedLeaderId: source.employeeId },
            );
            if (closure.sourceLeaderChanged)
              return this.applied(
                result,
                replacementDetail,
                `El SM de ${ctx.teams.get(source.teamId)!.name} cambió durante la operación; no se modificó`,
              );
          } catch (error) {
            return {
              ...result,
              estado: 'aplicado, cargo de origen sin cerrar',
              detalle: [
                `Movimiento y designación aplicados, cargo de origen sin cerrar: ${this.message(error)}`,
                replacementDetail,
              ]
                .filter(Boolean)
                .join('; '),
              pendientes: ['quitar_sm_origen'],
            };
          }
        }
      }
      return this.applied(result, replacementDetail);
    } catch (error) {
      return { ...result, detalle: this.message(error, password) };
    }
  }
  private applied(
    result: RowResult,
    ...details: (string | undefined)[]
  ): RowResult {
    const detalle = details.filter(Boolean).join('; ');
    return { ...result, estado: 'aplicado', ...(detalle ? { detalle } : {}) };
  }
  /** Designa en el equipo y devuelve a quién reemplazó, si había otro líder. */
  private async designate(
    { teamId, expectedLeaderId }: LeadershipSelection,
    team: NonNullable<ReturnType<PlanContext['teams']['get']>>,
    role: 'architect' | 'scrum-master',
    employeeId: string,
    admin: AuthenticatedUser,
  ): Promise<string | undefined> {
    const current =
      role === 'architect' ? team.leaders.architect : team.leaders.scrumMaster;
    await this.organization.replaceTeamLeader(
      teamId,
      role,
      { employeeId },
      admin,
      { expectedLeaderId },
    );
    return current &&
      current.id === expectedLeaderId &&
      current.id !== employeeId
      ? `Reemplazó a ${current.name} como ${role === 'architect' ? 'arquitecto' : 'Scrum Master'}`
      : undefined;
  }
  private message(error: unknown, password?: string): string {
    const detail =
      error instanceof Error
        ? error.message
        : error &&
            typeof error === 'object' &&
            'message' in error &&
            typeof error.message === 'string'
          ? error.message
          : 'No se pudo aplicar la operación';
    return password
      ? detail.split(password).join('[contraseña oculta]')
      : detail;
  }
}
