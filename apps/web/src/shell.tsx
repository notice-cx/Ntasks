import { DesignGallery, NtasksApp } from '@notice-cx/ntasks-ui';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';

/** Pages that once had addresses outside /tasks; a link to an old address still opens its page. */
const MOVED = {
  live: '/tasks/live',
  projects: '/tasks/settings/areas',
  areas: '/tasks/settings/areas',
  members: '/tasks/members',
  settings: '/tasks/settings',
};

/**
 * The web app uses the Worker's session cookie, with workspace pages under
 * /tasks and Area pages under /areas. The gallery is at /design.
 */
export function Shell() {
  return (
    <Routes>
      <Route path="/design" element={<DesignGallery />} />
      {Object.entries(MOVED).map(([page, to]) => (
        <Route key={page} path={`/${page}`} element={<Moved to={to} />} />
      ))}
      <Route path="*" element={<NtasksApp areaBasePath="/areas" homeAtRoot />} />
    </Routes>
  );
}

function Moved({ to }: { to: string }) {
  const { search, hash, state } = useLocation();
  return <Navigate to={{ pathname: to, search, hash }} state={state} replace />;
}
