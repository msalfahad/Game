import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

// Cinematic post-processing stack (AAA look pass). Sits between the raw render
// and the screen: ambient occlusion for grounded contact shadows, bloom for
// glowing lava/ice/neon, then a final grade (tone curve, per-family color
// tint, vignette, subtle film grain). Quality-tiered so mobile can drop the
// expensive passes. Gameplay is untouched — this is purely presentation.

// Final grade shader: contrast + saturation + color tint + vignette.
// It runs on linear HDR colour BEFORE tone mapping, so:
//  - contrast pivots on linear mid-grey (0.18). Pivoting on 0.5 crushed
//    everything darker than a bright pastel, i.e. every hero.
//  - film grain is gone. +-0.02 linear is +-14% on screen near black: it read
//    as dirt in the dark third of every arena and costs bits in video/streams.
//    uGrain stays declared so the quality-tier code that writes it keeps working.
//  - the vignette is light (8% at the edge centres, uVignette in the corners):
//    the old one took 25% / 60% exactly where the thumbs and buttons are.
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uTime: { value: 0 },
    uContrast: { value: 1.0 },
    uSaturation: { value: 1.32 },
    uTint: { value: new THREE.Color(1, 1, 1) },
    uTintAmt: { value: 0.0 },
    uVignette: { value: 0.22 },
    uGrain: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uContrast, uSaturation, uTintAmt, uVignette;
    uniform vec3 uTint;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      // Contrast around linear mid-grey.
      c = (c - 0.18) * uContrast + 0.18;
      // Saturation.
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, uSaturation);
      // Family color tint (multiply toward tint in shadows/mids).
      c = mix(c, c * uTint, uTintAmt);
      // Vignette.
      vec2 d = vUv - 0.5;
      c *= 1.0 - uVignette * smoothstep(0.3, 0.9, dot(d, d) * 2.2);
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }
  `,
};

export type PostTier = 'off' | 'low' | 'medium' | 'high' | 'ultra';

// Per-family cinematic grade — a warm/cool tint, bloom strength and exposure
// that give each world its own mood. Keyed by family id (maps.ts).
// Bloom is deliberately LOW and only catches real glow (lava, neon, effects):
// on a real phone the old strengths (0.45-0.85 at threshold 0.82) bloomed every
// bright floor and sky into a milky haze that washed out the heroes.
export const FAMILY_GRADE: Record<string, { tint: number; tintAmt: number; bloom: number; exposure: number }> = {
  frost: { tint: 0xbfe0ff, tintAmt: 0.18, bloom: 0.18, exposure: 1.08 },
  inferno: { tint: 0xffb070, tintAmt: 0.24, bloom: 0.4, exposure: 1.12 },
  dune: { tint: 0xffe0a0, tintAmt: 0.2, bloom: 0.15, exposure: 1.14 },
  wildwood: { tint: 0xcfeeb0, tintAmt: 0.16, bloom: 0.16, exposure: 1.06 },
  sky: { tint: 0xe0f0ff, tintAmt: 0.14, bloom: 0.16, exposure: 1.12 },
  mech: { tint: 0x9fd6ff, tintAmt: 0.2, bloom: 0.34, exposure: 1.0 },
  pirate: { tint: 0xbfe4ff, tintAmt: 0.16, bloom: 0.18, exposure: 1.08 },
  classic: { tint: 0xc8b0ff, tintAmt: 0.22, bloom: 0.38, exposure: 1.04 },
  lab: { tint: 0xc8d0ff, tintAmt: 0.1, bloom: 0.2, exposure: 1.0 },
};

/** What each quality tier costs in the post chain (resolution is the engine's job). */
const TIER_POST: Record<PostTier, { bloom: boolean; bloomScale: number; grain: number }> = {
  off: { bloom: false, bloomScale: 1, grain: 0 },
  // Low: no bloom at all — the bloom mip chain is ~11 extra full-screen passes,
  // by far the most expensive part of the stack on a phone GPU. The grade
  // (tint / contrast / vignette) stays, so the world keeps its mood.
  low: { bloom: false, bloomScale: 1, grain: 0 },
  // Medium: bloom from a half-size source (a quarter of the pixels).
  medium: { bloom: true, bloomScale: 0.5, grain: 0.035 },
  high: { bloom: true, bloomScale: 1, grain: 0.035 },
  ultra: { bloom: true, bloomScale: 1, grain: 0.05 },
};

export class PostFX {
  private composer: EffectComposer;
  private renderPass: RenderPass;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;
  private output: OutputPass;
  private tier: PostTier = 'high';
  private bufSize = new THREE.Vector2();
  enabled = true;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private camera: THREE.Camera,
  ) {
    // The composer follows the renderer's pixel ratio (it used to be pinned
    // at min(dpr, 2), so "Low" still shaded 4x the pixels of the canvas).
    this.composer = new EffectComposer(renderer);

    this.renderPass = new RenderPass(scene, camera);
    this.composer.addPass(this.renderPass);

    // (Ambient occlusion was tried here and removed: GTAOPass drew a hard black
    // rectangle on the arena floor on some GPUs, and even disabled it kept its
    // render targets allocated. Heroes are grounded by the sun shadow instead.)

    // Bloom — lava glow, ice sparkle, neon, ability FX.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.2, 0.6, 1.3);
    this.composer.addPass(this.bloom);

    // Final grade.
    this.grade = new ShaderPass(GradeShader as any);
    this.composer.addPass(this.grade);

    // Tone mapping / sRGB output.
    this.output = new OutputPass();
    this.composer.addPass(this.output);

    // ACES cinematic tone mapping on the renderer.
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;

    this.setTier('high');
  }

  /** Per-family grade: color tint + bloom strength, called on match start. */
  setGrade(opts: { tint?: number; tintAmt?: number; bloom?: number; exposure?: number }) {
    const u = this.grade.uniforms;
    if (opts.tint !== undefined) (u.uTint.value as THREE.Color).setHex(opts.tint);
    if (opts.tintAmt !== undefined) u.uTintAmt.value = opts.tintAmt;
    if (opts.bloom !== undefined) this.bloom.strength = opts.bloom;
    if (opts.exposure !== undefined) this.renderer.toneMappingExposure = opts.exposure;
  }

  setCamera(camera: THREE.Camera) {
    this.renderPass.camera = camera;
  }

  setTier(tier: PostTier) {
    this.tier = tier;
    const t = TIER_POST[tier];
    this.enabled = tier !== 'off';
    this.bloom.enabled = t.bloom;
    this.grade.uniforms.uGrain.value = t.grain;
    this.setSize();
  }

  /** Match the render targets to the renderer's drawing buffer (CSS size x pixel ratio, whole pixels). */
  setSize() {
    const buf = this.renderer.getDrawingBufferSize(this.bufSize);
    const c = this.composer as unknown as { _pixelRatio: number; _width: number; _height: number };
    if (c._pixelRatio !== 1 || c._width !== buf.x || c._height !== buf.y) {
      c._pixelRatio = 1; // sizes below are already in device pixels
      this.composer.setSize(buf.x, buf.y);
    }
    // Bloom works from CSS-pixel size (it is a blur — device pixels add cost,
    // not quality), scaled down further on Medium.
    const k = TIER_POST[this.tier].bloomScale;
    this.bloom.setSize(Math.max(2, Math.round(innerWidth * k)), Math.max(2, Math.round(innerHeight * k)));
  }

  /** Size of the scene render target in device pixels (diagnostics / tests). */
  get targetSize(): [number, number] {
    const rt = this.composer.renderTarget1;
    return [rt.width, rt.height];
  }

  render(dt: number) {
    this.grade.uniforms.uTime.value += dt;
    if (this.enabled) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }
}
