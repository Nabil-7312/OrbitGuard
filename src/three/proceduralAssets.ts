import * as THREE from "three";

// Scale factor for ECI Globe mode: 1 scene unit = 1000 km (Earth radius ~ 6.378 units)
export const ECI_UNIT_SCALE = 1 / 1000;
export const EARTH_RADIUS_UNITS = 6.378137;

/**
 * Generates a stylized aerospace-dark Earth albedo CanvasTexture (no external image URLs).
 */
export function createEarthTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const width = 1024;
  const height = 512;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;

  // Deep ocean obsidian-navy base
  const oceanGrad = ctx.createLinearGradient(0, 0, 0, height);
  oceanGrad.addColorStop(0, "#0b1a2e");
  oceanGrad.addColorStop(0.5, "#07101e");
  oceanGrad.addColorStop(1, "#0b1a2e");
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle continental landmass silhouettes (lat/lon approximations in equirectangular projection)
  const lonToX = (lon: number) => ((lon + 180) / 360) * width;
  const latToY = (lat: number) => ((90 - lat) / 180) * height;

  const continents: Array<Array<[number, number]>> = [
    // North America
    [
      [-168, 65], [-140, 70], [-100, 72], [-78, 64], [-55, 52],
      [-66, 44], [-80, 26], [-90, 21], [-84, 10], [-105, 19],
      [-117, 32], [-125, 48], [-150, 60],
    ],
    // South America
    [
      [-80, 10], [-62, 11], [-35, -6], [-40, -22], [-58, -38],
      [-68, -54], [-74, -46], [-71, -18], [-81, -4],
    ],
    // Europe
    [
      [-10, 36], [-9, 43], [-2, 49], [10, 56], [28, 70],
      [42, 66], [40, 46], [28, 41], [15, 38], [3, 43],
    ],
    // Africa
    [
      [-17, 15], [-6, 35], [12, 33], [32, 31], [43, 12],
      [51, 11], [40, -10], [34, -26], [20, -35], [14, -22],
      [9, 4], [-8, 5],
    ],
    // Asia
    [
      [40, 42], [45, 65], [80, 73], [135, 71], [172, 66],
      [155, 52], [132, 42], [120, 30], [108, 16], [102, 2],
      [92, 20], [78, 8], [67, 24], [52, 24], [36, 30],
    ],
    // Australia
    [
      [114, -22], [130, -12], [144, -14], [153, -28],
      [146, -38], [130, -32], [115, -34],
    ],
    // Greenland
    [
      [-55, 60], [-45, 82], [-20, 81], [-32, 68], [-44, 60],
    ],
    // Antarctica strip
    [
      [-180, -72], [-90, -74], [0, -71], [90, -70], [180, -72],
      [180, -90], [-180, -90],
    ],
  ];

  ctx.fillStyle = "#16263b";
  ctx.strokeStyle = "#2b4b6f";
  ctx.lineWidth = 1.4;
  for (const poly of continents) {
    ctx.beginPath();
    poly.forEach(([lon, lat], idx) => {
      const x = lonToX(lon);
      const y = latToY(lat);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Equirectangular telemetry graticule
  ctx.strokeStyle = "rgba(56, 189, 248, 0.14)";
  ctx.lineWidth = 0.8;
  for (let lat = -60; lat <= 60; lat += 30) {
    const y = latToY(lat);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  for (let lon = -150; lon <= 180; lon += 30) {
    const x = lonToX(lon);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  // Equator accent
  ctx.strokeStyle = "rgba(6, 182, 212, 0.28)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(0, latToY(0));
  ctx.lineTo(width, latToY(0));
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  return texture;
}

/**
 * Generates a procedural solar-panel photovoltaic cell CanvasTexture.
 */
function createSolarCellTexture(
  cellColor: string,
  gridColor: string,
  maxAnisotropy: number
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;

  ctx.fillStyle = cellColor;
  ctx.fillRect(0, 0, 256, 128);

  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 2;
  for (let x = 0; x <= 256; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 128);
    ctx.stroke();
  }
  for (let y = 0; y <= 128; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Builds a composite 7-part Primary Satellite THREE.Group (Gold MLI + Titanium Bus + Solar Wings + Parabolic Dish + Optical Payload).
 */
export function createPrimarySpacecraftGroup(maxAnisotropy: number): {
  group: THREE.Group;
  dispose: () => void;
} {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  const solarTex = createSolarCellTexture("#0c2b4e", "#38bdf8", maxAnisotropy);
  disposables.push(solarTex);

  const busMat = new THREE.MeshStandardMaterial({
    color: 0xdbeafe,
    metalness: 0.88,
    roughness: 0.24,
  });
  const goldMliMat = new THREE.MeshStandardMaterial({
    color: 0xd99b26,
    metalness: 0.92,
    roughness: 0.22,
  });
  const solarMat = new THREE.MeshStandardMaterial({
    map: solarTex,
    metalness: 0.65,
    roughness: 0.28,
    emissive: 0x063547,
    emissiveIntensity: 0.35,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.7,
    roughness: 0.45,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0x06b6d4,
    emissive: 0x06b6d4,
    emissiveIntensity: 1.6,
    roughness: 0.2,
    metalness: 0.1,
  });
  disposables.push(busMat, goldMliMat, solarMat, trimMat, beaconMat);

  // 1. Octagonal Gold MLI main bus core
  const coreGeo = new THREE.CylinderGeometry(0.28, 0.28, 0.62, 8);
  const coreMesh = new THREE.Mesh(coreGeo, goldMliMat);
  coreMesh.rotation.z = Math.PI / 2;
  group.add(coreMesh);
  disposables.push(coreGeo);

  // 2. Structural metallic end collars
  const collarGeo = new THREE.CylinderGeometry(0.31, 0.31, 0.08, 8);
  const collarFwd = new THREE.Mesh(collarGeo, busMat);
  collarFwd.rotation.z = Math.PI / 2;
  collarFwd.position.x = 0.31;
  const collarAft = new THREE.Mesh(collarGeo, trimMat);
  collarAft.rotation.z = Math.PI / 2;
  collarAft.position.x = -0.31;
  group.add(collarFwd, collarAft);
  disposables.push(collarGeo);

  // 3. Solar array yoke boom
  const boomGeo = new THREE.CylinderGeometry(0.035, 0.035, 2.35, 10);
  const boomMesh = new THREE.Mesh(boomGeo, busMat);
  group.add(boomMesh);
  disposables.push(boomGeo);

  // 4 & 5. Port and Starboard Solar Array Wings
  const wingGeo = new THREE.BoxGeometry(0.46, 0.85, 0.025);
  const portWing = new THREE.Mesh(wingGeo, solarMat);
  portWing.position.set(0, 0.8, 0);
  const stbdWing = new THREE.Mesh(wingGeo, solarMat);
  stbdWing.position.set(0, -0.8, 0);
  group.add(portWing, stbdWing);
  disposables.push(wingGeo);

  // 6. Parabolic High-Gain Antenna Dish (LatheGeometry)
  const dishPoints = [
    new THREE.Vector2(0.01, 0),
    new THREE.Vector2(0.12, 0.02),
    new THREE.Vector2(0.22, 0.07),
    new THREE.Vector2(0.26, 0.12),
  ];
  const dishGeo = new THREE.LatheGeometry(dishPoints, 20);
  const dishMesh = new THREE.Mesh(dishGeo, busMat);
  dishMesh.position.set(0.05, 0, 0.34);
  dishMesh.rotation.x = Math.PI / 2;
  group.add(dishMesh);
  disposables.push(dishGeo);

  // 7. Optical Sensor Head + Cyan Telemetry Beacon
  const lensGeo = new THREE.SphereGeometry(0.11, 16, 16);
  const lensMesh = new THREE.Mesh(lensGeo, beaconMat);
  lensMesh.position.set(0.38, 0, 0);
  group.add(lensMesh);
  disposables.push(lensGeo);

  return {
    group,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}

/**
 * Builds a composite 5-part Secondary Object / Conjunction Threat THREE.Group (Amber telemetry finish).
 */
export function createSecondarySpacecraftGroup(maxAnisotropy: number): {
  group: THREE.Group;
  dispose: () => void;
} {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  const solarTex = createSolarCellTexture("#3f2108", "#f59e0b", maxAnisotropy);
  disposables.push(solarTex);

  const hullMat = new THREE.MeshStandardMaterial({
    color: 0xf59e0b,
    metalness: 0.82,
    roughness: 0.28,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.75,
    roughness: 0.45,
  });
  const vaneMat = new THREE.MeshStandardMaterial({
    map: solarTex,
    metalness: 0.6,
    roughness: 0.32,
  });
  const coreMat = new THREE.MeshStandardMaterial({
    color: 0xfbbf24,
    emissive: 0xf59e0b,
    emissiveIntensity: 1.5,
    roughness: 0.2,
    metalness: 0.1,
  });
  disposables.push(hullMat, darkMat, vaneMat, coreMat);

  // 1. Faceted metallic core
  const bodyGeo = new THREE.DodecahedronGeometry(0.24, 0);
  const bodyMesh = new THREE.Mesh(bodyGeo, hullMat);
  group.add(bodyMesh);
  disposables.push(bodyGeo);

  // 2. Structural adapter ring
  const ringGeo = new THREE.TorusGeometry(0.31, 0.03, 10, 24);
  const ringMesh = new THREE.Mesh(ringGeo, darkMat);
  ringMesh.rotation.y = Math.PI / 2;
  group.add(ringMesh);
  disposables.push(ringGeo);

  // 3 & 4. Asymmetric stabilizer vanes
  const vaneGeo = new THREE.BoxGeometry(0.32, 0.56, 0.025);
  const vane1 = new THREE.Mesh(vaneGeo, vaneMat);
  vane1.position.set(0, 0.52, 0);
  const vane2 = new THREE.Mesh(vaneGeo, vaneMat);
  vane2.position.set(0, -0.52, 0);
  group.add(vane1, vane2);
  disposables.push(vaneGeo);

  // 5. Beacon core
  const beaconGeo = new THREE.SphereGeometry(0.1, 14, 14);
  const beacon = new THREE.Mesh(beaconGeo, coreMat);
  beacon.position.set(0.26, 0, 0);
  group.add(beacon);
  disposables.push(beaconGeo);

  return {
    group,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}

/**
 * Generates background starfield Points geometry.
 */
export function createStarfield(count = 900, radius = 90): {
  points: THREE.Points;
  dispose: () => void;
} {
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const u = Math.random();
    const v = Math.random();
    const theta = 2 * Math.PI * u;
    const phi = Math.acos(2 * v - 1);
    const r = radius + Math.random() * 25;
    positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
    positions[i * 3 + 2] = r * Math.cos(phi);
  }
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xcbd5e1,
    size: 0.18,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.7,
  });
  const points = new THREE.Points(geo, mat);
  return {
    points,
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}
