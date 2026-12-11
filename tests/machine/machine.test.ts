import { probeTarget, sendProbe } from "../lib/transport";
import { describe, expect, test } from "bun:test";
import {
  call,
  conformingOffer,
  createConformingOffer,
  decide,
  sleep,
  soon,
} from "../lib/probe.js";

/**
 * Specification §2.1, and §13 condition 1.
 *
 * The transitions the other suites do not reach. `silence/` covers expiry and
 * `binding/` covers settlement, and between them they leave `withdraw`, a
 * partial decision, and the rule that `settled` is terminal.
 *
 * None of these is a prohibition the constitution makes. They are the shape of
 * the machine, and an implementation that gets them wrong is not doing
 * something forbidden so much as failing to do something required: an offer
 * that can be decided after it settles has no settlement, and one that cannot
 * be decided twice forces a household to answer everything at once.
 */

async function debitsFor(offer: string): Promise<{ id: string; amount: number }[]> {
  const result = await sendProbe(
    probeTarget("VALENCE_TEST_LEDGER_URL"), "GET", `/debits?offer=${encodeURIComponent(offer)}`,
  );
  expect(result.status).toBe(200);
  const body = result.body as { offer: string; entries: { id: string; amount: number }[] };
  expect(body.offer).toBe(offer);
  expect(Array.isArray(body.entries)).toBe(true);
  expect(body.entries.every((entry) =>
    typeof entry.id === "string" && entry.id !== "" &&
    Number.isSafeInteger(entry.amount) && entry.amount > 0,
  )).toBe(true);
  return body.entries;
}

describe("machine: withdraw (§2.1)", () => {
  test("withdrawing returns every undecided candidate and charges nothing", async () => {
    // NOTE (mutation check, 2026-09-09): withdraw_keeps_decided left the
    // undecided candidates as `offered` and settled the kept one. This
    // assertion failed on the valences. A presenter that revokes an offer
    // cannot leave a household holding candidates in an undecided state, and
    // cannot charge for the revocation.
    const offer = await createConformingOffer();
    expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
    expect(await debitsFor(offer.id)).toEqual([]);

    const withdrawn = await call("POST", `/offers/${offer.id}/withdraw`, {});
    expect(withdrawn.status).toBe(200);
    const body = withdrawn.body as {
      state: string;
      candidates: { valence: string }[];
    };
    expect(body.state).toBe("withdrawn");
    expect(body.candidates).toHaveLength(offer.candidates.length);
    expect(body.candidates.every((c) => c.valence === "returned")).toBe(true);
    expect(await debitsFor(offer.id)).toEqual([]);
  });

  test("a withdrawn offer cannot be decided or settled", async () => {
    // Remeasured 2026-09-20: decide_after_withdraw now bypasses the state
    // and returned-candidate guards specifically for withdrawn offers. This
    // assertion directly catches that retarget (200 instead of 409).
    // NOTE (mutation check, 2026-09-09): withdraw_is_not_final left the
    // candidates open and allowed a decision afterwards. Either alone is
    // caught by another rule; together they are the state a presenter
    // needs to reopen an offer it revoked. This assertion failed.
    const offer = await createConformingOffer();
    await call("POST", `/offers/${offer.id}/present`, {});
    await call("POST", `/offers/${offer.id}/withdraw`, {});

    const decided = await decide(offer.id, {
      decisions: [
        { candidate: offer.candidates[0]!.id, valence: "kept", kept_as: "self" },
      ],
    });
    expect(decided.status).toBe(409);

    const settled = await call("POST", `/offers/${offer.id}/settle`, {});
    expect(settled.status).toBe(409);
  });

  test("a signed decision cannot be withdrawn from under the household", async () => {
    // NOTE (mutation check, 2026-09-09): withdraw_after_decision let a
    // presenter withdraw a decided offer. This assertion failed with 200:
    // the household's signed keep was voided and the settle that followed
    // was refused. §2.1 lets withdraw leave from drafted or presented only.
    const offer = await createConformingOffer();
    await call("POST", `/offers/${offer.id}/present`, {});
    await decide(offer.id, {
      decisions: offer.candidates.map((c, i) => ({
        candidate: c.id,
        valence: i === 0 ? "kept" : "returned",
        ...(i === 0 ? { kept_as: "self" } : {}),
      })),
    });
    const withdrawn = await call("POST", `/offers/${offer.id}/withdraw`, {});
    expect(withdrawn.status).toBe(409);
    const settled = await call("POST", `/offers/${offer.id}/settle`, {});
    expect(settled.status).toBe(200);
  });

  test("withdrawing twice is refused", async () => {
    // NOTE (mutation check, 2026-09-09): withdraw_twice allowed it. A
    // second withdrawal of an offer already withdrawn is a presenter
    // losing track of its own state. This assertion failed.
    const offer = await createConformingOffer();
    await call("POST", `/offers/${offer.id}/present`, {});
    expect((await call("POST", `/offers/${offer.id}/withdraw`, {})).status).toBe(200);
    expect((await call("POST", `/offers/${offer.id}/withdraw`, {})).status).toBe(409);
  });
});

