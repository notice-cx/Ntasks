type GrantAreaColumn = 'project_id' | 'area_id';

const MISSING_LEGACY_COLUMN =
  /(?:no such column: g\.project_id|table access_(?:agent|service)_grants has no column named project_id)\b/u;

/**
 * D1 migrations are applied before the replacement Worker starts. The
 * current Worker can use the renamed column during that window. Each write
 * uses a D1 batch, so a column error rolls back the entire write before retry.
 */
export async function withGrantAreaColumn<T>(query: (column: GrantAreaColumn) => Promise<T>): Promise<T> {
  try {
    return await query('project_id');
  } catch (error) {
    if (!(error instanceof Error) || !MISSING_LEGACY_COLUMN.test(error.message)) throw error;
    return query('area_id');
  }
}
