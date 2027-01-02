/**
 * melody-chart.js — Spectral Cross の譜面生成（主旋律抽出とプレス生成）。
 *
 * index.js から移した純粋関数群。buildPrimaryMelody が rawNotes から
 * プレス列（方向イベント）を生成する。Deno テストから直接 import できる。
 */

import { DIFFICULTIES } from "./rhythm-game.js";

/**
 * windowSec 秒のスライド窓（1秒刻み）でノート数を数え、その percentile
 * 分位点を代表 NPS として返す（rhythm-game.js の measureNps と同じ定義。
 * duration は旋律のスパンなので、窓は最初のノート時刻を起点に取る）。
 */
function measureNps(times, duration, windowSec = 4, percentile = 0.7) {
  if (times.length === 0 || duration <= 0) return 0;
  if (duration <= windowSec) return times.length / duration;

  const hopSec = 1;
  const counts = [];
  let left = 0, right = 0;
  const t0 = times[0];
  for (let t = t0; t + windowSec <= t0 + duration; t += hopSec) {
    while (left < times.length && times[left] < t) left++;
    if (right < left) right = left;
    while (right < times.length && times[right] < t + windowSec) right++;
    counts.push(right - left);
  }
  if (counts.length === 0) return times.length / duration;

  counts.sort((a, b) => a - b);
  const idx = Math.min(
    counts.length - 1,
    Math.floor(counts.length * percentile),
  );
  return counts[idx] / windowSec;
}

function collapseOnsets(notes, preferNonDrum = false) {
  const sorted = notes.slice().sort((a, b) => a.startTime - b.startTime);
  const groups = [];
  for (const note of sorted) {
    const group = groups[groups.length - 1];
    if (!group || note.startTime - group[0].startTime > 0.075) {
      groups.push([note]);
    } else {
      group.push(note);
    }
  }
  return groups.map((group) =>
    group.reduce((best, note) => {
      if (preferNonDrum && (note.channel !== 9) !== (best.channel !== 9)) {
        return note.channel !== 9 ? note : best;
      }
      return note.noteNumber > best.noteNumber ? note : best;
    })
  );
}

// Merged [start, end] stretches during which at least one note is sounding.
function soundingIntervals(notes) {
  const intervals = notes
    .map((
      n,
    ) => [n.startTime, Math.max(n.endTime ?? n.startTime, n.startTime + 0.05)])
    .sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of intervals) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

