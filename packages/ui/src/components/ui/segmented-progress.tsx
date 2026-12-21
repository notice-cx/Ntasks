import type { ProjectProgress } from '@ntasks/domain';
import { formatInt } from '../../lib/format';
import { cn } from '../../lib/utils';
import { StatusMark } from './symbols';

function progressSegments({ done, inProgress = 0, waiting = 0, blocked = 0, total }: ProjectProgress) {
  return [
    { count: done, color: 'bg-done', status: 'done', mark: 'done' },
    { count: inProgress, color: 'bg-accent', status: 'in progress', mark: 'in-progress' },
    { count: waiting, color: 'bg-wait', status: 'waiting for you', mark: 'waiting' },
    { count: blocked, color: 'bg-block', status: 'blocked', mark: 'blocked' },
    {
      count: total - done - inProgress - waiting - blocked,
      color: 'bg-border',
      status: 'remaining',
      mark: 'open',
    },
  ] as const;
}

export function ProjectProgressLabels({
  progress,
  hideDone = false,
  className,
}: {
  progress: ProjectProgress;
  hideDone?: boolean;
  className?: string;
}) {
  const segments = progressSegments(progress).filter(({ count, mark }) => count > 0 && (!hideDone || mark !== 'done'));
  if (segments.length === 0) return null;
  return (
    <ul className={cn('nums m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-meta text-ink-2', className)}>
      {segments.map(({ count, status, mark }) => (
        <li key={mark} className="flex items-center gap-1.5">
          <StatusMark status={mark} size={14} label={null} />
          {formatInt(count)} {status}
        </li>
      ))}
    </ul>
  );
}

export function SegmentedProgress({
  progress,
  label = 'Task progress',
  className,
}: {
  progress: ProjectProgress;
  label?: string;
  className?: string;
}) {
  const { done, total } = progress;
  const segments = progressSegments(progress).filter(({ count }) => count > 0);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={done}
      aria-valuemin={0}
      aria-valuemax={Math.max(1, total)}
      aria-valuetext={
        total === 0
          ? 'No delivery tasks'
          : [
              `${done} of ${total} done`,
              ...segments.slice(done ? 1 : 0).map(({ count, status }) => `${count} ${status}`),
            ].join(', ')
      }
      className={cn('flex h-[5px] w-full gap-px overflow-hidden rounded-full bg-border', className)}
    >
      {segments.map(({ count, color }) => (
        <span aria-hidden key={color} className={cn('basis-0', color)} style={{ flexGrow: count }} />
      ))}
    </div>
  );
}
