// Compares the search index with one filled from the tasks as they are now,
// so a write that left an entry behind shows, whichever write it was.
import { runInDurableObject } from 'cloudflare:test';
import { store } from './store.ts';

const COLUMNS = 'scope, id, title, labels, description, acceptance, notes, design, comments';

/** The words the index holds that the tasks do not, and the words it lacks, each as task: column: word. Empty when it is current. */
export async function indexDrift(): Promise<readonly string[]> {
  return runInDurableObject(store(), (_instance, state) => {
    const { sql } = state.storage;
    sql.exec(`CREATE VIRTUAL TABLE fresh_search USING fts5(${COLUMNS},
      content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2')`);
    sql.exec(`INSERT INTO fresh_search (rowid, ${COLUMNS}) SELECT * FROM task_search_text`);
    sql.exec('CREATE VIRTUAL TABLE held_words USING fts5vocab(task_search, instance)');
    sql.exec('CREATE VIRTUAL TABLE fresh_words USING fts5vocab(fresh_search, instance)');
    const differ = (word: string, from: string, against: string) =>
      sql
        .exec<{ line: string }>(
          `SELECT '${word} ' || coalesce((SELECT id FROM tasks WHERE rowid = doc), doc) || ': ' || col || ': ' || term AS line
           FROM (SELECT DISTINCT doc, col, term FROM (SELECT * FROM ${from} EXCEPT SELECT * FROM ${against}))`,
        )
        .toArray()
        .map(({ line }) => line);
    const lines = [...differ('holds', 'held_words', 'fresh_words'), ...differ('lacks', 'fresh_words', 'held_words')];
    for (const table of ['held_words', 'fresh_words', 'fresh_search']) sql.exec(`DROP TABLE ${table}`);
    return lines;
  });
}
