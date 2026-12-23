import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { LoadConfirmationService } from '../sprints/load/load-confirmation.service';
import { canonicalJson } from '../sprints/load/canonical-json';
import { SupabaseDataService } from '../supabase/supabase-data.service';
import {
  normalizeEmail,
  planCreate,
  planDesignate,
  planMove,
  planRole,
  POOL_TEAM_CODE,
} from '../user-admin/user-admin.planner';
import { UserAdminRepository } from '../user-admin/user-admin.repository';
import { UserAdminService } from '../user-admin/user-admin.service';
import type {
  CreateRow,
  DesignateRow,
  MoveRow,
  PlannedRow,
  RoleRow,
  UserAdminInput,
} from '../user-admin/user-admin.types';
import { TeamAdminService } from './team-admin.service';
import {
  checkTeamInput,
  planTeam,
  projectExamples,
  type TeamPlan,
  type TeamUserStep,
} from './team-admin.planner';
import { normalizeName } from '../organization/person-resolver';
import { TeamPlanRepository } from './team-plan.repository';
import type {
  TeamApplyDto,
  TeamApplyResultDto,
  TeamPreviewDto,
  TeamPreviewResultDto,
} from './team-plan.dto';
import { teamExceptionFromSupabase } from './team-error-codes';

const planChanged =
  'El plan cambió desde la vista previa. Genera otra vista previa antes de aplicar';
const invalidConfirmation =
  'La confirmación no es válida o venció. Genera la vista previa de nuevo';

@Injectable()
export class TeamPlanService {
  constructor(
    private readonly repository: TeamPlanRepository,
    private readonly userRepository: UserAdminRepository,
    private readonly users: UserAdminService,
    private readonly teams: TeamAdminService,
    private readonly data: SupabaseDataService,
    private readonly confirmation: LoadConfirmationService,
  ) {}

  async preview(
    request: TeamPreviewDto,
    admin: AuthenticatedUser,
  ): Promise<TeamPreviewResultDto> {
    const { operation, input } = request;
    const errors = checkTeamInput(operation, input);
    if (errors.length)
      return {
        resumen: '',
        ejemplos: [],
        avisos: [],
        errores: errors,
        filas: [],
        confirmationToken: null,
        expiresAt: null,
      };
    const context = await this.repository.load(operation, input);
    const plan = planTeam(operation, input, context);
    const { resumen, avisos, errores } = plan;
    const filas = plan.filas.map(
      ({ persona, correo, cambios, avisos, errores, preguntas }) => ({
        persona,
        correo,
        cambios,
        avisos,
        errores,
        preguntas,
      }),
    );
    const issued =
      errores.length ||
      filas.some((row) => row.errores.length || row.preguntas.length)
        ? null
        : this.issue(request, admin, plan);
    return {
      resumen,
      avisos,
      errores,
      filas,
      ejemplos: projectExamples(context.projects),
      confirmationToken: issued?.token ?? null,
      expiresAt: issued?.expiresAt ?? null,
    };
  }

