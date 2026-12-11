import { describe, expect, test } from "bun:test";
import {
  call,
  fixtureJson,
  CONFIG_VERSION_NAMED,
  conformingOffer,
  createConformingOffer,
  decide,
  DISCLOSURE,
  DISCLOSURE_PRODUCT,
  DISPLAY_NAME,
  DISPLAY_VARIANT,
  offerBody,
  PRICES,
  PRODUCT_NAMED,
  PRODUCT_UNDISCLOSED,
  PRODUCTS,
  CONFIG_VERSION_UNDISCLOSED,
} from "../lib/probe.js";

/**
 * §10a, conformance condition 15.
 *
 * **The seller composes what the seller must say, and the person's agent
 * renders it.** Every jurisdiction makes a seller tell a buyer certain things
 * before the buyer commits; none of them makes the seller's software house
 * tell them. So nothing here reads an item, and no probe asserts that any
 * statute is satisfied: what is checkable is who composed the block, that it
 * comes back as composed, and that a decision without one is refused.
 *
 * **What no probe here reaches** is whether a disclosure is complete, true, or
 * in the right language. An implementation carrying an empty signed block
 * passes every probe in this file and satisfies no statute anywhere, and that
 * is written here rather than left to be discovered.
 */
const keepEverything = (offer: { candidates: { id: string }[] }) =>
  offer.candidates.map((c) => ({ candidate: c.id, valence: "kept" as const, kept_as: "self" as const }));

