// scene.js — Magitech Tower Defense, paper-cutout diorama edition.
// Phaser 3.60 is loaded as a classic script by index.html (window.Phaser).
// One fixed path, 3 towers, 3 enemies, 10 waves. No physics engine:
// enemies walk waypoints and projectiles home in on targets in update().

import {
  TILE, COLS, ROWS, WIDTH, HEIGHT, START_GOLD, START_LIVES, TOTAL_WAVES,
  PATH_CELLS, SPAWN_CELL, CASTLE_CELL, TOWERS, ENEMIES, WAVES,
  SPAWN_INTERVAL_MS, WAVE_CLEAR_BONUS,
} from './config.js';

const HUD_H = 56;   // top bar height
const SHOP_H = 150; // bottom shop bar height
const GAME_H = HUD_H + HEIGHT + SHOP_H; // 846

const INK = '#43331f';
const MUTED = '#7a6748';

const pathSet = new Set(PATH_CELLS.map(([c, r]) => `${c},${r}`));
const isPath = (c, r) => pathSet.has(`${c},${r}`);
const isCastle = (c, r) => c === CASTLE_CELL[0] && r === CASTLE_CELL[1];
const cellCenter = (c, r) => ({ x: c * TILE + TILE / 2, y: HUD_H + r * TILE + TILE / 2 });
const waypoints = [SPAWN_CELL, ...PATH_CELLS].map(([c, r]) => cellCenter(c, r));

const ALL_IMAGES = [
  ...['archer', 'crystal', 'cannon'].flatMap((t) =>
    [1, 2, 3].flatMap((l) => [`${t}-l${l}-idle`, `${t}-l${l}-fire`])),
  ...['goblin', 'skeleton', 'orc'].flatMap((t) =>
    [1, 2, 3, 4, 5, 6, 7, 8].flatMap((n) => [`${t}-walk-${n}`, `${t}-side-${n}`])),
  'tile-path-h', 'tile-path-v', 'tile-path-corner',
  'tile-spawn', 'tile-grass', 'tile-grass-flowers',
  'ground-tree', 'ground-rocks', 'ground-mushrooms',
  'ground-pond', 'ground-signpost', 'ground-bushes',
  'castle-idle', 'castle-damaged',
  'proj-arrow', 'proj-crystal', 'proj-cannonball', 'coin',
  'ui-hud-bar', 'ui-shop-card', 'ui-btn-green', 'ui-btn-gold',
  'ui-btn-small-blue', 'ui-btn-small-gold',
  'ui-icon-coin', 'ui-icon-heart', 'ui-icon-skull', 'ui-icon-star',
  'ui-icon-swords', 'ui-icon-shield',
  'ui-card-blue', 'ui-card-gold', 'ui-card-selected',
  'ui-banner', 'ui-btn-play', 'ui-btn-pause',
  'fx-poof', 'fx-heart', 'fx-coinburst', 'fx-upgrade', 'fx-explosion', 'fx-heal',
];

// The archer tower is drawn much smaller at L1 than L3 in its sheet
// (upgrades visibly grow), and the cannon's fire frame is mostly muzzle
// flash, so display sizes compensate per type/level/state to keep every
// tower reading at roughly one tile.
const TOWER_DISPLAY = {
  archer: { idle: [128, 104, 88], fire: [128, 104, 88] },
  crystal: { idle: [76, 78, 80], fire: [76, 78, 80] },
  cannon: { idle: [78, 80, 82], fire: [96, 98, 100] },
};
const towerSize = (type, level, state = 'idle') => TOWER_DISPLAY[type][state][level - 1];

export function startTowerDefense() {
  if (typeof Phaser === 'undefined') return false;
  if (window.__tdBooted) return true;
  window.__tdBooted = true;

  const config = {
    type: Phaser.AUTO,
    parent: 'game',
    width: WIDTH,
    height: GAME_H,
    backgroundColor: '#e9e2c8',
    scene: { preload, create, update },
  };
  new Phaser.Game(config);
  return true;
}

function preload() {
  for (const key of ALL_IMAGES) {
    this.load.image(key, `assets/${key}.png`);
  }
}

let gold, lives, wave, waveActive, spawnQueue, spawnTimer;
let enemies, towers, projectiles, selectedShop, selectedTower, ghost, rangeCircle;
let hudGold, hudLives, hudWave, infoText, startBtn, upgradeBtn, speedBtn;
let pauseBtn, cardHighlights, cardParts, waveBannerImg, waveBannerText;
let tipBg, tipName, tipDesc, tipStats;
let castleSprite, paused, speedMult, gameOver;

