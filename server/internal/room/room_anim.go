package room

import "math"

// EntityState.Anim values for characters (low 7 bits of the protocol field).
// They match the baked VAT animation table order and the client renderer's
// CHARACTER_ANIM_* mapping (idle=0/run=1/fire=2/hit=3/downed=4/death=5).
// Bit 7 stays reserved for the client vehicle placeholder marker and is never
// set by the server, so the existing 8-bit wire field requires no change.
const (
	AnimIdle   uint8 = 0
	AnimRun    uint8 = 1
	AnimFire   uint8 = 2
	AnimHit    uint8 = 3
	AnimDowned uint8 = 4
	AnimDeath  uint8 = 5
)

// Animation hold durations match the VAT clip lengths for fire (0.2s) and hit
// (0.15s). Timers are kept in server ticks so replays stay deterministic.
const (
	fireAnimHoldSeconds = 0.2
	hitAnimHoldSeconds  = 0.15
	runAnimMinSpeed     = 0.1
)

func (r *Room) animTicksLocked(seconds float64) uint32 {
	rate := r.cfg.TickRate
	if rate <= 0 {
		rate = 60
	}
	ticks := uint32(math.Ceil(seconds * float64(rate)))
	if ticks < 1 {
		ticks = 1
	}
	return ticks
}

// markFireAnimLocked refreshes the short fire animation hold after an
// accepted shot (fire edge/automatic cadence both extend the hold).
func (r *Room) markFireAnimLocked(p *Player) {
	if p == nil {
		return
	}
	p.FireAnimUntilTick = r.tick + r.animTicksLocked(fireAnimHoldSeconds)
}

// markHitAnimLocked triggers the short hit flinch hold when a player takes
// authoritative damage.
func (r *Room) markHitAnimLocked(p *Player) {
	if p == nil {
		return
	}
	p.HitAnimUntilTick = r.tick + r.animTicksLocked(hitAnimHoldSeconds)
}

// resetAnimLocked clears transient animation holds on downed/death/respawn/
// revive transitions so a stale flinch or muzzle state cannot leak across
// lives.
func (r *Room) resetAnimLocked(p *Player) {
	if p == nil {
		return
	}
	p.FireAnimUntilTick = 0
	p.HitAnimUntilTick = 0
	p.AnimSpeed = 0
}

// animStateAtTick derives the replicated character animation state. Priority:
// death > downed > hit > fire > run > idle. It is computed from authoritative
// state each snapshot so delta encoding only emits Anim when it changes.
func (p *Player) animStateAtTick(tick uint32) uint8 {
	if p.Dead {
		return AnimDeath
	}
	if p.Downed {
		return AnimDowned
	}
	if p.HitAnimUntilTick > tick {
		return AnimHit
	}
	if p.FireAnimUntilTick > tick {
		return AnimFire
	}
	if p.AnimSpeed > runAnimMinSpeed {
		return AnimRun
	}
	return AnimIdle
}