  async apply(
    request: TeamApplyDto,
    admin: AuthenticatedUser,
  ): Promise<TeamApplyResultDto> {
    const { operation, input } = request;
    const errors = checkTeamInput(operation, input);
    if (errors.length) throw new BadRequestException(errors);
    const [payload, signature, digest, extra] =
      request.confirmationToken.split('.');
    if (
      !payload ||
      !signature ||
      !/^[a-f0-9]{64}$/.test(digest ?? '') ||
      extra !== undefined
    )
      throw new BadRequestException(invalidConfirmation);
    const { confirmationId } = this.confirmation.verify(
      `${payload}.${signature}`,
      this.binding(request, admin, digest),
    );
    await this.userRepository.consumeConfirmation(
      confirmationId,
      operation,
      admin.employeeId ?? null,
    );
    const context = await this.repository.load(operation, input);
    const plan = planTeam(operation, input, context);
    if (this.digest(plan) !== digest) throw new ConflictException(planChanged);

    const team = await this.applyTeam(plan, admin.supabaseUserId);
    const filas: TeamApplyResultDto['filas'] = [];
    for (const row of plan.filas) {
      const result: TeamApplyResultDto['filas'][number] = {
        persona: row.persona,
        correo: row.correo,
        aplicados: [],
        avisos: [...row.avisos],
      };
      filas.push(result);
      try {
        if (row.remove) {
          const removed = await this.teams.removeMember(
            team.id,
            row.remove.employeeId,
            admin.supabaseUserId,
            row.remove.remainingTeamIds,
          );
          result.aplicados.push(
            removed.movedToPool
              ? 'Se quitó y pasó al Pool de Vacaciones'
              : 'Se quitó del equipo',
          );
        }
        let employeeId = row.employeeId;
        for (const step of row.steps) {
          const { operation, plan, context } = await this.prepareStep(
            step,
            team.id,
            employeeId,
          );
          const output = await this.users.execute(
            operation,
            plan,
            context,
            admin,
          );
          if (output.estado === 'cargo de origen cerrado, movimiento fallido')
            result.aplicados.push(
              'Se cerró el cargo de Scrum Master del equipo de origen',
            );
          if (
            output.estado === 'aplicado' ||
            output.estado === 'creada' ||
            output.estado === 'creada, correo no enviado'
          ) {
            if (operation === 'user_role') {
              result.aplicados.push(
                `Cambió al rol ${(plan.input as RoleRow).rol}`,
              );
            } else if (operation === 'user_move') {
              const source = plan.resolvedMove?.sourceTeamId;
              result.aplicados.push(
                source
                  ? `Se movió desde ${context.teams.get(source)?.name ?? source}`
                  : 'Se incorporó al equipo',
              );
            } else if (operation === 'user_create') {
              result.aplicados.push(
                `Se creó a ${row.persona} como ${(plan.input as CreateRow).rol}`,
              );
            } else {
              result.aplicados.push(
                `Se designó como ${(plan.input as DesignateRow).rol}`,
              );
            }
            if (output.detalle) result.avisos.push(output.detalle);
            if (output.estado === 'creada, correo no enviado')
              result.avisos.push('Reenvía el correo de acceso desde Usuarios');
            // La designación de un alta vuelve a leer su identidad después de crearla.
            if (operation === 'user_create') {
              const next = row.steps.find(
                ({ operation }) => operation === 'leader_designate',
              );
              if (next) {
                const updated = await this.repository.userContext(
                  [plan.input.correo],
                  [team.id],
                );
                const created = updated.people.get(plan.input.correo);
                if (!created?.id || !created.teamIds.includes(team.id))
                  throw new ConflictException(
                    'No se pudo verificar el alta para designar el cargo',
                  );
                employeeId = created.id;
              }
            }
          } else {
            result.error = output.detalle ?? 'No se pudo aplicar el paso';
            break;
          }
        }
      } catch (error) {
        result.error =
          error instanceof HttpException
            ? error.message
            : 'No se pudo aplicar el cambio de esta persona';
      }
      if (result.error)
        result.reintentar = `Revisa los pasos pendientes de ${row.persona} y genera otra vista previa con editar_equipo para ${team.id}`;
    }
    return { equipo_id: team.id, resumen: team.summary, filas };
  }

