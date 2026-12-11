import { TabLinks } from '../components/ui/choice';
import { usePaths } from '../lib/paths';

export function ActivityNavigation({ current }: { current: 'now' | 'recent' }) {
  const paths = usePaths();
  return (
    <div className="border-b border-border px-4 py-1.5 sm:px-6">
      <TabLinks
        label="Activity views"
        items={[
          { to: paths.activity, label: 'Now', current: current === 'now' },
          { to: paths.activityRecent, label: 'Recent', current: current === 'recent' },
        ]}
      />
    </div>
  );
}
