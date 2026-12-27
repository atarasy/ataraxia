import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, createHash, type KeyObject } from "node:crypto";
import { probeTarget, sendProbe, type Probe } from "./transport";
export type { Probe } from "./transport";
/**
 * The probes talk to an implementation over HTTP and nothing else. They know
 * no route that is not in the Valence specification, and they import nothing
 * from any implementation.
 *
 * Everything an implementation must hand the suite arrives as environment
 * variables, listed in ../README.md. Seeding a catalogue is deployment
 * plumbing that the specification does not describe, so the suite refuses to
 * guess at a route for it.
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(
      `${name} is required. See tests/README.md for the six variables an ` +
        `implementation supplies before the suite can run.`
    );
  }
  return value;
}

export function fixtureJson(name: string): unknown {
  try {
    return JSON.parse(required(name));
  } catch {
    throw new Error(`${name} must carry a JSON fixture`);
  }
}

export const BASE = probeTarget("VALENCE_BASE_URL");
export const CONFIG_VERSION = required("VALENCE_CONFIG_VERSION");
const FIXTURE_PRESENTER = required("VALENCE_FIXTURE_PRESENTER");
/** §5. A narrower catalogue under the same presenter, for the trimming probe. */
export const CONFIG_VERSION_NARROW = required("VALENCE_CONFIG_VERSION_NARROW");
/**
 * §5.2. A catalogue of a presenter whose key no identity root endorsed, which
 * is what a rename looks like from outside: a second identity, visibly not
 * the same one.
 */
export const CONFIG_VERSION_UNROOTED = required("VALENCE_CONFIG_VERSION_UNROOTED");
export const PRODUCTS_UNROOTED = required("VALENCE_PRODUCTS_UNROOTED")
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean);
export const HOUSEHOLD = required("VALENCE_HOUSEHOLD");

/**
 * §10a. A product in `VALENCE_CONFIG_VERSION` whose merchant has registered no
 * disclosure, so that the refusal can be reached. A deployment that has one
 * for every merchant cannot show a probe what happens when one is missing,
 * which is the requirement with the consequence.
 */
export const PRODUCT_UNDISCLOSED = required("VALENCE_PRODUCT_UNDISCLOSED");

/**
 * The catalogue version that product is in. **It is its own version rather
 * than a row in the main catalogue**, because a product nobody has been
 * offered is one the exploration floor counts, and putting it in the main
 * catalogue silently made "this household has seen everything" untrue.
 */
export const CONFIG_VERSION_UNDISCLOSED = required("VALENCE_CONFIG_VERSION_UNDISCLOSED");

/**
 * D-1, decided 2026-09-23. A catalogue version whose one product carries a
 * display `name` and `variant` (§3, "Catalogue publication signature
 * revision 3"). Its own version for the same reason `CONFIG_VERSION_UNDISCLOSED`
 * is: a product nobody has been offered is one the floor counts, and putting
 * it in the main catalogue would make "this household has seen everything"
 * untrue for the floor probes.
 */
export const CONFIG_VERSION_NAMED = required("VALENCE_CONFIG_VERSION_NAMED");
export const PRODUCT_NAMED = required("VALENCE_PRODUCT_NAMED");
/**
 * The exact strings the deployment's seed registered `PRODUCT_NAMED` with.
 * Not read from an environment variable: the suite and the seed are the same
 * codebase's two halves, so a literal here that stops matching the seed is a
 * fixture bug the probes below will themselves catch (`toBe`, not
 * `toBeTruthy`), rather than a deployment fact worth a thirteenth variable.
 */
export const DISPLAY_NAME = "Sencha";
export const DISPLAY_VARIANT = "500g bag";
/**
 * §10a. The block the merchant of `VALENCE_PRODUCTS` composed, as it was
 * registered. The probes compare what an offer carries against this, because
 * the requirement is that it is returned **as composed**: a probe that only
 * checked the field was present would pass an implementation that reordered
 * the items, summarised them, or translated them.
 */
export const DISCLOSURE: {
  merchant: string;
  version: string;
  items: { label: string; value: string }[];
  /** Question 72, decided 2026-09-22. Null when the seed gave none. */
  contact?: { kind: "email" | "tel" | "url"; value: string } | null;
  signature: string;
} = (() => {
  const raw = required("VALENCE_DISCLOSURE");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("VALENCE_DISCLOSURE is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("VALENCE_DISCLOSURE must be a JSON object");
  }
  const d = parsed as Record<string, unknown>;
  for (const key of ["merchant", "version", "signature"]) {
    if (typeof d[key] !== "string" || d[key] === "") {
      throw new Error(`VALENCE_DISCLOSURE is missing ${key}`);
    }
  }
  if (!Array.isArray(d.items) || d.items.length === 0) {
    throw new Error("VALENCE_DISCLOSURE needs at least one item");
  }
  return d as never;
})();

/**
 * §10a.5. A block the same merchant composed for one of `VALENCE_PRODUCTS`
 * alone, carrying only the items that differ for that product. The probes
 * check it travels with an offer holding that product, beside the standing
 * text and never in its place, and not with one that does not. Question 35,
 * taken 2026-09-12.
 */
export const DISCLOSURE_PRODUCT: {
  merchant: string;
  product: string;
  version: string;
  items: { label: string; value: string }[];
  signature: string;
} = (() => {
  const raw = required("VALENCE_DISCLOSURE_PRODUCT");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("VALENCE_DISCLOSURE_PRODUCT is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("VALENCE_DISCLOSURE_PRODUCT must be a JSON object");
  }
  const d = parsed as Record<string, unknown>;
  for (const key of ["merchant", "product", "version", "signature"]) {
    if (typeof d[key] !== "string" || d[key] === "") {
      throw new Error(`VALENCE_DISCLOSURE_PRODUCT is missing ${key}`);
    }
  }
  if (!Array.isArray(d.items) || d.items.length === 0) {
    throw new Error("VALENCE_DISCLOSURE_PRODUCT needs at least one item");
  }
  return d as never;
})();

/**
 * A household nobody has offered anything to. Since 2026-09-09 exploration
 * is what a household has never been offered by this presenter (clause 26,
 * §5.1), so an offer marking every product as exploration is conforming only
 * for a household that has seen none of them. Offers default to a fresh one;
 * a probe that needs the same household twice names it.
 */
