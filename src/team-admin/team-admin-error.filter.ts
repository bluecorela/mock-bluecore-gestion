import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';

@Catch(HttpException)
export class TeamAdminErrorFilter implements ExceptionFilter<HttpException> {
  catch(exception: HttpException, host: ArgumentsHost): void {
    const statusCode = exception.getStatus();
    const body = exception.getResponse();
    const code =
      typeof body === 'object' &&
      'code' in body &&
      typeof body.code === 'string'
        ? body.code
        : HttpStatus[statusCode];
    const detail =
      typeof body === 'object' && 'message' in body ? body.message : body;
    const message = Array.isArray(detail)
      ? detail.join('. ')
      : typeof detail === 'string'
        ? detail
        : exception.message;
    host.switchToHttp().getResponse<Response>().status(statusCode).json({
      code,
      message,
      statusCode,
    });
  }
}
