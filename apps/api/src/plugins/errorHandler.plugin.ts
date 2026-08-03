import fp from 'fastify-plugin';
import { ZodError } from 'zod';
import type { FastifyInstance } from 'fastify';

/**
 * One error envelope for the whole API: { error: { code, message, details? } }.
 * Codes are SCREAMING_SNAKE and every user-facing message says what to do next.
 */

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** PostgreSQL SQLSTATEs that mean something specific to a user. */
const PG_CODES: Record<string, { status: number; code: string; message: string }> = {
  '23505': {
    status: 409,
    code: 'ALREADY_EXISTS',
    message: 'That record already exists. Refresh and check before trying again.',
  },
  '23514': {
    status: 400,
    code: 'CONSTRAINT_VIOLATION',
    message: 'One of the values is outside the allowed range. Check the form and try again.',
  },
  '23P01': {
    status: 409,
    code: 'OVERLAPPING_LEAVE',
    message: 'This person already has approved leave covering one of those days.',
  },
  '42501': {
    status: 403,
    code: 'NOT_PERMITTED',
    message: 'You do not have permission to do that.',
  },
  '57014': {
    status: 503,
    code: 'STATEMENT_TIMEOUT',
    message: 'That took too long to run. Narrow the date range and try again.',
  },
};

async function plugin(fastify: FastifyInstance): Promise<void> {
  fastify.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some of the values sent are not valid. Correct them and try again.',
          details: {
            issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          },
        },
      });
    }

    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({
        error: { code: error.code, message: error.message, details: error.details },
      });
    }

    // Fastify 5 types the handler's error as `unknown`, and useUnknownInCatchVariables
    // is on, so anything past the instanceof narrowings needs an explicit shape. This
    // is also honest about reality: what arrives here can be any thrown value.
    const err = error as { code?: string; validation?: unknown; statusCode?: number };

    const mapped = err.code ? PG_CODES[err.code] : undefined;
    if (mapped) {
      request.log.warn({ pgCode: err.code, err: error }, 'database rejected the statement');
      return reply
        .status(mapped.status)
        .send({ error: { code: mapped.code, message: mapped.message } });
    }

    if (err.validation) {
      return reply.status(400).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: 'Some of the values sent are not valid. Correct them and try again.',
        },
      });
    }

    // Log the real error; return nothing about it. Stack traces and driver messages
    // leak schema details, and secrets are never logged in full anywhere.
    request.log.error({ err: error }, 'unhandled error');
    return reply.status(err.statusCode && err.statusCode < 500 ? err.statusCode : 500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong on our side. Try again in a moment.',
      },
    });
  });

  fastify.setNotFoundHandler((_request, reply) =>
    reply.status(404).send({
      error: { code: 'NOT_FOUND', message: 'That endpoint does not exist. Check the URL.' },
    }),
  );
}

export const errorHandlerPlugin = fp(plugin, { name: 'error-handler', fastify: '5.x' });