describe("disclosure: the block is the merchant's (§10a)", () => {
  test("an offer carries it, as the merchant composed it", async () => {
    // NOTE (mutation check, 2026-09-12): disclosure_not_carried leaves the
    // array empty on a new offer. This assertion failed.
    const offer = await createConformingOffer();
    const read = await call("GET", `/offers/${offer.id}`);
    expect(read.status).toBe(200);
    const blocks = (read.body as { disclosures?: unknown }).disclosures as
      | { merchant: string; version: string; items: { label: string; value: string }[]; signature: string }[]
      | undefined;
    expect(Array.isArray(blocks)).toBe(true);
    const mine = blocks!.find((b) => b.merchant === DISCLOSURE.merchant);
    expect(mine).toBeDefined();
    // NOTE (mutation check, 2026-09-12): disclosure_items_reordered sorts the
    // items by label. This assertion failed. **Order is composition**: a hub
    // that decides which of a seller's statements a person reads first has
    // composed the notice it was rendering.
    expect(mine!.items).toEqual(DISCLOSURE.items);
    expect(mine!.version).toBe(DISCLOSURE.version);
    expect(mine!.signature).toBe(DISCLOSURE.signature);
  });

  test("the screen a person signs from carries it too", async () => {
    // NOTE (mutation check, 2026-09-12): disclosure_not_on_the_approval_screen
    // leaves it off the approval render. This assertion failed.
    //
    // **The requirement was satisfied on a surface nobody signs from** until
    // the day it was written: the block reached `GET /offers/{id}` and stopped
    // there, while a member's hub reads `GET /offers/{id}/approval`. §10a.4
    // asks that the person see it before they sign, and the screen they sign
    // on is this one.
    const offer = await createConformingOffer();
    const perCandidate: Record<string, unknown> = {};
    for (const c of offer.candidates) {
      perCandidate[c.id] = {
        alternatives: ["the same tea in a smaller tin"],
        argument_against: "you have two of these already",
      };
    }
    await call("POST", `/offers/${offer.id}/deliberation`, {
      per_candidate: perCandidate,
      excluded: [],
      mandate: { kind: "individual", scope: "this offer", lapses_at: null },
    });
    const approval = await call("GET", `/offers/${offer.id}/approval`);
    expect(approval.status).toBe(200);
    const blocks = (approval.body as { disclosures?: unknown }).disclosures as
      | { merchant: string; items: { label: string; value: string }[] }[]
      | undefined;
    expect(Array.isArray(blocks)).toBe(true);
    const mine = blocks!.find((b) => b.merchant === DISCLOSURE.merchant);
    expect(mine).toBeDefined();
    expect(mine!.items).toEqual(DISCLOSURE.items);
  });

  test("the screen carries the sale beside the block, not the block alone (§10a.5)", async () => {
    // A block is keyed on the merchant and registered before any offer
    // exists, so it carries only what the merchant knows in advance. The
    // quantity, the unit price and the expiry come from the offer, and the
    // carriage from the delivery the hub recorded; the screen shows them
    // beside the block, and a screen showing the block alone has shown the
    // merchant's terms and not this sale. The quantity is two on purpose: on
    // an offer of ones, a screen that shows every line at one is not a break.
    const body = conformingOffer() as Record<string, unknown>;
    (body.candidates as { quantity: number }[])[0].quantity = 2;
    const created = await call("POST", "/offers", body);
    expect(created.status).toBe(201);
    const offer = created.body as {
      id: string;
      expires_at: number;
      candidates: { id: string; product: string; quantity: number; unit_price: number }[];
    };
    await call("POST", `/offers/${offer.id}/delivery`, {
      carriage: 550,
      code: "dc-probe-10a",
      status: "placed",
    });
    const perCandidate: Record<string, unknown> = {};
    for (const c of offer.candidates) {
      perCandidate[c.id] = {
        alternatives: ["the same tea in a smaller tin"],
        argument_against: "you have two of these already",
      };
    }
    await call("POST", `/offers/${offer.id}/deliberation`, {
      per_candidate: perCandidate,
      excluded: [],
      mandate: { kind: "individual", scope: "this offer", lapses_at: null },
    });
    const approval = await call("GET", `/offers/${offer.id}/approval`);
    expect(approval.status).toBe(200);
    const screen = approval.body as {
      expires_at: number;
      carriage: number | null;
      candidates: { id: string; quantity: number; unit_price: number }[];
    };
    expect(screen.expires_at).toBe(offer.expires_at);
    expect(screen.carriage).toBe(550);
    for (const c of offer.candidates) {
      const shown = screen.candidates.find((s) => s.id === c.id);
      expect(shown).toBeDefined();
      expect(shown!.quantity).toBe(c.quantity);
      expect(shown!.unit_price).toBe(PRICES[c.product]);
    }
  });

  test("no request field writes one", async () => {
    // A field through which a caller can write a seller's legal text is the
    // same defect as a field through which a caller can write a price (§3.1).
    const body = conformingOffer() as Record<string, unknown>;
    body.disclosures = [
      { merchant: DISCLOSURE.merchant, version: "forged", items: [], signature: "x" },
    ];
    const created = await call("POST", "/offers", body);
    expect(created.status).toBe(400);
  });

  test("an offer naming a merchant with no disclosure is not presented", async () => {
    // NOTE (mutation check, 2026-09-12): disclosure_unchecked_at_presentation
    // drops the check. This assertion failed with 200.
    //
    // **Presentation is where refusing costs least.** §10a refused at the
    // decision when it was written, on the reasoning that refusing earlier
    // would let one merchant's omission stop a presenter offering anything;
    // that is backwards. Refusing at creation costs one candidate. Refusing at
    // the decision costs the household the whole signed set, because a decided
    // set is all-or-nothing, and the person has already read it and signed.
    const body = conformingOffer() as Record<string, unknown>;
    body.config_version = CONFIG_VERSION_UNDISCLOSED;
    body.presenter = undefined;
    body.candidates = [{ product: PRODUCT_UNDISCLOSED, quantity: 1, is_exploration: true }];
    const created = await call("POST", "/offers", body);
    expect(created.status).toBe(201);
    const offer = created.body as { id: string };
    const presented = await call("POST", `/offers/${offer.id}/present`, {});
    expect(presented.status).toBe(422);
    expect((presented.body as { error: string }).error).toBe("disclosure_missing");
  });

  test("a decision naming a merchant with no disclosure is refused", async () => {
    // This probe reaches the state refusal before disclosure validation.
    // The old decide_without_disclosure mutation changed presentation instead
    // of decision. Re-targeted on 2026-09-13, it survives conformance; the
    // imported presented-offer path is checked in engine/test/imported-disclosure.test.ts.
    const body = conformingOffer() as Record<string, unknown>;
    body.config_version = CONFIG_VERSION_UNDISCLOSED;
    body.presenter = undefined;
    body.candidates = [{ product: PRODUCT_UNDISCLOSED, quantity: 1, is_exploration: true }];
    const created = await call("POST", "/offers", body);
    expect(created.status).toBe(201);
    const offer = created.body as { id: string; candidates: { id: string }[] };
    // It cannot be presented at all, which is the probe above. The decision is
    // refused on an offer that never reached `presented`, and the refusal a
    // caller sees is the state one: **what this probe proves is that the set
    // never settles**, not which of the two refusals arrives first.
    const refused = await decide(offer.id, { decisions: keepEverything(offer) });
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });
});

