import { Client } from 'pg';
import { createServer } from 'node:net';

/**
 * Container readiness, done properly.
 *
 * None of the built-in Testcontainers strategies is correct for PostgreSQL here:
 *
 *   - forListeningPorts() returns as soon as the port is bound, which happens before
 *     the server answers queries ("the database system is starting up").
 *   - forSuccessfulCommand('pg_isready') runs INSIDE the container over the Unix
 *     socket, so it succeeds against the temporary server initdb runs on first boot.
 *     The entrypoint then shuts that down to start the real one, terminating whatever
 *     connected in between — surfacing as "Connection terminated unexpectedly".
 *   - forLogMessage(/ready to accept connections/, 2) is right for a first boot, where
 *     the line appears twice, but times out on a restart, where it appears once.
 *
 * Connecting from outside over TCP and running a query is the only check that means
 * what it claims, and it is equally valid for start and for restart.
 */
export async function waitForPostgres(config: {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}): Promise<void> {
  const deadline = Date.now() + 90_000;
  let lastError: unknown;

  while (Date.now() < deadline) {
    const probe = new Client({ ...config, connectionTimeoutMillis: 2_000 });
    try {
      await probe.connect();
      await probe.query('SELECT 1');
      await probe.end();
      return;
    } catch (err) {
      lastError = err;
      await probe.end().catch(() => {});
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  throw new Error(`PostgreSQL never became ready: ${(lastError as Error)?.message}`);
}

/**
 * Asks the OS for a free port, then releases it for the container to claim.
 *
 * Needed because Testcontainers' dynamic mapping is not stable across a restart:
 * Docker releases the ephemeral binding on stop and picks a different one on start
 * (measured: 32798 -> 32799). A connection string built once would then point at a
 * port nothing listens on.
 */
export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}
