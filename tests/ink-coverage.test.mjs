import assert from "node:assert/strict";
import test from "node:test";
import { pixelCoverage } from "./helpers/ink-coverage.mjs";

test("fractional crop edges count the area they actually cover", () => {
  assert.equal(pixelCoverage(0, 0, { x: 0, y: 0, width: 1, height: .9998 }), .9998);
  assert.equal(pixelCoverage(0, 0, { x: 0, y: 0, width: 1, height: .75 }), .75);
  assert.equal(pixelCoverage(0, 0, { x: .25, y: .25, width: .5, height: .5 }), .25);
  assert.equal(pixelCoverage(8, 12, { x: 7.5, y: 11.75, width: 1, height: 1 }), .375);
});

test("touching and empty crops cover no area", () => {
  assert.equal(pixelCoverage(0, 0, { x: 1, y: 0, width: 1, height: 1 }), 0);
  assert.equal(pixelCoverage(0, 0, { x: .5, y: 0, width: 0, height: 1 }), 0);
  assert.equal(pixelCoverage(0, 0, { x: 0, y: .5, width: 1, height: -.25 }), 0);
});

test("non-finite crops cover no area", () => {
  assert.equal(pixelCoverage(0, 0, { x: 0, y: 0, width: NaN, height: 1 }), 0);
  assert.equal(pixelCoverage(0, 0, { x: 0, y: 0, width: Infinity, height: 1 }), 0);
  assert.equal(pixelCoverage(0, 0, { x: -Infinity, y: 0, width: 1, height: 1 }), 0);
});
