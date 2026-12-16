import * as THREE from "three";

export type OrbVisualStyle = "green" | "classic" | "serious" | "modern";

function createSoftGlowSpriteTexture(
  innerHex: string,
  midHex: string,
  outerHex = "rgba(0,0,0,0)"
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  grad.addColorStop(0, innerHex);
  grad.addColorStop(0.32, midHex);
  grad.addColorStop(0.7, outerHex);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createJarvisCenterBadgeTexture(muted: boolean): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const cx = size / 2;
  const cy = size / 2;

  const cyan = muted ? "#fb7185" : "#22d3ee";
  const cyanBright = muted ? "#ffe4e6" : "#ecfeff";
  ctx.clearRect(0, 0, size, size);

  const discGrad = ctx.createRadialGradient(cx, cy, 10, cx, cy, size * 0.45);
  discGrad.addColorStop(0, muted ? "rgba(42, 6, 20, 0.96)" : "rgba(2, 18, 44, 0.96)");
  discGrad.addColorStop(0.75, muted ? "rgba(127, 29, 29, 0.48)" : "rgba(6, 78, 118, 0.52)");
  discGrad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = discGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.45, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = cyan;
  ctx.lineWidth = 4;
  ctx.globalAlpha = 0.92;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.41, 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha = 1;
  ctx.shadowColor = cyan;
  ctx.shadowBlur = 22;
  ctx.fillStyle = cyanBright;
  ctx.font = "700 62px 'Orbitron', 'Rajdhani', 'Plus Jakarta Sans', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("J.A.R.V.I.S", cx, cy + 2);
  ctx.shadowBlur = 0;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Custom opaque 3D volumetric-shaded core sphere.
 * Completely immune to gray/white RoomEnvironment studio glare, so dark emerald,
 * deep sapphire, and rich royal purple spheres keep vibrant, saturated color from all 360°.
 */
function createRichEnergyCoreMaterial(
  centerHex: string,
  midHex: string,
  rimHex: string,
  rimPower = 2.1
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uCenterColor: { value: new THREE.Color(centerHex) },
      uMidColor: { value: new THREE.Color(midHex) },
      uRimColor: { value: new THREE.Color(rimHex) },
      uRimPower: { value: rimPower },
      uPulse: { value: 0 },
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vNormal = normalize(normalMatrix * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uCenterColor;
      uniform vec3 uMidColor;
      uniform vec3 uRimColor;
      uniform float uRimPower;
      uniform float uPulse;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      void main() {
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndv = clamp(dot(viewDir, vNormal), 0.0, 1.0);
        float edge = 1.0 - ndv;
        float swirl = 0.5 + 0.5 * sin(vLocalPos.x * 5.2 + vLocalPos.y * 4.1 - uTime * 1.1) * cos(vLocalPos.z * 4.8 + uTime * 0.8);
        vec3 baseCol = mix(uCenterColor, uMidColor, smoothstep(0.05, 0.72, edge + swirl * 0.22));
        float rimGlow = pow(edge, uRimPower) * (1.0 + uPulse * 0.45);
        vec3 finalCol = mix(baseCol, uRimColor * 1.25, clamp(rimGlow, 0.0, 1.0));
        gl_FragColor = vec4(finalCol, 1.0);
      }
    `,
    transparent: false,
  });
}

/**
 * Razor-thin edge-only silhouette halo (zero visible film/cover across the center face).
 */
function createEdgeRimGlowMaterial(colorHex: string, opacity = 0.9, power = 5.4): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uOpacity: { value: opacity },
      uPower: { value: power },
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uPower;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float ndv = abs(dot(viewDir, vNormal));
        float rim = pow(clamp(1.0 - ndv, 0.0, 1.0), uPower);
        if (rim < 0.03) discard;
        gl_FragColor = vec4(uColor * 1.35, clamp(rim * uOpacity, 0.0, 0.95));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });
}

export interface CustomOrbSystem {
  greenGroup: THREE.Group;
  modernGroup: THREE.Group;
  seriousGroup: THREE.Group;
  update: (opts: {
    style: OrbVisualStyle;
    now: number;
    dt: number;
    currentEnergy: number;
    speakStrength: number;
    dotsActive: boolean;
    micMuted: boolean;
    glowIntensity: number;
    bands: number[];
    hoverStrength: number;
    hoverLocal: THREE.Vector3;
    handYaw?: number;
    handPitch?: number;
  }) => void;
  dispose: () => void;
}

export function createDistinctOrbCores(
  parentGroup: THREE.Group,
  maxAnisotropy: number
): CustomOrbSystem {
  const disposables: Array<{ dispose: () => void }> = [];
  const register = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };
  const dummy = new THREE.Object3D();
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  // =========================================================================
  // 1. GREEN DEFAULT ORB — Crisp Geodesic Core + Glowing Cyan-Teal Dial + Lush 3D Wave Particle Aura
  //    (Zero thin transparent sphere cover over the orb!)
  // =========================================================================
  const greenGroup = new THREE.Group();
  parentGroup.add(greenGroup);

  // Rich deep emerald core sphere (custom shader — zero gray studio glare)
  const greenBackingGeo = register(new THREE.SphereGeometry(0.415, 40, 40));
  const greenBackingMat = register(
    createRichEnergyCoreMaterial("#011412", "#043f38", "#14b8a6", 2.8)
  );
  const greenBackingSphere = new THREE.Mesh(greenBackingGeo, greenBackingMat);
  greenGroup.add(greenBackingSphere);

  // Dense inner 3D geodesic wireframe sphere
  const greenWireBaseGeo = register(new THREE.IcosahedronGeometry(0.445, 3));
  const greenWireEdgesGeo = register(new THREE.WireframeGeometry(greenWireBaseGeo));
  const greenWireMat = register(
    new THREE.LineBasicMaterial({
      color: 0xe6fffa,
      transparent: true,
      opacity: 0.94,
    })
  );
  const greenInnerWireSphere = new THREE.LineSegments(greenWireEdgesGeo, greenWireMat);
  greenGroup.add(greenInnerWireSphere);

  // Razor-edge white silhouette halo on the inner core only (zero film across the center face)
  const greenCoreRimGeo = register(new THREE.SphereGeometry(0.456, 48, 48));
  const greenCoreRimMat = register(createEdgeRimGlowMaterial("#ffffff", 0.92, 5.6));
  const greenCoreRimSphere = new THREE.Mesh(greenCoreRimGeo, greenCoreRimMat);
  greenGroup.add(greenCoreRimSphere);

  // Clean high-contrast radial dial: curved holographic orbital ring + circular beads + floating harmonic pearls
  const greenDialGroup = new THREE.Group();
  greenGroup.add(greenDialGroup);

  const greenDialTrackGeo = register(new THREE.TorusGeometry(0.56, 0.0045, 10, 108));
  const greenDialTrackMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.48,
      blending: THREE.AdditiveBlending,
    })
  );
  const greenDialTrack = new THREE.Mesh(greenDialTrackGeo, greenDialTrackMat);
  greenDialGroup.add(greenDialTrack);

  const tickPinGeo = register(new THREE.SphereGeometry(0.011, 8, 8));
  const tickPinMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x5eead4,
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
    })
  );
  const TICK_COUNT = 72;
  const greenTickMesh = new THREE.InstancedMesh(tickPinGeo, tickPinMat, TICK_COUNT);
  greenTickMesh.frustumCulled = false;
  for (let i = 0; i < TICK_COUNT; i++) {
    const a = (i / TICK_COUNT) * Math.PI * 2;
    const r = 0.56;
    dummy.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
    dummy.rotation.set(0, 0, a);
    dummy.scale.setScalar(i % 6 === 0 ? 1.35 : 0.85);
    dummy.updateMatrix();
    greenTickMesh.setMatrixAt(i, dummy.matrix);
  }
  greenTickMesh.instanceMatrix.needsUpdate = true;
  greenDialGroup.add(greenTickMesh);

  const greenArcGeo = register(new THREE.TorusGeometry(0.685, 0.0075, 12, 72, Math.PI * 0.34));
  const greenArcMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
    })
  );
  const greenArcGroup = new THREE.Group();
  for (let s = 0; s < 4; s++) {
    const arc = new THREE.Mesh(greenArcGeo, greenArcMat);
    arc.rotation.z = s * (Math.PI * 0.5) + 0.14;
    greenArcGroup.add(arc);
  }
  greenDialGroup.add(greenArcGroup);

  const meterBlockGeo = register(new THREE.SphereGeometry(0.019, 10, 10));
  const meterBlockMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x2dd4bf,
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
    })
  );
  const METER_BLOCKS = 48;
  const greenMeterBlocks = new THREE.InstancedMesh(meterBlockGeo, meterBlockMat, METER_BLOCKS);
  greenMeterBlocks.frustumCulled = false;
  greenDialGroup.add(greenMeterBlocks);

  // Lush 3D Volumetric Emerald Wave Filaments & Mist (4,600 soft glowing multi-color particles — NO cover sheet!)
  const GREEN_WAVE_PARTICLES = 4600;
  const wavePositions = new Float32Array(GREEN_WAVE_PARTICLES * 3);
  const waveColors = new Float32Array(GREEN_WAVE_PARTICLES * 3);
  const waveDirs = new Float32Array(GREEN_WAVE_PARTICLES * 3);
  const waveBaseRadii = new Float32Array(GREEN_WAVE_PARTICLES);
  const waveSeeds = new Float32Array(GREEN_WAVE_PARTICLES);
  const waveStreamModes = new Uint8Array(GREEN_WAVE_PARTICLES);

  const gColA = new THREE.Color("#0d9488");
  const gColB = new THREE.Color("#2dd4bf");
  const gColC = new THREE.Color("#99f6e4");
  const tmpColor = new THREE.Color();

  for (let i = 0; i < GREEN_WAVE_PARTICLES; i++) {
    const isFilament = i < 2400;
    waveStreamModes[i] = isFilament ? 1 : 0;

    let dx = 0;
    let dy = 0;
    let dz = 0;
    let r0 = 0.92;

    if (isFilament) {
      // Arrange into 16 smoothly braided spherical harmonic wave ribbons covering all 360°
      const streamIdx = i % 16;
      const tPos = Math.floor(i / 16) / (2400 / 16);
      const phi = tPos * Math.PI * 2;
      const tilt = ((streamIdx / 16) - 0.5) * Math.PI * 0.95;
      const twist = (streamIdx % 5) * 0.62;
      const bx = Math.cos(phi);
      const by = Math.sin(phi) * Math.cos(tilt);
      const bz = Math.sin(phi) * Math.sin(tilt);
      // Add slight thickness spread
      const spread = ((i * 17) % 100) / 100 - 0.5;
      dx = bx + spread * 0.05 * Math.cos(twist);
      dy = by + spread * 0.05 * Math.sin(twist);
      dz = bz + spread * 0.05;
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len;
      dy /= len;
      dz /= len;
      r0 = 0.87 + (streamIdx % 4) * 0.042 + spread * 0.025;
    } else {
      const idx = i - 2400;
      const total = GREEN_WAVE_PARTICLES - 2400;
      const y = 1 - (idx / (total - 1)) * 2;
      const radAtY = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = goldenAngle * idx;
      dx = Math.cos(theta) * radAtY;
      dz = Math.sin(theta) * radAtY;
      dy = y;
      r0 = 0.84 + (idx % 5) * 0.045;
    }

    waveDirs[i * 3] = dx;
    waveDirs[i * 3 + 1] = dy;
    waveDirs[i * 3 + 2] = dz;
    waveBaseRadii[i] = r0;
    waveSeeds[i] = (i * 0.6180339) % 1;

    wavePositions[i * 3] = dx * r0;
    wavePositions[i * 3 + 1] = dy * r0;
    wavePositions[i * 3 + 2] = dz * r0;

    const mixT = (i % 7) / 6;
    tmpColor.copy(gColA).lerp(mixT > 0.5 ? gColC : gColB, mixT);
    waveColors[i * 3] = tmpColor.r;
    waveColors[i * 3 + 1] = tmpColor.g;
    waveColors[i * 3 + 2] = tmpColor.b;
  }

  const wavePointsGeo = register(new THREE.BufferGeometry());
  wavePointsGeo.setAttribute("position", new THREE.BufferAttribute(wavePositions, 3));
  wavePointsGeo.setAttribute("color", new THREE.BufferAttribute(waveColors, 3));
  const waveSpriteTex = register(
    createSoftGlowSpriteTexture("rgba(255,255,255,0.95)", "rgba(45,212,191,0.45)", "rgba(13,148,136,0.12)")
  );
  const wavePointsMat = register(
    new THREE.PointsMaterial({
      map: waveSpriteTex,
      vertexColors: true,
      size: 0.056,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const greenWavePoints = new THREE.Points(wavePointsGeo, wavePointsMat);
  greenGroup.add(greenWavePoints);

  // =========================================================================
  // 2. MODERN JARVIS BLUE ORB — Rich Sapphire Core + Crisp Coaxial 3D Hologram HUD
  //    (No milky/thin plastic sphere cover over it!)
  // =========================================================================
  const modernGroup = new THREE.Group();
  parentGroup.add(modernGroup);

  // Deep royal sapphire core sphere (zero RoomEnvironment gray glare)
  const modernCoreSphereGeo = register(new THREE.SphereGeometry(0.355, 40, 40));
  const modernCoreSphereMat = register(
    createRichEnergyCoreMaterial("#020b24", "#062b5c", "#22d3ee", 2.4)
  );
  const modernCoreSphere = new THREE.Mesh(modernCoreSphereGeo, modernCoreSphereMat);
  modernGroup.add(modernCoreSphere);

  // Double-sided luminous J.A.R.V.I.S emblem suspended at core center
  const modernBadgeTexNorm = register(createJarvisCenterBadgeTexture(false));
  const modernBadgeTexMuted = register(createJarvisCenterBadgeTexture(true));
  modernBadgeTexNorm.anisotropy = maxAnisotropy;
  modernBadgeTexMuted.anisotropy = maxAnisotropy;
  const modernBadgeGeo = register(new THREE.CircleGeometry(0.335, 48));
  const modernBadgeMat = register(
    new THREE.MeshBasicMaterial({
      map: modernBadgeTexNorm,
      transparent: true,
      opacity: 0.98,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  const modernBadgeFront = new THREE.Mesh(modernBadgeGeo, modernBadgeMat);
  modernBadgeFront.position.z = 0.028;
  const modernBadgeBack = new THREE.Mesh(modernBadgeGeo, modernBadgeMat);
  modernBadgeBack.position.z = -0.028;
  modernBadgeBack.rotation.y = Math.PI;
  modernGroup.add(modernBadgeFront, modernBadgeBack);

  // Layer 1 (z = +0.045): Bright pure neon-cyan 3D cylindrical broken arc-reactor segments
  const modernInnerArcGroup = new THREE.Group();
  modernInnerArcGroup.position.z = 0.045;
  modernGroup.add(modernInnerArcGroup);
  const arcThickGeoA = register(new THREE.TorusGeometry(0.45, 0.022, 14, 64, Math.PI * 0.82));
  const arcThickGeoB = register(new THREE.TorusGeometry(0.45, 0.022, 14, 64, Math.PI * 0.86));
  const arcNeonMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
    })
  );
  const innerArc1 = new THREE.Mesh(arcThickGeoA, arcNeonMat);
  innerArc1.rotation.z = -Math.PI * 0.68;
  const innerArc2 = new THREE.Mesh(arcThickGeoB, arcNeonMat);
  innerArc2.rotation.z = Math.PI * 0.28;
  modernInnerArcGroup.add(innerArc1, innerArc2);

  // Layer 2 (z = -0.025): Smooth orbital micro-beads & thin circular track
  const modernTickGroup = new THREE.Group();
  modernTickGroup.position.z = -0.025;
  modernGroup.add(modernTickGroup);
  const modTrackGeo = register(new THREE.TorusGeometry(0.565, 0.0038, 10, 108));
  const modTrackMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
    })
  );
  modernTickGroup.add(new THREE.Mesh(modTrackGeo, modTrackMat));

  const modTickGeo = register(new THREE.SphereGeometry(0.01, 8, 8));
  const modTickMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
    })
  );
  const MOD_TICKS = 72;
  const modTickMesh = new THREE.InstancedMesh(modTickGeo, modTickMat, MOD_TICKS);
  modTickMesh.frustumCulled = false;
  for (let i = 0; i < MOD_TICKS; i++) {
    const a = (i / MOD_TICKS) * Math.PI * 2;
    const r = 0.565;
    dummy.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
    dummy.rotation.set(0, 0, a);
    dummy.scale.setScalar(i % 6 === 0 ? 1.4 : 0.85);
    dummy.updateMatrix();
    modTickMesh.setMatrixAt(i, dummy.matrix);
  }
  modTickMesh.instanceMatrix.needsUpdate = true;
  modernTickGroup.add(modTickMesh);

  // Layer 3 (z = +0.02): Smooth rounded Capsule Equalizer Filaments + 3D Hollow Oval Link Chains
  const modernMidGroup = new THREE.Group();
  modernMidGroup.position.z = 0.02;
  modernGroup.add(modernMidGroup);

  const modBlockGeo = register(new THREE.CapsuleGeometry(0.014, 0.044, 6, 10));
  const modBlockMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
    })
  );
  const MOD_BLOCKS = 20;
  const modEqualizerBlocks = new THREE.InstancedMesh(modBlockGeo, modBlockMat, MOD_BLOCKS);
  modEqualizerBlocks.frustumCulled = false;
  modernMidGroup.add(modEqualizerBlocks);

  const ovalGeo = register(new THREE.TorusGeometry(0.03, 0.0085, 10, 24));
  const ovalMat = register(
    new THREE.MeshBasicMaterial({
      color: 0xa5f3fc,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
    })
  );
  const OVAL_TOTAL = 26;
  const modOvalMesh = new THREE.InstancedMesh(ovalGeo, ovalMat, OVAL_TOTAL);
  modOvalMesh.frustumCulled = false;
  let ovalIdx = 0;
  for (let i = 0; i < 13; i++) {
    const a = -Math.PI * 0.45 + i * 0.12;
    dummy.position.set(Math.cos(a) * 0.71, Math.sin(a) * 0.71, 0);
    dummy.rotation.set(0, 0, a);
    dummy.scale.set(0.65, 1.32, 1.0);
    dummy.updateMatrix();
    modOvalMesh.setMatrixAt(ovalIdx++, dummy.matrix);
  }
  for (let i = 0; i < 13; i++) {
    const a = Math.PI * 0.48 + i * 0.095;
    dummy.position.set(Math.cos(a) * 0.72, Math.sin(a) * 0.72, 0);
    dummy.rotation.set(0, 0, a);
    dummy.scale.set(0.55, 1.05, 1.0);
    dummy.updateMatrix();
    modOvalMesh.setMatrixAt(ovalIdx++, dummy.matrix);
  }
  modOvalMesh.instanceMatrix.needsUpdate = true;
  modernMidGroup.add(modOvalMesh);

  // Layer 4 (z = -0.05): Outer crisp cyan bezel ring + thick neon sweep arcs + telemetry cubes
  const modernOuterGroup = new THREE.Group();
  modernOuterGroup.position.z = -0.05;
  modernGroup.add(modernOuterGroup);

  const outerFrameGeo = register(new THREE.TorusGeometry(0.95, 0.01, 12, 108));
  const outerFrameMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x00e5ff,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
    })
  );
  const outerRing = new THREE.Mesh(outerFrameGeo, outerFrameMat);
  modernOuterGroup.add(outerRing);

  const sweepArcGeo = register(new THREE.TorusGeometry(0.955, 0.02, 12, 64, Math.PI * 0.25));
  const sweepArcMat = register(
    new THREE.MeshBasicMaterial({
      color: 0xa5f3fc,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
    })
  );
  for (let s = 0; s < 4; s++) {
    const seg = new THREE.Mesh(sweepArcGeo, sweepArcMat);
    seg.rotation.z = s * (Math.PI * 0.5) + 0.2;
    modernOuterGroup.add(seg);
  }

  const sqCubeGeo = register(new THREE.SphereGeometry(0.017, 12, 12));
  const sqCubeMat = register(
    new THREE.MeshBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
    })
  );
  const sqCubes = new THREE.InstancedMesh(sqCubeGeo, sqCubeMat, 20);
  sqCubes.frustumCulled = false;
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    dummy.position.set(Math.cos(a) * 0.86, Math.sin(a) * 0.86, 0);
    dummy.rotation.set(0, 0, a);
    dummy.scale.setScalar(i % 2 === 0 ? 1.15 : 0.78);
    dummy.updateMatrix();
    sqCubes.setMatrixAt(i, dummy.matrix);
  }
  sqCubes.instanceMatrix.needsUpdate = true;
  modernOuterGroup.add(sqCubes);

  // 3D Holographic cyan particle halo around the Modern sphere (depth without milky cover!)
  const MOD_HALO_DOTS = 900;
  const modHaloPos = new Float32Array(MOD_HALO_DOTS * 3);
  const modHaloDirs = new Float32Array(MOD_HALO_DOTS * 3);
  const modHaloRad = new Float32Array(MOD_HALO_DOTS);
  for (let i = 0; i < MOD_HALO_DOTS; i++) {
    const y = 1 - (i / (MOD_HALO_DOTS - 1)) * 2;
    const ry = Math.sqrt(Math.max(0, 1 - y * y));
    const th = goldenAngle * i;
    modHaloDirs[i * 3] = Math.cos(th) * ry;
    modHaloDirs[i * 3 + 1] = y;
    modHaloDirs[i * 3 + 2] = Math.sin(th) * ry;
    const rad = 0.88 + (i % 5) * 0.038;
    modHaloRad[i] = rad;
    modHaloPos[i * 3] = modHaloDirs[i * 3] * rad;
    modHaloPos[i * 3 + 1] = y * rad;
    modHaloPos[i * 3 + 2] = modHaloDirs[i * 3 + 2] * rad;
  }
  const modHaloGeo = register(new THREE.BufferGeometry());
  modHaloGeo.setAttribute("position", new THREE.BufferAttribute(modHaloPos, 3));
  const modHaloTex = register(
    createSoftGlowSpriteTexture("#ecfeff", "rgba(34,211,238,0.45)")
  );
  const modHaloMat = register(
    new THREE.PointsMaterial({
      map: modHaloTex,
      color: 0x38bdf8,
      size: 0.032,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const modHaloPoints = new THREE.Points(modHaloGeo, modHaloMat);
  modernGroup.add(modHaloPoints);

  // =========================================================================
  // 3. SERIOUS PURPLE EYES ORB — TRUE DEEP PURPLE BALL + 3D WHITE EYES + LUSH PURPLE PLASMA NEBULA
  //    (Ball is rich royal/neon PURPLE, NEVER gray! Zero thin transparent cover!)
  // =========================================================================
  const seriousGroup = new THREE.Group();
  parentGroup.add(seriousGroup);

  // True Purple Volumetric Energy Ball (custom opaque shader — deep royal purple center -> vivid violet/purple rim)
  const seriousSphereGeo = register(new THREE.SphereGeometry(0.64, 56, 56));
  const seriousSphereMat = register(
    createRichEnergyCoreMaterial("#1a0436", "#581c87", "#c084fc", 1.95)
  );
  const seriousCoreSphere = new THREE.Mesh(seriousSphereGeo, seriousSphereMat);
  seriousGroup.add(seriousCoreSphere);

  // Crisp bright purple silhouette edge glow on the ball perimeter only (zero cover film across center)
  const seriousEdgeGeo = register(new THREE.SphereGeometry(0.652, 48, 48));
  const seriousEdgeMat = register(createEdgeRimGlowMaterial("#d8b4fe", 0.95, 4.4));
  const seriousEdgeGlow = new THREE.Mesh(seriousEdgeGeo, seriousEdgeMat);
  seriousGroup.add(seriousEdgeGlow);

  // True 3D spherical-cap glowing pure-white eyes conformed to the purple ball
  const seriousEyesPivot = new THREE.Group();
  seriousGroup.add(seriousEyesPivot);

  const eyeDomeGeo = register(new THREE.SphereGeometry(0.094, 24, 24));
  const eyeMat = register(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1.0,
    })
  );

  const leftEye = new THREE.Mesh(eyeDomeGeo, eyeMat);
  leftEye.position.set(-0.185, 0.015, 0.622);
  leftEye.rotation.y = -0.28;
  leftEye.scale.set(0.95, 1.04, 0.38);

  const rightEye = new THREE.Mesh(eyeDomeGeo, eyeMat);
  rightEye.position.set(0.185, 0.015, 0.622);
  rightEye.rotation.y = 0.28;
  rightEye.scale.set(0.95, 1.04, 0.38);

  // Soft radial glow billboard sprites behind each eye (soft bloom, no plastic dome)
  const eyeGlowSpriteTex = register(
    createSoftGlowSpriteTexture("rgba(255,255,255,0.85)", "rgba(216,180,254,0.45)", "rgba(168,85,247,0.1)")
  );
  const eyeGlowSpriteMat = register(
    new THREE.SpriteMaterial({
      map: eyeGlowSpriteTex,
      color: 0xe9d5ff,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const leftEyeSprite = new THREE.Sprite(eyeGlowSpriteMat);
  leftEyeSprite.position.set(-0.185, 0.015, 0.65);
  leftEyeSprite.scale.set(0.32, 0.32, 1);
  const rightEyeSprite = new THREE.Sprite(eyeGlowSpriteMat);
  rightEyeSprite.position.set(0.185, 0.015, 0.65);
  rightEyeSprite.scale.set(0.32, 0.32, 1);

  seriousEyesPivot.add(leftEyeSprite, rightEyeSprite, leftEye, rightEye);

  // Lush Soft 3D Iridescent Purple/Violet/Indigo Volumetric Plasma Cloud (NO thin cover sheet, NO sharp rings!)
  const SERIOUS_CLOUD = 2600;
  const sCloudPos = new Float32Array(SERIOUS_CLOUD * 3);
  const sCloudColors = new Float32Array(SERIOUS_CLOUD * 3);
  const sCloudDirs = new Float32Array(SERIOUS_CLOUD * 3);
  const sCloudBaseRad = new Float32Array(SERIOUS_CLOUD);
  const sCloudSeeds = new Float32Array(SERIOUS_CLOUD);

  const pColDeep = new THREE.Color("#6d28d9");
  const pColViolet = new THREE.Color("#a855f7");
  const pColMagenta = new THREE.Color("#e879f9");
  const pColIndigo = new THREE.Color("#6366f1");

  for (let i = 0; i < SERIOUS_CLOUD; i++) {
    let dx = 0;
    let dy = 0;
    let dz = 0;
    let r0 = 0.76;

    if (i < 1600) {
      // 14 swirling 3D volumetric plasma plumes wrapping smoothly around the purple sphere
      const plume = i % 14;
      const tPos = Math.floor(i / 14) / (1600 / 14);
      const phi = tPos * Math.PI * 2;
      const tilt = ((plume / 14) - 0.5) * Math.PI * 0.92;
      const spread = (((i * 29) % 100) / 100 - 0.5) * 0.14;
      dx = Math.cos(phi) + spread;
      dy = Math.sin(phi) * Math.cos(tilt) + spread * 0.8;
      dz = Math.sin(phi) * Math.sin(tilt) + spread;
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len;
      dy /= len;
      dz /= len;
      r0 = 0.69 + (plume % 4) * 0.048 + Math.abs(spread) * 0.25;
    } else {
      const idx = i - 1600;
      const total = SERIOUS_CLOUD - 1600;
      const y = 1 - (idx / (total - 1)) * 2;
      const ry = Math.sqrt(Math.max(0, 1 - y * y));
      const th = goldenAngle * idx;
      dx = Math.cos(th) * ry;
      dz = Math.sin(th) * ry;
      dy = y;
      r0 = 0.68 + (idx % 6) * 0.045;
    }

    sCloudDirs[i * 3] = dx;
    sCloudDirs[i * 3 + 1] = dy;
    sCloudDirs[i * 3 + 2] = dz;
    sCloudBaseRad[i] = r0;
    sCloudSeeds[i] = (i * 0.6180339) % 1;

    sCloudPos[i * 3] = dx * r0;
    sCloudPos[i * 3 + 1] = dy * r0;
    sCloudPos[i * 3 + 2] = dz * r0;

    const mod = i % 4;
    if (mod === 0) tmpColor.copy(pColDeep);
    else if (mod === 1) tmpColor.copy(pColViolet);
    else if (mod === 2) tmpColor.copy(pColMagenta);
    else tmpColor.copy(pColIndigo);
    sCloudColors[i * 3] = tmpColor.r;
    sCloudColors[i * 3 + 1] = tmpColor.g;
    sCloudColors[i * 3 + 2] = tmpColor.b;
  }

  const sCloudGeo = register(new THREE.BufferGeometry());
  sCloudGeo.setAttribute("position", new THREE.BufferAttribute(sCloudPos, 3));
  sCloudGeo.setAttribute("color", new THREE.BufferAttribute(sCloudColors, 3));

  const sCloudSpriteTex = register(
    createSoftGlowSpriteTexture(
      "rgba(233,213,255,0.65)",
      "rgba(168,85,247,0.34)",
      "rgba(109,40,217,0.08)"
    )
  );
  const sCloudMat = register(
    new THREE.PointsMaterial({
      map: sCloudSpriteTex,
      vertexColors: true,
      size: 0.16,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const seriousCloud = new THREE.Points(sCloudGeo, sCloudMat);
  seriousGroup.add(seriousCloud);

  // Fine bright purple micro-sparks in the plasma
  const SERIOUS_SPARKS = 520;
  const sSparkPos = new Float32Array(SERIOUS_SPARKS * 3);
  const sSparkDirs = new Float32Array(SERIOUS_SPARKS * 3);
  const sSparkRad = new Float32Array(SERIOUS_SPARKS);
  for (let i = 0; i < SERIOUS_SPARKS; i++) {
    const y = 1 - (i / (SERIOUS_SPARKS - 1)) * 2;
    const ry = Math.sqrt(Math.max(0, 1 - y * y));
    const th = goldenAngle * i;
    sSparkDirs[i * 3] = Math.cos(th) * ry;
    sSparkDirs[i * 3 + 1] = y;
    sSparkDirs[i * 3 + 2] = Math.sin(th) * ry;
    const rad = 0.71 + (i % 5) * 0.05;
    sSparkRad[i] = rad;
    sSparkPos[i * 3] = sSparkDirs[i * 3] * rad;
    sSparkPos[i * 3 + 1] = y * rad;
    sSparkPos[i * 3 + 2] = sSparkDirs[i * 3 + 2] * rad;
  }
  const sSparkGeo = register(new THREE.BufferGeometry());
  sSparkGeo.setAttribute("position", new THREE.BufferAttribute(sSparkPos, 3));
  const sSparkTex = register(createSoftGlowSpriteTexture("#f5d0fe", "rgba(192,132,252,0.5)"));
  const sSparkMat = register(
    new THREE.PointsMaterial({
      map: sSparkTex,
      color: 0xe879f9,
      size: 0.036,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  const seriousSparks = new THREE.Points(sSparkGeo, sSparkMat);
  seriousGroup.add(seriousSparks);

  let blinkTimer = 0;
  let nextBlinkAt = 3.6;

  return {
    greenGroup,
    modernGroup,
    seriousGroup,
    update: ({
      style,
      now,
      dt,
      currentEnergy,
      speakStrength,
      dotsActive,
      micMuted,
      glowIntensity,
      bands,
      hoverStrength,
      hoverLocal,
      handYaw = 0,
      handPitch = 0,
    }) => {
      greenGroup.visible = style === "green";
      modernGroup.visible = style === "modern";
      seriousGroup.visible = style === "serious";

      const t = now * 0.001;
      const voicePulse = Math.min(0.65, currentEnergy * 0.52 + speakStrength * 0.24);

      // ---------------------------------------------------------------------
      // 1. Update GREEN DEFAULT ORB
      // ---------------------------------------------------------------------
      if (style === "green") {
        greenBackingMat.uniforms.uTime.value = t;
        greenBackingMat.uniforms.uPulse.value = voicePulse;
        greenBackingMat.uniforms.uCenterColor.value.set(micMuted ? "#1c040b" : "#011412");
        greenBackingMat.uniforms.uMidColor.value.set(micMuted ? "#5f0b23" : "#043f38");
        greenBackingMat.uniforms.uRimColor.value.set(micMuted ? "#f43f5e" : "#14b8a6");

        greenInnerWireSphere.rotation.y += dt * (dotsActive || speakStrength > 0.1 ? 0.34 + voicePulse * 0.42 : 0.18);
        greenInnerWireSphere.rotation.x += dt * 0.05;
        const wireScale = 1 + voicePulse * 0.03 + Math.sin(t * 4.2) * 0.005 * voicePulse;
        greenInnerWireSphere.scale.setScalar(wireScale);
        greenCoreRimSphere.scale.setScalar(wireScale);

        greenWireMat.color.set(micMuted ? "#fda4af" : "#e6fffa");
        greenCoreRimMat.uniforms.uColor.value.set(micMuted ? "#fb7185" : "#ffffff");
        greenCoreRimMat.uniforms.uOpacity.value = Math.min(0.95, (0.88 + voicePulse * 0.1) * Math.max(0.7, glowIntensity));

        greenDialTrackMat.color.set(micMuted ? "#fb7185" : "#2dd4bf");
        tickPinMat.color.set(micMuted ? "#fb7185" : "#5eead4");
        tickPinMat.opacity = Math.min(0.9, (0.7 + voicePulse * 0.18) * Math.max(0.65, glowIntensity));
        greenTickMesh.rotation.z += dt * (0.1 + voicePulse * 0.2);

        greenArcMat.color.set(micMuted ? "#f43f5e" : "#2dd4bf");
        greenArcMat.opacity = Math.min(0.9, 0.62 + voicePulse * 0.26);
        greenArcGroup.rotation.z += dt * (0.14 + voicePulse * 0.22);

        meterBlockMat.color.set(micMuted ? "#fb7185" : "#2dd4bf");
        meterBlockMat.opacity = Math.min(0.95, 0.74 + voicePulse * 0.2);

        for (let i = 0; i < METER_BLOCKS; i++) {
          const a = (i / METER_BLOCKS) * Math.PI * 2;
          const bVal = bands[i % 28] ?? 0;
          const rExtend = 1 + (dotsActive || speakStrength > 0.08 ? bVal * 0.34 + voicePulse * 0.16 : Math.sin(i * 0.5 + t * 1.4) * 0.05);
          const r = 0.725 + (rExtend - 1) * 0.055;
          dummy.position.set(Math.cos(a) * r, Math.sin(a) * r, Math.sin(a * 3 + t * 1.2) * 0.035);
          dummy.rotation.set(0, 0, a);
          dummy.scale.setScalar(0.85 + (rExtend - 1) * 1.15 + voicePulse * 0.18);
          dummy.updateMatrix();
          greenMeterBlocks.setMatrixAt(i, dummy.matrix);
        }
        greenMeterBlocks.instanceMatrix.needsUpdate = true;
        greenMeterBlocks.rotation.z -= dt * (0.12 + voicePulse * 0.24);

        // Animate 4,600 volumetric emerald wave particles & filaments (smooth ocean wave motion)
        wavePointsMat.color.set(micMuted ? "#fb7185" : "#ffffff");
        wavePointsMat.opacity = Math.min(0.88, 0.62 + voicePulse * 0.24);
        wavePointsMat.size = 0.054 + voicePulse * 0.012;

        const wPos = wavePointsGeo.attributes.position as THREE.BufferAttribute;
        const speedMul = 1.05 + voicePulse * 1.15;
        const ampMul = 0.022 + voicePulse * 0.052;

        for (let i = 0; i < GREEN_WAVE_PARTICLES; i++) {
          const dx = waveDirs[i * 3];
          const dy = waveDirs[i * 3 + 1];
          const dz = waveDirs[i * 3 + 2];
          const r0 = waveBaseRadii[i];
          const seed = waveSeeds[i];
          const bandVal = bands[i % 28] ?? 0;

          const wave1 = Math.sin(dx * 4.8 + dy * 3.8 + t * speedMul + seed * 6.28);
          const wave2 = Math.cos(dz * 5.1 - dy * 3.4 - t * (speedMul * 0.8));
          const ripple = (wave1 * 0.6 + wave2 * 0.4) * (ampMul + bandVal * 0.022);

          const r = r0 + ripple;
          wPos.setXYZ(i, dx * r, dy * r, dz * r);
        }
        wPos.needsUpdate = true;
        greenWavePoints.rotation.y += dt * (0.12 + voicePulse * 0.18);
        greenWavePoints.rotation.z += dt * 0.04;

        greenGroup.rotation.x = THREE.MathUtils.damp(greenGroup.rotation.x, handPitch * 0.35 + (hoverStrength > 0.05 ? -hoverLocal.y * 0.12 * hoverStrength : 0), 6, dt);
        greenGroup.rotation.y = THREE.MathUtils.damp(greenGroup.rotation.y, handYaw * 0.35 + (hoverStrength > 0.05 ? hoverLocal.x * 0.12 * hoverStrength : 0), 6, dt);
      }

      // ---------------------------------------------------------------------
      // 2. Update MODERN JARVIS BLUE ORB
      // ---------------------------------------------------------------------
      if (style === "modern") {
        modernCoreSphereMat.uniforms.uTime.value = t;
        modernCoreSphereMat.uniforms.uPulse.value = voicePulse;
        modernCoreSphereMat.uniforms.uCenterColor.value.set(micMuted ? "#230510" : "#020b24");
        modernCoreSphereMat.uniforms.uMidColor.value.set(micMuted ? "#680c28" : "#062b5c");
        modernCoreSphereMat.uniforms.uRimColor.value.set(micMuted ? "#fb7185" : "#22d3ee");

        modernBadgeMat.map = micMuted ? modernBadgeTexMuted : modernBadgeTexNorm;

        arcNeonMat.color.set(micMuted ? "#fb7185" : "#22d3ee");
        arcNeonMat.opacity = Math.min(1, 0.82 + voicePulse * 0.16);
        modTrackMat.color.set(micMuted ? "#fda4af" : "#67e8f9");
        modTickMat.color.set(micMuted ? "#fda4af" : "#67e8f9");
        modBlockMat.color.set(micMuted ? "#fb7185" : "#38bdf8");
        ovalMat.color.set(micMuted ? "#fecdd3" : "#a5f3fc");
        outerFrameMat.color.set(micMuted ? "#f43f5e" : "#00e5ff");
        sweepArcMat.color.set(micMuted ? "#ffe4e6" : "#a5f3fc");
        sqCubeMat.color.set(micMuted ? "#fda4af" : "#67e8f9");
        modHaloMat.color.set(micMuted ? "#fb7185" : "#38bdf8");
        modHaloMat.opacity = 0.36 + voicePulse * 0.22;

        const mStart = Math.PI * 0.7;
        const mEnd = Math.PI * 1.3;
        for (let i = 0; i < MOD_BLOCKS; i++) {
          const a = mStart + (i / (MOD_BLOCKS - 1)) * (mEnd - mStart);
          const bVal = bands[i % 28] ?? 0;
          const rExtend = 1 + (dotsActive || speakStrength > 0.08 ? bVal * 0.32 + voicePulse * 0.12 : 0);
          const r = 0.665 + (rExtend - 1) * 0.025;
          dummy.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
          dummy.rotation.set(0, 0, a - Math.PI / 2);
          dummy.scale.set(1, rExtend, 1 + voicePulse * 0.15);
          dummy.updateMatrix();
          modEqualizerBlocks.setMatrixAt(i, dummy.matrix);
        }
        modEqualizerBlocks.instanceMatrix.needsUpdate = true;

        modernInnerArcGroup.rotation.z += dt * (0.28 + voicePulse * 0.42);
        modernTickGroup.rotation.z -= dt * (0.14 + voicePulse * 0.22);
        modernMidGroup.rotation.z -= dt * (0.1 + voicePulse * 0.25);
        modernOuterGroup.rotation.z += dt * (0.12 + voicePulse * 0.22);
        modernOuterGroup.scale.setScalar(1 + voicePulse * 0.024);

        modernCoreSphere.scale.setScalar(1 + voicePulse * 0.02);
        modHaloPoints.rotation.y += dt * (0.12 + voicePulse * 0.18);

        modernGroup.rotation.x = THREE.MathUtils.damp(modernGroup.rotation.x, handPitch * 0.32 + (hoverStrength > 0.05 ? -hoverLocal.y * 0.15 * hoverStrength : 0), 6, dt);
        modernGroup.rotation.y = THREE.MathUtils.damp(modernGroup.rotation.y, handYaw * 0.32 + (hoverStrength > 0.05 ? hoverLocal.x * 0.15 * hoverStrength : 0), 6, dt);
      }

      // ---------------------------------------------------------------------
      // 3. Update SERIOUS PURPLE EYES ORB (Vibrant Deep Purple Ball + Glowing Plasma Nebula)
      // ---------------------------------------------------------------------
      if (style === "serious") {
        seriousSphereMat.uniforms.uTime.value = t;
        seriousSphereMat.uniforms.uPulse.value = voicePulse;
        seriousSphereMat.uniforms.uCenterColor.value.set(micMuted ? "#2c0512" : "#1a0436");
        seriousSphereMat.uniforms.uMidColor.value.set(micMuted ? "#7f1d1d" : "#581c87");
        seriousSphereMat.uniforms.uRimColor.value.set(micMuted ? "#fb7185" : "#c084fc");

        seriousEdgeMat.uniforms.uColor.value.set(micMuted ? "#fb7185" : "#d8b4fe");
        seriousEdgeMat.uniforms.uOpacity.value = Math.min(0.98, 0.84 + voicePulse * 0.14);

        blinkTimer += dt;
        let blinkScaleY = 1;
        if (blinkTimer >= nextBlinkAt) {
          const elapsed = blinkTimer - nextBlinkAt;
          if (elapsed < 0.14) {
            blinkScaleY = Math.max(0.08, Math.abs(Math.cos((elapsed / 0.14) * Math.PI)));
          } else {
            blinkTimer = 0;
            nextBlinkAt = 3.2 + (Math.sin(now * 0.017) + 1) * 1.3;
          }
        }
        const eyeSpeechScale = 1 + voicePulse * 0.06;
        leftEye.scale.set(0.95 * eyeSpeechScale, 1.04 * eyeSpeechScale * blinkScaleY, 0.38);
        rightEye.scale.set(0.95 * eyeSpeechScale, 1.04 * eyeSpeechScale * blinkScaleY, 0.38);
        eyeMat.color.set(micMuted ? "#ffe4e6" : "#ffffff");
        eyeGlowSpriteMat.color.set(micMuted ? "#fda4af" : "#e9d5ff");
        eyeGlowSpriteMat.opacity = (0.72 + voicePulse * 0.2) * blinkScaleY;

        const glanceX = hoverStrength > 0.05 ? hoverLocal.x * 0.16 * hoverStrength : Math.sin(t * 0.75) * 0.035;
        const glanceY = hoverStrength > 0.05 ? hoverLocal.y * 0.12 * hoverStrength : Math.cos(t * 0.55) * 0.025;
        seriousEyesPivot.rotation.y = THREE.MathUtils.damp(seriousEyesPivot.rotation.y, glanceX + handYaw * 0.25, 8, dt);
        seriousEyesPivot.rotation.x = THREE.MathUtils.damp(seriousEyesPivot.rotation.x, -glanceY + handPitch * 0.2, 8, dt);

        const sphereScale = 1 + voicePulse * 0.022;
        seriousCoreSphere.scale.setScalar(sphereScale);
        seriousEdgeGlow.scale.setScalar(sphereScale);

        // Animate swirling volumetric purple plasma nebula (soft overlapping puffs, zero thin cover!)
        sCloudMat.color.set(micMuted ? "#fb7185" : "#ffffff");
        sCloudMat.opacity = Math.min(0.46, 0.3 + voicePulse * 0.14);
        sCloudMat.size = 0.155 + voicePulse * 0.022;
        seriousCloud.rotation.y += dt * (0.14 + voicePulse * 0.22);
        seriousCloud.rotation.z -= dt * 0.06;

        const cPos = sCloudGeo.attributes.position as THREE.BufferAttribute;
        const pSpeed = 0.95 + voicePulse * 0.85;
        const pAmp = 0.018 + voicePulse * 0.042;
        for (let i = 0; i < SERIOUS_CLOUD; i++) {
          const dx = sCloudDirs[i * 3];
          const dy = sCloudDirs[i * 3 + 1];
          const dz = sCloudDirs[i * 3 + 2];
          const r0 = sCloudBaseRad[i];
          const seed = sCloudSeeds[i];
          const swirl = Math.sin(dx * 4.1 + dy * 3.6 + t * pSpeed + seed * 6.28) * 0.6 +
                        Math.cos(dz * 4.4 - t * pSpeed * 0.7) * 0.4;
          const r = r0 + swirl * pAmp;
          cPos.setXYZ(i, dx * r, dy * r, dz * r);
        }
        cPos.needsUpdate = true;

        sSparkMat.color.set(micMuted ? "#fda4af" : "#e879f9");
        sSparkMat.opacity = Math.min(0.75, 0.48 + voicePulse * 0.24);
        seriousSparks.rotation.y -= dt * (0.18 + voicePulse * 0.26);
        seriousSparks.rotation.x += dt * 0.08;
      }
    },
    dispose: () => {
      disposables.forEach((d) => {
        try {
          d.dispose();
        } catch {
          // ignore
        }
      });
    },
  };
}