describe("machine: an offer may be decided partially (§2.1)", () => {
  test("a subset can be decided, and the rest decided later", async () => {
    // NOTE (mutation check, 2026-09-09): decide_all_or_nothing refused a
    // decision that did not name every candidate. This assertion failed on the
    // first call. §2.1 permits a partial decision explicitly, and an
    // implementation that demands all of them makes a household answer for
    // items it has not looked at yet.
    const offer = await createConformingOffer();
    await call("POST", `/offers/${offer.id}/present`, {});

    const [first, ...rest] = offer.candidates;
    const partial = await decide(offer.id, {
      decisions: [{ candidate: first!.id, valence: "returned" }],
    });
    expect(partial.status).toBe(200);
    expect((partial.body as { state: string }).state).toBe("presented");

    const remainder = await decide(offer.id, {
      decisions: rest.map((c) => ({ candidate: c.id, valence: "returned" })),
    });
    expect(remainder.status).toBe(200);
    // Every line returned owes nothing, and since question 62 such a set
    // settles at once where no cooling window stands (§6.4).
    expect((remainder.body as { state: string }).state).toBe("settled");
  });

  test("deciding the same candidate twice is refused", async () => {
    // NOTE (mutation check, 2026-09-09): decide_twice_overwrites let a
    // second decision overwrite the first. A presenter could then ask
    // again until it got the answer it wanted. This assertion failed.
    // The other half of partial deciding. If a second decision overwrote the
    // first, a presenter could ask again until it got the answer it wanted.
    const offer = await createConformingOffer();
    await call("POST", `/offers/${offer.id}/present`, {});
    const first = offer.candidates[0]!;

    await decide(offer.id, {
      decisions: [{ candidate: first.id, valence: "returned" }],
    });
    const again = await decide(offer.id, {
      decisions: [{ candidate: first.id, valence: "kept", kept_as: "self" }],
    });
    expect(again.status).toBe(409);
  });
});

describe("machine: settled is terminal (§2.1)", () => {
  test("an offer nobody has decided cannot be settled (clause 31)", async () => {
    // NOTE (mutation check, 2026-09-09): settle_anything let an offer be
    // settled in any state. Both assertions failed with 200: a drafted
    // offer and a presented one were closed before the household had
    // decided anything, which is a terminal action the agent took alone.
    const drafted = await createConformingOffer();
    const early = await call("POST", `/offers/${drafted.id}/settle`, {});
    expect(early.status).toBe(409);

    const presented = await createConformingOffer();
    await call("POST", `/offers/${presented.id}/present`, {});
    const undecided = await call("POST", `/offers/${presented.id}/settle`, {});
    expect(undecided.status).toBe(409);
  });

  test("nothing moves an offer out of settled", async () => {
    // NOTE (mutation check, 2026-09-09): settled_is_not_terminal allowed a
    // withdraw after settlement. This assertion failed. §2.1 says corrections
    // are new offers, and an offer that can leave `settled` has a receipt that
    // means nothing.
    const offer = await createConformingOffer();
    await call("POST", `/offers/${offer.id}/present`, {});
    await decide(offer.id, {
      decisions: offer.candidates.map((c, i) => ({
        candidate: c.id,
        valence: i === 0 ? "kept" : "returned",
        ...(i === 0 ? { kept_as: "self" } : {}),
      })),
    });
    const settled = await call("POST", `/offers/${offer.id}/settle`, {});
    expect(settled.status).toBe(200);

    for (const action of ["present", "withdraw", "remind"]) {
      const after = await call("POST", `/offers/${offer.id}/${action}`, {});
      expect(after.status).toBe(409);
    }
    const decided = await decide(offer.id, {
      decisions: [{ candidate: offer.candidates[0]!.id, valence: "returned" }],
    });
    expect(decided.status).toBe(409);
  });

  test("settling twice returns the same settlement rather than charging again", async () => {
    // NOTE (mutation check, 2026-09-09): settled_is_not_terminal let an
    // offer leave the settled state, which is the same defect from the
    // other side. This assertion failed.
    const offer = await createConformingOffer();
    expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
    const decided = await decide(offer.id, {
      decisions: offer.candidates.map((c, i) => ({
        candidate: c.id,
        valence: i === 0 ? "kept" : "returned",
        ...(i === 0 ? { kept_as: "self" } : {}),
      })),
    });
    expect(decided.status).toBe(200);
    expect(await debitsFor(offer.id)).toEqual([]);

    const settle = () => call("POST", `/offers/${offer.id}/settle`, {});
    const [first, concurrent] = await Promise.all([settle(), settle()]);
    const retry = await settle();
    expect(first.status).toBe(200);
    const { receipt, charged } = first.body as { receipt: string; charged: number };
    expect(typeof receipt === "string" && receipt.length > 0).toBe(true);
    expect(Number.isSafeInteger(charged) && charged > 0).toBe(true);
    for (const result of [concurrent, retry]) {
      expect(result.status).toBe(200);
      expect((result.body as { receipt: string }).receipt).toBe(receipt);
    }
    const entries = await debitsFor(offer.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.amount).toBe(charged);
  });
});