describe("disclosure: a block for one product (§10a.5, question 35)", () => {
  /**
   * A term that differs between one merchant's products, a return policy
   * being the case that raised it, cannot live in a block keyed on the
   * merchant alone: shown against every product, it is a misleading display
   * for the ones with better terms, and the household loses a statutory
   * right on it. So the key admits an optional product. The product block
   * carries only what differs, travels beside the standing text and never
   * in its place, and the hub renders it beside that product's line.
   */
  const withProduct = () =>
    conformingOffer({
      candidates: [
        { product: DISCLOSURE_PRODUCT.product, quantity: 1, predicted_conversion: 0.05, is_exploration: true },
        ...PRODUCTS.filter((p) => p !== DISCLOSURE_PRODUCT.product)
          .slice(0, 2)
          .map((product) => ({ product, quantity: 1, predicted_conversion: 0.05, is_exploration: true })),
      ],
    });
  const withoutProduct = () =>
    conformingOffer({
      candidates: PRODUCTS.filter((p) => p !== DISCLOSURE_PRODUCT.product)
        .slice(0, 3)
        .map((product) => ({ product, quantity: 1, predicted_conversion: 0.05, is_exploration: true })),
    });
  type Block = { merchant: string; product: string | null; version: string; items: { label: string; value: string }[]; signature: string };

  test("an offer holding the product carries the product block beside the standing text", async () => {
    // NOTE (mutation check, 2026-09-12): product_block_not_carried attaches
    // the standing text alone. This assertion failed on the product block.
    // NOTE (mutation check, 2026-09-12): product_block_replaces_standing_text
    // files the product block under the merchant's own key. This assertion
    // failed on the standing text, which was gone.
    const created = await call("POST", "/offers", withProduct());
    expect(created.status).toBe(201);
    const blocks = (created.body as { disclosures: Block[] }).disclosures;
    const standing = blocks.find((b) => b.merchant === DISCLOSURE.merchant && b.product === null);
    expect(standing).toBeDefined();
    expect(standing!.items).toEqual(DISCLOSURE.items);
    const mine = blocks.find((b) => b.merchant === DISCLOSURE_PRODUCT.merchant && b.product === DISCLOSURE_PRODUCT.product);
    expect(mine).toBeDefined();
    expect(mine!.items).toEqual(DISCLOSURE_PRODUCT.items);
    expect(mine!.version).toBe(DISCLOSURE_PRODUCT.version);
    expect(mine!.signature).toBe(DISCLOSURE_PRODUCT.signature);
  });

  test("an offer without the product does not carry its block", async () => {
    // Shown against a product it is not about, a product's terms are as
    // misleading as the standing text was against the product.
    const created = await call("POST", "/offers", withoutProduct());
    expect(created.status).toBe(201);
    const blocks = (created.body as { disclosures: Block[] }).disclosures;
    expect(blocks.some((b) => b.product === DISCLOSURE_PRODUCT.product)).toBe(false);
    expect(blocks.some((b) => b.merchant === DISCLOSURE.merchant && b.product === null)).toBe(true);
  });

  test("the screen a person signs from carries it, keyed to its product", async () => {
    const created = await call("POST", "/offers", withProduct());
    const offer = created.body as { id: string; candidates: { id: string }[] };
    const perCandidate: Record<string, unknown> = {};
    for (const c of offer.candidates) {
      perCandidate[c.id] = { alternatives: ["the same tea in a smaller tin"], argument_against: "you have two of these already" };
    }
    await call("POST", `/offers/${offer.id}/deliberation`, {
      per_candidate: perCandidate,
      excluded: [],
      mandate: { kind: "individual", scope: "this offer", lapses_at: null },
    });
    const approval = await call("GET", `/offers/${offer.id}/approval`);
    expect(approval.status).toBe(200);
    const blocks = (approval.body as { disclosures: Block[] }).disclosures;
    const mine = blocks.find((b) => b.product === DISCLOSURE_PRODUCT.product);
    expect(mine).toBeDefined();
    expect(mine!.items).toEqual(DISCLOSURE_PRODUCT.items);
    expect(blocks.find((b) => b.merchant === DISCLOSURE.merchant && b.product === null)).toBeDefined();
  });
});

