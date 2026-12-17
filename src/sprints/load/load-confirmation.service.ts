import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { sprintErrorException } from '../sprint-error-codes';
import { canonicalJson } from './canonical-json';

import type { UserAdminOperation } from '../../user-admin/user-admin.types';

export type LoadOperation =
  | 'stories_bulk'
  | 'sprint_create'
  | 'story_update'
  | 'team_create'
  | 'team_edit'
  | UserAdminOperation;

type LoadInput = {
  operation: LoadOperation;
  employeeId: string;
  target: string;
  content: unknown;
  plan?: unknown;
  displayNumber?: number;
};

const invalidMessage =
  'La confirmación no es válida o venció; genera la vista previa de nuevo';
const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

@Injectable()
export class LoadConfirmationService {
  private readonly secret: string;

  constructor(config: ConfigService) {
    const secret = config.get<string>('LOAD_CONFIRMATION_SECRET')?.trim();
    if (secret) {
      this.secret = secret;
    } else {
      if (config.get<string>('NODE_ENV') === 'production') {
        throw new Error(
          'LOAD_CONFIRMATION_SECRET must have at least 32 characters',
        );
      }
      this.secret = randomBytes(32).toString('hex');
      new Logger(LoadConfirmationService.name).warn(
        'LOAD_CONFIRMATION_SECRET no definido; los tokens no sobreviven a un reinicio',
      );
    }
  }

  issue(input: LoadInput): { token: string; expiresAt: string } {
    let hash: string;
    let planHash: string | undefined;
    try {
      hash = this.hash(input.content);
      if (input.plan !== undefined) planHash = this.hash(input.plan);
    } catch {
      throw new BadRequestException('El contenido de la carga no es válido');
    }
    const exp = Date.now() + 10 * 60 * 1000;
    const part = Buffer.from(
      JSON.stringify({
        v: 1,
        id: randomUUID(),
        op: input.operation,
        sub: input.employeeId,
        target: input.target,
        hash,
        planHash,
        displayNumber: input.displayNumber,
        exp,
      }),
    ).toString('base64url');
    return {
      token: `${part}.${this.signature(part).toString('base64url')}`,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  verify(
    token: string,
    expected: LoadInput,
    withDisplayNumber?: (displayNumber: number) => unknown,
  ): { confirmationId: string; displayNumber?: number } {
    let confirmation: { confirmationId: string; displayNumber?: number };
    let planHash: unknown;
    try {
      if (typeof token !== 'string') throw new Error();
      const parts = token.split('.');
      if (parts.length !== 2) throw new Error();
      const [part, signature] = parts;
      const received = this.decode(signature);
      const actual = this.signature(part);
      if (
        received.length !== actual.length ||
        !timingSafeEqual(received, actual)
      ) {
        throw new Error();
      }
      const payload: unknown = JSON.parse(this.decode(part).toString('utf8'));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error();
      }
      const p = payload as Record<string, unknown>;
      if (
        p.v !== 1 ||
        typeof p.id !== 'string' ||
        !uuidV4.test(p.id) ||
        typeof p.op !== 'string' ||
        ![
          'stories_bulk',
          'sprint_create',
          'story_update',
          'user_create',
          'user_role',
          'user_move',
          'leader_designate',
          'team_create',
          'team_edit',
        ].includes(p.op) ||
        typeof p.sub !== 'string' ||
        typeof p.target !== 'string' ||
        typeof p.hash !== 'string' ||
        !/^[0-9a-f]{64}$/.test(p.hash) ||
        typeof p.exp !== 'number' ||
        !Number.isSafeInteger(p.exp) ||
        p.exp <= Date.now() ||
        p.op !== expected.operation ||
        p.sub !== expected.employeeId ||
        p.target !== expected.target ||
        (p.displayNumber !== undefined &&
          (typeof p.displayNumber !== 'number' ||
            !Number.isInteger(p.displayNumber) ||
            p.displayNumber < 1))
      ) {
        throw new Error();
      }
      const displayNumber = p.displayNumber;
      const content =
        withDisplayNumber && displayNumber !== undefined
          ? withDisplayNumber(displayNumber)
          : expected.content;
      if (p.hash !== this.hash(content)) throw new Error();
      planHash = p.planHash;
      confirmation = {
        confirmationId: p.id,
        ...(displayNumber !== undefined && { displayNumber }),
      };
    } catch {
      throw new BadRequestException(invalidMessage);
    }
    if (expected.plan !== undefined && planHash !== this.hash(expected.plan)) {
      throw sprintErrorException('LOAD_PREVIEW_CHANGED');
    }
    return confirmation;
  }

  private hash(content: unknown): string {
    return createHash('sha256').update(canonicalJson(content)).digest('hex');
  }

  private signature(part: string): Buffer {
    return createHmac('sha256', this.secret).update(part).digest();
  }

  private decode(part: string): Buffer {
    if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error();
    const decoded = Buffer.from(part, 'base64url');
    if (decoded.toString('base64url') !== part) throw new Error();
    return decoded;
  }
}

export function requireStoryLoadToken(dto: {
  confirmationToken?: string;
}): string {
  if (!dto.confirmationToken)
    throw new BadRequestException(
      'Falta confirmationToken; genera la vista previa primero',
    );
  return dto.confirmationToken;
}
