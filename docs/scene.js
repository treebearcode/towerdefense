// scene.js — Magitech Tower Defense, paper-cutout diorama edition.
// Phaser 3.60 is loaded as a classic script by index.html (window.Phaser).
// One fixed path, 3 towers, 3 enemies, 10 waves. No physics engine:
// enemies walk waypoints and projectiles home in on targets in update().

import {
  CELL_SIZE, COLS, ROWS,
  TOWER_FOOTPRINT_W_CELLS, TOWER_FOOTPRINT_H_CELLS, WIDTH, HEIGHT,
  START_GOLD, START_LIVES, TOTAL_WAVES,
  MAP, TOWERS, ENEMIES, WAVES,
  SPAWN_INTERVAL_MS, WAVE_CLEAR_BONUS,
} from './config.js';

const HUD_H = 56;   // top bar height
const SHOP_H = 150; // bottom shop bar height
const GAME_H = HUD_H + HEIGHT + SHOP_H; // 846

const INK = '#43331f';
const MUTED = '#7a6748';

// Blocked/occupancy grids at CELL_SIZE resolution, flat typed arrays
// for O(1) lookups with no per-check allocation. A tower's footprint
// is an ellipse (48x54px, slightly taller than wide) inside the
// FOOT_W x FOOT_H bounding box whose top-left cell is (fc, fr);
// placement is valid iff every ellipse cell is in bounds, unblocked
// (painted path/cave/castle, from the generated mask) and unoccupied.
// The cut corners are the point: towers can hug path bends and nest
// diagonally where the old square's dead corners blocked them.
// FOOTPRINT_OFFSETS is the precomputed [dc, dr] cell list (cell
// centres inside the ellipse), shared by validity, occupancy
// stamping/clearing and tower picking so all three agree exactly.
const FOOT_W = TOWER_FOOTPRINT_W_CELLS;
const FOOT_H = TOWER_FOOTPRINT_H_CELLS;
const FOOT_W_PX = FOOT_W * CELL_SIZE;
const FOOT_H_PX = FOOT_H * CELL_SIZE;
const FOOTPRINT_OFFSETS = [];
for (let dr = 0; dr < FOOT_H; dr++) {
  for (let dc = 0; dc < FOOT_W; dc++) {
    const nx = (dc + 0.5 - FOOT_W / 2) / (FOOT_W / 2);
    const ny = (dr + 0.5 - FOOT_H / 2) / (FOOT_H / 2);
    if (nx * nx + ny * ny <= 1) FOOTPRINT_OFFSETS.push([dc, dr]);
  }
}
let blockedGrid = new Uint8Array(COLS * ROWS);
let occupancy = new Array(COLS * ROWS).fill(null);

// Generate the blocked mask from the painted background's pixels, so
// a future map needs no offline mask step: sample each cell's pixels
// for bright warm cobble (vs green grass), drop small pale components
// (flowers, mushroom caps), close the mortar gaps between stones,
// fill holes, then dilate by MAP.mask.dilatePx so footprints keep a
// small clearance from the cobble edge (see config).
// Hand-blocked rects (cave, castle) are stamped last.
// rgba is a Uint8ClampedArray of imgW x imgH pixels. All passes are
// O(COLS*ROWS) via integral images / flood fills — 480x320 cells at
// 2px is trivial one-time work at scene create.
export function buildBlockedGrid(rgba, imgW, imgH) {
  const grid = new Uint8Array(COLS * ROWS);
  if (rgba && imgW > 0 && imgH > 0) {
    // Sample: a cell is cobble when at least half its pixels are.
    for (let r = 0; r < ROWS; r++) {
      const y0 = Math.floor(r * imgH / ROWS);
      const y1 = Math.max(y0 + 1, Math.floor((r + 1) * imgH / ROWS));
      for (let c = 0; c < COLS; c++) {
        const x0 = Math.floor(c * imgW / COLS);
        const x1 = Math.max(x0 + 1, Math.floor((c + 1) * imgW / COLS));
        let cobble = 0, total = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * imgW + x) * 4;
            const R = rgba[i], G = rgba[i + 1], B = rgba[i + 2];
            if (R > 215 && G > 190 && R - B > 20 && R - B < 95) cobble++;
            total++;
          }
        }
        if (cobble * 2 >= total) grid[r * COLS + c] = 1;
      }
    }
    dropSmallComponents(grid, MAP.mask.minComponentCells);
    const closeCells = Math.round(MAP.mask.closePx / CELL_SIZE);
    const dilateCells = Math.round(MAP.mask.dilatePx / CELL_SIZE);
    let g = morph(grid, closeCells, true);   // dilate
    g = morph(g, closeCells, false);         // erode -> closing
    fillHoles(g);
    g = morph(g, dilateCells, true);         // clearance from cobbles
    grid.set(g);
  }
  for (const [x, y, w, h] of MAP.mask.blockedRects) {
    const c0 = Math.max(0, Math.floor(x / CELL_SIZE));
    const r0 = Math.max(0, Math.floor(y / CELL_SIZE));
    const c1 = Math.min(COLS, Math.ceil((x + w) / CELL_SIZE));
    const r1 = Math.min(ROWS, Math.ceil((y + h) / CELL_SIZE));
    for (let r = r0; r < r1; r++) {
      for (let c = c0; c < c1; c++) grid[r * COLS + c] = 1;
    }
  }
  return grid;
}

// Morphological dilate/erode with a square (Chebyshev) radius via an
// integral image: dilate sets a cell if any cell in its window is set,
// erode only if every cell in its window is set.
function morph(src, radius, dilate) {
  if (radius <= 0) return src;
  const integral = new Int32Array((COLS + 1) * (ROWS + 1));
  for (let r = 0; r < ROWS; r++) {
    let rowSum = 0;
    for (let c = 0; c < COLS; c++) {
      rowSum += src[r * COLS + c];
      integral[(r + 1) * (COLS + 1) + c + 1] =
        integral[r * (COLS + 1) + c + 1] + rowSum;
    }
  }
  const windowSum = (c, r) => {
    const c0 = Math.max(0, c - radius), r0 = Math.max(0, r - radius);
    const c1 = Math.min(COLS, c + radius + 1), r1 = Math.min(ROWS, r + radius + 1);
    const W = COLS + 1;
    return {
      sum: integral[r1 * W + c1] - integral[r0 * W + c1]
        - integral[r1 * W + c0] + integral[r0 * W + c0],
      area: (c1 - c0) * (r1 - r0),
      full: (2 * radius + 1) * (2 * radius + 1),
    };
  };
  const out = new Uint8Array(COLS * ROWS);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const { sum, area, full } = windowSum(c, r);
      // Erode requires the full window set, so borders erode too.
      out[r * COLS + c] = dilate ? (sum > 0 ? 1 : 0) : (sum === full && area === full ? 1 : 0);
    }
  }
  return out;
}

// Flood-fill helper: visit 4-connected cells matching `value` from
// seeds, marking `seen`; returns the visited cell indices.
function flood(grid, value, seeds, seen = new Uint8Array(COLS * ROWS)) {
  const list = [];
  const stack = [];
  for (const s of seeds) {
    if (grid[s] === value && !seen[s]) { seen[s] = 1; stack.push(s); }
  }
  while (stack.length) {
    const i = stack.pop();
    list.push(i);
    const c = i % COLS, r = (i / COLS) | 0;
    if (c > 0 && grid[i - 1] === value && !seen[i - 1]) { seen[i - 1] = 1; stack.push(i - 1); }
    if (c < COLS - 1 && grid[i + 1] === value && !seen[i + 1]) { seen[i + 1] = 1; stack.push(i + 1); }
    if (r > 0 && grid[i - COLS] === value && !seen[i - COLS]) { seen[i - COLS] = 1; stack.push(i - COLS); }
    if (r < ROWS - 1 && grid[i + COLS] === value && !seen[i + COLS]) { seen[i + COLS] = 1; stack.push(i + COLS); }
  }
  return list;
}