describe("disclosure: which block governs which line (§10a.5)", () => {
  /**
   * One screen carries several merchants' blocks, and a merchant's own terms
   * for one product beside its standing text. **Which block governs which
   * line was a rendering instruction in prose** until 2026-09-12: no probe
   * could reach it, so a hub could pair any block with any line and pass
   * everything here. The line names its block now, which makes the join a
   * property of the contract. The visual adjacency is still the hub's, and
   * condition 15 already admits that half.
   */
  const withProduct = () =>
    conformingOffer({
      candidates: [
        { product: DISCLOSURE_PRODUCT.product, quantity: 1, predicted_conversion: 0.05, is_exploration: true },
        ...PRODUCTS.filter((p) => p !== DISCLOSURE_PRODUCT.product)
          .slice(0, 2)
          .map((product) => ({ product, quantity: 1, predicted_conversion: 0.05, is_exploration: true })),
      ],
    });

  test("a line whose product has a block names it, and the others name the standing text", async () => {
    // NOTE (mutation check, 2026-09-12): line_names_the_wrong_block points
    // every line at the standing text. The first assertion failed: a household
    // reading the product's line was pointed at the merchant's general terms,
    // which is the misleading display the product key exists to prevent.
    const created = await call("POST", "/offers", withProduct());
    expect(created.status).toBe(201);
    const offer = created.body as { id: string; candidates: { id: string; product: string }[] };
    const perCandidate: Record<string, unknown> = {};
    for (const c of offer.candidates) {
      perCandidate[c.id] = { alternatives: ["the same tea in a smaller tin"], argument_against: "you have two of these already" };
    }
    await call("POST", `/offers/${offer.id}/deliberation`, {
      per_candidate: perCandidate,
      excluded: [],
      mandate: { kind: "individual", scope: "this offer", lapses_at: null },
    });
    const approval = await call("GET", `/offers/${offer.id}/approval`);
    expect(approval.status).toBe(200);
    const screen = approval.body as {
      candidates: { product: string; merchant: string; disclosure: { merchant: string; product: string | null } }[];
      disclosures: { merchant: string; product: string | null }[];
    };
    for (const line of screen.candidates) {
      // Every line names a block the screen actually carries.
      expect(
        screen.disclosures.some(
          (d) => d.merchant === line.disclosure.merchant && d.product === line.disclosure.product
        )
      ).toBe(true);
      expect(line.disclosure.merchant).toBe(line.merchant);
      if (line.product === DISCLOSURE_PRODUCT.product) {
        expect(line.disclosure.product).toBe(DISCLOSURE_PRODUCT.product);
      } else {
        expect(line.disclosure.product).toBeNull();
      }
    }
  });
});

/**
 * Question 72, decided 2026-09-22. The hub shows the merchant's contact
 * beside its return terms. It is rendered exactly as the merchant signed it,
 * like every other part of a block, and nothing here sends anything to the
 * merchant through it.
 */
