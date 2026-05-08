'use strict';

// ── MoveNet keypoint indices ──────────────────────────────────────────────────
const KP = {
  LEFT_SHOULDER: 5, RIGHT_SHOULDER: 6,
  LEFT_ELBOW: 7,    RIGHT_ELBOW: 8,
  LEFT_WRIST: 9,    RIGHT_WRIST: 10,
  LEFT_HIP: 11,     RIGHT_HIP: 12,
};

// Skeleton connections to draw
const BONES = [
  [0,1],[1,3],[0,2],[2,4],         // head
  [5,6],                           // shoulders
  [5,7],[7,9],                     // left arm
  [6,8],[8,10],                    // right arm
  [5,11],[6,12],                   // torso sides
  [11,12],                         // hips
  [11,13],[13,15],                 // left leg
  [12,14],[14,16],                 // right leg
];

// ── DOM refs ──────────────────────────────────────────────────────────────────
const video      = document.getElementById('video');
const canvas     = document.getElementById('canvas');
const ctx        = canvas.getContext('2d');
const repCountEl = document.getElementById('repCount');
const statusEl   = document.getElementById('statusBadge');
const pillUp     = document.getElementById('pillUp');
const pillDown   = document.getElementById('pillDown');
const pillUp2    = document.getElementById('pillUp2');
const rangeFill  = document.getElementById('rangeFill');
const resetBtn   = document.getElementById('resetBtn');

// ── App state ─────────────────────────────────────────────────────────────────
let detector   = null;
let repCount   = 0;
let phase      = 'unknown';  // 'up' | 'down' | 'unknown'

// Self-calibrating bounds (normalised 0-1 to video height)
let minY       = Infinity;
let maxY       = -Infinity;
const MIN_RANGE = 0.04; // need at least 4% of frame height movement to be calibrated

// Smoothing ring buffer
const SMOOTH   = 8;
const history  = [];

// Hysteresis thresholds (fraction of detected range)
const DOWN_THRESH = 0.58;
const UP_THRESH   = 0.38;

// Minimum time to stay in a phase before switching (ms) — avoids jitter
const MIN_HOLD  = 280;
let lastSwitch  = 0;

// ── Initialise ────────────────────────────────────────────────────────────────
async function init() {
  setStatus('STARTING CAMERA…', '');

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    video.srcObject = stream;
    await new Promise(res => (video.onloadedmetadata = res));
    await video.play();
  } catch (err) {
    setStatus('CAMERA ERROR — check permissions', 'error');
    console.error(err);
    return;
  }

  setStatus('LOADING AI MODEL…', '');

  try {
    detector = await poseDetection.createDetector(
      poseDetection.SupportedModels.MoveNet,
      { modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING }
    );
  } catch (err) {
    setStatus('MODEL LOAD ERROR', 'error');
    console.error(err);
    return;
  }

  syncCanvas();
  window.addEventListener('resize', syncCanvas);

  setStatus('DO A FEW PUSH-UPS TO CALIBRATE', 'warn');
  requestAnimationFrame(loop);
}

// ── Main detection loop ───────────────────────────────────────────────────────
async function loop() {
  try {
    const poses = await detector.estimatePoses(video);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (poses.length > 0) {
      const kps = poses[0].keypoints;
      drawSkeleton(kps);
      analyze(kps);
    } else {
      setStatus('NO PERSON DETECTED', 'warn');
    }
  } catch (_) { /* swallow transient decode errors */ }

  requestAnimationFrame(loop);
}

