import * as THREE from 'three';

// 周身幻化共用 40 个光点：沿身体外缘螺旋上升，再随高度收拢。
const COUNT = 40;
const seeds = new Float32Array(COUNT * 3);
for (let i = 0; i < COUNT; i++) {
  seeds[i * 3] = (i + 0.5) / COUNT;
  seeds[i * 3 + 1] = (i * 0.618034) % 1;
  seeds[i * 3 + 2] = ((i * 0.754877) % 1);
}
const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(seeds, 3));
const viewport = new THREE.Vector2();
const vertexShader = `
  uniform float age, reduced, halfHeight;
  varying float spark;
  void main() {
    float phase = position.x;
    float band = position.y;
    float seed = position.z;
    float t = fract(phase + age * (0.07 + band * 0.035));
    float angle = 6.28318 * (t * (1.15 + band * 0.3) + seed + age * 0.12);
    float rise = t * (1.55 + band * 0.55);
    float radius = (0.34 + band * 0.24) * (0.9 + 0.1 * sin(6.28318 * (t + seed))) * (1.0 - 0.28 * t);
    vec3 local = vec3(cos(angle) * radius, rise, sin(angle) * radius);
    vec4 mv = modelViewMatrix * vec4(local, 1.);
    gl_Position = projectionMatrix * mv;
    float envelope = sin(t * 3.14159);
    spark = envelope * (0.48 + 0.52 * sin(6.28318 * (age * 0.75 + seed)));
    float size = (reduced > 0.5 ? 0.07 : 0.11) + band * 0.04;
    gl_PointSize = clamp(size * halfHeight * projectionMatrix[1][1] / max(0.1, -mv.z), 2.0, 22.0);
  }`;
const fragmentShader = `
  uniform vec3 tint, core;
  varying float spark;
  void main() {
    vec2 p = abs(gl_PointCoord * 2.0 - 1.0);
    float halo = max(0., 1. - dot(p, p));
    float star = pow(max(0., 1. - min(p.x, p.y) * 7.), 2.) * halo;
    float center = pow(halo, 6.);
    gl_FragColor = vec4(mix(tint, core, center), (center + 0.4 * star + 0.16 * halo) * spark);
    #include <colorspace_fragment>
  }`;

/** 周身光影：只挂在角色根节点，不创建灯光、几何体或贴图。 */
export class BodyCosmeticEffect {
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

  constructor(object: THREE.Object3D, color: number, core: number) {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        age: { value: 0.37 }, reduced: { value: 0 }, halfHeight: { value: 400 },
        tint: { value: new THREE.Color(color) }, core: { value: new THREE.Color(core) },
      },
      vertexShader, fragmentShader, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.name = 'CosmeticAura';
    this.points.frustumCulled = false;
    this.points.onBeforeRender = renderer => {
      material.uniforms.halfHeight.value = renderer.getDrawingBufferSize(viewport).y * 0.5;
    };
    object.add(this.points);
  }

  setColors(color: number, core: number): void {
    const uniforms = this.points.material.uniforms;
    uniforms.tint.value.setHex(color);
    uniforms.core.value.setHex(core);
  }

  setReduced(reduced: boolean): void {
    this.points.material.uniforms.reduced.value = +(reduced || this.still);
    this.points.visible = !reduced && !this.still;
  }

  update(dt: number): void {
    const uniforms = this.points.material.uniforms;
    if (!this.still) uniforms.age.value = (uniforms.age.value + dt) % 100;
  }

  dispose(): void {
    this.points.removeFromParent();
    this.points.material.dispose();
  }
}