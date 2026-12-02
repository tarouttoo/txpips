# Coding standards

Judgment rules the review pass (`.agents/skills/code-review/`) applies.
Mechanical rules are checks, not prose: `npm run lint` and the test
suites already carry those. New rules land only through a Retro harvest
(`docs/agents/retro.md`), each traced to a real finding — never by fiat.

> Ported verbatim from the shopfront factory (2026-12-02). Shopfront's
> product-specific rules were pruned: product judgment rules for txpips
> (UI strings, glossary terms, module seams) are written here once
> SPEC.md is approved and the scaffold exists — not before, never by
> analogy with the source project.

## Exports earn their consumers

Export a member only when something outside the module uses it. An export
with no external consumer is surface area, not API — make it
module-private.

## Docs describe the code as it is after your change

When a commit changes behavior, update every comment, JSDoc line, and
contract header that described the old behavior in the same commit. A doc
claim about other modules ("the pipeline calls this") must be true and
checkable against the code. A contract header (byte formats, invariants)
is a reviewable claim pinned by a test, not prose. The rule covers build
and test configuration prose too: two config files describing one
mechanism must agree.

## Optional parameters may not silently weaken a guarantee

If an optional argument switches into a degraded mode (e.g. weaker
validation), the degradation is stated at the signature, and every
production caller passes the argument. Tests cover both modes.

## No silent fallbacks for invariants TypeScript cannot see

When the compiler cannot prove an invariant the code "knows", restructure
so it can — extract a helper returning a pair, let null checks compose —
instead of writing `?? 0`-style defaults that bury a broken assumption.
At untyped boundaries (JSON emitted by an agent, external API responses,
third-party CSV exports) a required key's absence is a rejection, not a
default: `record.key ?? fallback` there is the exact `?? 0`-shape this
rule bans.

## Positional assertions start with presence assertions

An ordering or containment check that compares two `indexOf` results
asserts both markers exist before comparing. Compared raw, the check
passes vacuously once a marker vanishes — the comparison silently
degrades from "order" to "both -1".

## Small honest duplication over coupling

Extract a shared helper across modules only when the code is pure and
identical in meaning. If sharing would create an import cycle or force one
module to know another's shape, duplicate the few lines instead.

## Pending: product rules

Deliberately empty until SPEC.md is approved. Candidates already known
from the product interviews (Russian UI strings, glossary-conformance of
user-facing messages, parser tolerance rules for Tiger CSV) land through
the normal retro/ADR process once there is code to test them against.