  private async applyTeam(
    plan: TeamPlan,
    createdBy: string,
  ): Promise<{ id: string; summary: string }> {
    const change = plan.mutation;
    if (change?.kind === 'create') {
      try {
        const created = await this.data.createTeamWithProject(change.input);
        if (!created.teamId)
          throw new InternalServerErrorException(
            'El equipo se creó sin devolver su UUID',
          );
        return {
          id: created.teamId,
          summary: `Se creó el equipo ${created.name} con su proyecto`,
        };
      } catch (error) {
        if (error instanceof HttpException) throw error;
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'PT409'
        )
          throw new ConflictException(
            'El nombre del equipo o el cliente cambió. Genera otra vista previa',
          );
        throw (
          teamExceptionFromSupabase(error) ??
          new InternalServerErrorException('No se pudo crear el equipo')
        );
      }
    }
    const team = plan.team!;
    if (change?.kind === 'rename') {
      const renamed = await this.teams.rename(team.id, change.name);
      return {
        id: team.id,
        summary: `El equipo ${team.name} ahora se llama ${renamed.name}`,
      };
    }
    if (change?.kind === 'status') {
      const updated = await this.teams.setStatus(
        team.id,
        change.status,
        createdBy,
      );
      const pool = updated.movedToPool.map(({ name }) => name).join(', ');
      const status = updated.status === 'active' ? 'activo' : 'inactivo';
      return {
        id: team.id,
        summary: `${updated.name} está ${status}.${pool ? ` Pasaron al Pool de Vacaciones: ${pool}` : ''}`,
      };
    }
    return { id: team.id, summary: plan.resumen };
  }

  private async prepareStep(
    step: TeamUserStep,
    teamId: string,
    employeeId?: string,
  ) {
    const raw = step.plan.input;
    const operation = step.operation;
    const correo = normalizeEmail(raw.correo);
    const context = await this.repository.userContext([correo], [teamId]);
    const person = context.people.get(correo);
    if (
      operation !== 'user_create' &&
      (!employeeId ||
        person?.id !== employeeId ||
        context.ambiguousEmails.has(correo))
    )
      throw new ConflictException('La persona cambió desde la vista previa');
    if ('role' in step && person?.role !== step.role)
      throw new ConflictException('El rol cambió antes de aplicar el paso');
    const expected = step.plan.resolvedDesignation;
    let plan: PlannedRow<UserAdminInput>;
    if (operation === 'user_create') {
      plan = planCreate(
        [
          {
            ...(raw as CreateRow),
            equipo_id: teamId,
            designar_como_lider: false,
          },
        ],
        context,
      )[0];
    } else if (operation === 'user_role') {
      const currentRole =
        person!.roleForChange === undefined
          ? person!.role
          : person!.roleForChange;
      if (currentRole !== step.previousRole)
        throw new ConflictException('El rol cambió desde la vista previa');
      // La RPC vuelve a verificar que la persona no tenga un cargo vigente.
      plan = planRole(raw as RoleRow, context, undefined, false);
    } else if (operation === 'user_move') {
      const input = { ...(raw as MoveRow), equipo_destino_id: teamId };
      plan = planMove(input, context, {
        allowNoSource: true,
        deferDesignation: true,
        allowExistingDestination: Boolean(
          input.equipo_origen_id &&
          context.teams.get(input.equipo_origen_id)?.code === POOL_TEAM_CODE,
        ),
      });
      if (
        JSON.stringify(plan.resolvedMove) !==
        JSON.stringify(step.plan.resolvedMove)
      )
        throw new ConflictException(
          'El origen o el cargo cambió desde la vista previa',
        );
    } else {
      plan = planDesignate(
        { ...(raw as DesignateRow), equipo_id: teamId },
        context,
      );
      if (
        plan.resolvedMove ||
        plan.resolvedDesignation?.expectedLeaderId !==
          expected?.expectedLeaderId
      )
        throw new ConflictException(
          'La membresía o el líder cambió desde la vista previa',
        );
    }
    if (plan.errors.length) throw new ConflictException(plan.errors.join('. '));
    if (plan.noop)
      throw new ConflictException(
        'El paso ya no produciría el cambio previsto',
      );
    return { operation, plan, context };
  }

  private digest(plan: TeamPlan) {
    return createHash('sha256').update(canonicalJson(plan)).digest('hex');
  }

  private binding(
    { operation, input }: TeamPreviewDto,
    admin: AuthenticatedUser,
    digest: string,
  ) {
    return {
      operation,
      employeeId: admin.supabaseUserId,
      target:
        operation === 'team_create'
          ? normalizeName(input.nombre!)
          : input.equipo_id!.toLowerCase(),
      content: { input, plan: digest },
    };
  }

  private issue(
    request: TeamPreviewDto,
    admin: AuthenticatedUser,
    plan: TeamPlan,
  ) {
    const digest = this.digest(plan);
    const issued = this.confirmation.issue(
      this.binding(request, admin, digest),
    );
    return { ...issued, token: `${issued.token}.${digest}` };
  }
}
