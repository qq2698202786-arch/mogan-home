(() => {
  'use strict';

  let META = null;
  let W = 0;
  let H = 0;
  let D = 0;
  const CHUNK = 16;

  // Block IDs (matching build_world.py)
  const AIR = 0, GRASS = 1, TURF = 2, DIRT = 3, SAND = 4, WATER = 5,
    ASPHALT = 6, ROAD_LINE = 7, PAVER = 8, BLUE_TRACK = 9, WOOD_TRUNK = 10,
    OAK_LEAVES = 11, SPRUCE_LEAVES = 12, WHITE_QUARTZ = 13, CREAM_STONE = 14,
    LIGHT_CONCRETE = 15, DARK_SLATE = 16, GLASS_WALL = 17, RED_BRICK = 18,
    WOOD_PLANKS = 19, METAL_ROOF = 20, SOLAR_ROOF = 21, ACCENT_YELLOW = 22;

  const MINIMAP_COLORS = [
    [0,0,0], [102,162,68], [54,148,58], [134,96,67], [214,200,152], [44,126,178],
    [72,76,82], [234,236,238], [186,184,178], [54,116,192], [106,76,48],
    [72,140,52], [46,96,48], [238,238,234], [218,206,184], [174,178,182],
    [70,76,88], [102,160,196], [166,92,74], [166,128,84], [190,200,208],
    [56,72,94], [218,178,74],
  ];

  // ── 1. Procedural 16x16 Minecraft-style Texture Atlas (8x4 = 32 tiles) ──
  const ATLAS_COLS = 8, ATLAS_ROWS = 4, TILE_PX = 16;
  // Tile indices in atlas:
  // 0:grass_top 1:grass_side 2:dirt 3:turf 4:sand 5:water 6:asphalt 7:road_line
  // 8:paver 9:blue_track 10:trunk_top 11:trunk_side 12:oak_leaves 13:spruce_leaves 14:white_quartz 15:cream_stone
  // 16:light_concrete 17:dark_slate 18:glass_wall 19:red_brick 20:wood_planks 21:metal_roof 22:solar_roof 23:accent_yellow
  const BLOCK_TILES = {
    // [top, side, bottom]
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
  };

  function hash2(x, y, s) {
    let h = Math.imul(x + 374761393, 668265263) ^ Math.imul(y + 1274126177, 2246822519) ^ Math.imul(s + 1, 3266489917);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }

  function buildAtlas(nightMode = false) {
    const canvas = document.createElement('canvas');
    canvas.width = ATLAS_COLS * TILE_PX;
    canvas.height = ATLAS_ROWS * TILE_PX;
    const ctx = canvas.getContext('2d');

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
    drawTile(0, (x, y, n) => [92 + n * 30, 152 + n * 34, 62 + n * 22]);
    // 1: Grass side
    drawTile(1, (x, y, n) => {
      const overhang = 3 + Math.floor(hash2(x, 0, 99) * 3);
      if (y < overhang) return [88 + n * 28, 148 + n * 30, 58 + n * 18];
      if (y === overhang) return [72 + n * 20, 118 + n * 20, 48 + n * 14];
      return [122 + n * 26, 86 + n * 20, 58 + n * 16];
    });
    // 2: Dirt
    drawTile(2, (x, y, n) => [120 + n * 30, 84 + n * 24, 56 + n * 18]);
    // 3: Lush turf (soccer pitch subtle stripe)
    drawTile(3, (x, y, n) => {
      const stripe = ((x >> 3) & 1) ? 10 : -4;
      return [48 + stripe + n * 18, 142 + stripe + n * 24, 54 + n * 16];
    });
    // 4: Sand
    drawTile(4, (x, y, n) => [206 + n * 22, 192 + n * 20, 144 + n * 20]);
    // 5: Water
    drawTile(5, (x, y, n) => {
      const wave = (y % 4 === 1 && (x + y) % 5 < 2) ? 26 : 0;
      return [38 + wave + n * 16, 118 + wave + n * 22, 174 + wave + n * 20, 205];
    });
    // 6: Asphalt (deep unmistakable dark road tarmac with subtle aggregate grain)
    drawTile(6, (x, y, n) => {
      const speck = n > 0.90 ? 14 : (n < 0.12 ? -8 : 0);
      const v = 46 + speck + n * 14;
      return [v, v + 2, v + 5];
    });
    // 7: Road marking (crisp white painted crosswalk / lane marking, borderless so adjacent lines connect cleanly)
    drawTile(7, (x, y, n) => {
      const worn = n < 0.08 ? -24 : 0;
      const v = 232 + worn + n * 14;
      return [v, v + 1, v + 3];
    });
    // 8: Plaza Paver (8x8 stone slabs)
    drawTile(8, (x, y, n) => {
      const seam = (x === 0 || y === 0 || x === 8 || y === 8) ? -22 : 0;
      const v = 178 + seam + n * 18;
      return [v + 2, v, v - 5];
    });
    // 9: Blue running track
    drawTile(9, (x, y, n) => {
      const lane = (y === 0) ? 24 : 0;
      return [50 + lane + n * 18, 114 + lane + n * 22, 186 + lane + n * 22];
    });
    // 10: Trunk top (rings)
    drawTile(10, (x, y, n) => {
      const d = Math.hypot(x - 7.5, y - 7.5);
      if (d > 6.5) return [84 + n * 14, 60 + n * 12, 38 + n * 10];
      const ring = (Math.floor(d) % 2 === 0) ? 14 : -8;
      return [148 + ring + n * 14, 118 + ring + n * 12, 78 + ring + n * 10];
    });
    // 11: Trunk side (bark)
    drawTile(11, (x, y, n) => {
      const groove = (x % 4 === 1) ? -18 : (x % 4 === 2 ? 10 : 0);
      return [96 + groove + n * 20, 68 + groove + n * 16, 42 + groove + n * 12];
    });
    // 12: Oak leaves
    drawTile(12, (x, y, n) => {
      const dark = n < 0.28 ? -26 : (n > 0.78 ? 18 : 0);
      return [62 + dark + n * 22, 134 + dark + n * 30, 44 + dark + n * 18];
    });
    // 13: Spruce leaves
    drawTile(13, (x, y, n) => {
      const dark = n < 0.30 ? -18 : (n > 0.78 ? 14 : 0);
      return [40 + dark + n * 16, 88 + dark + n * 24, 46 + dark + n * 16];
    });
    // 14: White quartz / clean architectural plaster
    drawTile(14, (x, y, n) => {
      const seam = (x === 0 || y === 0) ? -14 : 0;
      const v = 232 + seam + n * 10;
      return [v, v, v - 3];
    });
    // 15: Cream limestone
    drawTile(15, (x, y, n) => {
      const seam = (y === 0 || y === 8 || ((x + (y >= 8 ? 8 : 0)) % 16 === 0)) ? -16 : 0;
      return [214 + seam + n * 14, 202 + seam + n * 14, 178 + seam + n * 14];
    });
    // 16: Light concrete panel
    drawTile(16, (x, y, n) => {
      const seam = (x === 0 || y === 0) ? -16 : 0;
      const v = 168 + seam + n * 16;
      return [v, v + 3, v + 6];
    });
    // 17: Dark slate / steel cladding
    drawTile(17, (x, y, n) => {
      const seam = (x === 0 || y === 0) ? -12 : 0;
      const v = 68 + seam + n * 16;
      return [v, v + 5, v + 12];
    });
    // 18: Glass curtain wall (Minecraft-style architectural window; warm lit interior panes in night mode!)
    drawTile(18, (x, y, n) => {
      const frame = (x === 0 || x === 15 || y === 0 || y === 15 || y === 8);
      if (frame) return nightMode ? [32 + n * 8, 38 + n * 8, 48 + n * 8] : [54 + n * 10, 64 + n * 10, 76 + n * 10];
      if (nightMode) {
        const upperLit = y < 8;
        if (upperLit) return [236 + n * 16, 206 + n * 18, 136 + n * 18];
        return [128 + n * 16, 178 + n * 18, 222 + n * 18];
      }
      // Bright pixel glint lines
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
    // 21: Silver standing-seam metal roof
    drawTile(21, (x, y, n) => {
      const rib = (x % 4 === 0) ? -20 : (x % 4 === 1 ? 14 : 0);
      const v = 186 + rib + n * 10;
      return [v - 2, v + 4, v + 10];
    });
    // 22: Solar / dark skylight roof
    drawTile(22, (x, y, n) => {
      const grid = (x % 4 === 0 || y % 4 === 0) ? 28 : 0;
      return [42 + grid + n * 10, 58 + grid + n * 12, 84 + grid + n * 14];
    });
    // 23: Yellow / ochre accent
    drawTile(23, (x, y, n) => [212 + n * 18, 170 + n * 18, 66 + n * 14]);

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
    return new Uint8Array(buf); // layout: (y * D + z) * W + x
  }

  // ── 3. Face-culled Chunk Mesher with Classic Voxel Corner Ambient Occlusion ──
  const FACES = [
    // +Y (top)
    { dir: [0, 1, 0], shade: 1.00, faceIdx: 0, corners: [[0,1,1],[1,1,1],[1,1,0],[0,1,0]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
    // -Y (bottom)
    { dir: [0,-1, 0], shade: 0.56, faceIdx: 2, corners: [[0,0,0],[1,0,0],[1,0,1],[0,0,1]], uvs: [[0,0],[1,0],[1,1],[0,1]] },
    // +X (east)
    { dir: [1, 0, 0], shade: 0.78, faceIdx: 1, corners: [[1,0,1],[1,0,0],[1,1,0],[1,1,1]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
    // -X (west)
    { dir:[-1, 0, 0], shade: 0.74, faceIdx: 1, corners: [[0,0,0],[0,0,1],[0,1,1],[0,1,0]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
    // +Z (south)
    { dir: [0, 0, 1], shade: 0.88, faceIdx: 1, corners: [[0,0,1],[1,0,1],[1,1,1],[0,1,1]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
    // -Z (north)
    { dir: [0, 0,-1], shade: 0.84, faceIdx: 1, corners: [[1,0,0],[0,0,0],[0,1,0],[1,1,0]], uvs: [[0,1],[1,1],[1,0],[0,0]] },
  ];
  const AO_CURVE = [1.0, 0.84, 0.69, 0.54];
  const DU = 1 / ATLAS_COLS, DV = 1 / ATLAS_ROWS;
  const PAD = 0.0012; // prevents atlas seam bleeding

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
      // Sample the 3 neighbors adjacent to this corner in the plane of the face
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

    // Skip completely buried bottom layers (y=0..1 are always buried dirt)
    for (let y = 2; y < H; y++) {
      const yOff = y * D * W;
      let anyInLayer = false;
      for (let z = z0; z < z1; z++) {
        const rowOff = yOff + z * W;
        for (let x = x0; x < x1; x++) {
          const b = voxels[rowOff + x];
          if (b === AIR) continue;
          anyInLayer = true;
          const isW = b === WATER;
          const tiles = BLOCK_TILES[b] || [16, 16, 16];

          for (let f = 0; f < 6; f++) {
            const fd = FACES[f];
            const nb = get(x + fd.dir[0], y + fd.dir[1], z + fd.dir[2]);
            if (isW) {
              if (nb !== AIR || f !== 0) continue; // only render top water surface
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
              const ao = isW ? 1.0 : vertexAO(x, y, z, fd.dir, c);
              aos[k] = ao;
              const s = fd.shade * ao;
              col.push(s, s, s);
            }
            // Flip quad diagonal to avoid AO artifacts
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

  // ── 4. Minimap ──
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

  // ── 4b. 3D Minecraft Steel-Truss Rooftop Signs ("莫干山地信实验室") ──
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

      // Steel truss posts & horizontal rails (matching the real rooftop lattice frame)
      const numPosts = Math.max(5, Math.round(sw / 3.0) + 1);
      const postGeo = new THREE.BoxGeometry(0.18, sh + 0.3, 0.18);
      for (let i = 0; i < numPosts; i++) {
        const px = -sw / 2 + (sw * i) / (numPosts - 1);
        const post = new THREE.Mesh(postGeo, steelMat);
        post.position.set(px, sh / 2 - 0.1, 0);
        sg.add(post);
        // Rear roof anchor strut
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

      // Render crisp pixel-snapped transparent lettering canvas (transparent bg so truss shows through!)
      const pxPerM = 20;
      const cw = Math.round(sw * pxPerM);
      const ch = Math.round(sh * pxPerM);

      const makeLetterTex = (fillStyle, strokeStyle, strokeW) => {
        const c = document.createElement('canvas');
        c.width = cw; c.height = ch;
        const ctx = c.getContext('2d');
        ctx.clearRect(0, 0, cw, ch);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        // Top line: Chinese name (bold, spaced cleanly across the full frame)
        const zhSize = Math.round(ch * 0.56);
        ctx.font = `900 ${zhSize}px "Noto Sans CJK SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif`;
        const chars = Array.from(s.title);
        const spanW = cw * 0.90;
        const step = spanW / chars.length;
        const startX = (cw - spanW) / 2 + step / 2;
        const zhY = ch * 0.38;
        ctx.lineJoin = 'round';
        for (let i = 0; i < chars.length; i++) {
          const cx = startX + i * step;
          if (strokeStyle) {
            ctx.strokeStyle = strokeStyle;
            ctx.lineWidth = strokeW;
            ctx.strokeText(chars[i], cx, zhY);
          }
          ctx.fillStyle = fillStyle;
          ctx.fillText(chars[i], cx, zhY);
        }

        // Bottom line: English subtitle
        const enSize = Math.round(ch * 0.19);
        ctx.font = `800 ${enSize}px "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
        const enY = ch * 0.80;
        if (strokeStyle) {
          ctx.strokeStyle = strokeStyle;
          ctx.lineWidth = Math.max(2, strokeW * 0.55);
          ctx.strokeText(s.subtitle, cw / 2, enY, cw * 0.94);
        }
        ctx.fillStyle = fillStyle;
        ctx.fillText(s.subtitle, cw / 2, enY, cw * 0.94);

        const tex = new THREE.CanvasTexture(c);
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.LinearFilter;
        tex.encoding = THREE.sRGBEncoding;
        return tex;
      };

      const planeGeo = new THREE.PlaneGeometry(sw, sh);
      // 3 stacked channel-letter depth slices (gives true 3D thickness from angled viewpoints!)
      const backMat = new THREE.MeshBasicMaterial({
        map: makeLetterTex('#112e68', '#0a1e47', 4),
        transparent: true, alphaTest: 0.25, side: THREE.DoubleSide,
      });
      const midMat = new THREE.MeshBasicMaterial({
        map: makeLetterTex('#1a49a0', '#112e68', 3),
        transparent: true, alphaTest: 0.25, side: THREE.DoubleSide,
      });
      const frontMat = new THREE.MeshBasicMaterial({
        map: makeLetterTex('#2463d8', '#8cc2ff', 2.4),
        transparent: true, alphaTest: 0.25, side: THREE.DoubleSide,
      });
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
      setNightMode(mode) {
        if (mode === 'night') {
          steelMat.color.setHex(0x1f2838);
          braceMat.color.setHex(0x161d29);
          for (const m of frontMats) m.color.setHex(0x9ee0ff); // glowing LED look at night
        } else if (mode === 'sunset') {
          steelMat.color.setHex(0x4b4246);
          braceMat.color.setHex(0x362f33);
          for (const m of frontMats) m.color.setHex(0xffe4cf);
        } else {
          steelMat.color.setHex(0x3b4656);
          braceMat.color.setHex(0x2a3340);
          for (const m of frontMats) m.color.setHex(0xffffff);
        }
      },
    };
  }

  // ── 5. Scene, Sky, Clouds & Controls ──
  async function boot() {
    const canvas = document.getElementById('viewport');
    const loader = document.getElementById('loader');
    const loaderStatus = document.getElementById('loader-status');
    const loaderBar = document.getElementById('loader-bar');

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

    const atlasDay = buildAtlas(false);
    const atlasNight = buildAtlas(true);
    const solidMat = new THREE.MeshBasicMaterial({ map: atlasDay, vertexColors: true });
    const waterMat = new THREE.MeshBasicMaterial({ map: atlasDay, vertexColors: true, transparent: true, opacity: 0.78 });

    // Time of day presets (tints material + sky + fog + clouds)
    const TIMES = {
      day:    { sky: 0x86c5f8, fog: 0xaad6fa, tint: 0xffffff, waterTint: 0xdff4ff, cloud: 0xffffff, cloudOp: 0.86, stars: 0.0 },
      sunset: { sky: 0xd9805b, fog: 0xe69f78, tint: 0xffd7b8, waterTint: 0xf7b999, cloud: 0xffe2cc, cloudOp: 0.82, stars: 0.18 },
      night:  { sky: 0x0b1528, fog: 0x111f38, tint: 0x6b82ab, waterTint: 0x45608a, cloud: 0x263858, cloudOp: 0.45, stars: 0.95 },
    };

    // Minecraft blocky clouds
    const cloudGroup = new THREE.Group();
    const cloudMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.86 });
    const cloudGeo = new THREE.BoxGeometry(1, 2.2, 1);
    for (let i = 0; i < 42; i++) {
      const cw = 18 + hash2(i, 1, 5) * 34;
      const cd = 14 + hash2(i, 2, 5) * 28;
      const m = new THREE.Mesh(cloudGeo, cloudMat);
      m.scale.set(cw, 1, cd);
      m.position.set(hash2(i, 3, 5) * (W + 140) - 70, 74 + (i % 3) * 3.5, hash2(i, 4, 5) * (D + 140) - 70);
      cloudGroup.add(m);
    }
    scene.add(cloudGroup);

    // Blocky sun & stars
    const sunMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(42, 42),
      new THREE.MeshBasicMaterial({ color: 0xfff6cf, side: THREE.DoubleSide, fog: false })
    );
    sunMesh.position.set(W * 0.85, 220, -140);
    sunMesh.lookAt(W * 0.5, 20, D * 0.5);
    scene.add(sunMesh);

    const starPos = [];
    for (let i = 0; i < 450; i++) {
      const th = hash2(i, 11, 2) * Math.PI * 2;
      const ph = hash2(i, 12, 2) * Math.PI * 0.45;
      const rad = 420;
      starPos.push(W * 0.5 + rad * Math.cos(ph) * Math.cos(th), 30 + rad * Math.sin(ph), D * 0.5 + rad * Math.cos(ph) * Math.sin(th));
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    const starMat = new THREE.PointsMaterial({ color: 0xeaf4ff, size: 2.2, transparent: true, opacity: 0, fog: false });
    scene.add(new THREE.Points(starGeo, starMat));

    const rooftopSigns = buildRooftopSigns(META.rooftopSigns);
    scene.add(rooftopSigns.group);

    function setTime(mode) {
      const t = TIMES[mode] || TIMES.day;
      scene.background = new THREE.Color(t.sky);
      scene.fog = new THREE.Fog(t.fog, 210, 470);
      solidMat.map = mode === 'night' ? atlasNight : atlasDay;
      solidMat.needsUpdate = true;
      solidMat.color.setHex(t.tint);
      waterMat.color.setHex(t.waterTint);
      cloudMat.color.setHex(t.cloud);
      cloudMat.opacity = t.cloudOp;
      starMat.opacity = t.stars;
      rooftopSigns.setNightMode(mode);
      sunMesh.visible = mode !== 'night';
      if (mode === 'sunset') {
        sunMesh.position.set(-160, 72, D * 0.45);
        sunMesh.material.color.setHex(0xffbe7a);
      } else {
        sunMesh.position.set(W * 0.85, 220, -140);
        sunMesh.material.color.setHex(0xfff6cf);
      }
      sunMesh.lookAt(W * 0.5, 20, D * 0.5);
      document.querySelectorAll('[data-time]').forEach((b) => b.classList.toggle('active', b.dataset.time === mode));
    }

    const params = new URLSearchParams(location.search);
    setTime(params.get('time') || 'day');

    // Load voxels
    loaderStatus.textContent = '正在解压莫干山实验室实景体素…';
    loaderBar.style.width = '18%';
    const voxels = await loadVoxels();
    const isSolid = (x, y, z) => {
      const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
      if (ix < 0 || ix >= W || iy < 0 || iy >= H || iz < 0 || iz >= D) return iy < 0;
      const b = voxels[(iy * D + iz) * W + ix];
      return b !== AIR && b !== WATER;
    };

    // Minimap base
    const minimapBase = renderMinimapBase(voxels);
    const minimapCanvas = document.getElementById('minimap');
    const minimapCtx = minimapCanvas.getContext('2d');

    // Player state
    const player = { x: 225, y: 54, z: 360, vx: 0, vy: 0, vz: 0, yaw: -0.35, pitch: -0.45, fly: true, onGround: false };
    const EYE = 1.68, RAD = 0.32, PH = 1.85;

    function goLandmark(lm) {
      player.x = lm.x; player.y = lm.y; player.z = lm.z;
      player.vx = player.vy = player.vz = 0;
      player.yaw = lm.yaw ?? 0;
      player.pitch = lm.pitch ?? -0.1;
      player.fly = !!lm.fly;
      updateModePill();
      document.querySelectorAll('.lm-btn').forEach((b) => b.classList.toggle('active', b.dataset.id === lm.id));
    }

    // Build landmarks bar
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

    const modeBtn = document.getElementById('btn-mode');
    function updateModePill() {
      modeBtn.textContent = player.fly ? '飞行中' : '步行中';
      modeBtn.classList.toggle('walk', !player.fly);
    }
    modeBtn.onclick = () => { player.fly = !player.fly; player.vy = 0; updateModePill(); };

    const initViewId = params.get('view') || 'aerial';
    goLandmark(META.landmarks.find((l) => l.id === initViewId) || META.landmarks[0]);
    if (params.get('hud') === '0') document.body.classList.add('hud-hidden');

    // Build chunks progressively (nearest to initial camera first)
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

    const worldGroup = new THREE.Group();
    scene.add(worldGroup);

    const BATCH = 128;
    for (let i = 0; i < jobs.length; i += BATCH) {
      const end = Math.min(jobs.length, i + BATCH);
      for (let j = i; j < end; j++) {
        const { cx, cz } = jobs[j];
        const { solid, water } = buildChunkGeometry(voxels, cx, cz);
        if (solid) worldGroup.add(new THREE.Mesh(solid, solidMat));
        if (water) {
          const wm = new THREE.Mesh(water, waterMat);
          wm.renderOrder = 2;
          worldGroup.add(wm);
        }
      }
      const pct = 18 + Math.round((end / jobs.length) * 82);
      loaderBar.style.width = `${pct}%`;
      loaderStatus.textContent = `正在生成建筑与地形网格 (${end}/${jobs.length} 区块)…`;
      await new Promise((r) => setTimeout(r, 0));
    }
    const hudCoords = document.getElementById('hud-coords');
    const hudDir = document.getElementById('hud-dir');
    const hudFps = document.getElementById('hud-fps');
    const DIRS = ['N', 'NW', 'W', 'SW', 'S', 'SE', 'E', 'NE'];

    function drawHudAndMinimap() {
      hudCoords.textContent = `X ${Math.round(player.x)} · Y ${Math.round(player.y)} · Z ${Math.round(player.z)}`;
      const normYaw = ((player.yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      hudDir.textContent = DIRS[Math.round(normYaw / (Math.PI / 4)) % 8];

      minimapCtx.drawImage(minimapBase, 0, 0, minimapCanvas.width, minimapCanvas.height);
      const px = (player.x / W) * minimapCanvas.width;
      const pz = (player.z / D) * minimapCanvas.height;
      minimapCtx.save();
      minimapCtx.translate(px, pz);
      minimapCtx.rotate(-player.yaw);
      minimapCtx.fillStyle = '#ff4d5a';
      minimapCtx.strokeStyle = '#ffffff';
      minimapCtx.lineWidth = 1.5;
      minimapCtx.beginPath();
      minimapCtx.moveTo(0, -6);
      minimapCtx.lineTo(4.5, 5);
      minimapCtx.lineTo(0, 2.5);
      minimapCtx.lineTo(-4.5, 5);
      minimapCtx.closePath();
      minimapCtx.fill();
      minimapCtx.stroke();
      minimapCtx.restore();
    }

    loader.classList.add('done');
    // Force immediate first render + minimap draw so initial frame is crisp
    camera.position.set(player.x, player.y + EYE, player.z);
    camera.rotation.y = player.yaw;
    camera.rotation.x = player.pitch;
    drawHudAndMinimap();
    renderer.render(scene, camera);

    // Input handling (Pointer Lock + drag look + keyboard + touch)
    const keys = new Set();
    let lastSpace = 0;
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      keys.add(e.code);
      if (e.code === 'KeyF') { player.fly = !player.fly; player.vy = 0; updateModePill(); }
      if (e.code === 'KeyH') document.body.classList.toggle('hud-hidden');
      if (e.code === 'KeyT') {
        const cur = document.querySelector('[data-time].active')?.dataset.time || 'day';
        setTime(cur === 'day' ? 'sunset' : (cur === 'sunset' ? 'night' : 'day'));
      }
      if (e.code === 'Space') {
        const now = performance.now();
        if (now - lastSpace < 280) { player.fly = !player.fly; player.vy = 0; updateModePill(); }
        lastSpace = now;
      }
      if (e.code.startsWith('Digit')) {
        const idx = Number(e.code.slice(5)) - 1;
        if (META.landmarks[idx]) goLandmark(META.landmarks[idx]);
      }
    });
    window.addEventListener('keyup', (e) => keys.delete(e.code));

    // Toolbar buttons
    document.querySelectorAll('[data-time]').forEach((b) => {
      b.onclick = () => setTime(b.dataset.time);
    });
    document.getElementById('btn-fs').onclick = () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    };

    // Touch hold buttons
    document.querySelectorAll('[data-hold]').forEach((b) => {
      const code = b.dataset.hold;
      const down = (e) => { e.preventDefault(); keys.add(code); };
      const up = (e) => { e.preventDefault(); keys.delete(code); };
      b.addEventListener('pointerdown', down);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('pointerleave', up);
    });

    // Pointer lock + drag-to-look fallback
    const crosshair = document.getElementById('crosshair');
    let dragging = false, lastX = 0, lastY = 0;
    canvas.addEventListener('pointerdown', (e) => {
      dragging = true; lastX = e.clientX; lastY = e.clientY;
    });
    window.addEventListener('pointerup', () => { dragging = false; });
    canvas.addEventListener('dblclick', () => {
      if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
    });
    canvas.addEventListener('click', (e) => {
      if (Math.hypot(e.clientX - lastX, e.clientY - lastY) < 4 && !('ontouchstart' in window)) {
        canvas.requestPointerLock?.();
      }
    });
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === canvas;
      canvas.classList.toggle('locked', locked);
      crosshair.classList.toggle('show', locked);
    });
    window.addEventListener('pointermove', (e) => {
      if (document.pointerLockElement === canvas) {
        player.yaw -= e.movementX * 0.0022;
        player.pitch = Math.max(-1.48, Math.min(1.48, player.pitch - e.movementY * 0.0022));
      } else if (dragging) {
        const dx = e.clientX - lastX, dy = e.clientY - lastY;
        lastX = e.clientX; lastY = e.clientY;
        player.yaw -= dx * 0.0045;
        player.pitch = Math.max(-1.48, Math.min(1.48, player.pitch - dy * 0.0045));
      }
    });

    // AABB collision helper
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

      const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
      if (player.fly) {
        const spd = sprint ? 36 : 16;
        player.x += mx * spd * dt;
        player.z += mz * spd * dt;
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

        // X axis + 1-block auto step-up
        if (dx !== 0) {
          if (!collides(player.x + dx, player.y, player.z)) player.x += dx;
          else if (player.onGround && !collides(player.x + dx, player.y + 1.05, player.z)) {
            player.x += dx; player.y = Math.floor(player.y) + 1.01;
          }
        }
        // Z axis + 1-block auto step-up
        if (dz !== 0) {
          if (!collides(player.x, player.y, player.z + dz)) player.z += dz;
          else if (player.onGround && !collides(player.x, player.y + 1.05, player.z + dz)) {
            player.z += dz; player.y = Math.floor(player.y) + 1.01;
          }
        }
        // Gravity & Jump
        if (player.onGround && keys.has('Space')) {
          player.vy = 8.8;
          player.onGround = false;
        }
        player.vy = Math.max(-28, player.vy - 24 * dt);
        const ny = player.y + player.vy * dt;
        if (!collides(player.x, ny, player.z)) {
          player.y = ny;
          player.onGround = false;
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
    }

    let prev = performance.now(), frames = 0, fpsAcc = 0, hudAcc = 0;
    function frame(now) {
      requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - prev) / 1000);
      prev = now;

      stepPhysics(dt);

      // Drift clouds slowly
      for (const c of cloudGroup.children) {
        c.position.x += dt * 1.1;
        if (c.position.x > W + 80) c.position.x = -80;
      }

      camera.position.set(player.x, player.y + EYE, player.z);
      camera.rotation.y = player.yaw;
      camera.rotation.x = player.pitch;
      renderer.render(scene, camera);

      frames++; fpsAcc += dt; hudAcc += dt;
      if (hudAcc >= 0.15) {
        hudAcc = 0;
        drawHudAndMinimap();
      }
      if (fpsAcc >= 0.6) {
        hudFps.textContent = `${Math.round(frames / fpsAcc)} FPS`;
        frames = 0; fpsAcc = 0;
      }
    }
    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });
    window.__MOGAN_VOXEL_READY = true;
    requestAnimationFrame(frame);
  }

  boot().catch((err) => {
    console.error(err);
    document.getElementById('loader-status').textContent = '加载失败：' + (err?.message || err);
  });
})();