function dropSmallComponents(grid, minCells) {
  const seen = new Uint8Array(COLS * ROWS);
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i] || seen[i]) continue;
    const comp = flood(grid, 1, [i], seen);
    if (comp.length < minCells) {
      for (const j of comp) grid[j] = 0;
    }
  }
}

function fillHoles(grid) {
  const seeds = [];
  for (let c = 0; c < COLS; c++) { seeds.push(c, (ROWS - 1) * COLS + c); }
  for (let r = 0; r < ROWS; r++) { seeds.push(r * COLS, r * COLS + COLS - 1); }
  const outside = new Uint8Array(COLS * ROWS);
  flood(grid, 0, seeds, outside);
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i] && !outside[i]) grid[i] = 1;
  }
}

// Read the loaded background texture's pixels and build the mask.
// Falls back to hand-blocked rects only if sampling is unavailable,
// so the game still runs (path buildable, but playable).
function initBlockedGrid(scene) {
  try {
    const img = scene.textures.get(MAP.backgroundKey).getSourceImage();
    const canvas = document.createElement('canvas');
    canvas.width = img.width; canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, img.width, img.height);
    blockedGrid = buildBlockedGrid(data.data, img.width, img.height);
  } catch (err) {
    console.warn('Blocked-mask sampling failed, using rects only', err);
    blockedGrid = buildBlockedGrid(null, 0, 0);
  }
}
const footprintCenter = (fc, fr) => ({
  x: (fc + FOOT_W / 2) * CELL_SIZE,
  y: HUD_H + (fr + FOOT_H / 2) * CELL_SIZE,
});
function canPlace(fc, fr) {
  if (fc < 0 || fr < 0 || fc + FOOT_W > COLS || fr + FOOT_H > ROWS) return false;
  for (const [dc, dr] of FOOTPRINT_OFFSETS) {
    const i = (fr + dr) * COLS + fc + dc;
    if (blockedGrid[i] || occupancy[i]) return false;
  }
  return true;
}
// Pointer -> footprint top-left, footprint centre snapped to the
// CELL_SIZE grid so the ghost tracks the pointer at half-cell steps.
function pointerFootprint(p) {
  if (p.x < 0 || p.x >= WIDTH || p.y < HUD_H || p.y >= HUD_H + HEIGHT) return null;
  return {
    fc: Math.round(p.x / CELL_SIZE - FOOT_W / 2),
    fr: Math.round((p.y - HUD_H) / CELL_SIZE - FOOT_H / 2),
  };
}
function towerAtPointer(p) {
  const c = Math.floor(p.x / CELL_SIZE);
  const r = Math.floor((p.y - HUD_H) / CELL_SIZE);
  if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return null;
  return occupancy[r * COLS + c];
}
const waypoints = MAP.waypoints.map(([x, y]) => ({ x, y: HUD_H + y }));

const ALL_IMAGES = [
  ...['archer', 'crystal', 'cannon'].flatMap((t) =>
    [1, 2, 3].flatMap((l) => [`${t}-l${l}-idle`, `${t}-l${l}-fire`])),
  ...['goblin', 'skeleton', 'orc'].flatMap((t) =>
    [1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => [`${t}-walk-${n}`, `${t}-side-${n}`])),
  'proj-arrow', 'proj-crystal', 'proj-cannonball', 'coin',
  'ui-btn-green', 'ui-btn-gold',
  'ui-btn-small-blue', 'ui-btn-small-gold',
  'ui-icon-coin', 'ui-icon-heart', 'ui-icon-skull', 'ui-icon-star',
  'ui-icon-swords', 'ui-icon-shield',
  'ui-card-blue', 'ui-card-gold', 'ui-card-selected',
  'ui-banner', 'ui-btn-play', 'ui-btn-pause',
  'fx-poof', 'fx-heart', 'fx-coinburst', 'fx-upgrade', 'fx-explosion', 'fx-heal',
];

// Tower display sizes are set from measured sprite content boxes
// (all frames are 256x256, content bottom at y=248). Sizes target a
// content height of ~47/51/54px at L1/L2/L3 so the tower body fits
// inside its 54px footprint: the archer is drawn much smaller at L1
// than L3 in its sheet (content 115px vs 240px tall), so its display
// size shrinks per level while crystal/cannon (240px content at every
// level) grow. Cannon fire content is much narrower than idle (mostly
// muzzle flash), so fire sizes match the idle frame's base width —
// the body does not shrink when firing; only the flash reaches higher.
const TOWER_DISPLAY = {
  archer: { idle: [105, 73, 57], fire: [105, 73, 57] },
  crystal: { idle: [51, 54, 57], fire: [51, 54, 57] },
  cannon: { idle: [51, 54, 57], fire: [72, 69, 68] },
};
const towerSize = (type, level, state = 'idle') => TOWER_DISPLAY[type][state][level - 1];
// Towers anchor by their base (content bottom, y=248/256) near the
// bottom of the build cell instead of centre-anchoring, which spilled
// the taller crystal/cannon sprites half onto the row above.
const TOWER_ORIGIN_Y = 248 / 256;
const TOWER_BASE_DY = FOOT_H_PX / 2 - 2; // base offset below footprint centre

export function startTowerDefense() {
  if (typeof Phaser === 'undefined') return false;
  if (window.__tdBooted) return true;
  window.__tdBooted = true;

  const config = {
    type: Phaser.AUTO,
    backgroundColor: '#e9e2c8',
    scale: {
      mode: Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      parent: 'game',
      width: WIDTH,
      height: GAME_H,
    },
    scene: { preload, create, update },
  };
  new Phaser.Game(config);
  return true;
}

function preload() {
  for (const key of ALL_IMAGES) {
    this.load.image(key, `assets/${key}.png`);
  }
  this.load.image(MAP.backgroundKey, MAP.backgroundPath);
}

let gold, lives, wave, waveActive, spawnQueue, spawnTimer, kills;
let enemies, towers, projectiles, selectedShop, selectedTower, ghost, rangeCircle;
let hudGold, hudLives, hudWave, startBtn, speedBtn;
let pauseBtn, cardHighlights, cardParts, waveBannerImg, waveBannerText;
let tipPanel, infoPanel, infoMsg = '', sceneRef = null, pauseMenu;
let cellHighlight, ghostClearing, paused, speedMult, gameOver, lastGhostKey = '';