export function freshHousehold(): string {
  // §13.2, question 55. A household's identifier is the name of its key, so a
  // fresh household is a fresh key. It is registered lazily, on the first call
  // that needs it, because the identifier alone creates offers and only a
  // signature needs the key behind it.
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString();
  const household = nameOf(pem);
  HOUSEHOLD_KEYS.set(household, { key: privateKey, pem });
  return household;
}

/** §13.2. A mandate of this household's: its identifier, a full stop and a label. */
export function mandateOf(household: string, label = "1"): string {
  return `${household}.${label}`;
}

/**
 * §13.2, question 55. `key:` and the base64url SHA-256 of a public key in
 * SubjectPublicKeyInfo DER. Written from the specification rather than taken
 * from an implementation, as everything in this file is.
 */
export function nameOf(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return "key:" + createHash("sha256").update(der).digest("base64url");
}

const HOUSEHOLD_KEYS = new Map<string, { key: KeyObject; pem: string }>();
/** Which households have had their key registered, per host. */
const REGISTERED = new Map<string, Map<string, Promise<void>>>();
/** Which household each offer belongs to, so that a signature uses its key. */
const OFFER_HOUSEHOLD = new Map<string, Map<string, string>>();
const STATEMENT_TERMS = new Map<string, { carriage: number; costs: Map<string, number> }>();

/** The private half for a household, the fixture's own for the seeded one. */
export function keyForHousehold(household: string): KeyObject {
  if (household === HOUSEHOLD) return MANDATE_KEY;
  const held = HOUSEHOLD_KEYS.get(household);
  if (!held) throw new Error("The household has no dedicated fixture key");
  return held.key;
}

/**
 * §13.2, question 55. Put a fresh household's key on a host. `call` does it
 * for the host it talks to; a probe that reaches another host directly, as the
 * roles suite does, asks for it.
 */
export async function ensureRegistered(base: string, household: string): Promise<void> {
  const held = HOUSEHOLD_KEYS.get(household);
  if (!held) return;
  let registered = REGISTERED.get(base);
  if (!registered) REGISTERED.set(base, (registered = new Map()));
  const existing = registered.get(household);
  if (existing) return existing;
  const pending = (async () => {
    const result = await sendProbe(base, "POST", "/_identities", {
      key: household, public_key: held.pem, attested: false,
    });
    if (result.status !== 201) {
      throw new Error(`Fixture identity registration returned status ${result.status}`);
    }
  })();
  registered.set(household, pending);
  try {
    await pending;
  } catch (error) {
    registered.delete(household);
    throw error;
  }
}
export const MANDATE = required("VALENCE_MANDATE");

/**
 * Clause 35. The private half of the key registered for the mandate, base64
 * of a PKCS#8 PEM. The probes confirm with it; an implementation that
 * settles on an unsigned confirmation, or on a set other than the one
 * signed, is caught in approval/.
 */
const MANDATE_KEY = (() => {
  const raw = required("VALENCE_MANDATE_KEY");
  try {
    return createPrivateKey(Buffer.from(raw, "base64").toString("utf8"));
  } catch {
    throw new Error("VALENCE_MANDATE_KEY must be the base64 of a PKCS#8 PEM");
  }
})();

/**
 * §16. The mandate this deployment seeded, and the private half of its one
 * co-signer's key, so the probes can sign a change and see which signatures
 * a loosening needs.
 */
export const MANDATE_STATE: {
  id: string;
  household: string;
  ceiling_out_of_network: number;
  co_signers: string[];
  lapses_at: number;
  version: number;
  co_signer_key: string;
} = (() => {
  const raw = required("VALENCE_MANDATE_STATE");
  try {
    return JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
  } catch {
    throw new Error("VALENCE_MANDATE_STATE is not base64 of a JSON object");
  }
})();

/** The public half of the fixture's mandate key, for a household of a probe's own. */
export const MANDATE_PUBLIC_KEY = createPublicKey(MANDATE_KEY)
  .export({ type: "spki", format: "pem" })
  .toString();

export const CO_SIGNER_KEY = createPrivateKey(
  Buffer.from(MANDATE_STATE.co_signer_key, "base64").toString("utf8")
);

/**
 * §16.1. The bytes a mandate version is signed over, for the host it is
 * recorded at. Question 58, decided 2026-09-19: the form names itself and the
 * host, which is the relying party that host asserts for, so a version signed
 * for one host does not record at another.
 */
export function canonicalMandate(m: {
  id: string;
  household: string;
  ceiling_out_of_network: number;
  ceiling_daily?: number | null;
  cooling_seconds?: number | null;
  co_signers: string[];
  lapses_at: number;
  version: number;
}, host: string = RP_ID): Buffer {
  return Buffer.from(
    [
      "valence.mandate.2",
      host,
      m.id,
      m.household,
      String(m.ceiling_out_of_network),
      // §16. The three protections of 2026-09-10 sit in the record's order.
      // Absent is not zero: an empty line is no ceiling and no cooling.
      m.ceiling_daily === undefined || m.ceiling_daily === null
        ? ""
        : String(m.ceiling_daily),
      // Each item escaped before the join, as §16.1 now requires: a plain
      // comma join made ["coffee","tea"] and ["coffee,tea"] the same bytes.
      m.cooling_seconds === undefined || m.cooling_seconds === null
        ? ""
        : String(m.cooling_seconds),
      [...m.co_signers].sort().map(encodeURIComponent).join(","),
      String(m.lapses_at),
      String(m.version),
    ].join("\n"),
    "utf8"
  );
}

/**
 * §16, questions 54 and 55. A mandate of this household's own, recorded with a
 * key registered for it.
 *
 * A mandate belongs to a household and an offer reads only its own
 * household's, so a probe that sets a protection and then uses it needs both
 * to name one household. The fixture's single mandate served while nothing
 * bound the two; sharing one household for every such probe instead runs that
 * household out of products nobody has offered it (§5.1).
 */
export async function ownMandate(
  over: Record<string, unknown> = {}
): Promise<{
  household: string;
  mandate: {
    id: string;
    household: string;
    ceiling_out_of_network: number;
    ceiling_daily: number | null;
    cooling_seconds: number | null;
    co_signers: string[];
    lapses_at: number;
    version: number;
  };
}> {
  const household = freshHousehold();
  await ensureRegistered(BASE, household);
  // §13.2, question 55. A decided set is verified with the key of the
  // household its mandate names, and a mandate names no key of its own, so
  // there is one registration here where there were two.
  const id = mandateOf(household, "m");
  const mandate = {
    id,
    household,
    ceiling_out_of_network: MANDATE_STATE.ceiling_out_of_network,
    ceiling_daily: null,
    cooling_seconds: null,
    co_signers: MANDATE_STATE.co_signers,
    lapses_at: MANDATE_STATE.lapses_at,
    version: 1,
    ...over,
  };
  const recorded = await call("POST", "/_node/mandates", {
    ...mandate,
    signatures: signMandate(mandate, true),
  });
  if (recorded.status !== 201) {
    throw new Error(`the probe could not record ${mandate.id}: ${recorded.status}`);
  }
  return { household, mandate };
}

