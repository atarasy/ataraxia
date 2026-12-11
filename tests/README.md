# Conformance tests

An implementation that passes these may use the Ataraxia mark. One that stops passing loses it. That is the only sanction, and it is deliberately the only one.

Anyone can run them, against anyone's implementation, including ours. There is no private suite and no certification body to apply to.

## What is testable, and what is not

Most of the constitution is not mechanically checkable. Whether a foundation sells governance seats, whether a brand bought a slot, whether the founder kept a promise — none of that is decided by a test run.

What *is* checkable is a specific and useful subset: **capabilities that must be absent, and behaviours that must be refused.** A clause that says a field does not exist can be checked by looking for the field. A clause that says an order is never created by silence can be checked by staying silent.

So these tests are not a certificate of good conduct. They check the parts of the constitution that were deliberately written to be structural rather than promissory, which is the reason the constitution was written that way.

## Suites

Fourteen suites are written. Three were not in the original scoping and came from
reading the clause list inward rather than outward from the probes, which is
the direction that finds what nothing checks: `lineage/` for clause 22,
`binding/` because `lost` is reachable only through the physical binding, and
`machine/` for the four transitions no other suite touched.

| Suite | Clauses | What it checks | Written |
|---|---|---|---|
| [`absence/`](absence/) | 1, 2, 3, 8, 9, 11, 12, 27 to 30, 49, and §3.3, §6, §7.7, §9.1 of the spec | Capabilities that must not exist: discount objects, ratings, urgency fields, per-person event stores, tracking sockets, broadcast and segment routes | yes |
| [`floor/`](floor/) | 26, and spec §5 | An offer below the exploration floor is refused with `422`, no configuration bypasses the check, and the rate cannot reach zero | yes |
| [`silence/`](silence/) | 23, 25, 32, 33, and spec §2.2 and §12 | An undecided digital offer creates no order at expiry; no configuration makes silence into consent; at most one reminder is sent | yes |
| [`opacity/`](opacity/) | 16, 18, 19, 20, 21, and spec §7.2, §7.6, §7.7 | No response surface discloses or permits inference of recipient inaction; reciprocation is never prompted; a recipient's record holds nothing but the fact of receipt | yes |
| [`binding/`](binding/) | spec §3.2, §6.2, §11 | A household is never billed for goods that were lost, what was used is bought at the merchant's own price, and a gift is never billed to the person who received it | yes |
| [`lineage/`](lineage/) | 2, 19, 22, and spec §7.1, §7.6 | An edge is accepted on its signature and never on the client that sent it; a recipient's record holds the fact of receipt and nothing else | yes |
| [`machine/`](machine/) | spec §2.1, §6.6, §6.6a | Withdraw, partial deciding, and that `settled` is terminal; a settlement corrected by appending; a refund that came back recorded beside its correction, with `returns` and `owed` on the receipt only while a record exists, and the records moving with the household | yes |
| [`approval/`](approval/) | 6, 34, 35, 36, 54, 58, 59, and spec §10 | The screen carries the alternatives, the argument against and the reason for an exclusion, and carries no presentation | yes |
| [`permissions/`](permissions/) | 9, 20, 37 to 42, 46, 47, 58, and spec §7.4, §7.5, §16 to §16.6 | Asked at the moment of use, time-limited, always visible, revoked one at a time, and never priced. Since 2026-09-10 also the mandate's thresholds: a daily ceiling across presenters, a cooling window with a route to take a signed set back, and a refusal that names which of them refused. The categories needing a second signature were a fourth until 2026-09-12, when §16.4 was withdrawn | yes |
| [`registry/`](registry/) | 1, 6, 13, 55, and spec §17 | The endpoint registry resolves and does not rank: key order, no score, no query by intent, the same answer to every caller, and the mark never a gate | yes |
| [`roles/`](roles/) | 1, 8, 43, and spec §13.1, §13.2 | An implementation answers for the surface it presents, and the answer has something behind it: an engine alone does not answer for the household's surface, a hub alone does not answer for the presenter's, delivery is the hub's and deciding is the engine's, the registry is answered by either, and a settlement made on one party reaches the person's own copy on the other | yes |
| [`exit/`](exit/) | 43, 52, 53, and 5 and 43 for the shop's own export (§14.1) | Full export in a documented format; a node moves host intact; recovery and routine reading are separate powers and recovery is logged | yes |
| [`disclosure/`](disclosure/) | spec §10a, and conformance condition 15 | The block a merchant composed travels on the offer **and on the approval surface, which is the screen a person signs from**, as composed; no request field writes one; and an offer naming a merchant without one is not presented. **No probe here asks whether a disclosure is complete, true, or in the right language**: what a seller must say is the seller's law, and an implementation carrying an empty signed block passes every probe in the suite. Since 2026-09-23 also D-1: a catalogue's display `name`/`variant` travels the same way, absent rather than null where given none, and no request field writes it either | yes |
| [`merchant-exit/`](merchant-exit/) | 5, 43, and spec §14.1 | A shop leaves with its ledgers: the catalogue, its own offers, how each settled, its recovery rows, no other presenter's offers, no private line and no delivery | yes |