function create() {
  sceneRef = this;
  gold = START_GOLD; lives = START_LIVES; wave = 0; kills = 0;
  infoMsg = '';
  waveActive = false; spawnQueue = []; spawnTimer = 0;
  enemies = []; towers = []; projectiles = [];
  occupancy = new Array(COLS * ROWS).fill(null);
  selectedShop = null; selectedTower = null;
  paused = false; speedMult = 1; gameOver = false;

  initBlockedGrid(this);
  drawMap(this);
  drawHud(this);
  drawShop(this);
  // Pause menu overlay (built on open by refreshPauseMenu), hidden
  // until paused. The board stays visible behind its translucent dim.
  pauseMenu = this.add.container(0, 0).setVisible(false).setDepth(400);

  // Wave-start banner, hidden until a wave starts.
  waveBannerImg = this.add.image(WIDTH / 2, HUD_H + 96, 'ui-banner')
    .setDisplaySize(360, 141).setVisible(false).setDepth(150);
  waveBannerText = this.add.text(WIDTH / 2, HUD_H + 92, '', {
    fontSize: '30px', fontStyle: 'bold', color: INK,
  }).setOrigin(0.5).setVisible(false).setDepth(151);

  // Ghost preview + range circle for the tower about to be placed.
  // Ghost anchors by its base exactly like a placed tower, and
  // previews the paper clearing the tower will sit on.
  ghost = this.add.sprite(0, 0, 'archer-l1-idle').setVisible(false).setAlpha(0.65).setDepth(90);
  ghost.setOrigin(0.5, TOWER_ORIGIN_Y);
  ghostClearing = this.add.graphics().setVisible(false).setAlpha(0.75).setDepth(87);
  rangeCircle = this.add.circle(0, 0, 150, 0x5b8c5a, 0.10)
    .setStrokeStyle(2, 0x5b8c5a, 0.75).setVisible(false).setDepth(89);
  // Footprint highlight, shown only while placing: the true ellipse,
  // so the ghost shows exactly the ground the tower will claim.
  cellHighlight = this.add.ellipse(0, 0, FOOT_W_PX, FOOT_H_PX, 0xffffff, 0.18)
    .setStrokeStyle(2, 0xffffff, 0.8).setVisible(false).setDepth(88);

  this.input.on('pointermove', (p) => {
    if (!selectedShop || paused) return;
    const fp = pointerFootprint(p);
    if (!fp) {
      lastGhostKey = '';
      ghost.setVisible(false); rangeCircle.setVisible(false);
      cellHighlight.setVisible(false); ghostClearing.setVisible(false); return;
    }
    // At 2px snap the footprint changes constantly while moving, but
    // repeat events at the same cell (and the clearing redraw) are
    // skipped; canPlace itself is ~508 early-exit array reads.
    const key = `${selectedShop}:${fp.fc},${fp.fr}`;
    if (key === lastGhostKey) return;
    lastGhostKey = key;
    const { x, y } = footprintCenter(fp.fc, fp.fr);
    const ok = canPlace(fp.fc, fp.fr);
    cellHighlight.setPosition(x, y).setVisible(true)
      .setFillStyle(ok ? 0xffffff : 0xff5555, 0.18)
      .setStrokeStyle(2, ok ? 0xffffff : 0xff5555, 0.8);
    ghostClearing.clear().setPosition(x, y + 1).setVisible(ok);
    if (ok) drawClearingShape(ghostClearing, fp.fc * 7.3 + fp.fr * 13.1);
    ghost.setPosition(x, y + TOWER_BASE_DY).setVisible(true);
    ghost.setTint(ok ? 0xffffff : 0xff8888);
    rangeCircle.setPosition(x, y).setRadius(TOWERS[selectedShop].range).setVisible(true);
  });

  this.input.on('pointerdown', (p) => {
    if (gameOver || paused) return;
    const fp = pointerFootprint(p);
    if (!fp) return;
    if (selectedShop) {
      if (towerAtPointer(p)) { setInfo('That spot already has a tower.'); return; }
      if (!canPlace(fp.fc, fp.fr)) {
        setInfo('Cannot build there — path, castle or another tower in the way.');
        return;
      }
      placeTower(this, fp.fc, fp.fr);
      return;
    }
    selectTower(towerAtPointer(p));
  });

  this.input.keyboard.on('keydown-SPACE', () => startWave(this));
  this.input.keyboard.on('keydown-P', () => togglePause(this));
  this.input.keyboard.on('keydown-ESC', () => {
    if (paused) { togglePause(this); return; }
    selectedShop = null; selectTower(null); updateCardHighlights(); hideShopTip();
    ghost.setVisible(false); rangeCircle.setVisible(false);
    cellHighlight.setVisible(false); ghostClearing.setVisible(false);
  });
  updateHud();
}

function drawMap(scene) {
  // One continuous painted paper diorama: grass field, cobble path
  // ribbon, cave and castle in a single image (no per-tile terrain).
  scene.add.image(0, HUD_H, MAP.backgroundKey).setOrigin(0)
    .setDisplaySize(WIDTH, HEIGHT).setDepth(0);
  // No grid overlay: at 2px placement a grid would be solid fill, and
  // even a coarse reference grid would mislead now that towers place
  // at near-free offsets. While placing, the footprint highlight,
  // clearing ghost and range circle show exactly where a tower lands.
}

// Opaque torn-paper patch under a placed tower, covering the tower's
// whole footprint bounding box (54x54) over the painted scenery, so a tower
// built on a painted tree/rock reads as set into a ripped-out piece
// of the diorama instead of pasted over it with canopy showing
// underneath. Layered torn squares in map-grass colours: darker rim,
// main fill, lighter worn centre. Edge jitter is seeded per placement
// so neighbouring patches are not identical stamps.
function drawClearingShape(g, seed) {
  let s = Math.floor(seed * 1000) + 12345;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  // Torn square: points walked around the perimeter of a half-size
  // square, each jittered in/out so the edge reads hand-ripped.
  const patch = (half, dy, color, alpha, jitter) => {
    const pts = [];
    const per = 7; // points per edge
    const edge = (x0, y0, x1, y1) => {
      for (let i = 0; i < per; i++) {
        const t = i / per;
        pts.push({
          x: x0 + (x1 - x0) * t + (rand() - 0.5) * jitter,
          y: dy + y0 + (y1 - y0) * t + (rand() - 0.5) * jitter,
        });
      }
    };
    edge(-half, -half, half, -half);
    edge(half, -half, half, half);
    edge(half, half, -half, half);
    edge(-half, half, -half, -half);
    g.fillStyle(color, alpha).fillPoints(pts, true);
  };
  patch(FOOT_H_PX / 2 + 2, 3, 0x5c7038, 1, 5);      // darker rim / paper edge
  patch(FOOT_H_PX / 2, 0, 0x93a45f, 1, 5);          // main cleared grass
  patch(FOOT_H_PX / 2 - 9, 2, 0xa3b26e, 0.85, 6);   // lighter worn centre
  patch(13, 8, 0x8a9a58, 0.7, 5);                 // small darker patch
}

function makeClearing(scene, fc, fr) {
  const { x, y } = footprintCenter(fc, fr);
  const g = scene.add.graphics().setPosition(x, y + 1).setDepth(10 + fr * CELL_SIZE / 32);
  drawClearingShape(g, fc * 7.3 + fr * 13.1);
  return g;
}

// Clean paper panel drawn in code: drop shadow, cream fill and a
// consistent border on every side (the old sprite panels had baked-in
// slot boxes that text and icons never lined up with).
function panelGraphics(scene, w, h) {
  const g = scene.add.graphics();
  g.fillStyle(0x43331f, 0.28).fillRoundedRect(4, 5, w, h, 10);
  g.fillStyle(0xf6ead0, 1).fillRoundedRect(0, 0, w, h, 10);
  g.lineStyle(3, 0x8a6d3b, 1).strokeRoundedRect(1.5, 1.5, w - 3, h - 3, 9);
  g.lineStyle(1, 0xc9a86a, 0.7).strokeRoundedRect(6, 6, w - 12, h - 12, 7);
  return g;
}

const shotsPerSec = (def) => (1000 / def.rate).toFixed(1);
const towerDamage = (def, level) => Math.round(def.damage * def.damageMult[level - 1]);

