import { expect, it } from "vitest";
import { verifyBelowDigits } from "./belowDigitEvidence";

it("accepts a disputed digit only with a matching sample from a different quantity", () => {
  const glyph = (value: number) => new Uint8Array(20).fill(value);
  const zero = glyph(0), eight = glyph(1);
  const samples = { pale: [eight, zero], small: [zero, eight], large: [eight] };
  const counts = { pale: 88, small: 18, large: 8 };
  expect(verifyBelowDigits(samples, counts, "pale", 81)).toBe(true);
  expect(verifyBelowDigits(samples, counts, "pale", 80)).toBe(false);
  expect(verifyBelowDigits(samples, counts, "pale", 8)).toBe(false);
  expect(verifyBelowDigits({ ...samples, large: [zero] }, counts, "pale", 81)).toBe(false);
});
