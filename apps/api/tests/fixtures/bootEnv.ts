/**
 * Child-process entry point for env.test.ts. Does nothing but run the validator, so
 * the exit code and stderr are entirely attributable to loadEnv.
 */
import { loadEnv } from '../../src/env.js';

loadEnv();
process.exit(0);
