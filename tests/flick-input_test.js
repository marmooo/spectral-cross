// Flick input test for Spectral Cross (Deno).
// Run from the repository root: deno test tests/flick-input_test.js
import { flickDirection } from "../src/spectral-path.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function eq(actual, expected, msg) {
  assert(actual === expected, `${msg}: got ${actual}, want ${expected}`);
}

Deno.test("flickDirection: dominant axis decides", () => {
  eq(flickDirection(0, -60), 0, "up");
  eq(flickDirection(60, 10), 1, "right");
  eq(flickDirection(-5, 60), 2, "down");
  eq(flickDirection(-60, -10), 3, "left");
  eq(flickDirection(40, 40), 1, "diagonal tie goes horizontal");
});

Deno.test("flickDirection: short movement is not a flick", () => {
  eq(flickDirection(0, 0), -1, "tap");
  eq(flickDirection(10, -10), -1, "below 24px");
  eq(flickDirection(0, -24), 0, "exactly at threshold");
});

import { FLICK_JUDGMENT_WINDOWS, SpectralPath } from "../src/spectral-path.js";

function stubCanvas(width = 1280, height = 720) {
  return {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: () => ({}),
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
  };
}

Deno.test("flick keeps PERFECT/GREAT, tolerates release +-300ms", () => {
  eq(FLICK_JUDGMENT_WINDOWS.perfect, 0.04, "perfect 40ms");
  eq(FLICK_JUDGMENT_WINDOWS.great, 0.08, "great 80ms");
  eq(FLICK_JUDGMENT_WINDOWS.good, 0.3, "good tolerance 300ms");
});

Deno.test("flick hits at 250ms early/late, keyboard does not", () => {
  const early = new SpectralPath(stubCanvas());
  early.setEvents([{ startTime: 10, direction: 0 }]);
  eq(early.choose(0, 9.75, "NORMAL"), false, "keyboard 250ms early ignored");
  early.flickStarted(9.6);
  eq(early.chooseFlick(0, 9.75, "NORMAL"), true, "flick 250ms early hits");
  eq(early.score, 500000, "early flick is GOOD (half score)");

  const late = new SpectralPath(stubCanvas());
  late.setEvents([{ startTime: 10, direction: 1 }]);
  late.flickStarted(10.1);
  late.update(10.2, "NORMAL"); // past keyboard window, flick in progress
  eq(late.misses, 0, "miss deferred while flicking");
  late.flickEnded();
  eq(late.chooseFlick(1, 10.25, "NORMAL"), true, "flick 250ms late hits");
  eq(late.score, 500000, "late flick is GOOD (half score)");
});

Deno.test("miss still lands after the flick window closes", () => {
  const game = new SpectralPath(stubCanvas());
  game.setEvents([{ startTime: 10, direction: 0 }]);
  game.flickStarted(10.1);
  game.update(10.31, "NORMAL");
  eq(game.misses, 1, "miss after 300ms even while flicking");
});

Deno.test("late flick is discarded, not judged against the next bend", () => {
  const game = new SpectralPath(stubCanvas());
  game.setEvents([
    { startTime: 10, direction: 0 },
    { startTime: 10.3, direction: 1 },
  ]);
  game.flickStarted(10.1); // aimed at the first bend
  game.update(10.31, "NORMAL"); // first bend misses at +300ms
  eq(game.misses, 1, "first bend missed");
  game.flickEnded();
  eq(game.chooseFlick(0, 10.35, "NORMAL"), false, "late flick discarded");
  eq(game.misses, 1, "next bend not consumed by the late flick");
  eq(game.choose(1, 10.35, "NORMAL"), true, "next bend still hittable");
});

Deno.test("lastErrorMs reports signed timing error", () => {
  const game = new SpectralPath(stubCanvas());
  game.setEvents([{ startTime: 10, direction: 0 }]);
  game.choose(0, 10.123, "NORMAL");
  eq(game.lastErrorMs, 123, "+123ms late");
});
