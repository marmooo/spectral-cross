// NPS density fix test for Spectral Cross (Deno).
// Place at the repository root and run: deno test nps-fix_test.js
import { DIFFICULTIES, thinNotes } from "../src/rhythm-game.js";
import { buildPrimaryMelody } from "../src/melody-chart.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// Representative NPS (4s sliding windows from the first note,
// 70th percentile), same definition as the patched measureNps.
function measureNps(times) {
  if (times.length === 0) return 0;
  const duration = times[times.length - 1] - times[0];
  if (duration <= 4) return times.length / duration;
  const counts = [];
  let left = 0, right = 0;
  const t0 = times[0];
  for (let t = t0; t + 4 <= t0 + duration; t += 1) {
    while (left < times.length && times[left] < t) left++;
    if (right < left) right = left;
    while (right < times.length && times[right] < t + 4) right++;
    counts.push(right - left);
  }
  counts.sort((a, b) => a - b);
  return counts[Math.min(counts.length - 1, Math.floor(counts.length * 0.7))] /
    4;
}

function gridNotes(
  {
    bpm,
    div,
    dur,
    seconds,
    offset = 0,
    pitches = [60, 64, 67, 72],
    gap = null,
    program = 81,
  },
) {
  const notes = [];
  const step = 60 / bpm / div;
  let i = 0;
  for (let t = offset; t < offset + seconds; t += step, i++) {
    if (gap && t >= gap[0] && t < gap[1]) continue;
    notes.push({
      noteNumber: pitches[i % pitches.length],
      startTime: t,
      endTime: t + dur,
      channel: 0,
      velocity: 100,
      programNumber: program,
    });
  }
  notes.sort((a, b) => a.startTime - b.startTime);
  return notes;
}

function presses(notes, diffName) {
  const events = buildPrimaryMelody(notes, "midi", diffName);
  const times = events.map((e) => e.startTime);
  return { events, times, rep: measureNps(times) };
}

function assertInBand(name, notes, diffName) {
  const [lo, hi] = DIFFICULTIES[diffName].targetNps;
  const { events, rep } = presses(notes, diffName);
  assert(
    rep >= lo && rep <= hi,
    `${name} ${diffName}: press rep=${
      rep.toFixed(2)
    } not in [${lo}, ${hi}] (presses=${events.length})`,
  );
  return { events, rep };
}

function assertNotAbove(name, notes, diffName) {
  const [, hi] = DIFFICULTIES[diffName].targetNps;
  const { events, rep } = presses(notes, diffName);
  assert(
    rep <= hi,
    `${name} ${diffName}: press rep=${
      rep.toFixed(2)
    } above ${hi} (presses=${events.length})`,
  );
  return { events, rep };
}

// Readability floor: press spacing never goes below the current
// per-difficulty repeatGap (NORMAL 0.3s etc.).
function assertSpacingFloor(name, events, floor) {
  for (let i = 1; i < events.length; i++) {
    const gap = events[i].startTime - events[i - 1].startTime;
    assert(
      gap >= floor - 1e-9,
      `${name}: press ${i} gap=${gap.toFixed(3)} < floor ${floor}`,
    );
  }
}

// Positive control: dense eighth-note melody. Old fixed spacing
// (EASY repeatGap 0.45s) sustains rep=1.75 against the 1.0-1.5 band.
// The spacing search widens EASY spacing until the band is met.
Deno.test("presses grid160-8th: EASY in band, NORMAL not above", () => {
  const grid160 = gridNotes({
    bpm: 160,
    div: 2,
    dur: 0.17,
    seconds: 100,
    offset: 1.5,
  });
  const easy = assertInBand("grid160-8th", grid160, "EASY");
  assertSpacingFloor("grid160-8th EASY", easy.events, 0.45);
  const normal = assertNotAbove("grid160-8th", grid160, "NORMAL");
  assert(
    normal.rep >= 2.5,
    `grid160-8th NORMAL rep=${normal.rep.toFixed(2)} unexpectedly sparse`,
  );
  assertSpacingFloor("grid160-8th NORMAL", normal.events, 0.3);
});

Deno.test("presses grid120-8th: EASY in band", () => {
  const grid120 = gridNotes({
    bpm: 120,
    div: 2,
    dur: 0.2,
    seconds: 100,
    offset: 1.5,
  });
  assertInBand("grid120-8th", grid120, "EASY");
});

// Dense 16th melody on EXPERT: presses stay at the readability
// floor (0.18s) and never exceed the band.
Deno.test("presses grid160-16th: EXPERT dense but not above band", () => {
  const grid16 = gridNotes({
    bpm: 160,
    div: 4,
    dur: 0.09,
    seconds: 100,
    offset: 1.5,
  });
  const expert = assertNotAbove("grid160-16th", grid16, "EXPERT");
  assert(
    expert.rep >= 5.0,
    `grid160-16th EXPERT rep=${expert.rep.toFixed(2)} unexpectedly sparse`,
  );
  assertSpacingFloor("grid160-16th EXPERT", expert.events, 0.18);
});

// Sparse melody stays sparse (no artificial filling of presses
// beyond gap turns while music sounds).
Deno.test("presses sparse: NORMAL keeps presses, never above band", () => {
  const sparse = gridNotes({
    bpm: 60,
    div: 1,
    dur: 0.4,
    seconds: 60,
    pitches: [60],
  });
  const { events, rep } = presses(sparse, "NORMAL");
  assert(
    events.length >= 55 && rep <= 3.0,
    `sparse NORMAL presses=${events.length} rep=${rep.toFixed(2)}`,
  );
});

// Gap control: 10s of silence must not produce a catch-up burst.
Deno.test("presses gap: NORMAL spacing floor holds after silence", () => {
  const gapNotes = gridNotes({
    bpm: 160,
    div: 2,
    dur: 0.17,
    seconds: 100,
    offset: 1.5,
    gap: [41.5, 51.5],
  });
  const { events, rep } = presses(gapNotes, "NORMAL");
  assert(rep <= 4.0, `gap NORMAL rep=${rep.toFixed(2)} above band`);
  assertSpacingFloor("gap NORMAL", events, 0.3);
});

// laneNotes layer (rhythm-game.js thinNotes): same band-skip fix as
// Tip Tap Notes. Old code: NORMAL rep=5.50 on this grid.
Deno.test("laneNotes grid160-8th: NORMAL in band", () => {
  const notes = [];
  const step = 60 / 160 / 2;
  for (let t = 1.5; t < 101.5; t += step) {
    [60, 64].forEach((p, k) => {
      notes.push({
        noteNumber: p,
        startTime: t,
        endTime: t + 0.17,
        channel: k,
        velocity: 100,
        programNumber: 0,
      });
    });
  }
  notes.sort((a, b) => a.startTime - b.startTime);
  const result = thinNotes(notes, 4, DIFFICULTIES.NORMAL);
  const rep = measureNps(result.map((r) => r.startTime));
  assert(
    rep >= 3.0 && rep <= 4.0,
    `laneNotes NORMAL rep=${
      rep.toFixed(2)
    } not in [3, 4] (chart=${result.length})`,
  );
  assert(
    result.length >= 320 && result.length <= 370,
    `laneNotes NORMAL chart=${result.length} not in [320, 370]`,
  );
});
