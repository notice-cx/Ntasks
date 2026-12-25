// @vitest-environment node
import { expect, it } from 'vitest';
import { actorIdentity, modelIdentity, type ActorIdentity } from '@notice-cx/ntasks-ui/actors';
import naming from '@notice-cx/ntasks-ui/naming.json' with { type: 'json' };

it('names every actor and model as the examples in the installed package do', () => {
  expect(naming.actors.length).toBeGreaterThan(0);
  for (const { actor, kind, name } of naming.actors)
    expect(actorIdentity(actor)).toEqual({ id: actor, kind: kind as ActorIdentity['kind'], name });
  expect(naming.models.length).toBeGreaterThan(0);
  for (const { model, id, name } of naming.models)
    expect(modelIdentity(model)).toEqual(name === null ? null : { id, name });
});
