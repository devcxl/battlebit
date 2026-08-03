/**
 * 程序化地图构建（技术方案 §4.1）。
 * 从 config/world.ts 的布局数据生成可见网格。
 * 渲染几何与碰撞数据同源，杜绝"看得见撞不到"。
 */

import {
  BoxGeometry,
  Mesh,
  MeshStandardMaterial,
  Group,
} from 'three';
import { WORLD_LAYOUT, type StaticBox } from '../config/world';

export class WorldBuilder {
  readonly group = new Group();

  private meshMap = new Map<string, Mesh>();

  build(): void {
    const layout = WORLD_LAYOUT;

    // 地面
    const groundGeo = new BoxGeometry(layout.size, 0.5, layout.size);
    const groundMat = new MeshStandardMaterial({ color: 0x5a7d3a }); // 草绿色
    const ground = new Mesh(groundGeo, groundMat);
    ground.position.set(0, -0.25, 0);
    ground.receiveShadow = true;
    this.group.add(ground);

    // 静态盒体
    for (const box of layout.boxes) {
      this.addBox(box);
    }
  }

  private addBox(box: StaticBox): void {
    const w = box.aabb.max.x - box.aabb.min.x;
    const h = box.aabb.max.y - box.aabb.min.y;
    const d = box.aabb.max.z - box.aabb.min.z;
    const cx = (box.aabb.min.x + box.aabb.max.x) / 2;
    const cy = (box.aabb.min.y + box.aabb.max.y) / 2;
    const cz = (box.aabb.min.z + box.aabb.max.z) / 2;

    const geo = new BoxGeometry(w, h, d);
    const color = box.destructible ? 0xb8860b : 0x888888; // 可破坏=棕色，普通=灰色
    const mat = new MeshStandardMaterial({ color, roughness: 0.9 });
    const mesh = new Mesh(geo, mat);
    mesh.position.set(cx, cy, cz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { boxId: box.id, destructible: box.destructible };

    this.meshMap.set(box.id, mesh);
    this.group.add(mesh);
  }

  /** 获取指定盒 id 的网格（T4/T8 用于命中特效/破坏切换） */
  getMesh(boxId: string): Mesh | undefined {
    return this.meshMap.get(boxId);
  }

  dispose(): void {
    for (const mesh of this.meshMap.values()) {
      mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else {
        mesh.material.dispose();
      }
    }
    // 地面是第一个 child，也要释放
    const ground = this.group.children[0] as Mesh | undefined;
    if (ground) {
      ground.geometry.dispose();
      if (Array.isArray(ground.material)) {
        ground.material.forEach((m) => m.dispose());
      } else {
        ground.material.dispose();
      }
    }
    this.group.clear();
    this.meshMap.clear();
  }
}