describe("disclosure: a merchant's contact (§10a, question 72)", () => {
  test("a signed contact comes back on the approval exactly as signed", async () => {
    const offer = await createConformingOffer();
    const perCandidate: Record<string, unknown> = {};
    for (const c of offer.candidates) {
      perCandidate[c.id] = {
        alternatives: ["the same tea in a smaller tin"],
        argument_against: "you have two of these already",
      };
    }
    await call("POST", `/offers/${offer.id}/deliberation`, {
      per_candidate: perCandidate,
      excluded: [],
      mandate: { kind: "individual", scope: "this offer", lapses_at: null },
    });
    const approval = await call("GET", `/offers/${offer.id}/approval`);
    expect(approval.status).toBe(200);
    const blocks = (approval.body as { disclosures?: unknown }).disclosures as
      | { merchant: string; product: string | null; contact: unknown }[]
      | undefined;
    expect(Array.isArray(blocks)).toBe(true);
    const mine = blocks!.find((b) => b.merchant === DISCLOSURE.merchant && b.product === null);
    expect(mine).toBeDefined();
    // The seed gave this merchant's standing text a contact; a block for a
    // merchant the seed left without one renders `contact: null` and is not
    // this test's business.
    expect(DISCLOSURE.contact).toBeDefined();
    expect(mine!.contact).toEqual(DISCLOSURE.contact ?? null);

    const read = await call("GET", `/offers/${offer.id}`);
    const readBlocks = (read.body as { disclosures?: unknown }).disclosures as
      | { merchant: string; product: string | null; contact: unknown }[]
      | undefined;
    const mineOnOffer = readBlocks!.find((b) => b.merchant === DISCLOSURE.merchant && b.product === null);
    expect(mineOnOffer!.contact).toEqual(DISCLOSURE.contact ?? null);
  });

  test("a contact of an unknown kind is refused, even where the value alone would pass as a url", async () => {
    // A well-formed https url on purpose: a kind check that fell through to
    // the url branch instead of refusing outright would accept this.
    const refused = await call("POST", "/_disclosures", {
      merchant: DISCLOSURE.merchant,
      product: null,
      version: "d-1-contact-probe",
      items: [{ label: "returns", value: "as this merchant published" }],
      contact: { kind: "fax", value: "https://maker-a.example/support" },
      signature: "AAAA",
    });
    expect(refused.status).toBe(400);
  });

  test("a contact whose email has no @ is refused", async () => {
    const refused = await call("POST", "/_disclosures", {
      merchant: DISCLOSURE.merchant,
      product: null,
      version: "d-1-contact-probe",
      items: [{ label: "returns", value: "as this merchant published" }],
      contact: { kind: "email", value: "not-an-email" },
      signature: "AAAA",
    });
    expect(refused.status).toBe(400);
  });

  test("a contact whose url is not https is refused", async () => {
    const refused = await call("POST", "/_disclosures", {
      merchant: DISCLOSURE.merchant,
      product: null,
      version: "d-1-contact-probe",
      items: [{ label: "returns", value: "as this merchant published" }],
      contact: { kind: "url", value: "http://maker-a.example/support" },
      signature: "AAAA",
    });
    expect(refused.status).toBe(400);
  });
});

/**
 * D-1, decided 2026-09-23 (`80_App_UI_Refinement_Plan_2026-09-23.md` §3.2,
 * §5 row D-1; specification §3, "Catalogue publication signature revision
 * 3"). A catalogue entry's display `name`/`variant` is carried the same way
 * the merchant's disclosure is: composed by the party that sells, never by
 * the household's own agent, rendered verbatim, and absent rather than
 * presented-as-null where the catalogue gave none.
 */
