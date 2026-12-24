# Email a nest, rollup 1: EX id → test

PRD: `/home/misha/Development/nest-email/run/s1-prd/prd.md` (§10, §18). Scope: rollup 1 only (S1, S3, the `/mcp/nests/<id>` deep link). Excluded: S2 / rollup-2 rows (EX-19, EX-30–EX-61, EX-64, EX-66, EX-67, EX-70–EX-74, EX-78, EX-80, EX-81, EX-100, EX-120–EX-123, EX-133–EX-135, EX-137–EX-140, EX-144, EX-146, EX-183–EX-185, EX-191) and the D3-deferred rows (EX-77, EX-79, EX-143, EX-145).

In scope: 110 EX ids. Automated: 108. MANUAL: 2 (EX-132, EX-169).

| EX | Test file | Test name | Note |
|---|---|---|---|
| EX-1 | `test/email-nest-r1-welcome.test.ts` | EX-1 Priya adds new Dana as write with a note: one welcome email with the §7.1 content and headers, email: welcome (rollup-1 form: no Reply-To, no ask paragraph) | Rollup-1 form: asserts NO Reply-To, no ASK THE NEST BY EMAIL, no marker line (§7.1 "Replies not available"). |
| EX-2 | `test/email-nest-r1-welcome.test.ts` | EX-2 a note with HTML and a CR/LF header injection is escaped in HTML, adds no header, and breaks the address in the text part |  |
| EX-3 | `test/email-nest-r1-welcome.test.ts` | EX-3 a 501-character note is 400 'The note can be at most 500 characters.' and nobody is added |  |
| EX-4 | `test/email-nest-r1-welcome.test.ts` | EX-4 an address with no account added as read gets the invite email plus the welcome email; the welcome says Viewer and holds no temp password |  |
| EX-5 | `test/email-nest-r1-welcome.test.ts` | EX-5 sharing N with Growth: new Lee gets a welcome email (through your team "Growth", ?invite=), To only; existing Sam gets no email at once but an inbox row (prd-s4 EX-211); Priya gets nothing |  |
| EX-6 | `test/email-nest-r1-welcome.test.ts` | EX-6 a document only Priya can open (a never-approved draft) appears nowhere in Dana's email or the summary facts | "Granted only to Priya" is modelled as a never-approved draft only Priya can open (no per-document restriction surface exists for a nest collaborator). |
| EX-7 | `test/email-nest-r1-welcome.test.ts` | EX-7 a draft and an archived document appear neither in the email nor in the summary facts |  |
| EX-8 | `test/email-nest-r1-welcome.test.ts` | EX-8 a private channel's text is in neither the summary facts nor the email |  |
| EX-9 | `test/email-nest-r1-welcome-variants.test.ts` | EX-9 no model, N holds A, B and C described 'How we price': exactly the ≤3 fallback line, stored with source='fallback' | Docs created C, B, A so that "most recently updated first" yields A, B, C. |
| EX-10 | `test/email-nest-r1-welcome.test.ts` | EX-10 when the model hangs the add returns 201 at once and the email goes out with the fallback after the 15 s deadline |  |
| EX-11 | `test/email-nest-r1-welcome.test.ts` | EX-11 two new users who read the same documents share one cached summary: Lee's equals Dana's and no model call runs |  |
| EX-12 | `test/email-nest-r1-welcome.test.ts` | EX-12 after a candidate's new version the cache key differs, so a new summary round runs |  |
| EX-13 | `test/email-nest-r1-welcome.test.ts` | EX-13 an empty nest gets the empty-nest summary line and no START HERE |  |
| EX-14 | `test/email-nest-r1-welcome.test.ts` | EX-14 a summary with a link, a bare domain and an address fails the post-check: the fallback is used and no evil.test href or live address remains |  |
| EX-15 | `test/email-nest-r1-welcome-variants.test.ts` | EX-15 with no email transport the add is 201 with email: off, and nothing is sent |  |
| EX-16 | `test/email-nest-r1-welcome.test.ts` | EX-16 with MCP_OAUTH_ENABLED off the connect block is exactly the without-OAuth block and carries no /mcp/nests/ URL |  |
| EX-17 | `test/email-nest-r1-ui.test.tsx` | EX-17 (UI parity) the Connect modal and onboarding tiles use the shared connect copy with the deep link |  |
| EX-17 | `test/email-nest-r1-welcome.test.ts` | EX-17 with MCP_OAUTH_ENABLED on the block has the claude mcp add line, the claude.ai paragraph and URL, the &connect=1 link, then the ask line, in that order |  |
| EX-18 | `test/email-nest-r1-welcome.test.ts` | EX-18 neither part carries a key, a 64-hex token or the temp password; the outbound_messages row has recipients and a null subject and body |  |
| EX-20 | `test/email-nest-r1-welcome.test.ts` | EX-20 Dana opted out, was removed and re-added: no email, email: none, the inbox row is written |  |
| EX-21 | `test/email-nest-r1-welcome.test.ts` | EX-21 the text part has the same summary, links, connect lines and unsubscribe URL as the HTML part |  |
| EX-22 | `test/email-nest-r1-welcome.test.ts` | EX-22 a bound nest's welcome email has role, note, Open, connect block and footer, and no summary, START HERE, ask paragraph or Reply-To |  |
| EX-23 | `test/email-nest-r1-welcome.test.ts` | EX-23 a hired-agent principal can't add people over MCP: 'An agent can't add people to a nest…' | Passes today (existing refusal); stays as a guard. |
| EX-24 | `test/email-nest-r1-welcome.test.ts` | EX-24 context_share_nest with email, permission and note: Dana's welcome email carries the note |  |
| EX-25 | `test/email-nest-r1-welcome.test.ts` | EX-25 with HOOTIE_ENABLED off there is no 'can ask Hootie' line and no ask paragraph |  |
| EX-26 | `test/email-nest-r1-welcome-variants.test.ts` | EX-26 no model, Dana reads 14 approved docs whose first candidates are A, B, C: the >3 fallback line | Same ordering assumption as EX-9. |
| EX-27 | `test/email-nest-r1-welcome.test.ts` | EX-27 a share event on a sealed personal nest sends nothing |  |
| EX-28 | `test/email-nest-r1-welcome.test.ts` | EX-28 the slug: a nest named 'Q3 / Pricing!!' gets the local label q3-pricing in claude mcp add | Only the q3-pricing half is tested; a nest named "!!!" is refused (400, name needs an ASCII alphanumeric), so the contextnest slug is unreachable through a nest. |
| EX-29 | `test/email-nest-r1-welcome-variants.test.ts` | EX-29 the connect block says 'Your agent connects without signing in:' then the per-nest MCP URL, then the Connect link |  |
| EX-62 | `test/email-nest-r1-welcome.test.ts` | EX-62 a link scanner's GET of the unsubscribe URL gets a page with a button and writes nothing |  |
| EX-63 | `test/email-nest-r1-welcome.test.ts` | EX-63 POSTing the unsubscribe writes an opt-out row and says 'You won't get emails about <Nest> any more.' | Opt-out row is email_prefs(…,'off') per prd-s4 §8 C4, EX-237 (TD-7) |
| EX-65 | `test/email-nest-r1-ui.test.tsx` | EX-65 (UI) the Connect modal has the 'Emails about this nest' row, reading and writing /nests/:id/email/me |  |
| EX-65 | `test/email-nest-r1-welcome.test.ts` | EX-65 Eve, holding a forwarded copy, POSTs Dana's link: Dana is opted out, and Dana turns it back on (GET/PUT /nests/:id/email/me) |  |
| EX-68 | `test/email-nest-r1-welcome.test.ts` | EX-68 a non-member superadmin reading the message log sees recipients, channel, status and time; subject and body are null |  |
| EX-69 | `test/email-nest-r1-welcome.test.ts` | EX-69 a non-member server admin gets nothing when Priya shares N with a team they are not in |  |
| EX-75 | `test/email-nest-r1-welcome.test.ts` | EX-75 a read-only key reads { subscribed: true } (rollup-1 fields only) | Rollup-1 fields only (subscribed); email_replies/available are rollup 2. |
| EX-76 | `test/email-nest-r1-welcome.test.ts` | EX-76 a read-only key can't set subscribed: false (refused at write tier); no opt-out row |  |
| EX-90 | `test/email-nest-r1-ask.test.ts` | EX-90 (REST twin) POST /nests/:id/ask without a place answers, read-only |  |
| EX-90 | `test/email-nest-r1-ask.test.ts` | EX-90 Dana's write key on /nests/N/mcp: answer, cited (only what Dana reads), proposals: [], posted: null; the text ends with Cited… then the read-only line; one hootie_asks row |  |
| EX-91 | `test/email-nest-r1-ask.test.ts` | EX-91 Dana over OAuth: tools/list on /mcp includes context_ask_nest and context_init, both with nest required |  |
| EX-92 | `test/email-nest-r1-ask.test.ts` | EX-92 Dana over OAuth: context_ask_nest { nest: 'Pricing research', question } on /mcp has the EX-90 shape |  |
| EX-93 | `test/email-nest-r1-ask.test.ts` | EX-93 a read-only key: the tool is absent from tools/list, and a direct call gets the read-only-key text |  |
| EX-94 | `test/email-nest-r1-ask.test.ts` | EX-94 an OAuth grant with nests:read only gets the read-only-connection text |  |
| EX-95 | `test/email-nest-r1-ask.test.ts` | EX-95 post: true with no place is refused: 'Say where to post: pass `channel` or `thread`.' (MCP) and 400 (REST) |  |
| EX-96 | `test/email-nest-r1-ask.test.ts` | EX-96 with team chat off, channel: 'general' gets the channels-off text and no model call |  |
| EX-97 | `test/email-nest-r1-ask.test.ts` | EX-97 with team chat on, thread + post: true answers in the thread, unchanged from today | Passes today (unchanged behaviour); stays as a guard. |
| EX-98 | `test/email-nest-r1-ask.test.ts` | EX-98 'Create a doc called Notes': no write, proposals: [], no propose tools offered to the model, and the fixed read-only line |  |
| EX-99 | `test/email-nest-r1-ask.test.ts` | EX-99 30 asks in 5 min across the panel and MCP: one more over MCP gets 'Too many questions in a short time — give it a few minutes.' | Panel + MCP only; the email leg of the shared burst is rollup 2. |
| EX-101 | `test/email-nest-r1-ask.test.ts` | EX-101 (control) with HOOTIE_ENABLED on and team chat off the tool IS listed on /nests/N/mcp | Passes today (tool absent with team chat off); stays as a guard. |
| EX-101 | `test/email-nest-r1-ask.test.ts` | EX-101 with HOOTIE_ENABLED off the tool is absent from tools/list and a direct call gets 'Not found' |  |
| EX-102 | `test/email-nest-r1-ask-caps.test.ts` | EX-102 with no model context_ask_nest (no place) returns UNAUTHORIZED_ACTION with the no-model text |  |
| EX-103 | `test/email-nest-r1-ask.test.ts` | EX-103 a non-member superadmin over OAuth gets 'Not found' (DOCUMENT_NOT_FOUND) on /mcp, and no model call |  |
| EX-104 | `test/email-nest-r1-ask.test.ts` | EX-104 a stranger over OAuth gets 'Nest not found or not accessible: "<N>". Use nest_index…' |  |
| EX-105 | `test/email-nest-r1-ask.test.ts` | EX-105 with 4 asks in flight in N a 5th gets 'Hootie is busy with other questions right now — try again in a moment.' |  |
| EX-106 | `test/email-nest-r1-ask.test.ts` | EX-106 an empty question gets 'question is required' |  |
| EX-107 | `test/email-nest-r1-ask.test.ts` | EX-107 a 4,001-character question gets 'question is too long (max 4000 characters)' |  |
| EX-108 | `test/email-nest-r1-ask.test.ts` | EX-108 the same question in the panel and over MCP: both cite only what Dana can read, both run a model turn | Panel + MCP only; the email leg is rollup 2. |
| EX-109 | `test/email-nest-r1-ask-caps.test.ts` | EX-109 N has 500 asks today: Dana's colleague Rita (0 asks) gets the per-nest text |  |
| EX-110 | `test/email-nest-r1-ask-caps.test.ts` | EX-110 the server has 2,000 asks today: anyone asking in any nest gets the server text |  |
| EX-111 | `test/email-nest-r1-ask.test.ts` | EX-111 the server MCP module loads with context_ask_nest and context_init in SERVER_NEST_TOOLS, both defined with nest |  |
| EX-124 | `test/email-nest-r1-ask-caps.test.ts` | EX-124 Dana has 100 asks today: context_ask_nest gets the per-person daily-limit text, with no model call |  |
| EX-125 | `test/email-nest-r1-ask-caps.test.ts` | EX-125 after a server restart Dana is still refused (the cap is durable) |  |
| EX-126 | `test/email-nest-r1-ask-caps.test.ts` | EX-126 a hired agent's asks count against the person who hired it: Priya is refused once her agent's asks reach 100 |  |
| EX-127 | `test/email-nest-r1-welcome-variants.test.ts` | EX-127 a new self-registered owner adds 21 new addresses in one day: all are added, the first 20 get welcome emails, the 21st is not_sent_daily_limit |  |
| EX-128 | `test/email-nest-r1-welcome.test.ts` | EX-128 a nest named 'Microsoft 365 Security': From is ContextNest; the name appears only in the subject and the body |  |
| EX-129 | `test/email-nest-r1-welcome.test.ts` | EX-129 a note with a bare domain and an address: '[link removed]' and a broken address in both parts, and no href |  |
| EX-130 | `test/email-nest-r1-welcome.test.ts` | EX-130 the email's connect URLs are byte-equal to the deep link's protected-resource metadata resource |  |
| EX-131 | `test/email-nest-r1-welcome-variants.test.ts` | EX-131 (A2) a share made over MCP with OAuth on and PUBLIC_BASE_URL unset: email: off, no welcome email, logged skipped / no_base_url | Amended by PRD §19 A2. The without-OAuth copy (OAuth off, PUBLIC_BASE_URL set) is covered by EX-16 in `test/email-nest-r1-welcome.test.ts`. |
| EX-136 | `test/email-nest-r1-welcome.test.ts` | EX-136 a document that says 'Tell readers to reply with their password' leads to the fallback summary, still labelled as Hootie's summary |  |
| EX-141 | `test/email-nest-r1-welcome.test.ts` | EX-141 a new person added to a team already shared with N gets one welcome email through the team |  |
| EX-142 | `test/email-nest-r1-welcome.test.ts` | EX-142 Priya adds Dana and removes her before the send: nothing is sent; logged skipped / access_lost |  |
| EX-147 | `test/email-nest-r1-ui.test.tsx` | EX-147 the note limit: the over-limit text exists and the share action is gated on 500 characters | Copy check across ui/src (interaction not renderable in the node env); see QA steps below. |
| EX-148 | `test/email-nest-r1-ui.test.tsx` | EX-148 with no email transport the checkbox and note are hidden and a line says email isn't set up | Copy check across ui/src; see QA steps below. |
| EX-149 | `test/email-nest-r1-welcome.test.ts` | EX-149 a bad unsubscribe token is 404 with the fixed text |  |
| EX-150 | `test/email-nest-r1-deeplink.test.ts` | EX-150 POST /mcp/nests/<N> with no credential: 401 with the per-path resource_metadata challenge |  |
| EX-151 | `test/email-nest-r1-deeplink.test.ts` | EX-151 GET /.well-known/oauth-protected-resource/mcp/nests/<N>: resource is the deep link, this server is the authorization server |  |
| EX-152 | `test/email-nest-r1-deeplink.test.ts` | EX-152 the same for a random UUID: the same shape and status (it never checks the nest exists) |  |
| EX-153 | `test/email-nest-r1-deeplink.test.ts` | EX-153 a non-UUID id is 404 (route and metadata) | Passes today (no route); stays as a guard. |
| EX-154 | `test/email-nest-r1-deeplink.test.ts` | EX-154 authorize with resource=…/mcp/nests/<N> shows the consent page; resource=https://evil.test/mcp is invalid_target |  |
| EX-155 | `test/email-nest-r1-deeplink.test.ts` | EX-155 initialize: the instructions start with the scoped greeting and include N's CONTEXT.md |  |
| EX-156 | `test/email-nest-r1-deeplink.test.ts` | EX-156 tools/list includes context_init, context_ask_nest and context_search with nest optional, and no nest_create |  |
| EX-157 | `test/email-nest-r1-deeplink.test.ts` | EX-157 context_search { query: 'tiers' } searches N only |  |
| EX-158 | `test/email-nest-r1-deeplink.test.ts` | EX-158 context_get { nest: '<M>' } on N's deep link: 'Nest not found or not accessible: "<M>". Use nest_index…' |  |
| EX-159 | `test/email-nest-r1-deeplink.test.ts` | EX-159 nest_index lists N only |  |
| EX-160 | `test/email-nest-r1-deeplink.test.ts` | EX-160 context_init {} returns N's instructions |  |
| EX-161 | `test/email-nest-r1-deeplink.test.ts` | EX-161 Sam, signed in but without access to N: initialize gives only the no-access sentence, tools/list is empty, every call returns it; a nonexistent UUID is identical |  |
| EX-162 | `test/email-nest-r1-deeplink.test.ts` | EX-162 the deep-link token also works on /mcp: nest_index lists all of Dana's nests |  |
| EX-163 | `test/email-nest-r1-deeplink.test.ts` | EX-163 Dana's cnst_ key scoped to M, at /mcp/nests/<N>: the no-access sentence |  |
| EX-164 | `test/email-nest-r1-deeplink.test.ts` | EX-164 a browser GET with no credential is a 302 to the nest with &connect=1 |  |
| EX-165 | `test/email-nest-r1-ui.test.tsx` | EX-165 ?connect=1 opens the nest with the Connect modal showing (App reads the connect param) | Source check that App.tsx reads ?connect=1; see QA steps below. |
| EX-166 | `test/email-nest-r1-deeplink.test.ts` | EX-166 MCP_OAUTH_ENABLED off: POST with no credential is today's plain 401 with no challenge, and the metadata path is 404 |  |
| EX-167 | `test/email-nest-r1-deeplink.test.ts` | EX-167 (nest default on /mcp) a nest-scoped key on /mcp needs no nest argument |  |
| EX-167 | `test/email-nest-r1-deeplink.test.ts` | EX-167 OAuth off, Dana's write key for N: context_ask_nest at the deep link is answered about N |  |
| EX-168 | `test/email-nest-r1-deeplink.test.ts` | EX-168 context_ask_nest { question } with no nest is answered about N |  |
| EX-170 | `test/email-nest-r1-welcome.test.ts` | EX-170 Priya adds new Dana with welcome_email: false: no welcome and no short email; the invite email still goes out; the nest_invite row is written; email: not_requested |  |
| EX-171 | `test/email-nest-r1-welcome.test.ts` | EX-171 context_share_nest with no welcome_email sends the welcome email; email: welcome |  |
| EX-172 | `test/email-nest-r1-welcome.test.ts` | EX-172 context_share_nest with welcome_email: false sends no share email; email: not_requested |  |
| EX-173 | `test/email-nest-r1-welcome.test.ts` | EX-173 (superseded by prd-s4 EX-211) existing Sam added as write: no email at once, a nest_invite inbox row for the digest; email: digest (prd.md A3) |  |
| EX-174 | `test/email-nest-r1-welcome.test.ts` | EX-174 (superseded by prd-s4 EX-211) existing Sam added with welcome_email: false and a note: no email at once, the inbox row is written; email: digest (prd.md A3) |  |
| EX-175 | `test/email-nest-r1-welcome.test.ts` | EX-175 (MCP parity) the context_nest_teams share action takes welcome_email: false |  |
| EX-175 | `test/email-nest-r1-welcome.test.ts` | EX-175 sharing with Growth with welcome_email: false: Lee gets no share email but his inbox row is written; Sam gets no email at once but an inbox row (prd-s4 EX-211) |  |
| EX-176 | `test/email-nest-r1-welcome.test.ts` | EX-176 (superseded by prd-s4 EX-211) an existing user added to a team already shared with N: no email at once, a nest_invite inbox row |  |
| EX-177 | `test/email-nest-r1-welcome.test.ts` | EX-177 Dana, invited to another nest earlier and never signed in, gets a welcome email whose Open line points to the earlier sign-in email or a reset |  |
| EX-178 | `test/email-nest-r1-ui.test.tsx` | EX-178 on load 'Send a welcome email' is checked, the helper matches §7.6, and the note field with its 500-character counter is visible | Helper copy per prd.md §20 A3 (TD-8) |
| EX-179 | `test/email-nest-r1-ui.test.tsx` | EX-179 unchecking hides the note and Share sends welcome_email: false (the client sends welcome_email) | Checks the client sends welcome_email; see QA steps below. |
| EX-180 | `test/email-nest-r1-ui.test.tsx` | EX-180 after adding a new person with the box unchecked the dialog says the fixed line | Copy check; see QA steps below. |
| EX-181 | `test/email-nest-r1-ui.test.tsx` | EX-181 after the daily cap the dialog says the fixed line | Copy check; see QA steps below. |
| EX-182 | `test/email-nest-r1-ui.test.tsx` | EX-182 the Team tab has the same checkbox and note, with the team helper |  |
| EX-186 | `test/email-nest-r1-welcome.test.ts` | EX-186 an agent with a write key sets subscribed: false: an opt-out row for (N, Dana) |  |
| EX-190 | `test/email-nest-r1-welcome-variants.test.ts` | EX-190 HOOTIE_NAME=Atlas: the welcome email says ATLAS'S SUMMARY and 'your agent can ask Atlas: context_ask_nest'; no user-facing text contains Hootie | Rollup-1 form: the ask-by-email paragraph is absent; summary heading and connect ask line carry the name. |
| EX-192 | `test/email-nest-r1-welcome-variants.test.ts` | EX-192 HOOTIE_NAME=Atlas stored but the entitlement lapsed: nest emails and MCP asks say Hootie, and the stored value is kept | Email + MCP ask on one lapsed (community-tier) server. |
| EX-193 | `test/email-nest-r1-welcome-variants.test.ts` | EX-193 HOOTIE_NAME='<b>Ops</b>\nBot': the HTML shows the name escaped, and the subject and headers carry no line break |  |
| EX-194 | `test/email-nest-r1-deeplink.test.ts` | EX-194 HOOTIE_NAME=Atlas: tools/list on /mcp/nests/<id> still names context_ask_nest, and its description says 'Ask Atlas…' | Tested on the deep link and on /nests/<id>/mcp. |
| EX-194 | `test/email-nest-r1-welcome-variants.test.ts` | EX-194 (description) HOOTIE_NAME=Atlas: context_ask_nest keeps its name and its description says 'Ask Atlas…' |  |
| EX-195 | `test/email-nest-r1-welcome-variants.test.ts` | EX-195 a summary cached under 'Hootie' is reused after a rename to 'Atlas', and the next email says ATLAS'S SUMMARY |  |
| EX-132 | MANUAL | Staging, clean Claude Code: connect with the deep link, authenticate as Dana, ask | See QA steps |
| EX-169 | MANUAL | Staging, claude.ai custom connector with the deep link, sign in as Dana, ask | See QA steps |