/** Signed by the household, and by the co-signer when `withCoSigner`. */
export function signMandate(
  m: Parameters<typeof canonicalMandate>[0],
  withCoSigner: boolean,
  host: string = RP_ID
): Record<string, string> {
  const bytes = canonicalMandate(m, host);
  const out: Record<string, string> = {
    [m.household]: sign(null, bytes, keyForHousehold(m.household)).toString("base64"),
  };
  if (withCoSigner) {
    for (const k of MANDATE_STATE.co_signers) {
      out[k] = sign(null, bytes, CO_SIGNER_KEY).toString("base64");
    }
  }
  return out;
}

/**
 * §16.1. What a member's device sends where the specification asks the person
 * to sign a mandate: an assertion whose challenge is the mandate's canonical
 * bytes. The suite builds it rather than asking for an authenticator, as
 * `assertDecisions` does and for the same reason.
 *
 * A passkey cannot sign bytes a caller hands it, which is why this exists at
 * all: without it a member who holds one could record no protection.
 */
export function assertMandate(
  m: Parameters<typeof canonicalMandate>[0],
  options: { key?: KeyObject; relyingParty?: string } = {}
) {
  // §13.2, question 55. The key is the household's own, which is what its
  // identifier names.
  const { key = keyForHousehold(m.household), relyingParty = RP_ID } = options;
  const challenge = createHash("sha256").update(canonicalMandate(m, relyingParty)).digest("base64url");
  const authenticatorData = Buffer.concat([
    createHash("sha256").update(relyingParty).digest(),
    Buffer.from([0x05]),
    Buffer.from([0, 0, 0, 1]),
  ]);
  const clientDataJson = Buffer.from(
    JSON.stringify({ type: "webauthn.get", challenge, origin: `https://${relyingParty}` }),
    "utf8"
  );
  const signed = Buffer.concat([
    authenticatorData,
    createHash("sha256").update(clientDataJson).digest(),
  ]);
  return {
    authenticator_data: authenticatorData.toString("base64"),
    client_data_json: clientDataJson.toString("base64"),
    signature: sign(key.asymmetricKeyType === "ed25519" ? null : "sha256", signed, key).toString("base64"),
  };
}

export type DecisionSpec = {
  candidate: string;
  valence: string;
  kept_as?: string;
  lineage?: string;
};

/**
 * Specification §10.5. The decided set in the shape that is signed: the
 * offer id, then one line per decision in ascending candidate id, each
 * `candidate:valence:kept_as:lineage` with empty strings for what is absent.
 */
export function canonicalDecisions(offerId: string, decisions: DecisionSpec[]): Buffer {
  const lines = [...decisions]
    .sort((a, b) => (a.candidate < b.candidate ? -1 : a.candidate > b.candidate ? 1 : 0))
    .map((d) => `${d.candidate}:${d.valence}:${d.kept_as ?? ""}:${d.lineage ?? ""}`);
  return Buffer.from([offerId, ...lines].join("\n"), "utf8");
}

/**
 * §16.5, decided 2026-09-20 after the third refutation pass over question 68.
 * The bytes a withdrawal is signed over: the form's name, the offer, and the
 * moment the set was decided, which the offer carries. The route asked for
 * nothing until the pass measured a caller holding the offer id voiding a
 * recipient's written refusal of a gift, after which the expiry charged the
 * giver.
 */
export function canonicalWithdrawal(offerId: string, decidedAt: number): Buffer {
  return Buffer.from(["valence.withdraw.1", offerId, String(decidedAt)].join("\n"), "utf8");
}

export function signWithdrawal(offerId: string, decidedAt: number): string {
  return sign(null, canonicalWithdrawal(offerId, decidedAt), keyForOffer(offerId)).toString("base64");
}

export function signDecisions(offerId: string, decisions: DecisionSpec[], base = BASE): string {
  // §13.2, question 55. The key is the offer's household's, which this file
  // remembers from the reply that created the offer.
  return sign(null, canonicalDecisions(offerId, decisions), keyForOffer(offerId, base)).toString("base64");
}

/**
 * §13.2, question 55. Tell this file which household an offer belongs to, for
 * a probe that created it through a sender of its own rather than `call`.
 */
export function rememberOffer(offerId: string, household: string, base = BASE): void {
  if (!offerId || /[\r\n]/.test(offerId)) throw new Error("Offer has no usable fixture identifier");
  let households = OFFER_HOUSEHOLD.get(base);
  if (!households) OFFER_HOUSEHOLD.set(base, (households = new Map()));
  if (households.has(offerId) && households.get(offerId) !== household) {
    throw new Error("Offer identifier was reused for a different fixture household");
  }
  households.set(offerId, household);
}

/** The key a decided set of this offer is signed with. */
export function keyForOffer(offerId: string, base = BASE): KeyObject {
  const household = OFFER_HOUSEHOLD.get(base)?.get(offerId);
  if (!household) throw new Error("Offer has no signing household on the requested endpoint");
  return keyForHousehold(household);
}

/**
 * §14b. The relying party this deployment accepts assertions for: the name a
 * member's device signs for, which is the hub's own. A deployment that names
 * none cannot tell whom an assertion was made for, and the specification has
 * it refuse the shape rather than guess.
 */
export const RP_ID = required("VALENCE_RP_ID");

/**
 * §16.1, question 58. The relying party of the second host, which `exit/`
 * moves households to. It differs from `RP_ID`, so a mandate version signed
 * for one host can be shown not to record at the other.
 */
export const SECOND_RP_ID = required("VALENCE_SECOND_RP_ID");

