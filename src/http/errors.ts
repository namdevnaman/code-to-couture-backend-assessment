import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    requestId: string;
  };
}

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class RateLimitError extends AppError {
  constructor() {
    super(429, 'RATE_LIMITED', 'Too many write requests.');
    this.name = 'RateLimitError';
  }
}

export function errorEnvelope(code: string, message: string, requestId: string): ErrorEnvelope {
  return { error: { code, message, requestId } };
}

function sendError(reply: FastifyReply, request: FastifyRequest, statusCode: number, code: string, message: string): void {
  reply.code(statusCode).send(errorEnvelope(code, message, request.id));
}

type ValidationIssue = {
  instancePath?: string;
  message?: string;
};

function validationMessage(error: FastifyError): string {
  const issues = (error.validation ?? []) as ValidationIssue[];
  const first = issues[0];
  if (!first) return 'The request failed validation.';
  const context = (error as FastifyError & { validationContext?: string }).validationContext ?? 'request';
  const path = first.instancePath ? `${context}${first.instancePath}` : context;
  return `${path} ${first.message ?? 'is invalid'}.`;
}

/**
 * Central error mapping. Every failure leaves through this handler with the
 * same envelope and never exposes stack traces or database details.
 */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    sendError(reply, request, 404, 'ROUTE_NOT_FOUND', 'The requested route does not exist.');
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) {
      sendError(reply, request, error.statusCode, error.code, error.message);
      return;
    }

    if (error.validation) {
      sendError(reply, request, 400, 'VALIDATION_ERROR', validationMessage(error));
      return;
    }

    switch (error.code) {
      case 'FST_ERR_CTP_INVALID_JSON_BODY':
      case 'FST_ERR_CTP_EMPTY_JSON_BODY':
        sendError(reply, request, 400, 'VALIDATION_ERROR', 'Request body must be valid JSON.');
        return;
      case 'FST_ERR_CTP_BODY_TOO_LARGE':
        sendError(reply, request, 413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
        return;
      case 'FST_ERR_CTP_INVALID_MEDIA_TYPE':
        sendError(reply, request, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json.');
        return;
      default:
        break;
    }

    if (typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
      sendError(reply, request, 400, 'VALIDATION_ERROR', 'The request could not be processed.');
      return;
    }

    request.log.error({ err: error }, 'Unhandled request error');
    sendError(reply, request, 500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
  });
}