// ── Push-up analysis ──────────────────────────────────────────────────────────
function analyze(kps) {
  const ls = kps[KP.LEFT_SHOULDER];
  const rs = kps[KP.RIGHT_SHOULDER];

  // Need at least one shoulder visible with decent confidence
  const lOk = ls.score > 0.25;
  const rOk = rs.score > 0.25;
  if (!lOk && !rOk) {
    setStatus('SHOW YOUR FULL BODY', 'warn');
    return;
  }

  // Average of visible shoulders, normalised to frame height
  const rawY = (
    (lOk && rOk) ? (ls.y + rs.y) / 2 :
    lOk ? ls.y : rs.y
  ) / video.videoHeight;

  // Smooth
  history.push(rawY);
  if (history.length > SMOOTH) history.shift();
  const y = history.reduce((a, b) => a + b) / history.length;

  // Expand calibration window
  if (y < minY) minY = y;
  if (y > maxY) maxY = y;
  const range = maxY - minY;

  // Depth bar (visual feedback even during calibration)
  const depth = range > 0.001 ? Math.min(1, (y - minY) / range) : 0;
  rangeFill.style.width = (depth * 100).toFixed(1) + '%';

  if (range < MIN_RANGE) {
    setStatus('CALIBRATING — MOVE UP & DOWN', 'warn');
    return;
  }

  // State machine with hysteresis
  const now = Date.now();
  const downEdge = minY + DOWN_THRESH * range;
  const upEdge   = minY + UP_THRESH   * range;

  if (phase !== 'down' && y > downEdge) {
    if (now - lastSwitch > MIN_HOLD) {
      phase = 'down';
      lastSwitch = now;
      setStatus('DOWN ↓', 'down');
      highlightPhase('down');
    }
  } else if (phase === 'down' && y < upEdge) {
    if (now - lastSwitch > MIN_HOLD) {
      phase = 'up';
      lastSwitch = now;
      repCount++;
      updateCounter();
      setStatus('UP ↑ — REP!', 'up');
      highlightPhase('up');
    }
  } else if (phase === 'unknown') {
    if (y < upEdge) {
      phase = 'up';
      setStatus('READY — START PUSHING', 'ready');
      highlightPhase('up');
    }
  }
}

// ── Drawing ───────────────────────────────────────────────────────────────────
function drawSkeleton(kps) {
  // Bones
  for (const [a, b] of BONES) {
    if (!kps[a] || !kps[b]) continue;
    const ka = kps[a], kb = kps[b];
    if (ka.score < 0.25 || kb.score < 0.25) continue;

    const alpha = Math.min(ka.score, kb.score);
    ctx.beginPath();
    ctx.moveTo(ka.x, ka.y);
    ctx.lineTo(kb.x, kb.y);
    ctx.strokeStyle = `rgba(0,255,136,${alpha.toFixed(2)})`;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  // Joints
  for (const kp of kps) {
    if (kp.score < 0.25) continue;
    ctx.beginPath();
    ctx.arc(kp.x, kp.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,255,255,${kp.score.toFixed(2)})`;
    ctx.fill();
  }
}

// ── UI helpers ────────────────────────────────────────────────────────────────
function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = 'status-badge ' + (cls || '');
}

function highlightPhase(p) {
  pillUp.className   = 'phase-pill' + (p === 'up'   ? ' active-up'   : '');
  pillDown.className = 'phase-pill' + (p === 'down'  ? ' active-down' : '');
  pillUp2.className  = 'phase-pill' + (p === 'up'   ? ' active-up'   : '');
}

function updateCounter() {
  repCountEl.textContent = repCount;
  repCountEl.classList.remove('bump');
  // force reflow so the animation restarts
  void repCountEl.offsetWidth;
  repCountEl.classList.add('bump');
}

function syncCanvas() {
  // Canvas internal resolution = video native resolution
  canvas.width  = video.videoWidth  || 640;
  canvas.height = video.videoHeight || 480;
}

function resetAll() {
  repCount = 0;
  phase    = 'unknown';
  minY     = Infinity;
  maxY     = -Infinity;
  history.length = 0;
  lastSwitch = 0;
  repCountEl.textContent = '0';
  rangeFill.style.width  = '0%';
  highlightPhase(null);
  setStatus('RESET — DO SOME PUSH-UPS', 'warn');
}

resetBtn.addEventListener('click', resetAll);

// ── Boot ──────────────────────────────────────────────────────────────────────
init();