// One stat row: icon centred in its own small box, label and value to
// the right of the box — text never overlaps the box or the icon.
function statRow(scene, x, y, iconKey, label, value, valueDx = 118) {
  const parts = [];
  const box = scene.add.graphics();
  box.fillStyle(0xeadfc2, 1).fillRoundedRect(x, y - 13, 26, 26, 6);
  box.lineStyle(1.5, 0x8a6d3b, 0.9).strokeRoundedRect(x, y - 13, 26, 26, 6);
  parts.push(box);
  parts.push(scene.add.image(x + 13, y, iconKey).setDisplaySize(19, 19));
  parts.push(scene.add.text(x + 34, y, label, {
    fontSize: '13px', color: MUTED,
  }).setOrigin(0, 0.5));
  parts.push(scene.add.text(x + valueDx, y, value, {
    fontSize: '14px', fontStyle: 'bold', color: INK,
  }).setOrigin(0, 0.5));
  return parts;
}

function drawHud(scene) {
  const g = scene.add.graphics().setDepth(100);
  g.fillStyle(0xf6ead0, 1).fillRect(0, 0, WIDTH, HUD_H);
  g.fillStyle(0x8a6d3b, 1).fillRect(0, HUD_H - 4, WIDTH, 4);

  scene.add.image(30, HUD_H / 2, 'ui-icon-shield').setDisplaySize(36, 36).setDepth(101);
  scene.add.text(56, 8, 'Magitech Tower Defense', {
    fontSize: '19px', fontStyle: 'bold', color: INK,
  }).setDepth(101);
  scene.add.text(57, 34, 'paper diorama edition', {
    fontSize: '12px', color: MUTED,
  }).setDepth(101);

  // Stat slots: paper pill, icon, number — each in its own slot with
  // room to spare so nothing can bleed into its neighbour.
  const slot = (cx, w, pill, icon, iconSize) => {
    scene.add.image(cx, HUD_H / 2, pill).setDisplaySize(w, 42).setDepth(101);
    scene.add.image(cx - w / 2 + 26, HUD_H / 2, icon).setDisplaySize(iconSize, iconSize).setDepth(102);
    return scene.add.text(cx - w / 2 + 48, HUD_H / 2, '', {
      fontSize: '19px', fontStyle: 'bold', color: INK,
    }).setOrigin(0, 0.5).setDepth(102);
  };
  hudGold = slot(398, 128, 'ui-btn-small-gold', 'ui-icon-coin', 30);
  hudLives = slot(540, 128, 'ui-btn-small-gold', 'ui-icon-heart', 30);
  hudWave = slot(688, 164, 'ui-btn-small-blue', 'ui-icon-skull', 28);

  // Round pause/play and speed buttons; the sprites carry their own
  // symbols, the speed number is drawn on its button.
  pauseBtn = scene.add.image(830, HUD_H / 2, 'ui-btn-pause').setDisplaySize(42, 42)
    .setDepth(101).setInteractive({ useHandCursor: true })
    .on('pointerdown', () => togglePause(scene));
  scene.add.image(888, HUD_H / 2, 'ui-btn-small-blue').setDisplaySize(46, 46)
    .setDepth(101).setInteractive({ useHandCursor: true })
    .on('pointerdown', () => cycleSpeed(scene));
  speedBtn = scene.add.text(888, HUD_H / 2, '1x', {
    fontSize: '16px', fontStyle: 'bold', color: INK,
  }).setOrigin(0.5).setDepth(102);
}

// A sprite-backed button at the sprite's natural aspect: background
// image, label and optional sub-line drawn on top, optional icon.
function makeButton(scene, cx, cy, w, h, bgKey, labelText, subText, onTap, iconKey) {
  const bg = scene.add.image(cx, cy, bgKey).setDisplaySize(w, h).setDepth(101)
    .setInteractive({ useHandCursor: true }).on('pointerdown', onTap);
  const tx = cx + (iconKey ? 16 : 0);
  const label = scene.add.text(tx, cy - (subText ? 13 : 0), labelText, {
    fontSize: '21px', fontStyle: 'bold', color: INK,
  }).setOrigin(0.5).setDepth(102);
  const sub = subText
    ? scene.add.text(tx, cy + 17, subText, { fontSize: '14px', color: '#5d4a2a' })
      .setOrigin(0.5).setDepth(102)
    : null;
  const icon = iconKey
    ? scene.add.image(cx - w / 2 + 34, cy, iconKey).setDisplaySize(36, 36).setDepth(102)
    : null;
  return {
    bg, label, sub, icon,
    setVisible(v) { [bg, label, sub, icon].forEach((o) => o && o.setVisible(v)); },
  };
}

function drawShop(scene) {
  const shopY = HUD_H + HEIGHT;
  const g = scene.add.graphics().setDepth(100);
  g.fillStyle(0xf6ead0, 1).fillRect(0, shopY, WIDTH, SHOP_H);
  g.fillStyle(0x8a6d3b, 1).fillRect(0, shopY, WIDTH, 4);

  // Hover tooltip: a code-drawn paper panel above the shop, rebuilt per
  // card (see showShopTip). Name, role and stats live here, never on
  // the card itself.
  tipPanel = scene.add.container(0, 0).setVisible(false).setDepth(200);

  const cardFrames = { archer: 'ui-card-blue', crystal: 'ui-card-blue', cannon: 'ui-card-gold' };
  cardHighlights = {};
  cardParts = {};
  Object.keys(TOWERS).forEach((type, i) => {
    const def = TOWERS[type];
    const cx = 74 + i * 116;
    const cy = shopY + SHOP_H / 2;
    // Green selected frame peeks out behind the chosen card.
    cardHighlights[type] = scene.add.image(cx, cy, 'ui-card-selected')
      .setDisplaySize(104, 151).setVisible(false).setDepth(101);
    const frame = scene.add.image(cx, cy, cardFrames[type])
      .setDisplaySize(92, 141).setDepth(102)
      .setInteractive({ useHandCursor: true });
    const iconSize = { archer: 120, crystal: 76, cannon: 78 }[type];
    const icon = scene.add.image(cx, cy - 20, `${type}-l1-idle`)
      .setDisplaySize(iconSize, iconSize).setDepth(103);
    const coinIcon = scene.add.image(cx - 24, cy + 52, 'ui-icon-coin')
      .setDisplaySize(20, 20).setDepth(103);
    const cost = scene.add.text(cx - 10, cy + 52, `$${def.cost}`, {
      fontSize: '17px', fontStyle: 'bold', color: INK,
    }).setOrigin(0, 0.5).setDepth(103);
    cardParts[type] = [frame, icon, coinIcon, cost];
    frame.on('pointerover', () => { if (!paused) showShopTip(type, cx, shopY); });
    frame.on('pointerout', () => hideShopTip());
    frame.on('pointerdown', () => {
      if (paused || gameOver) return;
      hideShopTip();
      selectedShop = selectedShop === type ? null : type;
      selectTower(null);
      updateCardHighlights();
      lastGhostKey = '';
      if (selectedShop) {
        ghost.setTexture(`${type}-l1-idle`)
          .setDisplaySize(towerSize(type, 1), towerSize(type, 1));
        setInfo(`Placing ${def.name} — click a free grass spot. Esc to cancel.`);
      } else {
        ghost.setVisible(false);
        rangeCircle.setVisible(false);
        cellHighlight.setVisible(false);
        ghostClearing.setVisible(false);
        setInfo('');
      }
    });
  });

  // Centre info panel: instructions by default, the selected tower's
  // stats + upgrade button when a placed tower is clicked. Rebuilt by
  // refreshInfoPanel() in the same clean panel style as the tooltip.
  infoPanel = scene.add.container(360, shopY + 12).setDepth(101);
  refreshInfoPanel();

  startBtn = makeButton(scene, 798, shopY + 66, 220, 128, 'ui-btn-green',
    'Start Wave', '', () => startWave(scene), 'ui-icon-swords');
  scene.add.text(798, shopY + 138, 'Space: wave · P: pause · Esc: cancel', {
    fontSize: '12px', color: MUTED,
  }).setOrigin(0.5).setDepth(101);
}

