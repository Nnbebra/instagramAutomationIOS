import path from 'node:path';

/** Shared persistent data directory for SQLite-backed project services. */
export function resolveProjectDataDirectory(): string {
  const configured = process.env.TRAFFIC_AUTOMATION_DATA_DIRECTORY?.trim();
  return path.resolve(configured || path.join(process.cwd(), 'data'));
}
