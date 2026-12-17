// scene.js — Magitech Tower Defense, paper-cutout diorama edition.
// Phaser 3.60 is loaded as a classic script by index.html (window.Phaser).
// One fixed path, 3 towers, 3 enemies, 10 waves. No physics engine:
// enemies walk waypoints and projectiles home in on targets in update().

import {
  CELL_SIZE, COLS, ROWS, TOWER_FOOTPRINT_CELLS, WIDTH, HEIGHT,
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
// is the TOWER_FOOTPRINT_CELLS square whose top-left cell is (fc, fr);
// placement is valid iff every footprint cell is in bounds, unblocked
// (painted path/cave/castle, from the map mask) and unoccupied.
const FOOT = TOWER_FOOTPRINT_CELLS;
const FOOT_PX = FOOT * CELL_SIZE;
const blockedGrid = new Uint8Array(COLS * ROWS);
MAP.blockedMask.forEach((row, r) => {
  for (let c = 0; c < COLS; c++) {
    if (row[c] === '#') blockedGrid[r * COLS + c] = 1;
  }
});
let occupancy = new Array(COLS * ROWS).fill(null);
const footprintCenter = (fc, fr) => ({
  x: (fc + FOOT / 2) * CELL_SIZE,
  y: HUD_H + (fr + FOOT / 2) * CELL_SIZE,
});
function canPlace(fc, fr) {
  if (fc < 0 || fr < 0 || fc + FOOT > COLS || fr + FOOT > ROWS) return false;
  for (let r = fr; r < fr + FOOT; r++) {
    for (let c = fc; c < fc + FOOT; c++) {
      const i = r * COLS + c;
      if (blockedGrid[i] || occupancy[i]) return false;
    }
  }
  return true;
}
// Pointer -> footprint top-left, footprint centre snapped to the
// CELL_SIZE grid so the ghost tracks the pointer at half-cell steps.
function pointerFootprint(p) {
  if (p.x < 0 || p.x >= WIDTH || p.y < HUD_H || p.y >= HUD_H + HEIGHT) return null;
  return {
    fc: Math.round(p.x / CELL_SIZE - FOOT / 2),
    fr: Math.round((p.y - HUD_H) / CELL_SIZE - FOOT / 2),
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
// content height of ~56/60/64px at L1/L2/L3 so the tower body fits
// inside its 64px build cell: the archer is drawn much smaller at L1
// than L3 in its sheet (content 115px vs 240px tall), so its display
// size shrinks per level while crystal/cannon (240px content at every
// level) grow. Cannon fire content is much narrower than idle (mostly
// muzzle flash), so fire sizes match the idle frame's base width —
// the body does not shrink when firing; only the flash reaches higher.
const TOWER_DISPLAY = {
  archer: { idle: [125, 86, 68], fire: [125, 86, 68] },
  crystal: { idle: [60, 64, 68], fire: [60, 64, 68] },
  cannon: { idle: [60, 64, 68], fire: [85, 82, 80] },
};
const towerSize = (type, level, state = 'idle') => TOWER_DISPLAY[type][state][level - 1];
// Towers anchor by their base (content bottom, y=248/256) near the
// bottom of the build cell instead of centre-anchoring, which spilled
// the taller crystal/cannon sprites half onto the row above.
const TOWER_ORIGIN_Y = 248 / 256;
const TOWER_BASE_DY = FOOT_PX / 2 - 2; // base offset below footprint centre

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

let gold, lives, wave, waveActive, spawnQueue, spawnTimer;
let enemies, towers, projectiles, selectedShop, selectedTower, ghost, rangeCircle;
let hudGold, hudLives, hudWave, startBtn, speedBtn;
let pauseBtn, cardHighlights, cardParts, waveBannerImg, waveBannerText;
let tipPanel, infoPanel, infoMsg = '', sceneRef = null;
let cellHighlight, ghostClearing, fineGrid, paused, speedMult, gameOver;

function create() {
  sceneRef = this;
  gold = START_GOLD; lives = START_LIVES; wave = 0;
  waveActive = false; spawnQueue = []; spawnTimer = 0;
  enemies = []; towers = []; projectiles = [];
  occupancy = new Array(COLS * ROWS).fill(null);
  selectedShop = null; selectedTower = null;
  paused = false; speedMult = 1; gameOver = false;

  drawMap(this);
  drawHud(this);
  drawShop(this);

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
  // Footprint highlight, shown only while placing.
  cellHighlight = this.add.rectangle(0, 0, FOOT_PX - 4, FOOT_PX - 4, 0xffffff, 0.18)
    .setStrokeStyle(2, 0xffffff, 0.8).setVisible(false).setDepth(88);

  this.input.on('pointermove', (p) => {
    if (!selectedShop) return;
    const fp = pointerFootprint(p);
    if (!fp) {
      ghost.setVisible(false); rangeCircle.setVisible(false);
      cellHighlight.setVisible(false); ghostClearing.setVisible(false); return;
    }
    const { x, y } = footprintCenter(fp.fc, fp.fr);
    const ok = canPlace(fp.fc, fp.fr);
    cellHighlight.setPosition(x, y).setVisible(true)
      .setFillStyle(ok ? 0xffffff : 0xff5555, 0.18);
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
    selectedShop = null; selectTower(null); updateCardHighlights(); hideShopTip();
    ghost.setVisible(false); rangeCircle.setVisible(false);
    cellHighlight.setVisible(false); ghostClearing.setVisible(false);
    if (fineGrid) fineGrid.setVisible(false);
  });
  updateHud();
}

function drawMap(scene) {
  // One continuous painted paper diorama: grass field, cobble path
  // ribbon, cave and castle in a single image (no per-tile terrain).
  scene.add.image(0, HUD_H, MAP.backgroundKey).setOrigin(0)
    .setDisplaySize(WIDTH, HEIGHT).setDepth(0);
  // Build grid over the painting, drawn once as static Graphics (no
  // per-frame cost). A faint footprint-sized (64px) grid is always on
  // so placement reads as intentional; the finer CELL_SIZE grid only
  // appears while placing a tower, keeping the map from looking like a
  // simple grid the rest of the time. Dark line under a cream line
  // gives a stitched-paper look visible on grass and cobbles alike.
  const coarse = scene.add.graphics().setDepth(1);
  for (let x = 0; x <= WIDTH; x += FOOT_PX) {
    coarse.lineStyle(2, 0x2f4423, 0.10).lineBetween(x, HUD_H, x, HUD_H + HEIGHT);
    coarse.lineStyle(1, 0xfff6dd, 0.18).lineBetween(x, HUD_H, x, HUD_H + HEIGHT);
  }
  for (let y = 0; y <= HEIGHT; y += FOOT_PX) {
    coarse.lineStyle(2, 0x2f4423, 0.10).lineBetween(0, HUD_H + y, WIDTH, HUD_H + y);
    coarse.lineStyle(1, 0xfff6dd, 0.18).lineBetween(0, HUD_H + y, WIDTH, HUD_H + y);
  }
  fineGrid = scene.add.graphics().setDepth(1).setVisible(false);
  for (let c = 0; c <= COLS; c++) {
    fineGrid.lineStyle(1, 0x2f4423, 0.14)
      .lineBetween(c * CELL_SIZE, HUD_H, c * CELL_SIZE, HUD_H + HEIGHT);
    fineGrid.lineStyle(1, 0xfff6dd, 0.22)
      .lineBetween(c * CELL_SIZE, HUD_H, c * CELL_SIZE, HUD_H + HEIGHT);
  }
  for (let r = 0; r <= ROWS; r++) {
    const y = HUD_H + r * CELL_SIZE;
    fineGrid.lineStyle(1, 0x2f4423, 0.14).lineBetween(0, y, WIDTH, y);
    fineGrid.lineStyle(1, 0xfff6dd, 0.22).lineBetween(0, y, WIDTH, y);
  }
}

// Opaque torn-edge paper clearing drawn under a placed tower, over
// the painted scenery, so a tower built on a painted tree/rock reads
// as sitting on a cleared diorama spot instead of pasted over it with
// scenery showing underneath. Layered irregular discs in map-grass
// colours: darker rim, main fill, lighter inner patch. The wobble is
// seeded per cell so neighbouring clearings are not identical stamps.
function drawClearingShape(g, seed) {
  const disc = (rx, ry, dy, color, alpha, wobbleSeed) => {
    const pts = [];
    const n = 26;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const w = 1 + 0.07 * Math.sin(a * 3 + wobbleSeed)
        + 0.05 * Math.sin(a * 7 + wobbleSeed * 2.3)
        + 0.03 * Math.sin(a * 11 + wobbleSeed * 4.1);
      pts.push({ x: Math.cos(a) * rx * w, y: dy + Math.sin(a) * ry * w });
    }
    g.fillStyle(color, alpha).fillPoints(pts, true);
  };
  disc(31, 29, 3, 0x5c7038, 1, seed);        // darker rim / paper edge
  disc(30, 28, 0, 0x93a45f, 1, seed + 1.7);  // main cleared grass
  disc(21, 18, 2, 0xa3b26e, 0.85, seed + 3.9); // lighter worn centre
  disc(11, 8, 6, 0x8a9a58, 0.7, seed + 6.2);   // small darker patch
}

function makeClearing(scene, fc, fr) {
  const { x, y } = footprintCenter(fc, fr);
  const g = scene.add.graphics().setPosition(x, y + 1).setDepth(10 + fr / 2);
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
  pauseBtn = scene.add.image(806, HUD_H / 2, 'ui-btn-pause').setDisplaySize(42, 42)
    .setDepth(101).setInteractive({ useHandCursor: true })
    .on('pointerdown', () => togglePause(scene));
  scene.add.image(864, HUD_H / 2, 'ui-btn-small-blue').setDisplaySize(46, 46)
    .setDepth(101).setInteractive({ useHandCursor: true })
    .on('pointerdown', () => {
      speedMult = speedMult === 1 ? 2 : 1;
      speedBtn.setText(`${speedMult}x`);
    });
  speedBtn = scene.add.text(864, HUD_H / 2, '1x', {
    fontSize: '16px', fontStyle: 'bold', color: INK,
  }).setOrigin(0.5).setDepth(102);
  scene.add.image(924, HUD_H / 2, 'ui-icon-star').setDisplaySize(34, 32).setDepth(101);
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
    frame.on('pointerover', () => showShopTip(type, cx, shopY));
    frame.on('pointerout', () => hideShopTip());
    frame.on('pointerdown', () => {
      hideShopTip();
      selectedShop = selectedShop === type ? null : type;
      selectTower(null);
      updateCardHighlights();
      if (fineGrid) fineGrid.setVisible(!!selectedShop);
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
  const h = 96 + rows.length * 30;
  tipPanel.removeAll(true);
  tipPanel.add(panelGraphics(sceneRef, w, h));
  tipPanel.add(sceneRef.add.text(16, 12, def.name, {
    fontSize: '19px', fontStyle: 'bold', color: INK,
  }));
  tipPanel.add(sceneRef.add.text(16, 38, def.role, {
    fontSize: '14px', fontStyle: 'bold', color: '#8a6d1f',
  }));
  tipPanel.add(sceneRef.add.text(16, 58, def.desc, {
    fontSize: '12.5px', color: '#5d4a2a', wordWrap: { width: w - 32 },
  }));
  rows.forEach(([icon, label, value], i) => {
    statRow(sceneRef, 16, 104 + i * 30, icon, label, value)
      .forEach((o) => tipPanel.add(o));
  });
  const x = Math.max(8, Math.min(WIDTH - w - 8, cx - w / 2));
  tipPanel.setPosition(x, shopY - h - 10).setVisible(true);
}

function hideShopTip() {
  if (tipPanel) tipPanel.setVisible(false);
}

// Centre-bottom panel. Three states: selected placed tower (stats,
// next-level preview, upgrade button), placing a tower, and default
// instructions. Status messages land in the footer line.
function refreshInfoPanel() {
  if (!infoPanel || !sceneRef) return;
  const scene = sceneRef;
  const w = 288;
  const h = 126;
  infoPanel.removeAll(true);
  infoPanel.add(panelGraphics(scene, w, h));
  const title = (text) => infoPanel.add(scene.add.text(16, 10, text, {
    fontSize: '17px', fontStyle: 'bold', color: INK,
  }));
  const body = (text, y = 36) => infoPanel.add(scene.add.text(16, y, text, {
    fontSize: '13px', color: '#5d4a2a', wordWrap: { width: w - 32 },
  }));
  const footer = (text) => {
    if (text) infoPanel.add(scene.add.text(16, h - 24, text, {
      fontSize: '12px', color: MUTED, wordWrap: { width: w - 32 },
    }));
  };

  if (selectedTower) {
    const t = selectedTower;
    const def = TOWERS[t.type];
    title(`${def.name} · Lv ${t.level}/3`);
    infoPanel.add(scene.add.text(16, 34, def.role, {
      fontSize: '12.5px', fontStyle: 'bold', color: '#8a6d1f',
    }));
    const dmgNow = towerDamage(def, t.level);
    const dmgText = t.level < 3
      ? `${dmgNow} → ${towerDamage(def, t.level + 1)}`
      : `${dmgNow} (max)`;
    statRow(scene, 16, 60, 'ui-icon-swords', 'Damage', dmgText, 96)
      .forEach((o) => infoPanel.add(o));
    statRow(scene, 152, 60, 'ui-icon-shield', 'Range', `${def.range}`, 96)
      .forEach((o) => infoPanel.add(o));
    if (t.level < 3) {
      const cost = def.upgradeCost[t.level - 1];
      const afford = gold >= cost;
      const btn = scene.add.graphics();
      btn.fillStyle(afford ? 0xd9a441 : 0xb8a888, 1)
        .fillRoundedRect(16, 80, w - 32, 30, 8);
      btn.lineStyle(2, 0x8a6d3b, 1).strokeRoundedRect(16, 80, w - 32, 30, 8);
      infoPanel.add(btn);
      infoPanel.add(scene.add.image(42, 95, 'fx-upgrade').setDisplaySize(24, 24)
        .setAlpha(afford ? 1 : 0.5));
      infoPanel.add(scene.add.text(w / 2 + 10, 95,
        `Upgrade to Lv ${t.level + 1} — $${cost}`, {
          fontSize: '15px', fontStyle: 'bold', color: INK,
        }).setOrigin(0.5).setAlpha(afford ? 1 : 0.55));
      const hit = scene.add.rectangle(w / 2, 95, w - 32, 30, 0xffffff, 0)
        .setInteractive({ useHandCursor: true });
      hit.on('pointerdown', () => upgradeSelected(scene));
      infoPanel.add(hit);
    } else {
      body('Max level — this tower is fully upgraded.', 82);
    }
    if (infoMsg && !infoMsg.startsWith('Placing')) {
      infoPanel.add(scene.add.text(16, h - 15, infoMsg, {
        fontSize: '11px', color: MUTED, wordWrap: { width: w - 32 },
      }));
    }
  } else if (selectedShop) {
    const def = TOWERS[selectedShop];
    title(`Placing ${def.name}`);
    body(`${def.role}. Click a free grass spot to build ($${def.cost}). Esc cancels.`);
    footer(infoMsg);
  } else {
    title('Build & defend');
    body('Pick a tower card, then click a grass spot. Hover a card for its role and stats. Click a placed tower to see its stats and upgrade it.');
    footer(infoMsg);
  }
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

function togglePause(scene) {
  if (gameOver) return;
  paused = !paused;
  pauseBtn.setTexture(paused ? 'ui-btn-play' : 'ui-btn-pause');
  if (paused) scene.tweens.pauseAll(); else scene.tweens.resumeAll();
  setInfo(paused ? 'Paused.' : '');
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
  const shadow = scene.add.ellipse(x, y + 24, 52, 15, 0x24351c, 0.38)
    .setDepth(18 + fr / 2);
  const sprite = scene.add.sprite(x, y + TOWER_BASE_DY, `${selectedShop}-l1-idle`)
    .setDisplaySize(size, size).setOrigin(0.5, TOWER_ORIGIN_Y).setDepth(20 + fr / 2);
  const tower = {
    type: selectedShop, level: 1, c: fc, r: fr, x, y,
    sprite, shadow, clearing, lastShot: 0,
  };
  for (let r = fr; r < fr + FOOT; r++) {
    for (let c = fc; c < fc + FOOT; c++) occupancy[r * COLS + c] = tower;
  }
  towers.push(tower);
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
  tower.level += 1;
  const size = towerSize(tower.type, tower.level);
  tower.sprite.setTexture(`${tower.type}-l${tower.level}-idle`).setDisplaySize(size, size);
  spawnFx(scene, tower.x, tower.y - 18, 'fx-upgrade', 46);
  updateHud();
  selectTower(tower);
  setInfo(`${def.name} upgraded to Lv${tower.level}.`);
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
  const projSize = { archer: [34, 7], crystal: [32, 13], cannon: [20, 20] }[tower.type];
  const proj = scene.add.image(tower.x, tower.y - 22, def.proj)
    .setDisplaySize(projSize[0], projSize[1]).setDepth(110);
  projectiles.push({
    img: proj, target, dmg, speed: def.projSpeed, aoe: def.aoe, type: tower.type,
    x: tower.x, y: tower.y - 22,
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
    if (!p.target || p.target.dead) { p.img.destroy(); p.done = true; continue; }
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
      p.done = true;
    } else {
      p.x += (dx / dist) * step;
      p.y += (dy / dist) * step;
      p.img.setPosition(p.x, p.y);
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
