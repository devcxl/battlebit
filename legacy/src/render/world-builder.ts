/**
 * 程序化地图构建（技术方案 §4.1）。
 * 从 config/world.ts 的布局数据生成可见网格。
 * 渲染几何与碰撞数据同源，杜绝"看得见撞不到"。
 */

import {
  BoxGeometry,
  BufferGeometry,
  CircleGeometry,
  EdgesGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Group,
  LineBasicMaterial,
  LineSegments,
  TorusGeometry,
} from 'three';
import { WORLD_LAYOUT, type StaticBox } from '../config/world';

interface Fragment {
  mesh: Mesh;
  velocity: { x: number; y: number; z: number };
  remaining: number;
  total: number;
}

export class WorldBuilder {
  readonly group = new Group();

  private meshMap = new Map<string, Mesh>();
  private readonly groundMaterial = new MeshStandardMaterial({
    color: 0x566344,
    roughness: 1,
    flatShading: true,
  });
  private readonly roadMaterial = new MeshStandardMaterial({ color: 0x353a32, roughness: 0.96, flatShading: true });
  private readonly concreteMaterial = new MeshStandardMaterial({ color: 0x6c7371, roughness: 0.95, flatShading: true });
  private readonly militaryMaterial = new MeshStandardMaterial({ color: 0x4d5d4b, roughness: 0.88, flatShading: true });
  private readonly woodMaterial = new MeshStandardMaterial({ color: 0x765638, roughness: 0.98, flatShading: true });
  private readonly edgeMaterial = new LineBasicMaterial({ color: 0x202721, transparent: true, opacity: 0.38 });
  private readonly controlPointMaterial = new MeshBasicMaterial({ color: 0xd8a547, transparent: true, opacity: 0.75 });
  private readonly decorationMeshes: Mesh[] = [];
  private readonly extraGeometries: BufferGeometry[] = [];
  private readonly fragments: Fragment[] = [];

  build(): void {
    const layout = WORLD_LAYOUT;

    // 地面
    const groundGeo = new BoxGeometry(layout.size, 0.5, layout.size);
    const ground = new Mesh(groundGeo, this.groundMaterial);
    ground.position.set(0, -0.25, 0);
    ground.receiveShadow = true;
    this.group.add(ground);

    // 静态盒体
    for (const box of layout.boxes) {
      this.addBox(box);
    }

    this.addRoad(layout.controlPoints[0], layout.controlPoints[1]);
    this.addRoad(layout.controlPoints[0], layout.controlPoints[2]);
    for (const point of layout.controlPoints) this.addControlPointMarker(point.x, point.z);
  }

  private addBox(box: StaticBox): void {
    const w = box.aabb.max.x - box.aabb.min.x;
    const h = box.aabb.max.y - box.aabb.min.y;
    const d = box.aabb.max.z - box.aabb.min.z;
    const cx = (box.aabb.min.x + box.aabb.max.x) / 2;
    const cy = (box.aabb.min.y + box.aabb.max.y) / 2;
    const cz = (box.aabb.min.z + box.aabb.max.z) / 2;

    const geo = new BoxGeometry(w, h, d);
    const mesh = new Mesh(geo, this.getMaterial(box));
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { boxId: box.id, destructible: box.destructible };

    this.meshMap.set(box.id, mesh);
    this.group.add(mesh);

    const edgesGeometry = new EdgesGeometry(geo, 25);
    const edges = new LineSegments(edgesGeometry, this.edgeMaterial);
    edges.position.copy(mesh.position);
    edges.userData.boxId = box.id;
    this.extraGeometries.push(edgesGeometry);
    this.group.add(edges);
  }

  private getMaterial(box: StaticBox): MeshStandardMaterial {
    if (box.destructible) return this.woodMaterial;
    if (box.id.includes('building') || box.id.includes('platform')) return this.militaryMaterial;
    return this.concreteMaterial;
  }

  /** 据点间的低矮道路为地表装饰，不参与阻挡。 */
  private addRoad(from: { x: number; z: number }, to: { x: number; z: number }): void {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const length = Math.hypot(dx, dz);
    const road = new Mesh(new BoxGeometry(7, 0.025, length), this.roadMaterial);
    road.position.set((from.x + to.x) / 2, 0.015, (from.z + to.z) / 2);
    road.rotation.y = Math.atan2(dx, dz);
    road.receiveShadow = true;
    this.decorationMeshes.push(road);
    this.group.add(road);
  }

