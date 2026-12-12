import type { ProjectProgress } from '@ntasks/domain';
import { cn } from '../../lib/utils';

export function SegmentedProgress({
  progress,
  label = 'Task progress',
  className,
}: {
  progress: ProjectProgress;
  label?: string;
  className?: string;
}) {
  const { done, inProgress = 0, blocked = 0, total } = progress;
  const remaining = total - done - inProgress - blocked;
  const segments = [
    { count: done, color: 'bg-done', status: 'done' },
    { count: inProgress, color: 'bg-accent', status: 'in progress' },
    { count: blocked, color: 'bg-block', status: 'blocked' },
    { count: remaining, color: 'bg-border', status: 'remaining' },
  ].filter(({ count }) => count > 0);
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