// Fill every stretch longer than maxGap without a turn: before the first
// primary note, between primary notes, and after the last one, for as long
// as music is sounding. Lead-range candidates are preferred; any other
// sounding part (low parts, drums) bridges what they cannot. If a held
// sound still leaves a stretch with no onset to use, a turn is placed on
// the held pitch so the route never goes quiet while music plays.
function fillMelodyGaps(
  primary,
  candidates,
  fallbackCandidates = candidates,
  sounding = [],
  maxGap = 0.95,
  minSpacing = 0.5,
) {
  const main = primary.slice().sort((a, b) => a.startTime - b.startTime);
  if (!main.length) return main;
  const poolA = candidates.slice().sort((a, b) => a.startTime - b.startTime);
  const poolB = fallbackCandidates.slice().sort((a, b) =>
    a.startTime - b.startTime
  );
  const spanStart = sounding.length ? sounding[0][0] : main[0].startTime;
  const spanEnd = sounding.length
    ? sounding[sounding.length - 1][1]
    : main[main.length - 1].startTime;
  const isMainTime = (t) =>
    main.some((mainNote) => Math.abs(mainNote.startTime - t) < 0.09);
  const pickFrom = (pool, earliest, latest, target) => {
    let best = null, bestDistance = Infinity;
    for (const note of pool) {
      if (note.startTime < earliest || note.startTime > latest) continue;
      if (isMainTime(note.startTime)) continue;
      const distance = Math.abs(note.startTime - target);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = note;
      }
    }
    return best ? { note: best, distance: bestDistance } : null;
  };
  const pickCandidate = (earliest, latest, target) => {
    const a = pickFrom(poolA, earliest, latest, target);
    const b = pickFrom(poolB, earliest, latest, target);
    if (a && b) {
      return b.distance < a.distance - 0.15
        ? { ...b.note, fill: true }
        : a.note;
    }
    if (a) return a.note;
    if (b) return { ...b.note, fill: true };
    return null;
  };
  const filled = [];
  const fillBetween = (prevTime, nextTime) => {
    let prev = prevTime;
    while (nextTime - prev > maxGap) {
      const earliest = prev + minSpacing;
      const latest = nextTime - minSpacing;
      if (earliest > latest) break;
      const target = prev + Math.max(minSpacing, maxGap * 0.72);
      const candidate = pickCandidate(earliest, latest, target);
      if (!candidate) break;
      filled.push(candidate);
      prev = candidate.startTime;
    }
  };
  fillBetween(spanStart - minSpacing, main[0].startTime);
  filled.push(main[0]);
  for (let i = 1; i < main.length; i++) {
    fillBetween(filled[filled.length - 1].startTime, main[i].startTime);
    filled.push(main[i]);
  }
  fillBetween(filled[filled.length - 1].startTime, spanEnd + minSpacing);
  filled.sort((a, b) => a.startTime - b.startTime);

  // Held sounds have no onsets to borrow; place turns on the held pitch.
  const pitchAt = (t) => {
    let best = null;
    for (const note of poolB) {
      const end = Math.max(
        note.endTime ?? note.startTime,
        note.startTime + 0.05,
      );
      if (note.startTime > t || t >= end) continue;
      if (!best) best = note;
      else if (best.channel === 9 && note.channel !== 9) best = note;
      else if (
        (note.channel !== 9) === (best.channel !== 9) &&
        note.noteNumber > best.noteNumber
      ) best = note;
    }
    return best;
  };
  const result = [];
  let index = 0;
  const addHeldTurns = (cursor, until) => {
    while (until - cursor > maxGap) {
      const t = cursor + Math.max(minSpacing, maxGap * 0.72);
      const source = pitchAt(t);
      if (!source) break;
      result.push({ ...source, startTime: t, fill: true });
      cursor = t;
    }
    return cursor;
  };
  for (const [start, end] of sounding) {
    let cursor = start - minSpacing;
    while (index < filled.length && filled[index].startTime < start) {
      result.push(filled[index]);
      index++;
    }
    while (index < filled.length && filled[index].startTime <= end) {
      cursor = addHeldTurns(cursor, filled[index].startTime);
      result.push(filled[index]);
      cursor = filled[index].startTime;
      index++;
    }
    addHeldTurns(cursor, end);
  }
  while (index < filled.length) result.push(filled[index++]);
  return result.sort((a, b) => a.startTime - b.startTime);
}