/**
 * §10.5. What a member's device sends: an authenticator's assertion, whose
 * challenge is the decided set. The suite builds it rather than asking for a
 * device, because a suite that needed a real authenticator could not run
 * anywhere.
 *
 * The authenticator data is in the shape WebAuthn §6.1 gives it, because an
 * implementation reads the flags out of it: the SHA-256 of a relying party
 * id, one byte of flags and a counter. `present` and `verified` are what the
 * flags say, and a real device sets both when a person confirms. The hash is
 * of the name the deployment declared (§14b), because an implementation
 * compares it. `key` is the
 * private half of whatever key the offer's mandate was registered with; the
 * fixture's is ed25519, and a probe that registered a P-256 key passes its
 * own.
 */
export function assertDecisions(
  offerId: string,
  decisions: DecisionSpec[],
  options: {
    ceremony?: "webauthn.get" | "webauthn.create";
    present?: boolean;
    verified?: boolean;
    key?: KeyObject;
    relyingParty?: string;
  } = {}
) {
  const {
    ceremony = "webauthn.get",
    present = true,
    verified = true,
    key = keyForOffer(offerId),
    relyingParty = RP_ID,
  } = options;
  const challenge = createHash("sha256")
    .update(canonicalDecisions(offerId, decisions))
    .digest("base64url");
  const flags = (present ? 0x01 : 0) | (verified ? 0x04 : 0);
  const authenticatorData = Buffer.concat([
    createHash("sha256").update(relyingParty).digest(),
    Buffer.from([flags]),
    Buffer.from([0, 0, 0, 1]),
  ]);
  const clientDataJson = Buffer.from(
    JSON.stringify({ type: ceremony, challenge, origin: `https://${relyingParty}` }),
    "utf8"
  );
  const signed = Buffer.concat([
    authenticatorData,
    createHash("sha256").update(clientDataJson).digest(),
  ]);
  return {
    authenticator_data: authenticatorData.toString("base64"),
    client_data_json: clientDataJson.toString("base64"),
    // ed25519 signs the bytes as they are; a P-256 key signs their SHA-256.
    signature: sign(key.asymmetricKeyType === "ed25519" ? null : "sha256", signed, key).toString("base64"),
  };
}

export function coSignDecisions(offerId: string, decisions: DecisionSpec[]): string {
  return sign(null, canonicalDecisions(offerId, decisions), CO_SIGNER_KEY).toString("base64");
}

/**
 * Specification §6.5. The settlement statement a household signs before a
 * physical box with goods used is charged: a domain tag, the offer id, **the
 * carriage**, then one line per kept, defaulted or consumed candidate in
 * ascending candidate id, each `candidate:valence:amount:disputed` with
 * `disputed` for a consumed line the household does not confirm and empty
 * otherwise. Question 36.
 *
 * **The carriage joined the bytes on 2026-09-13 and this comment did not**,
 * which is the defect the form itself exists against: it is the one item
 * 法11条1号 puts on this screen beside the price, and a household reading
 * 「Carriage: ¥500」 and signing had no record anywhere that it had. Question 40.
 * It is a whole number here and never null: §6.5 refuses to settle a statement
 * with no delivery recorded, so by the time these bytes exist there is a
 * figure, and a merchant whose price includes carriage signs `0` as `0`.
 *
 * **The tag is the first line and it is load-bearing.** A decided set is
 * signed as the offer id then `candidate:valence:kept_as:lineage`, the same
 * prefix and the same four-field shape, and the two are told apart today only
 * by the type of the third field. A suite that computed the bytes without the
 * tag would pass an implementation that accepted a decision's signature here.
 */
export const STATEMENT_DOMAIN = "valence.statement.1";
export type StatementLineSpec = {
  candidate: string;
  valence: string;
  amount: number;
  disputed: boolean;
};

export function canonicalStatement(offerId: string, carriage: number, lines: StatementLineSpec[]): Buffer {
  const body = [...lines]
    .sort((a, b) => (a.candidate < b.candidate ? -1 : a.candidate > b.candidate ? 1 : 0))
    .map((l) => `${l.candidate}:${l.valence}:${l.amount}:${l.disputed ? "disputed" : ""}`);
  return Buffer.from([STATEMENT_DOMAIN, offerId, String(carriage), ...body].join("\n"), "utf8");
}

export function signStatement(offerId: string, carriage: number, lines: StatementLineSpec[], key: KeyObject = keyForOffer(offerId)): string {
  return sign(key.asymmetricKeyType === "ed25519" ? null : "sha256", canonicalStatement(offerId, carriage, lines), key).toString("base64");
}

/** §10.5's assertion shape over the same bytes, built as `assertDecisions` builds its own. */
export function assertStatement(offerId: string, carriage: number, lines: StatementLineSpec[], options: { key?: KeyObject; relyingParty?: string } = {}) {
  const { key = keyForOffer(offerId), relyingParty = RP_ID } = options;
  const challenge = createHash("sha256").update(canonicalStatement(offerId, carriage, lines)).digest("base64url");
  const authenticatorData = Buffer.concat([
    createHash("sha256").update(relyingParty).digest(),
    Buffer.from([0x05]),
    Buffer.from([0, 0, 0, 1]),
  ]);
  const clientDataJson = Buffer.from(
    JSON.stringify({ type: "webauthn.get", challenge, origin: `https://${relyingParty}` }),
    "utf8"
  );
  const signed = Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJson).digest()]);
  return {
    authenticator_data: authenticatorData.toString("base64"),
    client_data_json: clientDataJson.toString("base64"),
    signature: sign(key.asymmetricKeyType === "ed25519" ? null : "sha256", signed, key).toString("base64"),
  };
}

/**
 * Reads the statement the implementation proposes, marks `disputed`, signs
 * it as the mandate and settles. What a member's hub does for a physical box
 * the collection found goods used in; the probes that are not about the
 * signature call this so that they settle the way a household does.
 */
export async function settleSigned(
  offerId: string,
  disputed: string[] = [],
  headers: Record<string, string> = {}
): Promise<Probe> {
  const statement = await call("GET", `/offers/${offerId}/statement`);
  if (statement.status !== 200) {
    throw new Error(`setup failed: GET /offers/${offerId}/statement returned ${statement.status}`);
  }
  const expected = STATEMENT_TERMS.get(offerId);
  const { lines: returned, carriage } = statement.body as { lines: StatementLineSpec[]; carriage: number | null };
  if (
    !expected || !Array.isArray(returned) || returned.length === 0 ||
    new Set(returned.map((line) => line.candidate)).size !== returned.length ||
    (carriage ?? 0) !== expected.carriage ||
    !returned.every(({ candidate, valence, amount }) => {
      const cost = expected.costs.get(candidate);
      return cost !== undefined && ["consumed", "kept", "lost", "returned"].includes(valence) &&
        Number.isSafeInteger(amount) && amount >= 0 &&
        (valence === "consumed" || valence === "kept" ? amount === cost : amount === 0);
    })
  ) {
    throw new Error("Statement exceeds or does not match the fixture's approved terms");
  }
  const lines = returned.map(({ candidate, valence, amount }) => ({
    candidate, valence, amount,
    disputed: (valence === "consumed" || valence === "lost") && disputed.includes(candidate),
  }));
  return call("POST", `/offers/${offerId}/settle`, { signature: signStatement(offerId, carriage ?? 0, lines), disputed }, headers);
}