function updateCardHighlights() {
  if (!cardHighlights) return;
  for (const [type, img] of Object.entries(cardHighlights)) {
    img.setVisible(type === selectedShop);
  }
}

function showShopTip(type, cx, shopY) {
  if (!tipPanel || !sceneRef) return;
  const def = TOWERS[type];
  const rows = [
    ['ui-icon-swords', 'Damage', `${def.damage}`],
    ['ui-icon-star', 'Fire rate', `${shotsPerSec(def)}/s`],
    ['ui-icon-shield', 'Range', `${def.range}`],
  ];
  if (def.aoe > 0) rows.push(['fx-explosion', 'Splash', `${def.aoe} radius`]);
  rows.push(['ui-icon-coin', 'Cost', `$${def.cost}`]);
  const w = 284;
  // Measured layout: create the text first, read its actual wrapped
  // height, and stack each block below the previous one. The old
  // fixed offsets assumed a 2-line description, so the crystal/cannon
  // 3rd line landed behind the first stat row's icon box.
  const name = sceneRef.add.text(16, 12, def.name, {
    fontSize: '19px', fontStyle: 'bold', color: INK,
  });
  const role = sceneRef.add.text(16, 12 + name.height + 4, def.role, {
    fontSize: '14px', fontStyle: 'bold', color: '#8a6d1f',
    wordWrap: { width: w - 32 },
  });
  const desc = sceneRef.add.text(16, role.y + role.height + 4, def.desc, {
    fontSize: '12.5px', color: '#5d4a2a', wordWrap: { width: w - 32 },
  });
  const firstRowY = desc.y + desc.height + 18;
  const h = firstRowY + (rows.length - 1) * 30 + 28;
  tipPanel.removeAll(true);
  tipPanel.add(panelGraphics(sceneRef, w, h));
  tipPanel.add([name, role, desc]);
  rows.forEach(([icon, label, value], i) => {
    statRow(sceneRef, 16, firstRowY + i * 30, icon, label, value)
      .forEach((o) => tipPanel.add(o));
  });
  const x = Math.max(8, Math.min(WIDTH - w - 8, cx - w / 2));
  const y = Math.max(HUD_H + 8, shopY - h - 10);
  tipPanel.setPosition(x, y).setVisible(true);
}

function hideShopTip() {
  if (tipPanel) tipPanel.setVisible(false);
}

// Code-drawn panel button (upgrade / sell / pause menu): rounded
// rect, optional icon, centred label, invisible hit area on top.
function panelButton(scene, x, y, w, h, label, fill, enabled, onTap, iconKey) {
  const parts = [];
  const g = scene.add.graphics();
  g.fillStyle(enabled ? fill : 0xb8a888, 1).fillRoundedRect(x, y, w, h, 8);
  g.lineStyle(2, 0x8a6d3b, 1).strokeRoundedRect(x, y, w, h, 8);
  parts.push(g);
  if (iconKey) {
    parts.push(scene.add.image(x + 24, y + h / 2, iconKey)
      .setDisplaySize(24, 24).setAlpha(enabled ? 1 : 0.5));
  }
  parts.push(scene.add.text(x + w / 2 + (iconKey ? 12 : 0), y + h / 2, label, {
    fontSize: '15px', fontStyle: 'bold', color: INK,
  }).setOrigin(0.5).setAlpha(enabled ? 1 : 0.55));
  const hit = scene.add.rectangle(x + w / 2, y + h / 2, w, h, 0xffffff, 0)
    .setInteractive({ useHandCursor: true });
  hit.on('pointerdown', onTap);
  parts.push(hit);
  return parts;
}

// Centre-bottom panel. Three states: selected placed tower (stats,
// next-level preview, upgrade + sell buttons), placing a tower, and
// default instructions. Status messages land in the footer line.
// Layout is measured: blocks stack by their actual wrapped height and
// the panel auto-sizes, bottom-anchored in the shop bar (growing
// upward over the board edge if a long status needs the room) — the
// old fixed height let 2-line statuses spill past the panel bottom.
function refreshInfoPanel() {
  if (!infoPanel || !sceneRef) return;
  const scene = sceneRef;
  const w = 316;
  const parts = [];
  let y = 10;
  const addText = (text, style, dy = 4) => {
    const t = scene.add.text(16, y, text, style);
    parts.push(t);
    y += t.height + dy;
    return t;
  };
  const titleStyle = { fontSize: '17px', fontStyle: 'bold', color: INK };
  const bodyStyle = {
    fontSize: '13px', color: '#5d4a2a', wordWrap: { width: w - 32 },
  };
  const statusStyle = {
    fontSize: '12px', color: MUTED, wordWrap: { width: w - 32 },
  };

  if (selectedTower) {
    const t = selectedTower;
    const def = TOWERS[t.type];
    addText(`${def.name} · Lv ${t.level}/3`, titleStyle, 2);
    addText(def.role, {
      fontSize: '12.5px', fontStyle: 'bold', color: '#8a6d1f',
      wordWrap: { width: w - 32 },
    }, 6);
    const dmgNow = towerDamage(def, t.level);
    const dmgText = t.level < 3
      ? `${dmgNow} → ${towerDamage(def, t.level + 1)}`
      : `${dmgNow} (max)`;
    statRow(scene, 16, y + 13, 'ui-icon-swords', 'Damage', dmgText, 88)
      .forEach((o) => parts.push(o));
    statRow(scene, 168, y + 13, 'ui-icon-shield', 'Range', `${def.range}`, 82)
      .forEach((o) => parts.push(o));
    y += 34;
    const refund = sellRefund(t);
    if (t.level < 3) {
      const cost = def.upgradeCost[t.level - 1];
      panelButton(scene, 16, y, 176, 30,
        `Upgrade Lv${t.level + 1} — $${cost}`, 0xd9a441, gold >= cost,
        () => upgradeSelected(scene), 'fx-upgrade')
        .forEach((o) => parts.push(o));
    } else {
      const maxText = scene.add.text(16, y + 15, 'Max level', {
        fontSize: '14px', fontStyle: 'bold', color: MUTED,
      }).setOrigin(0, 0.5);
      parts.push(maxText);
    }
    panelButton(scene, 200, y, 100, 30,
      `Sell +$${refund}`, 0xc9d6a3, true,
      () => sellSelected(scene), 'ui-icon-coin')
      .forEach((o) => parts.push(o));
    y += 36;
    if (infoMsg && !infoMsg.startsWith('Placing')) addText(infoMsg, statusStyle, 0);
  } else if (selectedShop) {
    const def = TOWERS[selectedShop];
    addText(`Placing ${def.name}`, titleStyle);
    addText(`${def.role}. Click a free grass spot to build ($${def.cost}). Esc cancels.`, bodyStyle, 6);
    if (infoMsg && !infoMsg.startsWith('Placing')) addText(infoMsg, statusStyle, 0);
  } else {
    addText('Build & defend', titleStyle);
    addText('Pick a tower card, then click a grass spot. Hover a card for its role and stats. Click a placed tower to upgrade or sell it.', bodyStyle, 6);
    if (infoMsg) addText(infoMsg, statusStyle, 0);
  }

  const h = y + 10;
  infoPanel.removeAll(true);
  infoPanel.add(panelGraphics(scene, w, h));
  parts.forEach((o) => infoPanel.add(o));
  infoPanel.setPosition(358, HUD_H + HEIGHT + SHOP_H - 8 - h);
}