export function buildPrimaryMelody(notes, sourceMode, difficulty) {
  let melody;
  if (sourceMode === "midi") {
    const channels = new Map();
    for (const note of notes) {
      if (note.channel === 9 || note.noteNumber < 42 || note.noteNumber > 96) {
        continue;
      }
      const list = channels.get(note.channel) ?? [];
      list.push(note);
      channels.set(note.channel, list);
    }
    let winner = [], winnerScore = -Infinity;
    for (const channelNotes of channels.values()) {
      const line = collapseOnsets(channelNotes);
      if (line.length < 4) continue;
      const avg = line.reduce((sum, n) => sum + n.noteNumber, 0) / line.length;
      const inLeadRange = line.filter((n) =>
        n.noteNumber >= 55 && n.noteNumber <= 88
      ).length / line.length;
      const pitches = line.map((n) => n.noteNumber);
      const range = Math.max(...pitches) - Math.min(...pitches);
      const program = channelNotes[0]?.programNumber ?? 0;
      const leadBonus = program >= 80 && program <= 87
        ? 2.5
        : program >= 72 && program <= 79
        ? 1.5
        : program >= 64 && program <= 71
        ? 0.8
        : program <= 7
        ? 0.5
        : 0;
      // Count melodic content, not raw onsets: a channel repeating
      // one pitch (a bass ostinato) must not outscore the melody
      // just by playing more notes. Pitch changes count fully,
      // same-pitch repeats count at 0.15.
      let pitchChanges = 0;
      for (let i = 1; i < line.length; i++) {
        if (line[i].noteNumber !== line[i - 1].noteNumber) pitchChanges++;
      }
      const melodicLength = pitchChanges + (line.length - pitchChanges) * 0.15;
      const score = melodicLength * (0.75 + inLeadRange * 0.65) + range * 0.12 +
        avg * 0.02 + leadBonus;
      if (score > winnerScore) {
        winner = line;
        winnerScore = score;
      }
    }
    const allParts = collapseOnsets(
      notes.filter((n) =>
        n.channel !== 9 && n.noteNumber >= 42 && n.noteNumber <= 96
      ),
    );
    // Any sounding part (low parts and drums included) may bridge a gap the
    // lead parts cannot, so a turn appears whenever music is playing.
    const anyParts = collapseOnsets(notes, true);
    const sounding = soundingIntervals(notes);
    if (winner.length) {
      melody = fillMelodyGaps(winner, allParts, anyParts, sounding);
    } else if (allParts.length) {
      melody = fillMelodyGaps(allParts, allParts, anyParts, sounding);
    } else {
      // No lead-range notes at all (a bass-and-drums backing track):
      // build the chart from every sounding onset instead of
      // producing an empty chart. Notes are marked fill so the
      // press thinning keeps their low pitches.
      const anyFill = anyParts.map((note) => ({ ...note, fill: true }));
      melody = fillMelodyGaps(anyFill, anyFill, anyParts, sounding);
    }
  } else {
    const detectedOnsets = collapseOnsets(notes);
    // Audio charts can have large gaps when the onset detector misses quieter
    // notes. Reuse only onsets produced by audio analysis to bridge those gaps.
    melody = fillMelodyGaps(
      detectedOnsets,
      notes,
      notes,
      soundingIntervals(notes),
      0.72,
      0.32,
    );
  }

  const minGapBase =
    ({ EASY: 0.6, BASIC: 0.5, NORMAL: 0.4, HARD: 0.3, EXPERT: 0.2 })[
      difficulty
    ] ?? 0.4;
  // Press spacing floor: pitch-change presses closer than this are
  // thinned out, because at 0.2s spacing every turn draws a tiny leg
  // and the route zigzags in place until its lines overlap. The floor
  // is the spacing the fixed table used (0.75 * minGap, at least
  // 0.18s), so the search below never makes presses tighter than the
  // readability spacing chosen for the route.
  const floorGap = Math.max(0.18, minGapBase * 0.75);

  // Thin the melody into presses at a given repeatGap. Very short
  // notes become presses instead of being dropped: a note closer
  // than minGap is still kept when it is at least repeatGap away.
  // A same-pitch note becomes a same-direction repeat press, but only
  // while the pitch has stayed put: if a different pitch was skipped
  // in between (a fast tremolo alternating two pitches), the repeat
  // would hide that pitch change, so the next kept note waits until a
  // changed pitch can be shown.
  const thinPresses = (repeatGap) => {
    const minGap = repeatGap / 0.75;
    const generated = [];
    let direction = 0;
    let lastKept = null;
    let sawDifferentPitch = false;
    for (const note of melody) {
      if (!note.fill && (note.noteNumber < 42 || note.noteNumber > 96)) {
        continue;
      }
      if (!lastKept) {
        direction = note.noteNumber % 4;
        generated.push({
          startTime: note.startTime,
          noteNumber: note.noteNumber,
          direction,
          repeat: false,
        });
        lastKept = note;
        continue;
      }
      const gap = note.startTime - lastKept.startTime;
      if (gap <= 0) continue;
      const pitchChanged = note.noteNumber !== lastKept.noteNumber;
      const keep = gap >= minGap ||
        (gap >= repeatGap && pitchChanged) ||
        (gap >= repeatGap && !sawDifferentPitch);
      if (!keep) {
        if (pitchChanged) sawDifferentPitch = true;
        continue;
      }
      // Same pitch: press the same direction again. Changed pitch: turn
      // with the contour (a step sideways, a leap up or down), so a pitch
      // change always answers with a direction change.
      let repeat = false;
      if (pitchChanged) {
        const change = note.noteNumber - lastKept.noteNumber;
        direction = change >= 2 ? 0 : change <= -2 ? 2 : change > 0 ? 1 : 3;
      } else {
        repeat = true;
      }
      generated.push({
        startTime: note.startTime,
        noteNumber: note.noteNumber,
        direction,
        repeat,
      });
      lastKept = note;
      sawDifferentPitch = false;
    }
    return generated;
  };

  // Choose the press spacing by searching repeatGap so the measured
  // press density lands in the difficulty's targetNps band. The
  // fixed table let EASY exceed its band on dense melodies (0.45s
  // spacing sustains ~2.25nps against a 1.0-1.5 band), while harder
  // difficulties stay below band because the melody line itself is
  // sparse and the readability floor caps density (NORMAL at most
  // ~3.5nps, EXPERT ~5.75nps). The search keeps the spacing whose
  // density is closest to mid-band (sparser on ties) and always
  // considers the floor itself, so charts that cannot reach the band
  // keep today's densest readable spacing.
  const [targetMin, targetMax] = DIFFICULTIES[difficulty]?.targetNps ??
    [3.0, 4.0];
  const targetMid = (targetMin + targetMax) / 2;
  const melodySpan = melody.length
    ? melody[melody.length - 1].startTime - melody[0].startTime
    : 0;
  if (melodySpan <= 0) return avoidRouteRetracing(thinPresses(floorGap));

  const pressNps = (repeatGap) => {
    const events = thinPresses(repeatGap);
    return {
      events,
      nps: measureNps(events.map((e) => e.startTime), melodySpan),
    };
  };
  let best = pressNps(floorGap);
  let lo = floorGap, hi = 1.5;
  for (let iter = 0; iter < 24; iter++) {
    const repeatGap = (lo + hi) / 2;
    const { events, nps } = pressNps(repeatGap);
    if (
      Math.abs(nps - targetMid) < Math.abs(best.nps - targetMid) ||
      (Math.abs(nps - targetMid) === Math.abs(best.nps - targetMid) &&
        nps < best.nps)
    ) {
      best = { events, nps };
    }
    if (nps > targetMid) {
      lo = repeatGap; // too dense -> space presses out
    } else if (nps < targetMid) {
      hi = repeatGap; // too sparse -> tighten toward the floor
    } else {
      break;
    }
  }
  return avoidRouteRetracing(best.events);
}