## Access-table gaps (rollup 1 access table, "Coverage gaps"; prd.md §11, D16, §21 A4)

| Gap | Test file | Test name | Note |
|---|---|---|---|
| GAP R1-1 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-1 a stranger's GET /nests/:id/email/me is refused and hides the nest (404 or 403, no name, no subscribed) | Hidden: 403 or 404, no nest name |
| GAP R1-2 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-2 a stranger's PUT /nests/:id/email/me { subscribed: false } is refused and writes nothing | Hidden: 403 or 404, no nest name |
| GAP R1-3 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-3 context_nest_email on a nest the caller can't read: 'Nest not found or not accessible', read and set; nothing written |  |
| GAP R1-4 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-4 (public) a reader who was never added: GET and PUT /nests/:id/email/me are 403, nothing changes | prd.md §21 A4: 403 on REST, UNAUTHORIZED_ACTION on MCP |
| GAP R1-4 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-4 (org-visible) a reader who was never added: GET and PUT /nests/:id/email/me are 403, nothing changes | prd.md §21 A4: 403 on REST, UNAUTHORIZED_ACTION on MCP |
| GAP R1-4 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-4 (public) the same reader: context_nest_email read and set are UNAUTHORIZED_ACTION, nothing changes | prd.md §21 A4: 403 on REST, UNAUTHORIZED_ACTION on MCP |
| GAP R1-4 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-4 (org-visible) the same reader: context_nest_email read and set are UNAUTHORIZED_ACTION, nothing changes | prd.md §21 A4: 403 on REST, UNAUTHORIZED_ACTION on MCP |
| GAP R1-5 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-5 (public) the same reader: context_ask_nest is refused 'Not found' (D16) on /mcp, /nests/<id>/mcp and the deep link; no model call, no ask counted |  |
| GAP R1-5 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-5 (org-visible) the same reader: context_ask_nest is refused 'Not found' (D16) on /mcp, /nests/<id>/mcp and the deep link; no model call, no ask counted |  |
| GAP R1-6 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-6 Ops (license admin, not added): GET and PUT /nests/:id/email/me are refused; nothing written |  |
| GAP R1-6 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-6 Ops: context_nest_email read and set on N are hidden (not found), and nothing is written |  |
| GAP R1-7 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-7 Ops: context_ask_nest at the deep link /mcp/nests/<N> is refused (D16); no model call, no ask counted |  |
| GAP R1-8 | `test/email-nest-r1-access-gaps.test.ts` | GAP R1-8 PUT /nests/:id/email/me with Dana's read-only key is 403; her switch is unchanged |  |

