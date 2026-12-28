/** 3D 向量与 AABB 盒体基元（纯函数，无对象分配为准则）。 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface AABB {
  min: Vec3;
  max: Vec3;
}

export const vec3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

export const aabb = (min: Vec3, max: Vec3): AABB => ({ min, max });

export const vec3Copy = (v: Vec3): Vec3 => ({ x: v.x, y: v.y, z: v.z });

export const vec3Add = (a: Vec3, b: Vec3, out: Vec3): Vec3 => {
  out.x = a.x + b.x;
  out.y = a.y + b.y;
  out.z = a.z + b.z;
  return out;
};

export const vec3Sub = (a: Vec3, b: Vec3, out: Vec3): Vec3 => {
  out.x = a.x - b.x;
  out.y = a.y - b.y;
  out.z = a.z - b.z;
  return out;
};

export const vec3Scale = (v: Vec3, s: number, out: Vec3): Vec3 => {
  out.x = v.x * s;
  out.y = v.y * s;
  out.z = v.z * s;
  return out;
};

export const vec3Length = (v: Vec3): number => Math.hypot(v.x, v.y, v.z);

export const vec3Normalize = (v: Vec3, out: Vec3): Vec3 => {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len === 0) { out.x = 0; out.y = 0; out.z = 0; return out; }
  out.x = v.x / len;
  out.y = v.y / len;
  out.z = v.z / len;
  return out;
};

export const vec3Dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** 点是否在 AABB 内 */
export const aabbContains = (b: AABB, p: Vec3): boolean =>
  p.x >= b.min.x && p.x <= b.max.x &&
  p.y >= b.min.y && p.y <= b.max.y &&
  p.z >= b.min.z && p.z <= b.max.z;

/** 两个 AABB 是否相交 */
export const aabbOverlaps = (a: AABB, b: AABB): boolean =>
  a.min.x <= b.max.x && a.max.x >= b.min.x &&
  a.min.y <= b.max.y && a.max.y >= b.min.y &&
  a.min.z <= b.max.z && a.max.z >= b.min.z;

/** 从原点发出一条射线，返回与 AABB 最近的命中参数 t（无命中返回 Infinity） */
export const aabbRayIntersect = (box: AABB, origin: Vec3, dir: Vec3): number => {
  let tmin = -Infinity;
  let tmax = Infinity;

  // X 轴
  if (dir.x !== 0) {
    const t1 = (box.min.x - origin.x) / dir.x;
    const t2 = (box.max.x - origin.x) / dir.x;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
  } else if (origin.x < box.min.x || origin.x > box.max.x) {
    return Infinity;
  }

  // Y 轴
  if (dir.y !== 0) {
    const t1 = (box.min.y - origin.y) / dir.y;
    const t2 = (box.max.y - origin.y) / dir.y;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
  } else if (origin.y < box.min.y || origin.y > box.max.y) {
    return Infinity;
  }

  // Z 轴
  if (dir.z !== 0) {
    const t1 = (box.min.z - origin.z) / dir.z;
    const t2 = (box.max.z - origin.z) / dir.z;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
  } else if (origin.z < box.min.z || origin.z > box.max.z) {
    return Infinity;
  }

  return tmax >= 0 && tmin <= tmax ? Math.max(0, tmin) : Infinity;
};