function create() {
  gold = START_GOLD; lives = START_LIVES; wave = 0;
  waveActive = false; spawnQueue = []; spawnTimer = 0;
  enemies = []; towers = []; projectiles = [];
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
  ghost = this.add.sprite(0, 0, 'archer-l1-idle').setVisible(false).setAlpha(0.65).setDepth(90);
  ghost.setOrigin(0.5, 0.68);
  rangeCircle = this.add.circle(0, 0, 150, 0x5b8c5a, 0.10)
    .setStrokeStyle(2, 0x5b8c5a, 0.75).setVisible(false).setDepth(89);

  this.input.on('pointermove', (p) => {
    if (!selectedShop) return;
    const cell = pointerCell(p);
    if (!cell) { ghost.setVisible(false); rangeCircle.setVisible(false); return; }
    const { x, y } = cellCenter(cell.c, cell.r);
    ghost.setPosition(x, y).setVisible(true);
    ghost.setTint(buildable(cell.c, cell.r) ? 0xffffff : 0xff8888);
    rangeCircle.setPosition(x, y).setRadius(TOWERS[selectedShop].range).setVisible(true);
  });

  this.input.on('pointerdown', (p) => {
    if (gameOver || paused) return;
    const cell = pointerCell(p);
    if (!cell) return;
    const existing = towers.find((t) => t.c === cell.c && t.r === cell.r);
    if (selectedShop) {
      if (existing) { setInfo('That tile already has a tower.'); return; }
      if (!buildable(cell.c, cell.r)) { setInfo('Cannot build on the path or castle.'); return; }
      placeTower(this, cell.c, cell.r);
      return;
    }
    selectTower(existing || null);
  });

  this.input.keyboard.on('keydown-SPACE', () => startWave(this));
  this.input.keyboard.on('keydown-P', () => togglePause(this));
  this.input.keyboard.on('keydown-ESC', () => {
    selectedShop = null; selectTower(null); updateCardHighlights(); hideShopTip();
    ghost.setVisible(false); rangeCircle.setVisible(false);
  });
  updateHud();
}

function pointerCell(p) {
  const c = Math.floor(p.x / TILE);
  const r = Math.floor((p.y - HUD_H) / TILE);
  if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return null;
  return { c, r };
}

function buildable(c, r) {
  return !isPath(c, r) && !isCastle(c, r);
}

// Which sides of a path cell the path enters/leaves through. The spawn
// cave west of (0,1) and the castle east of (13,9) count as connections
// so the end tiles orient correctly.
function pathConnections(c, r) {
  const dirs = [];
  if (isPath(c, r - 1)) dirs.push('N');
  if (isPath(c + 1, r) || isCastle(c + 1, r)) dirs.push('E');
  if (isPath(c, r + 1)) dirs.push('S');
  if (isPath(c - 1, r) || (c === 0 && r === SPAWN_CELL[1])) dirs.push('W');
  return dirs.join('');
}

