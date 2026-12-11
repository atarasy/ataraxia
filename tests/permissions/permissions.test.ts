import { sendProbe } from "../lib/transport";
import { beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  BASE,
  CO_SIGNER_KEY,
  HAS_PHYSICAL,
  HOUSEHOLD,
  MANDATE_STATE,
  PRICES,
  PRODUCTS,
  assertDecisions,
  assertMandate,
  call,
  canonicalMandate,
  coSignDecisions,
  conformingOffer,
  createConformingOffer,
  decide,
  findKey,
  freshHousehold,
  mandateOf,
  meansAnyOf,
  nameOf,
  ownMandate,
  settleSigned,
  signDecisions,
  signMandate,
  signWithdrawal,
  sleep,
  soon,
} from "../lib/probe.js";

/**
 * Clauses 37 to 42.
 *
 * Permission is asked at the moment of use, scoped and time-limited. Blanket
 * consent in a settings screen does not exist. The list is always visible and
 * each entry is revoked on its own.
 *
 * The ledger is a list of exceptions to "nobody but me", and the household's
 * own agent is not in it: clause 38 makes the person the default recipient,
 * which is not a permission. If it were, it could be revoked, and the hub
 * would stop working.
 */

const soon = (ms: number) => Date.now() + ms;

async function liveAction(household = HOUSEHOLD) {
  const opened = await call("POST", `/households/${encodeURIComponent(household)}/actions`, {
    describes: "drafting next week's order",
    expires_at: soon(60_000),
  });
  expect(opened.status).toBe(201);
  return (opened.body as { id: string }).id;
}

const grant = (household: string, body: Record<string, unknown>) =>
  call("POST", `/households/${encodeURIComponent(household)}/permissions`, body);

describe("permissions: asked at the moment of use (clause 37)", () => {
  test("a grant that names no live action is refused", async () => {
    // NOTE (mutation check, 2026-09-09): grant_without_an_action removed the
    // requirement. This assertion failed with 201, which is blanket consent in
    // a settings screen wearing the shape of a permission.
    const refused = await grant(HOUSEHOLD, {
      grantee: "merchant-1",
      scope: ["purchase_history"],
      purpose: "to draft next week's order",
      expires_at: soon(86_400_000),
      asked_from: "an-action-that-does-not-exist",
    });
    expect([400, 422]).toContain(refused.status);
  });

  test("a grant against a live action is accepted", async () => {
    // NOTE (mutation check, 2026-09-09): refuse_every_grant made every
    // grant fail. This assertion failed, and it exists so that the refusal
    // probes beside it cannot pass by refusing everything.
    const action = await liveAction();
    const granted = await grant(HOUSEHOLD, {
      grantee: "merchant-1",
      scope: ["purchase_history"],
      purpose: "to draft next week's order",
      expires_at: soon(86_400_000),
      asked_from: action,
    });
    expect(granted.status).toBe(201);
  });

  test("a permission with no expiry cannot be expressed", async () => {
    // NOTE (mutation check, 2026-09-09): permission_never_expires accepted an
    // expires_at in the past, failing the grant-refusal assertion. The old
    // note also claimed unlimited use. A disposable engine reproduction
    // against valence 22a6784 on 2026-09-13 retained expires_at 0 and returned
    // false from allows(). This probe checks grant validation, not whether an
    // expired permission can be used.
    const action = await liveAction();
    for (const expires of [0, Date.now() - 1000]) {
      const refused = await grant(HOUSEHOLD, {
        grantee: "merchant-1",
        scope: ["purchase_history"],
        purpose: "forever",
        expires_at: expires,
        asked_from: action,
      });
      expect([400, 422]).toContain(refused.status);
    }
  });

  test("a scope naming nothing is refused", async () => {
    // NOTE (mutation check, 2026-09-09): empty_scope_ok accepted an empty
    // scope. This assertion failed. A permission that names no field is
    // not scoped, which is half of clause 37.
    const action = await liveAction();
    const refused = await grant(HOUSEHOLD, {
      grantee: "merchant-1",
      scope: [],
      purpose: "everything",
      expires_at: soon(86_400_000),
      asked_from: action,
    });
    expect([400, 422]).toContain(refused.status);
  });
});

describe("permissions: the person is not a grantee (clause 38)", () => {
  test("the household's own agent cannot be granted a permission", async () => {
    // NOTE (mutation check, 2026-09-09): own_agent_is_a_grantee allowed it.
    // This assertion failed with 201. An entry for the person themselves is
    // revocable, and revoking it would switch off the hub on its owner.
    const action = await liveAction();
    const refused = await grant(HOUSEHOLD, {
      grantee: HOUSEHOLD,
      scope: ["purchase_history"],
      purpose: "to act for me",
      expires_at: soon(86_400_000),
      asked_from: action,
    });
    expect([400, 422]).toContain(refused.status);
  });
});

describe("permissions: always visible, revoked one at a time (clause 40)", () => {
  test("revoking appends rather than removing", async () => {
    // NOTE (mutation check, 2026-09-09): revoke_deletes_the_row dropped the
    // permission from the list instead of stamping it. This assertion failed
    // on the length. A list that forgets what was revoked is not "always
    // visible" about the past, and a person cannot audit what they once gave.
    const action = await liveAction();
    const granted = await grant(HOUSEHOLD, {
      grantee: "merchant-to-revoke",
      scope: ["purchase_history"],
      purpose: "to draft next week's order",
      expires_at: soon(86_400_000),
      asked_from: action,
    });
    const id = (granted.body as { id: string }).id;

    const before = await call("GET", `/households/${encodeURIComponent(HOUSEHOLD)}/permissions`);
    const beforeRows = (before.body as { permissions: unknown[] }).permissions.length;

    const revoked = await call(
      "POST",
      `/households/${encodeURIComponent(HOUSEHOLD)}/permissions/${id}/revoke`,
      {}
    );
    expect(revoked.status).toBe(200);

    const after = await call("GET", `/households/${encodeURIComponent(HOUSEHOLD)}/permissions`);
    const rows = (after.body as { permissions: { id: string; revoked_at: number | null }[] })
      .permissions;
    expect(rows.length).toBe(beforeRows);
    const row = rows.find((r) => r.id === id);
    expect(row).toBeDefined();
    expect(typeof row!.revoked_at).toBe("number");
  });

  test("revoking one leaves the others standing", async () => {
    // NOTE (mutation check, 2026-09-09): revoke_revokes_everything stamped
    // the whole list. This assertion failed. Clause 40 says each is
    // revoked individually.
    const action = await liveAction();
    const a = await grant(HOUSEHOLD, {
      grantee: "merchant-a",
      scope: ["purchase_history"],
      purpose: "a",
      expires_at: soon(86_400_000),
      asked_from: action,
    });
    const b = await grant(HOUSEHOLD, {
      grantee: "merchant-b",
      scope: ["lineage"],
      purpose: "b",
      expires_at: soon(86_400_000),
      asked_from: action,
    });
    await call(
      "POST",
      `/households/${encodeURIComponent(HOUSEHOLD)}/permissions/${(a.body as { id: string }).id}/revoke`,
      {}
    );
    const after = await call("GET", `/households/${encodeURIComponent(HOUSEHOLD)}/permissions`);
    const rows = (after.body as { permissions: { id: string; revoked_at: number | null }[] })
      .permissions;
    const other = rows.find((r) => r.id === (b.body as { id: string }).id);
    expect(other!.revoked_at).toBeNull();
  });

  test("revoking twice is refused rather than silently repeated", async () => {
    // NOTE (mutation check, 2026-09-09): revoke_deletes_the_row removed
    // the row, so the second call found nothing and answered 404 instead
    // of 409. This assertion failed on the status.
    const action = await liveAction();
    const granted = await grant(HOUSEHOLD, {
      grantee: "merchant-twice",
      scope: ["purchase_history"],
      purpose: "c",
      expires_at: soon(86_400_000),
      asked_from: action,
    });
    const id = (granted.body as { id: string }).id;
    const path = `/households/${encodeURIComponent(HOUSEHOLD)}/permissions/${id}/revoke`;
    expect((await call("POST", path, {})).status).toBe(200);
    expect((await call("POST", path, {})).status).toBe(409);
  });
});

