package modelgen

import (
	"math"

	"github.com/devcxl/battlebit/server/internal/modelimport"
)

type vec3 = modelimport.Vec3

func vAdd(a, b vec3) vec3 { return vec3{a[0] + b[0], a[1] + b[1], a[2] + b[2]} }
func vSub(a, b vec3) vec3 { return vec3{a[0] - b[0], a[1] - b[1], a[2] - b[2]} }

func vCross(a, b vec3) vec3 {
	return vec3{
		a[1]*b[2] - a[2]*b[1],
		a[2]*b[0] - a[0]*b[2],
		a[0]*b[1] - a[1]*b[0],
	}
}

func vNormalize(a vec3) vec3 {
	l := math.Sqrt(a[0]*a[0] + a[1]*a[1] + a[2]*a[2])
	if l < 1e-12 {
		return vec3{0, 1, 0}
	}
	return vec3{a[0] / l, a[1] / l, a[2] / l}
}

func (b *meshBuilder) addVertex(p, n vec3, uv modelimport.Vec2, joint uint16) uint32 {
	idx := uint32(len(b.mesh.Positions))
	b.mesh.Positions = append(b.mesh.Positions, p)
	b.mesh.Normals = append(b.mesh.Normals, n)
	b.mesh.UVs = append(b.mesh.UVs, uv)
	if b.mesh.Skin != nil {
		b.mesh.Skin.Joints = append(b.mesh.Skin.Joints, [4]uint16{joint, 0, 0, 0})
		b.mesh.Skin.Weights = append(b.mesh.Skin.Weights, [4]float32{1, 0, 0, 0})
	}
	return idx
}

func (b *meshBuilder) addQuad(p0, p1, p2, p3 vec3, joint uint16) {
	n := vNormalize(vCross(vSub(p1, p0), vSub(p2, p0)))
	i0 := b.addVertex(p0, n, modelimport.Vec2{0, 0}, joint)
	i1 := b.addVertex(p1, n, modelimport.Vec2{1, 0}, joint)
	i2 := b.addVertex(p2, n, modelimport.Vec2{1, 1}, joint)
	i3 := b.addVertex(p3, n, modelimport.Vec2{0, 1}, joint)
	b.mesh.Indices = append(b.mesh.Indices, i0, i1, i2, i0, i2, i3)
}

func (b *meshBuilder) addTri(p0, p1, p2 vec3, joint uint16) {
	n := vNormalize(vCross(vSub(p1, p0), vSub(p2, p0)))
	i0 := b.addVertex(p0, n, modelimport.Vec2{0, 0}, joint)
	i1 := b.addVertex(p1, n, modelimport.Vec2{1, 0}, joint)
	i2 := b.addVertex(p2, n, modelimport.Vec2{0.5, 1}, joint)
	b.mesh.Indices = append(b.mesh.Indices, i0, i1, i2)
}

// addTaperedBox adds a box whose top (Y+) cross-section is scaled by
// topScaleX/topScaleZ. It gives low-poly silhouettes (helmets, hulls, stocks)
// without increasing vertex count over a plain box.
func (b *meshBuilder) addTaperedBox(center, size [3]float64, topScaleX, topScaleZ float64, joint uint16) {
	hx, hy, hz := size[0]/2, size[1]/2, size[2]/2
	tx, tz := hx*topScaleX, hz*topScaleZ
	c := vec3{center[0], center[1], center[2]}
	pt := func(x, y, z float64) vec3 { return vec3{c[0] + x, c[1] + y, c[2] + z} }
	b00 := pt(-hx, -hy, -hz)
	b10 := pt(hx, -hy, -hz)
	b11 := pt(hx, -hy, hz)
	b01 := pt(-hx, -hy, hz)
	t00 := pt(-tx, hy, -tz)
	t10 := pt(tx, hy, -tz)
	t11 := pt(tx, hy, tz)
	t01 := pt(-tx, hy, tz)
	b.addQuad(b11, b10, t10, t11, joint) // +x
	b.addQuad(b00, b01, t01, t00, joint) // -x
	b.addQuad(t01, t11, t10, t00, joint) // +y
	b.addQuad(b00, b10, b11, b01, joint) // -y
	b.addQuad(b10, b00, t00, t10, joint) // -z
	b.addQuad(b01, b11, t11, t01, joint) // +z
}

// addCylinder adds a low-poly (optionally tapered) cylinder aligned with the
// given axis (0=X, 1=Y, 2=Z), useful for barrels, suppressors, wheels and
// rotor hubs.
func (b *meshBuilder) addCylinder(center [3]float64, radius0, radius1, length float64, axis, sides int, joint uint16) {
	if sides < 3 {
		sides = 6
	}
	c := vec3{center[0], center[1], center[2]}
	ring := func(angle, radius, along float64) vec3 {
		u := math.Cos(angle) * radius
		v := math.Sin(angle) * radius
		switch axis {
		case 0:
			return vec3{c[0] + along, c[1] + u, c[2] + v}
		case 1:
			return vec3{c[0] + u, c[1] + along, c[2] - v}
		default:
			return vec3{c[0] + u, c[1] + v, c[2] + along}
		}
	}
	h := length / 2
	for i := 0; i < sides; i++ {
		a0 := 2 * math.Pi * float64(i) / float64(sides)
		a1 := 2 * math.Pi * float64(i+1) / float64(sides)
		p0 := ring(a0, radius0, -h)
		p1 := ring(a1, radius0, -h)
		p2 := ring(a1, radius1, h)
		p3 := ring(a0, radius1, h)
		b.addQuad(p0, p1, p2, p3, joint)
	}
	// Flat end caps: share center + ring vertices with a constant cap normal.
	negNormal := vec3{0, 0, 0}
	posNormal := vec3{0, 0, 0}
	switch axis {
	case 0:
		negNormal = vec3{-1, 0, 0}
		posNormal = vec3{1, 0, 0}
	case 1:
		negNormal = vec3{0, -1, 0}
		posNormal = vec3{0, 1, 0}
	default:
		negNormal = vec3{0, 0, -1}
		posNormal = vec3{0, 0, 1}
	}
	c0 := b.addVertex(ring(0, 0, -h), negNormal, modelimport.Vec2{0.5, 0.5}, joint)
	c1 := b.addVertex(ring(0, 0, h), posNormal, modelimport.Vec2{0.5, 0.5}, joint)
	prev0 := b.addVertex(ring(0, radius0, -h), negNormal, modelimport.Vec2{1, 0.5}, joint)
	prev1 := b.addVertex(ring(0, radius1, h), posNormal, modelimport.Vec2{1, 0.5}, joint)
	for i := 1; i <= sides; i++ {
		angle := 2 * math.Pi * float64(i) / float64(sides)
		cur0 := b.addVertex(ring(angle, radius0, -h), negNormal, modelimport.Vec2{0, 0.5}, joint)
		cur1 := b.addVertex(ring(angle, radius1, h), posNormal, modelimport.Vec2{0, 0.5}, joint)
		b.mesh.Indices = append(b.mesh.Indices, c0, cur0, prev0)
		b.mesh.Indices = append(b.mesh.Indices, c1, prev1, cur1)
		prev0 = cur0
		prev1 = cur1
	}
}
