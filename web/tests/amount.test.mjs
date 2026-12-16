import test from "node:test";
import assert from "node:assert/strict";
import { parseAmount } from "../js/tables.js";

test("amounts: grouping, currency marks and Dr/brackets are accepted", () => {
  assert.equal(parseAmount("1,23,456.50"), "123456.50");
  assert.equal(parseAmount("₹ 5,000"), "5000");
  assert.equal(parseAmount("Rs. 1,200"), "1200");
  assert.equal(parseAmount("40 INR"), "40");
  assert.equal(parseAmount("(500)"), "-500");
  assert.equal(parseAmount("500 Dr"), "-500");
});

test("amounts: text that isn't a plain number is refused, not stripped to digits", () => {
  for (const v of ["<script>alert(2)</script>", "12abc", "1e3", "abc", "1.2.3", "5 lakh"]) {
    assert.equal(parseAmount(v), null, v);
  }
});