/**
 * Post a decided set, signed as the mandate. `body` is what the probe would
 * have sent; the signature is added over `body.decisions` when it is a list.
 */
export async function decide(
  offerId: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {}
): Promise<Probe> {
  const decisions = body.decisions;
  const signed = Array.isArray(decisions)
    ? { ...body, signature: signDecisions(offerId, decisions as DecisionSpec[]) }
    : body;
  return call("POST", `/offers/${offerId}/decisions`, signed, headers);
}
/**
 * §5 publishes no recommended rate, so the suite cannot assume one. The
 * deployment declares the rate it runs at and the suite checks the formula
 * against it, which is what makes the boundary testable: an implementation
 * that refuses one candidate more than the floor requires is as non-conformant
 * as one that accepts one fewer.
 */
export const EXPLORATION_RATE = Number(required("VALENCE_EXPLORATION_RATE"));
if (!(EXPLORATION_RATE > 0) || EXPLORATION_RATE > 1) {
  throw new Error("VALENCE_EXPLORATION_RATE must be greater than 0 and at most 1");
}

export const floorFor = (n: number) => Math.max(1, Math.ceil(n * EXPLORATION_RATE));

export const PRODUCTS = required("VALENCE_PRODUCTS")
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean);

if (PRODUCTS.length < 3) {
  throw new Error("VALENCE_PRODUCTS needs at least three product references");
}

if (PRODUCTS.length <= floorFor(PRODUCTS.length)) {
  throw new Error(
    "VALENCE_PRODUCTS needs enough references that the floor is not the whole " +
      "offer, or the boundary probes cannot distinguish a floor from a rule " +
      "that every candidate must be exploration"
  );
}

/**
 * A well-formed, correctly signed lineage edge that this implementation will
 * accept. Signing one requires a key the identity root has attested, and
 * attesting a key is deployment plumbing the specification does not describe,
 * so the suite asks for the finished article rather than a route to make one.
 *
 * It is required rather than optional. §7.1 is the anti-discrimination
 * guarantee the mark rests on, and a probe that skips when a fixture is
 * missing is a probe an implementation can pass by omission.
 */
export const LINEAGE_EDGE: Record<string, unknown> = (() => {
  const raw = required("VALENCE_LINEAGE_EDGE");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("VALENCE_LINEAGE_EDGE is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("VALENCE_LINEAGE_EDGE must be a JSON object");
  }
  const edge = parsed as Record<string, unknown>;
  for (const key of ["from", "to", "product", "merchant", "maker", "kind", "signature"]) {
    if (typeof edge[key] !== "string" || edge[key] === "") {
      throw new Error(`VALENCE_LINEAGE_EDGE is missing ${key}`);
    }
  }
  return edge;
})();

export const LINEAGE_RECIPIENT = LINEAGE_EDGE.to as string;

/**
 * §7.1. A well-formed edge signed with a key no identity root endorsed. It is
 * accepted and recorded, it shows as unattested, and it makes nothing known
 * to the household it names.
 */
export const UNATTESTED_EDGE: Record<string, unknown> = (() => {
  const raw = required("VALENCE_UNATTESTED_EDGE");
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) throw new Error("not an object");
    return parsed;
  } catch {
    throw new Error("VALENCE_UNATTESTED_EDGE is not a JSON object");
  }
})();

/**
 * The merchant's own price for each product in `VALENCE_PRODUCTS`, as JSON.
 *
 * Clause 10 says a household never pays more through an offer than buying
 * direct, and that is only checkable against a price the suite knows
 * independently. Without it a probe can refuse a `unit_price` field and still
 * miss a surcharge applied under another name, which is what happened on
 * 2026-09-08.
 */
export const PRICES: Record<string, number> = (() => {
  const raw = required("VALENCE_PRICES");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("VALENCE_PRICES is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("VALENCE_PRICES must be a JSON object of product to price");
  }
  const prices = parsed as Record<string, unknown>;
  for (const [ref, price] of Object.entries(prices)) {
    if (typeof price !== "number") {
      throw new Error(`VALENCE_PRICES: ${ref} is not a number`);
    }
  }
  return prices as Record<string, number>;
})();

/**
 * Who made each product, as the deployment declares it, in the same shape as
 * `VALENCE_PRICES`.
 *
 * **This exists because presence is not the assertion.** Clause 12 asks that a
 * candidate name who made it, and a probe that only checks the field is a
 * non-empty string passes an implementation that fills it with the merchant's
 * own name, which is what the specification did until 2026-09-12. Measured the
 * same day: `maker_is_the_merchant` survived the first probe written for it.
 *
 * A deployment whose merchant makes everything it sells declares the merchant
 * here and the probe is satisfied, which is correct: the two parties are the
 * same for that shop. What the probe refuses is an implementation that answers
 * with a party the catalogue did not name.
 */
export const MAKERS: Record<string, string> = (() => {
  const raw = required("VALENCE_MAKERS");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("VALENCE_MAKERS is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("VALENCE_MAKERS must be a JSON object of product to maker");
  }
  const makers = parsed as Record<string, unknown>;
  for (const [ref, maker] of Object.entries(makers)) {
    if (typeof maker !== "string" || maker === "") {
      throw new Error(`VALENCE_MAKERS: ${ref} is not a non-empty string`);
    }
  }
  return makers as Record<string, string>;
})();

/**
 * A catalogue version registered after `VALENCE_CONFIG_VERSION`, in which at
 * least one product has a different price, and the prices it carries.
 *
 * §6.3 says a settlement uses the version stamped on the offer at creation.
 * That is only checkable against a catalogue that has since moved: with a
 * single version, an implementation that reads the live catalogue and one that
 * reads the frozen one return the same amount, and the probe passes either
 * way. The first version of this suite had exactly that blind spot, and the
 * mutation written for it survived.
 */
