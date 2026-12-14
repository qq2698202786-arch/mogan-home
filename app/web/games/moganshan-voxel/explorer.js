(() => {
  'use strict';

  let META = null;
  let W = 0;
  let H = 0;
  let D = 0;
  const CHUNK = 16;

  // Block IDs (0..22 from real voxel scan + 23 NEON_BLOCK for Creative Build / Disco!)
  const AIR = 0, GRASS = 1, TURF = 2, DIRT = 3, SAND = 4, WATER = 5,
    ASPHALT = 6, ROAD_LINE = 7, PAVER = 8, BLUE_TRACK = 9, WOOD_TRUNK = 10,
    OAK_LEAVES = 11, SPRUCE_LEAVES = 12, WHITE_QUARTZ = 13, CREAM_STONE = 14,
    LIGHT_CONCRETE = 15, DARK_SLATE = 16, GLASS_WALL = 17, RED_BRICK = 18,
    WOOD_PLANKS = 19, METAL_ROOF = 20, SOLAR_ROOF = 21, ACCENT_YELLOW = 22,
    NEON_BLOCK = 23;

  const HOTBAR_ITEMS = [
    { id: WHITE_QUARTZ,   name: '白石英' },
    { id: GLASS_WALL,     name: '玻璃幕墙' },
    { id: RED_BRICK,      name: '红砖' },
    { id: WOOD_PLANKS,    name: '木板' },
    { id: LIGHT_CONCRETE, name: '混凝土' },
    { id: GRASS,          name: '草方块' },
    { id: OAK_LEAVES,     name: '橡树叶' },
    { id: ACCENT_YELLOW,  name: '亮金块' },
    { id: NEON_BLOCK,     name: '霓虹块' },
  ];

  const MINIMAP_COLORS = [
    [0,0,0], [102,162,68], [54,148,58], [134,96,67], [214,200,152], [44,126,178],
    [52,56,62], [238,240,242], [186,184,178], [54,116,192], [106,76,48],
    [72,140,52], [46,96,48], [238,238,234], [218,206,184], [174,178,182],
    [70,76,88], [102,160,196], [166,92,74], [166,128,84], [190,200,208],
    [56,72,94], [218,178,74], [255,78,224],
  ];

  // ── 1. Procedural 16x16 Minecraft-style Texture Atlas (8x4 = 32 tiles) ──
  const ATLAS_COLS = 8, ATLAS_ROWS = 4, TILE_PX = 16;
  const BLOCK_TILES = {
    [GRASS]:          [0, 1, 2],
    [TURF]:           [3, 1, 2],
    [DIRT]:           [2, 2, 2],
    [SAND]:           [4, 4, 4],
    [WATER]:          [5, 5, 5],
    [ASPHALT]:        [6, 6, 6],
    [ROAD_LINE]:      [7, 6, 6],
    [PAVER]:          [8, 8, 8],
    [BLUE_TRACK]:     [9, 9, 9],
    [WOOD_TRUNK]:     [10, 11, 10],
    [OAK_LEAVES]:     [12, 12, 12],
    [SPRUCE_LEAVES]:  [13, 13, 13],
    [WHITE_QUARTZ]:   [14, 14, 14],
    [CREAM_STONE]:    [15, 15, 15],
    [LIGHT_CONCRETE]: [16, 16, 16],
    [DARK_SLATE]:     [17, 17, 17],
    [GLASS_WALL]:     [17, 18, 17],
    [RED_BRICK]:      [19, 19, 19],
    [WOOD_PLANKS]:    [20, 20, 20],
    [METAL_ROOF]:     [21, 16, 16],
    [SOLAR_ROOF]:     [22, 17, 17],
    [ACCENT_YELLOW]:  [23, 23, 23],
    [NEON_BLOCK]:     [24, 24, 24],
  };

  function hash2(x, y, s) {
    let h = Math.imul(x + 374761393, 668265263) ^ Math.imul(y + 1274126177, 2246822519) ^ Math.imul(s + 1, 3266489917);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }

  function buildAtlasCanvas(theme = 'day') {
    const canvas = document.createElement('canvas');
    canvas.width = ATLAS_COLS * TILE_PX;
    canvas.height = ATLAS_ROWS * TILE_PX;
    const ctx = canvas.getContext('2d');
    const isNight = theme === 'night';
    const isDisco = theme === 'disco';

    const drawTile = (idx, fn) => {
      const tx = (idx % ATLAS_COLS) * TILE_PX;
      const ty = Math.floor(idx / ATLAS_COLS) * TILE_PX;
      const img = ctx.createImageData(TILE_PX, TILE_PX);
      const d = img.data;
      for (let y = 0; y < TILE_PX; y++) {
        for (let x = 0; x < TILE_PX; x++) {
          const [r, g, b, a = 255] = fn(x, y, hash2(x, y, idx * 13 + 7));
          const p = (y * TILE_PX + x) * 4;
          d[p] = Math.max(0, Math.min(255, r | 0));
          d[p + 1] = Math.max(0, Math.min(255, g | 0));
          d[p + 2] = Math.max(0, Math.min(255, b | 0));
          d[p + 3] = a;
        }
      }
      ctx.putImageData(img, tx, ty);
    };

    // 0: Grass top
    drawTile(0, (x, y, n) => isDisco ? [44 + n * 24, 152 + n * 38, 128 + n * 36] : [92 + n * 30, 152 + n * 34, 62 + n * 22]);
    // 1: Grass side
    drawTile(1, (x, y, n) => {
      const overhang = 3 + Math.floor(hash2(x, 0, 99) * 3);
      if (y < overhang) return isDisco ? [44 + n * 24, 152 + n * 34, 128 + n * 34] : [88 + n * 28, 148 + n * 30, 58 + n * 18];
      if (y === overhang) return [64 + n * 20, 112 + n * 20, 56 + n * 14];
      return [122 + n * 26, 86 + n * 20, 58 + n * 16];
    });
    // 2: Dirt
    drawTile(2, (x, y, n) => [120 + n * 30, 84 + n * 24, 56 + n * 18]);
    // 3: Lush turf
    drawTile(3, (x, y, n) => {
      const stripe = ((x >> 3) & 1) ? 10 : -4;
      if (isDisco) return [36 + stripe + n * 18, 190 + stripe + n * 24, 146 + n * 20];
      return [48 + stripe + n * 18, 142 + stripe + n * 24, 54 + n * 16];
    });
    // 4: Sand
    drawTile(4, (x, y, n) => [206 + n * 22, 192 + n * 20, 144 + n * 20]);
    // 5: Water
    drawTile(5, (x, y, n) => {
      const wave = (y % 4 === 1 && (x + y) % 5 < 2) ? 26 : 0;
      if (isDisco) return [42 + wave + n * 22, 182 + wave + n * 26, 245 + wave, 215];
      return [38 + wave + n * 16, 118 + wave + n * 22, 174 + wave + n * 20, 205];
    });
    // 6: Asphalt (turns into glowing neon dance-floor grid in Disco mode!)
    drawTile(6, (x, y, n) => {
      if (isDisco) {
        const border = (x === 0 || y === 0 || x === 15 || y === 15);
        const inner = (x === 1 || y === 1 || x === 14 || y === 14);
        const checker = ((x >> 3) ^ (y >> 3)) & 1;
        if (border) return checker ? [255, 64, 216] : [58, 232, 255];
        if (inner) return checker ? [146, 36, 178] : [36, 118, 188];
        return checker ? [36 + n * 12, 20 + n * 12, 68 + n * 16] : [22 + n * 10, 34 + n * 14, 72 + n * 16];
      }
      const speck = n > 0.90 ? 14 : (n < 0.12 ? -8 : 0);
      const v = 46 + speck + n * 14;
      return [v, v + 2, v + 5];
    });
    // 7: Road marking (glows electric yellow/cyan in Disco mode!)
    drawTile(7, (x, y, n) => {
      if (isDisco) return [255, 224 + n * 24, 92 + n * 24];
      const worn = n < 0.08 ? -24 : 0;
      const v = 232 + worn + n * 14;
      return [v, v + 1, v + 3];
    });
    // 8: Plaza Paver (subtle purple dance-club tile sheen in Disco mode!)
    drawTile(8, (x, y, n) => {
      const seam = (x === 0 || y === 0 || x === 8 || y === 8);
      if (isDisco) {
        if (seam) return [124, 74, 220];
        const q = ((x >> 3) + (y >> 3)) & 1;
        return q ? [64 + n * 14, 52 + n * 14, 108 + n * 18] : [52 + n * 14, 70 + n * 14, 118 + n * 18];
      }
      const v = 178 + (seam ? -22 : 0) + n * 18;
      return [v + 2, v, v - 5];
    });
    // 9: Blue running track
    drawTile(9, (x, y, n) => {
      const lane = (y === 0) ? 28 : 0;
      if (isDisco) return [64 + lane, 168 + lane + n * 24, 255];
      return [50 + lane + n * 18, 114 + lane + n * 22, 186 + lane + n * 22];
    });
    // 10: Trunk top
    drawTile(10, (x, y, n) => {
      const d = Math.hypot(x - 7.5, y - 7.5);
      if (d > 6.5) return [84 + n * 14, 60 + n * 12, 38 + n * 10];
      const ring = (Math.floor(d) % 2 === 0) ? 14 : -8;
      return [148 + ring + n * 14, 118 + ring + n * 12, 78 + ring + n * 10];
    });
    // 11: Trunk side
    drawTile(11, (x, y, n) => {
      const groove = (x % 4 === 1) ? -18 : (x % 4 === 2 ? 10 : 0);
      return [96 + groove + n * 20, 68 + groove + n * 16, 42 + groove + n * 12];
    });
    // 12: Oak leaves
    drawTile(12, (x, y, n) => {
      const dark = n < 0.28 ? -26 : (n > 0.78 ? 18 : 0);
      if (isDisco) return [54 + dark + n * 24, 194 + dark + n * 34, 134 + dark + n * 28];
      return [62 + dark + n * 22, 134 + dark + n * 30, 44 + dark + n * 18];
    });
    // 13: Spruce leaves
    drawTile(13, (x, y, n) => {
      const dark = n < 0.30 ? -18 : (n > 0.78 ? 14 : 0);
      if (isDisco) return [58 + dark + n * 18, 108 + dark + n * 26, 152 + dark + n * 26];
      return [40 + dark + n * 16, 88 + dark + n * 24, 46 + dark + n * 16];
    });
    // 14: White quartz
    drawTile(14, (x, y, n) => {
      const seam = (x === 0 || y === 0) ? -14 : 0;
      const v = (isDisco ? 182 : 232) + seam + n * 10;
      return isDisco ? [v - 8, v - 10, v + 22] : [v, v, v - 3];
    });
    // 15: Cream limestone
    drawTile(15, (x, y, n) => {
      const seam = (y === 0 || y === 8 || ((x + (y >= 8 ? 8 : 0)) % 16 === 0)) ? -16 : 0;
      return [214 + seam + n * 14, 202 + seam + n * 14, 178 + seam + n * 14];
    });
    // 16: Light concrete
    drawTile(16, (x, y, n) => {
      const seam = (x === 0 || y === 0) ? -16 : 0;
      const v = (isDisco ? 132 : 168) + seam + n * 16;
      return isDisco ? [v - 4, v - 2, v + 24] : [v, v + 3, v + 6];
    });
    // 17: Dark slate
    drawTile(17, (x, y, n) => {
      const seam = (x === 0 || y === 0) ? -12 : 0;
      const v = 68 + seam + n * 16;
      return [v, v + 5, v + 12];
    });
    // 18: Glass curtain wall (Day sky reflection / Night warm lit / Disco neon party equalizer!)
    drawTile(18, (x, y, n) => {
      const frame = (x === 0 || x === 15 || y === 0 || y === 15 || y === 8);
      if (frame) return (isNight || isDisco) ? [28 + n * 8, 32 + n * 10, 48 + n * 10] : [54 + n * 10, 64 + n * 10, 76 + n * 10];
      if (isDisco) {
        const band = ((x >> 2) + (y >> 3)) % 4;
        if (band === 0) return [255, 68 + n * 30, 206 + n * 25];
        if (band === 1) return [56 + n * 24, 236 + n * 18, 255];
        if (band === 2) return [255, 214 + n * 25, 64 + n * 24];
        return [148 + n * 26, 255, 92 + n * 24];
      }
      if (isNight) {
        if (y < 8) return [236 + n * 16, 206 + n * 18, 136 + n * 18];
        return [128 + n * 16, 178 + n * 18, 222 + n * 18];
      }
      if ((x + y === 6 && x >= 2 && x <= 5) || (x + y === 17 && x >= 10 && x <= 13)) {
        return [200, 232, 248];
      }
      const grad = (15 - y) * 1.4;
      return [76 + grad + n * 14, 134 + grad + n * 16, 176 + grad + n * 16];
    });
    // 19: Red brick
    drawTile(19, (x, y, n) => {
      const row = Math.floor(y / 4);
      const mortar = (y % 4 === 0) || ((x + (row % 2) * 4) % 8 === 0);
      if (mortar) return [196 + n * 12, 192 + n * 12, 184 + n * 12];
      return [154 + n * 28, 78 + n * 20, 62 + n * 16];
    });
    // 20: Wood planks
    drawTile(20, (x, y, n) => {
      const seam = (y % 4 === 0) ? -24 : ((x === ((y >> 2) * 5) % 16) ? -18 : 0);
      return [162 + seam + n * 18, 124 + seam + n * 16, 78 + seam + n * 14];
    });
    // 21: Silver metal roof
    drawTile(21, (x, y, n) => {
      const rib = (x % 4 === 0) ? -20 : (x % 4 === 1 ? 14 : 0);
      const v = 186 + rib + n * 10;
      return [v - 2, v + 4, v + 10];
    });
    // 22: Solar roof
    drawTile(22, (x, y, n) => {
      const grid = (x % 4 === 0 || y % 4 === 0) ? 28 : 0;
      return [42 + grid + n * 10, 58 + grid + n * 12, 84 + grid + n * 14];
    });
    // 23: Yellow / gold accent
    drawTile(23, (x, y, n) => {
      const edge = (x === 0 || x === 15 || y === 0 || y === 15) ? -24 : 0;
      return [228 + edge + n * 18, 184 + edge + n * 18, 66 + n * 14];
    });
    // 24: Neon glow block (for Creative Build & Disco!)
    drawTile(24, (x, y, n) => {
      const edge = (x === 0 || x === 15 || y === 0 || y === 15);
      const inner = (x === 1 || x === 14 || y === 1 || y === 14);
      if (edge) return [42, 26, 76];
      if (inner) return [72, 244, 255];
      const diag = ((x + y) % 8 < 4);
      return diag ? [255, 78 + n * 24, 224] : [92, 232 + n * 20, 255];
    });

    return canvas;
  }

  function makeAtlasTexture(canvas) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.encoding = THREE.sRGBEncoding;
    tex.flipY = false;
    return tex;
  }

  // ── 2. Fetch and decompress world.bin.gz (zero external hosts) ──
  async function loadVoxels() {
    const res = await fetch('./world.bin.gz');
    if (!res.ok) throw new Error(`世界数据加载失败 (HTTP ${res.status})`);
    const gzBuf = await res.arrayBuffer();
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([gzBuf]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  // ── 3. Face-culled Chunk Mesher with Baked Minecraft Corner AO ──
  const FACES = [
    { dir: [0, 1, 0], shade: 1.00, faceIdx: 0, corners: [[0,1,1],[1,1,1],[1,1,0],[0,1,0]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
    { dir: [0,-1, 0], shade: 0.56, faceIdx: 2, corners: [[0,0,0],[1,0,0],[1,0,1],[0,0,1]], uvs: [[0,0],[1,0],[1,1],[0,1]] },
    { dir: [1, 0, 0], shade: 0.78, faceIdx: 1, corners: [[1,0,1],[1,0,0],[1,1,0],[1,1,1]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
    { dir:[-1, 0, 0], shade: 0.74, faceIdx: 1, corners: [[0,0,0],[0,0,1],[0,1,1],[0,1,0]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
    { dir: [0, 0, 1], shade: 0.88, faceIdx: 1, corners: [[0,0,1],[1,0,1],[1,1,1],[0,1,1]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
    { dir: [0, 0,-1], shade: 0.84, faceIdx: 1, corners: [[1,0,0],[0,0,0],[0,1,0],[1,1,0]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
  ];
  const AO_CURVE = [1.0, 0.84, 0.69, 0.54];
  const DU = 1 / ATLAS_COLS, DV = 1 / ATLAS_ROWS;
  const PAD = 0.0012;

  function buildChunkGeometry(voxels, cx, cz) {
    const get = (x, y, z) => {
      if (x < 0 || x >= W || y < 0 || y >= H || z < 0 || z >= D) return AIR;
      return voxels[(y * D + z) * W + x];
    };
    const isOpaque = (b) => b !== AIR && b !== WATER;

    const solidPos = [], solidUv = [], solidCol = [], solidIdx = [];
    const waterPos = [], waterUv = [], waterCol = [], waterIdx = [];

    const x0 = cx * CHUNK, x1 = Math.min(W, x0 + CHUNK);
    const z0 = cz * CHUNK, z1 = Math.min(D, z0 + CHUNK);

    const vertexAO = (x, y, z, dir, c) => {
      const nx = dir[0], ny = dir[1], nz = dir[2];
      let s1 = 0, s2 = 0, cr = 0;
      if (ny !== 0) {
        const dx = c[0] ? 1 : -1, dz = c[2] ? 1 : -1;
        s1 = isOpaque(get(x + dx, y + ny, z)) ? 1 : 0;
        s2 = isOpaque(get(x, y + ny, z + dz)) ? 1 : 0;
        cr = (s1 && s2) ? 1 : (isOpaque(get(x + dx, y + ny, z + dz)) ? 1 : 0);
      } else if (nx !== 0) {
        const dy = c[1] ? 1 : -1, dz = c[2] ? 1 : -1;
        s1 = isOpaque(get(x + nx, y + dy, z)) ? 1 : 0;
        s2 = isOpaque(get(x + nx, y, z + dz)) ? 1 : 0;
        cr = (s1 && s2) ? 1 : (isOpaque(get(x + nx, y + dy, z + dz)) ? 1 : 0);
      } else {
        const dx = c[0] ? 1 : -1, dy = c[1] ? 1 : -1;
        s1 = isOpaque(get(x + dx, y, z + nz)) ? 1 : 0;
        s2 = isOpaque(get(x, y + dy, z + nz)) ? 1 : 0;
        cr = (s1 && s2) ? 1 : (isOpaque(get(x + dx, y + dy, z + nz)) ? 1 : 0);
      }
      return AO_CURVE[s1 + s2 + cr];
    };

    for (let y = 0; y < H; y++) {
      const yOff = y * D * W;
      let anyInLayer = false;
      for (let z = z0; z < z1; z++) {
        const rowOff = yOff + z * W;
        for (let x = x0; x < x1; x++) {
          const b = voxels[rowOff + x];
          if (b === AIR) continue;
          anyInLayer = true;
          const isW = b === WATER;
          const isNeon = b === NEON_BLOCK;
          const tiles = BLOCK_TILES[b] || [16, 16, 16];

          for (let f = 0; f < 6; f++) {
            const fd = FACES[f];
            const nb = get(x + fd.dir[0], y + fd.dir[1], z + fd.dir[2]);
            if (isW) {
              if (nb !== AIR || f !== 0) continue;
            } else {
              if (isOpaque(nb)) continue;
            }
            const tIdx = tiles[fd.faceIdx];
            const u0 = (tIdx % ATLAS_COLS) * DU + PAD;
            const v0 = Math.floor(tIdx / ATLAS_COLS) * DV + PAD;
            const u1 = u0 + DU - 2 * PAD;
            const v1 = v0 + DV - 2 * PAD;

            const pos = isW ? waterPos : solidPos;
            const uv = isW ? waterUv : solidUv;
            const col = isW ? waterCol : solidCol;
            const idx = isW ? waterIdx : solidIdx;
            const base = pos.length / 3;

            const aos = [1, 1, 1, 1];
            const yDrop = isW ? -0.14 : 0;
            for (let k = 0; k < 4; k++) {
              const c = fd.corners[k];
              pos.push(x + c[0], y + c[1] + yDrop, z + c[2]);
              uv.push(fd.uvs[k][0] ? u1 : u0, fd.uvs[k][1] ? v1 : v0);
              const ao = (isW || isNeon) ? 1.0 : vertexAO(x, y, z, fd.dir, c);
              aos[k] = ao;
              const s = isNeon ? 1.0 : fd.shade * ao;
              col.push(s, s, s);
            }
            if (aos[0] + aos[2] > aos[1] + aos[3]) {
              idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
            } else {
              idx.push(base + 1, base + 2, base + 3, base + 1, base + 3, base);
            }
          }
        }
      }
      if (!anyInLayer && y > 6) break;
    }

    const mkGeo = (p, u, c, ix) => {
      if (!ix.length) return null;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
      g.setIndex(ix);
      g.computeBoundingSphere();
      return g;
    };
    return {
      solid: mkGeo(solidPos, solidUv, solidCol, solidIdx),
      water: mkGeo(waterPos, waterUv, waterCol, waterIdx),
    };
  }

  // ── 4. Articulated Blocky Minecraft Avatar (4 procedural skins!) ──
  const AVATAR_SKINS = {
    lab: {
      label: '科研白大褂',
      skin: '#f2c8a2', hair: '#2a2420', torso: '#f0f4f8', accent: '#2596e8',
      sleeves: '#e6edf4', pants: '#344256', shoes: '#22262e', glasses: '#1e2c3e', helmet: null,
    },
    geo: {
      label: '测绘工程师',
      skin: '#ebbf94', hair: '#241e1a', torso: '#f0821e', accent: '#e8f442',
      sleeves: '#2e5888', pants: '#33404e', shoes: '#463222', glasses: null, helmet: '#ffd228',
    },
    hacker: {
      label: '极客卫衣',
      skin: '#f0c7a4', hair: '#1d2230', torso: '#242d3e', accent: '#48e6ff',
      sleeves: '#1d2433', pants: '#1e232c', shoes: '#3c485e', glasses: '#3ae8ff', helmet: null,
    },
    disco: {
      label: '迪斯科达人',
      skin: '#f2c6a0', hair: '#ff42c6', torso: '#c824a8', accent: '#ffe048',
      sleeves: '#3c88ff', pants: '#2c1c56', shoes: '#ff52be', glasses: '#ffe642', helmet: null,
    },
  };

  function makePixelCanvasTex(w, h, drawFn) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    drawFn(ctx, w, h);
    const tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function createAvatarRig(initialSkin = 'lab') {
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);

    const headGeo = new THREE.BoxGeometry(0.48, 0.48, 0.48);
    const torsoGeo = new THREE.BoxGeometry(0.50, 0.68, 0.28);
    const armGeo = new THREE.BoxGeometry(0.20, 0.64, 0.22);
    const legGeo = new THREE.BoxGeometry(0.22, 0.70, 0.24);
    armGeo.translate(0, -0.26, 0);
    legGeo.translate(0, -0.35, 0);

    const headMesh = new THREE.Mesh(headGeo);
    headMesh.position.set(0, 1.62, 0);
    body.add(headMesh);

    const helmetMesh = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.22, 0.54));
    helmetMesh.position.set(0, 1.80, 0);
    body.add(helmetMesh);

    const torsoMesh = new THREE.Mesh(torsoGeo);
    torsoMesh.position.set(0, 1.04, 0);
    body.add(torsoMesh);

    const armL = new THREE.Mesh(armGeo);
    armL.position.set(-0.36, 1.32, 0);
    body.add(armL);

    const armR = new THREE.Mesh(armGeo);
    armR.position.set(0.36, 1.32, 0);
    body.add(armR);

    // Mini held block in right hand (visible in Build mode!)
    const heldBlock = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.26, 0.26));
    heldBlock.position.set(0, -0.52, -0.18);
    heldBlock.visible = false;
    armR.add(heldBlock);

    const legL = new THREE.Mesh(legGeo);
    legL.position.set(-0.13, 0.70, 0);
    body.add(legL);

    const legR = new THREE.Mesh(legGeo);
    legR.position.set(0.13, 0.70, 0);
    body.add(legR);

    // Floating nameplate sprite
    const plateMat = new THREE.SpriteMaterial({ transparent: true, depthTest: false });
    const plate = new THREE.Sprite(plateMat);
    plate.position.set(0, 2.22, 0);
    plate.scale.set(2.3, 0.44, 1);
    root.add(plate);

    // Ground shadow disc
    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.42, 12),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.03;
    root.add(shadow);

    let activeSkin = initialSkin;
    let ownerName = '';

    function renderNameplate() {
      const s = AVATAR_SKINS[activeSkin] || AVATAR_SKINS.lab;
      const titleText = ownerName ? `${ownerName} · ${s.label}` : `莫干访客 · ${s.label}`;
      const pc = document.createElement('canvas');
      pc.width = 256; pc.height = 48;
      const pctx = pc.getContext('2d');
      pctx.fillStyle = 'rgba(10, 16, 28, 0.72)';
      pctx.beginPath();
      pctx.roundRect(8, 6, 240, 36, 12);
      pctx.fill();
      pctx.strokeStyle = 'rgba(255,255,255,0.28)';
      pctx.lineWidth = 2;
      pctx.stroke();
      pctx.font = '700 18px "PingFang SC", "Microsoft YaHei", sans-serif';
      pctx.textAlign = 'center'; pctx.textBaseline = 'middle';
      pctx.fillStyle = '#f4f9ff';
      pctx.fillText(titleText, 128, 25, 224);
      plateMat.map?.dispose();
      plateMat.map = new THREE.CanvasTexture(pc);
      plateMat.needsUpdate = true;
    }

    function applySkin(skinKey) {
      activeSkin = AVATAR_SKINS[skinKey] ? skinKey : 'lab';
      const s = AVATAR_SKINS[activeSkin];

      // Head 6-face material (face is on -Z because forward is -Z in Three.js!)
      const faceTex = makePixelCanvasTex(8, 8, (ctx) => {
        ctx.fillStyle = s.skin; ctx.fillRect(0, 0, 8, 8);
        // Hair fringe
        ctx.fillStyle = s.hair; ctx.fillRect(0, 0, 8, 2); ctx.fillRect(0, 2, 1, 1); ctx.fillRect(7, 2, 1, 1);
        // Eyes
        ctx.fillStyle = '#ffffff'; ctx.fillRect(1, 3, 2, 1); ctx.fillRect(5, 3, 2, 1);
        ctx.fillStyle = '#182436'; ctx.fillRect(2, 3, 1, 1); ctx.fillRect(5, 3, 1, 1);
        // Glasses / shades
        if (s.glasses) {
          ctx.fillStyle = s.glasses;
          ctx.fillRect(1, 3, 2, 1); ctx.fillRect(5, 3, 2, 1); ctx.fillRect(3, 3, 2, 1);
        }
        // Smile
        ctx.fillStyle = '#a86452'; ctx.fillRect(3, 6, 2, 1);
      });
      const hairTex = makePixelCanvasTex(8, 8, (ctx) => {
        ctx.fillStyle = s.hair; ctx.fillRect(0, 0, 8, 8);
        ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(1, 1, 2, 2); ctx.fillRect(5, 4, 2, 2);
      });
      const sideHeadTex = makePixelCanvasTex(8, 8, (ctx) => {
        ctx.fillStyle = s.skin; ctx.fillRect(0, 0, 8, 8);
        ctx.fillStyle = s.hair; ctx.fillRect(0, 0, 8, 3); ctx.fillRect(3, 3, 5, 3);
      });
      const skinMat = new THREE.MeshBasicMaterial({ color: s.skin });
      const hairMat = new THREE.MeshBasicMaterial({ map: hairTex });
      const sideMat = new THREE.MeshBasicMaterial({ map: sideHeadTex });
      const faceMat = new THREE.MeshBasicMaterial({ map: faceTex });
      // BoxGeometry faces: +X, -X, +Y, -Y, +Z (back), -Z (front!)
      headMesh.material = [sideMat, sideMat, hairMat, skinMat, hairMat, faceMat];

      helmetMesh.visible = !!s.helmet;
      if (s.helmet) helmetMesh.material = new THREE.MeshBasicMaterial({ color: s.helmet });

      // Torso texture (front/back with accent stripe / lab lanyard / neon badge)
      const torsoFront = makePixelCanvasTex(8, 12, (ctx) => {
        ctx.fillStyle = s.torso; ctx.fillRect(0, 0, 8, 12);
        ctx.fillStyle = s.accent;
        if (skinKey === 'lab') {
          ctx.fillRect(3, 0, 2, 5); // cyan lanyard
          ctx.fillStyle = '#ffffff'; ctx.fillRect(3, 5, 2, 2); // badge
          ctx.fillStyle = '#c8d6e4'; ctx.fillRect(3, 7, 2, 5); // coat split
        } else if (skinKey === 'geo') {
          ctx.fillRect(0, 3, 8, 2); ctx.fillRect(0, 7, 8, 2); // reflective bands
        } else {
          ctx.fillRect(2, 3, 4, 4); // chest emblem
        }
      });
      const torsoBack = makePixelCanvasTex(8, 12, (ctx) => {
        ctx.fillStyle = s.torso; ctx.fillRect(0, 0, 8, 12);
        if (skinKey === 'lab') {
          ctx.fillStyle = '#d4e0ec'; ctx.fillRect(3, 6, 2, 6); // back lab coat vent
          ctx.fillStyle = s.accent; ctx.fillRect(2, 2, 4, 1); // subtle lab collar stripe
        } else if (skinKey === 'geo') {
          ctx.fillStyle = s.accent; ctx.fillRect(0, 3, 8, 2); ctx.fillRect(0, 7, 8, 2); // reflective back bands
        } else {
          ctx.fillStyle = s.accent; ctx.fillRect(2, 2, 4, 2); // back hood/collar accent
        }
      });
      const torsoSide = new THREE.MeshBasicMaterial({ color: s.torso });
      const torsoFMat = new THREE.MeshBasicMaterial({ map: torsoFront });
      const torsoBMat = new THREE.MeshBasicMaterial({ map: torsoBack });
      // BoxGeometry faces: +X, -X, +Y, -Y, +Z (back), -Z (front)
      torsoMesh.material = [torsoSide, torsoSide, torsoSide, torsoSide, torsoBMat, torsoFMat];

      const armTex = makePixelCanvasTex(4, 10, (ctx) => {
        ctx.fillStyle = s.sleeves; ctx.fillRect(0, 0, 4, 7);
        ctx.fillStyle = s.skin; ctx.fillRect(0, 7, 4, 3);
      });
      const armMat = new THREE.MeshBasicMaterial({ map: armTex });
      armL.material = armMat;
      armR.material = armMat;

      const legTex = makePixelCanvasTex(4, 10, (ctx) => {
        ctx.fillStyle = s.pants; ctx.fillRect(0, 0, 4, 8);
        ctx.fillStyle = s.shoes; ctx.fillRect(0, 8, 4, 2);
      });
      const legMat = new THREE.MeshBasicMaterial({ map: legTex });
      legL.material = legMat;
      legR.material = legMat;

      renderNameplate();
    }

    applySkin(initialSkin);

    let swingTimer = 0;
    return {
      root,
      applySkin,
      setOwnerName(name) { ownerName = (name || '').trim(); renderNameplate(); },
      triggerSwing() { swingTimer = 0.22; },
      setHeldBlock(blockId, visible) {
        heldBlock.visible = visible;
        if (visible) {
          const rgb = MINIMAP_COLORS[blockId] || [230, 230, 230];
          heldBlock.material = new THREE.MeshBasicMaterial({
            color: (rgb[0] << 16) | (rgb[1] << 8) | rgb[2],
          });
        }
      },
      update(dt, tSec, speed, fly, discoMode, yaw) {
        root.rotation.y = yaw;
        if (swingTimer > 0) swingTimer = Math.max(0, swingTimer - dt);
        const moving = speed > 0.25;
        if (fly) {
          body.rotation.x = moving ? -0.18 : 0;
          body.position.y = Math.sin(tSec * 3.2) * 0.08;
          armL.rotation.x = -0.35 + Math.sin(tSec * 3) * 0.08;
          armR.rotation.x = -0.35 - Math.sin(tSec * 3) * 0.08;
          legL.rotation.x = 0.22;
          legR.rotation.x = 0.12;
        } else if (moving) {
          body.rotation.x = 0;
          const phase = tSec * Math.min(13, 6 + speed * 0.7);
          const amp = Math.min(0.85, 0.35 + speed * 0.05);
          body.position.y = Math.abs(Math.sin(phase)) * 0.06;
          legL.rotation.x = Math.sin(phase) * amp;
          legR.rotation.x = -Math.sin(phase) * amp;
          armL.rotation.x = -Math.sin(phase) * amp * 0.85;
          armR.rotation.x = Math.sin(phase) * amp * 0.85;
          armL.rotation.z = 0; armR.rotation.z = 0;
        } else if (discoMode) {
          // Groove bounce + alternating disco arms!
          const beat = tSec * (124 / 60) * Math.PI * 2;
          body.rotation.x = 0;
          body.position.y = Math.abs(Math.sin(beat * 0.5)) * 0.14;
          legL.rotation.x = Math.sin(beat * 0.5) * 0.18;
          legR.rotation.x = -Math.sin(beat * 0.5) * 0.18;
          armL.rotation.x = -1.1 + Math.sin(beat * 0.5) * 0.45;
          armR.rotation.x = -1.1 - Math.sin(beat * 0.5) * 0.45;
          armL.rotation.z = -0.35;
          armR.rotation.z = 0.35;
        } else {
          body.rotation.x = 0;
          body.position.y = 0;
          legL.rotation.x *= 0.85;
          legR.rotation.x *= 0.85;
          armL.rotation.x = Math.sin(tSec * 2) * 0.04;
          armR.rotation.x = -Math.sin(tSec * 2) * 0.04;
          armL.rotation.z = 0; armR.rotation.z = 0;
        }
        if (swingTimer > 0) {
          armR.rotation.x = -1.4 * Math.sin((swingTimer / 0.22) * Math.PI);
        }
      },
    };
  }

  // ── 5. Rooftop Signs ("莫干山地信实验室") ──
  function buildRooftopSigns(signs) {
    const group = new THREE.Group();
    const frontMats = [];
    const steelMat = new THREE.MeshBasicMaterial({ color: 0x3b4656 });
    const braceMat = new THREE.MeshBasicMaterial({ color: 0x2a3340 });

    for (const s of signs || []) {
      const sg = new THREE.Group();
      sg.position.set(s.x, s.y, s.z);
      sg.rotation.y = s.rotY;
      const sw = s.width, sh = s.height;

      const numPosts = Math.max(5, Math.round(sw / 3.0) + 1);
      const postGeo = new THREE.BoxGeometry(0.18, sh + 0.3, 0.18);
      for (let i = 0; i < numPosts; i++) {
        const px = -sw / 2 + (sw * i) / (numPosts - 1);
        const post = new THREE.Mesh(postGeo, steelMat);
        post.position.set(px, sh / 2 - 0.1, 0);
        sg.add(post);
        if (i % 2 === 0) {
          const strut = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 1.8), braceMat);
          strut.position.set(px, 0.2, -0.9);
          sg.add(strut);
          const diag = new THREE.Mesh(new THREE.BoxGeometry(0.12, sh * 0.72, 0.12), braceMat);
          diag.position.set(px, sh * 0.34, -0.85);
          diag.rotation.x = 0.46;
          sg.add(diag);
        }
      }
      const railGeo = new THREE.BoxGeometry(sw + 0.3, 0.14, 0.14);
      for (const frac of [0.06, 0.34, 0.66, 0.96]) {
        const rail = new THREE.Mesh(railGeo, steelMat);
        rail.position.set(0, sh * frac, 0.04);
        sg.add(rail);
      }

      const pxPerM = 20;
      const cw = Math.round(sw * pxPerM), ch = Math.round(sh * pxPerM);
      const makeLetterTex = (fillStyle, strokeStyle, strokeW) => {
        const c = document.createElement('canvas');
        c.width = cw; c.height = ch;
        const ctx = c.getContext('2d');
        ctx.clearRect(0, 0, cw, ch);
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';

        const zhSize = Math.round(ch * 0.56);
        ctx.font = `900 ${zhSize}px "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif`;
        const chars = Array.from(s.title);
        const spanW = cw * 0.90, step = spanW / chars.length, startX = (cw - spanW) / 2 + step / 2, zhY = ch * 0.38;
        ctx.lineJoin = 'round';
        for (let i = 0; i < chars.length; i++) {
          const cx = startX + i * step;
          if (strokeStyle) { ctx.strokeStyle = strokeStyle; ctx.lineWidth = strokeW; ctx.strokeText(chars[i], cx, zhY); }
          ctx.fillStyle = fillStyle; ctx.fillText(chars[i], cx, zhY);
        }
        const enSize = Math.round(ch * 0.19);
        ctx.font = `800 ${enSize}px "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
        const enY = ch * 0.80;
        if (strokeStyle) { ctx.strokeStyle = strokeStyle; ctx.lineWidth = Math.max(2, strokeW * 0.55); ctx.strokeText(s.subtitle, cw / 2, enY, cw * 0.94); }
        ctx.fillStyle = fillStyle; ctx.fillText(s.subtitle, cw / 2, enY, cw * 0.94);

        const tex = new THREE.CanvasTexture(c);
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.LinearFilter;
        tex.encoding = THREE.sRGBEncoding;
        return tex;
      };

      const planeGeo = new THREE.PlaneGeometry(sw, sh);
      const backMat = new THREE.MeshBasicMaterial({ map: makeLetterTex('#112e68', '#0a1e47', 4), transparent: true, alphaTest: 0.25, side: THREE.DoubleSide });
      const midMat = new THREE.MeshBasicMaterial({ map: makeLetterTex('#1a49a0', '#112e68', 3), transparent: true, alphaTest: 0.25, side: THREE.DoubleSide });
      const frontMat = new THREE.MeshBasicMaterial({ map: makeLetterTex('#ffffff', '#cceeff', 2.4), transparent: true, alphaTest: 0.25, side: THREE.DoubleSide });
      frontMat.color.setHex(0x286ae2);
      frontMats.push(frontMat);

      for (const [mat, zOff] of [[backMat, 0.14], [midMat, 0.24], [frontMat, 0.34]]) {
        const mesh = new THREE.Mesh(planeGeo, mat);
        mesh.position.set(0, sh / 2, zOff);
        sg.add(mesh);
      }
      group.add(sg);
    }

    return {
      group,
      setTheme(mode) {
        if (mode === 'night') {
          steelMat.color.setHex(0x1f2838); braceMat.color.setHex(0x161d29);
          for (const m of frontMats) m.color.setHex(0x7acaff);
        } else if (mode === 'disco') {
          steelMat.color.setHex(0x3a205c); braceMat.color.setHex(0x24133d);
          for (const m of frontMats) m.color.setHex(0xff52d4);
        } else if (mode === 'sunset') {
          steelMat.color.setHex(0x4b4246); braceMat.color.setHex(0x362f33);
          for (const m of frontMats) m.color.setHex(0x4288f5);
        } else {
          steelMat.color.setHex(0x3b4656); braceMat.color.setHex(0x2a3340);
          for (const m of frontMats) m.color.setHex(0x286ae2);
        }
      },
      pulseDisco(tSec) {
        const hue = (tSec * 0.22) % 1;
        for (let i = 0; i < frontMats.length; i++) {
          frontMats[i].color.setHSL((hue + i * 0.18) % 1, 0.95, 0.66);
        }
      },
    };
  }

  // ── 6. Disco World Rig (Giant Mirror Ball + Sweeping Laser Beams + Floating Neon Confetti) ──
  function buildDiscoRig() {
    const group = new THREE.Group();
    group.visible = false;

    // Giant mirror disco ball suspended over the Moganshan Lab plaza / main avenue
    const ballCenter = new THREE.Vector3(282, 68, 326);
    const ballTex = makePixelCanvasTex(32, 16, (ctx) => {
      const palette = ['#ffffff', '#94f2ff', '#ff64d8', '#ffe45e', '#b494ff', '#d6f4ff', '#74ffd2'];
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 32; x++) {
          const pick = Math.floor(hash2(x, y, 77) * palette.length);
          ctx.fillStyle = palette[pick];
          ctx.fillRect(x, y, 1, 1);
          if ((x + y) % 4 === 0) {
            ctx.fillStyle = 'rgba(20,10,40,0.35)';
            ctx.fillRect(x, y, 1, 1);
          }
        }
      }
    });
    const ball = new THREE.Mesh(
      new THREE.IcosahedronGeometry(6.8, 1),
      new THREE.MeshBasicMaterial({ map: ballTex, fog: false })
    );
    ball.position.copy(ballCenter);
    group.add(ball);

    // Outer neon halo ring around the disco ball
    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(9.2, 0.35, 6, 24),
      new THREE.MeshBasicMaterial({ color: 0xff52dc, transparent: true, opacity: 0.78, fog: false })
    );
    halo.position.copy(ballCenter);
    halo.rotation.x = Math.PI * 0.38;
    group.add(halo);

    // 8 sweeping volumetric laser beams radiating down onto the campus & lab towers!
    const beamColors = [0xff42c8, 0x42e8ff, 0xffe442, 0x62ff82, 0xb85cff, 0x42e8ff, 0xff42c8, 0xff8a42];
    const beams = [];
    const beamGeo = new THREE.ConeGeometry(7.5, 92, 6, 1, true);
    beamGeo.translate(0, -46, 0);
    for (let i = 0; i < beamColors.length; i++) {
      const bm = new THREE.Mesh(
        beamGeo,
        new THREE.MeshBasicMaterial({
          color: beamColors[i], transparent: true, opacity: 0.16,
          side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
        })
      );
      bm.position.copy(ballCenter);
      bm.userData = { baseAngle: (i / beamColors.length) * Math.PI * 2, tilt: 0.55 + (i % 3) * 0.22, speed: 0.45 + (i % 2) * 0.25 };
      group.add(bm);
      beams.push(bm);
    }

    // Floating colorful neon voxel confetti particles across the lab plaza
    const pCount = 240;
    const pPos = new Float32Array(pCount * 3);
    const pCol = new Float32Array(pCount * 3);
    const cTmp = new THREE.Color();
    for (let i = 0; i < pCount; i++) {
      pPos[i * 3]     = 175 + hash2(i, 1, 88) * 180;
      pPos[i * 3 + 1] = 8   + hash2(i, 2, 88) * 58;
      pPos[i * 3 + 2] = 220 + hash2(i, 3, 88) * 200;
      cTmp.setHSL(hash2(i, 4, 88), 0.95, 0.65);
      pCol[i * 3] = cTmp.r; pCol[i * 3 + 1] = cTmp.g; pCol[i * 3 + 2] = cTmp.b;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
    pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
    const particles = new THREE.Points(
      pGeo,
      new THREE.PointsMaterial({ size: 1.8, vertexColors: true, transparent: true, opacity: 0.9, fog: false })
    );
    group.add(particles);

    return {
      group,
      update(dt, tSec) {
        if (!group.visible) return;
        ball.rotation.y += dt * 0.95;
        ball.rotation.x = Math.sin(tSec * 0.7) * 0.14;
        halo.rotation.z += dt * 1.1;
        halo.material.color.setHSL((tSec * 0.25) % 1, 0.95, 0.62);
        for (const bm of beams) {
          const a = bm.userData.baseAngle + tSec * bm.userData.speed;
          const tilt = bm.userData.tilt + Math.sin(tSec * 1.6 + bm.userData.baseAngle) * 0.14;
          bm.rotation.set(Math.cos(a) * tilt, 0, Math.sin(a) * tilt);
        }
        const arr = pGeo.attributes.position.array;
        for (let i = 0; i < pCount; i++) {
          arr[i * 3 + 1] += dt * (1.2 + (i % 4) * 0.45);
          if (arr[i * 3 + 1] > 68) arr[i * 3 + 1] = 7;
        }
        pGeo.attributes.position.needsUpdate = true;
      },
    };
  }

  // ── 7. Procedural Web Audio Disco Synth (Muted by default, zero external audio!) ──
  function createDiscoAudio() {
    let ctx = null, timer = null, step = 0, playing = false;
    const bassNotes = [55, 55, 65.41, 73.42, 82.41, 73.42, 65.41, 49];
    const leadNotes = [440, 0, 523.25, 587.33, 659.25, 0, 587.33, 523.25];

    function tick() {
      if (!ctx) return;
      const now = ctx.currentTime;
      // Kick on beats 0, 2, 4, 6
      if (step % 2 === 0) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.frequency.setValueAtTime(140, now);
        osc.frequency.exponentialRampToValueAtTime(38, now + 0.12);
        g.gain.setValueAtTime(0.18, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
        osc.connect(g).connect(ctx.destination);
        osc.start(now); osc.stop(now + 0.15);
      }
      // Funky octave disco bass
      const bf = bassNotes[step % bassNotes.length] * (step % 2 === 1 ? 2 : 1);
      const bOsc = ctx.createOscillator();
      const bG = ctx.createGain();
      bOsc.type = 'sawtooth';
      bOsc.frequency.setValueAtTime(bf, now);
      bG.gain.setValueAtTime(0.06, now);
      bG.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      bOsc.connect(bG).connect(ctx.destination);
      bOsc.start(now); bOsc.stop(now + 0.19);

      // Synth sparkle
      const lf = leadNotes[step % leadNotes.length];
      if (lf > 0) {
        const lOsc = ctx.createOscillator();
        const lG = ctx.createGain();
        lOsc.type = 'triangle';
        lOsc.frequency.setValueAtTime(lf, now);
        lG.gain.setValueAtTime(0.045, now);
        lG.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        lOsc.connect(lG).connect(ctx.destination);
        lOsc.start(now); lOsc.stop(now + 0.17);
      }
      step++;
    }

    return {
      isPlaying: () => playing,
      start() {
        if (playing) return;
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!ctx) ctx = new AC();
        if (ctx.state === 'suspended') ctx.resume();
        playing = true;
        tick();
        timer = setInterval(tick, Math.round(60000 / 124 / 2)); // 124 BPM 8th notes
      },
      stop() {
        playing = false;
        if (timer) { clearInterval(timer); timer = null; }
      },
    };
  }

  // ── 8. 3D DDA Voxel Raycaster (for Creative Build mode) ──
  function raycastVoxels(voxels, ox, oy, oz, dx, dy, dz, maxDist) {
    let x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);
    const stepX = dx > 0 ? 1 : (dx < 0 ? -1 : 0);
    const stepY = dy > 0 ? 1 : (dy < 0 ? -1 : 0);
    const stepZ = dz > 0 ? 1 : (dz < 0 ? -1 : 0);
    const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : 1e9;
    const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : 1e9;
    const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : 1e9;
    let tMaxX = dx > 0 ? (x + 1 - ox) * tDeltaX : (dx < 0 ? (ox - x) * tDeltaX : 1e9);
    let tMaxY = dy > 0 ? (y + 1 - oy) * tDeltaY : (dy < 0 ? (oy - y) * tDeltaY : 1e9);
    let tMaxZ = dz > 0 ? (z + 1 - oz) * tDeltaZ : (dz < 0 ? (oz - z) * tDeltaZ : 1e9);
    let nx = 0, ny = 0, nz = 0, dist = 0;

    for (let i = 0; i < 64 && dist <= maxDist; i++) {
      if (x >= 0 && x < W && y >= 0 && y < H && z >= 0 && z < D) {
        const b = voxels[(y * D + z) * W + x];
        if (b !== AIR && b !== WATER) {
          return { hit: [x, y, z], place: [x + nx, y + ny, z + nz], normal: [nx, ny, nz], block: b };
        }
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        dist = tMaxX; tMaxX += tDeltaX; x += stepX; nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY < tMaxZ) {
        dist = tMaxY; tMaxY += tDeltaY; y += stepY; nx = 0; ny = -stepY; nz = 0;
      } else {
        dist = tMaxZ; tMaxZ += tDeltaZ; z += stepZ; nx = 0; ny = 0; nz = -stepZ;
      }
    }
    return null;
  }

  // ── 9. Minimap ──
  function renderMinimapBase(voxels) {
    const off = document.createElement('canvas');
    off.width = W; off.height = D;
    const ctx = off.getContext('2d');
    const img = ctx.createImageData(W, D);
    const data = img.data;
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        let topY = 0, topB = AIR;
        for (let y = H - 1; y >= 0; y--) {
          const b = voxels[(y * D + z) * W + x];
          if (b !== AIR) { topY = y; topB = b; break; }
        }
        const rgb = MINIMAP_COLORS[topB] || [120, 120, 120];
        const boost = 0.85 + Math.min(0.35, (topY - 4) * 0.012);
        const p = (z * W + x) * 4;
        data[p] = Math.min(255, rgb[0] * boost);
        data[p + 1] = Math.min(255, rgb[1] * boost);
        data[p + 2] = Math.min(255, rgb[2] * boost);
        data[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return off;
  }

  // ── 10. Main Boot ──
  async function boot() {
    const canvas = document.getElementById('viewport');
    const loader = document.getElementById('loader');
    const loaderStatus = document.getElementById('loader-status');
    const loaderBar = document.getElementById('loader-bar');
    const toastEl = document.getElementById('toast');
    let toastTimer = null;
    const showToast = (msg) => {
      toastEl.textContent = msg;
      toastEl.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
    };

    const metaRes = await fetch('./meta.json');
    if (!metaRes.ok) throw new Error(`场景配置加载失败 (HTTP ${metaRes.status})`);
    META = await metaRes.json();
    W = META.width;
    H = META.height;
    D = META.depth;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.outputEncoding = THREE.sRGBEncoding;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.15, 720);
    camera.rotation.order = 'YXZ';

    const dayCanvas = buildAtlasCanvas('day');
    const atlasDay = makeAtlasTexture(dayCanvas);
    const atlasNight = makeAtlasTexture(buildAtlasCanvas('night'));
    const atlasDisco = makeAtlasTexture(buildAtlasCanvas('disco'));

    const solidMat = new THREE.MeshBasicMaterial({ map: atlasDay, vertexColors: true });
    const waterMat = new THREE.MeshBasicMaterial({ map: atlasDay, vertexColors: true, transparent: true, opacity: 0.78 });

    const TIMES = {
      day:    { sky: 0x86c5f8, fog: 0xaad6fa, tint: 0xffffff, waterTint: 0xdff4ff, cloud: 0xffffff, cloudOp: 0.86, stars: 0.0 },
      sunset: { sky: 0xd9805b, fog: 0xe69f78, tint: 0xffd7b8, waterTint: 0xf7b999, cloud: 0xffe2cc, cloudOp: 0.82, stars: 0.18 },
      night:  { sky: 0x0b1528, fog: 0x111f38, tint: 0x6b82ab, waterTint: 0x45608a, cloud: 0x263858, cloudOp: 0.45, stars: 0.95 },
      disco:  { sky: 0x11052b, fog: 0x1f0b47, tint: 0xe8d8ff, waterTint: 0x90e8ff, cloud: 0xff62dc, cloudOp: 0.56, stars: 1.0 },
    };

    // Blocky clouds
    const cloudGroup = new THREE.Group();
    const cloudMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.86 });
    const cloudGeo = new THREE.BoxGeometry(1, 2.2, 1);
    for (let i = 0; i < 42; i++) {
      const cw = 18 + hash2(i, 1, 5) * 34, cd = 14 + hash2(i, 2, 5) * 28;
      const m = new THREE.Mesh(cloudGeo, cloudMat);
      m.scale.set(cw, 1, cd);
      m.position.set(hash2(i, 3, 5) * (W + 140) - 70, 76 + (i % 3) * 3.5, hash2(i, 4, 5) * (D + 140) - 70);
      cloudGroup.add(m);
    }
    scene.add(cloudGroup);

    // Sun & Stars
    const sunMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(42, 42),
      new THREE.MeshBasicMaterial({ color: 0xfff6cf, side: THREE.DoubleSide, fog: false })
    );
    scene.add(sunMesh);

    const starPos = [];
    for (let i = 0; i < 520; i++) {
      const th = hash2(i, 11, 2) * Math.PI * 2;
      const ph = hash2(i, 12, 2) * Math.PI * 0.46;
      const rad = 420;
      starPos.push(W * 0.5 + rad * Math.cos(ph) * Math.cos(th), 30 + rad * Math.sin(ph), D * 0.5 + rad * Math.cos(ph) * Math.sin(th));
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    const starMat = new THREE.PointsMaterial({ color: 0xeaf4ff, size: 2.3, transparent: true, opacity: 0, fog: false });
    scene.add(new THREE.Points(starGeo, starMat));

    const rooftopSigns = buildRooftopSigns(META.rooftopSigns);
    scene.add(rooftopSigns.group);

    const discoRig = buildDiscoRig();
    scene.add(discoRig.group);
    const discoAudio = createDiscoAudio();

    const discoBanner = document.getElementById('disco-banner');
    const musicBtn = document.getElementById('btn-music');
    let currentTime = 'day';
    let mpSocket = null;
    let mpConnected = false;
    let isAdmin = false;
    let selfDisplayName = '';

    function sendMp(obj) {
      if (mpSocket && mpSocket.readyState === WebSocket.OPEN) {
        try { mpSocket.send(JSON.stringify(obj)); } catch {}
      }
    }

    function setTime(mode, fromUser = true) {
      const prevTime = currentTime;
      currentTime = TIMES[mode] ? mode : 'day';
      const t = TIMES[currentTime];
      scene.background = new THREE.Color(t.sky);
      scene.fog = new THREE.Fog(t.fog, currentTime === 'disco' ? 190 : 210, 470);
      solidMat.map = currentTime === 'disco' ? atlasDisco : (currentTime === 'night' ? atlasNight : atlasDay);
      solidMat.needsUpdate = true;
      solidMat.color.setHex(t.tint);
      waterMat.color.setHex(t.waterTint);
      cloudMat.color.setHex(t.cloud);
      cloudMat.opacity = t.cloudOp;
      starMat.opacity = t.stars;
      starMat.color.setHex(currentTime === 'disco' ? 0xffc6ff : 0xeaf4ff);
      rooftopSigns.setTheme(currentTime);
      discoRig.group.visible = currentTime === 'disco';
      discoBanner.classList.toggle('show', currentTime === 'disco');
      musicBtn.classList.toggle('show', currentTime === 'disco');
      if (currentTime !== 'disco' && discoAudio.isPlaying()) {
        discoAudio.stop();
        musicBtn.textContent = '🔇 音乐';
        musicBtn.classList.remove('on');
      }
      sunMesh.visible = currentTime === 'day' || currentTime === 'sunset';
      if (currentTime === 'sunset') {
        sunMesh.position.set(-160, 72, D * 0.45);
        sunMesh.material.color.setHex(0xffbe7a);
      } else {
        sunMesh.position.set(W * 0.85, 220, -140);
        sunMesh.material.color.setHex(0xfff6cf);
      }
      sunMesh.lookAt(W * 0.5, 20, D * 0.5);
      document.querySelectorAll('[data-time]').forEach((b) => b.classList.toggle('active', b.dataset.time === currentTime));
      if (fromUser && mpConnected) {
        if (currentTime === 'disco' && prevTime !== 'disco') sendMp({ type: 'disco', active: true });
        else if (prevTime === 'disco' && currentTime !== 'disco') sendMp({ type: 'disco', active: false });
      }
    }

    musicBtn.onclick = () => {
      if (discoAudio.isPlaying()) {
        discoAudio.stop();
        musicBtn.textContent = '🔇 音乐';
        musicBtn.classList.remove('on');
      } else {
        discoAudio.start();
        musicBtn.textContent = '🔊 音乐';
        musicBtn.classList.add('on');
      }
    };

    // Load voxels + keep original snapshot for instant Reset
    loaderStatus.textContent = '正在解压莫干山地信实验室体素数据…';
    loaderBar.style.width = '18%';
    const voxels = await loadVoxels();
    const originalVoxels = new Uint8Array(voxels);

    const isSolid = (x, y, z) => {
      const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
      if (ix < 0 || ix >= W || iy < 0 || iy >= H || iz < 0 || iz >= D) return iy < 0;
      const b = voxels[(iy * D + iz) * W + ix];
      return b !== AIR && b !== WATER;
    };

    // Player, Camera (1P/3P), Avatar, and Build state
    const params = new URLSearchParams(location.search);
    const player = { x: 325, y: 6, z: 351, vx: 0, vy: 0, vz: 0, yaw: 0.72, pitch: 0.24, fly: true, onGround: false };
    const EYE = 1.68, RAD = 0.32, PH = 1.85;

    let thirdPerson = params.get('cam') === '3p';
    let buildMode = params.get('build') === '1';
    let selectedSlot = 0;
    let currentSkin = AVATAR_SKINS[params.get('avatar')] ? params.get('avatar') : 'lab';

    const avatar = createAvatarRig(currentSkin);
    avatar.root.visible = thirdPerson;
    scene.add(avatar.root);

    // Best-effort load logged-in Mogan Home member display name for the 3P avatar nameplate
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((u) => {
        if (u && (u.display_name || u.username)) {
          selfDisplayName = u.display_name || u.username;
          avatar.setOwnerName(selfDisplayName);
          if (u.role === 'admin' || u.role === 'superadmin') isAdmin = true;
          renderRoster();
        }
      })
      .catch(() => {});

    // Wireframe target indicator + placement ghost for Build mode
    const wireBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02)),
      new THREE.LineBasicMaterial({ color: 0xffd858, depthTest: true })
    );
    wireBox.visible = false;
    scene.add(wireBox);

    const placeGhost = new THREE.Mesh(
      new THREE.BoxGeometry(0.98, 0.98, 0.98),
      new THREE.MeshBasicMaterial({ color: 0x62e8ff, transparent: true, opacity: 0.28, depthWrite: false })
    );
    placeGhost.visible = false;
    scene.add(placeGhost);

    // Chunk registry for instant <3ms live re-meshing during Build Mode
    const worldGroup = new THREE.Group();
    scene.add(worldGroup);
    const chunkMap = new Map();

    function rebuildChunk(cx, cz) {
      if (cx < 0 || cz < 0 || cx >= Math.ceil(W / CHUNK) || cz >= Math.ceil(D / CHUNK)) return;
      const key = `${cx},${cz}`;
      const old = chunkMap.get(key);
      if (old) {
        if (old.solid) { worldGroup.remove(old.solid); old.solid.geometry.dispose(); }
        if (old.water) { worldGroup.remove(old.water); old.water.geometry.dispose(); }
      }
      const { solid, water } = buildChunkGeometry(voxels, cx, cz);
      const entry = { solid: null, water: null };
      if (solid) { entry.solid = new THREE.Mesh(solid, solidMat); worldGroup.add(entry.solid); }
      if (water) { entry.water = new THREE.Mesh(water, waterMat); entry.water.renderOrder = 2; worldGroup.add(entry.water); }
      chunkMap.set(key, entry);
    }

    // Build Mode edit storage (syncs via /ws/voxel when online, falls back to localStorage offline)
    const STORAGE_KEY = 'mogan.voxel.edits.v2';
    const undoStack = [];
    const editMap = new Map(); // "x,y,z" -> blockId
    const buildCountEl = document.getElementById('build-count');
    const buildSyncNoteEl = document.getElementById('build-sync-note');
    const resetBtn = document.getElementById('btn-reset');

    function syncEditCounter() {
      buildCountEl.textContent = `已修改 ${editMap.size} 块`;
      if (!mpConnected) {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify([...editMap.entries()]));
        } catch {}
      }
    }

    function updateResetAccess() {
      resetBtn.style.display = (!mpConnected || isAdmin) ? '' : 'none';
      buildSyncNoteEl.textContent = mpConnected ? '（全园实时同步）' : '（本地保存）';
    }

    function applyBlockChange(x, y, z, newId, recordUndo = true, rebuildNow = true, broadcastNet = false) {
      if (x < 0 || x >= W || y <= 1 || y >= H || z < 0 || z >= D) return false;
      const idx = (y * D + z) * W + x;
      const prevId = voxels[idx];
      if (prevId === newId) return false;
      voxels[idx] = newId;
      if (recordUndo) {
        undoStack.push({ x, y, z, prevId, newId });
        if (undoStack.length > 250) undoStack.shift();
      }
      const k = `${x},${y},${z}`;
      if (newId === originalVoxels[idx]) editMap.delete(k);
      else editMap.set(k, newId);
      syncEditCounter();
      if (broadcastNet && mpConnected) {
        sendMp({ type: 'block', x, y, z, blockId: newId });
      }
      if (rebuildNow) {
        const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
        rebuildChunk(cx, cz);
        if (x % CHUNK === 0) rebuildChunk(cx - 1, cz);
        if (x % CHUNK === CHUNK - 1) rebuildChunk(cx + 1, cz);
        if (z % CHUNK === 0) rebuildChunk(cx, cz - 1);
        if (z % CHUNK === CHUNK - 1) rebuildChunk(cx, cz + 1);
        // Update single minimap pixel
        let topY = 0, topB = AIR;
        for (let yy = H - 1; yy >= 0; yy--) {
          const b = voxels[(yy * D + z) * W + x];
          if (b !== AIR) { topY = yy; topB = b; break; }
        }
        const rgb = MINIMAP_COLORS[topB] || [120, 120, 120];
        const boost = 0.85 + Math.min(0.35, (topY - 4) * 0.012);
        const bctx = minimapBase.getContext('2d');
        bctx.fillStyle = `rgb(${Math.min(255, rgb[0] * boost)|0},${Math.min(255, rgb[1] * boost)|0},${Math.min(255, rgb[2] * boost)|0})`;
        bctx.fillRect(x, z, 1, 1);
      }
      return true;
    }

    function resetCampusLocal() {
      const dirtyChunks = new Set();
      for (const k of editMap.keys()) {
        const [x, y, z] = k.split(',').map(Number);
        const idx = (y * D + z) * W + x;
        voxels[idx] = originalVoxels[idx];
        const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) dirtyChunks.add(`${cx + dx},${cz + dz}`);
      }
      editMap.clear();
      undoStack.length = 0;
      syncEditCounter();
      for (const ck of dirtyChunks) {
        const [cx, cz] = ck.split(',').map(Number);
        rebuildChunk(cx, cz);
      }
      const fresh = renderMinimapBase(voxels);
      minimapBase.getContext('2d').drawImage(fresh, 0, 0);
    }

    // Restore saved local edits from browser storage
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      for (const [k, b] of saved) {
        const [x, y, z] = k.split(',').map(Number);
        applyBlockChange(x, y, z, b, false, false);
      }
    } catch {}

    // Minimap base (after restoring edits)
    const minimapBase = renderMinimapBase(voxels);
    const minimapCanvas = document.getElementById('minimap');
    const minimapCtx = minimapCanvas.getContext('2d');

    // UI wiring
    const modeBtn = document.getElementById('btn-mode');
    const camBtn = document.getElementById('btn-cam');
    const buildBtn = document.getElementById('btn-build');
    const avatarBar = document.getElementById('avatar-bar');
    const buildPanel = document.getElementById('build-panel');
    const touchBreakBtn = document.getElementById('btn-touch-break');
    const touchPlaceBtn = document.getElementById('btn-touch-place');

    function updateModePill() {
      modeBtn.textContent = player.fly ? '飞行中' : '步行中';
      modeBtn.className = `pill ${player.fly ? 'pill--fly' : 'pill--walk'}`;
    }
    function updateCamUI() {
      camBtn.textContent = thirdPerson ? '第三人称' : '第一人称';
      camBtn.classList.toggle('pill--3p', thirdPerson);
      avatar.root.visible = thirdPerson;
      avatarBar.classList.toggle('show', thirdPerson);
      document.body.classList.toggle('cam-3p', thirdPerson);
    }
    function updateBuildUI() {
      buildBtn.textContent = buildMode ? '建造模式' : '探索模式';
      buildBtn.classList.toggle('pill--build', buildMode);
      buildPanel.classList.toggle('show', buildMode);
      document.body.classList.toggle('build-on', buildMode);
      canvas.classList.toggle('build-cursor', buildMode);
      touchBreakBtn.classList.toggle('show', buildMode);
      touchPlaceBtn.classList.toggle('show', buildMode);
      avatar.setHeldBlock(HOTBAR_ITEMS[selectedSlot].id, buildMode);
      if (!buildMode) { wireBox.visible = false; placeGhost.visible = false; }
    }

    modeBtn.onclick = () => { player.fly = !player.fly; player.vy = 0; updateModePill(); };
    camBtn.onclick = () => { thirdPerson = !thirdPerson; updateCamUI(); showToast(thirdPerson ? '已切换至第三人称（显示角色）' : '已切换至第一人称'); };
    buildBtn.onclick = () => { buildMode = !buildMode; updateBuildUI(); showToast(buildMode ? '已进入创意建造模式（左键拆 / 右键放）' : '已切回安全探索模式'); };

    document.querySelectorAll('[data-avatar]').forEach((b) => {
      b.classList.toggle('active', b.dataset.avatar === currentSkin);
      b.onclick = () => {
        currentSkin = b.dataset.avatar;
        avatar.applySkin(currentSkin);
        document.querySelectorAll('[data-avatar]').forEach((x) => x.classList.toggle('active', x.dataset.avatar === currentSkin));
      };
    });

    // Build 9-slot Hotbar with pixel-art block icons cropped straight from dayCanvas!
    const hotbarEl = document.getElementById('hotbar');
    HOTBAR_ITEMS.forEach((item, idx) => {
      const slot = document.createElement('button');
      slot.className = 'slot' + (idx === selectedSlot ? ' active' : '');
      slot.innerHTML = `<span class="slot-num">${idx + 1}</span><canvas width="16" height="16"></canvas><span class="slot-name">${item.name}</span>`;
      const ic = slot.querySelector('canvas').getContext('2d');
      const tIdx = (BLOCK_TILES[item.id] || [16, 16, 16])[1];
      ic.drawImage(dayCanvas, (tIdx % ATLAS_COLS) * TILE_PX, Math.floor(tIdx / ATLAS_COLS) * TILE_PX, TILE_PX, TILE_PX, 0, 0, 16, 16);
      slot.onclick = () => selectSlot(idx);
      hotbarEl.appendChild(slot);
    });
    function selectSlot(idx) {
      selectedSlot = ((idx % HOTBAR_ITEMS.length) + HOTBAR_ITEMS.length) % HOTBAR_ITEMS.length;
      hotbarEl.querySelectorAll('.slot').forEach((s, i) => s.classList.toggle('active', i === selectedSlot));
      avatar.setHeldBlock(HOTBAR_ITEMS[selectedSlot].id, buildMode);
    }

    // ── Multiplayer Remote Peers & Online Roster (/ws/voxel) ──
    const remotePeers = new Map(); // connId -> peer state + 3D avatar rig
    const onlineBtn = document.getElementById('btn-online');
    const onlineLabel = document.getElementById('online-label');
    const rosterPanel = document.getElementById('roster-panel');
    const rosterStatus = document.getElementById('roster-status');
    const rosterList = document.getElementById('roster-list');

    onlineBtn.onclick = () => rosterPanel.classList.toggle('show');

    function upsertRemotePeer(p) {
      let peer = remotePeers.get(p.id);
      if (!peer) {
        const rig = createAvatarRig(p.skin || 'lab');
        rig.setOwnerName(p.name || '同事');
        rig.root.position.set(p.x ?? 325, p.y ?? 6, p.z ?? 351);
        rig.setHeldBlock(p.held || WHITE_QUARTZ, (p.held || 0) > 0);
        scene.add(rig.root);
        peer = {
          id: p.id,
          name: p.name || '同事',
          skin: p.skin || 'lab',
          rig,
          x: p.x ?? 325, y: p.y ?? 6, z: p.z ?? 351,
          tx: p.x ?? 325, ty: p.y ?? 6, tz: p.z ?? 351,
          yaw: p.yaw ?? 0, tyaw: p.yaw ?? 0,
          fly: !!p.fly, speed: p.speed || 0, held: p.held || 0,
        };
        remotePeers.set(p.id, peer);
      } else {
        peer.tx = p.x ?? peer.tx;
        peer.ty = p.y ?? peer.ty;
        peer.tz = p.z ?? peer.tz;
        peer.tyaw = p.yaw ?? peer.tyaw;
        peer.fly = !!p.fly;
        peer.speed = p.speed || 0;
        if (p.skin && p.skin !== peer.skin) {
          peer.skin = p.skin;
          peer.rig.applySkin(peer.skin);
        }
        const nextHeld = p.held || 0;
        if (nextHeld !== peer.held) {
          peer.held = nextHeld;
          peer.rig.setHeldBlock(nextHeld || WHITE_QUARTZ, nextHeld > 0);
        }
      }
      return peer;
    }

    function removeRemotePeer(id) {
      const peer = remotePeers.get(id);
      if (!peer) return null;
      scene.remove(peer.rig.root);
      remotePeers.delete(id);
      return peer;
    }

    function clearRemotePeers() {
      for (const id of [...remotePeers.keys()]) removeRemotePeer(id);
    }

    function renderRoster() {
      const total = 1 + remotePeers.size;
      onlineBtn.classList.toggle('offline', !mpConnected);
      onlineLabel.textContent = mpConnected ? `在线 ${total} 人` : '单人离线';
      rosterStatus.textContent = mpConnected ? `实时联机 · ${total} 人` : '未登录 / 单人模式';
      rosterList.innerHTML = '';

      const selfRow = document.createElement('div');
      selfRow.className = 'roster-row';
      const selfLabel = (AVATAR_SKINS[currentSkin] || AVATAR_SKINS.lab).label;
      selfRow.innerHTML = `<span class="roster-meta"><span class="roster-name">${selfDisplayName || '莫干访客'}</span><span class="roster-tag">我 · ${selfLabel}</span></span>`;
      rosterList.appendChild(selfRow);

      for (const peer of remotePeers.values()) {
        const row = document.createElement('div');
        row.className = 'roster-row';
        const meta = document.createElement('span');
        meta.className = 'roster-meta';
        const nm = document.createElement('span');
        nm.className = 'roster-name';
        nm.textContent = peer.name;
        const tag = document.createElement('span');
        tag.className = 'roster-tag';
        tag.textContent = (AVATAR_SKINS[peer.skin] || AVATAR_SKINS.lab).label;
        meta.append(nm, tag);
        const tp = document.createElement('button');
        tp.type = 'button';
        tp.className = 'roster-tp';
        tp.textContent = '传送';
        tp.onclick = () => {
          player.x = Math.max(2, Math.min(W - 2, peer.x + 2.4));
          player.y = Math.max(2, Math.min(H + 60, peer.y + (peer.fly ? 0 : 0.4)));
          player.z = Math.max(2, Math.min(D - 2, peer.z + 2.4));
          player.vx = player.vy = player.vz = 0;
          player.yaw = Math.atan2(player.x - peer.x, player.z - peer.z);
          player.fly = peer.fly;
          updateModePill();
          rosterPanel.classList.remove('show');
          showToast(`已传送到 ${peer.name} 身旁`);
        };
        row.append(meta, tp);
        rosterList.appendChild(row);
      }
    }

    let reconnectDelay = 2000;
    function connectMultiplayer() {
      if (location.protocol !== 'http:' && location.protocol !== 'https:') {
        updateResetAccess();
        renderRoster();
        return;
      }
      const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProto}//${location.host}/ws/voxel`);
      mpSocket = ws;

      ws.onmessage = (evt) => {
        let msg;
        try { msg = JSON.parse(evt.data); } catch { return; }

        if (msg.type === 'hello') {
          mpConnected = true;
          reconnectDelay = 2000;
          if (msg.me) {
            selfDisplayName = msg.me.display_name || msg.me.username || selfDisplayName;
            isAdmin = !!msg.me.is_admin;
            avatar.setOwnerName(selfDisplayName);
          }
          updateResetAccess();
          clearRemotePeers();
          // Sync authoritative shared world edits from server
          resetCampusLocal();
          const dirty = new Set();
          for (const entry of (msg.edits || [])) {
            const [ex, ey, ez, eb] = entry;
            if (applyBlockChange(ex, ey, ez, eb, false, false, false)) {
              const cx = Math.floor(ex / CHUNK), cz = Math.floor(ez / CHUNK);
              for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) dirty.add(`${cx + dx},${cz + dz}`);
            }
          }
          for (const ck of dirty) {
            const [cx, cz] = ck.split(',').map(Number);
            rebuildChunk(cx, cz);
          }
          if (dirty.size > 0) {
            const fresh = renderMinimapBase(voxels);
            minimapBase.getContext('2d').drawImage(fresh, 0, 0);
          }
          for (const p of (msg.players || [])) upsertRemotePeer(p);
          if (msg.disco && currentTime !== 'disco') {
            setTime('disco', false);
            showToast('🪩 园区正在举行全园迪斯科派对！');
          }
          renderRoster();
          sendMp({
            type: 'state',
            x: player.x, y: player.y, z: player.z,
            yaw: player.yaw, pitch: player.pitch,
            fly: player.fly, skin: currentSkin,
            held: buildMode ? HOTBAR_ITEMS[selectedSlot].id : 0,
            speed: 0,
          });
          return;
        }
        if (msg.type === 'join' && msg.player) {
          upsertRemotePeer(msg.player);
          renderRoster();
          showToast(`✨ ${msg.player.name} 进入了园区`);
          return;
        }
        if (msg.type === 'leave' && msg.id) {
          const left = removeRemotePeer(msg.id);
          renderRoster();
          if (left) showToast(`${left.name} 离开了园区`);
          return;
        }
        if (msg.type === 'state' && msg.player) {
          const existed = remotePeers.has(msg.player.id);
          upsertRemotePeer(msg.player);
          if (!existed) renderRoster();
          return;
        }
        if (msg.type === 'swing' && msg.id) {
          remotePeers.get(msg.id)?.rig.triggerSwing();
          return;
        }
        if (msg.type === 'block') {
          applyBlockChange(msg.x, msg.y, msg.z, msg.blockId, false, true, false);
          return;
        }
        if (msg.type === 'disco') {
          if (msg.active) {
            setTime('disco', false);
            showToast(`🪩 ${msg.by || '同事'} 开启了全园迪斯科派对！`);
          } else if (currentTime === 'disco') {
            setTime('day', false);
            showToast(`${msg.by || '同事'} 结束了迪斯科派对`);
          }
          return;
        }
        if (msg.type === 'reset') {
          resetCampusLocal();
          showToast(`管理员 ${msg.by || ''} 已重置园区至原始实景`);
          return;
        }
        if (msg.type === 'error' && msg.message) {
          showToast(msg.message);
        }
      };

      ws.onclose = (evt) => {
        if (mpSocket === ws) mpSocket = null;
        mpConnected = false;
        clearRemotePeers();
        updateResetAccess();
        renderRoster();
        // 4401 = not logged in, 4403 = games disabled -> stay offline without reconnect loop
        if (evt.code === 4401 || evt.code === 4403) return;
        setTimeout(() => {
          reconnectDelay = Math.min(10000, reconnectDelay * 1.6);
          connectMultiplayer();
        }, reconnectDelay);
      };
      ws.onerror = () => { try { ws.close(); } catch {} };
    }

    document.getElementById('btn-undo').onclick = () => {
      const last = undoStack.pop();
      if (!last) { showToast('没有可撤销的方块修改'); return; }
      applyBlockChange(last.x, last.y, last.z, last.prevId, false, true, true);
      showToast('已撤销上一步修改');
    };
    resetBtn.onclick = () => {
      if (mpConnected) {
        if (!isAdmin) { showToast('仅管理员可重置整个园区'); return; }
        if (editMap.size === 0) { showToast('园区已是初始状态'); return; }
        sendMp({ type: 'reset' });
        return;
      }
      if (editMap.size === 0) { showToast('园区已是初始状态'); return; }
      resetCampusLocal();
      showToast('已重置莫干山地信实验室至原始实景');
    };

    // Landmarks
    function goLandmark(lm) {
      player.x = lm.x; player.y = lm.y; player.z = lm.z;
      player.vx = player.vy = player.vz = 0;
      player.yaw = lm.yaw ?? 0;
      player.pitch = lm.pitch ?? -0.1;
      player.fly = !!lm.fly;
      updateModePill();
      document.querySelectorAll('.lm-btn').forEach((b) => b.classList.toggle('active', b.dataset.id === lm.id));
    }

    const lmBox = document.getElementById('landmarks');
    META.landmarks.forEach((lm, i) => {
      const btn = document.createElement('button');
      btn.className = 'lm-btn';
      btn.dataset.id = lm.id;
      btn.title = lm.desc;
      btn.innerHTML = `<span class="lm-key">${i + 1}</span><span>${lm.name}</span>`;
      btn.onclick = () => goLandmark(lm);
      lmBox.appendChild(btn);
    });

    setTime(params.get('time') || 'day', false);
    const initViewId = params.get('view') || 'aerial';
    goLandmark(META.landmarks.find((l) => l.id === initViewId) || META.landmarks[0]);
    if (params.get('hud') === '0') document.body.classList.add('hud-hidden');
    updateCamUI();
    updateBuildUI();
    updateResetAccess();
    renderRoster();

    // Progressive chunk build (nearest first)
    const cxCount = Math.ceil(W / CHUNK), czCount = Math.ceil(D / CHUNK);
    const jobs = [];
    for (let cz = 0; cz < czCount; cz++) {
      for (let cx = 0; cx < cxCount; cx++) {
        const dx = (cx + 0.5) * CHUNK - player.x;
        const dz = (cz + 0.5) * CHUNK - player.z;
        jobs.push({ cx, cz, dist: dx * dx + dz * dz });
      }
    }
    jobs.sort((a, b) => a.dist - b.dist);

    const BATCH = 128;
    for (let i = 0; i < jobs.length; i += BATCH) {
      const end = Math.min(jobs.length, i + BATCH);
      for (let j = i; j < end; j++) rebuildChunk(jobs[j].cx, jobs[j].cz);
      const pct = 18 + Math.round((end / jobs.length) * 82);
      loaderBar.style.width = `${pct}%`;
      loaderStatus.textContent = `正在生成建筑与地形网格 (${end}/${jobs.length} 区块)…`;
      await new Promise((r) => setTimeout(r, 0));
    }

    // HUD & Minimap draw
    const hudCoords = document.getElementById('hud-coords');
    const hudDir = document.getElementById('hud-dir');
    const hudFps = document.getElementById('hud-fps');
    const DIRS = ['N', 'NW', 'W', 'SW', 'S', 'SE', 'E', 'NE'];

    function drawHudAndMinimap() {
      hudCoords.textContent = `X ${Math.round(player.x)} · Y ${Math.round(player.y)} · Z ${Math.round(player.z)}`;
      const normYaw = ((player.yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      hudDir.textContent = DIRS[Math.round(normYaw / (Math.PI / 4)) % 8];
      minimapCtx.drawImage(minimapBase, 0, 0, minimapCanvas.width, minimapCanvas.height);
      // Draw online teammates as glowing cyan dots on minimap
      for (const peer of remotePeers.values()) {
        const rx = (peer.x / W) * minimapCanvas.width, rz = (peer.z / D) * minimapCanvas.height;
        minimapCtx.fillStyle = '#33ccff';
        minimapCtx.strokeStyle = '#ffffff';
        minimapCtx.lineWidth = 1.2;
        minimapCtx.beginPath();
        minimapCtx.arc(rx, rz, 3.2, 0, Math.PI * 2);
        minimapCtx.fill(); minimapCtx.stroke();
      }
      const px = (player.x / W) * minimapCanvas.width, pz = (player.z / D) * minimapCanvas.height;
      minimapCtx.save();
      minimapCtx.translate(px, pz);
      minimapCtx.rotate(-player.yaw);
      minimapCtx.fillStyle = '#ff4d5a';
      minimapCtx.strokeStyle = '#ffffff';
      minimapCtx.lineWidth = 1.5;
      minimapCtx.beginPath();
      minimapCtx.moveTo(0, -6); minimapCtx.lineTo(4.5, 5); minimapCtx.lineTo(0, 2.5); minimapCtx.lineTo(-4.5, 5);
      minimapCtx.closePath();
      minimapCtx.fill(); minimapCtx.stroke();
      minimapCtx.restore();
    }

    // Camera positioning (1P vs 3P with smooth wall pullback!)
    const camDirVec = new THREE.Vector3();
    function updateCameraPose() {
      avatar.root.position.set(player.x, player.y, player.z);
      if (!thirdPerson) {
        camera.position.set(player.x, player.y + EYE, player.z);
        camera.rotation.y = player.yaw;
        camera.rotation.x = player.pitch;
      } else {
        // Chase camera behind avatar along +forward-back vector, with collision pullback
        const pivotX = player.x, pivotY = player.y + 1.58, pivotZ = player.z;
        const cosP = Math.cos(player.pitch), sinP = Math.sin(player.pitch);
        const backX = Math.sin(player.yaw) * cosP;
        const backY = -sinP + 0.22;
        const backZ = Math.cos(player.yaw) * cosP;
        const maxDist = 5.4;
        let dist = maxDist;
        for (let d = 0.6; d <= maxDist; d += 0.25) {
          if (isSolid(pivotX + backX * d, pivotY + backY * d, pivotZ + backZ * d)) {
            dist = Math.max(1.2, d - 0.35);
            break;
          }
        }
        camera.position.set(pivotX + backX * dist, pivotY + backY * dist, pivotZ + backZ * dist);
        camera.rotation.y = player.yaw;
        camera.rotation.x = player.pitch - 0.06;
      }
    }

    // Raycast targeting for Build Mode (supports both Pointer Lock center crosshair AND free mouse hover!)
    let pointerNdcX = 0, pointerNdcY = 0;
    let currentHit = null;
    const raycaster = new THREE.Raycaster();

    function updateBuildTarget() {
      if (!buildMode) { currentHit = null; wireBox.visible = false; placeGhost.visible = false; return; }
      const locked = document.pointerLockElement === canvas;
      if (locked) {
        camera.getWorldDirection(camDirVec);
      } else {
        raycaster.setFromCamera({ x: pointerNdcX, y: pointerNdcY }, camera);
        camDirVec.copy(raycaster.ray.direction);
      }
      const reach = thirdPerson ? 18 : 13;
      currentHit = raycastVoxels(voxels, camera.position.x, camera.position.y, camera.position.z, camDirVec.x, camDirVec.y, camDirVec.z, reach);
      if (currentHit) {
        const [hx, hy, hz] = currentHit.hit;
        const [px, py, pz] = currentHit.place;
        wireBox.position.set(hx + 0.5, hy + 0.5, hz + 0.5);
        wireBox.visible = true;
        placeGhost.position.set(px + 0.5, py + 0.5, pz + 0.5);
        placeGhost.visible = py > 0 && py < H;
      } else {
        wireBox.visible = false;
        placeGhost.visible = false;
      }
    }

    function doBreak() {
      if (!buildMode || !currentHit) return;
      const [x, y, z] = currentHit.hit;
      if (y <= 1) { showToast('不能破坏基岩层'); return; }
      if (applyBlockChange(x, y, z, AIR, true, true, true)) {
        avatar.triggerSwing();
        if (mpConnected) sendMp({ type: 'swing' });
      }
    }

    function doPlace() {
      if (!buildMode || !currentHit) return;
      const [x, y, z] = currentHit.place;
      if (x < 0 || x >= W || y <= 1 || y >= H || z < 0 || z >= D) return;
      // Avoid placing block inside the player's body
      const overlapsPlayer =
        x + 1 > player.x - RAD && x < player.x + RAD &&
        z + 1 > player.z - RAD && z < player.z + RAD &&
        y + 1 > player.y && y < player.y + PH;
      if (overlapsPlayer) { showToast('不能在角色身体位置放置方块'); return; }
      const blockId = HOTBAR_ITEMS[selectedSlot].id;
      if (applyBlockChange(x, y, z, blockId, true, true, true)) {
        avatar.triggerSwing();
        if (mpConnected) sendMp({ type: 'swing' });
      }
    }

    touchBreakBtn.onclick = () => { updateBuildTarget(); doBreak(); };
    touchPlaceBtn.onclick = () => { updateBuildTarget(); doPlace(); };

    // Keyboard & Wheel controls
    const keys = new Set();
    let lastSpace = 0;
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && buildMode) {
        e.preventDefault();
        document.getElementById('btn-undo').click();
        return;
      }
      keys.add(e.code);
      if (e.code === 'KeyF') { player.fly = !player.fly; player.vy = 0; updateModePill(); }
      if (e.code === 'KeyV') { thirdPerson = !thirdPerson; updateCamUI(); showToast(thirdPerson ? '已切换至第三人称（显示角色）' : '已切换至第一人称'); }
      if (e.code === 'KeyB') { buildMode = !buildMode; updateBuildUI(); showToast(buildMode ? '已进入创意建造模式（左键拆 / 右键放）' : '已切回安全探索模式'); }
      if (e.code === 'KeyP') { setTime(currentTime === 'disco' ? 'day' : 'disco'); showToast(currentTime === 'disco' ? 'DISCO WORLD 开启！' : '已切回晴昼模式'); }
      if (e.code === 'KeyH') document.body.classList.toggle('hud-hidden');
      if (e.code === 'KeyT') {
        const order = ['day', 'sunset', 'night', 'disco'];
        setTime(order[(order.indexOf(currentTime) + 1) % order.length]);
      }
      if (e.code === 'KeyX' && buildMode) doBreak();
      if (e.code === 'KeyQ' && buildMode) doPlace();
      if (e.code === 'Space') {
        const now = performance.now();
        if (now - lastSpace < 280) { player.fly = !player.fly; player.vy = 0; updateModePill(); }
        lastSpace = now;
      }
      if (e.code.startsWith('Digit')) {
        const idx = Number(e.code.slice(5)) - 1;
        if (buildMode && !e.altKey) {
          if (idx >= 0 && idx < HOTBAR_ITEMS.length) selectSlot(idx);
        } else if (META.landmarks[idx]) {
          goLandmark(META.landmarks[idx]);
        }
      }
    });
    window.addEventListener('keyup', (e) => keys.delete(e.code));
    window.addEventListener('wheel', (e) => {
      if (buildMode) selectSlot(selectedSlot + (e.deltaY > 0 ? 1 : -1));
    }, { passive: true });

    document.querySelectorAll('[data-time]').forEach((b) => { b.onclick = () => setTime(b.dataset.time); });
    document.getElementById('btn-fs').onclick = () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    };

    document.querySelectorAll('[data-hold]').forEach((b) => {
      const code = b.dataset.hold;
      const down = (e) => { e.preventDefault(); keys.add(code); };
      const up = (e) => { e.preventDefault(); keys.delete(code); };
      b.addEventListener('pointerdown', down); b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up); b.addEventListener('pointerleave', up);
    });

    // Mouse / Touch interaction
    const crosshair = document.getElementById('crosshair');
    let dragging = false, downX = 0, downY = 0, lastX = 0, lastY = 0;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 0) { dragging = true; downX = lastX = e.clientX; downY = lastY = e.clientY; }
      if (document.pointerLockElement === canvas && buildMode) {
        if (e.button === 0) doBreak();
        else if (e.button === 2) doPlace();
      } else if (buildMode && e.button === 2) {
        pointerNdcX = (e.clientX / window.innerWidth) * 2 - 1;
        pointerNdcY = -(e.clientY / window.innerHeight) * 2 + 1;
        updateBuildTarget();
        doPlace();
      }
    });
    window.addEventListener('pointerup', (e) => {
      if (dragging && e.button === 0) {
        const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (moved < 5 && document.pointerLockElement !== canvas) {
          if (buildMode) {
            pointerNdcX = (e.clientX / window.innerWidth) * 2 - 1;
            pointerNdcY = -(e.clientY / window.innerHeight) * 2 + 1;
            updateBuildTarget();
            doBreak();
          } else if (!('ontouchstart' in window)) {
            canvas.requestPointerLock?.();
          }
        }
      }
      dragging = false;
    });
    canvas.addEventListener('dblclick', () => {
      if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
    });
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === canvas;
      canvas.classList.toggle('locked', locked);
      crosshair.classList.toggle('show', locked);
    });
    window.addEventListener('pointermove', (e) => {
      pointerNdcX = (e.clientX / window.innerWidth) * 2 - 1;
      pointerNdcY = -(e.clientY / window.innerHeight) * 2 + 1;
      if (document.pointerLockElement === canvas) {
        player.yaw -= e.movementX * 0.0022;
        player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch - e.movementY * 0.0022));
      } else if (dragging) {
        const dx = e.clientX - lastX, dy = e.clientY - lastY;
        lastX = e.clientX; lastY = e.clientY;
        player.yaw -= dx * 0.0045;
        player.pitch = Math.max(-1.45, Math.min(1.45, player.pitch - dy * 0.0045));
      }
    });

    // Physics
    function collides(x, y, z) {
      const minX = Math.floor(x - RAD), maxX = Math.floor(x + RAD);
      const minY = Math.floor(y),       maxY = Math.floor(y + PH);
      const minZ = Math.floor(z - RAD), maxZ = Math.floor(z + RAD);
      for (let yy = minY; yy <= maxY; yy++) {
        for (let zz = minZ; zz <= maxZ; zz++) {
          for (let xx = minX; xx <= maxX; xx++) {
            if (isSolid(xx, yy, zz)) return true;
          }
        }
      }
      return false;
    }

    function stepPhysics(dt) {
      const sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
      let mx = 0, mz = 0;
      if (keys.has('KeyW') || keys.has('ArrowUp'))    { mx -= sin; mz -= cos; }
      if (keys.has('KeyS') || keys.has('ArrowDown'))  { mx += sin; mz += cos; }
      if (keys.has('KeyA') || keys.has('ArrowLeft'))  { mx -= cos; mz += sin; }
      if (keys.has('KeyD') || keys.has('ArrowRight')) { mx += cos; mz -= sin; }
      const mlen = Math.hypot(mx, mz);
      if (mlen > 0) { mx /= mlen; mz /= mlen; }

      const prevX = player.x, prevZ = player.z;
      const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
      if (player.fly) {
        const spd = sprint ? 36 : 16;
        player.x += mx * spd * dt; player.z += mz * spd * dt;
        let my = 0;
        if (keys.has('Space')) my += 1;
        if (keys.has('KeyC') || keys.has('ControlLeft')) my -= 1;
        player.y += my * spd * 0.75 * dt;
        player.x = Math.max(2, Math.min(W - 2, player.x));
        player.z = Math.max(2, Math.min(D - 2, player.z));
        player.y = Math.max(2, Math.min(H + 65, player.y));
      } else {
        const spd = sprint ? 11.5 : 6.2;
        const dx = mx * spd * dt, dz = mz * spd * dt;
        if (dx !== 0) {
          if (!collides(player.x + dx, player.y, player.z)) player.x += dx;
          else if (player.onGround && !collides(player.x + dx, player.y + 1.05, player.z)) {
            player.x += dx; player.y = Math.floor(player.y) + 1.01;
          }
        }
        if (dz !== 0) {
          if (!collides(player.x, player.y, player.z + dz)) player.z += dz;
          else if (player.onGround && !collides(player.x, player.y + 1.05, player.z + dz)) {
            player.z += dz; player.y = Math.floor(player.y) + 1.01;
          }
        }
        if (player.onGround && keys.has('Space')) { player.vy = 8.8; player.onGround = false; }
        player.vy = Math.max(-28, player.vy - 24 * dt);
        const ny = player.y + player.vy * dt;
        if (!collides(player.x, ny, player.z)) {
          player.y = ny; player.onGround = false;
        } else {
          if (player.vy < 0) {
            player.y = Math.floor(player.y);
            while (collides(player.x, player.y, player.z) && player.y < H) player.y += 1;
            player.onGround = true;
          }
          player.vy = 0;
        }
        player.x = Math.max(2, Math.min(W - 2, player.x));
        player.z = Math.max(2, Math.min(D - 2, player.z));
      }
      return dt > 0 ? Math.hypot(player.x - prevX, player.z - prevZ) / dt : 0;
    }

    // Hide loader, start multiplayer sync, & force crisp initial frame
    loader.classList.add('done');
    connectMultiplayer();
    updateCameraPose();
    avatar.update(0.016, 1.2, 0, player.fly, currentTime === 'disco', player.yaw);
    if (currentTime === 'disco') { discoRig.update(0.016, 1.2); rooftopSigns.pulseDisco(1.2); }
    updateBuildTarget();
    drawHudAndMinimap();
    renderer.render(scene, camera);

    let prev = performance.now(), frames = 0, fpsAcc = 0, hudAcc = 0, netAcc = 0;
    let lastNetSig = '';
    function frame(now) {
      requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - prev) / 1000);
      prev = now;
      const tSec = now * 0.001;

      const horizSpeed = stepPhysics(dt);
      for (const c of cloudGroup.children) {
        c.position.x += dt * (currentTime === 'disco' ? 2.4 : 1.1);
        if (c.position.x > W + 80) c.position.x = -80;
      }
      if (currentTime === 'disco') {
        discoRig.update(dt, tSec);
        rooftopSigns.pulseDisco(tSec);
        cloudMat.color.setHSL((tSec * 0.14) % 1, 0.85, 0.64);
      }

      // Smoothly interpolate & animate all online teammates
      const lerpAlpha = Math.min(1, dt * 12);
      for (const peer of remotePeers.values()) {
        peer.x += (peer.tx - peer.x) * lerpAlpha;
        peer.y += (peer.ty - peer.y) * lerpAlpha;
        peer.z += (peer.tz - peer.z) * lerpAlpha;
        let dyaw = ((peer.tyaw - peer.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
        peer.yaw += dyaw * lerpAlpha;
        peer.rig.root.position.set(peer.x, peer.y, peer.z);
        peer.rig.update(dt, tSec, peer.speed, peer.fly, currentTime === 'disco', peer.yaw);
      }

      // Broadcast own pose at ~15 Hz when changed (or heartbeat every 3s)
      netAcc += dt;
      if (mpConnected && netAcc >= 0.066) {
        const heldId = buildMode ? HOTBAR_ITEMS[selectedSlot].id : 0;
        const sig = `${player.x.toFixed(2)},${player.y.toFixed(2)},${player.z.toFixed(2)},${player.yaw.toFixed(2)},${player.fly ? 1 : 0},${currentSkin},${heldId}`;
        if (sig !== lastNetSig || netAcc >= 3.0) {
          lastNetSig = sig;
          netAcc = 0;
          sendMp({
            type: 'state',
            x: player.x, y: player.y, z: player.z,
            yaw: player.yaw, pitch: player.pitch,
            fly: player.fly, skin: currentSkin,
            held: heldId, speed: horizSpeed,
          });
        }
      }

      updateCameraPose();
      avatar.update(dt, tSec, horizSpeed, player.fly, currentTime === 'disco', player.yaw);
      updateBuildTarget();
      renderer.render(scene, camera);

      frames++; fpsAcc += dt; hudAcc += dt;
      if (hudAcc >= 0.15) { hudAcc = 0; drawHudAndMinimap(); }
      if (fpsAcc >= 0.6) { hudFps.textContent = `${Math.round(frames / fpsAcc)} FPS`; frames = 0; fpsAcc = 0; }
    }

    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });
    window.__MOGAN_VOXEL_V2_READY = true;
    requestAnimationFrame(frame);
  }

  boot().catch((err) => {
    console.error(err);
    document.getElementById('loader-status').textContent = '加载失败：' + (err?.message || err);
  });
})();
