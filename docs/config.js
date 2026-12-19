// config.js — balance, map and waves for Magitech Tower Defense.
// Edit numbers here to tune the game; scene.js only reads them.

// Build grid. The board is 960x640 board pixels; placement snaps to
// CELL_SIZE squares and a tower's footprint is an ellipse of them,
// TOWER_FOOTPRINT_W_PX wide by TOWER_FOOTPRINT_H_PX tall (48x54 at
// 2px cells: a 24x27 bounding box, corners cut away). The ellipse is
// slightly taller than wide and rounder than the tower base, so the
// dead corner space of the old 54px square no longer stops towers
// hugging path bends or nesting diagonally against each other.
// Height stays 54px so two rows still fit the grass band between
// the middle and lower path runs. Placement is at near-free 2px
// offsets. (32px cells took buildable space away: the mask dilation
// ate that band down to one tower row where the old 64px grid fit
// two.) Changing CELL_SIZE is just this number — footprint cells,
// occupancy and the blocked mask (generated from the background
// image at runtime, see MAP.mask) all derive from it.
export const CELL_SIZE = 2;
export const BOARD_WIDTH = 960;
export const BOARD_HEIGHT = 640;
export const COLS = BOARD_WIDTH / CELL_SIZE;   // 480
export const ROWS = BOARD_HEIGHT / CELL_SIZE;  // 320
export const TOWER_FOOTPRINT_W_PX = 48;
export const TOWER_FOOTPRINT_H_PX = 54;
export const TOWER_FOOTPRINT_W_CELLS = TOWER_FOOTPRINT_W_PX / CELL_SIZE; // 24
export const TOWER_FOOTPRINT_H_CELLS = TOWER_FOOTPRINT_H_PX / CELL_SIZE; // 27
export const WIDTH = BOARD_WIDTH;
export const HEIGHT = BOARD_HEIGHT;

export const START_GOLD = 150;
export const START_LIVES = 20;
export const TOTAL_WAVES = 10;

// The map. A future map plugs in by supplying the same three things:
// a painted background image (960x640), enemy waypoints in board
// pixels tuned to its path centreline, and mask settings. The blocked
// mask itself is generated at runtime from the background image (see
// buildBlockedGrid in scene.js): bright warm cobble vs green grass,
// small pale specks (flowers, mushrooms) dropped, mortar gaps between
// stones closed, then dilated by dilatePx so footprints keep that
// much clearance from the painted cobble edge. The grass band between
// the middle and lower path runs is only ~118px between cobble edges;
// two 54px-tall tower rows (108px) fit inside it with the 2px
// clearance, where the old 64px towers (128px) could not. Cave and
// castle are hand-blocked rects (board px [x, y, w, h]) because dark
// rock and blue roofs are not cobble-coloured. Nothing else in the
// game is map-specific.
export const MAP = {
  backgroundKey: 'map-bg',
  backgroundPath: 'assets/map-bg.jpg',
  // Cave mouth -> top run -> down -> middle run -> down -> lower run
  // -> down -> castle gate, tuned to the painted cobble centreline.
  waypoints: [
    [75, 112], [130, 124], [690, 124], [722, 150], [722, 270],
    [695, 297], [235, 297], [205, 325], [205, 438], [232, 466],
    [672, 466], [703, 493], [703, 590], [730, 620], [825, 618],
  ],
  mask: {
    closePx: 6,          // fill mortar gaps between cobble stones
    dilatePx: 2,         // footprint clearance from the cobble edge
    minComponentCells: 150, // drop pale specks smaller than this
    blockedRects: [
      [0, 0, 128, 96],     // cave mouth and rocks
      [0, 128, 64, 96],    // rocks below the cave
      [800, 416, 160, 224], // castle
      [768, 480, 192, 160], // castle lower walls
      [180, 390, 60, 58],   // pale cobbles at the lower-left bend
      [700, 560, 80, 80],   // pale cobbles on the castle approach
    ],
  },
};

export const TOWERS = {
  archer: {
    name: 'Rune Archer', cost: 50, range: 150, damage: 12, rate: 700,
    proj: 'proj-arrow', projSpeed: 420, aoe: 0,
    upgradeCost: [75, 125], damageMult: [1, 1.7, 2.6],
    role: 'Fast single-target shots',
    desc: 'Longest range and cheapest. Reliable all-rounder; no splash.',
  },
  crystal: {
    name: 'Crystal Mage', cost: 75, range: 130, damage: 20, rate: 1100,
    proj: 'proj-crystal', projSpeed: 340, aoe: 0,
    upgradeCost: [100, 160], damageMult: [1, 1.7, 2.6],
    role: 'Heavy single-target bolts',
    desc: 'Hits harder per shot than the archer, but fires slower. No splash.',
  },
  cannon: {
    name: 'Energy Cannon', cost: 100, range: 110, damage: 35, rate: 1800,
    proj: 'proj-cannonball', projSpeed: 300, aoe: 60,
    upgradeCost: [130, 200], damageMult: [1, 1.7, 2.6],
    role: 'Slow splash damage',
    desc: 'Short range. Best against enemies bunched together on the path.',
  },
};

export const ENEMIES = {
  goblin: {
    name: 'Armored Goblin', hp: 40, speed: 55, gold: 8, lives: 1,
    frames: 8, framePrefix: 'goblin-walk-',
    sideFrames: 8, sidePrefix: 'goblin-side-',
    displaySize: 56, stepLength: 13,
  },
  skeleton: {
    name: 'Rune Skeleton', hp: 25, speed: 95, gold: 10, lives: 1,
    frames: 8, framePrefix: 'skeleton-walk-',
    sideFrames: 8, sidePrefix: 'skeleton-side-',
    displaySize: 60, stepLength: 15,
  },
  orc: {
    name: 'Clockwork Orc Golem', hp: 180, speed: 32, gold: 25, lives: 2,
    frames: 8, framePrefix: 'orc-walk-',
    sideFrames: 8, sidePrefix: 'orc-side-',
    displaySize: 70, stepLength: 11,
  },
};

// Waves: list of [enemyType, count] groups, spawned in order.
// HP scales +25% per wave after wave 1.
export const WAVES = [
  [['goblin', 6]],
  [['goblin', 8], ['skeleton', 2]],
  [['goblin', 6], ['skeleton', 6]],
  [['skeleton', 10], ['orc', 2]],
  [['goblin', 8], ['skeleton', 8], ['orc', 3]],
  [['skeleton', 12], ['orc', 4]],
  [['goblin', 10], ['skeleton', 10], ['orc', 5]],
  [['skeleton', 15], ['orc', 6]],
  [['goblin', 12], ['skeleton', 12], ['orc', 8]],
  [['goblin', 10], ['skeleton', 15], ['orc', 10]],
];
export const SPAWN_INTERVAL_MS = 900;
export const WAVE_CLEAR_BONUS = 25;