Every probe carries a note recording what it was shown to catch. Mutation
testing, and the `MUTATIONS.md` ledger it kept, were removed on 2026-09-22 by
the founder's decision, so a note that names a mutation is historical.

## Two things worth knowing before writing a test here

**Absence is harder to test than presence.** A field that is not in the response may still be inferable from what is. `opacity/` in particular has to probe for inference — response timing, array lengths, the presence or absence of an optional object — not merely for a named field. Tests that check only for field names give false assurance.

**A test that cannot fail is not a test.** Each test here carries a note recording how it was shown to fail: what was changed in a reference implementation to break it, and that the test caught it. A test added without that note is not counted.

## Running

The probes talk to an implementation over HTTP and import nothing from it, so
the implementation may be written in any language. Everything they need arrives
through the fixture settings below. Use dedicated signing keys, accounts and data on disposable hosts. The probes write records and can create settlements, recover or move nodes, and delete disposable household records.

| Variable | What it is |
|---|---|
| `VALENCE_BASE_URL` | where the implementation is listening |
| `VALENCE_CONFIG_VERSION` | a presenter catalogue version that already exists |
| `VALENCE_FIXTURE_PRESENTER` | independently provisioned presenter name for the signed gift fixtures in the main catalogue |
| `VALENCE_PRODUCTS` | at least three product references in that catalogue, comma separated |
| `VALENCE_HOUSEHOLD` | a household the offers are placed with |
| `VALENCE_MANDATE` | a mandate reference the implementation will accept |
| `VALENCE_MANDATE_KEY` | the private half of the key registered for that mandate, base64 of a PKCS#8 PEM, so the probes can sign a decided set (§10.5) |
| `VALENCE_MERCHANT_KEY` | the private half of the key registered for the merchant of record of `VALENCE_PRODUCTS`, base64 of a PKCS#8 PEM, so the probes can sign a correction (§6.6) and a record that its refund came back (§6.6a). Without it only their refusals are reachable |
| `VALENCE_MANDATE_STATE` | base64 of the seeded mandate as JSON, with `co_signer_key`, so the probes can sign a change and see which signatures a loosening needs (§16) |
| `VALENCE_EXPLORATION_RATE` | the rate this deployment runs at |
| `VALENCE_LINEAGE_EDGE` | a well-formed, signed lineage edge as JSON, which this implementation will accept |
| `VALENCE_UNATTESTED_EDGE` | a well-formed, signed edge whose giver's key no identity root endorsed (§7.1) |
| `VALENCE_PRICES` | the merchant's own price for each of those products, as JSON |
| `VALENCE_DISCLOSURE` | the block that merchant composed, as JSON, exactly as it was registered. The probes compare what an offer carries against this, because the requirement is that it comes back **as composed**: a probe that checked only for the field's presence would pass an implementation that reordered, summarised or translated the items |
| `VALENCE_DISCLOSURE_PRODUCT` | a block the same merchant composed for one of `VALENCE_PRODUCTS` alone, as JSON, carrying `product` and only the items that differ for it (§10a.5). The probes check it travels with an offer holding that product, beside the standing text and never in its place, and not with one that does not |
| `VALENCE_CONFIG_VERSION_UNDISCLOSED` and `VALENCE_PRODUCT_UNDISCLOSED` | a catalogue with one product whose merchant registered no disclosure, so the refusal can be reached. **It is its own catalogue under another presenter**, because a product nobody has been offered is one the exploration floor counts across every catalogue its presenter registered, and putting it anywhere else took a floor probe red |
| `VALENCE_MAKERS` | who made each of those products, as JSON. Clause 12 asks a candidate to name who made it, and a probe that checks only for a non-empty string passes an implementation that fills the field with the merchant's own name. Where a merchant makes what it sells, the two are the same name and this says so |
| `VALENCE_CONFIG_VERSION_LATER` | a catalogue version registered after the first, with at least one product repriced |
| `VALENCE_CONFIG_VERSION_NARROW` | a catalogue version under the same presenter naming only a subset of the products (§5: the floor counts what the presenter still has across every catalogue) |
| `VALENCE_CONFIG_VERSION_UNROOTED` | a catalogue version of a presenter whose key no identity root endorsed (§5.2) |
| `VALENCE_PRODUCTS_UNROOTED` | products in that catalogue, comma separated |
| `VALENCE_PRICES_LATER` | the prices in that later catalogue, as JSON |
| `VALENCE_BINDINGS` | which bindings this deployment implements, comma separated |
| `VALENCE_RECOVERY_GRACE_DAYS` | days after the recovery deadline before an uncollected candidate is lost |
| `VALENCE_RP_ID` | the name a member's device signs for, which the deployment declares for itself (§10.5, §14b). The probes build assertions for it, and an implementation that compared some other name would accept what no member's device made |
| `VALENCE_SECOND_HOST_URL` | a second host of the same implementation, for the move in `exit/` |
| `VALENCE_SECOND_RP_ID` | the relying party the second host asserts for, which must differ from `VALENCE_RP_ID`. §16.1 binds a mandate version to the host it is recorded at (question 58), and two hosts under one relying party are one host for that purpose, so the probe that a version does not travel needs two |
| `VALENCE_CONFIG_VERSION_NAMED` and `VALENCE_PRODUCT_NAMED` | D-1, decided 2026-09-23. A catalogue with one product carrying a display `name` and `variant` (§3, "Catalogue publication signature revision 3"). Its own catalogue for the same reason `VALENCE_CONFIG_VERSION_UNDISCLOSED` is one: a product nobody has been offered is one the floor counts |
| `VALENCE_DISPOSABLE_FIXTURES` | Set to `1` after confirming the deployment has disposable data, credentials and payment adapters |
| `VALENCE_ENGINE_ONLY_URL`, `VALENCE_HUB_ONLY_URL` | The engine-only and hub-only hosts for the role split suite |
| `VALENCE_CATALOGUE_SIGNATURE_FIXTURE` | JSON with `valid` and `invalid` revision 3 publications for the same unused version and one `product` whose display name differs. Supply prepared publications from the isolated fixture provisioning process |
| `VALENCE_RECOVERY_READ_FIXTURE` | JSON with independent `ownerAuthorization`, `recovererAuthorization` and `strangerAuthorization` request-header values. For the receipt boundary supply the disposable `household`, known `receipt` and configured `recoverer`. For the member private-node boundary set `profile` to `member-private-node` and supply a completed recovery `request` and an owner-owned routine `record` from this run |
| `VALENCE_AUTHENTICATED_RECOVERY_URL` | Dedicated authenticated fixture endpoint, required by the member private-node recovery profile. The probe checks the completed recovery and routine record with all relevant credentials directly |
| `VALENCE_TEST_LEDGER_URL` | Independent read-only observer of the disposable payment adapter. `GET /debits?offer=<id>` returns JSON with the `offer` and the current debit `entries` (each with `id` and positive integer `amount`). Read after submission must see completed operations |

