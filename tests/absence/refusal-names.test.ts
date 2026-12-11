import { probeTarget, sendProbe } from "../lib/transport";
import { expect, test } from "bun:test";

// §3.3 and §16.6. Status alone does not establish the specified error name.
// NOTE (mutation check, 2026-09-13): unknown_field_refusal_renamed
// preserved 400 and returned unknown_field. This probe failed against the
// isolated reference HTTP handler. It passes with the specified malformed.
test("absence: unknown fields carry the specified malformed error", async () => {
  const response = await sendProbe(probeTarget("VALENCE_BASE_URL"), "POST", "/offers", { discount: 1 });
  expect(response.status).toBe(400);
  expect((response.body as { error: string }).error).toBe("malformed");
});
