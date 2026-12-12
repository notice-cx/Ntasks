import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTasksApi } from '../api/context';
import { usePaths } from '../lib/paths';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Button } from '../components/ui/button';
import { PlanningClosedWork, PlanningVerification } from './AreaOverviewSections';

/** Projects explicitly designated in the Area. All other work remains in its task queue. */
export function AreaProjects({ area }: { area: string }) {
  const paths = usePaths();
  const api = useTasksApi();
  const read = useInfiniteQuery({
    queryKey: ['tasks', area, 'projects'],
    queryFn: ({ pageParam, signal }) => api.listProjects!(area, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
    enabled: !!api.listProjects,
  });
  const projects = read.data?.pages.flatMap((page) => page.projects) ?? [];
  const open = projects.filter((project) => project.status !== 'closed');
  const active = open.filter((project) => !project.progress.needsVerification);
  const verification = open.filter((project) => project.progress.needsVerification);
  const closed = projects.filter((project) => project.status === 'closed');
  return (
    <div className="grid gap-4">
      {(active.length > 0 || read.isPending) && (
        <section aria-label="Projects">
          <h2 className="mt-0 mb-3 text-heading font-semibold text-ink">Projects</h2>
          {read.isPending ? (
            <PageSkeleton shape="list" />
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {active.map((project) => (
                <li key={project.id}>
                  <Link
                    to={paths.boundedProject(area, project.id)}
                    className="flex min-h-14 items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold [overflow-wrap:anywhere]">{project.title}</span>
                      <span className="nums text-meta text-ink-3">
                        {project.id} ·{' '}
                        {project.progress.total === 0
                          ? 'No delivery tasks'
                          : `${project.progress.done} of ${project.progress.total} tasks done`}
                      </span>
                    </div>
                    <ArrowRight size={16} aria-hidden className="shrink-0 text-ink-3" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <PlanningVerification area={area} projects={verification} />
      <PlanningClosedWork area={area} projects={closed} />
      {read.isError ? (
        <ReadFailed
          title="Couldn’t load Projects"
          error={read.error}
          retrying={read.isFetching}
          onRetry={() => void (read.isFetchNextPageError ? read.fetchNextPage() : read.refetch())}
        />
      ) : read.hasNextPage ? (
        <Button size="sm" onClick={() => void read.fetchNextPage()} disabled={read.isFetchingNextPage}>
          Show more Projects
        </Button>
      ) : (
        !read.isPending && projects.length === 0 && <p className="text-label text-ink-3">No Projects in this Area.</p>
      )}
    </div>
  );
}