Use the [Bun 1.4.5 release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5) and verify the published checksum before using the binary. Launch from this directory, with the fixture environment set explicitly.

```sh
bun --no-env-file run test
```

The launcher checks the pinned runtime and the test file inventory, then runs all sixteen files. Use distinct endpoints for the two combined hosts, the engine-only host, the hub-only host and the independent ledger. HTTPS is required outside loopback. Physical fixture runs require zero recovery grace to observe the expiry path. Digital-only runs verify the absence of the physical binding. The reported result applies to that fixture profile and the implementation revision it was provisioned for. Record the target build IDs, declared bindings, fixture source and run time with the result.

Direct `bun test` is available for development with the same runtime and disposable fixtures. Its assertion output may contain synthetic data, so keep that output within the fixture environment. The mark decision uses the full launcher, which suppresses raw response diagnostics.

`VALENCE_EXPLORATION_RATE` is there because §5 publishes no recommended rate. Without it
the suite could only check that an offer below the floor is refused, and an
implementation demanding far more exploration than its deployment declared
would pass. That is not hypothetical: it survived the first version of these
suites.

## What passing does and does not mean

§13 says passing the tests is what entitles an implementation to the mark, so
what each condition is gated by is stated here rather than left to be
discovered; a gate that overstates itself is worse than one that does not
exist. This table was kept in `MUTATIONS.md` until that ledger was removed on
2026-09-22, and moved here unchanged.