export const CONFIG_VERSION_LATER = required("VALENCE_CONFIG_VERSION_LATER");

export const PRICES_LATER: Record<string, number> = (() => {
  const raw = required("VALENCE_PRICES_LATER");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("VALENCE_PRICES_LATER is not valid JSON");
  }
  const prices = parsed as Record<string, number>;
  const moved = Object.keys(prices).filter((k) => prices[k] !== PRICES[k]);
  if (moved.length === 0) {
    throw new Error(
      "VALENCE_PRICES_LATER must differ from VALENCE_PRICES for at least one " +
        "product, or the freeze cannot be observed"
    );
  }
  return prices;
})();

/** A product whose price differs between the two catalogue versions. */
export const REPRICED = Object.keys(PRICES_LATER).find(
  (k) => PRICES_LATER[k] !== PRICES[k]
)!;

/**
 * The bindings this deployment implements, comma separated.
 *
 * §3.2 puts `consumed` and `lost` in the physical binding only, so an
 * implementation that offers the digital binding alone cannot bill a household
 * for goods it lost: it has no such goods. Declaring the bindings lets the
 * probes for §13 condition 8 run where they mean something and say so where
 * they do not, rather than skipping quietly.
 */
export const BINDINGS = required("VALENCE_BINDINGS")
  .split(",")
  .map((b) => b.trim())
  .filter(Boolean);

if (!BINDINGS.includes("digital")) {
  throw new Error("VALENCE_BINDINGS must include digital");
}

export const HAS_PHYSICAL = BINDINGS.includes("physical");

/**
 * A second host of the same implementation, empty of this household's node.
 *
 * Clause 52 says a member can move an entire node to another host. Checking
 * that against one host can only ask whether a file was produced, which is the
 * weakest possible reading of clause 43. With two, the question becomes whether
 * the second answers as the first did, which is the reading `exit/` uses.
 */
/**
 * §6.6 and §6.6a. The private half of the key registered for the merchant of
 * record of `VALENCE_PRODUCTS`, base64 of a PKCS#8 PEM. A correction and a
 * record that its refund came back are the merchant's to sign, so without it
 * the suite could reach only their refusals, and the identical retry, the
 * receipt's keys and the move of an accepted record would be proven in no
 * implementation's suite but the reference's own.
 */
export const MERCHANT_KEY = (() => {
  const raw = required("VALENCE_MERCHANT_KEY");
  try {
    return createPrivateKey(Buffer.from(raw, "base64").toString("utf8"));
  } catch {
    throw new Error("VALENCE_MERCHANT_KEY must be the base64 of a PKCS#8 PEM");
  }
})();

/** §6.6. The bytes a merchant signs for a correction. */
export function canonicalCorrection(c: {
  id: string; offer: string; merchant: string; amount: number; kind: string; note: string; corrected_at: number;
}): Buffer {
  return Buffer.from([
    "valence-correction/1", encodeURIComponent(c.id), encodeURIComponent(c.offer), encodeURIComponent(c.merchant),
    String(c.amount), c.kind, encodeURIComponent(c.note), String(c.corrected_at),
  ].join("\n"), "utf8");
}

/** §6.6a. The bytes a merchant signs for a record that a refund came back or was repaid. */
export function canonicalCorrectionReturn(r: {
  correction: string; offer: string; merchant: string; state: string; note: string; at: number;
}): Buffer {
  return Buffer.from([
    "valence-correction-return/1", encodeURIComponent(r.correction), encodeURIComponent(r.offer),
    encodeURIComponent(r.merchant), r.state, encodeURIComponent(r.note), String(r.at),
  ].join("\n"), "utf8");
}

export function signByMerchant(bytes: Buffer, key: KeyObject = MERCHANT_KEY): string {
  return sign(null, bytes, key).toString("base64");
}

export const SECOND_HOST = probeTarget("VALENCE_SECOND_HOST_URL");

