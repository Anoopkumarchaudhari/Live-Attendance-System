import fp from 'fastify-plugin';
import { silentAlerter, type Alerter } from '../services/alert.service.js';
import type { Metrics } from '../services/metrics.service.js';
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

async function plugin(
  fastify: FastifyInstance,
  opts: { alerter?: Alerter; metrics?: Metrics } = {},
): Promise<void> {
  const alerter = opts.alerter ?? silentAlerter;
  const metrics = opts.metrics;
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

    /*
     * A 5xx IS THE ONLY THING WORTH WAKING SOMEBODY FOR. A 4xx is the client being told
     * no, which is the API working; alerting on those would bury the one that means the
     * server is broken.
     *
     * The method and route are enough to find it in the log — the route PATTERN, not the
     * URL, so an id never crosses to a third party and one broken endpoint groups into
     * one alert rather than one per record.
     */
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status >= 500) {
      /*
       * COUNTED AS WELL AS ANNOUNCED, and the two answer different questions. The alert
       * says "it is broken now" and is capped at twelve an hour so a dead database cannot
       * flood the channel; the counter is uncapped and says how often and where, which is
       * the question somebody has after the third alert rather than during the first.
       */
      metrics?.countServerError(request.routeOptions?.url ?? request.url);

      alerter.fire({
        title: `${request.method} ${request.routeOptions?.url ?? request.url} failed`,
        detail: error instanceof Error ? error.message : 'Unknown error',
      });
    }

    return reply.status(status).send({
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
