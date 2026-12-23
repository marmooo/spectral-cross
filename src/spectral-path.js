const DIRECTIONS = ["UP", "RIGHT", "DOWN", "LEFT"];
const DIRECTION_ANGLE = [-Math.PI / 2, 0, Math.PI / 2, Math.PI];
const JUDGMENT_WINDOWS = { perfect: 0.040, great: 0.080, good: 0.150 };
// Flick input keeps the standard PERFECT/GREAT windows, but the
// release moment is tolerated symmetrically up to +-300ms
// (2 x the GOOD window) as GOOD: the direction is only known at
// release, so the gesture itself adds timing spread a key press
// does not have. The tolerance is both ways, not late-only.
export const FLICK_JUDGMENT_WINDOWS = {
  perfect: JUDGMENT_WINDOWS.perfect,
  great: JUDGMENT_WINDOWS.great,
  good: JUDGMENT_WINDOWS.good * 2,
};
// Score calculation aligned with tip-tap-notes (rhythm-game.js #applyJudgment):
// the maximum score is 1,000,000 regardless of chart length, split evenly
// across all events and weighted by judgment. Rounding is applied to the
// running total on every judgment, exactly as in tip-tap-notes.
const MAX_SCORE = 1_000_000;
const JUDGMENT_RATIO = { perfect: 1.00, great: 0.80, good: 0.50, miss: 0 };
// Waypoints store their actual (slightly varied) heading in radians.
const VECTOR = new Proxy([], {
  get: (_target, angle) => [Math.cos(Number(angle)), Math.sin(Number(angle))],
});
function routeJitter(event, index) {
  // Stable per chart, so the route stays readable and does not twitch on replay.
  let seed =
    (Math.imul(Math.floor(event.startTime * 1000) ^ (index + 1), 2654435761) >>>
      0) || 1;
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return ((seed / 4294967296) * 2 - 1) * (15 * Math.PI / 180);
}

// Flick input: the direction from touch-down to release, by dominant
// axis. Returns -1 when the movement is too short to be a flick
// (a plain tap is not an input).
export const FLICK_MIN_DISTANCE = 24; // CSS px
export function flickDirection(dx, dy, minDistance = FLICK_MIN_DISTANCE) {
  if (Math.hypot(dx, dy) < minDistance) return -1;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 1 : 3;
  return dy > 0 ? 2 : 0;
}

export class SpectralPath {
  #canvas;
  #ctx;
  #events = [];
  #waypoints = [];
  #index = 0;
  #pendingTurn = null;
  #flickPending = 0;
  #flickTargets = [];
  #time = 0;
  #difficulty = "NORMAL";
  #checkpoint = 0;
  #checkpointSnapshot = null;
  #score = 0;
  #combo = 0;
  #maxCombo = 0;
  #perfect = 0;
  #great = 0;
  #good = 0;
  #misses = 0;
  #mistakes = [];
  #gradeByEvent = [];
  #feedback = null;
  #interval = 10;
  #pathSpeed = 1;
  #perfectPathColor = "#4dabf7";
  #greatPathColor = "#51cf66";
  #goodPathColor = "#ffd43b";
  #missPathColor = "#ff536b";

  constructor(canvas) {
    this.#canvas = canvas;
    this.#ctx = canvas.getContext("2d");
  }

