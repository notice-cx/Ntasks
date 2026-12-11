/**
 * GET /api/backup: the whole task store, page by page, for a backup
 * (docs/api.md). The store reads each page (store/backup.ts); this route
 * takes the page token and answers the page, or why it was refused.
 */
import { BACKUP_FORMAT, isBackupFormat, legacyBackupPage } from '@ntasks/domain';
import type { RouteContext } from '../api.ts';
import { invalidRequest, json, queryOf } from './respond.ts';

export async function backupRoute(context: RouteContext, url: URL): Promise<Response> {
  const { page, format } = queryOf(url, ['page', 'format']);
  if (format !== undefined && !isBackupFormat(format)) invalidRequest('unknown backup format');
  const answer = await context.backup(page ?? null);
  if (!answer.ok) return json({ error: answer.error, detail: answer.detail }, answer.status);
  return json(format === BACKUP_FORMAT ? answer.page : legacyBackupPage(answer.page));
}