function updateHud() {
  hudGold.setText(`${gold}`);
  hudLives.setText(`${lives}`);
  hudWave.setText(`Wave ${wave}/${TOTAL_WAVES}`);
  if (selectedTower) refreshInfoPanel();
  // Dim cards the player cannot afford right now.
  if (cardParts) {
    for (const [type, parts] of Object.entries(cardParts)) {
      const alpha = gold >= TOWERS[type].cost ? 1 : 0.45;
      parts.forEach((o) => o.setAlpha(alpha));
    }
  }
}

function setInfo(msg) {
  infoMsg = msg;
  refreshInfoPanel();
}

// Speed cycles 1x -> 2x -> 4x; HUD button and pause menu share this
// so the two labels never disagree.
function cycleSpeed(scene) {
  speedMult = speedMult === 1 ? 2 : speedMult === 2 ? 4 : 1;
  if (speedBtn) speedBtn.setText(`${speedMult}x`);
  if (paused) refreshPauseMenu(scene);
}

function togglePause(scene) {
  if (gameOver) return;
  paused = !paused;
  pauseBtn.setTexture(paused ? 'ui-btn-play' : 'ui-btn-pause');
  if (paused) {
    scene.tweens.pauseAll();
    hideShopTip();
    ghost.setVisible(false); rangeCircle.setVisible(false);
    cellHighlight.setVisible(false); ghostClearing.setVisible(false);
    refreshPauseMenu(scene);
    pauseMenu.setVisible(true);
  } else {
    scene.tweens.resumeAll();
    pauseMenu.setVisible(false);
    if (selectedTower) selectTower(selectedTower);
  }
  setInfo(paused ? 'Paused.' : '');
}

// Pause menu: translucent dim over the whole game so the map, towers
// and enemies stay visible behind it, with a paper panel for Resume /
// Restart / speed and the run stats. Rebuilt on open (and on speed
// change) so the numbers are always current. Input behind it is
// blocked: board clicks, shop cards and Start Wave all check `paused`.
function refreshPauseMenu(scene) {
  if (!pauseMenu) return;
  pauseMenu.removeAll(true);
  const dim = scene.add.rectangle(0, 0, WIDTH, GAME_H, 0x2f4423, 0.45)
    .setOrigin(0).setInteractive();
  pauseMenu.add(dim);
  const w = 340;
  const h = 330;
  const x = (WIDTH - w) / 2;
  const y = (GAME_H - h) / 2;
  const panel = panelGraphics(scene, w, h).setPosition(x, y).setAlpha(0.97);
  pauseMenu.add(panel);
  const cx = WIDTH / 2;
  pauseMenu.add(scene.add.text(cx, y + 34, 'Paused', {
    fontSize: '30px', fontStyle: 'bold', color: INK,
  }).setOrigin(0.5));
  const stats = [
    `Wave ${wave}/${TOTAL_WAVES}`,
    `Gold $${gold} · Lives ${lives}`,
    `Enemies defeated ${kills}`,
    `Towers standing ${towers.length}`,
  ];
  stats.forEach((line, i) => {
    pauseMenu.add(scene.add.text(cx, y + 76 + i * 24, line, {
      fontSize: '16px', color: '#5d4a2a',
    }).setOrigin(0.5));
  });
  const btnY = y + 186;
  panelButton(scene, cx - 120, btnY, 240, 40, 'Resume', 0x9dbb6a, true,
    () => togglePause(scene), 'ui-btn-play')
    .forEach((o) => pauseMenu.add(o));
  panelButton(scene, cx - 120, btnY + 52, 240, 40,
    `Speed: ${speedMult}x`, 0xeadfc2, true,
    () => cycleSpeed(scene))
    .forEach((o) => pauseMenu.add(o));
  panelButton(scene, cx - 120, btnY + 104, 240, 40, 'Restart run', 0xd9a441, true,
    () => { scene.tweens.resumeAll(); scene.scene.restart(); })
    .forEach((o) => pauseMenu.add(o));
}

function spawnFx(scene, x, y, key, size, tint) {
  const fx = scene.add.image(x, y, key).setDisplaySize(size, size).setDepth(80);
  if (tint) fx.setTint(tint);
  scene.tweens.add({
    targets: fx, scaleX: fx.scaleX * 1.35, scaleY: fx.scaleY * 1.35,
    alpha: 0, duration: 420, ease: 'Quad.easeOut',
    onComplete: () => fx.destroy(),
  });
  return fx;
}

function placeTower(scene, fc, fr) {
  const def = TOWERS[selectedShop];
  hideShopTip();
  if (gold < def.cost) { setInfo(`Not enough gold for ${def.name} ($${def.cost}).`); return; }
  gold -= def.cost;
  const { x, y } = footprintCenter(fc, fr);
  const size = towerSize(selectedShop, 1);
  // Opaque paper clearing over the painted scenery, then the
  // contact-shadow disc, then the tower base-anchored near the
  // bottom of its footprint so the body stays inside it.
  const clearing = makeClearing(scene, fc, fr);
  const shadow = scene.add.ellipse(x, y + 20, 44, 13, 0x24351c, 0.38)
    .setDepth(18 + fr * CELL_SIZE / 32);
  const sprite = scene.add.sprite(x, y + TOWER_BASE_DY, `${selectedShop}-l1-idle`)
    .setDisplaySize(size, size).setOrigin(0.5, TOWER_ORIGIN_Y).setDepth(20 + fr * CELL_SIZE / 32);
  const tower = {
    type: selectedShop, level: 1, c: fc, r: fr, x, y,
    sprite, shadow, clearing, lastShot: 0, invested: def.cost,
  };
  for (const [dc, dr] of FOOTPRINT_OFFSETS) {
    occupancy[(fr + dr) * COLS + fc + dc] = tower;
  }
  towers.push(tower);
  lastGhostKey = ''; // occupancy changed under the ghost
  spawnFx(scene, x, y + 10, 'fx-poof', 52);
  updateHud();
  setInfo(`${def.name} placed. Click it to upgrade.`);
}

function selectTower(tower) {
  selectedTower = tower;
  if (tower) {
    const def = TOWERS[tower.type];
    rangeCircle.setPosition(tower.x, tower.y).setRadius(def.range).setVisible(true);
  } else {
    rangeCircle.setVisible(false);
  }
  refreshInfoPanel();
}

function upgradeSelected(scene) {
  if (!selectedTower) return;
  const tower = selectedTower;
  const def = TOWERS[tower.type];
  if (tower.level >= 3) return;
  const cost = def.upgradeCost[tower.level - 1];
  if (gold < cost) { setInfo(`Not enough gold to upgrade ($${cost}).`); return; }
  gold -= cost;
  tower.invested += cost;
  tower.level += 1;
  const size = towerSize(tower.type, tower.level);
  tower.sprite.setTexture(`${tower.type}-l${tower.level}-idle`).setDisplaySize(size, size);
  spawnFx(scene, tower.x, tower.y - 18, 'fx-upgrade', 46);
  updateHud();
  selectTower(tower);
  setInfo(`${def.name} upgraded to Lv${tower.level}.`);
}

// Sell refunds 70% of everything invested in the tower (build +
// upgrades), so repositioning costs something but is never a trap.
const sellRefund = (tower) => Math.floor(tower.invested * 0.7);

