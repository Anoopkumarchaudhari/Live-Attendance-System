/**
 * One lint run for the whole monorepo.
 *
 * The shared config already scopes its project-specific rules by file glob
 * (`**\/src/routes/**`, `**\/src/services/**`), so splitting this per package would
 * duplicate the eslint dependency into every workspace for no added coverage.
 */
export { default } from '@liveattendance/config/eslint';
