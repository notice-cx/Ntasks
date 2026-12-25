// The names people see for agents, people, services and models
// (spec/protocol.md section 3.1.1), for a host that names them outside the
// app. It loads no React and no stylesheet, so a server can import it too.
export {
  ACTOR_KINDS,
  actorIdentity,
  actorKey,
  modelIdentity,
  type ActorIdentity,
  type ActorKind,
  type ModelIdentity,
} from '@ntasks/domain';