function sellSelected(scene) {
  if (!selectedTower || paused) return;
  const tower = selectedTower;
  const def = TOWERS[tower.type];
  const refund = sellRefund(tower);
  gold += refund;
  for (const [dc, dr] of FOOTPRINT_OFFSETS) {
    const i = (tower.r + dr) * COLS + tower.c + dc;
    if (occupancy[i] === tower) occupancy[i] = null;
  }
  towers = towers.filter((t) => t !== tower);
  lastGhostKey = '';
  spawnFx(scene, tower.x, tower.y, 'fx-poof', 56);
  spawnFx(scene, tower.x, tower.y - 8, 'fx-coinburst', 48);
  tower.sprite.destroy();
  tower.shadow.destroy();
  tower.clearing.destroy();
  selectedTower = null;
  rangeCircle.setVisible(false);
  updateHud();
  setInfo(`${def.name} sold for $${refund}. The spot is free to rebuild.`);
}

function startWave(scene) {
  if (gameOver || waveActive || paused) return;
  hideShopTip();
  if (wave >= TOTAL_WAVES) return;
  wave += 1;
  waveActive = true;
  startBtn.label.setText(`Wave ${wave}…`);
  [startBtn.bg, startBtn.label, startBtn.icon].forEach((o) => o && o.setAlpha(0.55));
  spawnQueue = [];
  for (const [type, count] of WAVES[wave - 1]) {
    for (let i = 0; i < count; i++) spawnQueue.push(type);
  }
  spawnTimer = 0;
  updateHud();
  setInfo(`Wave ${wave} — ${spawnQueue.length} enemies incoming.`);
  waveBannerText.setText(`Wave ${wave}`);
  waveBannerImg.setVisible(true).setAlpha(1);
  waveBannerText.setVisible(true).setAlpha(1);
  scene.tweens.add({
    targets: [waveBannerImg, waveBannerText], alpha: 0, duration: 900, delay: 700,
    onComplete: () => { waveBannerImg.setVisible(false); waveBannerText.setVisible(false); },
  });
}

function spawnEnemy(scene, type) {
  const def = ENEMIES[type];
  const hpScale = 1 + 0.25 * (wave - 1);
  const hp = Math.round(def.hp * hpScale);
  const start = waypoints[0];
  const size = def.displaySize;
  const shadow = scene.add.ellipse(start.x, start.y + size * 0.26, size * 0.72, 14, 0x24351c, 0.40);
  const sprite = scene.add.sprite(start.x, start.y, `${def.sidePrefix}1`)
    .setDisplaySize(size, size).setOrigin(0.5, 0.72);
  const hpW = Math.round(size * 0.6);
  const hpBg = scene.add.rectangle(start.x, start.y - size * 0.66, hpW + 2, 7, 0x43331f, 0.85);
  const hpFg = scene.add.rectangle(start.x, start.y - size * 0.66, hpW, 5, 0x69b455);
  enemies.push({
    type, def, sprite, shadow, hpBg, hpFg, hp, maxHp: hp,
    speed: def.speed, gold: def.gold, lives: def.lives,
    x: start.x, y: start.y, wp: 1, dead: false, dir: 'right',
    travelled: 0, frameKey: `${def.sidePrefix}1`,
  });
}

// Direction of travel picks the walk set: side frames face right as
// drawn and flip for left, front frames walk down. The path never goes
// up, so there is no back set; 'up' falls back to front just in case.
function setWalkDir(e, dx, dy) {
  if (Math.abs(dx) > Math.abs(dy)) e.dir = dx > 0 ? 'right' : 'left';
  else e.dir = dy > 0 ? 'down' : 'up';
}

// Stop-motion waddle: frames advance by distance travelled (so speed
// changes stay in sync), and a stepped tilt/bob is layered on top in
// quarter-cycle steps rather than smooth sine motion.
const WADDLE_TILT = [-3, 0, 3, 0];
const WADDLE_BOB = [0, -2, 0, -1];

function renderEnemy(e) {
  const phase = e.travelled / e.def.stepLength;
  const frame = Math.floor(phase) % e.def.frames;
  const prefix = (e.dir === 'right' || e.dir === 'left') ? e.def.sidePrefix : e.def.framePrefix;
  const key = `${prefix}${frame + 1}`;
  if (key !== e.frameKey) {
    e.frameKey = key;
    e.sprite.setTexture(key);
  }
  e.sprite.setFlipX(e.dir === 'left');
  const step = Math.floor(phase) % 4;
  const size = e.def.displaySize;
  const depth = 30 + e.y / 10;
  e.sprite.setPosition(e.x, e.y + WADDLE_BOB[step])
    .setAngle(WADDLE_TILT[step]).setDepth(depth);
  e.shadow.setPosition(e.x, e.y + size * 0.26).setDepth(depth - 1);
  const hpY = e.y - size * 0.66;
  const hpW = Math.round(size * 0.6);
  e.hpBg.setPosition(e.x, hpY).setDepth(120);
  const w = hpW * Math.max(0, e.hp / e.maxHp);
  e.hpFg.setPosition(e.x - (hpW - w) / 2, hpY).setDisplaySize(w, 5).setDepth(121);
}

function destroyEnemy(e) {
  e.sprite.destroy();
  e.shadow.destroy();
  e.hpBg.destroy();
  e.hpFg.destroy();
}

function damageEnemy(scene, enemy, dmg) {
  if (enemy.dead) return;
  enemy.hp -= dmg;
  enemy.sprite.setTintFill(0xffffff);
  scene.time.delayedCall(60, () => { if (!enemy.dead) enemy.sprite.clearTint(); });
  if (enemy.hp <= 0) {
    enemy.dead = true;
    kills += 1;
    gold += enemy.gold;
    updateHud();
    spawnFx(scene, enemy.x, enemy.y, 'fx-poof', 56);
    spawnFx(scene, enemy.x, enemy.y - 6, 'fx-coinburst', 44);
    const coin = scene.add.image(enemy.x, enemy.y - 10, 'coin')
      .setDisplaySize(22, 22).setDepth(130);
    scene.tweens.add({
      targets: coin, x: 356, y: HUD_H / 2, scaleX: 0.05, scaleY: 0.05,
      duration: 550, ease: 'Quad.easeIn', onComplete: () => coin.destroy(),
    });
    const gain = scene.add.text(enemy.x, enemy.y - 34, `+$${enemy.gold}`, {
      fontSize: '14px', fontStyle: 'bold', color: '#8a6d1f',
      stroke: '#f6ead0', strokeThickness: 3,
    }).setOrigin(0.5).setDepth(130);
    scene.tweens.add({
      targets: gain, y: gain.y - 22, alpha: 0, duration: 700,
      onComplete: () => gain.destroy(),
    });
    destroyEnemy(enemy);
  }
}

function fireTower(scene, tower, target) {
  const def = TOWERS[tower.type];
  const dmg = Math.round(def.damage * def.damageMult[tower.level - 1]);
  const fireSize = towerSize(tower.type, tower.level, 'fire');
  tower.sprite.setTexture(`${tower.type}-l${tower.level}-fire`)
    .setDisplaySize(fireSize, fireSize);
  scene.time.delayedCall(200, () => {
    if (tower.sprite.active) {
      const size = towerSize(tower.type, tower.level);
      tower.sprite.setTexture(`${tower.type}-l${tower.level}-idle`)
        .setDisplaySize(size, size);
    }
  });
  // Archer shots read flat next to crystal/cannon, so the archer
  // gets a stronger recoil pulse (base-anchored, so it grows upward
  // from its footprint instead of bleeding sideways) plus a visible
  // arrow streak trailing the projectile (drawn in update()).
  if (tower.type === 'archer') {
    const sx = tower.sprite.scaleX;
    const sy = tower.sprite.scaleY;
    scene.tweens.add({
      targets: tower.sprite, scaleX: sx * 1.24, scaleY: sy * 1.24,
      duration: 85, yoyo: true, ease: 'Quad.easeOut',
    });
    spawnFx(scene, tower.x, tower.y - 30, 'fx-poof', 30, 0xffe9a8);
  }
  const projSize = { archer: [46, 8], crystal: [32, 13], cannon: [20, 20] }[tower.type];
  const proj = scene.add.image(tower.x, tower.y - 22, def.proj)
    .setDisplaySize(projSize[0], projSize[1]).setDepth(110);
  projectiles.push({
    img: proj, target, dmg, speed: def.projSpeed, aoe: def.aoe, type: tower.type,
    x: tower.x, y: tower.y - 22,
    trail: tower.type === 'archer' ? scene.add.graphics().setDepth(109) : null,
  });
}

