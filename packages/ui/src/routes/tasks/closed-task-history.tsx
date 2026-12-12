import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';

const PREVIEW_SIZE = 5;

export function useClosedTaskHistory({
  count,
  hasMore,
  fetching,
  failed,
  fetchMore,
}: {
  count: number;
  hasMore: boolean;
  fetching: boolean;
  failed: boolean;
  fetchMore: (options: { cancelRefetch: false }) => Promise<unknown>;
}) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    // Keep filling the preview or expanded history as each bounded page arrives.
    if (hasMore && !fetching && !failed && (expanded || count < PREVIEW_SIZE)) {
      void fetchMore({ cancelRefetch: false });
    }
  }, [count, expanded, failed, fetchMore, fetching, hasMore]);

  return {
    limit: expanded ? count : PREVIEW_SIZE,
    toggle:
      expanded || count > PREVIEW_SIZE || (count === PREVIEW_SIZE && hasMore)
        ? { expanded, setExpanded, loading: hasMore && fetching }
        : null,
  };
}

export function ClosedTaskToggle({
  toggle,
  listId,
  className,
}: {
  toggle: ReturnType<typeof useClosedTaskHistory>['toggle'];
  listId: string;
  className?: string;
}) {
  if (!toggle) return null;
  const { expanded, setExpanded, loading } = toggle;
  return (
    <div className={className}>
      <Button
        type="button"
        size="sm"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded ? 'Show less' : 'Show all'}
      </Button>
      {expanded && loading && (
        <span className="ms-2 text-meta text-ink-3" role="status">
          Loading closed tasks…
        </span>
      )}
    </div>
  );
}
