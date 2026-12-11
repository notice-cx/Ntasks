// What a sender's project grants allow: the owner reaches every project, and
// any other sender only the projects it was granted, where a read grant does
// not allow changes.
import type { AreaId } from '@ntasks/domain';
import { describe, expect, it } from 'vitest';
import { mayReachArea, reachable, SCOPES, type Principal } from '../src/auth.ts';

const sender = (areas: Principal['areas']): Principal => ({
  id: 'p',
  name: 'agent',
  scopes: [SCOPES.read, SCOPES.write],
  areas,
});

const a = 'a' as AreaId;
const b = 'b' as AreaId;
const c = 'c' as AreaId;

describe('mayReachArea', () => {
  it('lets the owner read and change every project', () => {
    expect([mayReachArea(sender('all'), c), mayReachArea(sender('all'), c, 'write')]).toEqual([true, true]);
  });

  it('lets a read grant read but not change, and a write grant do both', () => {
    const granted = sender(
      new Map([
        [a, 'read'],
        [b, 'write'],
      ]),
    );
    expect([mayReachArea(granted, a), mayReachArea(granted, a, 'write')]).toEqual([true, false]);
    expect([mayReachArea(granted, b), mayReachArea(granted, b, 'write')]).toEqual([true, true]);
    expect([mayReachArea(granted, c), mayReachArea(granted, c, 'write')]).toEqual([false, false]);
  });

  it('keeps the reachable projects in their order', () => {
    const projects = [c, a, b].map((id) => ({ id }));
    expect(
      reachable(
        sender(
          new Map([
            [b, 'read'],
            [c, 'write'],
          ]),
        ),
        projects,
      ),
    ).toEqual([projects[0], projects[2]]);
    expect(reachable(sender('all'), projects)).toEqual(projects);
  });
});
