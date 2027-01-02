// Lead-melody fallback test for Spectral Cross (Deno).
// Run from the repository root: deno test tests/melody-fallback_test.js
import { buildPrimaryMelody } from "../src/melody-chart.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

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

// Bass-and-drums backing track (like karugamo Ks/KbgmB01-ba_dr.mid):
// no non-drum notes in the lead pitch range 42-96, so lead selection
// finds no winner and no allParts. The chart must fall back to every
// sounding onset instead of coming out empty.
Deno.test("bass+drums only: chart is not empty", () => {
  const notes = [];
  const step16 = 60 / 200 / 4; // BPM 200 sixteenth notes
  for (let i = 0; i < Math.floor(60 / step16); i++) {
    const t = 1.0 + i * step16;
    notes.push({
      noteNumber: [36, 42, 38, 42][i % 4],
      startTime: t,
      endTime: t + 0.05,
      channel: 9,
      programNumber: 0,
    });
    if (i % 2 === 0) {
      notes.push({
        noteNumber: (i / 2) % 4 === 0 ? 33 : 36,
        startTime: t,
        endTime: t + 0.14,
        channel: 0,
        programNumber: 32,
      });
    }
  }
  notes.sort((a, b) => a.startTime - b.startTime);
  const events = buildPrimaryMelody(notes, "midi", "NORMAL");
  const rep = measureNps(events.map((e) => e.startTime));
  assert(
    events.length >= 120 && rep >= 2.0,
    `bass+drums NORMAL presses=${events.length} rep=${
      rep.toFixed(2)
    } (chart nearly empty)`,
  );
  let maxGap = 0;
  for (let i = 1; i < events.length; i++) {
    maxGap = Math.max(maxGap, events[i].startTime - events[i - 1].startTime);
  }
  assert(maxGap <= 1.0, `bass+drums NORMAL maxGap=${maxGap.toFixed(2)}s`);
});

// Regression control: a normal lead line still wins and the fallback
// path is not taken (dense eighth-note melody, EASY stays in band).
Deno.test("lead melody present: unchanged behaviour", () => {
  const notes = [];
  const step = 60 / 160 / 2;
  const pitches = [60, 64, 67, 72];
  let i = 0;
  for (let t = 1.5; t < 101.5; t += step, i++) {
    notes.push({
      noteNumber: pitches[i % pitches.length],
      startTime: t,
      endTime: t + 0.17,
      channel: 0,
      programNumber: 81,
    });
  }
  const events = buildPrimaryMelody(notes, "midi", "EASY");
  const rep = measureNps(events.map((e) => e.startTime));
  assert(
    rep >= 1.0 && rep <= 1.5,
    `lead grid160 EASY rep=${
      rep.toFixed(2)
    } not in [1, 1.5] (presses=${events.length})`,
  );
});