describe("disclosure: a catalogue's display name and variant (D-1)", () => {
  async function namedOffer() {
    const created = await call(
      "POST",
      "/offers",
      offerBody([{ product: PRODUCT_NAMED, quantity: 1, is_exploration: true }], { config_version: CONFIG_VERSION_NAMED })
    );
    if (created.status !== 201) {
      throw new Error(`setup failed: POST /offers returned ${created.status}`);
    }
    return created.body as { id: string; candidates: { id: string }[] };
  }

  test("the candidate on GET /offers/{id} carries the catalogue's name and variant", async () => {
    const offer = await namedOffer();
    const read = await call("GET", `/offers/${offer.id}`);
    expect(read.status).toBe(200);
    const candidates = (read.body as { candidates: { product: string; name?: string; variant?: string }[] }).candidates;
    const mine = candidates.find((c) => c.product === PRODUCT_NAMED);
    expect(mine).toBeDefined();
    expect(mine!.name).toBe(DISPLAY_NAME);
    expect(mine!.variant).toBe(DISPLAY_VARIANT);
  });

  test("the approval carries the same name and variant", async () => {
    const offer = await namedOffer();
    const perCandidate: Record<string, unknown> = {};
    for (const c of offer.candidates) {
      perCandidate[c.id] = { alternatives: ["a different tea"], argument_against: "you already have some" };
    }
    await call("POST", `/offers/${offer.id}/deliberation`, {
      per_candidate: perCandidate,
      excluded: [],
      mandate: { kind: "individual", scope: "this offer", lapses_at: null },
    });
    const approval = await call("GET", `/offers/${offer.id}/approval`);
    expect(approval.status).toBe(200);
    const candidates = (approval.body as { candidates: { product: string; name?: string; variant?: string }[] }).candidates;
    const mine = candidates.find((c) => c.product === PRODUCT_NAMED);
    expect(mine).toBeDefined();
    expect(mine!.name).toBe(DISPLAY_NAME);
    expect(mine!.variant).toBe(DISPLAY_VARIANT);
  });

  test("a product published without a name yields a candidate with no `name` key at all", async () => {
    // NOTE (mutation check, planted and watched fail 2026-09-23):
    // `candidate_name_rendered_as_null` sets `name: null` on every candidate
    // instead of omitting the key when the catalogue gave none. This
    // assertion failed against it: the iOS and Android decoders compare a
    // candidate's keys to a fixed set (question 72's `contact` is the
    // precedent), and a null key is not an absent one.
    const offer = await createConformingOffer();
    const read = await call("GET", `/offers/${offer.id}`);
    expect(read.status).toBe(200);
    const candidates = (read.body as { candidates: Record<string, unknown>[] }).candidates;
    expect(candidates.length).toBeGreaterThan(0);
    for (const c of candidates) {
      expect("name" in c).toBe(false);
      expect("variant" in c).toBe(false);
    }
  });

  test("a publication with an invalid display signature is refused", async () => {
    type Publication = {
      version: string;
      signature: string;
      products: Record<string, { name?: string }>;
    };
    const { valid, invalid, product } = fixtureJson("VALENCE_CATALOGUE_SIGNATURE_FIXTURE") as {
      valid: Publication;
      invalid: Publication;
      product: string;
    };
    expect(valid.version).toBeTruthy();
    expect(valid.signature).toBeTruthy();
    const validProduct = valid.products[product];
    const invalidProduct = invalid.products[product];
    expect(typeof validProduct?.name).toBe("string");
    expect(typeof invalidProduct?.name).toBe("string");
    expect(validProduct?.name === invalidProduct?.name).toBe(false);
    expect(invalid).toEqual({
      ...valid,
      products: { ...valid.products, [product]: { ...validProduct, name: invalidProduct?.name } },
    });

    // Using the same unused version makes a write by the rejected request
    // visible as a conflict when the valid control is registered.
    const refused = await call("POST", "/_presenter/configs", invalid);
    expect([400, 422]).toContain(refused.status);
    expect((refused.body as { error?: string } | undefined)?.error).toBe("bad_signature");
    expect((await call("POST", "/_presenter/configs", valid)).status).toBe(201);
  });

  test("a POST /offers candidate carrying `name` is refused, as any unknown field is (§3.3)", async () => {
    const body = offerBody([{ product: PRODUCTS[0]!, quantity: 1, is_exploration: true }]);
    const candidates = body.candidates as Record<string, unknown>[];
    candidates[0]!.name = "Injected";
    const refused = await call("POST", "/offers", body);
    expect(refused.status).toBe(400);
    expect((refused.body as { error?: string })?.error).toBe("malformed");
  });
});