function update(time, delta) {
  if (paused || gameOver) return;
  const dt = (delta / 1000) * speedMult;

  // Spawn.
  if (waveActive && spawnQueue.length > 0) {
    spawnTimer -= delta * speedMult;
    if (spawnTimer <= 0) {
      spawnEnemy(this, spawnQueue.shift());
      spawnTimer = SPAWN_INTERVAL_MS;
    }
  }

  // Move enemies along waypoints.
  for (const e of enemies) {
    if (e.dead) continue;
    const target = waypoints[e.wp];
    if (!target) continue;
    const dx = target.x - e.x;
    const dy = target.y - e.y;
    const dist = Math.hypot(dx, dy);
    const step = e.speed * dt;
    if (dist <= step) {
      e.travelled += dist;
      e.x = target.x;
      e.y = target.y;
      e.wp += 1;
      if (e.wp >= waypoints.length) {
        // Reached the castle.
        e.dead = true;
        lives -= e.lives;
        destroyEnemy(e);
        // Castle is painted into the map; a leak shakes the board and
        // bursts at the gate instead of swapping a castle sprite.
        const gate = waypoints[waypoints.length - 1];
        spawnFx(this, gate.x, gate.y - 24, 'fx-heart', 44);
        spawnFx(this, gate.x, gate.y - 10, 'fx-explosion', 52);
        this.cameras.main.shake(140, 0.004);
        if (lives <= 0) { lives = 0; endGame(this, false); }
        updateHud();
        continue;
      }
      const next = waypoints[e.wp];
      setWalkDir(e, next.x - e.x, next.y - e.y);
    } else {
      setWalkDir(e, dx, dy);
      e.x += (dx / dist) * step;
      e.y += (dy / dist) * step;
      e.travelled += step;
    }
    renderEnemy(e);
  }
  enemies = enemies.filter((e) => !e.dead);

  // Towers fire at the nearest enemy in range. Paper towers stay put
  // like diorama pieces — no rotating the whole base to aim.
  for (const t of towers) {
    t.lastShot += delta * speedMult;
    const def = TOWERS[t.type];
    if (t.lastShot < def.rate) continue;
    let best = null;
    let bestDist = Infinity;
    for (const e of enemies) {
      const d = Math.hypot(e.x - t.x, e.y - t.y);
      if (d <= def.range && d < bestDist) { best = e; bestDist = d; }
    }
    if (!best) continue;
    t.lastShot = 0;
    fireTower(this, t, best);
  }

  // Projectiles home in on their target.
  for (const p of projectiles) {
    if (!p.target || p.target.dead) {
      p.img.destroy(); if (p.trail) p.trail.destroy();
      p.done = true; continue;
    }
    const dx = p.target.x - p.x;
    const dy = (p.target.y - 12) - p.y;
    const dist = Math.hypot(dx, dy);
    const step = p.speed * dt;
    if (dist <= step + 8) {
      if (p.aoe > 0) {
        spawnFx(this, p.x, p.y, 'fx-explosion', 68);
        for (const e of [...enemies]) {
          if (Math.hypot(e.x - p.x, e.y - p.y) <= p.aoe) {
            damageEnemy(this, e, p.dmg);
          }
        }
      } else {
        if (p.type === 'crystal') spawnFx(this, p.x, p.y, 'fx-poof', 34, 0x9fd4ff);
        damageEnemy(this, p.target, p.dmg);
      }
      p.img.destroy();
      if (p.trail) p.trail.destroy();
      p.done = true;
    } else {
      p.x += (dx / dist) * step;
      p.y += (dy / dist) * step;
      p.img.setPosition(p.x, p.y);
      if (p.trail) {
        const tx = p.x - (dx / dist) * 40;
        const ty = p.y - (dy / dist) * 40;
        p.trail.clear();
        p.trail.lineStyle(4, 0xffe9a8, 0.55).lineBetween(tx, ty, p.x, p.y);
        p.trail.lineStyle(2, 0xffffff, 0.9).lineBetween(tx, ty, p.x, p.y);
      }
      // Arrow and crystal sprites point right as drawn.
      if (p.type === 'cannon') p.img.angle += 6;
      else p.img.setAngle(Math.atan2(dy, dx) * 180 / Math.PI);
    }
  }
  projectiles = projectiles.filter((p) => !p.done);

  // Wave cleared?
  if (waveActive && spawnQueue.length === 0 && enemies.length === 0) {
    waveActive = false;
    gold += WAVE_CLEAR_BONUS;
    updateHud();
    if (wave >= TOTAL_WAVES) {
      endGame(this, true);
    } else {
      const gate = waypoints[waypoints.length - 1];
      spawnFx(this, gate.x, gate.y - 44, 'fx-heal', 40);
      startBtn.label.setText('Start Wave');
      [startBtn.bg, startBtn.label, startBtn.icon].forEach((o) => o && o.setAlpha(1));
      setInfo(`Wave ${wave} cleared! +$${WAVE_CLEAR_BONUS} bonus. Start wave ${wave + 1} when ready.`);
    }
  }
}

function endGame(scene, won) {
  gameOver = true;
  waveActive = false;
  startBtn.setVisible(false);
  hideShopTip();
  scene.add.rectangle(0, HUD_H, WIDTH, HEIGHT, 0x2f4423, 0.55).setOrigin(0).setDepth(300);
  const bannerY = HUD_H + 170;
  scene.add.image(WIDTH / 2, bannerY, 'ui-banner').setDisplaySize(520, 204).setDepth(301);
  if (won) {
    scene.add.image(WIDTH / 2 - 300, bannerY, 'ui-icon-star').setDisplaySize(52, 52).setDepth(301);
    scene.add.image(WIDTH / 2 + 300, bannerY, 'ui-icon-star').setDisplaySize(52, 52).setDepth(301);
    spawnFx(scene, WIDTH / 2 - 180, bannerY + 90, 'fx-coinburst', 64);
    spawnFx(scene, WIDTH / 2 + 180, bannerY + 90, 'fx-coinburst', 64);
  }
  scene.add.text(WIDTH / 2, bannerY - 8, won ? 'Victory!' : 'The castle has fallen', {
    fontSize: '38px', fontStyle: 'bold', color: INK,
  }).setOrigin(0.5).setDepth(302);
  scene.add.text(WIDTH / 2, bannerY + 130,
    won ? `You held the castle through all ${TOTAL_WAVES} waves.` : `You fell on wave ${wave}.`,
    { fontSize: '19px', color: '#f6ead0' }).setOrigin(0.5).setDepth(302);
  const again = makeButton(scene, WIDTH / 2, bannerY + 215, 220, 128, 'ui-btn-green',
    'Play again', '', () => scene.scene.restart());
  [again.bg, again.label].forEach((o) => o.setDepth(302));
}