  /** 据点地标保持贴地，不制造无碰撞的高大阻挡物。 */
  private addControlPointMarker(x: number, z: number): void {
    const ring = new Mesh(new TorusGeometry(7.2, 0.12, 4, 24), this.controlPointMaterial);
    ring.position.set(x, 0.035, z);
    ring.rotation.x = Math.PI / 2;
    this.decorationMeshes.push(ring);
    this.group.add(ring);

    const plate = new Mesh(new CircleGeometry(1.25, 6), this.controlPointMaterial);
    plate.position.set(x, 0.045, z);
    plate.rotation.x = -Math.PI / 2;
    this.decorationMeshes.push(plate);
    this.group.add(plate);
  }

  /** 获取指定盒 id 的网格（T4/T8 用于命中特效/破坏切换） */
  getMesh(boxId: string): Mesh | undefined {
    return this.meshMap.get(boxId);
  }

  /** 隐藏完整掩体并播放既有预破碎数据对应的轻量碎块效果。 */
  destroyBox(boxId: string): void {
    const mesh = this.meshMap.get(boxId);
    if (!mesh || !mesh.visible) return;
    mesh.visible = false;
    for (const child of this.group.children) {
      if (child.userData.boxId === boxId) child.visible = false;
    }

    const box = WORLD_LAYOUT.boxes.find((item) => item.id === boxId);
    if (!box?.fractures) return;
    for (let index = 0; index < box.fractures.length; index++) {
      const fracture = box.fractures[index];
      const width = fracture.max.x - fracture.min.x;
      const height = fracture.max.y - fracture.min.y;
      const depth = fracture.max.z - fracture.min.z;
      const material = this.woodMaterial.clone();
      material.transparent = true;
      const fragment = new Mesh(new BoxGeometry(width, height, depth), material);
      fragment.position.set(
        (fracture.min.x + fracture.max.x) / 2,
        (fracture.min.y + fracture.max.y) / 2,
        (fracture.min.z + fracture.max.z) / 2,
      );
      const angle = index * 2.399;
      this.fragments.push({
        mesh: fragment,
        velocity: { x: Math.cos(angle) * 2.2, y: 2 + (index % 3), z: Math.sin(angle) * 2.2 },
        remaining: 0.45,
        total: 0.45,
      });
      this.group.add(fragment);
    }
  }

  /** 推进预破碎碎块动画；仅影响渲染，不改变碰撞或导航。 */
  updateEffects(dt: number): void {
    for (let index = this.fragments.length - 1; index >= 0; index--) {
      const fragment = this.fragments[index];
      fragment.remaining -= dt;
      fragment.velocity.y -= 12 * dt;
      fragment.mesh.position.x += fragment.velocity.x * dt;
      fragment.mesh.position.y += fragment.velocity.y * dt;
      fragment.mesh.position.z += fragment.velocity.z * dt;
      const material = fragment.mesh.material as MeshStandardMaterial;
      material.opacity = Math.max(0, fragment.remaining / fragment.total);
      if (fragment.remaining > 0) continue;
      this.group.remove(fragment.mesh);
      fragment.mesh.geometry.dispose();
      material.dispose();
      this.fragments.splice(index, 1);
    }
  }

  dispose(): void {
    for (const mesh of this.meshMap.values()) {
      mesh.geometry.dispose();
    }
    const ground = this.group.children[0] as Mesh | undefined;
    ground?.geometry.dispose();
    for (const mesh of this.decorationMeshes) mesh.geometry.dispose();
    for (const geometry of this.extraGeometries) geometry.dispose();
    for (const fragment of this.fragments) {
      fragment.mesh.geometry.dispose();
      (fragment.mesh.material as MeshStandardMaterial).dispose();
    }
    this.groundMaterial.dispose();
    this.roadMaterial.dispose();
    this.concreteMaterial.dispose();
    this.militaryMaterial.dispose();
    this.woodMaterial.dispose();
    this.edgeMaterial.dispose();
    this.controlPointMaterial.dispose();
    this.group.clear();
    this.meshMap.clear();
    this.decorationMeshes.length = 0;
    this.extraGeometries.length = 0;
    this.fragments.length = 0;
  }
}