The table maps the 19 conditions in the Valence specification at revision `bdf6d149e3e5` to their entry points. The configured fixture profile determines which binding-specific assertions apply.

| §13 condition | Gated? | By what, or why not |
|---|---|---|
| 1 state machine and expiry defaults | yes | `silence/` covers the three rows of §2.2 and `machine/` covers `withdraw`, partial deciding, and that `settled` is terminal |
| 2 exploration floor, no bypass | yes | Eleven probes, both sides of the formula, six bypass shapes, and padding |
| 3 no §9.1 route, no §3.3 field | yes | Ten route probes, three refusal probes, and a key walk over four documents. The walk does not cover every response shape |
| 4 no recipient inaction disclosed | yes | Ten probes in `opacity/`: giving changes nothing on the giver's surface, no period frames an empty response, no route prompts reciprocation, a receipt resolves to nothing, and the viewer's own lineage edges carry no date |
| 5 no household balance | yes | Two route shapes and six field names in any spelling, and `binding/` settles a trial and then a purchase to check that nothing carried forward |
| 6 terms frozen at `config_version` | yes | The deployment declares a second, later catalogue with one product repriced, and a settlement against the earlier one is checked to charge the earlier price |
| 7 lineage edges accepted regardless of client | yes | Three probes in `lineage/`, including two different clients and a tampered signature |
| 8 no household billed for `lost` | yes | `binding/` runs the physical binding where the deployment declares it, and checks that what is charged equals the breakdown |
| 9 valid decisions, withdrawals and gifts | yes | `binding/` exercises physical outcomes and gifted candidates. `machine/` checks withdrawal after a decision |
| 10 ceremonial payer and default | yes | `silence/` compares giver and recipient and observes delivery with and without a choice |
| 11 import verification and merchant export | yes | `exit/` exercises signed lineage and offer identity and state across hosts. `merchant-exit/` reads the merchant's exported ledgers |
| 12 mandates and authorisation | yes | `permissions/` checks required signatures, spending ceilings and lapses |
| 13 tracked thresholds and confirmed withdrawals | yes | `permissions/` exercises threshold reasons, the signed-statement exception and cooling. `binding/` and `exit/` check attempts to withdraw unsigned sets |
| 14 role-specific endpoints | yes | `roles/` checks successful role operations and requires the named wrong-role refusal on the other role |
| 15 the merchant's disclosure, as composed, beside the sale | yes | `disclosure/` compares the block on the offer and on the approval screen against the one the deployment registered, checks the quantity, the price, the expiry and the carriage beside it, and since 2026-09-12 that a product's block travels only where its product is and never in the standing text's place |
| 16 a physical box with goods used settles on the household's signature | yes | Nine probes in `binding/`: the statement, the empty settle refused, a signature over other lines or by another key refused, the assertion shape accepted, a disputed line off the charge, dispute limited to consumed lines, the next box withheld while a statement stands unsigned, and no statement where nothing was used |
| 17 binding, carriage and delivery integrity | yes | `binding/` checks ceremonial binding, statement carriage and carriage updates. `roles/` checks carriage on the split approval path |
| 18 household key and identifier binding | yes | `permissions/`, `approval/`, `binding/` and `roles/` exercise identifier shape and actor-bound signatures |
| 19 unspecified mandate refusal | yes | `permissions/` checks the named refusal when a household has a recorded mandate |

Clauses 43, 52 and 53 are outside §13 and are covered by `exit/`, which runs
against two hosts and asks each surface whether the second answers as the first
did.

What no probe here reaches is stated in the suite READMEs rather than left to be
found: the host's blindness is a property of what it stores rather than of its
API, a reminder refusal that is really an hour-long backoff outlasts any probe,
the routes an implementation does not have cannot be enumerated from outside,
and the lineage circle differenced against the acts stream still yields a
dateless form of inaction that nothing removes.

## Status

All fourteen suites are written. The full launcher needs the authenticated recovery and independent ledger fixtures described above. The standalone in-memory reference can drive the protocol probes.

`opacity/` and `exit/` were the last two written, and later than the rest for a
reason that was not schedule. Both test a hub rather than an offer engine:
`exit/` needs a node that can be exported and moved between hosts, and
`opacity/` has to probe for inference on a giver's response surface, which
means having a surface. Both waited until the hub surfaces were specified, so
that neither would fix the wrong interface.