  setEvents(events) {
    this.#events = events.slice().sort((a, b) => a.startTime - b.startTime);
    this.#gradeByEvent = new Array(this.#events.length).fill(null);
    // Give the opening segment its own explicit heading so positionAt() does
    // not borrow the first turn's direction for the line before that marker.
    this.#waypoints = [{
      time: -0.001,
      x: 0,
      y: 0,
      heading: -Math.PI / 2,
      direction: 0,
    }];
    let x = 0, y = 0, heading = -Math.PI / 2, previousTime = 0;
    for (let i = 0; i < this.#events.length; i++) {
      const event = this.#events[i];
      const t = Math.max(previousTime, event.startTime);
      const distance = (t - previousTime) * 3.3;
      x += Math.cos(heading) * distance;
      y += Math.sin(heading) * distance;
      heading = DIRECTION_ANGLE[event.direction] + routeJitter(event, i);
      this.#waypoints.push({
        time: t,
        x,
        y,
        heading,
        direction: event.direction,
      });
      previousTime = t;
    }
    this.resetAt(0, true);
  }

  setCheckpointInterval(seconds) {
    this.#interval = Math.max(5, Number(seconds) || 10);
  }

  setVisualOptions(options = {}) {
    this.#pathSpeed = Math.min(
      5,
      Math.max(0.5, Number(options.pathSpeed) || 1),
    );
    if (/^#[0-9a-f]{6}$/i.test(options.perfectPathColor ?? "")) {
      this.#perfectPathColor = options.perfectPathColor;
    }
    if (/^#[0-9a-f]{6}$/i.test(options.greatPathColor ?? "")) {
      this.#greatPathColor = options.greatPathColor;
    }
    if (/^#[0-9a-f]{6}$/i.test(options.goodPathColor ?? "")) {
      this.#goodPathColor = options.goodPathColor;
    }
    if (/^#[0-9a-f]{6}$/i.test(options.missPathColor ?? "")) {
      this.#missPathColor = options.missPathColor;
    }
  }

  get checkpointTime() {
    return this.#checkpoint;
  }
  get score() {
    return this.#score;
  }
  get combo() {
    return this.#combo;
  }
  get maxCombo() {
    return this.#maxCombo;
  }
  get perfect() {
    return this.#perfect;
  }
  get great() {
    return this.#great;
  }
  get good() {
    return this.#good;
  }
  get misses() {
    return this.#misses;
  }
  get lastErrorMs() {
    return this.#feedback?.errorMs ?? null;
  }
  get mistakes() {
    return this.#mistakes;
  }
  get total() {
    return this.#events.length;
  }
  get accuracy() {
    const judged = this.#perfect + this.#great + this.#good + this.#misses;
    return judged
      ? (this.#perfect * 100 + this.#great * 80 + this.#good * 50) / judged
      : 0;
  }

  resetAt(time = 0, fresh = false) {
    let lo = 0, hi = this.#events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.#events[mid].startTime < time) lo = mid + 1;
      else hi = mid;
    }
    this.#index = lo;
    this.#pendingTurn = null;
    this.#feedback = null;
    this.#time = time;
    this.#combo = 0;
    if (fresh || time === 0) {
      this.#checkpoint = 0;
      this.#score =
        this.#maxCombo =
        this.#perfect =
        this.#great =
        this.#good =
        this.#misses =
          0;
      this.#mistakes = [];
      this.#gradeByEvent = new Array(this.#events.length).fill(null);
      this.#checkpointSnapshot = this.#snapshot();
    } else if (this.#checkpointSnapshot) {
      this.#restoreSnapshot(this.#checkpointSnapshot);
    }
  }

  resetScore() {
    this.#score = 0;
    this.#combo = 0;
    this.#maxCombo = 0;
    this.#perfect = 0;
    this.#great = 0;
    this.#good = 0;
    this.#misses = 0;
    this.#mistakes = [];
    this.#gradeByEvent.fill(null);
    this.#pendingTurn = null;
    this.#feedback = null;
    this.#checkpointSnapshot = this.#snapshot();
  }

  // Difficulty affects which primary-melody events become route turns (built in index.js).
  // This route keeps fixed judgment windows; the value is retained for the result summary.
  update(time, difficulty = "NORMAL") {
    this.#time = time;
    this.#difficulty = difficulty;
    if (time >= this.#checkpoint + this.#interval) {
      this.#checkpoint = Math.floor(time / this.#interval) * this.#interval;
      this.#checkpointSnapshot = this.#snapshot();
    }
    let event = this.#events[this.#index];
    // While a flick is in progress the event stays hittable until
    // the wider flick window closes; otherwise misses land at the
    // keyboard window as before.
    const missDeadline = this.#flickPending > 0
      ? FLICK_JUDGMENT_WINDOWS.good
      : JUDGMENT_WINDOWS.good;
    while (event && time > event.startTime + missDeadline) {
      if (this.#pendingTurn === null) {
        this.#feedback = {
          time,
          success: false,
          startTime: event.startTime,
          endTime: this.#events[this.#index + 1]?.startTime ??
            event.startTime + 0.6,
          grade: "miss",
        };
        this.#recordMistake(event, null);
      }
      this.#index++;
      this.#pendingTurn = null;
      event = this.#events[this.#index];
    }
    if (event && this.#pendingTurn !== null && time >= event.startTime) {
      this.#index++;
      this.#pendingTurn = null;
    }
  }

  flickStarted(time = this.#time) {
    this.#flickPending++;
    // Remember which bend this flick is aimed at, so a release that
    // comes after that bend's tolerance closes is discarded instead
    // of being judged against the next bend.
    this.#flickTargets.push(this.#events[this.#index]?.startTime ?? null);
  }

  flickEnded() {
    this.#flickPending = Math.max(0, this.#flickPending - 1);
  }

  flickCancelled() {
    this.flickEnded();
    this.#flickTargets.shift();
  }

  // The flick ended without an input (tap / too short): drop its
  // recorded target so the next flick is not judged against it.
  flickDropped() {
    this.#flickTargets.shift();
  }

  chooseFlick(direction, time, difficulty = this.#difficulty) {
    const target = this.#flickTargets.shift() ?? null;
    if (target !== null && time > target + FLICK_JUDGMENT_WINDOWS.good) {
      return false; // aimed at an earlier bend, released too late: discard
    }
    return this.choose(direction, time, difficulty, FLICK_JUDGMENT_WINDOWS);
  }

  choose(
    direction,
    time = this.#time,
    difficulty = this.#difficulty,
    windows = JUDGMENT_WINDOWS,
  ) {
    this.#time = time;
    if (this.#pendingTurn !== null) return false;
    const event = this.#events[this.#index];
    if (!event) return false;
    const error = time - event.startTime;
    if (error < -windows.good) return false;
    if (error > windows.good) {
      this.#feedback = {
        time,
        success: false,
        startTime: event.startTime,
        endTime: this.#events[this.#index + 1]?.startTime ??
          event.startTime + 0.6,
        grade: "miss",
      };
      this.#recordMistake(event, direction);
      this.#index++;
      return false;
    }
    const wrong = direction !== event.direction;
    const absoluteError = Math.abs(error);
    const grade = wrong
      ? "miss"
      : absoluteError <= windows.perfect
      ? "perfect"
      : absoluteError <= windows.great
      ? "great"
      : "good";
    this.#feedback = {
      time,
      success: grade !== "miss",
      grade,
      errorMs: Math.round(error * 1000),
      startTime: event.startTime,
      endTime: this.#events[this.#index + 1]?.startTime ??
        event.startTime + 0.6,
    };
    if (grade === "miss") {
      this.#recordMistake(event, direction);
    } else {
      this.#gradeByEvent[this.#index] = grade;
      const basePerEvent = this.#events.length > 0
        ? MAX_SCORE / this.#events.length
        : 0;
      this.#score = Math.round(
        this.#score + basePerEvent * JUDGMENT_RATIO[grade],
      );
      if (grade === "perfect") this.#perfect++;
      else if (grade === "great") this.#great++;
      else this.#good++;
      this.#combo++;
      this.#maxCombo = Math.max(this.#maxCombo, this.#combo);
    }
    if (error < 0) this.#pendingTurn = { direction, wrong };
    else {
      this.#index++;
    }
    return true;
  }

  // `difficulty` is passed through for API symmetry, but does not change route rendering.
  render(time, difficulty = "NORMAL") {
    const c = this.#ctx, w = this.#canvas.width, h = this.#canvas.height;
    if (!w || !h) return;
    this.#time = time;
    const dpr =
      Math.min(w / this.#canvas.clientWidth, h / this.#canvas.clientHeight) ||
      1;
    const cx = w * 0.5, playerY = h * 0.60;

    c.fillStyle = "#080d20";
    c.fillRect(0, 0, w, h);
    const image = document.getElementById("backgroundImage");
    const video = document.getElementById("backgroundVideo");
    const media =
      image && !image.hidden && image.complete && image.naturalWidth > 0
        ? image
        : video && !video.hidden && video.readyState >= 2
        ? video
        : null;
    if (media) c.drawImage(media, 0, 0, w, h);
    const bg = c.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, "rgba(8,13,32,0.50)");
    bg.addColorStop(0.55, "rgba(17,27,57,0.60)");
    bg.addColorStop(1, "rgba(8,13,32,0.56)");
    c.fillStyle = bg;
    c.fillRect(0, 0, w, h);
    for (let i = 0; i < 36; i++) {
      const x = (i * 173 * dpr) % w, y = (i * 97 * dpr) % (h * 0.58);
      c.globalAlpha = 0.18 + (i % 4) * 0.11;
      c.fillStyle = i % 3 ? "#75dbff" : "#ed82ff";
      c.fillRect(x, y, 2 * dpr, 2 * dpr);
    }
    c.globalAlpha = 1;

    // The orb follows a continuous route. Draw a few seconds of the route on
    // both sides of it, with older trail segments fading into the background.
    const pastSeconds = 2.4, futureSeconds = 2.4;
    const screenSpeed = Math.min(240 * dpr, w * 0.30, h * 0.24) *
      this.#pathSpeed;
    const pxPerUnit = screenSpeed / 3.3;
    const playerPoint = this.#positionAt(time);
    const viewPoint = (point) => ({
      x: cx + (point.x - playerPoint.x) * pxPerUnit,
      y: playerY + (point.y - playerPoint.y) * pxPerUnit,
    });
    const endTime = time + futureSeconds;
    const historyStart = Math.min(0, time);
    const historyOrigin = viewPoint(this.#positionAt(historyStart));
    c.lineCap = c.lineJoin = "round";

    // Keep the entire path already travelled as a quiet, persistent trace.
    c.beginPath();
    c.moveTo(historyOrigin.x, historyOrigin.y);
    let historyIndex = this.#lowerBound(historyStart);
    for (
      ;
      historyIndex < this.#waypoints.length &&
      this.#waypoints[historyIndex].time < time;
      historyIndex++
    ) {
      const p = viewPoint(this.#waypoints[historyIndex]);
      c.lineTo(p.x, p.y);
    }
    const runnerPoint = viewPoint(playerPoint);
    c.lineTo(runnerPoint.x, runnerPoint.y);
    c.globalAlpha = 0.16;
    c.lineWidth = 3 * dpr;
    c.strokeStyle = "#61eaff";
    c.stroke();
    c.globalAlpha = 1;

    // Let the most recent part of the trail glow a little brighter before it
    // settles into the faint permanent trace above.
    const recentStart = Math.max(0, time - pastSeconds);
    let recentTime = recentStart;
    let recentPoint = this.#positionAt(recentStart);
    let recentIndex = this.#lowerBound(recentStart);
    for (
      ;
      recentIndex < this.#waypoints.length &&
      this.#waypoints[recentIndex].time < time;
      recentIndex++
    ) {
      const nextTime = this.#waypoints[recentIndex].time;
      const nextPoint = this.#waypoints[recentIndex];
      const age = time - (recentTime + nextTime) * 0.5;
      const a = viewPoint(recentPoint), b = viewPoint(nextPoint);
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.globalAlpha = 0.16 + 0.48 * Math.max(0, 1 - age / pastSeconds);
      c.lineWidth = 3.5 * dpr;
      c.strokeStyle = "#61eaff";
      c.shadowColor = "#61eaff";
      c.shadowBlur = 6 * dpr;
      c.stroke();
      c.shadowBlur = 0;
      recentTime = nextTime;
      recentPoint = nextPoint;
    }
    {
      const age = time - (recentTime + time) * 0.5;
      const a = viewPoint(recentPoint), b = runnerPoint;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.globalAlpha = 0.16 + 0.48 * Math.max(0, 1 - age / pastSeconds);
      c.lineWidth = 3.5 * dpr;
      c.strokeStyle = "#61eaff";
      c.shadowColor = "#61eaff";
      c.shadowBlur = 6 * dpr;
      c.stroke();
      c.shadowBlur = 0;
    }
    c.globalAlpha = 1;

    // Completed route sections keep the color of their timing judgment.
    let gradeIndex = Math.max(0, this.#lowerBound(recentStart) - 1);
    for (; gradeIndex < this.#events.length; gradeIndex++) {
      const event = this.#events[gradeIndex];
      if (event.startTime >= time) break;
      const grade = this.#gradeByEvent[gradeIndex];
      if (!grade) continue;
      const nextStart = this.#events[gradeIndex + 1]?.startTime ?? time;
      const from = Math.max(recentStart, event.startTime);
      const to = Math.min(time, nextStart);
      if (to <= from) continue;
      c.beginPath();
      const first = viewPoint(this.#positionAt(from));
      c.moveTo(first.x, first.y);
      const pointIndex = this.#lowerBound(from + 0.001);
      for (
        let j = pointIndex;
        j < this.#waypoints.length && this.#waypoints[j].time < to;
        j++
      ) {
        const point = viewPoint(this.#waypoints[j]);
        c.lineTo(point.x, point.y);
      }
      const last = viewPoint(this.#positionAt(to));
      c.lineTo(last.x, last.y);
      const color = this.#gradeColor(grade);
      c.globalAlpha = 0.88;
      c.lineWidth = 4 * dpr;
      c.strokeStyle = color;
      c.shadowColor = color;
      c.shadowBlur = 7 * dpr;
      c.stroke();
      c.shadowBlur = 0;
    }
    c.globalAlpha = 1;

    // Draw several seconds of the upcoming line at a steady speed.
    let futureTime = time;
    let futurePoint = playerPoint;
    let futureIndex = this.#lowerBound(time + 0.001);
    for (
      ;
      futureIndex < this.#waypoints.length &&
      this.#waypoints[futureIndex].time < endTime;
      futureIndex++
    ) {
      const nextTime = this.#waypoints[futureIndex].time;
      const nextPoint = this.#waypoints[futureIndex];
      const a = viewPoint(futurePoint), b = viewPoint(nextPoint);
      const alpha = 0.9 -
        0.42 * ((futureTime + nextTime) * 0.5 - time) / futureSeconds;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.globalAlpha = alpha;
      c.lineWidth = 3.5 * dpr;
      c.strokeStyle = "#61eaff";
      c.shadowColor = "#61eaff";
      c.shadowBlur = 7 * dpr;
      c.stroke();
      c.shadowBlur = 0;
      futureTime = nextTime;
      futurePoint = nextPoint;
    }
    {
      const a = viewPoint(futurePoint),
        b = viewPoint(this.#positionAt(endTime));
      const alpha = 0.9 -
        0.42 * ((futureTime + endTime) * 0.5 - time) / futureSeconds;
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.globalAlpha = alpha;
      c.lineWidth = 3.5 * dpr;
      c.strokeStyle = "#61eaff";
      c.shadowColor = "#61eaff";
      c.shadowBlur = 7 * dpr;
      c.stroke();
      c.shadowBlur = 0;
    }
    c.globalAlpha = 1;

    // A bead sits directly on every upcoming action point. The bend itself
    // communicates the turn direction, so no floating arrow/dialog is needed.
    c.textAlign = "center";
    c.textBaseline = "middle";
    for (let i = this.#index; i < this.#events.length; i++) {
      const event = this.#events[i];
      if (event.startTime > endTime) break;
      if (event.startTime < time - 0.05) continue;
      const point = viewPoint(this.#positionAt(event.startTime));
      if (
        point.x < -16 * dpr || point.x > w + 16 * dpr || point.y < -16 * dpr ||
        point.y > h + 16 * dpr
      ) continue;
      const lead = Math.max(0, event.startTime - time);
      const proximity = 1 - Math.min(lead / futureSeconds, 1);
      const radius = (4 + proximity * 2) * dpr;
      c.beginPath();
      c.arc(point.x, point.y, radius, 0, Math.PI * 2);
      c.fillStyle = "#e9ffff";
      c.globalAlpha = 0.65 + proximity * 0.35;
      c.fill();
      c.lineWidth = 1.5 * dpr;
      c.strokeStyle = "#61eaff";
      c.stroke();
      c.globalAlpha = 1;
    }

    // Briefly illuminate the actual route section affected by the last input.
    const feedbackAge = this.#feedback ? time - this.#feedback.time : Infinity;
    if (feedbackAge >= 0 && feedbackAge < 0.38) {
      const alpha = 1 - feedbackAge / 0.38;
      const color = this.#gradeColor(this.#feedback.grade);
      const start = this.#feedback.startTime;
      const end = Math.max(start + 0.02, this.#feedback.endTime);
      const first = viewPoint(this.#positionAt(start));
      c.beginPath();
      c.moveTo(first.x, first.y);
      let sectionIndex = this.#lowerBound(start + 0.001);
      for (
        ;
        sectionIndex < this.#waypoints.length &&
        this.#waypoints[sectionIndex].time < end;
        sectionIndex++
      ) {
        const point = viewPoint(this.#waypoints[sectionIndex]);
        c.lineTo(point.x, point.y);
      }
      const last = viewPoint(this.#positionAt(end));
      c.lineTo(last.x, last.y);
      c.strokeStyle = color;
      c.lineWidth = (7 + 2 * alpha) * dpr;
      c.globalAlpha = alpha;
      c.shadowColor = color;
      c.shadowBlur = 16 * alpha * dpr;
      c.stroke();
      c.shadowBlur = 0;
      c.globalAlpha = 1;
    }

    // The camera follows the route; this steady dot is the runner.
    c.beginPath();
    c.arc(cx, playerY, 8 * dpr, 0, Math.PI * 2);
    c.fillStyle = "#f4ffff";
    c.fill();

    // Timing error of the last input, large enough to read at a
    // glance: + is late, - is early. Helps set the judge offset.
    if (
      feedbackAge >= 0 && feedbackAge < 0.6 &&
      this.#feedback.errorMs !== undefined
    ) {
      const ms = this.#feedback.errorMs;
      c.font = `bold ${28 * dpr}px sans-serif`;
      c.textAlign = "center";
      c.textBaseline = "bottom";
      c.fillStyle = this.#gradeColor(this.#feedback.grade);
      c.globalAlpha = 1 - feedbackAge / 0.6;
      c.fillText(`${ms >= 0 ? "+" : ""}${ms}ms`, cx, playerY - 16 * dpr);
      c.globalAlpha = 1;
    }

    let mistakeIndex = this.#lowerBoundMistake(time - pastSeconds);
    for (
      ;
      mistakeIndex < this.#mistakes.length &&
      this.#mistakes[mistakeIndex].time <= time + futureSeconds;
      mistakeIndex++
    ) {
      const mistake = this.#mistakes[mistakeIndex];
      const eventIndex = this.#lowerBound(mistake.time + 0.001);
      const nextTime = this.#waypoints[eventIndex]?.time ?? mistake.time + 0.6;
      const before = viewPoint(this.#positionAt(mistake.time));
      const after = viewPoint(
        this.#positionAt(Math.max(mistake.time + 0.08, nextTime)),
      );
      if (
        before.x < -20 || before.x > w + 20 || before.y < -20 ||
        before.y > h + 20
      ) continue;
      c.beginPath();
      c.moveTo(before.x, before.y);
      c.lineTo(after.x, after.y);
      c.lineCap = "round";
      c.strokeStyle = this.#missPathColor;
      c.lineWidth = 3.5 * dpr;
      c.globalAlpha = 0.95;
      c.stroke();
      c.globalAlpha = 1;
    }
  }

  renderSummary(canvas, lineSpeed = this.#pathSpeed, trackInfo = {}) {
    if (!canvas) return;
    const c = canvas.getContext("2d");
    if (!c) return;
    const summaryText = {
      ja: {
        score: "SCORE",
        perfect: "PERFECT",
        great: "GREAT",
        good: "GOOD",
        misses: "MISS",
        accuracy: "ACCURACY",
        bestChain: "BEST CHAIN",
        turnPoints: "TURN POINTS",
        lineSpeed: "LINE SPEED",
        start: "START",
        finish: "FINISH",
        route: "ROUTE",
        trackFallback: "カスタム曲",
        combo: "MAX COMBO",
      },
      zh: {
        complete: "演奏完成",
        score: "得分",
        perfect: "完美",
        great: "优秀",
        good: "良好",
        misses: "失误",
        accuracy: "准确率",
        bestChain: "最佳连击",
        turnPoints: "转弯点",
        lineSpeed: "绘线速度",
        start: "起点",
        finish: "终点",
        route: "轨迹",
        trackFallback: "自定义曲目",
        combo: "最大连击",
      },
      en: {
        score: "SCORE",
        perfect: "PERFECT",
        great: "GREAT",
        good: "GOOD",
        misses: "MISS",
        accuracy: "ACCURACY",
        bestChain: "BEST CHAIN",
        turnPoints: "TURN POINTS",
        lineSpeed: "LINE SPEED",
        start: "START",
        finish: "FINISH",
        route: "ROUTE",
        trackFallback: "Custom track",
        combo: "MAX COMBO",
      },
    }[document.documentElement.lang?.slice(0, 2)] ?? {
      score: "SCORE",
      perfect: "PERFECT",
      great: "GREAT",
      good: "GOOD",
      misses: "MISS",
      accuracy: "ACCURACY",
      bestChain: "BEST CHAIN",
      turnPoints: "TURN POINTS",
      lineSpeed: "LINE SPEED",
      start: "START",
      finish: "FINISH",
      route: "ROUTE",
      trackFallback: "Custom track",
      combo: "MAX COMBO",
    };
    const w = canvas.width = 1200, h = canvas.height = 630;
    const bg = c.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, "#080d1c");
    bg.addColorStop(0.55, "#101a32");
    bg.addColorStop(1, "#080d1c");
    c.fillStyle = bg;
    c.fillRect(0, 0, w, h);
    c.textBaseline = "top";
    c.fillStyle = "#50eaff";
    c.fillRect(42, 38, 5, 108);
    c.textAlign = "left";
    c.font = "800 50px system-ui, sans-serif";
    c.fillStyle = "#f2fbff";
    c.fillText("Spectral", 62, 34);
    const crossX = 62 + c.measureText("Spectral ").width;
    c.fillStyle = "#66b8ff";
    c.fillText("Cross", crossX, 34);
    const trackTitle = trackInfo.title || summaryText.trackFallback;
    c.font = "700 23px system-ui, sans-serif";
    c.fillStyle = "#ffffff";
    const titleWidth = Math.min(c.measureText(trackTitle).width, 690);
    c.fillText(trackTitle, 64, 99, 690);
    if (trackInfo.siteName) {
      c.font = "600 17px system-ui, sans-serif";
      c.fillStyle = "#a8c1dd";
      const siteX = 64 + titleWidth + 18;
      c.fillText(trackInfo.siteName, siteX, 103, Math.max(80, 1010 - siteX));
    }
    const grade = this.accuracy >= 95
      ? "S"
      : this.accuracy >= 80
      ? "A"
      : this.accuracy >= 65
      ? "B"
      : this.accuracy >= 50
      ? "C"
      : "D";
    const gradeColor = {
      S: "#ffd166",
      A: "#64d98b",
      B: "#66b8ff",
      C: "#ff9a64",
      D: "#ff5b61",
    }[grade];
    // Accuracy ring around the grade letter, as in Spectral Trace.
    const rankX = 1100;
    const rankY = 88;
    const rankR = 46;
    c.beginPath();
    c.arc(rankX, rankY, rankR, 0, Math.PI * 2);
    c.strokeStyle = "rgba(148, 181, 214, 0.25)";
    c.lineWidth = 6;
    c.stroke();
    c.beginPath();
    c.arc(
      rankX,
      rankY,
      rankR,
      -Math.PI / 2,
      -Math.PI / 2 + Math.PI * 2 * Math.min(1, this.accuracy / 100),
    );
    c.strokeStyle = gradeColor;
    c.lineWidth = 6;
    c.lineCap = "round";
    c.shadowColor = gradeColor;
    c.shadowBlur = 14;
    c.stroke();
    c.shadowBlur = 0;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.font = "900 58px system-ui, sans-serif";
    c.fillStyle = gradeColor;
    c.shadowColor = gradeColor;
    c.shadowBlur = 18;
    c.fillText(grade, rankX, rankY + 2);
    c.shadowBlur = 0;
    c.beginPath();
    c.roundRect(850, 46, 190, 34, 17);
    c.fillStyle = "rgba(73, 246, 255, 0.12)";
    c.fill();
    c.strokeStyle = "rgba(73, 246, 255, 0.55)";
    c.lineWidth = 1;
    c.stroke();
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.font = "700 15px system-ui, sans-serif";
    c.fillStyle = "#75f2ff";
    c.fillText(
      `${trackInfo.difficulty || this.#difficulty} · ${
        Number(lineSpeed).toFixed(1)
      }×`,
      945,
      63,
    );
    c.fillStyle = "rgba(148, 181, 214, 0.22)";
    c.fillRect(48, 146, 1104, 1);

    const metricPanel = (
      y,
      firstLabel,
      firstValue,
      secondLabel,
      secondValue,
      secondColor = "#f2fbff",
    ) => {
      c.beginPath();
      c.roundRect(48, y, 532, 116, 14);
      c.fillStyle = "rgba(16, 29, 50, 0.88)";
      c.fill();
      c.fillStyle = "rgba(148, 181, 214, 0.18)";
      c.fillRect(314, y + 16, 1, 84);
      c.textBaseline = "top";
      c.textAlign = "left";
      c.font = "700 29px system-ui, sans-serif";
      c.fillStyle = "#a8c1dd";
      c.fillText(firstLabel, 68, y + 13, 220);
      c.fillText(secondLabel, 338, y + 13, 220);
      c.font = "800 54px system-ui, sans-serif";
      c.fillStyle = "#ffffff";
      const firstSize = firstLabel === summaryText.score ? 46 : 54;
      c.font = `800 ${firstSize}px system-ui, sans-serif`;
      c.fillText(String(firstValue), 68, y + 52, 220);
      c.font = "800 54px system-ui, sans-serif";
      c.fillStyle = secondColor;
      c.fillText(String(secondValue), 338, y + 52, 220);
    };
    metricPanel(
      158,
      summaryText.score,
      String(this.#score).padStart(7, "0"),
      summaryText.accuracy,
      `${this.accuracy.toFixed(1)}%`,
    );
    metricPanel(
      286,
      summaryText.combo,
      String(this.#maxCombo),
      summaryText.turnPoints,
      String(this.#events.length),
      "#ffffff",
    );

    c.beginPath();
    c.roundRect(48, 424, 532, 144, 14);
    c.fillStyle = "rgba(16, 29, 50, 0.88)";
    c.fill();
    const countMetrics = [
      [summaryText.perfect, this.#perfect, this.#perfectPathColor],
      [summaryText.great, this.#great, this.#greatPathColor],
      [summaryText.good, this.#good, this.#goodPathColor],
      [summaryText.misses, this.#misses, this.#missPathColor],
    ];
    const countX = [64, 194, 324, 454];
    for (let i = 0; i < countMetrics.length; i++) {
      const [label, value, color] = countMetrics[i];
      const x = countX[i];
      c.textAlign = "left";
      c.textBaseline = "top";
      c.font = "700 23px system-ui, sans-serif";
      c.fillStyle = color;
      c.fillText(label, x, 451, 110);
      c.font = "800 52px system-ui, sans-serif";
      c.fillStyle = color;
      c.fillText(String(value), x, 488, 110);
    }

    c.fillStyle = "rgba(148, 181, 214, 0.22)";
    c.fillRect(596, 158, 1, 430);
    const plot = { left: 612, top: 158, right: 1152, bottom: 588 };
    c.fillStyle = "rgba(5, 12, 27, 0.62)";
    c.beginPath();
    c.roundRect(
      plot.left,
      plot.top,
      plot.right - plot.left,
      plot.bottom - plot.top,
      20,
    );
    c.fill();
    c.strokeStyle = "rgba(94, 226, 255, 0.13)";
    c.lineWidth = 1;
    for (let i = 1; i < 8; i++) {
      const x = plot.left + (plot.right - plot.left) * i / 8;
      c.beginPath();
      c.moveTo(x, plot.top + 18);
      c.lineTo(x, plot.bottom - 18);
      c.stroke();
    }
    for (let i = 1; i < 4; i++) {
      const y = plot.top + (plot.bottom - plot.top) * i / 4;
      c.beginPath();
      c.moveTo(plot.left + 18, y);
      c.lineTo(plot.right - 18, y);
      c.stroke();
    }

    let minX = 0, maxX = 0, minY = 0, maxY = 0;
    let endIndex = 0;
    for (
      ;
      endIndex < this.#waypoints.length &&
      this.#waypoints[endIndex].time <= this.#time;
      endIndex++
    ) {
      const p = this.#waypoints[endIndex];
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    const playerPoint = this.#positionAt(this.#time);
    minX = Math.min(minX, playerPoint.x);
    maxX = Math.max(maxX, playerPoint.x);
    minY = Math.min(minY, playerPoint.y);
    maxY = Math.max(maxY, playerPoint.y);
    const spanX = Math.max(1, maxX - minX), spanY = Math.max(1, maxY - minY);
    const map = (p) => ({
      x: plot.left + 28 + (p.x - minX) / spanX * (plot.right - plot.left - 56),
      y: plot.top + 28 + (p.y - minY) / spanY * (plot.bottom - plot.top - 56),
    });
    c.beginPath();
    const origin = map({ x: 0, y: 0 });
    c.moveTo(origin.x, origin.y);
    for (let i = 0; i < endIndex; i++) {
      const point = this.#waypoints[i];
      const p = map(point);
      c.lineTo(p.x, p.y);
    }
    const end = map(playerPoint);
    c.lineTo(end.x, end.y);
    c.lineCap = c.lineJoin = "round";
    c.lineWidth = 7;
    c.strokeStyle = "#36536a";
    c.stroke();
    for (let i = 0; i < this.#events.length; i++) {
      const event = this.#events[i];
      const grade = this.#gradeByEvent[i];
      if (!grade || event.startTime > this.#time) continue;
      const segmentEnd = Math.min(
        this.#events[i + 1]?.startTime ?? this.#time,
        this.#time,
      );
      if (segmentEnd <= event.startTime) continue;
      const before = map(this.#positionAt(event.startTime));
      c.beginPath();
      c.moveTo(before.x, before.y);
      const waypointIndex = this.#lowerBound(event.startTime + 0.001);
      for (
        let j = waypointIndex;
        j < this.#waypoints.length && this.#waypoints[j].time < segmentEnd;
        j++
      ) {
        const point = map(this.#waypoints[j]);
        c.lineTo(point.x, point.y);
      }
      const after = map(this.#positionAt(segmentEnd));
      c.lineTo(after.x, after.y);
      const color = this.#gradeColor(grade);
      c.lineCap = "round";
      c.strokeStyle = color;
      c.lineWidth = 7;
      c.shadowColor = color;
      c.shadowBlur = 18;
      c.stroke();
      c.shadowBlur = 0;
    }
    c.shadowBlur = 0;
    const start = map({ x: 0, y: 0 }), finish = map(playerPoint);
    c.beginPath();
    c.arc(start.x, start.y, 8, 0, Math.PI * 2);
    c.fillStyle = "#ff63d8";
    c.fill();
    c.strokeStyle = "#ffffff";
    c.lineWidth = 3;
    c.stroke();
    c.beginPath();
    c.moveTo(finish.x, finish.y - 10);
    c.lineTo(finish.x + 10, finish.y);
    c.lineTo(finish.x, finish.y + 10);
    c.lineTo(finish.x - 10, finish.y);
    c.closePath();
    c.fillStyle = "#ff63d8";
    c.shadowColor = "#ff63d8";
    c.shadowBlur = 16;
    c.fill();
    c.shadowBlur = 0;
    c.strokeStyle = "#ffffff";
    c.lineWidth = 2;
    c.stroke();
    c.font = "700 12px system-ui, sans-serif";
    c.textBaseline = "middle";
    const startLabelRight = start.x > w - 150;
    c.textAlign = startLabelRight ? "right" : "left";
    c.fillStyle = "#51cf66";
    c.fillText(
      summaryText.start,
      start.x + (startLabelRight ? -14 : 14),
      start.y - 15,
    );
    const finishLabelRight = finish.x > w - 150;
    c.textAlign = finishLabelRight ? "right" : "left";
    c.fillStyle = "#ff63d8";
    c.fillText(
      summaryText.finish,
      finish.x + (finishLabelRight ? -16 : 16),
      finish.y - 15,
    );
  }

  #gradeColor(grade) {
    if (grade === "great") return this.#greatPathColor;
    if (grade === "good") return this.#goodPathColor;
    if (grade === "miss") return this.#missPathColor;
    return this.#perfectPathColor;
  }

  #recordMistake(event, inputDirection) {
    this.#misses++;
    this.#combo = 0;
    this.#gradeByEvent[this.#index] = "miss";
    this.#mistakes.push({
      time: event.startTime,
      expected: event.direction,
      input: inputDirection,
      point: this.#positionAt(event.startTime),
    });
  }

  #snapshot() {
    return {
      score: this.#score,
      maxCombo: this.#maxCombo,
      perfect: this.#perfect,
      great: this.#great,
      good: this.#good,
      misses: this.#misses,
      gradeByEvent: this.#gradeByEvent.slice(),
      pendingTurn: this.#pendingTurn,
      mistakesLength: this.#mistakes.length,
    };
  }

  #restoreSnapshot(snapshot) {
    this.#score = snapshot.score;
    this.#maxCombo = snapshot.maxCombo;
    this.#perfect = snapshot.perfect;
    this.#great = snapshot.great ?? 0;
    this.#good = snapshot.good;
    this.#misses = snapshot.misses;
    this.#gradeByEvent = snapshot.gradeByEvent?.slice() ?? this.#gradeByEvent;
    this.#pendingTurn = snapshot.pendingTurn ?? null;
    this.#mistakes.length = snapshot.mistakesLength ?? this.#mistakes.length;
  }

  #lowerBound(time) {
    let lo = 0, hi = this.#waypoints.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.#waypoints[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  #lowerBoundMistake(time) {
    let lo = 0, hi = this.#mistakes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.#mistakes[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  #positionAt(time) {
    let lo = 0, hi = this.#waypoints.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.#waypoints[mid].time <= time) lo = mid + 1;
      else hi = mid;
    }
    const previous = this.#waypoints[lo - 1];
    const baseTime = previous?.time ?? 0;
    const x = previous?.x ?? 0, y = previous?.y ?? 0;
    const heading = previous?.heading ?? 0;
    const distance = (time - baseTime) * 3.3;
    return {
      x: x + VECTOR[heading][0] * distance,
      y: y + VECTOR[heading][1] * distance,
    };
  }
}

export function directionForKey(code, key = "") {
  if (code === "ArrowUp" || key.toLowerCase() === "w") return 0;
  if (code === "ArrowRight" || key.toLowerCase() === "d") return 1;
  if (code === "ArrowDown" || key.toLowerCase() === "s") return 2;
  if (code === "ArrowLeft" || key.toLowerCase() === "a") return 3;
  return -1;
}