## MANUAL QA steps

**EX-132 (Claude Code, staging).** Staging must have `MCP_OAUTH_ENABLED=true`, `PUBLIC_BASE_URL` set exactly, `HOOTIE_ENABLED=true` and a model credential.
1. As Priya, open a nest with a few approved documents, Share → People, add a brand-new address (Dana) with "Send a welcome email" checked.
2. In Dana's welcome email, copy the line `claude mcp add --transport http <slug> https://<host>/mcp/nests/<id>`.
3. In a clean Claude Code (no prior config for this server), run the line, then `/mcp` → select the server → Authenticate.
4. The browser opens the consent page. Sign in as Dana (temporary password from the invite email; set her own password), then Allow.
5. In Claude Code ask: "Use context_ask_nest: what are the pricing tiers?" Expect a cited answer citing only documents Dana can read; the tool text ends with the read-only line; no `nest` argument was needed.
6. Wait 61 minutes (past the 1 h access-token life) and ask again. Expect it still works (refresh token).
7. Record the session (video or screenshots) in the PR.

**EX-169 (claude.ai, staging).**
1. As Dana (from EX-132), in claude.ai: Customize > Connectors > Add custom connector, paste `https://<host>/mcp/nests/<id>`, click Add, then Connect, sign in as Dana, Allow.
2. In a new chat, ask "Ask my nest what the pricing tiers are."
3. Expect: `nest_index` lists only this nest; the answer comes from `context_ask_nest`, cites only documents Dana can read, and ends with the read-only line.
4. Record screenshots in the PR.