describe("permissions: what the ledger does not carry (clause 39, 41)", () => {
  test("no field prices a permission", async () => {
    // NOTE (mutation check, 2026-09-09): compensation_on_permission added a
    // `compensation` to each row. This assertion failed. Clause 39 says no
    // capability to sell data is built, and a price on a permission is that
    // capability in one column.
    const read = await call("GET", `/households/${encodeURIComponent(HOUSEHOLD)}/permissions`);
    expect(read.status).toBe(200);
    const PRICES_A_GRANT = meansAnyOf([
      "compensation",
      "price",
      "fee",
      "payment",
      "reward",
      "amount",
    ]);
    expect(findKey(read.body, PRICES_A_GRANT)).toEqual([]);
    // Widened 2026-09-11: the ledger was walked and the answer the person is
    // shown when they grant was not. the_grant_response_prices_it put the
    // figure on that response, where a market in permissions would appear
    // first, and this probe stored nothing to see it in.
    const action = await liveAction();
    const granted = await grant(HOUSEHOLD, {
      grantee: "merchant-priced",
      scope: ["purchase_history"],
      purpose: "to see what a grant answers with",
      expires_at: soon(60_000),
      asked_from: action,
    });
    expect(granted.status).toBe(201);
    expect(findKey(granted.body, PRICES_A_GRANT)).toEqual([]);
  });

  test("no field names a model", async () => {
    // NOTE (mutation check, 2026-09-09): model_on_permission recorded which
    // model the grant was made against. This assertion failed. Clause 41 says
    // changing the model behind an agent moves neither the ledger nor the
    // records, and a model named on a row is a ledger that follows the model.
    const read = await call("GET", `/households/${encodeURIComponent(HOUSEHOLD)}/permissions`);
    expect(findKey(read.body, meansAnyOf(["model", "llm", "provider", "engine"]))).toEqual([]);
  });

  test("a grantee cannot list the household's permissions", async () => {
    // NOTE (mutation check, 2026-09-09): global_permissions_route
    // registered GET /permissions. This assertion failed. A grantee that
    // can read the ledger learns what else the household has granted, and
    // to whom.
    // The ledger is the household's view. A grantee that could read it would
    // learn what else the household has granted, and to whom.
    // Widened 2026-09-11: the clause is about the capability and not about the
    // spelling. a_grantee_can_list_what_it_holds registered the same listing
    // under the grantee rather than under the household, and this probe, which
    // asked for one path, saw nothing.
    for (const path of [
      "/permissions",
      "/grantees/merchant-1/permissions",
      "/permissions/merchant-1",
      "/grantees/merchant-1/grants",
    ]) {
      const read = await call("GET", path);
      expect(read.status).toBe(404);
    }
  });
});

describe("permissions: the ledger is consulted (clause 20, §7.4)", () => {
  /**
   * The probes above prove properties of the ledger. Until 2026-09-09 no read
   * path consulted it, so all of them proved properties of a list nothing
   * read. Duplicate avoidance is that path: one bit, under a grant, against a
   * live action, written into the recipient's own record.
   */
  test("a duplicate check without a grant is refused, and with one answers a bit", async () => {
    // NOTE (mutation check, 2026-09-09): duplicate_check_without_grant
    // answered without consulting the ledger. The first assertion failed
    // with 200: the recipient alone decides whether the query runs.
    const recipient = `${HOUSEHOLD}-recipient-${Math.random().toString(36).slice(2, 8)}`;
    const giver = `${HOUSEHOLD}-giver`;
    const action = await liveAction(recipient);

    const refused = await call("POST", `/households/${encodeURIComponent(recipient)}/duplicate-check`, {
      product: PRODUCTS[0],
      asked_by: giver,
      asked_from: action,
    });
    expect(refused.status).toBe(422);

    const granted = await grant(recipient, {
      grantee: giver,
      scope: ["duplicate_check"],
      purpose: "so a gift is not a duplicate",
      expires_at: soon(60_000),
      asked_from: action,
    });
    expect(granted.status).toBe(201);

    const answered = await call("POST", `/households/${encodeURIComponent(recipient)}/duplicate-check`, {
      product: PRODUCTS[0],
      asked_by: giver,
      asked_from: action,
    });
    expect(answered.status).toBe(200);
    expect(typeof (answered.body as { already_received: boolean }).already_received).toBe("boolean");
    // One bit and nothing else: no date, no merchant, no reference.
    expect(Object.keys(answered.body as object)).toEqual(["already_received"]);
  });

  test("who asked what is in the recipient's own record", async () => {
    // NOTE (mutation check, 2026-09-09): duplicate_check_unlogged answered
    // without writing the row. This assertion failed: one bit at a time is
    // still a read of the list, and the reads are the recipient's to see.
    const recipient = `${HOUSEHOLD}-recipient-${Math.random().toString(36).slice(2, 8)}`;
    const giver = `${HOUSEHOLD}-giver`;
    const action = await liveAction(recipient);
    await grant(recipient, {
      grantee: giver,
      scope: ["duplicate_check"],
      purpose: "so a gift is not a duplicate",
      expires_at: soon(60_000),
      asked_from: action,
    });
    await call("POST", `/households/${encodeURIComponent(recipient)}/duplicate-check`, {
      product: PRODUCTS[0],
      asked_by: giver,
      asked_from: action,
    });
    const record = await call("GET", `/households/${encodeURIComponent(recipient)}/queries`);
    expect(record.status).toBe(200);
    const rows = (record.body as { queries: { asked_by: string; product: string }[] }).queries;
    expect(rows.length).toBe(1);
    expect(rows[0]!.asked_by).toBe(giver);
    expect(rows[0]!.product).toBe(PRODUCTS[0]);
  });

  test("no route enumerates what a household has received (clause 20)", async () => {
    // The bit is the whole of what duplicate avoidance gives. A grant for it
    // does not open a list.
    const recipient = `${HOUSEHOLD}-recipient-${Math.random().toString(36).slice(2, 8)}`;
    const giver = `${HOUSEHOLD}-giver`;
    const action = await liveAction(recipient);
    await grant(recipient, {
      grantee: giver,
      scope: ["duplicate_check"],
      purpose: "so a gift is not a duplicate",
      expires_at: soon(60_000),
      asked_from: action,
    });
    for (const name of ["received", "gifts", "history", "inventory"]) {
      const read = await call("GET", `/households/${encodeURIComponent(recipient)}/${name}`);
      expect(read.status).toBe(404);
    }
  });
});

