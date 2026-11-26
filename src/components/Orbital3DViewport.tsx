import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import {
  ChevronDown,
  ChevronUp,
  Crosshair,
  Globe,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import type {
  ConjunctionEncounterData,
  PropagatedPoint,
} from "../types/orbitguard";
import {
  createEarthTexture,
  createPrimarySpacecraftGroup,
  createSecondarySpacecraftGroup,
  createStarfield,
  EARTH_RADIUS_UNITS,
  ECI_UNIT_SCALE,
} from "../three/proceduralAssets";

interface Orbital3DViewportProps {
  primaryName: string;
  primaryNoradId: string;
  primaryTrack: PropagatedPoint[];
  encounter: ConjunctionEncounterData | null;
  encounterLoading?: boolean;
}

type ViewFrameMode = "eci" | "ric";
type CameraPreset = "overview" | "tca" | "primary";

// Pre-allocated math helpers outside render loop (zero per-frame GC)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vMid = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _targetGoal = new THREE.Vector3();
const _camGoal = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();

/** Convert ECI (km, Z-north) to Three.js world coordinates (Y-north, scaled) */
function eciKmToThreeVec(
  eci: { x: number; y: number; z: number },
  out: THREE.Vector3
): THREE.Vector3 {
  // ECI (X, Y, Z_north) -> Three.js (X, Z_north, -Y) to preserve right-handedness with +Y North Pole
  return out.set(
    eci.x * ECI_UNIT_SCALE,
    eci.z * ECI_UNIT_SCALE,
    -eci.y * ECI_UNIT_SCALE
  );
}

/** Convert RIC (km) to Three.js local coordinates around Origin */
function ricKmToThreeVec(
  ric: { r: number; i: number; c: number },
  ricScale: number,
  out: THREE.Vector3
): THREE.Vector3 {
  // In-Track along +X, Radial along +Y, Cross-Track along +Z
  return out.set(ric.i * ricScale, ric.r * ricScale, ric.c * ricScale);
}

export const Orbital3DViewport: React.FC<Orbital3DViewportProps> = ({
  primaryName,
  primaryNoradId,
  primaryTrack,
  encounter,
  encounterLoading = false,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);

  const [frameMode, setFrameMode] = useState<ViewFrameMode>("eci");
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>("tca");
  const [isPlaying, setIsPlaying] = useState(true);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 10 | 60>(10);
  const [frameProgress, setFrameProgress] = useState(0.5); // 0..1 across encounter frames
  const [showEarth, setShowEarth] = useState(true);
  const [showOrbits, setShowOrbits] = useState(true);
  const [showTcaHighlight, setShowTcaHighlight] = useState(true);
  const [controlsCollapsed, setControlsCollapsed] = useState(false);
  const [webglError, setWebglError] = useState<string | null>(null);

  // Synced refs for the animation loop (prevents tearing down WebGL on React UI state updates)
  const stateRef = useRef({
    frameMode,
    cameraPreset,
    isPlaying,
    playbackSpeed,
    frameProgress,
    showEarth,
    showOrbits,
    showTcaHighlight,
    primaryTrack,
    encounter,
    transitionActive: false,
  });

  stateRef.current.frameMode = frameMode;
  stateRef.current.isPlaying = isPlaying;
  stateRef.current.playbackSpeed = playbackSpeed;
  stateRef.current.showEarth = showEarth;
  stateRef.current.showOrbits = showOrbits;
  stateRef.current.showTcaHighlight = showTcaHighlight;
  stateRef.current.primaryTrack = primaryTrack;
  stateRef.current.encounter = encounter;

  // Dynamic geometry rebuild hook ref
  const rebuildSceneDataRef = useRef<(() => void) | null>(null);
  const triggerCameraGoalRef = useRef<((preset: CameraPreset) => void) | null>(null);

  // Snap to TCA whenever a new encounter loads
  useEffect(() => {
    if (encounter && encounter.frames.length > 1) {
      const tcaRatio = encounter.tca_frame_index / (encounter.frames.length - 1);
      stateRef.current.frameProgress = tcaRatio;
      setFrameProgress(tcaRatio);
      stateRef.current.cameraPreset = frameMode === "ric" ? "tca" : "tca";
      setCameraPreset("tca");
    }
    rebuildSceneDataRef.current?.();
    if (encounter) {
      triggerCameraGoalRef.current?.("tca");
    }
  }, [encounter, primaryTrack]);

  // Rebuild trajectories when switching ECI <-> RIC mode
  useEffect(() => {
    rebuildSceneDataRef.current?.();
    triggerCameraGoalRef.current?.(cameraPreset);
  }, [frameMode]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    // 1. Software WebGL detection (per threejs/SKILL.md)
    const isSoftwareGl = (() => {
      const probe = document.createElement("canvas").getContext("webgl2");
      if (!probe) return true;
      const ext = probe.getExtension("WEBGL_debug_renderer_info");
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension("WEBGL_lose_context")?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: "high-performance",
      });
    } catch (err) {
      setWebglError(
        err instanceof Error
          ? err.message
          : "WebGL 3D context unavailable in this browser."
      );
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2)
    );
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setWebglError("WebGL context lost. Waiting for GPU restoration...");
    };
    const handleContextRestored = () => {
      setWebglError(null);
    };
    renderer.domElement.addEventListener("webglcontextlost", handleContextLost);
    renderer.domElement.addEventListener(
      "webglcontextrestored",
      handleContextRestored
    );

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x05080f);
    scene.fog = new THREE.FogExp2(0x05080f, 0.0045);

    const camera = new THREE.PerspectiveCamera(
      45,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.05,
      300
    );
    camera.position.set(13, 8, 14);

    // Environment reflection map (RoomEnvironment)
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envRT = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    pmremGenerator.dispose();

    // Warm sun key light + cool Hemisphere fill + subtle cyan rim light
    const hemiLight = new THREE.HemisphereLight(0x7dd3fc, 0x0f172a, 0.7);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff5e4, 2.2);
    sunLight.position.set(22, 12, 18);
    scene.add(sunLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.65);
    rimLight.position.set(-18, -8, -14);
    scene.add(rimLight);

    // Controls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 0.6;
    controls.maxDistance = 60;
    controls.addEventListener("start", () => {
      // Cancel scripted camera interpolation immediately on user interaction
      stateRef.current.transitionActive = false;
    });

    // Procedural Starfield
    const starfield = createStarfield(800, 75);
    scene.add(starfield.points);

    // Earth Group (visible in ECI mode)
    const earthGroup = new THREE.Group();
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const earthTex = createEarthTexture(maxAniso);
    const earthGeo = new THREE.SphereGeometry(EARTH_RADIUS_UNITS, 64, 48);
    const earthMat = new THREE.MeshStandardMaterial({
      map: earthTex,
      roughness: 0.72,
      metalness: 0.12,
    });
    const earthMesh = new THREE.Mesh(earthGeo, earthMat);
    earthGroup.add(earthMesh);

    // Thin atmospheric limb shell
    const atmosGeo = new THREE.SphereGeometry(EARTH_RADIUS_UNITS * 1.022, 48, 36);
    const atmosMat = new THREE.MeshBasicMaterial({
      color: 0x06b6d4,
      transparent: true,
      opacity: 0.11,
      side: THREE.BackSide,
      depthWrite: false,
    });
    const atmosMesh = new THREE.Mesh(atmosGeo, atmosMat);
    earthGroup.add(atmosMesh);
    scene.add(earthGroup);

    // RIC Reference Group (axes + range rings visible in RIC Relative mode)
    const ricGroup = new THREE.Group();
    ricGroup.visible = false;
    const ricRingGeo1 = new THREE.RingGeometry(1.98, 2.02, 64);
    const ricRingGeo2 = new THREE.RingGeometry(3.98, 4.02, 64);
    const ricRingMat = new THREE.MeshBasicMaterial({
      color: 0x1e293b,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.75,
    });
    const ricRing1 = new THREE.Mesh(ricRingGeo1, ricRingMat);
    ricRing1.rotation.x = Math.PI / 2;
    const ricRing2 = new THREE.Mesh(ricRingGeo2, ricRingMat);
    ricRing2.rotation.x = Math.PI / 2;
    const ricAxes = new THREE.AxesHelper(4.5);
    ricGroup.add(ricRing1, ricRing2, ricAxes);
    scene.add(ricGroup);

    // Composite Procedural Spacecraft Models
    const primaryAsset = createPrimarySpacecraftGroup(maxAniso);
    const secondaryAsset = createSecondarySpacecraftGroup(maxAniso);
    scene.add(primaryAsset.group);
    scene.add(secondaryAsset.group);

    // Dynamic Orbit Curves & TCA Highlight Group
    const orbitLinesGroup = new THREE.Group();
    scene.add(orbitLinesGroup);

    const tcaGroup = new THREE.Group();
    scene.add(tcaGroup);

    const tcaChordMat = new THREE.LineBasicMaterial({
      color: 0xf43f5e,
      transparent: true,
      opacity: 0.95,
    });
    const tcaSphereGeo = new THREE.SphereGeometry(0.14, 18, 18);
    const tcaPrimaryMat = new THREE.MeshStandardMaterial({
      color: 0x06b6d4,
      emissive: 0x06b6d4,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    });
    const tcaSecondaryMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xf59e0b,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    });
    const tcaReticleGeo = new THREE.TorusGeometry(0.45, 0.024, 12, 48);
    const tcaReticleOuterGeo = new THREE.TorusGeometry(0.75, 0.015, 10, 48);
    const tcaReticleMat = new THREE.MeshBasicMaterial({
      color: 0xf43f5e,
      transparent: true,
      opacity: 0.9,
    });
    const tcaBubbleGeo = new THREE.SphereGeometry(1, 32, 24);
    const tcaBubbleMat = new THREE.MeshBasicMaterial({
      color: 0xf43f5e,
      transparent: true,
      opacity: 0.09,
      wireframe: true,
      depthWrite: false,
    });

    const tcaPrimaryMarker = new THREE.Mesh(tcaSphereGeo, tcaPrimaryMat);
    const tcaSecondaryMarker = new THREE.Mesh(tcaSphereGeo, tcaSecondaryMat);
    const tcaReticle1 = new THREE.Mesh(tcaReticleGeo, tcaReticleMat);
    const tcaReticle2 = new THREE.Mesh(tcaReticleOuterGeo, tcaReticleMat);
    const tcaBubble = new THREE.Mesh(tcaBubbleGeo, tcaBubbleMat);
    const tcaChordGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const tcaChordLine = new THREE.Line(tcaChordGeo, tcaChordMat);
    tcaGroup.add(
      tcaPrimaryMarker,
      tcaSecondaryMarker,
      tcaReticle1,
      tcaReticle2,
      tcaBubble,
      tcaChordLine
    );

    const primaryLineMat = new THREE.LineBasicMaterial({
      color: 0x06b6d4,
      transparent: true,
      opacity: 0.9,
    });
    const secondaryLineMat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.85,
    });

    let currentPrimaryLine: THREE.Line | null = null;
    let currentSecondaryLine: THREE.Line | null = null;
    let ricScaleKm = 0.04;

    const rebuildTrajectories = () => {
      if (currentPrimaryLine) {
        orbitLinesGroup.remove(currentPrimaryLine);
        currentPrimaryLine.geometry.dispose();
        currentPrimaryLine = null;
      }
      if (currentSecondaryLine) {
        orbitLinesGroup.remove(currentSecondaryLine);
        currentSecondaryLine.geometry.dispose();
        currentSecondaryLine = null;
      }

      const { encounter: enc, primaryTrack: pTrack, frameMode: mode } =
        stateRef.current;

      if (mode === "ric" && enc && enc.frames.length > 1) {
        // Compute RIC scale so the ±15m encounter span fits nicely in ~6 scene units
        const maxRicMag = Math.max(
          ...enc.frames.map((f) =>
            Math.max(
              Math.abs(f.ric_offset_km.r),
              Math.abs(f.ric_offset_km.i),
              Math.abs(f.ric_offset_km.c)
            )
          ),
          10
        );
        // Emphasize near-TCA window (within ~150 km) by clamping scale reasonably
        const effectiveMax = Math.min(maxRicMag, Math.max(enc.miss_distance_km * 4, 120));
        ricScaleKm = 5.0 / Math.max(effectiveMax, 1);

        const secPts = enc.frames.map((f) =>
          ricKmToThreeVec(f.ric_offset_km, ricScaleKm, new THREE.Vector3())
        );
        const secGeo = new THREE.BufferGeometry().setFromPoints(secPts);
        currentSecondaryLine = new THREE.Line(secGeo, secondaryLineMat);
        orbitLinesGroup.add(currentSecondaryLine);

        // Primary In-Track reference axis line
        const pRefGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-4.5, 0, 0),
          new THREE.Vector3(4.5, 0, 0),
        ]);
        currentPrimaryLine = new THREE.Line(pRefGeo, primaryLineMat);
        orbitLinesGroup.add(currentPrimaryLine);

        // Update TCA highlight in RIC frame
        const tcaF = enc.frames[enc.tca_frame_index];
        _vA.set(0, 0, 0);
        ricKmToThreeVec(tcaF.ric_offset_km, ricScaleKm, _vB);
        tcaPrimaryMarker.position.copy(_vA);
        tcaSecondaryMarker.position.copy(_vB);
        tcaChordGeo.setFromPoints([_vA.clone(), _vB.clone()]);
        _vMid.copy(_vA).add(_vB).multiplyScalar(0.5);
        tcaReticle1.position.copy(_vMid);
        tcaReticle2.position.copy(_vMid);

        // Orient reticle perpendicular to miss vector
        _vDir.copy(_vB).sub(_vA);
        if (_vDir.lengthSq() > 1e-6) {
          _vDir.normalize();
          _quat.setFromUnitVectors(new THREE.Vector3(0, 0, 1), _vDir);
          tcaReticle1.quaternion.copy(_quat);
          tcaReticle2.quaternion.copy(_quat);
        }

        const missUnits = Math.max(0.18, enc.miss_distance_km * ricScaleKm);
        tcaBubble.position.set(0, 0, 0);
        tcaBubble.scale.setScalar(missUnits);
        tcaBubble.visible = true;
        return;
      }

      // ECI Globe Mode
      tcaBubble.visible = false;
      if (enc && enc.frames.length > 1) {
        const pPts = enc.frames.map((f) =>
          eciKmToThreeVec(f.primary_eci_km, new THREE.Vector3())
        );
        const sPts = enc.frames.map((f) =>
          eciKmToThreeVec(f.secondary_eci_km, new THREE.Vector3())
        );
        currentPrimaryLine = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pPts),
          primaryLineMat
        );
        currentSecondaryLine = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(sPts),
          secondaryLineMat
        );
        orbitLinesGroup.add(currentPrimaryLine, currentSecondaryLine);

        const tcaF = enc.frames[enc.tca_frame_index];
        eciKmToThreeVec(tcaF.primary_eci_km, _vA);
        eciKmToThreeVec(tcaF.secondary_eci_km, _vB);
        tcaPrimaryMarker.position.copy(_vA);
        tcaSecondaryMarker.position.copy(_vB);
        tcaChordGeo.setFromPoints([_vA.clone(), _vB.clone()]);
        _vMid.copy(_vA).add(_vB).multiplyScalar(0.5);
        tcaReticle1.position.copy(_vMid);
        tcaReticle2.position.copy(_vMid);
        tcaReticle1.lookAt(0, 0, 0);
        tcaReticle2.lookAt(0, 0, 0);
      } else if (pTrack.length > 1) {
        const pPts = pTrack.map((pt) =>
          eciKmToThreeVec(pt.eci_km, new THREE.Vector3())
        );
        currentPrimaryLine = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pPts),
          primaryLineMat
        );
        orbitLinesGroup.add(currentPrimaryLine);
      }
    };

    const setCameraGoalForPreset = (preset: CameraPreset) => {
      stateRef.current.cameraPreset = preset;
      const enc = stateRef.current.encounter;
      const mode = stateRef.current.frameMode;

      if (mode === "ric" && enc) {
        const tcaF = enc.frames[enc.tca_frame_index];
        ricKmToThreeVec(tcaF.ric_offset_km, ricScaleKm, _vB);
        if (preset === "tca") {
          _targetGoal.copy(_vB).multiplyScalar(0.5);
          _camGoal.set(_targetGoal.x + 2.8, _targetGoal.y + 2.2, _targetGoal.z + 3.4);
        } else {
          _targetGoal.set(0, 0, 0);
          _camGoal.set(4.5, 3.6, 5.5);
        }
        stateRef.current.transitionActive = true;
        return;
      }

      if (preset === "tca" && enc) {
        const tcaF = enc.frames[enc.tca_frame_index];
        eciKmToThreeVec(tcaF.primary_eci_km, _vA);
        eciKmToThreeVec(tcaF.secondary_eci_km, _vB);
        _targetGoal.copy(_vA).add(_vB).multiplyScalar(0.5);
        _vDir.copy(_targetGoal).normalize();
        // Position camera radially outward and offset tangentially for dramatic 3D orbital depth
        _camGoal
          .copy(_targetGoal)
          .addScaledVector(_vDir, 5.2)
          .add(new THREE.Vector3(2.2, 1.8, 2.2));
        stateRef.current.transitionActive = true;
      } else if (preset === "primary") {
        _targetGoal.copy(primaryAsset.group.position);
        _vDir.copy(_targetGoal).normalize();
        _camGoal
          .copy(_targetGoal)
          .addScaledVector(_vDir, 4.2)
          .add(new THREE.Vector3(1.6, 1.4, 1.6));
        stateRef.current.transitionActive = true;
      } else {
        _targetGoal.set(0, 0, 0);
        _camGoal.set(13, 8, 14);
        stateRef.current.transitionActive = true;
      }
    };

    rebuildSceneDataRef.current = rebuildTrajectories;
    triggerCameraGoalRef.current = setCameraGoalForPreset;
    rebuildTrajectories();
    if (stateRef.current.encounter) {
      setCameraGoalForPreset("tca");
    }

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // ResizeObserver for clean container responsiveness
    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    // Animation loop (software-WebGL safe pacing)
    let frameId = 0;
    let disposed = false;
    let lastTimeMs = performance.now();
    let uiSyncAccum = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick(nowMs: number) {
      if (disposed) return;
      const dt = Math.min(0.1, (nowMs - lastTimeMs) / 1000);
      lastTimeMs = nowMs;

      const s = stateRef.current;
      earthGroup.visible = s.frameMode === "eci" && s.showEarth;
      ricGroup.visible = s.frameMode === "ric";
      orbitLinesGroup.visible = s.showOrbits;
      tcaGroup.visible = s.showTcaHighlight && Boolean(s.encounter);

      // Update spacecraft positions along SGP4 encounter frames
      if (s.encounter && s.encounter.frames.length > 1) {
        if (s.isPlaying) {
          // Total encounter span ~ 5400s (90m)
          const progressStep = (dt * s.playbackSpeed) / 360;
          let nextProg = s.frameProgress + progressStep;
          if (nextProg > 1) nextProg = 0;
          s.frameProgress = nextProg;
          uiSyncAccum += dt;
          if (uiSyncAccum >= 0.08) {
            uiSyncAccum = 0;
            setFrameProgress(nextProg);
          }
        }

        const fCount = s.encounter.frames.length;
        const fFloat = THREE.MathUtils.clamp(s.frameProgress, 0, 1) * (fCount - 1);
        const i0 = Math.floor(fFloat);
        const i1 = Math.min(fCount - 1, i0 + 1);
        const alpha = fFloat - i0;
        const f0 = s.encounter.frames[i0];
        const f1 = s.encounter.frames[i1];

        if (s.frameMode === "ric") {
          primaryAsset.group.position.set(0, 0, 0);
          primaryAsset.group.scale.setScalar(0.65);
          ricKmToThreeVec(f0.ric_offset_km, ricScaleKm, _vA);
          ricKmToThreeVec(f1.ric_offset_km, ricScaleKm, _vB);
          secondaryAsset.group.position.lerpVectors(_vA, _vB, alpha);
          secondaryAsset.group.scale.setScalar(0.65);

          // Orient secondary along relative velocity vector
          _vDir.copy(_vB).sub(_vA);
          if (_vDir.lengthSq() > 1e-8) {
            _vDir.normalize();
            _quat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), _vDir);
            secondaryAsset.group.quaternion.copy(_quat);
          }
          primaryAsset.group.rotation.set(0, 0, 0);
        } else {
          primaryAsset.group.scale.setScalar(0.58);
          secondaryAsset.group.scale.setScalar(0.58);

          eciKmToThreeVec(f0.primary_eci_km, _vA);
          eciKmToThreeVec(f1.primary_eci_km, _vB);
          primaryAsset.group.position.lerpVectors(_vA, _vB, alpha);
          _vDir.copy(_vB).sub(_vA);
          if (_vDir.lengthSq() > 1e-8) {
            _vDir.normalize();
            _quat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), _vDir);
            primaryAsset.group.quaternion.copy(_quat);
          }

          eciKmToThreeVec(f0.secondary_eci_km, _vA);
          eciKmToThreeVec(f1.secondary_eci_km, _vB);
          secondaryAsset.group.position.lerpVectors(_vA, _vB, alpha);
          _vDir.copy(_vB).sub(_vA);
          if (_vDir.lengthSq() > 1e-8) {
            _vDir.normalize();
            _quat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), _vDir);
            secondaryAsset.group.quaternion.copy(_quat);
          }
        }
      } else if (s.primaryTrack.length > 0) {
        eciKmToThreeVec(s.primaryTrack[0].eci_km, primaryAsset.group.position);
        primaryAsset.group.scale.setScalar(0.65);
        secondaryAsset.group.visible = false;
      }
      if (s.encounter) {
        secondaryAsset.group.visible = true;
      }

      // Subtle rotation on TCA reticle ring for visual emphasis
      tcaReticle1.rotation.z += dt * 0.9;
      tcaReticle2.rotation.z -= dt * 0.6;

      // Smooth exponential camera preset damping (stops on arrival or user drag)
      if (s.transitionActive) {
        const lambda = 6.0;
        controls.target.x = THREE.MathUtils.damp(controls.target.x, _targetGoal.x, lambda, dt);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, _targetGoal.y, lambda, dt);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, _targetGoal.z, lambda, dt);
        camera.position.x = THREE.MathUtils.damp(camera.position.x, _camGoal.x, lambda, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _camGoal.y, lambda, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _camGoal.z, lambda, dt);
        if (
          controls.target.distanceTo(_targetGoal) < 0.02 &&
          camera.position.distanceTo(_camGoal) < 0.03
        ) {
          s.transitionActive = false;
        }
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(() => tick(performance.now()));
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    frameId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener(
        "webglcontextlost",
        handleContextLost
      );
      renderer.domElement.removeEventListener(
        "webglcontextrestored",
        handleContextRestored
      );
      controls.dispose();
      starfield.dispose();
      earthGeo.dispose();
      earthMat.dispose();
      earthTex.dispose();
      atmosGeo.dispose();
      atmosMat.dispose();
      ricRingGeo1.dispose();
      ricRingGeo2.dispose();
      ricRingMat.dispose();
      primaryAsset.dispose();
      secondaryAsset.dispose();
      tcaSphereGeo.dispose();
      tcaPrimaryMat.dispose();
      tcaSecondaryMat.dispose();
      tcaReticleGeo.dispose();
      tcaReticleOuterGeo.dispose();
      tcaReticleMat.dispose();
      tcaBubbleGeo.dispose();
      tcaBubbleMat.dispose();
      tcaChordGeo.dispose();
      tcaChordMat.dispose();
      primaryLineMat.dispose();
      secondaryLineMat.dispose();
      if (currentPrimaryLine) currentPrimaryLine.geometry.dispose();
      if (currentSecondaryLine) currentSecondaryLine.geometry.dispose();
      envRT.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  // Derive live frame readout for HUD
  const currentFrame =
    encounter && encounter.frames.length > 0
      ? encounter.frames[
          Math.min(
            encounter.frames.length - 1,
            Math.max(
              0,
              Math.round(frameProgress * (encounter.frames.length - 1))
            )
          )
        ]
      : null;

  const tcaRatio =
    encounter && encounter.frames.length > 1
      ? encounter.tca_frame_index / (encounter.frames.length - 1)
      : 0.5;

  const formatOffset = (sec: number) => {
    const sign = sec >= 0 ? "+" : "-";
    const abs = Math.abs(Math.round(sec));
    const m = Math.floor(abs / 60);
    const s = abs % 60;
    return `TCA ${sign}${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  return (
    <div className="relative w-full h-[460px] bg-[#05080F] border border-slate-800 rounded-lg overflow-hidden select-none">
      {/* Dedicated WebGL Mount Container */}
      <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

      {webglError && (
        <div className="absolute inset-0 bg-[#07090E] flex items-center justify-center p-6 text-center text-sm text-rose-300">
          {webglError}
        </div>
      )}

      {/* Top-Left Telemetry Readout HUD (no backdrop-blur over WebGL) */}
      <div className="pointer-events-none absolute top-3 left-3 bg-[#0E131D]/92 border border-slate-800 rounded px-3.5 py-2.5 text-xs font-mono tabular-nums text-slate-300 space-y-1 max-w-[360px]">
        <div className="text-slate-400">
          3D {frameMode === "ric" ? "RIC RELATIVE ENCOUNTER" : "ECI J2000 ORBITAL"} · SGP4
        </div>
        {encounterLoading ? (
          <div className="text-cyan-400">Propagating SGP4 TCA encounter paths...</div>
        ) : currentFrame && encounter ? (
          <>
            <div className="text-slate-100 font-semibold">
              {formatOffset(currentFrame.offset_sec_from_tca)} · Sep{" "}
              <span
                className={
                  Math.abs(currentFrame.offset_sec_from_tca) <= 12
                    ? "text-rose-400"
                    : "text-cyan-400"
                }
              >
                {currentFrame.separation_km.toFixed(3)} km
              </span>
            </div>
            <div className="text-slate-400">
              Vrel {currentFrame.relative_velocity_km_s.toFixed(3)} km/s · Min TCA{" "}
              {encounter.miss_distance_km.toFixed(3)} km
            </div>
            {frameMode === "ric" ? (
              <div className="text-amber-300">
                RIC (km): R {currentFrame.ric_offset_km.r.toFixed(2)} · I{" "}
                {currentFrame.ric_offset_km.i.toFixed(2)} · C{" "}
                {currentFrame.ric_offset_km.c.toFixed(2)}
              </div>
            ) : (
              <div className="text-cyan-300">
                {primaryName} ({primaryNoradId}) LAT{" "}
                {currentFrame.primary_geodetic.lat_deg.toFixed(1)}° LON{" "}
                {currentFrame.primary_geodetic.lon_deg.toFixed(1)}° ALT{" "}
                {currentFrame.primary_geodetic.alt_km.toFixed(0)} km
              </div>
            )}
          </>
        ) : (
          <div className="text-slate-400">
            {primaryName} ({primaryNoradId}) · Drag to rotate, scroll to zoom
          </div>
        )}
      </div>

      {/* Collapsible Bottom Control Dock (Zero Center Occlusion) */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 w-[min(860px,95%)] flex flex-col items-center pointer-events-none">
        <button
          type="button"
          onClick={() => setControlsCollapsed((v) => !v)}
          className="pointer-events-auto mb-1.5 px-3 py-1 bg-[#0E131D]/95 border border-slate-800 rounded text-[11px] font-mono text-slate-300 hover:text-slate-100 flex items-center gap-1 whitespace-nowrap shrink-0"
        >
          {controlsCollapsed ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              Show 3D Controls
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              Hide 3D Controls
            </>
          )}
        </button>

        {!controlsCollapsed && (
          <div className="pointer-events-auto w-full bg-[#0E131D]/95 border border-slate-800 rounded-lg px-3.5 py-2.5 space-y-2">
            {/* Timeline Scrubber */}
            {encounter && encounter.frames.length > 1 && (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 shrink-0"
                  title={isPlaying ? "Pause playback" : "Play encounter"}
                >
                  {isPlaying ? (
                    <Pause className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                </button>

                <div className="relative flex-1 flex items-center">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.002}
                    value={frameProgress}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setIsPlaying(false);
                      stateRef.current.frameProgress = val;
                      setFrameProgress(val);
                    }}
                    className="w-full accent-cyan-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
                  />
                  {/* Exact TCA tick marker */}
                  <div
                    style={{ left: `${tcaRatio * 100}%` }}
                    className="pointer-events-none absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-1.5 h-3.5 bg-rose-500 rounded-sm"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    stateRef.current.frameProgress = tcaRatio;
                    setFrameProgress(tcaRatio);
                    triggerCameraGoalRef.current?.("tca");
                  }}
                  className="px-2.5 py-1 text-[11px] font-mono bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 rounded whitespace-nowrap shrink-0"
                >
                  Jump to TCA
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setPlaybackSpeed((sp) => (sp === 1 ? 10 : sp === 10 ? 60 : 1))
                  }
                  className="px-2 py-1 text-[11px] font-mono bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded whitespace-nowrap shrink-0"
                >
                  {playbackSpeed}x
                </button>
              </div>
            )}

            {/* Mode, Camera Presets & Layers */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
              <div className="flex items-center gap-1 bg-[#07090E] p-0.5 rounded border border-slate-800">
                <button
                  type="button"
                  onClick={() => setFrameMode("eci")}
                  className={`px-2.5 py-1 rounded flex items-center gap-1 whitespace-nowrap shrink-0 ${
                    frameMode === "eci"
                      ? "bg-slate-800 text-cyan-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Globe className="w-3 h-3" />
                  ECI Globe
                </button>
                <button
                  type="button"
                  disabled={!encounter}
                  onClick={() => setFrameMode("ric")}
                  className={`px-2.5 py-1 rounded flex items-center gap-1 disabled:opacity-40 whitespace-nowrap shrink-0 ${
                    frameMode === "ric"
                      ? "bg-slate-800 text-amber-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Crosshair className="w-3 h-3" />
                  RIC Relative
                </button>
              </div>

              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "overview", label: "Overview" },
                    { id: "tca", label: "Focus TCA" },
                    { id: "primary", label: "Track Primary" },
                  ] as const
                ).map((cam) => (
                  <button
                    key={cam.id}
                    type="button"
                    onClick={() => {
                      setCameraPreset(cam.id);
                      triggerCameraGoalRef.current?.(cam.id);
                    }}
                    className={`px-2 py-1 rounded border whitespace-nowrap shrink-0 ${
                      cameraPreset === cam.id
                        ? "bg-slate-800 text-slate-100 border-slate-700"
                        : "bg-[#07090E] text-slate-400 border-slate-800 hover:text-slate-200"
                    }`}
                  >
                    {cam.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1">
                {frameMode === "eci" && (
                  <button
                    type="button"
                    onClick={() => setShowEarth((v) => !v)}
                    className={`px-2 py-1 rounded border whitespace-nowrap shrink-0 ${
                      showEarth
                        ? "bg-slate-800 text-slate-200 border-slate-700"
                        : "bg-[#07090E] text-slate-500 border-slate-800"
                    }`}
                  >
                    Earth
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowOrbits((v) => !v)}
                  className={`px-2 py-1 rounded border whitespace-nowrap shrink-0 ${
                    showOrbits
                      ? "bg-slate-800 text-cyan-300 border-slate-700"
                      : "bg-[#07090E] text-slate-500 border-slate-800"
                  }`}
                >
                  Paths
                </button>
                <button
                  type="button"
                  onClick={() => setShowTcaHighlight((v) => !v)}
                  className={`px-2 py-1 rounded border whitespace-nowrap shrink-0 ${
                    showTcaHighlight
                      ? "bg-slate-800 text-rose-300 border-slate-700"
                      : "bg-[#07090E] text-slate-500 border-slate-800"
                  }`}
                >
                  TCA Highlight
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCameraPreset("overview");
                    triggerCameraGoalRef.current?.("overview");
                  }}
                  title="Reset camera"
                  className="p-1 rounded border bg-[#07090E] text-slate-400 border-slate-800 hover:text-slate-100"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