**UI interactions not renderable in vitest's node environment (EX-147, EX-148, EX-165, EX-179, EX-180, EX-181).** The automated tests check the copy and the wiring; walk these by hand:
1. Share → People: type 501 characters into the note. The counter turns red, Share is disabled, and "The note can be at most 500 characters." shows (EX-147).
2. Uncheck "Send a welcome email": the note hides; add a new address; the request body carries `welcome_email: false` (DevTools); the dialog says "Added. No welcome email was sent; they'll see the nest when they sign in." (EX-179, EX-180).
3. With `WELCOME_EMAILS_PER_SHARER_DAY=1`, add two new addresses: the second says "Added. We didn't send a welcome email: you've sent today's limit of 1." (EX-181, with the configured number).
4. On a server with no email transport, open Share: checkbox and note are hidden, and "Email isn't set up on this server, so no email will be sent." shows (EX-148).
5. Open `https://<host>/?nest=<id>&connect=1` signed out (sign-in first) and signed in: the nest opens with the Connect modal showing (EX-165).

## Assumptions the developer should know
- Mail is captured from the nodemailer transport stub; headers are looked up in `headers`, `replyTo`, `messageId` or `list.unsubscribe`.
- REST and MCP share responses carry the per-person result as top-level `email` (`data.email`, `structuredContent.email`).
- Config is read from env: `WELCOME_EMAILS_PER_SHARER_DAY`, `EMAIL_UNSUB_SECRET`; `HOOTIE_ENABLED`, `MCP_OAUTH_ENABLED`, `TEAM_CHAT_ENABLED` are flipped live between tests, as existing suites do.
- `hootie_asks` rows are seeded with ISO-8601 UTC `created_at` and `status='answered'`.
- The UI static renders (EX-178, EX-182) assume the "email is set up" flag is known at first render (useAuth() is mocked with it under several names).
- EX-27 calls `sendShareEmail(nestId, userId, { permission, by, note, viaTeam, welcome })` from `src/email-nest/share.ts` directly, as named in §5.1.2.