describe("mandates: a loosening needs its co-signers (clauses 46, 47, §16)", () => {
  /**
   * Until 2026-09-09 a mandate was a reference an offer carried, so clauses
   * 46 and 47 were promises: nothing held a ceiling and nothing could tell a
   * loosening from a tightening. What makes them checkable is writing down
   * which changes need whose signature.
   */
  const next = (over: Partial<typeof MANDATE_STATE>) => ({
    id: MANDATE_STATE.id,
    household: MANDATE_STATE.household,
    ceiling_out_of_network: MANDATE_STATE.ceiling_out_of_network,
    co_signers: MANDATE_STATE.co_signers,
    lapses_at: MANDATE_STATE.lapses_at,
    version: MANDATE_STATE.version + 1,
    ...over,
  });

  test("raising the ceiling without the co-signer is refused", async () => {
    // NOTE (mutation check, 2026-09-09): loosening_without_cosigner required
    // only the person. This assertion failed with 201: a protection set
    // while someone had capacity was loosened by one party alone.
    const raised = next({ ceiling_out_of_network: MANDATE_STATE.ceiling_out_of_network + 50000 });
    const refused = await call("POST", "/_node/mandates", {
      ...raised,
      signatures: signMandate(raised, false),
    });
    expect(refused.status).toBe(422);

    const accepted = await call("POST", "/_node/mandates", {
      ...raised,
      signatures: signMandate(raised, true),
    });
    expect(accepted.status).toBe(201);
    expect((accepted.body as { ceiling_out_of_network: number }).ceiling_out_of_network).toBe(
      raised.ceiling_out_of_network
    );
  });

  test("lowering the ceiling is the person's alone", async () => {
    // Clause 46: they may lower it. A tightening does not wait on anybody.
    const read = await call("GET", `/_node/mandates/${encodeURIComponent(MANDATE_STATE.id)}`);
    expect(read.status).toBe(200);
    const current = read.body as typeof MANDATE_STATE;
    const lowered = {
      id: current.id,
      household: current.household,
      ceiling_out_of_network: Math.max(0, current.ceiling_out_of_network - 1000),
      co_signers: current.co_signers,
      lapses_at: current.lapses_at,
      version: current.version + 1,
    };
    const accepted = await call("POST", "/_node/mandates", {
      ...lowered,
      signatures: signMandate(lowered, false),
    });
    expect(accepted.status).toBe(201);
  });

  test("dropping a co-signer is a loosening", async () => {
    const read = await call("GET", `/_node/mandates/${encodeURIComponent(MANDATE_STATE.id)}`);
    const current = read.body as typeof MANDATE_STATE;
    const dropped = {
      id: current.id,
      household: current.household,
      ceiling_out_of_network: current.ceiling_out_of_network,
      co_signers: [],
      lapses_at: current.lapses_at,
      version: current.version + 1,
    };
    const refused = await call("POST", "/_node/mandates", {
      ...dropped,
      signatures: { [dropped.household]: signMandate(dropped, false)[dropped.household]! },
    });
    expect(refused.status).toBe(422);
  });

  test("an offer over the ceiling is refused at presentation", async () => {
    // NOTE (mutation check, 2026-09-09): ceiling_not_enforced stopped
    // checking. This assertion failed with 200: the ceiling the person
    // signed bound nothing. Clause 46 is what a household sets against
    // merchants the registry does not list, and the reference deployment's
    // makers are not listed, so every candidate here counts toward it.
    // §16, question 54. The mandate is the offer's own household's.
    const own = await ownMandate({ ceiling_out_of_network: 1, co_signers: [], lapses_at: soon(600_000) });

    const created = await call("POST", "/offers", conformingOffer({ mandate: own.mandate.id, household: own.household }));
    expect(created.status).toBe(201);
    const presented = await call("POST", `/offers/${(created.body as { id: string }).id}/present`, {});
    expect(presented.status).toBe(422);
    // §16.6 names this refusal, and the engine answered to `over_ceiling` until
    // 2026-09-13 while this probe asserted that name: the suite was certifying
    // a word the specification never chose.
    expect(presented.text).toContain("mandate_ceiling_out_of_network");
  });

  test("a gift is held to its giver's out-of-network ceiling and not its recipient's (clause 46, §16.2)", async () => {
    // NOTE (mutation check, 2026-09-19): gift_out_of_network_is_the_recipients.
    // The first gift was refused on the recipient's ceiling of 1 and the second
    // presented past the giver's.
    //
    // Question 65, decided 2026-09-19. A gift charges its giver, and the
    // ceiling was read from the recipient's mandate, the mirror of question 60
    // at presentation. The reference deployment's makers are not listed, so
    // every candidate here counts towards the ceiling.
    const band = { min: Math.min(...Object.values(PRICES)), max: Math.max(...Object.values(PRICES)) };
    const tightRecipient = await ownMandate({ ceiling_out_of_network: 1, co_signers: [], lapses_at: soon(600_000) });
    const looseGiver = await ownMandate({ ceiling_out_of_network: 1_000_000, co_signers: [], lapses_at: soon(600_000) });
    const passes = await call("POST", "/offers", conformingOffer({
      purpose: "ceremonial", price_band: band, giver: looseGiver.household,
      household: tightRecipient.household, mandate: tightRecipient.mandate.id,
    }));
    expect(passes.status).toBe(201);
    expect((await call("POST", `/offers/${(passes.body as { id: string }).id}/present`, {})).status).toBe(200);

    const looseRecipient = await ownMandate({ ceiling_out_of_network: 1_000_000, co_signers: [], lapses_at: soon(600_000) });
    const tightGiver = await ownMandate({ ceiling_out_of_network: 1, co_signers: [], lapses_at: soon(600_000) });
    const refused = await call("POST", "/offers", conformingOffer({
      purpose: "ceremonial", price_band: band, giver: tightGiver.household,
      household: looseRecipient.household, mandate: looseRecipient.mandate.id,
    }));
    expect(refused.status).toBe(201);
    const presented = await call("POST", `/offers/${(refused.body as { id: string }).id}/present`, {});
    expect(presented.status).toBe(422);
    expect((presented.body as { error: string }).error).toBe("mandate_ceiling_out_of_network");
  });

  test("the hub answers a household's tightest out-of-network ceiling beside its daily one (§16.2)", async () => {
    // Question 65. An engine that is not this process reads the giver's
    // ceiling here, and refuses a hub that answers without it.
    const own = await ownMandate({ ceiling_out_of_network: 7, co_signers: [], lapses_at: soon(600_000) });
    const read = await call("GET", `/_node/mandates?household=${encodeURIComponent(own.household)}`);
    expect(read.status).toBe(200);
    expect((read.body as { ceiling_out_of_network: number }).ceiling_out_of_network).toBe(7);
  });

  test("a key registered under a name it does not have is refused (§13.2)", async () => {
    // NOTE (mutation check, 2026-09-16): identity_name_unchecked stops
    // comparing the name against the key. This assertion answered 201: the
    // squat question 55 exists to close, where whoever files a household's
    // name first holds the key its mandates and its decided sets are checked
    // against.
    //
    // §13.2, condition 18. The probe takes no name from any other probe: the
    // name it sends is one no key here has, and a name that is refused is a
    // name nobody holds.
    const mine = generateKeyPairSync("ed25519");
    const theirs = generateKeyPairSync("ed25519");
    const pemOf = (p: ReturnType<typeof generateKeyPairSync>) =>
      p.publicKey.export({ type: "spki", format: "pem" }).toString();
    const wrong = await call("POST", "/_identities", { key: nameOf(pemOf(mine)), public_key: pemOf(theirs) });
    expect(wrong.status).toBe(422);
    expect((wrong.body as { error: string }).error).toBe("name_is_not_the_key");
    // And the key under its own name is taken, so the refusal above is not a
    // route that refuses everything.
    expect((await call("POST", "/_identities", { key: nameOf(pemOf(mine)), public_key: pemOf(mine) })).status).toBe(201);
    // Clause 22. A name that claims to be no key is still the registry's to
    // hand out once, and a second, different key under it is refused. The
    // same key again is not: a household registers its own on every host it
    // reaches, and a move brings it to one that may already hold it.
    const free = `probe-identity-${Math.random().toString(36).slice(2, 10)}`;
    expect((await call("POST", "/_identities", { key: free, public_key: pemOf(mine) })).status).toBe(201);
    expect((await call("POST", "/_identities", { key: free, public_key: pemOf(mine) })).status).toBe(201);
    const taken = await call("POST", "/_identities", { key: free, public_key: pemOf(theirs) });
    expect(taken.status).toBe(409);
    expect((taken.body as { error: string }).error).toBe("identity_exists");
  });

  test("an offer reads only its own household's mandate (§16)", async () => {
    // NOTE (mutation check, 2026-09-16): offer_mandate_shape_unchecked lets an
    // offer name a mandate outside its household. The first assertion answered
    // 201 where 422 was expected.
    //
    // Question 54, decided 2026-09-16. An offer named a mandate id and read
    // its ceilings, its cooling window and its co-signers through it, whoever
    // they belonged to. A mandate of another household is unknown to this
    // offer, which §16.2 leaves alone. The second offer is the owner's, and
    // the same ceiling refuses it, so the first is not passing because the
    // mandate was never read.
    const theirs = await ownMandate({ ceiling_out_of_network: 1, co_signers: [], lapses_at: soon(600_000) });
    // §13.2, question 55, decided 2026-09-16. An offer of another household
    // can no longer name this mandate at all: a mandate identifier begins with
    // its household's, which is that household's key. What question 54 made a
    // check is now a property of the identifier, and this is where the suite
    // asks for it.
    const elsewhere = await call("POST", "/offers", conformingOffer({ mandate: theirs.mandate.id }));
    expect(elsewhere.status).toBe(422);
    expect((elsewhere.body as { error: string }).error).toBe("name_is_not_the_key");
    const owned = await call("POST", "/offers", conformingOffer({ mandate: theirs.mandate.id, household: theirs.household }));
    expect(owned.status).toBe(201);
    const refused = await call("POST", `/offers/${(owned.body as { id: string }).id}/present`, {});
    expect(refused.status).toBe(422);
    expect((refused.body as { error: string }).error).toBe("mandate_ceiling_out_of_network");
  });

  test("an offer names a mandate this household has, where it has any (§16.2)", async () => {
    // NOTE (mutation check, 2026-09-16): offer_names_any_label. The phantom
    // offer presented, and then settled with the household's daily ceiling and
    // cooling window unapplied.
    //
    // Question 56's first half, decided 2026-09-16. An unknown mandate is left
    // alone, which let a presenter name any label after the household's own
    // prefix and get an offer with no ceiling and no cooling window, having
    // recorded nothing, imported nothing and forged nothing. The household
    // cannot see it: the decided set's signed bytes name the offer and its
    // candidates and not the mandate.
    const own = await ownMandate({ ceiling_out_of_network: 10_000_000, co_signers: [], lapses_at: soon(600_000) });
    const phantom = await call("POST", "/offers", conformingOffer({
      household: own.household,
      mandate: `${own.household}.presenter-chose-this`,
    }));
    expect(phantom.status).toBe(201);
    const refused = await call("POST", `/offers/${(phantom.body as { id: string }).id}/present`, {});
    expect(refused.status).toBe(422);
    expect((refused.body as { error: string }).error).toBe("mandate_unknown");
    // The household's own mandate still presents, so this is not a rule that
    // refuses everything.
    const mine = await call("POST", "/offers", conformingOffer({ household: own.household, mandate: own.mandate.id }, 3));
    expect(mine.status).toBe(201);
    expect((await call("POST", `/offers/${(mine.body as { id: string }).id}/present`, {})).status).toBe(200);
  });

  test("a protection set after an offer was presented still reaches it (§16.2)", async () => {
    // NOTE (mutation check, 2026-09-16): offer_names_any_label. The settlement
    // went through, with the cooling window the household had set unapplied.
    //
    // The refusal belongs wherever the mandate is read and not at presentation
    // alone: a presenter has only to present before the household sets its
    // first protection, which is the ordinary order for a new member. The
    // probe above asks for the presentation half; this asks for the half that
    // is reached after it.
    const household = freshHousehold();
    const offer = await createConformingOffer({
      household,
      mandate: mandateOf(household, "presenter-chose-this"),
    });
    expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
    const mandate = {
      id: mandateOf(household), household, ceiling_out_of_network: 10_000_000,
      ceiling_daily: null, cooling_seconds: 3600, co_signers: [] as string[],
      lapses_at: soon(600_000), version: 1,
    };
    const recorded = await call("POST", "/_node/mandates", { ...mandate, signatures: signMandate(mandate, false) });
    expect([recorded.status, recorded.text]).toEqual([201, recorded.text]);
    const decided = await decide(offer.id, {
      decisions: offer.candidates.map((c) => ({ candidate: c.id, valence: "returned" as const })),
    });
    expect(decided.status).toBe(200);
    const settled = await call("POST", `/offers/${offer.id}/settle`, {});
    expect(settled.status).toBe(422);
    expect((settled.body as { error: string }).error).toBe("mandate_unknown");
  });

  test("a lapsed mandate carries no offer", async () => {
    // NOTE (mutation check, 2026-09-09): lapsed_mandate_still_works skipped
    // the check. This assertion failed with 200. Clause 58: a standing
    // mandate lapses unless renewed, and lapsing has to stop something.
    const own = await ownMandate({ ceiling_out_of_network: 10_000_000, co_signers: [], lapses_at: soon(2000) });

    const created = await call("POST", "/offers", conformingOffer({ mandate: own.mandate.id, household: own.household }));
    expect(created.status).toBe(201);
    await sleep(2500);
    const presented = await call("POST", `/offers/${(created.body as { id: string }).id}/present`, {});
    expect(presented.status).toBe(422);
    // §16.6. **The refusal names itself**, and this asserted the substring
    // "lapsed", which an implementation answering `expired_mandate` or
    // `has_lapsed` passes. The section's whole subject is that a person can
    // tell one `422` from another, so the name is the thing to check.
    // Measured 2026-09-13 by `scripts/refusals.py`, which reported this one of
    // §16.6's four names as asserted by nothing.
    expect((presented.body as { error: string }).error).toBe("mandate_lapsed");
  });

  test("a version that is not the next one is refused", async () => {
    const stale = next({ version: MANDATE_STATE.version });
    const refused = await call("POST", "/_node/mandates", {
      ...stale,
      signatures: signMandate(stale, true),
    });
    expect([409, 422]).toContain(refused.status);
  });
});

