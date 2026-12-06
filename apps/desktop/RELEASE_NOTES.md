# 0rqestra 0.2.0 – Development preview

## New functionality

- Browse project resources in Universal Folder Management and discover relevant files, symbols and references through the Resource Index. Agent-specific views respect each role's access.
- Use project-scoped skills, tools and MCP resources. Managers use a shared playbook and assessment templates, and teams can reuse verified project memory and structured handoffs.
- Collaborate through Friends project invitations with separate Managers, agent teams and subscriptions. Manager Bridge and Live Sync share approved project metadata, decisions, tasks, dependencies and activity.
- Coordinate task ownership and prevent conflicting file reservations. The existing Dev Supabase and Live Sync infrastructure supports versioned shared resources and invalidation.

## Improvements

- Reduced redundant file reads in benchmark fixtures and improved context selection.
- Lightweight Manager orchestration keeps routine scheduling and synchronization deterministic and preserves independent review.
- Project-level membership, per-agent permissions and shared agent-tree filtering strengthen access boundaries.

## Known limitations

- The real two-account test with Edwin and SEASTICK is next (Phase 7.3). Hosted client-to-client latency and additional model-call measurements are pending.
- Comprehensive real-model benchmarking is pending. Phase 8 UI refinement is postponed.
- This release is for development preview on the test channel. Commercial functionality is outside this preview.
