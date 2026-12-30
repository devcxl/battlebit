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

func vScale(a vec3, s float64) vec3 { return vec3{a[0] * s, a[1] * s, a[2] * s} }

func vDot(a, b vec3) float64 { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }

func vLerp(a, b vec3, t float64) vec3 {
	return vec3{a[0] + (b[0]-a[0])*t, a[1] + (b[1]-a[1])*t, a[2] + (b[2]-a[2])*t}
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

// addSegment adds an oriented, optionally tapered rectangular beam between two
// points. Character limbs, gloves, boots and gear straps use it so poses can
// bend at elbows/knees while staying low-poly (12 triangles per segment).
func (b *meshBuilder) addSegment(p0, p1 [3]float64, w0, d0, w1, d1 float64, joint uint16) {
	a := vec3{p0[0], p0[1], p0[2]}
	c := vec3{p1[0], p1[1], p1[2]}
	dir := vNormalize(vSub(c, a))
	ref := vec3{0, 0, 1}
	if math.Abs(dir[2]) > 0.9 {
		ref = vec3{0, 1, 0}
	}
	side := vNormalize(vCross(ref, dir))
	up := vNormalize(vCross(dir, side))
	corner := func(base vec3, x, y float64) vec3 {
		return vAdd(base, vAdd(vScale(side, x), vScale(up, y)))
	}
	p000 := corner(a, -w0/2, -d0/2)
	p100 := corner(a, w0/2, -d0/2)
	p110 := corner(a, w0/2, d0/2)
	p010 := corner(a, -w0/2, d0/2)
	q000 := corner(c, -w1/2, -d1/2)
	q100 := corner(c, w1/2, -d1/2)
	q110 := corner(c, w1/2, d1/2)
	q010 := corner(c, -w1/2, d1/2)
	mid := vScale(vAdd(vAdd(p000, p110), vAdd(q000, q110)), 0.25)
	face := func(v0, v1, v2, v3 vec3) {
		n := vCross(vSub(v1, v0), vSub(v2, v0))
		fc := vScale(vAdd(vAdd(v0, v1), vAdd(v2, v3)), 0.25)
		if vDot(n, vSub(fc, mid)) < 0 {
			v1, v3 = v3, v1
		}
		b.addQuad(v0, v1, v2, v3, joint)
	}
	face(p000, p100, q100, q000)
	face(p100, p110, q110, q100)
	face(p110, p010, q010, q110)
	face(p010, p000, q000, q010)
	face(p000, p010, p110, p100)
	face(q000, q100, q110, q010)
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

// addOBox adds a box rotated by pitch (X), yaw (Y) and roll (Z) around its
// center. Angled pouches, magazine, shoulder pads, visors and sloped armor
// plates become possible without adding vertices over a plain box.
func (b *meshBuilder) addOBox(center, size [3]float64, rx, ry, rz float64, joint uint16) {
	hx, hy, hz := size[0]/2, size[1]/2, size[2]/2
	c := vec3{center[0], center[1], center[2]}
	rot := func(v vec3) vec3 {
		// Roll around Z, then pitch around X, then yaw around Y.
		cz, sz := math.Cos(rz), math.Sin(rz)
		x, y := v[0]*cz-v[1]*sz, v[0]*sz+v[1]*cz
		cx, sx := math.Cos(rx), math.Sin(rx)
		y, z := y*cx-v[2]*sx, y*sx+v[2]*cx
		cy, sy := math.Cos(ry), math.Sin(ry)
		return vec3{x*cy + z*sy, y, -x*sy + z*cy}
	}
	for _, face := range cubeFaces {
		pts := [4]vec3{}
		for i, corner := range face.corners {
			pts[i] = vAdd(c, rot(vec3{corner[0] * hx, corner[1] * hy, corner[2] * hz}))
		}
		b.addQuad(pts[0], pts[1], pts[2], pts[3], joint)
	}
}

// addEllipsoid adds a low-poly UV-sphere/ellipsoid (rounded helmets, heads,
// canteens, shoulders) with smooth low-side silhouette at controlled cost.
func (b *meshBuilder) addEllipsoid(center [3]float64, rx, ry, rz float64, sides, rings int, joint uint16) {
	if sides < 4 {
		sides = 4
	}
	if rings < 2 {
		rings = 2
	}
	c := vec3{center[0], center[1], center[2]}
	pt := func(phi, lat float64) vec3 {
		cl := math.Cos(lat)
		return vec3{
			c[0] + math.Cos(phi)*cl*rx,
			c[1] + math.Sin(lat)*ry,
			c[2] + math.Sin(phi)*cl*rz,
		}
	}
	for ring := 0; ring < rings; ring++ {
		lat0 := -math.Pi/2 + math.Pi*float64(ring)/float64(rings)
		lat1 := -math.Pi/2 + math.Pi*float64(ring+1)/float64(rings)
		lowPole := ring == 0
		highPole := ring == rings-1
		for side := 0; side < sides; side++ {
			phi0 := 2 * math.Pi * float64(side) / float64(sides)
			phi1 := 2 * math.Pi * float64(side+1) / float64(sides)
			switch {
			case lowPole:
				b.addTri(pt(phi0, lat1), pt(phi1, lat1), pt(phi0, -math.Pi/2), joint)
			case highPole:
				b.addTri(pt(phi1, lat0), pt(phi0, lat0), pt(phi0, math.Pi/2), joint)
			default:
				b.addQuad(pt(phi0, lat0), pt(phi0, lat1), pt(phi1, lat1), pt(phi1, lat0), joint)
			}
		}
	}
}

// addEllipsoidBand adds an open elliptical band (e.g. helmet cover band) that
// hugs a low-poly ellipsoid silhouette instead of a boxy ring with protruding
// corners. lat0/lat1 are latitudes in radians relative to the ellipse center.
func (b *meshBuilder) addEllipsoidBand(center [3]float64, rx, ry, rz, lat0, lat1 float64, sides int, joint uint16) {
	if sides < 4 {
		sides = 4
	}
	c := vec3{center[0], center[1], center[2]}
	pt := func(phi, lat float64) vec3 {
		cl := math.Cos(lat)
		return vec3{
			c[0] + math.Cos(phi)*cl*rx,
			c[1] + math.Sin(lat)*ry,
			c[2] + math.Sin(phi)*cl*rz,
		}
	}
	for side := 0; side < sides; side++ {
		phi0 := 2 * math.Pi * float64(side) / float64(sides)
		phi1 := 2 * math.Pi * float64(side+1) / float64(sides)
		b.addQuad(pt(phi0, lat0), pt(phi0, lat1), pt(phi1, lat1), pt(phi1, lat0), joint)
	}
}
