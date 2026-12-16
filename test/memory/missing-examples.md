# Memory — access cells without an example that exercises them (stage 6a)

Every deny and hidden cell in the access table names an example, but most named
examples exercise one route of the row (usually `V`), not the cell itself. The
cells below are covered by `test/memory/memory-access.test.ts` (one test per
route × principal of table 7.3, named `ACCESS 7.3 <route> × <principal>`).
Please add example rows for them, or point each cell at the matrix.

| Principal | Cells | Named example | What the example exercises | Covered by |
|---|---|---|---|---|
| Reader (Rita) | PV, CR, PA, RN, BU, AP, DD, PD, ED (hidden) | EX-1.16 | `GET …/memory` only | ACCESS 7.3 × reader (404 `not_found` on every route) |
| Reader | RS, AR (hidden) | EX-3.18 | `GET …/retired` only | ACCESS 7.3 restore / ask-restore × reader |
| Anonymous | PV, CR, PA, BU, AP, DD, RS, AR, PD, ED (deny) | EX-1.25 | memory list, run, Control room | ACCESS 7.3 × anon (401 `unauthenticated`) |
| Superadmin non-member (Sam) | PV, CR, PA, RN, BU, AP, RS, AR, PD, ED (deny) | EX-1.26 | `GET …/memory` only | ACCESS 7.3 × superadmin (403 `not_a_member`, session) |
| Read-only key | PV, CR (update, remove), AP, DD, AR, PD, ED | EX-5.2 | create, pause, run, set_budget, restore | ACCESS 7.3 × ro_key (403 `read_only_key`) |
| Read-only key | CM, RT | EX-4.11 | owner key only | ACCESS 7.3 control-room × ro_key |
| Key scoped to another nest | PV, CR, PA, BU, AP, DD, RS, AR, PD, ED (hidden) | EX-5.3 | list, run | ACCESS 7.3 × other_key (404 `not_found`) |
| Key scoped to another nest | CM, RT | EX-4.11 | owner key only | ACCESS 7.3 control-room × other_key |
| Editor (Tom) | CR (update, remove), PA (resume, Learn resume) | EX-2a.4, EX-1.14 | create; pause | ACCESS 7.3 × editor (403 `forbidden_role`) |
| Editor | ED (run a member's distill) | EX-1.23 | Learn pause only | not covered: the existing distill run route; EX-1.22 covers owner/admin |
| Removed member (Chris) | V…ED (hidden) on REST | EX-5.15 | MCP list, pause, run | not covered on REST; add a row or extend EX-5.15 |
| Editor's key (`k-tom`) | PV, BU, AP, DD, AR-allow, PD, ED | EX-2a.5, EX-1.19, EX-2a.43, EX-3.12, EX-1.23 | session examples (Tom), not the key | covered for the person; the key path is the same service (§9) but untested |
| Superadmin's key (`k-sam`) | PV…ED | EX-5.13 | MCP list only | partly: ACCESS × superadmin uses the session |
| Judging agent | every action | EX-3.22 | tool list + `archive` | the tool list assertion covers the rest structurally |
| Hootie acting for an editor | PV, PA, BU, AP | EX-2b.8 | create only | not covered |

Also: table 7.3's "Owner write key · decide_digest: as creator" has no example.
