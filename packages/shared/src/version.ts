/**
 * Single source of truth for the app's version: the global footer shows it and each node reports it on Admin > Cluster.
 * The pre-commit hook raises the minor number on every commit, so only a major bump is edited by hand (CLAUDE.md "## Version").
 */
export const APP_VERSION = "v1.43";
