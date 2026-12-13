# The Shared Work Protocol (draft)

The Shared Work Protocol defines task objects, state changes, claims, decisions, completion evidence and delivery. Task tools and agent harnesses can implement it. Ntasks is the reference implementation, and the [GitHub Issues adapter](../packages/github-adapter/README.md) implements the core level.

Draft version 0 is published at [ntasks.notice.cx/spec](https://ntasks.notice.cx/spec/) and kept in [`spec/`](../spec/README.md) with JSON Schemas. The text is CC BY 4.0 and the schemas are Apache-2.0.

The protocol’s v0 `project` identifies the scope for tasks and permissions. In Ntasks this is an **Area**. The Ntasks API adds bounded Projects, measured Goals and maintenance reviews. Its [API reference](api.md#bounded-projects) describes those extensions.

- [The protocol](../spec/protocol.md): why it exists, its objects, the state
  machine, the authority rules, the invariants and the conformance levels.
- [The MCP tool profile](../spec/mcp-profile.md) and
  [the HTTP binding](../spec/http-binding.md): Ntasks's tools and routes,
  mapped to the protocol.
- [Open questions](../spec/open-questions.md): where Ntasks's behavior is not
  yet a rule.
