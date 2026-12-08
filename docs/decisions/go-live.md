# Go-live checklist (POS tablets in a pilot restaurant)

Owner: Guillermo. What must be true before the first POS tablet runs in a pilot restaurant. Each item links to where it came from; tick it (and date it) in `## Now` when it is done.

## Now

Status (2026-12-08): nothing on this list is checked yet. The cloud environment (#151) is not set up, so the deploy and staging items cannot be done.

Before deploy (cloud):

- [ ] `TAMAL_SERVER_SECRET_V1` is stored in the host's secret store. Pairing answers `500` without it. Source: #307; `pos-auth-pairing.md`.
- [ ] #151: uvicorn runs with proxy headers and `--forwarded-allow-ips` set to the proxy only, never `*` (Arturo). The pairing brute-force limits depend on it: without it every tablet shares the proxy's address. Source: #151; #324 review.
- [ ] The cloud Postgres version is 17 (`SHOW server_version`). On 16 or older, `transaction_timeout` fails and every push answers `500`. Local and CI run 17; the cloud version is unverified. Source: #329; `handoffs/push-resilience-review.md` finding 2.
- [ ] Staging has the API and the database in one region. Time a max-size push (200 orders, about 1.4 MB): it should finish well under 8 s (aim for under about 4 s). Then confirm a push past the cap answers `503` through the pooler, not `500`. Source: #329; `handoffs/push-resilience-review.md` findings 1 and 4.
- [ ] The seed demo tokens (the mock's fixed demo tokens and the seeded demo devices) never reach a hosted database. Source: #307 security review.

Before the first tablet pairs:

- [ ] #312: the back office can show and clear held sales and set each location's Tamal start date. It blocks a pilot. Open; TM-291 (not merged yet).
- [ ] #305: onboarding saves the tenant's POS settings (IVA 16 % or 8 % border zone, void and discount reasons, tips). Until then every tenant gets IVA 16 % and empty reason lists. Source: #305; `pos-sync.md`.
- [ ] Each pilot location has its cut-over date set. Source: TM-291 (#291).

Already done:

- [x] Un-pairing a lost or stolen tablet is available: `DELETE /v1/devices/{id}`. Source: #326 (merged).

## Open questions

none

## Decisions

none yet