function drawMap(scene) {
  scene.add.rectangle(0, HUD_H, WIDTH, HEIGHT, 0x8fae6b).setOrigin(0).setDepth(0);

  // Ground: calm paper grass, a few flower tiles, and a sparse scatter
  // of feature tiles. Everything off-path is grass-based so buildable
  // tiles never read as path. Flips break up the repetition.
  const features = ['ground-tree', 'ground-rocks', 'ground-mushrooms',
    'ground-pond', 'ground-signpost', 'ground-bushes'];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (isPath(c, r) && !isCastle(c, r)) continue;
      const { x, y } = cellCenter(c, r);
      const hash = c * 13 + r * 7 + ((c * r) % 5);
      let key = 'tile-grass';
      if (hash % 23 === 0) key = features[(c + r) % features.length];
      else if (hash % 5 === 0) key = 'tile-grass-flowers';
      scene.add.image(x, y, key).setDisplaySize(TILE + 1, TILE + 1)
        .setFlipX(hash % 2 === 0).setFlipY(hash % 3 === 0).setDepth(1);
    }
  }

  // Path: paper cobble tiles with grass borders, oriented by their
  // connections. The corner tile as drawn joins north and east.
  const cornerAngle = { NE: 0, ES: 90, SW: 180, NW: 270 };
  for (const [c, r] of PATH_CELLS) {
    if (isCastle(c, r)) continue;
    const { x, y } = cellCenter(c, r);
    if (c === 0 && r === SPAWN_CELL[1]) {
      scene.add.image(x, y, 'tile-spawn').setDisplaySize(TILE + 1, TILE + 1).setDepth(2);
      continue;
    }
    const conn = pathConnections(c, r);
    let key = 'tile-path-h';
    let angle = 0;
    if (conn === 'NS') key = 'tile-path-v';
    else if (cornerAngle[conn] !== undefined) { key = 'tile-path-corner'; angle = cornerAngle[conn]; }
    scene.add.image(x, y, key).setDisplaySize(TILE + 1, TILE + 1).setAngle(angle).setDepth(2);
  }

  // Castle, fully inside its tile, with a soft contact shadow.
  const castle = cellCenter(CASTLE_CELL[0], CASTLE_CELL[1]);
  scene.add.ellipse(castle.x, castle.y + 27, 58, 15, 0x2f4423, 0.30).setDepth(3);
  castleSprite = scene.add.image(castle.x, castle.y, 'castle-idle')
    .setDisplaySize(80, 80).setOrigin(0.5, 0.62).setDepth(10 + CASTLE_CELL[1]);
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

  // Hover tooltip: one shared paper panel above the shop, filled in per
  // card. Name, description and stats live here, never on the card.
  tipBg = scene.add.image(0, 0, 'ui-shop-card').setDisplaySize(262, 140)
    .setVisible(false).setDepth(200);
  tipName = scene.add.text(0, 0, '', {
    fontSize: '18px', fontStyle: 'bold', color: INK,
  }).setOrigin(0.5).setVisible(false).setDepth(201);
  tipDesc = scene.add.text(0, 0, '', {
    fontSize: '13px', color: '#5d4a2a', align: 'center', wordWrap: { width: 220 },
  }).setOrigin(0.5, 0).setVisible(false).setDepth(201);
  tipStats = scene.add.text(0, 0, '', {
    fontSize: '12px', color: MUTED, align: 'center',
  }).setOrigin(0.5).setVisible(false).setDepth(201);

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
      if (selectedShop) {
        ghost.setTexture(`${type}-l1-idle`)
          .setDisplaySize(towerSize(type, 1), towerSize(type, 1));
        setInfo(`Placing ${def.name} — click a free grass tile. Esc to cancel.`);
      } else {
        ghost.setVisible(false);
        rangeCircle.setVisible(false);
        setInfo('');
      }
    });
  });

  // Info tray in the middle: the paper HUD strip at its natural aspect,
  // status text in its long bottom slot, small icons in the top slots.
  scene.add.image(504, shopY + SHOP_H / 2, 'ui-hud-bar')
    .setDisplaySize(270, 115).setDepth(101);
  scene.add.image(409, shopY + 48, 'ui-icon-star').setDisplaySize(26, 26).setDepth(102);
  scene.add.image(469, shopY + 48, 'ui-icon-swords').setDisplaySize(26, 26).setDepth(102);
  scene.add.image(529, shopY + 48, 'ui-icon-shield').setDisplaySize(24, 24).setDepth(102);
  scene.add.image(589, shopY + 48, 'ui-icon-skull').setDisplaySize(24, 24).setDepth(102);
  infoText = scene.add.text(504, shopY + 104, '', {
    fontSize: '13px', color: INK, align: 'center', wordWrap: { width: 244 },
  }).setOrigin(0.5).setDepth(102);
  setInfo('Pick a tower card, then click a grass tile to build.');

  startBtn = makeButton(scene, 798, shopY + 66, 220, 128, 'ui-btn-green',
    'Start Wave', '', () => startWave(scene), 'ui-icon-swords');
  upgradeBtn = makeButton(scene, 798, shopY + 66, 220, 128, 'ui-btn-gold',
    'Upgrade', '$0', () => upgradeSelected(scene), 'fx-upgrade');
  upgradeBtn.setVisible(false);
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
  if (!tipBg) return;
  const def = TOWERS[type];
  const x = Math.max(136, Math.min(WIDTH - 136, cx));
  const y = shopY - 76;
  tipBg.setPosition(x, y).setVisible(true);
  tipName.setText(def.name).setPosition(x, y - 44).setVisible(true);
  tipDesc.setText(def.desc).setPosition(x, y - 24).setVisible(true);
  tipStats.setText(`Damage ${def.damage} · Range ${def.range} · $${def.cost}`)
    .setPosition(x, y + 34).setVisible(true);
}

