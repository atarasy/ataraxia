import { probeTarget, sendProbe } from "../lib/transport";
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  CONFIG_VERSION,
  HOUSEHOLD,
  MANDATE,
  PRODUCTS,
  ensureRegistered,
  freshHousehold,
  mandateOf,
  rememberOffer,
  signDecisions,
  soon,
} from "../lib/probe.js";

/**
 * §13.1. An implementation may present the engine's surface, the hub's, or
 * both, and is judged on the surface it presents.
 *
 * These probes reach two servers the harness starts beside the reference, each
 * declaring one role. Everything else in this corpus reaches an implementation
 * that runs both, and against that one nothing here could be seen: a boundary
 * a probe cannot reach is one this specification cannot hold anyone to, which
 * is the argument the section is built on.
 */
const ENGINE_ONLY = probeTarget("VALENCE_ENGINE_ONLY_URL");
const HUB_ONLY = probeTarget("VALENCE_HUB_ONLY_URL");

async function expectWrongRole(base: string, path: string, method = "GET"): Promise<void> {
  const result = await sendProbe(base, method, path, method === "POST" ? {} : undefined);
  expect(result.status).toBe(404);
  expect((result.body as { error?: string } | undefined)?.error).toBe("not_this_role");
}

async function send(base: string, method: string, path: string, body?: unknown): Promise<unknown> {
  const result = await sendProbe(base, method, path, body);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Role probe ${method} returned status ${result.status}`);
  }
  return result.body;
}

/** §16.3. What the hub says has settled for this household today. */
async function total(who: string = HOUSEHOLD): Promise<number> {
  const body = (await send(
    HUB_ONLY,
    "GET",
    `/households/${encodeURIComponent(who)}/settled?since=0`
  )) as { total: number };
  return body.total;
}

function offerBody(who: string = HOUSEHOLD) {
  // The same shape `lib/probe.ts` builds, written out here because this suite
  // posts to a party the library does not know about.
  return {
    binding: "digital",
    household: who,
    purpose: "replenish",
    config_version: CONFIG_VERSION,
    expires_at: soon(60_000),
    mandate: mandateOf(who),
    candidates: PRODUCTS.map((product) => ({
      product,
      quantity: 1,
      predicted_conversion: 0.05,
      is_exploration: true,
    })),
  };
}

async function status(base: string, path: string, method = "GET"): Promise<number> {
  const result = await sendProbe(base, method, path, method === "POST" ? {} : undefined);
  return result.status;
}

describe("roles: an engine alone answers for the presenter's surface (§13.1)", () => {
  test("it answers for offers", async () => {
    const household = freshHousehold();
    await ensureRegistered(ENGINE_ONLY, household);
    const offer = await sendProbe(ENGINE_ONLY, "POST", "/offers", offerBody(household));
    expect(offer.status).toBe(201);
    expect((offer.body as { id?: string } | undefined)?.id).toEqual(expect.any(String));
  });

  test("it does not answer for the household's surface", async () => {
    await expectWrongRole(ENGINE_ONLY, "/households/probe/export");
    await expectWrongRole(ENGINE_ONLY, "/_node/mandates/probe");
    await expectWrongRole(ENGINE_ONLY, "/lineage/acts?household=probe");
  });

  test("it does not answer for the household's delivery surface", async () => {
    // §7.5b. A carrier's code resolves to an address, so a merchant must not
    // read one. This is the action whose path is the offer's and whose role is
    // the hub's, and a hub holds deliveries without holding offers.
    await expectWrongRole(ENGINE_ONLY, "/offers/probe/delivery");
  });
});

describe("roles: a hub alone answers for the person's surface (§13.1)", () => {
  test("it answers for the household and the mandate", async () => {
    const household = encodeURIComponent(HOUSEHOLD);
    const exported = await send(HUB_ONLY, "GET", `/households/${household}/export`);
    const mandate = await send(HUB_ONLY, "GET", `/_node/mandates?household=${household}`);
    expect((exported as { format?: string } | undefined)?.format).toMatch(/^valence-node\//);
    expect((mandate as { has?: boolean } | undefined)?.has).toEqual(expect.any(Boolean));
  });

  test("it refuses deciding on the hub", async () => {
    await expectWrongRole(HUB_ONLY, "/offers/probe/decisions", "POST");
  });

  test("it does not answer for the presenter's surface", async () => {
    await expectWrongRole(HUB_ONLY, "/offers", "POST");
    await expectWrongRole(HUB_ONLY, "/offers/probe/settle", "POST");
    await expectWrongRole(HUB_ONLY, "/_presenter/configs", "POST");
  });
});

describe("roles: the two parties are one implementation (§13.2)", () => {
  /**
   * The probes above ask **who answers**, which is what §13.1 was written to
   * make checkable. They cannot ask whether an answer has anything behind it,
   * and on 2026-09-11 that gap hid three defects for a day: an engine summing
   * its own settlements, a hub exporting an empty node, and deciding assigned
   * to the party without the offer.
   *
   * This one asks the other question. It settles an offer on the engine and
   * reads the result from the hub, so nothing but a working interface between
   * them can make it pass.
   */
  test("a settlement on the engine reaches the person's own copy on the hub", async () => {
    // §13.2, question 55. The household signs with its own key, so this suite
    // names the household, puts its key on the engine and says which offer is
    // whose: it posts to a party `lib/probe.ts` does not talk to.
    const mine = freshHousehold();
    await ensureRegistered(ENGINE_ONLY, mine);
    const before = await total(mine);
    const offer = (await send(ENGINE_ONLY, "POST", "/offers", offerBody(mine))) as {
      id: string;
      candidates: { id: string }[];
    };
    expect(offer.id).toBeTruthy();
    rememberOffer(offer.id, mine, ENGINE_ONLY);
    await send(ENGINE_ONLY, "POST", `/offers/${offer.id}/present`, {});
    const decisions = offer.candidates.map((c) => ({
      candidate: c.id,
      valence: "kept" as const,
      kept_as: "self" as const,
    }));
    const decided = await send(ENGINE_ONLY, "POST", `/offers/${offer.id}/decisions`, {
      decisions,
      signature: signDecisions(offer.id, decisions, ENGINE_ONLY),
    });
    expect((decided as { state: string }).state).toBe("decided");
    const settled = (await send(ENGINE_ONLY, "POST", `/offers/${offer.id}/settle`, {})) as {
      charged: number;
    };
    expect(settled.charged).toBeGreaterThan(0);

    // The hub is a different process with a different store. What it knows
    // about this settlement it can only have been told.
    const after = await total(mine);
    expect(after - before).toBe(settled.charged);
  });

  test("only the engine reports to the person's day (§16.3, question 67)", async () => {
    // Decided 2026-09-22. The hub took any settlement row from any caller, so
    // a stranger could fill a household's day and its daily ceiling then
    // protected nothing. A report the engine did not make is refused by name
    // and counts for nothing; the probe above is the engine's own report
    // arriving, which is the other half.
    const mine = freshHousehold();
    const before = await total(mine);
    for (const path of [
      `/households/${encodeURIComponent(mine)}/settled`,
      `/households/${encodeURIComponent(mine)}/offers`,
    ]) {
      const body = path.endsWith("/settled")
        ? { offer: `forged-${mine}`, household: mine, amount: 900_000, settled_at: Date.now() }
        : { id: `forged-${mine}`, household: mine, presenter: "stranger", recorded_at: Date.now(), offer: {} };
      for (const authorization of [undefined, "Bearer not-the-engine"]) {
        const response = await sendProbe(
          HUB_ONLY, "POST", path, body, authorization ? { authorization } : {},
        );
        expect(response.status).toBe(401);
        expect((response.body as { error?: string } | undefined)?.error).toBe("unauthenticated_report");
      }
    }
    expect(await total(mine)).toBe(before);
  });

  test("the hub alone exports a node that has the offer in it", async () => {
    // A household of its own: novelty is per household (clause 26), and the
    // probe above has already been offered every product in the catalogue.
    const who = freshHousehold();
    await ensureRegistered(ENGINE_ONLY, who);
    // Clause 43, §13.2. Until 2026-09-11 the export read the engine's store,
    // so a hub presenting its role alone answered this route with an empty
    // node: the route was there and there was nothing behind it.
    const offer = (await send(ENGINE_ONLY, "POST", "/offers", offerBody(who))) as {
      id: string;
      candidates: { id: string }[];
    };
    rememberOffer(offer.id, who, ENGINE_ONLY);
    await send(ENGINE_ONLY, "POST", `/offers/${offer.id}/present`, {});
    // Clause 8: what was declined belongs in the person's copy as much as what
    // was kept, so this set refuses everything and the export still carries it.
    const decisions = offer.candidates.map((c) => ({
      candidate: c.id,
      valence: "returned" as const,
    }));
    await send(ENGINE_ONLY, "POST", `/offers/${offer.id}/decisions`, {
      decisions,
      signature: signDecisions(offer.id, decisions, ENGINE_ONLY),
    });

    const node = (await send(
      HUB_ONLY,
      "GET",
      `/households/${encodeURIComponent(who)}/export`
    )) as { offers?: { id: string }[] };
    expect(node.offers?.some((o) => o.id === offer.id)).toBe(true);
  });
});

describe("roles: the registry belongs to neither (clause 1, §17)", () => {
  test("both roles answer for it", async () => {
    // Clause 1's neutral infrastructure is nobody's subject, and a deployment
    // may put it behind either role. A registry that answered only where the
    // engine ran would make resolution a presenter's favour.
    expect(await status(ENGINE_ONLY, "/registry")).toBe(200);
    expect(await status(HUB_ONLY, "/registry")).toBe(200);
  });
});

describe("roles: a key belongs to neither (clause 2, §13.2)", () => {
  test("both roles register one", async () => {
    // NOTE (history reviewed 2026-09-13): identities_need_both_roles gives
    // the route to the engine. The original 2026-09-11 seed aborted before
    // probes when the hub could not take keys. The role-split seed failure
    // is now non-fatal. MUTATIONS.md records this probe as proven after that
    // change, at valence 125b5bc and ataraxia a3952e3; its earlier unproven
    // entry is historical. This note adds no new measurement.
    //
    // Both roles verify signatures, so both hold keys, and clause 2 puts the
    // root of identity outside either. A hub that could not take a key could
    // not check the edge a person signs; an engine that could not take one
    // could not check a catalogue.
    for (const base of [ENGINE_ONLY, HUB_ONLY]) {
      const pair = generateKeyPairSync("ed25519");
      const response = await sendProbe(base, "POST", "/_identities", {
        key: `key-roles-${Math.random().toString(36).slice(2, 10)}`,
        public_key: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
        attested: false,
      });
      expect(response.status).toBe(201);
    }
  });
});

describe("roles: the carriage crosses the split (§13.1, §7.5b, §6.5)", () => {
  /**
   * The delivery register is the hub's and the two screens that render the
   * carriage are answered under an offer's path, which is the engine's. So on
   * a split deployment the engine has no register to read, and both screens
   * showed `carriage: null` while the hub held a delivery. **A screen with no
   * carriage is either a merchant whose price includes it or an
   * implementation that never looked**, and those are the same picture with
   * different facts. The engine asks the hub, exactly as it asks for a
   * mandate (§16.2) and for the day's total (§16.3).
   */
  test("the engine renders a carriage the hub holds", async () => {
    // NOTE (mutation check, 2026-09-12): engine_reads_its_own_deliveries points
    // the engine at its own empty register instead of the hub. This assertion
    // failed: the approval carried `carriage: null` while the hub held 480.
    const household = freshHousehold();
    await ensureRegistered(ENGINE_ONLY, household);
    const created = await sendProbe(ENGINE_ONLY, "POST", "/offers", {
      binding: "digital",
      household,
      purpose: "replenish",
      config_version: CONFIG_VERSION,
      expires_at: soon(120_000),
      mandate: mandateOf(household),
      candidates: PRODUCTS.slice(0, 3).map((product) => ({
        product,
        quantity: 1,
        predicted_conversion: 0.05,
        is_exploration: true,
      })),
    });
    expect(created.status).toBe(201);
    const offer = created.body as { id: string; candidates: { id: string }[] };
    // §13.2, question 55. This probe creates the offer through a sender of its
    // own, so the household its decided set is signed for is named here.
    rememberOffer(offer.id, household, ENGINE_ONLY);

    // The delivery goes to the hub, which is the only party that answers for it.
    const recorded = await sendProbe(HUB_ONLY, "POST", `/offers/${offer.id}/delivery`, {
      carriage: 480,
      code: "dc-roles-probe",
      status: "delivered",
    });
    expect(recorded.status).toBe(201);

    const perCandidate: Record<string, unknown> = {};
    for (const c of offer.candidates) {
      perCandidate[c.id] = {
        alternatives: ["the same tea in a smaller tin"],
        argument_against: "you have two of these already",
      };
    }
    const deliberation = await sendProbe(ENGINE_ONLY, "POST", `/offers/${offer.id}/deliberation`, {
      per_candidate: perCandidate,
      excluded: [],
      mandate: { kind: "individual", scope: "this offer", lapses_at: null },
    });
    expect(deliberation.status).toBeGreaterThanOrEqual(200);
    expect(deliberation.status).toBeLessThan(300);
    const approval = await sendProbe(ENGINE_ONLY, "GET", `/offers/${offer.id}/approval`);
    expect(approval.status).toBe(200);
    expect((approval.body as { carriage: number | null }).carriage).toBe(480);
  });
});
