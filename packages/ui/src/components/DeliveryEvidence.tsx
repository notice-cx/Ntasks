import { httpUrl } from '../lib/custom-fields';
import { pullRequestName } from '../lib/format';

/** The source reported for a delivery result. A commit can stand alone when no repository URL was recorded. */
export function DeliveryEvidence({
  pullRequest,
  commit,
  source,
}: {
  pullRequest: string | null;
  commit: string | null;
  source?: string | undefined;
}) {
  const pr = httpUrl(pullRequest ?? '');
  if (pr !== null) {
    return (
      <a
        href={pr}
        target="_blank"
        rel="noreferrer"
        className="min-w-0 rounded-sm wrap-anywhere text-accent-text no-underline hover:underline focus-visible:outline-2 focus-visible:outline-accent"
      >
        {pullRequestName(pr)}
      </a>
    );
  }
  if (!commit) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
      {source ? <span className="wrap-anywhere">{source}</span> : null}
      <code title={commit} className="font-mono">
        <span className="sr-only">Commit </span>
        {commit.slice(0, 7)}
      </code>
    </span>
  );
}