function hideShopTip() {
  [tipBg, tipName, tipDesc, tipStats].forEach((o) => o && o.setVisible(false));
}

function updateHud() {
  hudGold.setText(`${gold}`);
  hudLives.setText(`${lives}`);
  hudWave.setText(`Wave ${wave}/${TOTAL_WAVES}`);
  // Dim cards the player cannot afford right now.
  if (cardParts) {
    for (const [type, parts] of Object.entries(cardParts)) {
      const alpha = gold >= TOWERS[type].cost ? 1 : 0.45;
      parts.forEach((o) => o.setAlpha(alpha));
    }
  }
}

function setInfo(msg) {
  if (infoText) infoText.setText(msg);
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

function placeTower(scene, c, r) {
  const def = TOWERS[selectedShop];
  hideShopTip();
  if (gold < def.cost) { setInfo(`Not enough gold for ${def.name} ($${def.cost}).`); return; }
  gold -= def.cost;
  const { x, y } = cellCenter(c, r);
  const size = towerSize(selectedShop, 1);
  const sprite = scene.add.sprite(x, y, `${selectedShop}-l1-idle`)
    .setDisplaySize(size, size).setOrigin(0.5, 0.68).setDepth(20 + r);
  towers.push({ type: selectedShop, level: 1, c, r, x, y, sprite, lastShot: 0 });
  spawnFx(scene, x, y + 10, 'fx-poof', 52);
  updateHud();
  setInfo(`${def.name} placed. Click it to upgrade.`);
}

function selectTower(tower) {
  selectedTower = tower;
  if (tower) {
    const def = TOWERS[tower.type];
    rangeCircle.setPosition(tower.x, tower.y).setRadius(def.range).setVisible(true);
    if (tower.level < 3) {
      startBtn.setVisible(false);
      upgradeBtn.label.setText(`Upgrade to Lv${tower.level + 1}`);
      upgradeBtn.sub.setText(`$${def.upgradeCost[tower.level - 1]}`);
      upgradeBtn.setVisible(true);
    } else {
      upgradeBtn.setVisible(false);
      if (!waveActive) startBtn.setVisible(true);
    }
    setInfo(`${def.name} Lv${tower.level} — damage ${Math.round(def.damage * def.damageMult[tower.level - 1])}, range ${def.range}.`);
  } else {
    rangeCircle.setVisible(false);
    upgradeBtn.setVisible(false);
    if (!waveActive && !gameOver) startBtn.setVisible(true);
  }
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
  startBtn.setVisible(false);
  upgradeBtn.setVisible(false);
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
  const shadow = scene.add.ellipse(start.x, start.y + size * 0.26, size * 0.62, 12, 0x2f4423, 0.28);
  const sprite = scene.add.sprite(start.x, start.y, `${def.sidePrefix}1`)
    .setDisplaySize(size, size).setOrigin(0.5, 0.72);
  const hpBg = scene.add.rectangle(start.x, start.y - size * 0.80, 36, 7, 0x43331f, 0.85);
  const hpFg = scene.add.rectangle(start.x, start.y - size * 0.80, 34, 5, 0x69b455);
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
  const hpY = e.y - size * 0.80;
  e.hpBg.setPosition(e.x, hpY).setDepth(120);
  const w = 34 * Math.max(0, e.hp / e.maxHp);
  e.hpFg.setPosition(e.x - (34 - w) / 2, hpY).setDisplaySize(w, 5).setDepth(121);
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
        const castle = cellCenter(CASTLE_CELL[0], CASTLE_CELL[1]);
        spawnFx(this, castle.x, castle.y - 16, 'fx-heart', 44);
        this.tweens.add({
          targets: castleSprite, x: castle.x - 3, duration: 45, yoyo: true, repeat: 3,
          onComplete: () => castleSprite.setX(castle.x),
        });
        if (lives <= 10) castleSprite.setTexture('castle-damaged');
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
      const castle = cellCenter(CASTLE_CELL[0], CASTLE_CELL[1]);
      spawnFx(this, castle.x, castle.y - 30, 'fx-heal', 40);
      setInfo(`Wave ${wave} cleared! +$${WAVE_CLEAR_BONUS} bonus. Start wave ${wave + 1} when ready.`);
      if (!selectedTower || selectedTower.level >= 3) startBtn.setVisible(true);
    }
  }
}

function endGame(scene, won) {
  gameOver = true;
  waveActive = false;
  startBtn.setVisible(false);
  upgradeBtn.setVisible(false);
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
