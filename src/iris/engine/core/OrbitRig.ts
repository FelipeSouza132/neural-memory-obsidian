import * as THREE from 'three';
import { clamp, damp } from '../math/ease';

/** Câmera orbital com inércia, pinça, roda do mouse e voo suave até um alvo. Sem dependências externas. */
export class OrbitRig {
  readonly target = new THREE.Vector3();
  readonly goalTarget = new THREE.Vector3();
  theta = 0.7;
  phi = 1.3;
  goalDist = 15;
  dist = 15;
  minDist = 3;
  maxDist = 42;
  autoRotate = 0.07;
  private vTheta = 0;
  private vPhi = 0;
  private dragging = false;
  private idle = 0;
  private offset = new THREE.Vector3();

  beginDrag() {
    this.dragging = true;
    this.idle = 0;
    this.vTheta = 0;
    this.vPhi = 0;
  }
  endDrag() {
    this.dragging = false;
  }
  drag(dx: number, dy: number) {
    const k = 0.0052;
    this.theta -= dx * k;
    this.phi = clamp(this.phi - dy * k, 0.12, Math.PI - 0.12);
    this.vTheta = -dx * k * 55;
    this.vPhi = -dy * k * 55;
    this.idle = 0;
  }
  zoomBy(ratio: number) {
    this.goalDist = clamp(this.goalDist / ratio, this.minDist, this.maxDist);
    this.idle = 0;
  }
  wheel(delta: number) {
    this.goalDist = clamp(this.goalDist * Math.exp(delta * 0.0011), this.minDist, this.maxDist);
    this.idle = 0;
  }
  flyTo(target: THREE.Vector3, dist: number) {
    this.goalTarget.copy(target);
    this.goalDist = clamp(dist, this.minDist, this.maxDist);
    this.idle = 0;
  }

  update(dt: number, camera: THREE.PerspectiveCamera, distMul: number, autoSpeed: number) {
    if (!this.dragging) {
      this.theta += this.vTheta * dt;
      this.phi = clamp(this.phi + this.vPhi * dt, 0.12, Math.PI - 0.12);
      const decay = Math.exp(-2.6 * dt);
      this.vTheta *= decay;
      this.vPhi *= decay;
      this.idle += dt;
      if (this.idle > 2.5) this.theta += this.autoRotate * autoSpeed * dt * Math.min(1, (this.idle - 2.5) / 2);
    }
    this.target.x = damp(this.target.x, this.goalTarget.x, 4, dt);
    this.target.y = damp(this.target.y, this.goalTarget.y, 4, dt);
    this.target.z = damp(this.target.z, this.goalTarget.z, 4, dt);
    this.dist = damp(this.dist, this.goalDist, 5, dt);
    const d = this.dist * distMul;
    const sp = Math.sin(this.phi);
    this.offset.set(d * sp * Math.sin(this.theta), d * Math.cos(this.phi), d * sp * Math.cos(this.theta));
    camera.position.copy(this.target).add(this.offset);
    camera.lookAt(this.target);
  }
}
