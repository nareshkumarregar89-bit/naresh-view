(() => {
  'use strict';

  const CHARSETS = {
    code: " .':;~-=+*!/(|)[{?%#&$@01",
    ascii: " .:-=+*#%@",
    binary: " .·:01"
  };

  const SCRAMBLE_GLYPHS = "{}[]()<>/\\|=+-*:;01#@&$%";

  // Known normalized coordinates in assets/portrait.jpg (901x1600 upright)
  const DEFAULT_PROFILE = {
    heroCrop: { sx: 0.11, sy: 0.36, sw: 0.78, sh: 0.59 },
    fullCrop: { sx: 0.0, sy: 0.0, sw: 1.0, sh: 1.0 },
    eyes: [
      { x: 0.365, y: 0.562, rx: 0.025, ry: 0.015 },
      { x: 0.408, y: 0.548, rx: 0.025, ry: 0.015 }
    ],
    chest: { x: 0.49, y: 0.72, rx: 0.22, ry: 0.24 },
    head: { x: 0.395, y: 0.545, rx: 0.15, ry: 0.14 }
  };

  const DENSITY_STEPS = {
    1: { targetCells: 8500, minStep: 6.4, maxStep: 9.6 },
    2: { targetCells: 15000, minStep: 4.8, maxStep: 7.4 },
    3: { targetCells: 22500, minStep: 3.9, maxStep: 6.0 }
  };

  const canvas = document.getElementById('portrait-canvas');
  const ctx = canvas.getContext('2d', { alpha: true });
  const stage = document.getElementById('stage');
  const reticle = document.getElementById('cursor-reticle');
  const dropOverlay = document.getElementById('drop-overlay');
  const announcer = document.getElementById('sr-announcer');

  const btnReplay = document.getElementById('btn-replay');
  const btnPlayPause = document.getElementById('btn-play-pause');
  const iconPause = document.getElementById('icon-pause');
  const iconPlay = document.getElementById('icon-play');
  const labelPlayPause = document.getElementById('label-play-pause');
  const btnBlink = document.getElementById('btn-blink');
  const selectPalette = document.getElementById('select-palette');
  const selectCharset = document.getElementById('select-charset');
  const btnFraming = document.getElementById('btn-framing');
  const labelFraming = document.getElementById('label-framing');
  const rangeClarity = document.getElementById('range-clarity');
  const rangeDensity = document.getElementById('range-density');
  const inputPhoto = document.getElementById('input-photo');
  const btnSnapshot = document.getElementById('btn-snapshot');
  const btnHideHud = document.getElementById('btn-hide-hud');
  const btnShowHud = document.getElementById('btn-show-hud');
  const liveStatusText = document.getElementById('live-status-text');

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  const state = {
    sourceImage: null,
    photoCanvas: null,
    isDefaultPhoto: true,
    palette: 'natural',
    charsetKey: 'code',
    framing: 'portrait', // 'portrait' | 'full'
    clarity: 0.38,       // 0..0.75 photo underlay opacity
    density: 2,
    isPaused: false,
    reducedMotion: reducedMotionQuery.matches,
    hudHidden: false,

    // Canvas CSS & device dimensions
    cssW: 0,
    cssH: 0,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    cellW: 4,
    cellH: 6,
    cols: 0,
    rows: 0,
    count: 0,

    // Pre-allocated cell typed arrays
    bx: null,
    by: null,
    r: null,
    g: null,
    b: null,
    lum: null,
    visLum: null,
    depth: null,
    breath: null,
    eye: null,
    foliage: null,
    vignette: null,
    scatterX: null,
    scatterY: null,
    delay: null,
    seed: null,
    colorCache: null,

    // Animation clocks & interactions
    animTime: 0,
    assembleElapsed: 0,
    assembleDuration: 1.85,
    lastFrameMs: performance.now(),

    // Pointer tracking (normalized -1..1 and canvas CSS coords)
    pointerNormX: 0,
    pointerNormY: 0,
    targetNormX: 0,
    targetNormY: 0,
    pointerCanvasX: -9999,
    pointerCanvasY: -9999,
    pointerActive: false,
    pointerEnergy: 0,
    lastPointerMoveMs: 0,

    // Blink state
    blinkProgress: 0,
    isBlinking: false,
    blinkTimer: 0,
    nextBlinkAt: 2.6,
    doubleBlinkQueued: false,

    // Click ripple wave
    ripple: { active: false, x: 0, y: 0, age: 0, duration: 0.95 }
  };

  function announce(msg) {
    if (!announcer) return;
    announcer.textContent = '';
    requestAnimationFrame(() => {
      announcer.textContent = msg;
    });
  }

  function clamp(val, min, max) {
    return val < min ? min : val > max ? max : val;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function easeOutQuint(t) {
    return 1 - Math.pow(1 - t, 5);
  }

  function getActiveCrop() {
    if (state.isDefaultPhoto) {
      return state.framing === 'portrait' ? DEFAULT_PROFILE.heroCrop : DEFAULT_PROFILE.fullCrop;
    }
    if (state.framing === 'portrait') {
      return { sx: 0.04, sy: 0.03, sw: 0.92, sh: 0.94 };
    }
    return { sx: 0, sy: 0, sw: 1, sh: 1 };
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(err);
      img.src = src;
    });
  }

  function loadFallbackScript() {
    if (window.__DEFAULT_PORTRAIT_DATA_URI__) {
      return Promise.resolve(window.__DEFAULT_PORTRAIT_DATA_URI__);
    }
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'js/portrait-fallback.js';
      s.onload = () => {
        if (window.__DEFAULT_PORTRAIT_DATA_URI__) {
          resolve(window.__DEFAULT_PORTRAIT_DATA_URI__);
        } else {
          reject(new Error('Fallback portrait script missing data URI.'));
        }
      };
      s.onerror = () => reject(new Error('Failed to load fallback portrait script.'));
      document.head.appendChild(s);
    });
  }

  async function initDefaultPhoto() {
    try {
      if (window.location.protocol === 'file:') {
        const dataUri = await loadFallbackScript();
        state.sourceImage = await loadImage(dataUri);
      } else {
        try {
          state.sourceImage = await loadImage('assets/portrait.webp');
        } catch {
          state.sourceImage = await loadImage('assets/portrait.jpg');
        }
      }
    } catch {
      const dataUri = await loadFallbackScript();
      state.sourceImage = await loadImage(dataUri);
    }

    state.isDefaultPhoto = true;
    rebuildAndReplay(true);
  }

  function formatRgb(r, g, b) {
    // 5-bit quantization keeps colors smooth while allowing string reuse
    const qr = (r >> 3) << 3;
    const qg = (g >> 3) << 3;
    const qb = (b >> 3) << 3;
    return `rgb(${qr},${qg},${qb})`;
  }

  function mapPaletteColor(r, g, b, lum, foliageScore, faceBoost) {
    const mode = state.palette;

    if (mode === 'natural') {
      // Lift shadows gently especially on face/hair so facial features read crisply on #050505
      const lift = 1.12 + faceBoost * 0.28;
      const gamma = 0.78 - faceBoost * 0.1;
      const nr = clamp(Math.round(Math.pow(r / 255, gamma) * 255 * lift), 0, 255);
      const ng = clamp(Math.round(Math.pow(g / 255, gamma) * 255 * lift), 0, 255);
      const nb = clamp(Math.round(Math.pow(b / 255, gamma) * 255 * lift), 0, 255);
      return [nr, ng, nb];
    }

    const boostedLum = clamp(Math.pow(lum, 0.72) * (1 + faceBoost * 0.22), 0, 1);

    if (mode === 'emerald') {
      const highlight = smoothstep(0.55, 0.95, boostedLum) * (1 - foliageScore * 0.65);
      const nr = clamp(Math.round(boostedLum * 90 + highlight * 165), 0, 255);
      const ng = clamp(Math.round(Math.pow(boostedLum, 0.8) * 240 + highlight * 20), 0, 255);
      const nb = clamp(Math.round(boostedLum * 120 + highlight * 135), 0, 255);
      return [nr, ng, nb];
    }

    if (mode === 'matrix') {
      const core = smoothstep(0.74, 1.0, boostedLum);
      const nr = clamp(Math.round(core * 190 + boostedLum * 28), 0, 255);
      const ng = clamp(Math.round(Math.pow(boostedLum, 0.76) * 255), 0, 255);
      const nb = clamp(Math.round(core * 200 + boostedLum * 45), 0, 255);
      return [nr, ng, nb];
    }

    if (mode === 'amber') {
      const nr = clamp(Math.round(Math.pow(boostedLum, 0.78) * 255), 0, 255);
      const ng = clamp(Math.round(Math.pow(boostedLum, 0.92) * 185), 0, 255);
      const nb = clamp(Math.round(smoothstep(0.62, 1.0, boostedLum) * 115), 0, 255);
      return [nr, ng, nb];
    }

    const v = clamp(Math.round(Math.pow(boostedLum, 0.84) * 252), 0, 255);
    return [v, v, Math.min(255, v + 6)];
  }

  function buildPhotoUnderlay(img, crop, cssW, cssH, dpr) {
    const pCanvas = document.createElement('canvas');
    pCanvas.width = Math.round(cssW * dpr);
    pCanvas.height = Math.round(cssH * dpr);
    const pctx = pCanvas.getContext('2d');
    pctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const imgW = img.naturalWidth || img.width;
    const imgH = img.naturalHeight || img.height;

    pctx.save();
    if (state.palette === 'mono') {
      pctx.filter = 'grayscale(100%) contrast(1.12) brightness(1.06)';
    } else if (state.palette === 'matrix') {
      pctx.filter = 'grayscale(100%) sepia(100%) hue-rotate(78deg) saturate(2.2) contrast(1.15)';
    } else if (state.palette === 'emerald') {
      pctx.filter = 'saturate(1.08) hue-rotate(8deg) contrast(1.1) brightness(1.04)';
    } else if (state.palette === 'amber') {
      pctx.filter = 'grayscale(100%) sepia(100%) hue-rotate(355deg) saturate(2.0) contrast(1.12)';
    } else {
      pctx.filter = 'contrast(1.08) brightness(1.08) saturate(1.06)';
    }

    pctx.drawImage(
      img,
      imgW * crop.sx,
      imgH * crop.sy,
      imgW * crop.sw,
      imgH * crop.sh,
      0,
      0,
      cssW,
      cssH
    );
    pctx.restore();

    // Soft radial mask so edges melt cleanly into #050505 without hiding face or ferns
    pctx.globalCompositeOperation = 'destination-in';
    const cx = cssW * 0.5;
    const cy = cssH * 0.5;
    const maxR = Math.hypot(cx, cy);
    const grad = pctx.createRadialGradient(cx, cy * 0.96, maxR * 0.34, cx, cy, maxR * 0.98);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.68, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.92, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    pctx.fillStyle = grad;
    pctx.fillRect(0, 0, cssW, cssH);
    pctx.globalCompositeOperation = 'source-over';

    state.photoCanvas = pCanvas;
  }

  function buildGrid() {
    if (!state.sourceImage) return;

    const img = state.sourceImage;
    const crop = getActiveCrop();
    const imgW = img.naturalWidth || img.width;
    const imgH = img.naturalHeight || img.height;

    const cropPixelW = imgW * crop.sw;
    const cropPixelH = imgH * crop.sh;
    const cropAspect = cropPixelW / cropPixelH;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const isMobileLayout = vw <= 820;
    const maxW = Math.min(vw * (isMobileLayout ? 0.94 : 0.92), 920);
    const maxH = isMobileLayout
      ? Math.max(240, vh - 175)
      : vh * 0.86;

    let cssW = maxH * cropAspect;
    let cssH = maxH;
    if (cssW > maxW) {
      cssW = maxW;
      cssH = cssW / cropAspect;
    }

    cssW = Math.max(240, Math.round(cssW));
    cssH = Math.max(300, Math.round(cssH));

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.cssW = cssW;
    state.cssH = cssH;
    state.dpr = dpr;

    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    // Build pre-masked photo underlay
    buildPhotoUnderlay(img, crop, cssW, cssH, dpr);

    // Determine cell dimensions for fine, recognizable facial detail
    const densityCfg = DENSITY_STEPS[state.density] || DENSITY_STEPS[2];
    const area = cssW * cssH;
    const charRatio = 0.62;
    const mobileBudgetScale = vw < 640 ? 0.62 : 1;
    let cellH = Math.sqrt(area / (densityCfg.targetCells * mobileBudgetScale * charRatio));
    cellH = clamp(cellH, densityCfg.minStep, densityCfg.maxStep);
    const cellW = cellH * charRatio;

    const cols = Math.max(48, Math.floor(cssW / cellW));
    const rows = Math.max(58, Math.floor(cssH / cellH));

    state.cellW = cssW / cols;
    state.cellH = cssH / rows;
    state.cols = cols;
    state.rows = rows;

    const offscreen = document.createElement('canvas');
    offscreen.width = cols;
    offscreen.height = rows;
    const octx = offscreen.getContext('2d', { willReadFrequently: true });
    octx.drawImage(
      img,
      imgW * crop.sx,
      imgH * crop.sy,
      cropPixelW,
      cropPixelH,
      0,
      0,
      cols,
      rows
    );

    let pixels;
    try {
      pixels = octx.getImageData(0, 0, cols, rows).data;
    } catch {
      if (state.isDefaultPhoto && window.location.protocol === 'file:') {
        loadFallbackScript().then(loadImage).then((fallbackImg) => {
          state.sourceImage = fallbackImg;
          buildGrid();
        });
      }
      return;
    }

    const total = cols * rows;
    state.count = total;
    state.bx = new Float32Array(total);
    state.by = new Float32Array(total);
    state.r = new Uint8Array(total);
    state.g = new Uint8Array(total);
    state.b = new Uint8Array(total);
    state.lum = new Float32Array(total);
    state.visLum = new Float32Array(total);
    state.depth = new Float32Array(total);
    state.breath = new Float32Array(total);
    state.eye = new Float32Array(total);
    state.foliage = new Float32Array(total);
    state.vignette = new Float32Array(total);
    state.scatterX = new Float32Array(total);
    state.scatterY = new Float32Array(total);
    state.delay = new Float32Array(total);
    state.seed = new Float32Array(total);
    state.colorCache = new Array(total);

    const cx = cssW * 0.5;
    const cy = cssH * 0.5;

    for (let row = 0; row < rows; row++) {
      const v = (row + 0.5) / rows;
      const py = crop.sy + v * crop.sh;

      for (let col = 0; col < cols; col++) {
        const i = row * cols + col;
        const u = (col + 0.5) / cols;
        const px = crop.sx + u * crop.sw;

        const pIdx = i * 4;
        const sr = pixels[pIdx];
        const sg = pixels[pIdx + 1];
        const sb = pixels[pIdx + 2];

        const lum = (0.2126 * sr + 0.7152 * sg + 0.0722 * sb) / 255;

        const isGreenDom = sg > sr * 1.07 && sg > sb * 1.14;
        const foliageScore = isGreenDom
          ? clamp(((sg - Math.max(sr, sb)) / 65) + 0.35, 0, 1)
          : 0;

        let subjectScore = 0;
        let faceBoost = 0;
        let breathScore = 0;
        let eyeScore = 0;

        if (state.isDefaultPhoto) {
          const inSubjectBox =
            (1 - smoothstep(0.24, 0.37, Math.abs(px - 0.50))) *
            smoothstep(0.42, 0.51, py);
          subjectScore = clamp(inSubjectBox * (1 - foliageScore * 0.78), 0, 1);

          // Head & face boost so skin, eyes, nose, lips, and hair stay bright & legible
          const dxH = (px - DEFAULT_PROFILE.head.x) / DEFAULT_PROFILE.head.rx;
          const dyH = (py - DEFAULT_PROFILE.head.y) / DEFAULT_PROFILE.head.ry;
          faceBoost = clamp(1 - smoothstep(0.25, 1.05, Math.hypot(dxH, dyH)), 0, 1);
          subjectScore = Math.max(subjectScore, faceBoost * 0.95);

          const dxC = (px - DEFAULT_PROFILE.chest.x) / DEFAULT_PROFILE.chest.rx;
          const dyC = (py - DEFAULT_PROFILE.chest.y) / DEFAULT_PROFILE.chest.ry;
          breathScore = clamp(1 - smoothstep(0.25, 1.05, Math.hypot(dxC, dyC)), 0, 1) * (1 - foliageScore * 0.65);

          for (let e = 0; e < DEFAULT_PROFILE.eyes.length; e++) {
            const eyeSpec = DEFAULT_PROFILE.eyes[e];
            const dxE = (px - eyeSpec.x) / eyeSpec.rx;
            const dyE = (py - eyeSpec.y) / eyeSpec.ry;
            eyeScore = Math.max(eyeScore, 1 - smoothstep(0.15, 1.0, Math.hypot(dxE, dyE)));
          }
        } else {
          const dxS = (u - 0.5) / 0.4;
          const dyS = (v - 0.52) / 0.45;
          subjectScore = clamp((1 - smoothstep(0.3, 1.0, Math.hypot(dxS, dyS))) * (0.45 + lum * 0.55), 0, 1);
          const dxF = (u - 0.5) / 0.24;
          const dyF = (v - 0.38) / 0.22;
          faceBoost = clamp(1 - smoothstep(0.25, 1.0, Math.hypot(dxF, dyF)), 0, 1);

          const dxB = (u - 0.5) / 0.28;
          const dyB = (v - 0.65) / 0.24;
          breathScore = clamp(1 - smoothstep(0.2, 1.0, Math.hypot(dxB, dyB)), 0, 1);

          const dxE1 = (u - 0.43) / 0.05;
          const dxE2 = (u - 0.57) / 0.05;
          const dyE = (v - 0.36) / 0.025;
          eyeScore = Math.max(
            1 - smoothstep(0.15, 1.0, Math.hypot(dxE1, dyE)),
            1 - smoothstep(0.15, 1.0, Math.hypot(dxE2, dyE))
          );
        }

        const depth = clamp(0.18 + subjectScore * 0.82 + lum * 0.14 - foliageScore * 0.15, 0.1, 1.0);

        // Gentle perimeter vignette that keeps head and fern halo crisp
        const vx = (u - 0.5) * 2;
        const vy = (v - 0.5) * 2;
        const edgeDist = Math.hypot(vx * 0.88, vy * 0.84);
        const vig = 1 - smoothstep(0.84, 1.24, edgeDist) * (1 - subjectScore * 0.65);

        // Perceptual gamma lift so hair/face shadows remain crisp in ASCII
        const perceptualLum = Math.pow(clamp(lum, 0.015, 1), 0.58);
        const liftedLum = clamp(perceptualLum * (0.94 + faceBoost * 0.34) + faceBoost * 0.11, 0, 1);

        const [mr, mg, mb] = mapPaletteColor(sr, sg, sb, lum, foliageScore, faceBoost);

        const x = col * state.cellW + state.cellW * 0.5;
        const y = row * state.cellH + state.cellH * 0.5;

        state.bx[i] = x;
        state.by[i] = y;
        state.r[i] = mr;
        state.g[i] = mg;
        state.b[i] = mb;
        state.lum[i] = lum * vig;
        state.visLum[i] = liftedLum * vig;
        state.depth[i] = depth;
        state.breath[i] = breathScore;
        state.eye[i] = eyeScore;
        state.foliage[i] = foliageScore;
        state.vignette[i] = vig;
        state.colorCache[i] = formatRgb(mr, mg, mb);

        const angle = Math.atan2(y - cy, x - cx) + (Math.sin(i * 12.9898) * 1.3);
        const distRand = 0.5 + 0.5 * Math.abs(Math.sin(i * 78.233));
        const scatterMag = (110 + distRand * 260) * (0.4 + depth * 0.8);
        state.scatterX[i] = Math.cos(angle) * scatterMag;
        state.scatterY[i] = Math.sin(angle) * scatterMag;

        const normR = clamp(Math.hypot(u - 0.48, v - 0.54) / 0.78, 0, 1);
        state.delay[i] = normR * 0.34 + (Math.abs(Math.sin(i * 41.17)) * 0.15);
        state.seed[i] = Math.abs(Math.sin(i * 93.719));
      }
    }
  }

  function rebuildAndReplay(playAssembly) {
    buildGrid();
    if (playAssembly && !state.reducedMotion) {
      state.assembleElapsed = 0;
    } else {
      state.assembleElapsed = state.assembleDuration;
    }
    if (state.isPaused || state.reducedMotion) {
      renderFrame(0);
    }
  }

  function triggerBlink(allowDouble = false) {
    if (state.isBlinking || state.reducedMotion) return;
    state.isBlinking = true;
    state.blinkTimer = 0;
    if (allowDouble && Math.random() < 0.24) {
      state.doubleBlinkQueued = true;
    }
  }

  function updateBlink(dt) {
    if (state.reducedMotion) {
      state.blinkProgress = 0;
      return;
    }

    if (!state.isBlinking) {
      state.nextBlinkAt -= dt;
      if (state.nextBlinkAt <= 0) {
        triggerBlink(true);
        state.nextBlinkAt = 3.0 + Math.random() * 2.8;
      }
      state.blinkProgress = 0;
      return;
    }

    const blinkDuration = 0.2;
    state.blinkTimer += dt;
    const p = state.blinkTimer / blinkDuration;

    if (p >= 1) {
      state.isBlinking = false;
      state.blinkProgress = 0;
      if (state.doubleBlinkQueued) {
        state.doubleBlinkQueued = false;
        state.nextBlinkAt = 0.14;
      }
    } else {
      state.blinkProgress = Math.sin(p * Math.PI);
    }
  }

  function updatePointer(dt) {
    const now = performance.now();
    const idleSec = (now - state.lastPointerMoveMs) / 1000;

    let goalX = state.targetNormX;
    let goalY = state.targetNormY;
    if (!state.pointerActive && idleSec > 1.8 && !state.reducedMotion) {
      goalX = Math.sin(state.animTime * 0.55) * 0.22;
      goalY = Math.cos(state.animTime * 0.42) * 0.16;
    }

    const lerpRate = 1 - Math.exp(-7.5 * dt);
    state.pointerNormX += (goalX - state.pointerNormX) * lerpRate;
    state.pointerNormY += (goalY - state.pointerNormY) * lerpRate;

    const targetEnergy = state.pointerActive ? 1 : 0;
    state.pointerEnergy += (targetEnergy - state.pointerEnergy) * (1 - Math.exp(-6.0 * dt));

    if (!state.reducedMotion) {
      const rotY = (state.pointerNormX * 5.0).toFixed(2);
      const rotX = (-state.pointerNormY * 4.2).toFixed(2);
      canvas.style.transform = `rotateX(${rotX}deg) rotateY(${rotY}deg)`;
    } else {
      canvas.style.transform = '';
    }
  }

  function renderFrame() {
    if (!state.count) return;

    const {
      cssW, cssH, dpr, cellH, count,
      bx, by, r, g, b, lum, visLum, depth, breath, eye, foliage, vignette,
      scatterX, scatterY, delay, seed, colorCache
    } = state;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const t = state.animTime;
    const motionScale = state.reducedMotion ? 0 : 1;
    const breathWave = motionScale * (Math.sin(t * 1.48) * 0.72 + Math.sin(t * 2.96 - 0.6) * 0.28);

    const maxParallax = Math.min(cssW, cssH) * 0.025 * motionScale;
    const pxOff = state.pointerNormX * maxParallax;
    const pyOff = state.pointerNormY * maxParallax;

    const assembleRatio = state.assembleDuration > 0
      ? clamp(state.assembleElapsed / state.assembleDuration, 0, 1)
      : 1;
    const isAssembling = assembleRatio < 1;
    const blinkAmt = state.blinkProgress;

    // 1. Subtle luminous photo layer underneath so facial identity & scene are unmistakably clear
    if (state.photoCanvas && state.clarity > 0.005) {
      const revealAlpha = isAssembling ? smoothstep(0.32, 1.0, assembleRatio) : 1;
      const underlayAlpha = state.clarity * revealAlpha;
      if (underlayAlpha > 0.01) {
        const breathScale = 1 + breathWave * 0.006;
        ctx.save();
        ctx.globalAlpha = underlayAlpha;
        ctx.translate(cssW * 0.5 + pxOff * 0.62, cssH * 0.5 + pyOff * 0.62 - breathWave * 1.1);
        ctx.scale(breathScale, breathScale);
        ctx.drawImage(state.photoCanvas, -cssW * 0.5, -cssH * 0.5, cssW, cssH);

        // Soft eye-blink shading on the photo layer matching the ASCII blink
        if (blinkAmt > 0.05) {
          const crop = getActiveCrop();
          const eyes = state.isDefaultPhoto
            ? DEFAULT_PROFILE.eyes
            : [{ x: 0.43, y: 0.36, rx: 0.045, ry: 0.02 }, { x: 0.57, y: 0.36, rx: 0.045, ry: 0.02 }];
          ctx.fillStyle = `rgba(5, 5, 5, ${(blinkAmt * 0.78).toFixed(2)})`;
          for (let e = 0; e < eyes.length; e++) {
            const es = eyes[e];
            const ex = ((es.x - crop.sx) / crop.sw - 0.5) * cssW;
            const eyPos = ((es.y - crop.sy) / crop.sh - 0.5) * cssH;
            const erx = (es.rx / crop.sw) * cssW * 1.15;
            const ery = (es.ry / crop.sh) * cssH * (0.4 + blinkAmt * 0.85);
            ctx.beginPath();
            ctx.ellipse(ex, eyPos, erx, ery, -0.18, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    // 2. High-density Living Code glyph layer on top
    const fontSize = Math.max(5.5, Math.round(cellH * 0.96 * 10) / 10);
    ctx.font = `600 ${fontSize}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const charset = CHARSETS[state.charsetKey] || CHARSETS.code;
    const charLen = charset.length;
    const scrambleLen = SCRAMBLE_GLYPHS.length;

    const cursorRadius = Math.min(cssW, cssH) * 0.18;
    const cursorRadiusSq = cursorRadius * cursorRadius;
    const hasCursorField = state.pointerEnergy > 0.02 && !state.reducedMotion;
    const pCanvasX = state.pointerCanvasX;
    const pCanvasY = state.pointerCanvasY;

    const ripple = state.ripple;
    const rippleRadius = ripple.active ? (ripple.age / ripple.duration) * Math.max(cssW, cssH) * 0.75 : 0;
    const rippleFade = ripple.active ? (1 - ripple.age / ripple.duration) : 0;

    // Reduce glyph opacity slightly when photo clarity is turned high so both layers harmonize cleanly
    const glyphOpacityWeight = 1 - state.clarity * 0.28;
    let lastFillStyle = '';

    for (let i = 0; i < count; i++) {
      const baseVis = visLum[i];
      if (baseVis < 0.04 && !isAssembling) continue;

      let x = bx[i];
      let y = by[i];
      let curLum = lum[i];
      let curVis = baseVis;
      let forceColorUpdate = false;
      let extraGlow = 0;
      let scrambleChance = 0;

      if (isAssembling) {
        const localT = clamp((assembleRatio - delay[i]) / (1 - delay[i] + 0.001), 0, 1);
        const cellGather = easeOutQuint(localT);
        const inv = 1 - cellGather;
        x += scatterX[i] * inv;
        y += scatterY[i] * inv;
        curVis *= 0.25 + 0.75 * cellGather;
        if (localT < 0.92) {
          scrambleChance = 0.75 * (1 - localT);
        }
      }

      const d = depth[i];
      x += pxOff * d;
      y += pyOff * d;

      const br = breath[i];
      if (br > 0.01 && motionScale > 0) {
        y -= breathWave * br * 2.8;
        x += ((x - cssW * 0.5) / cssW) * breathWave * br * 3.8;
        curVis += breathWave * br * 0.04;
      }

      const fol = foliage[i];
      if (fol > 0.05 && motionScale > 0) {
        x += Math.sin(t * 1.15 + y * 0.022 + x * 0.015) * fol * 1.35;
      }

      const ey = eye[i];
      let eyeCharOverride = null;
      if (ey > 0.05 && blinkAmt > 0.02) {
        const blinkEffect = ey * blinkAmt;
        curVis *= 1 - blinkEffect * 0.78;
        y += Math.sin(seed[i] * 6.28) * blinkEffect * 1.1;
        if (blinkEffect > 0.35) {
          eyeCharOverride = blinkEffect > 0.68 ? '_' : '-';
        }
      }

      if (hasCursorField) {
        const dx = x - pCanvasX;
        const dy = y - pCanvasY;
        const distSq = dx * dx + dy * dy;
        if (distSq < cursorRadiusSq && distSq > 0.1) {
          const dist = Math.sqrt(distSq);
          const falloff = (1 - dist / cursorRadius) * state.pointerEnergy;
          const push = falloff * falloff * 12 * (0.4 + d * 0.6);
          x += (dx / dist) * push;
          y += (dy / dist) * push;
          extraGlow = Math.max(extraGlow, falloff * 0.8);
          scrambleChance = Math.max(scrambleChance, falloff * 0.6);
          forceColorUpdate = true;
        }
      }

      if (ripple.active) {
        const dx = x - ripple.x;
        const dy = y - ripple.y;
        const dist = Math.hypot(dx, dy);
        const ringDelta = Math.abs(dist - rippleRadius);
        if (ringDelta < 46) {
          const waveStrength = (1 - ringDelta / 46) * rippleFade;
          if (dist > 0.1) {
            x += (dx / dist) * waveStrength * 8.5;
            y += (dy / dist) * waveStrength * 8.5;
          }
          extraGlow = Math.max(extraGlow, waveStrength * 0.9);
          scrambleChance = Math.max(scrambleChance, waveStrength * 0.65);
          forceColorUpdate = true;
        }
      }

      const alpha = clamp((curVis * 1.05 * glyphOpacityWeight) + extraGlow * 0.65, 0, 1) * vignette[i];
      if (alpha < 0.06) continue;

      let ch;
      if (eyeCharOverride) {
        ch = eyeCharOverride;
      } else {
        const glyphTone = clamp(curLum * 0.45 + curVis * 0.55, 0, 1);
        const charIdx = clamp(Math.floor(glyphTone * (charLen - 1)), 0, charLen - 1);
        ch = charset[charIdx];

        const shimmerGate = Math.sin(t * 4.5 + seed[i] * 80);
        if (scrambleChance > 0 && shimmerGate > 1 - scrambleChance * 2.0) {
          const sIdx = Math.floor((seed[i] * 97 + t * 14) % scrambleLen);
          ch = SCRAMBLE_GLYPHS[sIdx];
        } else if (motionScale > 0 && curVis > 0.16 && shimmerGate > 0.982) {
          const altIdx = clamp(charIdx + (seed[i] > 0.5 ? 1 : -1), 1, charLen - 1);
          ch = charset[altIdx];
        }
      }

      if (ch === ' ') continue;

      let nextStyle;
      if (forceColorUpdate && extraGlow > 0.08) {
        const nr = clamp(Math.round(r[i] + (140 - r[i]) * extraGlow * 0.45 + extraGlow * 75), 0, 255);
        const ng = clamp(Math.round(g[i] + (255 - g[i]) * extraGlow * 0.65), 0, 255);
        const nb = clamp(Math.round(b[i] + (175 - b[i]) * extraGlow * 0.45 + extraGlow * 55), 0, 255);
        nextStyle = `rgb(${nr},${ng},${nb})`;
      } else {
        nextStyle = colorCache[i];
      }

      if (nextStyle !== lastFillStyle) {
        ctx.fillStyle = nextStyle;
        lastFillStyle = nextStyle;
      }

      ctx.globalAlpha = clamp(alpha, 0.08, 1);
      ctx.fillText(ch, x, y);
    }

    ctx.globalAlpha = 1;
  }

  function tick(now) {
    const rawDt = (now - state.lastFrameMs) / 1000;
    state.lastFrameMs = now;
    const dt = Math.min(rawDt, 0.05);

    if (!state.isPaused) {
      state.animTime += dt;
      if (state.assembleElapsed < state.assembleDuration) {
        state.assembleElapsed = Math.min(state.assembleDuration, state.assembleElapsed + dt);
      }
      if (state.ripple.active) {
        state.ripple.age += dt;
        if (state.ripple.age >= state.ripple.duration) {
          state.ripple.active = false;
        }
      }
      updateBlink(dt);
      updatePointer(dt);
      renderFrame();
    }

    requestAnimationFrame(tick);
  }

  function handlePointerMove(clientX, clientY, pointerType) {
    const rect = canvas.getBoundingClientRect();
    state.pointerCanvasX = clientX - rect.left;
    state.pointerCanvasY = clientY - rect.top;

    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    state.targetNormX = clamp((clientX / vw) * 2 - 1, -1, 1);
    state.targetNormY = clamp((clientY / vh) * 2 - 1, -1, 1);
    state.pointerActive = true;
    state.lastPointerMoveMs = performance.now();

    if (reticle && pointerType !== 'touch') {
      reticle.style.transform = `translate3d(${clientX - 6}px, ${clientY - 10}px, 0)`;
      reticle.classList.add('visible');
      const overCanvas =
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom;
      reticle.classList.toggle('active', overCanvas);
    }
  }

  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.hud-dock, .terminal-bar, .hud-restore')) return;
    handlePointerMove(e.clientX, e.clientY, e.pointerType);
  });

  stage.addEventListener('pointermove', (e) => {
    handlePointerMove(e.clientX, e.clientY, e.pointerType);
  });

  stage.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') {
      state.pointerActive = false;
    }
  });

  stage.addEventListener('pointercancel', () => {
    state.pointerActive = false;
    if (reticle) reticle.classList.remove('visible', 'active');
  });

  stage.addEventListener('pointerleave', () => {
    state.pointerActive = false;
    if (reticle) reticle.classList.remove('visible', 'active');
  });

  stage.addEventListener('click', (e) => {
    if (e.target.closest('.hud-dock, .terminal-bar, .hud-restore')) return;
    const rect = canvas.getBoundingClientRect();
    state.ripple = {
      active: true,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      age: 0,
      duration: 0.95
    };
    triggerBlink(false);
    if (state.isPaused) renderFrame();
  });

  btnReplay.addEventListener('click', () => {
    state.assembleElapsed = 0;
    if (state.isPaused) togglePlayPause(false);
    announce('Replaying code assembly animation');
  });

  function togglePlayPause(forcePause) {
    const nextPaused = typeof forcePause === 'boolean' ? forcePause : !state.isPaused;
    state.isPaused = nextPaused;
    btnPlayPause.setAttribute('aria-pressed', String(nextPaused));
    iconPause.hidden = nextPaused;
    iconPlay.hidden = !nextPaused;
    labelPlayPause.textContent = nextPaused ? 'Play' : 'Pause';
    liveStatusText.textContent = nextPaused ? 'PAUSED' : 'LIVE';
    announce(nextPaused ? 'Animation paused' : 'Animation resumed');
  }

  btnPlayPause.addEventListener('click', () => togglePlayPause());
  btnBlink.addEventListener('click', () => triggerBlink(false));

  selectPalette.addEventListener('change', (e) => {
    state.palette = e.target.value;
    rebuildAndReplay(false);
    announce(`Palette set to ${e.target.options[e.target.selectedIndex].text}`);
  });

  selectCharset.addEventListener('change', (e) => {
    state.charsetKey = e.target.value;
    if (state.isPaused || state.reducedMotion) renderFrame();
    announce(`Character set changed to ${e.target.options[e.target.selectedIndex].text}`);
  });

  btnFraming.addEventListener('click', () => {
    state.framing = state.framing === 'portrait' ? 'full' : 'portrait';
    const isPortrait = state.framing === 'portrait';
    btnFraming.setAttribute('aria-pressed', String(isPortrait));
    labelFraming.textContent = isPortrait ? 'Portrait Crop' : 'Full Frame';
    rebuildAndReplay(false);
    announce(`Framing set to ${labelFraming.textContent}`);
  });

  if (rangeClarity) {
    rangeClarity.addEventListener('input', (e) => {
      state.clarity = Number(e.target.value) / 100;
      if (state.isPaused || state.reducedMotion) renderFrame();
    });
  }

  rangeDensity.addEventListener('input', (e) => {
    state.density = Number(e.target.value);
    rebuildAndReplay(false);
  });

  function handleImageFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      announce('Please choose a valid image file.');
      return;
    }
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const img = await loadImage(ev.target.result);
        state.sourceImage = img;
        state.isDefaultPhoto = false;
        state.framing = 'full';
        btnFraming.setAttribute('aria-pressed', 'false');
        labelFraming.textContent = 'Full Frame';
        rebuildAndReplay(true);
        announce(`Loaded custom photo: ${file.name}`);
      } catch {
        announce('Could not load that image.');
      }
    };
    reader.readAsDataURL(file);
  }

  inputPhoto.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) handleImageFile(file);
    e.target.value = '';
  });

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    dropOverlay.hidden = false;
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.hidden = true;
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.hidden = true;
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleImageFile(file);
  });

  function saveSnapshot() {
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const octx = out.getContext('2d');
    octx.fillStyle = '#050505';
    octx.fillRect(0, 0, out.width, out.height);
    octx.drawImage(canvas, 0, 0);
    const link = document.createElement('a');
    link.download = `living-code-portrait-${Date.now()}.png`;
    link.href = out.toDataURL('image/png');
    link.click();
    announce('Saved PNG snapshot');
  }

  btnSnapshot.addEventListener('click', saveSnapshot);

  function setHudHidden(hidden) {
    state.hudHidden = hidden;
    document.body.classList.toggle('hud-hidden', hidden);
    btnShowHud.hidden = !hidden;
    if (hidden) btnShowHud.focus();
  }

  btnHideHud.addEventListener('click', () => setHudHidden(true));
  btnShowHud.addEventListener('click', () => setHudHidden(false));

  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) {
      if (e.key === 'Escape') e.target.blur();
      return;
    }

    const key = e.key.toLowerCase();
    if (key === ' ') {
      e.preventDefault();
      togglePlayPause();
    } else if (key === 'r') {
      state.assembleElapsed = 0;
      if (state.isPaused) togglePlayPause(false);
    } else if (key === 'b') {
      triggerBlink(false);
    } else if (key === 'h') {
      setHudHidden(!state.hudHidden);
    } else if (key === 's') {
      saveSnapshot();
    }
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      buildGrid();
      if (state.isPaused || state.reducedMotion) renderFrame();
    }, 120);
  });

  reducedMotionQuery.addEventListener('change', (e) => {
    state.reducedMotion = e.matches;
    if (state.reducedMotion) {
      state.assembleElapsed = state.assembleDuration;
      renderFrame();
    }
  });

  initDefaultPhoto().then(() => {
    state.lastFrameMs = performance.now();
    requestAnimationFrame(tick);
  });
})();
