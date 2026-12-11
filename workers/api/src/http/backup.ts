/**
 * GET /api/backup: the whole task store, page by page, for a backup
 * (docs/api.md). The store reads each page (store/backup.ts); this route
 * takes the page token and answers the page, or why it was refused.
 */
import { BACKUP_FORMAT, isBackupFormat } from '@ntasks/domain';
import type { RouteContext } from '../api.ts';
import { invalidRequest, json, queryOf } from './respond.ts';

export async function backupRoute(context: RouteContext, url: URL): Promise<Response> {
  const { page, format } = queryOf(url, ['page', 'format']);
  if (format !== undefined && !isBackupFormat(format)) invalidRequest('unknown backup format');
  if (format !== BACKUP_FORMAT)
    return json(
      {
        error: 'backup_format_upgrade_required',
        detail: `Update the Ntasks backup tool or request format=${BACKUP_FORMAT} for a complete export.`,
      },
      409,
    );
  const answer = await context.backup(page ?? null);
  if (!answer.ok) return json({ error: answer.error, detail: answer.detail }, answer.status);
  return json(answer.page);
}