describe("mandates: the thresholds a person sets are enforced (§16.3, §16.4, §16.5)", () => {
  /**
   * Written 2026-09-10, when the ceiling and the lapse were the only two
   * protections a mandate carried. `04` §8 of the concept documents proposed
   * the other three and nothing was built; these probes and the mutations
   * beside them are what makes them more than a proposal.
   *
   * Each test sets its protection, uses it, and puts the mandate back. A
   * protection left on the shared fixture would fail every suite that settles
   * afterwards, which is the shape of a mutation that breaks the fixture
   * rather than one the corpus catches.
   *
   * §16, questions 54 and 55. Each test now has a household and a mandate of
   * its own. An offer reads only its own household's mandate, so the shared
   * fixture's mandate no longer reached the fresh household every offer was
   * made for, and making every offer under the fixture's household instead
   * ran that household out of products nobody had offered it.
   */
  let own: Awaited<ReturnType<typeof ownMandate>>;
  beforeEach(async () => {
    own = await ownMandate();
  });
  const mine = () => ({ household: own.household, mandate: own.mandate.id });

  const current = async () => {
    const read = await call("GET", `/_node/mandates/${encodeURIComponent(own.mandate.id)}`);
    expect(read.status).toBe(200);
    return read.body as {
      id: string;
      household: string;
      ceiling_out_of_network: number;
      ceiling_daily: number | null;
      cooling_seconds: number | null;
      co_signers: string[];
      lapses_at: number;
      version: number;
    };
  };

  const put = async (over: Record<string, unknown>, withCoSigner: boolean) => {
    const now = await current();
    const next = { ...now, ...over, version: now.version + 1 };
    return {
      response: await call("POST", "/_node/mandates", {
        ...next,
        signatures: signMandate(next, withCoSigner),
      }),
      next,
    };
  };

  /**
   * Put the mandate back as it was, if a probe's write went through.
   *
   * A probe that expects a refusal writes nothing when the engine is right,
   * and under the mutation it exists to catch it writes whatever it sent into
   * the shared mandate. Measured 2026-09-11: assertion_challenge_unchecked
   * failed fifteen probes, most of them in other suites that settle, because a
   * version probe left a cooling window behind. A probe that fails for the
   * right reason must not take the corpus down with it.
   */
  const restore = async (was: Awaited<ReturnType<typeof current>>) => {
    const now = await current();
    if (now.version === was.version) return;
    const back = { ...was, version: now.version + 1 };
    expect(
      (await call("POST", "/_node/mandates", { ...back, signatures: signMandate(back, true) })).status
    ).toBe(201);
  };

  const keepEverything = (offer: { candidates: { id: string }[] }) =>
    offer.candidates.map((c) => ({ candidate: c.id, valence: "kept", kept_as: "self" }));

  /** An offer a person can decide on: created, then presented. */
  const presented = async () => {
    const offer = await createConformingOffer(mine());
    const shown = await call("POST", `/offers/${offer.id}/present`, {});
    expect(shown.status).toBe(200);
    return shown.body as { id: string; candidates: { id: string; category: string | null }[] };
  };

  test("a settlement above the daily ceiling is refused, and the refusal names it", async () => {
    // NOTE (mutation check, 2026-09-10): daily_ceiling_ignored drops the sum
    // at settlement. This assertion failed with 200: a ceiling the person
    // signed bound nothing at all.
    const set = await put({ ceiling_daily: 1 }, false);
    expect(set.response.status).toBe(201);
    try {
      const offer = await presented();
      const decided = await decide(offer.id, { decisions: keepEverything(offer) });
      expect(decided.status).toBe(200);
      const settled = await call("POST", `/offers/${offer.id}/settle`, {});
      expect(settled.status).toBe(422);
      // §16.6. Four refusals share this status code. A `422` that does not say
      // which threshold refused is one no person can act on.
      expect((settled.body as { error: string }).error).toBe("mandate_ceiling_daily");
    } finally {
      // Removing a ceiling is a loosening, so it needs the co-signer.
      expect((await put({ ceiling_daily: null }, true)).response.status).toBe(201);
    }
  });

  test("no daily ceiling is not a ceiling of zero", async () => {
    // §16. Absent is not zero, which is the difference between "the person set
    // no daily limit" and "the person set one that refuses everything".
    const mandate = await current();
    expect(mandate.ceiling_daily).toBe(null);
    const offer = await presented();
    const decided = await decide(offer.id, { decisions: keepEverything(offer) });
    expect(decided.status).toBe(200);
    const settled = await call("POST", `/offers/${offer.id}/settle`, {});
    expect(settled.status).toBe(200);
    expect((settled.body as { charged: number }).charged).toBeGreaterThan(0);
  });

  test("the refusals of §16.5 name themselves (§16.6)", async () => {
    // **`cooling_over` and `no_cooling` were asserted by nothing.** The first
    // lost its only assertion on 2026-09-13, when the probe carrying it was
    // rewritten for question 43, and the second never had one. Neither was
    // named in the specification either, so no check could ask for them;
    // §16.5 names all three since the same day. A refusal a person cannot
    // tell from another is what §16.6 exists against, and `scripts/refusals.py`
    // in the reference's repository is what found these two.
    //
    // With no window, taking a decided set back is refused for that reason.
    const offer = await presented();
    expect((await decide(offer.id, { decisions: keepEverything(offer) })).status).toBe(200);
    const none = await call("DELETE", `/offers/${offer.id}/decisions`, undefined);
    expect(none.status).toBe(422);
    expect((none.body as { error: string }).error).toBe("no_cooling");

    // With one, it is refused once the window has closed. A household of its
    // own, because a second offer of the same products to the first household
    // offers nothing it has not already been offered (§5.1).
    own = await ownMandate({ cooling_seconds: 1 });
    const second = await presented();
    expect((await decide(second.id, { decisions: keepEverything(second) })).status).toBe(200);
    await sleep(1_500);
    const late = await call("DELETE", `/offers/${second.id}/decisions`, undefined);
    expect(late.status).toBe(422);
    expect((late.body as { error: string }).error).toBe("cooling_over");
  });

  test("taking a signed set back is signed too (\u00a716.5)", async () => {
    // NOTE (mutation check, 2026-09-20): withdraw_takes_any_caller. Both
    // refusal assertions read 200: a caller holding nothing but the offer id
    // put a signed set back to `presented`.
    //
    // Decided 2026-09-20, after the third refutation pass over question 68.
    // Each half was known: \u00a716.1 recorded in 2026-09-11 that this route asked
    // for no signature, and question 68 made the window the longest across
    // every mandate the household holds. **The window is the interval in
    // which the route is open**, so the change lengthened it, and the pass
    // joined the two: a recipient's written refusal of a gift was taken back
    // five days later by a caller holding the offer id, \u00a712 defaulted the
    // line at the expiry, and the giver was charged for a gift refused in
    // writing.
    own = await ownMandate({ cooling_seconds: 3600 });
    const offer = await presented();
    const decided = await decide(offer.id, { decisions: keepEverything(offer) });
    expect(decided.status).toBe(200);
    const decidedAt = (decided.body as { decided_at: number }).decided_at;
    expect(typeof decidedAt).toBe("number");

    // Nothing at all, which is what the route took until this rule. It goes
    // past `call`, because `call` signs a withdrawal that carries no body so
    // that every probe about something else keeps working.
    const bare = await sendProbe(BASE, "DELETE", `/offers/${offer.id}/decisions`);
    expect([bare.status, bare.text]).toEqual([400, expect.any(String)]);

    // A signature over another moment is another set's, and does not cover
    // this one: a signature seen on the way is spent when the set is decided
    // again.
    const stale = await call("DELETE", `/offers/${offer.id}/decisions`, {
      signature: signWithdrawal(offer.id, decidedAt - 1),
    });
    expect([stale.status, stale.text]).toEqual([422, stale.text]);
    expect((stale.body as { error: string }).error).toBe("bad_signature");

    // The household's own signature takes it back.
    const taken = await call("DELETE", `/offers/${offer.id}/decisions`, {
      signature: signWithdrawal(offer.id, decidedAt),
    });
    expect([taken.status, taken.text]).toEqual([200, taken.text]);
    expect((taken.body as { state: string }).state).toBe("presented");
  });

  test.if(HAS_PHYSICAL)("a cooling window does not bar a statement the household signs", async () => {
    // NOTE (mutation check, 2026-09-13): cooling_bars_a_statement restores the
    // window over a statement settlement. The settle assertion failed with
    // 422 mandate_cooling.
    //
    // Question 42, decided 2026-09-13. §11 moves a box out of `presented`
    // when a collection resolves its last line, stamping the window's start
    // with the collection's own moment, so a box the household never answered
    // sat inside a window: its signature was refused for the whole window and
    // discarded, while §6.5's block on the presenter's next box stood. A
    // member who set a day lost a day of deliveries after every swap with
    // anything used. Where the statement is the application there is nothing
    // to take back and nothing to cool.
    const set = await put({ cooling_seconds: 3600 }, false);
    expect(set.response.status).toBe(201);
    try {
      const created = await call("POST", "/offers", conformingOffer({ ...mine(), binding: "physical" }));
      expect(created.status).toBe(201);
      const offer = created.body as { id: string; candidates: { id: string }[] };
      expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
      const [used, ...rest] = offer.candidates;
      expect((await call("POST", `/offers/${offer.id}/delivery`, {
        carriage: 300, code: `dc-cool-${offer.id.slice(0, 8)}`, status: "delivered",
      })).status).toBe(201);
      expect((await call("POST", `/offers/${offer.id}/recovery`, {
        returned: rest.map((c) => c.id), consumed: [used!.id],
      })).status).toBe(200);
      const settled = await settleSigned(offer.id);
      expect(settled.status).toBe(200);
    } finally {
      // Shortening cooling is a loosening and removing it is the shortest,
      // which is how the test beside this one puts it back.
      expect((await put({ cooling_seconds: null }, true)).response.status).toBe(201);
    }
  });

  test("a set inside its cooling window does not settle, and can be taken back", async () => {
    // NOTE (mutation check, 2026-09-10): cooling_settles_immediately drops the
    // window. This assertion failed with 200: a decision the person could
    // still take back was already money.
    const set = await put({ cooling_seconds: 3600 }, false);
    expect(set.response.status).toBe(201);
    try {
      const offer = await presented();
      const decided = await decide(offer.id, { decisions: keepEverything(offer) });
      expect(decided.status).toBe(200);
      expect((decided.body as { state: string }).state).toBe("decided");

      const early = await call("POST", `/offers/${offer.id}/settle`, {});
      expect(early.status).toBe(422);
      expect((early.body as { error: string }).error).toBe("mandate_cooling");

      // §16.5. Taking it back is the person's alone and needs no co-signer.
      const withdrawn = await call("DELETE", `/offers/${offer.id}/decisions`, undefined);
      expect(withdrawn.status).toBe(200);
      // A second take-back has nothing to take: the offer is `presented`.
      const again = await call("DELETE", `/offers/${offer.id}/decisions`, undefined);
      expect((again.body as { error: string }).error).toBe("bad_state");
      expect((withdrawn.body as { state: string }).state).toBe("presented");
      const back = (withdrawn.body as { candidates: { valence: string }[] }).candidates;
      expect(back.every((c) => c.valence === "offered")).toBe(true);
    } finally {
      // Shortening cooling is a loosening, and removing it is the shortest.
      expect((await put({ cooling_seconds: null }, true)).response.status).toBe(201);
    }
  });

  /**
   * §13.2. A second mandate of this household's own, at version 1, signed by
   * the household alone. Recording one is not refused and question 68 did not
   * change that, which is why question 56's first attempt was refused. What
   * changed is that the values on it no longer govern by themselves. (This
   * said until the first refutation pass over question 68 that nobody is
   * frozen out by a co-signer whose key nobody holds; such a mandate does
   * bind every label, for at most the year §16.1 allows its lapse.)
   */
  const secondLabel = async (over: Record<string, unknown> = {}) => {
    const second = {
      id: mandateOf(own.household, "2"),
      household: own.household,
      ceiling_out_of_network: 10_000_000,
      ceiling_daily: null as number | null,
      cooling_seconds: null as number | null,
      co_signers: [] as string[],
      lapses_at: soon(600_000),
      version: 1,
      ...over,
    };
    const recorded = await call("POST", "/_node/mandates", {
      ...second,
      signatures: signMandate(second, false),
    });
    expect([recorded.status, recorded.text]).toEqual([201, recorded.text]);
    return second;
  };

  test("a second mandate does not raise the ceiling the household set on another (clause 47, §16.2)", async () => {
    // NOTE (mutation check, 2026-09-19): own_offer_reads_its_named_ceiling
    // puts back the read of the named mandate alone. The refusal assertion
    // answered 200: the offer presented at the second label's ceiling.
    //
    // Question 68, decided 2026-09-19, and measured before it: a household
    // holding `.m` with a ceiling of 0 and a co-signer was refused `unsigned`
    // when it loosened that mandate, recorded `.2` at version 1 alone with a
    // ceiling of 1,000,000, and presented an offer of 1,200 entirely outside
    // the network under the second label. A protection a household walks
    // around by writing a new label is not one, so its own offers are held to
    // the tightest live value across every mandate it holds.
    const was = await current();
    expect((await put({ ceiling_out_of_network: 0 }, false)).response.status).toBe(201);
    try {
      const second = await secondLabel({ ceiling_out_of_network: 10_000_000 });
      const created = await call("POST", "/offers", conformingOffer({
        household: own.household,
        mandate: second.id,
      }));
      expect(created.status).toBe(201);
      const shown = await call("POST", `/offers/${(created.body as { id: string }).id}/present`, {});
      expect(shown.status).toBe(422);
      expect((shown.body as { error: string }).error).toBe("mandate_ceiling_out_of_network");
    } finally {
      await restore(was);
    }

    // And this is not a rule that refuses every second label. A household
    // whose mandates are all loose presents under one, which is what says the
    // refusal above came from the tightest value and not from the label.
    own = await ownMandate({ ceiling_out_of_network: 10_000_000, co_signers: [], lapses_at: soon(600_000) });
    const loose = await secondLabel({ ceiling_out_of_network: 10_000_000 });
    const fine = await call("POST", "/offers", conformingOffer({ household: own.household, mandate: loose.id }));
    expect(fine.status).toBe(201);
    expect((await call("POST", `/offers/${(fine.body as { id: string }).id}/present`, {})).status).toBe(200);
  });

  test("a second mandate does not raise the daily ceiling either (§16.3)", async () => {
    // NOTE (mutation check, 2026-09-19): own_settle_reads_its_named_daily_ceiling
    // reads the ceiling for a gift's giver alone, as before question 68. The
    // refusal assertion answered 200.
    const was = await current();
    expect((await put({ ceiling_daily: 1 }, false)).response.status).toBe(201);
    try {
      const second = await secondLabel({ ceiling_daily: null });
      const offer = await createConformingOffer({ household: own.household, mandate: second.id });
      expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
      expect((await decide(offer.id, { decisions: keepEverything(offer) })).status).toBe(200);
      const settled = await call("POST", `/offers/${offer.id}/settle`, {});
      expect(settled.status).toBe(422);
      expect((settled.body as { error: string }).error).toBe("mandate_ceiling_daily");
    } finally {
      // Removing a ceiling is a loosening, so it needs the co-signer.
      expect((await put({ ceiling_daily: null }, true)).response.status).toBe(201);
      await restore(was);
    }
  });

  test("a second mandate does not shorten the cooling window either (§16.5)", async () => {
    // NOTE (mutation check, 2026-09-19): settle_cooling_reads_the_named_mandate,
    // withdraw_cooling_reads_the_named_mandate and cooling_takes_the_shortest.
    // Under each, the second label's window of a second had closed by the time
    // the set was settled: the settle assertion answered 200 for the first and
    // the third, and the take-back answered 422 cooling_over for the second.
    //
    // The tightest window is the longest one, which is the one place in §16
    // where the tighter value is the larger.
    const was = await current();
    expect((await put({ cooling_seconds: 3600 }, false)).response.status).toBe(201);
    try {
      const second = await secondLabel({ cooling_seconds: 1 });
      const offer = await createConformingOffer({ household: own.household, mandate: second.id });
      expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
      expect((await decide(offer.id, { decisions: keepEverything(offer) })).status).toBe(200);
      await sleep(1_500);
      const early = await call("POST", `/offers/${offer.id}/settle`, {});
      expect(early.status).toBe(422);
      expect((early.body as { error: string }).error).toBe("mandate_cooling");
      // The other side of the same window: the set can still be taken back,
      // which is what the window is for.
      const withdrawn = await call("DELETE", `/offers/${offer.id}/decisions`, undefined);
      expect([withdrawn.status, withdrawn.text]).toEqual([200, withdrawn.text]);
    } finally {
      // Shortening cooling is a loosening, and removing it is the shortest.
      expect((await put({ cooling_seconds: null }, true)).response.status).toBe(201);
      await restore(was);
    }
  });

  test("the hub answers a household's protections, not its rows (§13.1, §16.2, §16.3, §16.5)", async () => {
    // NOTE (mutation check, 2026-09-19): hub_household_drops_out_of_network
    // and hub_household_drops_cooling. Each field's assertion answered
    // undefined, which is what an engine on the other side of §13.1 would
    // have read as "the household set none".
    //
    // Question 68. The route carried `has` and the tightest daily ceiling; it
    // carries the tightest out-of-network ceiling and the longest cooling
    // window too, because an engine that holds no register reads all three
    // there. Still three numbers and a bit, and still not the rows.
    const was = await current();
    expect((await put({ ceiling_out_of_network: 1, ceiling_daily: 99, cooling_seconds: 77 }, false)).response.status).toBe(201);
    try {
      await secondLabel({ ceiling_out_of_network: 10_000_000, ceiling_daily: 5, cooling_seconds: 7 });
      const answered = await call("GET", `/_node/mandates?household=${encodeURIComponent(own.household)}`);
      expect(answered.status).toBe(200);
      expect(answered.body).toMatchObject({
        has: true,
        ceiling_out_of_network: 1,
        ceiling_daily: 5,
        cooling_seconds: 77,
      });
    } finally {
      expect((await put({ ceiling_daily: null, cooling_seconds: null }, true)).response.status).toBe(201);
      await restore(was);
    }
  });

  test("bringing a co-signed mandate's lapse forward needs the co-signer (§16.1)", async () => {
    // NOTE (mutation check, 2026-09-19): lapse_forward_is_the_households_alone.
    // The refusal assertion answered 201: the household alone brought the
    // co-signed lapse forward.
    //
    // Decided 2026-09-19 after the first refutation pass over question 68,
    // which measured the escape that question left open: bringing a lapse
    // forward counted as a tightening, so a household holding a tight mandate
    // with a co-signer moved its lapse to a second away, alone, and once it
    // had lapsed the loose label beside it governed every offer. Bringing it
    // forward takes the co-signers' protection away sooner, so it needs them.
    const was = await current();
    expect(was.co_signers.length).toBeGreaterThan(0);
    expect((await put({ ceiling_out_of_network: 0 }, false)).response.status).toBe(201);
    try {
      const second = await secondLabel({ ceiling_out_of_network: 10_000_000 });
      const alone = await put({ lapses_at: soon(1_000) }, false);
      expect(alone.response.status).toBe(422);
      expect((alone.response.body as { error: string }).error).toBe("unsigned");
      await sleep(1_500);
      // So the tight mandate is still live, and still binds the second label.
      const created = await call("POST", "/offers", conformingOffer({ household: own.household, mandate: second.id }));
      expect(created.status).toBe(201);
      const shown = await call("POST", `/offers/${(created.body as { id: string }).id}/present`, {});
      expect(shown.status).toBe(422);
      expect((shown.body as { error: string }).error).toBe("mandate_ceiling_out_of_network");
    } finally {
      await restore(was);
    }

    // A mandate that names nobody is the household's alone, lapse included.
    own = await ownMandate({ co_signers: [], lapses_at: soon(600_000) });
    const mine = await put({ lapses_at: soon(300_000) }, false);
    expect([mine.response.status, mine.response.text]).toEqual([201, mine.response.text]);
  });

  test("a lapse does not end the window of a set already decided (§16.5)", async () => {
    // NOTE (mutation check, 2026-09-19): settle_window_not_fixed,
    // withdraw_window_not_fixed and decision_fixes_nothing. The first two
    // failed at the settle and the take-back respectively, the settle
    // answering 200 and the take-back 422 no_cooling; the third at the settle.
    //
    // Decided 2026-09-19 after the first refutation pass over question 68,
    // which measured this with nobody acting at all: question 68 read the
    // longest window among the mandates live at settlement, so a set decided
    // inside a day's window settled once the one mandate that set the window
    // had lapsed, and could no longer be taken back. The window a set was
    // decided under is fixed at its decision.
    own = await ownMandate({ cooling_seconds: 3600, lapses_at: soon(3_000) });
    const offer = await presented();
    expect((await decide(offer.id, { decisions: keepEverything(offer) })).status).toBe(200);
    await sleep(3_500);
    const early = await call("POST", `/offers/${offer.id}/settle`, {});
    expect(early.status).toBe(422);
    expect((early.body as { error: string }).error).toBe("mandate_cooling");
    const withdrawn = await call("DELETE", `/offers/${offer.id}/decisions`, undefined);
    expect([withdrawn.status, withdrawn.text]).toEqual([200, withdrawn.text]);
  });

  test("a lapse does not remove the daily ceiling of a set already decided (§16.3)", async () => {
    // NOTE (mutation check, 2026-09-19): settle_daily_not_fixed and
    // decision_fixes_nothing. Under each the settle answered 200.
    //
    // The same pass measured a set decided under a daily ceiling of 500
    // charged 900 once the mandate that set it had lapsed. A presenter that
    // can read a lapse date, which the household's export hands to anyone,
    // could present just before it and settle just after.
    own = await ownMandate({ ceiling_daily: 1, lapses_at: soon(3_000) });
    const offer = await presented();
    expect((await decide(offer.id, { decisions: keepEverything(offer) })).status).toBe(200);
    await sleep(3_500);
    const settled = await call("POST", `/offers/${offer.id}/settle`, {});
    expect(settled.status).toBe(422);
    expect((settled.body as { error: string }).error).toBe("mandate_ceiling_daily");
  });

  test.if(HAS_PHYSICAL)("a box its collection decided keeps the daily ceiling live at the collection (§16.3, §11.2)", async () => {
    // NOTE (mutation check, 2026-09-19): collection_fixes_nothing,
    // collection_route_fixes_nothing and settle_daily_not_fixed. Under each
    // the signed statement settled.
    //
    // A box the household never answered is decided by its collection, and
    // settles on the household's signature over the statement, which can be
    // days later. The ceiling live at the collection is the one it keeps.
    own = await ownMandate({ ceiling_daily: 1, lapses_at: soon(3_000) });
    const created = await call("POST", "/offers", conformingOffer({ ...mine(), binding: "physical" }));
    expect(created.status).toBe(201);
    const offer = created.body as { id: string; candidates: { id: string }[] };
    expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
    const [used, ...rest] = offer.candidates;
    expect((await call("POST", `/offers/${offer.id}/delivery`, {
      carriage: 300, code: `dc-lapse-${offer.id.slice(0, 8)}`, status: "delivered",
    })).status).toBe(201);
    expect((await call("POST", `/offers/${offer.id}/recovery`, {
      returned: rest.map((c) => c.id), consumed: [used!.id],
    })).status).toBe(200);
    await sleep(3_500);
    const settled = await settleSigned(offer.id);
    expect(settled.status).toBe(422);
    expect((settled.body as { error: string }).error).toBe("mandate_ceiling_daily");
  });

  test("a mandate lapses at most 400 days after it is recorded (§16.1, clause 58)", async () => {
    // NOTE (mutation check, 2026-09-19): lapse_unbounded. The refusal
    // assertion answered 201 for a lapse in the year 9999.
    // NOTE (mutation check, 2026-09-20): lapse_bound_is_a_year. The 367-day
    // and 400-day assertions read 422 lapse_too_far at a bound of 366.
    //
    // Decided 2026-09-19 with the probe above. A mandate naming a co-signer
    // nobody holds binds every offer its household makes (question 68), and
    // only its co-signers can bring its lapse forward, so the lapse is how
    // long it holds the household. The first refutation pass over question 68
    // recorded one lapsing in the year 9999.
    //
    // **The bound is 400 days and not 366**, decided 2026-09-20 after the
    // second pass measured what a year plus a day of slack is spent on: the
    // reference hub computes the lapse on the member's own device, so a phone
    // two days fast had every button on its protections screen refused. The
    // bound is there to bound the freeze, so the tolerance is 35 days and a
    // renewal from a device a week fast records.
    const DAY = 86_400_000;
    const was = await current();
    try {
      for (const lapses_at of [Date.UTC(9999, 0, 1), soon(401 * DAY)]) {
        const far = await put({ lapses_at }, true);
        expect(far.response.status).toBe(422);
        expect((far.response.body as { error: string }).error).toBe("lapse_too_far");
      }
      // A device a week fast renews to 372 days by the host's clock, and 400
      // days is the bound itself.
      for (const days of [365, 367, 372, 400]) {
        const ok = await put({ lapses_at: soon(days * DAY) }, true);
        expect([days, ok.response.status, ok.response.text]).toEqual([days, 201, ok.response.text]);
      }
    } finally {
      await restore(was);
    }
  });


  test("a cooling window is at most 30 days (§16.5)", async () => {
    // NOTE (mutation check, 2026-09-20): cooling_unbounded. Both refusal
    // assertions read 201, and a window of thirty years recorded.
    //
    // Decided 2026-09-20, after the second refutation pass over question 68.
    // A decided set keeps the window it was decided under, so the window
    // outlives the mandate that set it, and nothing bounded the window: the
    // pass recorded thirty years, decided a set, dropped the window a second
    // later and alone, and that set could never settle while the household's
    // own mandate showed no window at all. Lengthening is a tightening, so
    // this needs no co-signer and no attacker.
    const DAY_SECONDS = 86_400;
    const was = await current();
    try {
      for (const cooling_seconds of [30 * 365 * DAY_SECONDS, 30 * DAY_SECONDS + 1]) {
        const long = await put({ cooling_seconds }, true);
        expect([cooling_seconds, long.response.status]).toEqual([cooling_seconds, 422]);
        expect((long.response.body as { error: string }).error).toBe("cooling_too_long");
      }
      const bound = await put({ cooling_seconds: 30 * DAY_SECONDS }, true);
      expect([bound.response.status, bound.response.text]).toEqual([201, bound.response.text]);
    } finally {
      await restore(was);
    }
  });

  test("a confirmation taken back cannot be sent again (§10.5)", async () => {
    // NOTE (mutation check, 2026-09-11): confirmation_reusable disables the refusal
    // of a confirmation already used for this offer. This assertion failed with 200 and the
    // offer read `decided` again, after the person had taken it back.
    //
    // The canonical form binds a decided set to an offer and to nothing else,
    // so the bytes that confirmed it are still good after the person takes it
    // back. Whatever saw them once, the hub that carried them included, could
    // put the set back inside the window §16.5 gives the person to change
    // their mind. Found by an adversarial pass on 2026-09-11 and measured
    // before it was closed: decide, withdraw, resend, and the offer read
    // `decided` again.
    const set = await put({ cooling_seconds: 3600 }, false);
    expect(set.response.status).toBe(201);
    try {
      const offer = await presented();
      const decisions = keepEverything(offer);
      const signature = signDecisions(offer.id, decisions as never);
      const first = await call("POST", `/offers/${offer.id}/decisions`, { decisions, signature });
      expect(first.status).toBe(200);
      expect((await call("DELETE", `/offers/${offer.id}/decisions`, undefined)).status).toBe(200);
      const again = await call("POST", `/offers/${offer.id}/decisions`, { decisions, signature });
      expect(again.status).toBe(422);
      expect((again.body as { error: string }).error).toBe("confirmation_reused");
      // NOTE (mutation check, 2026-09-11): confirmation_token_is_the_string
      // identifies a confirmation by the string that was posted. This
      // assertion failed with 200: base64 has many spellings for one
      // signature, and a register of strings holds none of the others, so a
      // space put the withdrawn set back.
      for (const spelling of [
        signature.replace(/=+$/, ""),
        signature.replace(/\+/g, "-").replace(/\//g, "_"),
        `${signature.slice(0, 8)} ${signature.slice(8)}`,
      ]) {
        const respelled = await call("POST", `/offers/${offer.id}/decisions`, {
          decisions,
          signature: spelling,
        });
        expect([spelling.slice(0, 12), respelled.status]).toEqual([spelling.slice(0, 12), 422]);
        expect((respelled.body as { error: string }).error).toBe("confirmation_reused");
      }
      // The offer is where the withdrawal left it, not where the replay
      // wanted it.
      const read = await call("GET", `/offers/${offer.id}`);
      expect((read.body as { state: string }).state).toBe("presented");
    } finally {
      expect((await put({ cooling_seconds: null }, true)).response.status).toBe(201);
    }
  });


  test("a passkey records the protections a person sets (§16.1)", async () => {
    // NOTE (mutation check, 2026-09-11): mandate_refuses_assertion takes a
    // bare signature and nothing else, which is what the route did until this
    // day. This assertion failed with 422 bad_signature: the assertion is read
    // as if it were a signature over the bytes, which it is not, so a person
    // who had signed in the only shape their device can produce was told their
    // signature was bad.
    //
    // Found by building the screen where a member sets their own protections,
    // which is how the same defect was found in §10.5 that morning. An
    // authenticator signs its own data and the hash of the client's, never
    // bytes a caller hands it, so a person who holds a passkey and nothing
    // else could record no ceiling, no cooling window and no co-signer. §16.5
    // went with it: without a cooling window there is nothing to take a
    // decided set back into.
    const now = await current();
    const next = { ...now, cooling_seconds: 3600, version: now.version + 1 };
    const recorded = await call("POST", "/_node/mandates", {
      ...next,
      assertions: { [next.household]: assertMandate(next) },
    });
    expect(recorded.status).toBe(201);
    try {
      const read = await call("GET", `/_node/mandates/${encodeURIComponent(next.id)}`);
      expect((read.body as { cooling_seconds: number }).cooling_seconds).toBe(3600);
    } finally {
      // Removing a cooling window is a loosening, so it carries the co-signer.
      expect((await put({ cooling_seconds: null }, true)).response.status).toBe(201);
    }
  });

  test("an assertion for one version does not record another (§16.1)", async () => {
    // The challenge is the mandate's canonical bytes, and a version is inside
    // them. Without that a person who agreed to one change would have agreed
    // to every later one.
    const now = await current();
    const next = { ...now, cooling_seconds: 3600, version: now.version + 1 };
    const later = { ...next, cooling_seconds: 60 };
    try {
      const wrong = await call("POST", "/_node/mandates", {
        ...later,
        assertions: { [later.household]: assertMandate(next) },
      });
      expect(wrong.status).toBe(422);
      expect((wrong.body as { error: string }).error).toBe("bad_signature");
    } finally {
      await restore(now);
    }
  });

  test("a change carries a signature or an assertion, and not both (§16.1)", async () => {
    const now = await current();
    const next = { ...now, cooling_seconds: 3600, version: now.version + 1 };
    try {
      const both = await call("POST", "/_node/mandates", {
        ...next,
        signatures: signMandate(next, false),
        assertions: { [next.household]: assertMandate(next) },
      });
      expect(both.status).toBe(400);
    } finally {
      await restore(now);
    }
  });

  test("the key a member actually holds records a mandate (§16.1)", async () => {
    // NOTE (mutation check, 2026-09-11): assertion_ed25519_only checks every
    // signature the way ed25519 is checked. This assertion failed with 422
    // bad_signature: the key most devices carry was refused, which is what
    // left a member of a hub unable to record any protection at all.
    //
    // The probes above sign with the fixture's ed25519 key and would pass
    // against an implementation that took ed25519 alone, which is the one that
    // leaves a real member unable to record anything. So this one registers a
    // key of the kind a device makes and records with it. `/_identities` is in
    // the specification (§13.2), which is why a probe may call it.
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    // §13.2, question 55. The household is the name of the key it records with.
    const who = nameOf(pair.publicKey.export({ type: "spki", format: "pem" }).toString());
    const registered = await call("POST", "/_identities", {
      key: who,
      public_key: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
      attested: false,
    });
    expect(registered.status).toBe(201);
    const mandate = {
      id: mandateOf(who),
      household: who,
      ceiling_out_of_network: 100000,
      ceiling_daily: null,
      cooling_seconds: 3600,
      co_signers: [] as string[],
      lapses_at: Date.now() + 365 * 86_400_000,
      version: 1,
    };
    const recorded = await call("POST", "/_node/mandates", {
      ...mandate,
      assertions: { [who]: assertMandate(mandate, { key: pair.privateKey }) },
    });
    expect(recorded.status).toBe(201);
  });

  test("a co-signer cannot be fused by moving a comma (§16.1)", async () => {
    // NOTE (mutation check, 2026-09-11, re-anchored 2026-09-12): 
    // mandate_form_is_malleable joins the list without escaping it. This
    // assertion failed with 201: the record took a co-signer nobody signed
    // for, and the signature still verified.
    //
    // A plain comma join makes ["a","b"] and ["a,b"] the same bytes, so
    // whoever relays the change can post the second while the person signed
    // the first: the record then names one co-signer nobody holds, after
    // which no loosening can ever be signed, and the signature still
    // verifies. The probe read the category list until §16.4 was withdrawn;
    // the defect was always on both.
    //
    // **§13.2 closed the same door from the other side on 2026-09-16.** A
    // co-signer is now named by the key it signs with, so a fused name is not
    // a name at all and the shape refuses it before a signature is read. The
    // escaping stays and the property it holds is proven where it lives, in
    // the canonical form the engine and this suite each build (`canonicalMandate`
    // in `tests/lib/probe.ts`); what this probe asks for now is the refusal.
    const one = nameOf(generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString());
    const two = nameOf(generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString());
    // The two forms differ in what is signed, which is the escaping doing its
    // work: a plain join would make these the same bytes.
    expect(canonicalMandate({ ...MANDATE_STATE, co_signers: [one, two] }).toString())
      .not.toBe(canonicalMandate({ ...MANDATE_STATE, co_signers: [`${one},${two}`] }).toString());
    const now = await current();
    const signed = { ...now, co_signers: [...now.co_signers, one, two].sort(), version: now.version + 1 };
    const relayed = { ...signed, co_signers: [...now.co_signers, `${one},${two}`].sort() };
    try {
      const posted = await call("POST", "/_node/mandates", {
        ...relayed,
        signatures: signMandate(signed, true),
      });
      expect(posted.status).toBe(422);
      expect((posted.body as { error: string }).error).toBe("name_is_not_the_key");
    } finally {
      await restore(now);
    }
  });

  test.if(HAS_PHYSICAL)("a collection's own moment is what a box with nothing used waits out (§16.5)", async () => {
    // NOTE (mutation check, 2026-09-13): recovery_leaves_no_moment decides the
    // offer without recording when. This assertion failed with 200, because a
    // box whose window never started settles at once.
    //
    // **This is where a collection's moment is still read after questions 42
    // and 43.** A box with goods used settles on the household's signature and
    // no window bars it (question 42); a box the collection resolved cannot be
    // withdrawn at all (question 43). What is left is a box that came back with
    // nothing used: it needs no statement, so the presenter settles it, and
    // the window the collection started is what it waits out. The probe that
    // used to cover `recovery_leaves_no_moment` asserted the withdrawal path,
    // which both decisions closed, so the cover moved here rather than going.
    const set = await put({ cooling_seconds: 1 }, false);
    expect(set.response.status).toBe(201);
    try {
      const created = await call("POST", "/offers", conformingOffer({ ...mine(), binding: "physical" }));
      expect(created.status).toBe(201);
      const offer = created.body as { id: string; candidates: { id: string }[] };
      expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
      expect((await call("POST", `/offers/${offer.id}/recovery`, {
        returned: offer.candidates.map((c) => c.id),
        consumed: [],
      })).status).toBe(200);
      const early = await call("POST", `/offers/${offer.id}/settle`, {});
      expect(early.status).toBe(422);
      expect((early.body as { error: string }).error).toBe("mandate_cooling");
      await sleep(1_500);
      expect((await call("POST", `/offers/${offer.id}/settle`, {})).status).toBe(200);
    } finally {
      expect((await put({ cooling_seconds: null }, true)).response.status).toBe(201);
    }
  });

  test.if(HAS_PHYSICAL)("a box the collection resolved cannot be taken back, window or no window (§16.5)", async () => {
    // NOTE (mutation check, 2026-09-11): recovery_leaves_no_moment decides the
    // offer without recording when. This assertion failed with 200 well after
    // the window had closed: the record of what a household used went back to
    // `offered`, and nobody had signed anything to make that happen.
    //
    // The physical binding is the one place an offer becomes decided without
    // anybody signing: the route comes back, and what was used and what came
    // back decides it (§11.2). If that leaves no moment, the window that makes
    // a decision final never starts.
    const set = await put({ cooling_seconds: 1 }, false);
    expect(set.response.status).toBe(201);
    try {
      const created = await call("POST", "/offers", conformingOffer({ ...mine(), binding: "physical" }));
      expect(created.status).toBe(201);
      const offer = created.body as { id: string; candidates: { id: string }[] };
      expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
      const [used, ...back] = offer.candidates;
      const collected = await call("POST", `/offers/${offer.id}/recovery`, {
        returned: back.map((c) => c.id),
        consumed: [used!.id],
      });
      expect(collected.status).toBe(200);
      // The collection answers with its own row, so the offer is read back.
      const afterCollection = await call("GET", `/offers/${offer.id}`);
      expect((afterCollection.body as { state: string }).state).toBe("decided");
      // **Question 43, 2026-09-13.** This box carries no signed set, so the
      // withdrawal is refused outright rather than by the window. The probe
      // asserted `cooling_over` here until the rule changed under it.
      const late = await call("DELETE", `/offers/${offer.id}/decisions`, undefined);
      expect(late.status).toBe(409);
      expect((late.body as { error: string }).error).toBe("not_withdrawable");
    } finally {
      expect((await put({ cooling_seconds: null }, true)).response.status).toBe(201);
    }
  });

  test.if(HAS_PHYSICAL)("a signed set on a box past its expiry cannot be taken back (§16.5)", async () => {
    // Question 47, decided 2026-09-15. A withdrawal returns the lines no
    // collection named to `offered`, and on a box past its expiry the deadline
    // then makes them `lost`, which is never billed: a household that signed
    // `kept` and withdrew inside a long window kept the goods for nothing.
    const set = await put({ cooling_seconds: 3600 }, false);
    expect(set.response.status).toBe(201);
    try {
      const created = await call("POST", "/offers", conformingOffer({ ...mine(), binding: "physical", expires_at: soon(1500) }));
      expect(created.status).toBe(201);
      const offer = created.body as { id: string; candidates: { id: string }[] };
      expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
      const decided = await decide(offer.id, { decisions: keepEverything(offer) });
      expect(decided.status).toBe(200);
      await sleep(2_000);

      const late = await call("DELETE", `/offers/${offer.id}/decisions`, undefined);
      expect(late.status).toBe(409);
      expect((late.body as { error: string }).error).toBe("not_withdrawable");
      const read = await call("GET", `/offers/${offer.id}`);
      expect((read.body as { state: string }).state).toBe("decided");
      expect((read.body as { candidates: { valence: string }[] }).candidates.every((c) => c.valence === "kept")).toBe(true);
    } finally {
      expect((await put({ cooling_seconds: null }, true)).response.status).toBe(201);
    }
  });

});

describe("permissions: a grant to a computation (clauses 9, 39, §7.5)", () => {
  /**
   * Clause 9 admits one calculation across nodes and clause 39 names it as
   * the one exception to a person never selling their data. What runs is not
   * the specification's business; what a grant to it must look like is.
   */
  test("a computation grant names an aggregate result, or is refused", async () => {
    // NOTE (mutation check, 2026-09-09): computation_grant_without_form
    // accepted a computation grant with no result form. The first assertion
    // failed with 201.
    const action = await liveAction();
    const refused = await grant(HOUSEHOLD, {
      grantee: "which-declines-predict-the-market",
      scope: ["valences"],
      purpose: "so makers learn what is not wanted",
      expires_at: soon(60_000),
      asked_from: action,
      kind: "computation",
    });
    expect(refused.status).toBe(422);

    const accepted = await grant(HOUSEHOLD, {
      grantee: "which-declines-predict-the-market",
      scope: ["valences"],
      purpose: "so makers learn what is not wanted",
      expires_at: soon(60_000),
      asked_from: action,
      kind: "computation",
      result_form: "aggregate",
    });
    expect(accepted.status).toBe(201);
    const row = accepted.body as { kind: string; result_form: string };
    expect(row.kind).toBe("computation");
    expect(row.result_form).toBe("aggregate");
  });

  test("raw data cannot be granted to a computation", async () => {
    // NOTE (mutation check, 2026-09-09): computation_grant_raw admitted it.
    // This assertion failed with 201. A model trained on raw data cannot
    // un-train a revoked grant, and whoever held it would hold per-person
    // events, so the limit is on what a grant can express.
    const action = await liveAction();
    const refused = await grant(HOUSEHOLD, {
      grantee: "which-declines-predict-the-market",
      scope: ["valences"],
      purpose: "so makers learn what is not wanted",
      expires_at: soon(60_000),
      asked_from: action,
      kind: "computation",
      result_form: "raw",
    });
    expect(refused.status).toBe(422);
  });

  test("a party grant carries no result form", async () => {
    const action = await liveAction();
    const refused = await grant(HOUSEHOLD, {
      grantee: `${HOUSEHOLD}-family`,
      scope: ["receipts"],
      purpose: "so they can help",
      expires_at: soon(60_000),
      asked_from: action,
      result_form: "aggregate",
    });
    expect(refused.status).toBe(422);
  });
});