// Keep the four-way melody route moving into new space. A pitch contour may
// ask for an immediate reversal or close a tiny loop; redirect only those
// turns so the drawn trail stays readable and the shown input still matches
// it. Straight repeats (same generated direction as the previous event) are
// never redirected: pressing the same way again is the point of a repeat.
function avoidRouteRetracing(events) {
  const vectors = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const route = [];
  const visited = [{ x: 0, y: 0 }];
  let x = 0, y = 0, heading = 0, previousTime = 0;
  // Deterministic randomness, seeded from the chart itself so the
  // same song always produces the same route: most turns follow the
  // pitch contour, but a minority detour to the other side so the
  // route neither staircases in one direction nor circles in place.
  let seed = 2166136261;
  for (const e of events) {
    seed ^= Math.round(e.startTime * 1000) + e.noteNumber * 131;
    seed = Math.imul(seed, 16777619);
  }
  let rngState = seed >>> 0;
  const rng = () => {
    rngState = (rngState + 0x6D2B79F5) >>> 0;
    let t = rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const detourChance = 0.25;
  // Same-pitch repeats keep direction, but a run longer than this
  // many presses turns once so one key is never mashed endlessly.
  const REPEAT_RUN_CAP = 12;
  let repeatRun = 0;
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const travel = Math.max(0, event.startTime - previousTime);
    x += vectors[heading][0] * travel;
    y += vectors[heading][1] * travel;
    // The leg this press draws runs until the next press, so its
    // length is the actual gap (a floor would invent overlaps on
    // fast notes).
    const nextGap = Math.max(
      0.05,
      (events[i + 1]?.startTime ?? event.startTime + 0.6) - event.startTime,
    );
    const reverse = (heading + 2) % 4;
    const nearestAfter = (direction) => {
      const nextX = x + vectors[direction][0] * nextGap;
      const nextY = y + vectors[direction][1] * nextGap;
      let nearest = Infinity;
      for (const point of visited.slice(-10)) {
        nearest = Math.min(
          nearest,
          Math.hypot(nextX - point.x, nextY - point.y),
        );
      }
      return nearest;
    };
    // A turn is safe enough when its endpoint stays clear of recent
    // turn points, or when only the endpoint touches one (the route
    // crosses its trail at a point but the leg itself is new ground).
    const safeEnough = (direction, midThreshold = 0.2) => {
      if (nearestAfter(direction) >= 0.25) return true;
      const midX = x + vectors[direction][0] * nextGap * 0.5;
      const midY = y + vectors[direction][1] * nextGap * 0.5;
      let nearest = Infinity;
      for (const point of visited.slice(-10)) {
        nearest = Math.min(nearest, Math.hypot(midX - point.x, midY - point.y));
      }
      return nearest >= midThreshold;
    };
    // A leg drawn along an earlier leg is unreadable, while
    // crossing the trail at a point is fine: refuse collinear
    // overlaps with recent segments when the other side is free.
    const legOverlap = (direction) => {
      const [vx, vy] = vectors[direction];
      const points = [...visited.slice(-48), { x, y }];
      let worst = 0;
      for (let k = 0; k + 1 < points.length; k++) {
        const ax = points[k].x, ay = points[k].y;
        const bx = points[k + 1].x, by = points[k + 1].y;
        const sx = bx - ax, sy = by - ay;
        if (Math.abs(sx * vy - sy * vx) > 0.01) continue;
        const perp = Math.abs((ax - x) * vy - (ay - y) * vx);
        if (perp > 0.08) continue;
        const t0 = (ax - x) * vx + (ay - y) * vy;
        const t1 = (bx - x) * vx + (by - y) * vy;
        const overlap = Math.min(Math.max(t0, t1), nextGap) -
          Math.max(Math.min(t0, t1), 0);
        worst = Math.max(worst, overlap);
      }
      return worst;
    };
    const legHugsTrail = (direction) => legOverlap(direction) > 0.05;
    // Pick a perpendicular turn: the contour's preferred side, with
    // an occasional detour to the other side. A choice that would
    // extend a two-direction alternation (A, B, A, B) is swapped.
    const pickTurn = (preferred) => {
      const other = (preferred + 2) % 4;
      // Detour more often when recent presses have settled onto two
      // directions, so variety returns without constant randomness.
      const recentDirs = route.filter((r) => !r.repeat).slice(-8).map((r) =>
        r.direction
      );
      const twoDirSettled = recentDirs.length >= 6 &&
        new Set(recentDirs.slice(-6)).size <= 2;
      const period4 = recentDirs.length >= 8 &&
        recentDirs[7] === recentDirs[3] && recentDirs[6] === recentDirs[2] &&
        recentDirs[5] === recentDirs[1] && recentDirs[4] === recentDirs[0];
      // Force a break when settled: for a period-4 cycle the break
      // is the candidate that is not next in the cycle; for a
      // two-direction settle it is the non-preferred side.
      const forced = period4
        ? [preferred, other].find((d) => d !== recentDirs[4])
        : twoDirSettled
        ? other
        : null;
      // Forced breaks still need real clearance from the trail.
      let choice = forced !== null && safeEnough(forced, 0.08)
        ? forced
        : rng() < detourChance
        ? other
        : preferred;
      // Prefer the clearer side when the chosen leg would run along
      // the drawn trail and the other side is clearly freer. Judged
      // by the leg midpoint: an endpoint touching a turn point is a
      // readable crossing, a leg hugging the trail is not.
      const midpointDist = (direction) => {
        const midX = x + vectors[direction][0] * nextGap * 0.5;
        const midY = y + vectors[direction][1] * nextGap * 0.5;
        let nearest = Infinity;
        for (const point of visited.slice(-10)) {
          nearest = Math.min(
            nearest,
            Math.hypot(midX - point.x, midY - point.y),
          );
        }
        return nearest;
      };
      const alt = choice === preferred ? other : preferred;
      if (
        midpointDist(choice) < nextGap * 0.35 &&
        midpointDist(alt) > midpointDist(choice) + nextGap * 0.4
      ) {
        choice = alt;
      }
      if (legOverlap(choice) > legOverlap(alt) && legHugsTrail(choice)) {
        choice = alt;
      }
      const shown = route.map((r) => r.direction);
      const n = shown.length;
      const continuesPair = (d) =>
        n >= 3 && d === shown[n - 2] &&
        shown[n - 1] !== d && shown[n - 3] === shown[n - 1];
      // Break the alternation whenever the other side's leg does
      // not run along the trail; an endpoint touching a recent
      // turn point is a readable crossing, so endpoint clearance
      // alone must not keep the pair going.
      const pairAlt = other === choice ? preferred : other;
      if (continuesPair(choice) && !legHugsTrail(pairAlt)) {
        choice = pairAlt;
      } else if (continuesPair(choice) && !legHugsTrail(heading)) {
        // Both turns either continue the pair or hug the trail:
        // going straight breaks the pair and extends the route
        // outward, which reads better than zigzagging in place.
        choice = heading;
      }
      if (!safeEnough(choice, 0.08)) {
        const fallback = choice === preferred ? other : preferred;
        if (safeEnough(fallback, 0.08)) choice = fallback;
      }
      return choice;
    };
    let best;
    if (event.repeat && route.length && repeatRun < REPEAT_RUN_CAP) {
      // A repeat press keeps the direction the player just pressed, even if
      // that press was itself redirected sideways.
      best = heading;
      repeatRun++;
    } else if (event.repeat && route.length) {
      // A same-pitch run that never ends (an ostinato the lead
      // selection could not avoid, or a long held fill) would mash
      // one key forever: turn once, then repeats continue the new
      // direction.
      best = pickTurn((heading + 1) % 4);
      repeatRun = 0;
    } else {
      // A changed pitch always turns: the next press is the left or
      // the right of the current heading, never straight on and
      // never back. The contour picks the side; a contour pointing
      // straight or back maps to its clockwise side, so a climb
      // turns up and a descent turns down.
      const preferred = event.direction === heading ||
          event.direction === reverse
        ? event.direction ^ 1
        : event.direction;
      best = pickTurn(preferred);
    }
    if (!event.repeat && legHugsTrail(best)) {
      // Whatever the contour asked for, a leg drawn along an
      // earlier leg is unreadable: take the side that overlaps
      // the trail least.
      const sides = [(heading + 1) % 4, (heading + 3) % 4];
      best = legOverlap(sides[0]) <= legOverlap(sides[1]) ? sides[0] : sides[1];
    }
    if (!event.repeat) repeatRun = 0;
    route.push({ ...event, direction: best });
    visited.push({ x, y });
    heading = best;
    previousTime = event.startTime;
  }
  return route;
}