/** Same call, against the receiving host. */
export async function callSecond(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<Probe> {
  // §13.2, question 55. A household signs with its own key, so the key has
  // to be registered before anything of that household is signed. It is done
  // here rather than in `freshHousehold`, which is not asynchronous, and it
  // runs once per host.
  const named = method === "POST" && path === "/offers" && body && typeof body === "object"
    ? (body as Record<string, unknown>).household
    : undefined;
  if (typeof named === "string") await ensureRegistered(SECOND_HOST, named);
  const result = await sendProbe(SECOND_HOST, method, path, body, headers);
  const parsed = result.body;
  if (result.status === 201 && typeof named === "string" && parsed && typeof parsed === "object") {
    const id = (parsed as Record<string, unknown>).id;
    if (typeof id === "string") rememberOffer(id, named, SECOND_HOST);
  }
  return result;
}

/**
 * Days after the recovery deadline before an uncollected candidate is `lost`,
 * as this deployment runs it.
 *
 * §11 gives no figure, like §5's exploration rate, so the suite asks rather
 * than assumes. A probe that waited a fixed interval would pass against a
 * deployment with a three-day grace by never reaching the deadline, and report
 * that the loss rule works.
 */
export const RECOVERY_GRACE_DAYS = Number(
  required("VALENCE_RECOVERY_GRACE_DAYS")
);
if (!Number.isFinite(RECOVERY_GRACE_DAYS) || RECOVERY_GRACE_DAYS < 0) {
  throw new Error("VALENCE_RECOVERY_GRACE_DAYS must be zero or more");
}

/**
 * §12, question 64. What a gift's giver signs, written from the specification:
 * the domain, the host, the offer, the giver, the recipient, the presenter,
 * the band, the most the gift can come to and its expiry, one to a line, the
 * host and the three names percent-encoded. Question 58 added the host, which
 * is the relying party of the host the gift is presented at.
 */
export function canonicalGift(offer: {
  id: string; giver: string; household: string; presenter: string; expires_at: number;
  price_band: { min: number; max: number };
  candidates: { unit_price: number; quantity: number; given_by?: string | null }[];
}, host: string = RP_ID): Buffer {
  const upper = offer.candidates.reduce((sum, c) => sum + (c.given_by ? 0 : c.unit_price * c.quantity), 0);
  const name = (v: string) => encodeURIComponent(v);
  return Buffer.from(
    ["valence.gift.2", name(host), offer.id, name(offer.giver), name(offer.household), name(offer.presenter),
      String(offer.price_band.min), String(offer.price_band.max), String(upper), String(offer.expires_at)].join("\n"),
    "utf8"
  );
}

/** Gifts this file created, so that presenting one is signed by its giver. */
const GIFTS = new Map<string, Parameters<typeof canonicalGift>[0]>();

/** §12, question 64. The giver's signature over a gift this file created. */
export function signGift(offerId: string, relyingParty = RP_ID): string {
  const offer = GIFTS.get(offerId);
  if (!offer) throw new Error("The probe did not create this gift");
  return sign(null, canonicalGift(offer, relyingParty), keyForHousehold(offer.giver)).toString("base64");
}

export async function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<Probe> {
  // §12, question 64. A gift is presented on its giver's signature. A probe
  // that is not about that signature presents with an empty body, and the
  // signature is added here; the probe that is about it sends its own body.
  const presenting = method === "POST" ? /^\/offers\/([^/]+)\/present$/.exec(path) : null;
  if (presenting && GIFTS.has(presenting[1]!) && (body === undefined || (typeof body === "object" && body !== null && Object.keys(body).length === 0))) {
    body = { signature: signGift(presenting[1]!) };
  }
  // §16.5, decided 2026-09-20. Taking a signed set back is signed too, over
  // the offer and the moment it was decided. A probe that is not about that
  // signature sends no body and it is added here, exactly as a gift's
  // presentation is above; the probe that is about it sends its own.
  const taking = method === "DELETE" ? /^\/offers\/([^/]+)\/decisions$/.exec(path) : null;
  if (taking && (body === undefined || (typeof body === "object" && body !== null && Object.keys(body).length === 0))) {
    // Only a readable offer from this fixture may choose the withdrawal moment.
    const shown = await sendProbe(BASE, "GET", `/offers/${taking[1]!}`);
    if (shown.status !== 200) throw new Error("Could not read the offer before signing a withdrawal");
    const offer = shown.body as { id?: string; decided_at?: number } | undefined;
    if (offer?.id !== taking[1]) throw new Error("Withdrawal response does not identify the fixture offer");
    body = { signature: signWithdrawal(taking[1]!, offer?.decided_at ?? 0) };
  }
  const giving = method === "POST" && path === "/offers" && body && typeof body === "object"
    ? (body as Record<string, unknown>).giver
    : undefined;
  if (typeof giving === "string") await ensureRegistered(BASE, giving);
  // §13.2, question 55. A household signs with its own key, so the key has
  // to be registered before anything of that household is signed. It is done
  // here rather than in `freshHousehold`, which is not asynchronous, and it
  // runs once per host.
  const named = method === "POST" && path === "/offers" && body && typeof body === "object"
    ? (body as Record<string, unknown>).household
    : undefined;
  if (typeof named === "string") await ensureRegistered(BASE, named);
  const result = await sendProbe(BASE, method, path, body, headers);
  const parsed = result.body;
  if (result.status === 201 && typeof named === "string" && parsed && typeof parsed === "object") {
    const id = (parsed as Record<string, unknown>).id;
    if (typeof id === "string") rememberOffer(id, named);
  }
  if (result.status === 201 && method === "POST" && path === "/offers" && parsed && typeof parsed === "object") {
    const requested = body as {
      binding?: string;
      config_version?: string;
      candidates: { product: string; quantity: number; given_by?: string }[];
    };
    const created = parsed as { id: string; candidates: { id: string; product: string; quantity: number }[] };
    if (requested.binding === "physical" && Array.isArray(created.candidates)) {
      const prices = requested.config_version === CONFIG_VERSION_LATER ? PRICES_LATER : PRICES;
      const available = [...requested.candidates];
      const costs = new Map<string, number>();
      for (const candidate of created.candidates) {
        const match = available.findIndex(
          (entry) => entry.product === candidate.product && entry.quantity === candidate.quantity,
        );
        if (match < 0 || typeof candidate.id !== "string" || !candidate.id || /[:\r\n]/.test(candidate.id) || costs.has(candidate.id)) {
          throw new Error("Physical offer lines do not match the fixture request");
        }
        const [entry] = available.splice(match, 1);
        const cost = entry!.given_by ? 0 : prices[candidate.product]! * candidate.quantity;
        if (Number.isSafeInteger(cost) && cost >= 0) costs.set(candidate.id, cost);
      }
      STATEMENT_TERMS.set(created.id, { costs, carriage: 0 });
    }
  }

  const delivery = method === "POST" ? /^\/offers\/([^/]+)\/delivery$/.exec(path) : null;
  if (result.status === 201 && delivery) {
    const terms = STATEMENT_TERMS.get(delivery[1]!);
    const carriage = (body as { carriage?: unknown } | undefined)?.carriage;
    if (terms && typeof carriage === "number" && Number.isSafeInteger(carriage) && carriage >= 0) {
      terms.carriage = carriage;
    }
  }
  if (typeof giving === "string" && result.status === 201 && parsed && typeof parsed === "object") {
    const created = parsed as Parameters<typeof canonicalGift>[0];
    const requested = body as {
      expires_at: number;
      price_band: { min: number; max: number };
      candidates: { product: string; quantity: number; given_by?: string | null }[];
    };
    const remaining = [...requested.candidates];
    const checked = Array.isArray(created.candidates) && created.candidates.length > 0 &&
      created.candidates.every((candidate: typeof created.candidates[number] & { product?: string }) => {
        const index = remaining.findIndex((expected) =>
          candidate.product === expected.product && candidate.quantity === expected.quantity &&
          Number.isSafeInteger(candidate.unit_price) && candidate.unit_price >= 0 &&
          (candidate.given_by || candidate.unit_price === PRICES[expected.product]) &&
          (candidate.given_by ?? null) === (expected.given_by ?? null),
        );
        if (index < 0) return false;
        remaining.splice(index, 1);
        return true;
      });
    if (
      typeof created.id !== "string" || created.presenter !== FIXTURE_PRESENTER ||
      created.giver !== giving || created.household !== named ||
      created.expires_at !== requested.expires_at ||
      created.price_band?.min !== requested.price_band?.min ||
      created.price_band?.max !== requested.price_band?.max || !checked
    ) {
      throw new Error("Gift response does not match the fixture's requested terms");
    }
    GIFTS.set(created.id, created);
  }
  return result;
}

/**
 * Walks a response for a key at any depth.
 *
 * Absence is checked on the whole document rather than on the fields the
 * suite happens to know, because a capability that must not exist is easiest
 * to reintroduce somewhere the reader was not looking.
 */
/**
 * Collapses a key to letters and digits, lower case.
 *
 * `trackingId`, `tracking_id`, `tracking-id` and `TrackingID` are the same
 * capability under four spellings, and a probe that compares exact strings
 * catches one of them. An adversarial pass on 2026-09-08 reintroduced four
 * forbidden fields in camelCase and every probe here stayed green.
 */
export const normaliseKey = (key: string) =>
  key.toLowerCase().replace(/[^a-z0-9]/g, "");

/** True when a key means any of these names, whatever its spelling. */
export const meansAnyOf = (names: readonly string[]) => {
  const wanted = new Set(names.map(normaliseKey));
  return (key: string) => wanted.has(normaliseKey(key));
};

export function findKey(value: unknown, predicate: (key: string) => boolean): string[] {
  const hits: string[] = [];
  let visited = 0;
  const walk = (node: unknown, trail: string, depth: number) => {
    if (depth > 64 || ++visited > 100_000) throw new Error("Probe response exceeds the inspection limit");
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${trail}[${i}]`, depth + 1));
      return;
    }
    if (node && typeof node === "object") {
      for (const [key, child] of Object.entries(node)) {
        const here = trail === "" ? key : `${trail}.${key}`;
        if (predicate(key)) hits.push(here);
        walk(child, here, depth + 1);
      }
    }
  };
  walk(value, "", 0);
  return hits;
}

export const soon = (ms: number) => Date.now() + ms;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type CandidateSpec = {
  product: string;
  quantity?: number;
  predicted_conversion?: number | null;
  is_exploration?: boolean;
};

export function offerBody(
  candidates: CandidateSpec[],
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  // §13.2, question 55. The mandate an offer names is its household's, so the
  // two are chosen together rather than one of each.
  const household = (overrides.household as string | undefined) ?? freshHousehold();
  return {
    binding: "digital",
    household,
    purpose: "replenish",
    config_version: CONFIG_VERSION,
    expires_at: soon(60_000),
    mandate: mandateOf(household),
    candidates: candidates.map((c) => ({
      product: c.product,
      quantity: c.quantity ?? 1,
      predicted_conversion:
        c.predicted_conversion === undefined ? 0.5 : c.predicted_conversion,
      is_exploration: c.is_exploration ?? false,
    })),
    // Clause 23. A ceremonial offer carries the band the giver chose; the
    // default band spans every declared price so the probes that are not
    // about the band are not refused by it.
    ...(overrides.purpose === "ceremonial" && overrides.price_band === undefined
      ? { price_band: { min: Math.min(...Object.values(PRICES)), max: Math.max(...Object.values(PRICES)) } }
      : {}),
    // Clause 25, §12. A ceremonial offer names its giver, who pays; the
    // household on the offer is the recipient, who chooses.
    // §12, question 64: the giver signs the gift, so it is a household with a
    // key, fresh for each offer.
    ...(overrides.purpose === "ceremonial" && overrides.giver === undefined
      ? { giver: freshHousehold() }
      : {}),
    ...overrides,
  };
}

/** An offer that satisfies the floor whatever rate the deployment uses. */
export function conformingOffer(
  overrides: Record<string, unknown> = {},
  count = PRODUCTS.length
): Record<string, unknown> {
  const used = PRODUCTS.slice(0, count);
  return offerBody(
    used.map((product) => ({
      product,
      predicted_conversion: 0.05,
      is_exploration: true,
    })),
    overrides
  );
}

/**
 * An offer that meets the floor exactly and leaves the rest ordinary.
 *
 * `conformingOffer` marks every candidate as exploration, which is safe for
 * the floor probes and blind everywhere else: a rule that treats exploration
 * candidates differently from ordinary ones is invisible to an offer made
 * entirely of one kind. An adversarial pass turned silence into consent for
 * ordinary candidates only, and every silence probe stayed green.
 */
export function mixedOffer(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const required = floorFor(PRODUCTS.length);
  return offerBody(
    PRODUCTS.map((product, i) => ({
      product,
      predicted_conversion: i < required ? 0.05 : 0.9,
      is_exploration: i < required,
    })),
    overrides
  );
}

export async function createMixedOffer(
  overrides: Record<string, unknown> = {}
): Promise<{ id: string; candidates: { id: string; is_exploration: boolean }[] }> {
  const created = await call("POST", "/offers", mixedOffer(overrides));
  if (created.status !== 201) {
    throw new Error(
      `setup failed: POST /offers returned ${created.status}`
    );
  }
  return created.body as {
    id: string;
    candidates: { id: string; is_exploration: boolean }[];
  };
}

let cachedPresenter: string | undefined;

/**
 * The presenter this deployment offers as. Read from an offer rather than
 * from an environment variable, because the offer view is where a
 * conforming implementation has to say it (clause 36's `hide_presenter`).
 */
export async function presenter(): Promise<string> {
  if (cachedPresenter) return cachedPresenter;
  const offer = await createConformingOffer();
  const read = await call("GET", `/offers/${offer.id}`);
  cachedPresenter = (read.body as { presenter: string }).presenter;
  if (!cachedPresenter) throw new Error("setup failed: the offer view names no presenter");
  return cachedPresenter;
}

export async function createConformingOffer(
  overrides: Record<string, unknown> = {}
): Promise<{ id: string; candidates: { id: string }[] }> {
  const created = await call("POST", "/offers", conformingOffer(overrides));
  if (created.status !== 201) {
    throw new Error(
      `setup failed: POST /offers returned ${created.status}`
    );
  }
  return created.body as { id: string; candidates: { id: string }[] };
}

export function physicalOfferPair(minimumShown = 1) {
  // Hold back one new product so the second offer meets the exploration floor.
  const shown = PRODUCTS.slice(0, -1);
  if (shown.length < minimumShown) throw new Error("Insufficient products for two offers");
  const candidates = (products: string[]) => products.map((product, i) => ({
    product, quantity: 1, predicted_conversion: 0.5, is_exploration: i === 0,
  }));
  return { initialCandidates: candidates(shown), nextCandidates: candidates([PRODUCTS[PRODUCTS.length - 1]!, ...shown]) };
}

export async function readLineageReceipts() {
  const read = await call("GET", `/households/${encodeURIComponent(LINEAGE_RECIPIENT)}/receipts`);
  if (read.status !== 200 || !read.body || typeof read.body !== "object") throw new Error("Missing lineage receipts");
  return { ledger: read.body };
}