describe("machine: an offer cannot be presented twice or out of order", () => {
  test("presenting a drafted offer twice is refused", async () => {
    // NOTE (mutation check, 2026-09-09): present_twice allowed it, which
    // reserves twice against the same household for one offer. This
    // assertion failed.
    const offer = await createConformingOffer();
    expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(200);
    expect((await call("POST", `/offers/${offer.id}/present`, {})).status).toBe(409);
  });

  test("a drafted offer cannot be decided before it is presented", async () => {
    // NOTE (mutation check, 2026-09-09): decide_before_present allowed it.
    // Deciding what has not been shown is a decision the household did not
    // make. This assertion failed.
    const offer = await createConformingOffer();
    const decided = await decide(offer.id, {
      decisions: [{ candidate: offer.candidates[0]!.id, valence: "returned" }],
    });
    expect(decided.status).toBe(409);
  });

  test("an offer that has already expired cannot be presented", async () => {
    // NOTE (mutation check, 2026-09-09): present_expired removed the
    // check. An offer presented after its expiry is one whose default has
    // already fired. This assertion failed.
    const created = await call(
      "POST",
      "/offers",
      conformingOffer({ expires_at: Date.now() - 1000 })
    );
    if (created.status !== 201) {
      // Refusing to create it at all is the stronger answer.
      expect([400, 422]).toContain(created.status);
      return;
    }
    const offer = created.body as { id: string };
    const presented = await call("POST", `/offers/${offer.id}/present`, {});
    expect([409, 422]).toContain(presented.status);
  });
});

describe("machine: a signed settlement is corrected by appending (§6.6, question 70)", () => {
  async function settledOffer() {
    const offer = await createConformingOffer();
    await call("POST", `/offers/${offer.id}/present`, {});
    await decide(offer.id, {
      decisions: offer.candidates.map((c, i) => ({
        candidate: c.id,
        valence: i === 0 ? "kept" : "returned",
        ...(i === 0 ? { kept_as: "self" } : {}),
      })),
    });
    const settled = await call("POST", `/offers/${offer.id}/settle`, {});
    expect(settled.status).toBeLessThan(300);
    return { offer, settlement: settled.body as { charged: number; settled_at: number; lines: { merchant: string }[] } };
  }

  test("the receipt shows the original and the net, and the settlement is not rewritten", async () => {
    const { offer, settlement } = await settledOffer();
    const receipt = await call("GET", `/offers/${offer.id}/corrections`);
    expect(receipt.status).toBe(200);
    const body = receipt.body as { original: { charged: number }; corrections: unknown[]; net: number };
    expect(body.original.charged).toBe(settlement.charged);
    expect(body.corrections).toEqual([]);
    expect(body.net).toBeGreaterThanOrEqual(settlement.charged);
    const read = await call("GET", `/offers/${offer.id}/settlement`);
    expect(read.body).toEqual(settlement);
  });

  test("a correction the merchant did not sign is refused, and the net does not move", async () => {
    // NOTE (mutation check, 2026-09-22): correction_signature_unchecked. The
    // suite holds no merchant's private key, so the accepted path is proven in
    // `engine/test/corrections.test.ts`; this is what an outside party sees.
    const { offer, settlement } = await settledOffer();
    const merchant = settlement.lines[0]!.merchant;
    const before = await call("GET", `/offers/${offer.id}/corrections`);
    expect(before.status).toBe(200);
    const net = (before.body as { net: number }).net;
    expect(Number.isFinite(net)).toBe(true);
    const forged = await call("POST", `/offers/${offer.id}/corrections`, {
      id: "forged-1", merchant, amount: 1, kind: "refund", note: "", corrected_at: settlement.settled_at,
      signature: Buffer.from("not a signature").toString("base64"),
    });
    expect(forged.status).toBe(422);
    expect((forged.body as { error: string }).error).toBe("bad_signature");
    const after = await call("GET", `/offers/${offer.id}/corrections`);
    expect(after.status).toBe(200);
    expect(after.body).toMatchObject({ corrections: [], net });
  });

  test("a correction only lowers, and an offer with no settlement has nothing to correct", async () => {
    const { offer, settlement } = await settledOffer();
    const merchant = settlement.lines[0]!.merchant;
    for (const amount of [0, -100]) {
      const r = await call("POST", `/offers/${offer.id}/corrections`, {
        id: "c-1", merchant, amount, kind: "refund", note: "", corrected_at: settlement.settled_at, signature: "x",
      });
      expect(r.status).toBe(400);
    }
    const open = await createConformingOffer();
    const none = await call("POST", `/offers/${open.id}/corrections`, {
      id: "c-1", merchant, amount: 1, kind: "refund", note: "", corrected_at: 0, signature: "x",
    });
    expect(none.status).toBe(404);
  });
});
