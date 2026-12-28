package rules

import (
	"fmt"
	"math"
)

// Team identifiers match the room/protocol team values.
type Team uint8

const (
	TeamNeutral Team = 0
	TeamBlue    Team = 1
	TeamRed     Team = 2
)

// PointDef is the map-provided definition of one control point.
type PointDef struct {
	ID           string
	Name         string
	X, Y, Z      float64
	Radius       float64
	InitialOwner Team
}

// PointState is the mutable per-point conquest state.
type PointState struct {
	ID           string
	Name         string
	Owner        Team
	Progress     float64
	ProgressTeam Team
	SpawnLocked  bool
	X, Y, Z      float64
	Radius       float64
}

// Presence describes one living player's position for rule evaluation.
type Presence struct {
	ID   uint32
	Team Team
	X, Z float64
}

// Deaths counts deaths occurring during the current tick per team.
type Deaths struct {
	Blue int
	Red  int
}

// Status is the match lifecycle status.
type Status uint32

const (
	StatusRunning  Status = 1
	StatusFinished Status = 2
)

// StepEventKind enumerates deterministic rule outcomes emitted by Step.
type StepEventKind uint32

const (
	EventPointCaptured StepEventKind = 1
	EventMatchFinished StepEventKind = 2
)

// StepEvent is one deterministic rule event.
type StepEvent struct {
	Kind    StepEventKind
	PointID string
	Owner   Team
	Winner  Team
	Reason  string
}

// Result is an immutable match settlement summary.
type Result struct {
	Status          Status
	Winner          Team // 0 = draw
	Reason          string
	BlueTickets     float64
	RedTickets      float64
	ElapsedSeconds  float64
	DurationSeconds float64
	Overtime        bool
	Ticks           uint32
}

// State is the deterministic Conquest match state machine. It has no locks
// and must be driven serially (the room holds its lock).
type State struct {
	cfg           Config
	tickRate      int
	dt            float64
	durationTicks uint32
	points        []PointState
	blueTickets   float64
	redTickets    float64
	ticks         uint32
	status        Status
	overtime      bool
	winner        Team
	reason        string
}

// New validates the config and creates a running match from map point defs.
func New(cfg Config, points []PointDef, tickRate int) (*State, error) {
	normalized, err := cfg.Normalize()
	if err != nil {
		return nil, err
	}
	if tickRate <= 0 {
		tickRate = 60
	}
	durationTicks := uint32(math.Round(normalized.MatchDurationSeconds * float64(tickRate)))
	if durationTicks < 1 {
		durationTicks = 1
	}
	st := &State{
		cfg:           normalized,
		tickRate:      tickRate,
		dt:            1 / float64(tickRate),
		durationTicks: durationTicks,
		points:        make([]PointState, 0, len(points)),
		blueTickets:   normalized.InitialTickets,
		redTickets:    normalized.InitialTickets,
		status:        StatusRunning,
	}
	seen := make(map[string]bool, len(points))
	for _, def := range points {
		if def.ID == "" {
			return nil, fmt.Errorf("rules: control point id is required")
		}
		if seen[def.ID] {
			return nil, fmt.Errorf("rules: duplicate control point id %q", def.ID)
		}
		seen[def.ID] = true
		if def.Radius <= 0 {
			return nil, fmt.Errorf("rules: control point %q radius must be positive", def.ID)
		}
		owner := def.InitialOwner
		if owner != TeamBlue && owner != TeamRed {
			owner = TeamNeutral
		}
		st.points = append(st.points, PointState{
			ID: def.ID, Name: def.Name, Owner: owner,
			X: def.X, Y: def.Y, Z: def.Z, Radius: def.Radius,
		})
	}
	return st, nil
}

// Config returns the normalized rule config.
func (s *State) Config() Config { return s.cfg }

// Status returns the match lifecycle status.
func (s *State) Status() Status { return s.status }

// Winner returns the winning team (0 for draw/none).
func (s *State) Winner() Team { return s.winner }

// Reason returns the settlement reason (empty while running).
func (s *State) Reason() string { return s.reason }

// Tickets returns the current blue/red ticket counts.
func (s *State) Tickets() (blue, red float64) { return s.blueTickets, s.redTickets }

// Ticks returns how many rule ticks have executed.
func (s *State) Ticks() uint32 { return s.ticks }

// Overtime reports whether tie overtime is active.
func (s *State) Overtime() bool { return s.overtime }

// ElapsedSeconds returns elapsed match time in seconds.
func (s *State) ElapsedSeconds() float64 {
	return float64(s.ticks) / float64(s.tickRate)
}

// DurationSeconds returns the configured match duration.
func (s *State) DurationSeconds() float64 { return s.cfg.MatchDurationSeconds }

// TimeRemainingSeconds returns the remaining match time (0 in overtime/finished).
func (s *State) TimeRemainingSeconds() float64 {
	if s.status == StatusFinished || s.overtime {
		return 0
	}
	remaining := s.cfg.MatchDurationSeconds - s.ElapsedSeconds()
	if remaining < 0 {
		return 0
	}
	return remaining
}

// RespawnDelayTicks returns the respawn delay in room ticks.
func (s *State) RespawnDelayTicks() uint32 {
	return s.cfg.RespawnDelayTicks(s.tickRate)
}

// Points returns a copy of the current control point states.
func (s *State) Points() []PointState {
	return append([]PointState(nil), s.points...)
}

// Result returns the current match result/summary.
func (s *State) Result() Result {
	return Result{
		Status:          s.status,
		Winner:          s.winner,
		Reason:          s.reason,
		BlueTickets:     s.blueTickets,
		RedTickets:      s.redTickets,
		ElapsedSeconds:  s.ElapsedSeconds(),
		DurationSeconds: s.cfg.MatchDurationSeconds,
		Overtime:        s.overtime,
		Ticks:           s.ticks,
	}
}

// Step advances one tick deterministically. presence contains living players
// only; deaths counts deaths newly detected on this tick.
func (s *State) Step(presence []Presence, deaths Deaths) []StepEvent {
	if s.status != StatusRunning {
		return nil
	}
	var events []StepEvent
	s.ticks++

	events = append(events, s.stepPoints(presence)...)

	if s.cfg.DeathTicketCost > 0 {
		if deaths.Blue > 0 {
			s.blueTickets -= float64(deaths.Blue) * s.cfg.DeathTicketCost
		}
		if deaths.Red > 0 {
			s.redTickets -= float64(deaths.Red) * s.cfg.DeathTicketCost
		}
	}
	s.clampTickets()

	if s.cfg.TicketBleedPerPointPerSecond > 0 {
		diff := s.pointDiff()
		if diff != 0 {
			bleed := math.Abs(float64(diff)) * s.cfg.TicketBleedPerPointPerSecond * s.dt
			if diff > 0 {
				// Blue holds more points: red (behind) bleeds.
				s.redTickets -= bleed
			} else {
				s.blueTickets -= bleed
			}
		}
	}
	s.clampTickets()

	s.resolveFinish(&events)
	return events
}

func (s *State) stepPoints(presence []Presence) []StepEvent {
	var events []StepEvent
	for i := range s.points {
		pt := &s.points[i]
		var countBlue, countRed int
		for _, pr := range presence {
			if pr.Team != TeamBlue && pr.Team != TeamRed {
				continue
			}
			dx := pr.X - pt.X
			dz := pr.Z - pt.Z
			if dx*dx+dz*dz > pt.Radius*pt.Radius {
				continue
			}
			if pr.Team == TeamBlue {
				countBlue++
			} else {
				countRed++
			}
		}
		if countBlue > 0 && countRed > 0 {
			// Contested: progress is frozen but spawn lock is still derived below.
		} else if countBlue > 0 {
			if captured := s.stepPointCapture(pt, TeamBlue, countBlue); captured {
				events = append(events, StepEvent{Kind: EventPointCaptured, PointID: pt.ID, Owner: pt.Owner})
			}
		} else if countRed > 0 {
			if captured := s.stepPointCapture(pt, TeamRed, countRed); captured {
				events = append(events, StepEvent{Kind: EventPointCaptured, PointID: pt.ID, Owner: pt.Owner})
			}
		}
	}
	// Spawn lock: any living enemy inside the capture radius locks the point
	// for its current owner; leaving unlocks it immediately.
	for i := range s.points {
		pt := &s.points[i]
		if pt.Owner != TeamBlue && pt.Owner != TeamRed {
			pt.SpawnLocked = false
			continue
		}
		locked := false
		for _, pr := range presence {
			if pr.Team != TeamBlue && pr.Team != TeamRed {
				continue
			}
			if pr.Team == pt.Owner {
				continue
			}
			dx := pr.X - pt.X
			dz := pr.Z - pt.Z
			if dx*dx+dz*dz <= pt.Radius*pt.Radius {
				locked = true
				break
			}
		}
		pt.SpawnLocked = locked
	}
	return events
}

func (s *State) stepPointCapture(pt *PointState, team Team, count int) bool {
	rate := s.cfg.CaptureRatePerSecond
	if count > 1 {
		mult := 1 + float64(count-1)*s.cfg.ExtraPlayerCaptureBonus
		if mult > s.cfg.MaxCaptureSpeedMultiplier {
			mult = s.cfg.MaxCaptureSpeedMultiplier
		}
		rate *= mult
	}
	delta := rate * s.dt

	// Enemy/enemy-owned partial progress must roll back to zero before the
	// capturing team can reverse it into its own progress.
	if pt.ProgressTeam != TeamNeutral && pt.ProgressTeam != team {
		pt.Progress -= delta
		if pt.Progress <= 0 {
			pt.Progress = 0
			pt.ProgressTeam = TeamNeutral
		}
		return false
	}
	if pt.ProgressTeam == TeamNeutral || pt.Progress <= 0 {
		if pt.Owner == team {
			pt.Progress = 0
			pt.ProgressTeam = TeamNeutral
			return false
		}
		pt.ProgressTeam = team
		pt.Progress = delta
	} else {
		pt.Progress += delta
	}
	if pt.Progress >= 1-1e-9 {
		pt.Owner = team
		pt.Progress = 0
		pt.ProgressTeam = TeamNeutral
		return true
	}
	return false
}

func (s *State) pointDiff() int {
	blue, red := 0, 0
	for _, pt := range s.points {
		switch pt.Owner {
		case TeamBlue:
			blue++
		case TeamRed:
			red++
		}
	}
	return blue - red
}

func (s *State) clampTickets() {
	if s.blueTickets < 0 {
		s.blueTickets = 0
	}
	if s.redTickets < 0 {
		s.redTickets = 0
	}
}

func (s *State) resolveFinish(events *[]StepEvent) {
	if s.blueTickets <= 0 || s.redTickets <= 0 {
		switch {
		case s.blueTickets <= 0 && s.redTickets <= 0:
			s.finish(TeamNeutral, "tickets_depleted")
		case s.blueTickets <= 0:
			s.finish(TeamRed, "tickets_depleted")
		default:
			s.finish(TeamBlue, "tickets_depleted")
		}
		*events = append(*events, StepEvent{Kind: EventMatchFinished, Winner: s.winner, Reason: s.reason})
		return
	}
	if !s.overtime && s.ticks >= s.durationTicks {
		switch {
		case s.blueTickets > s.redTickets:
			s.finish(TeamBlue, "time_limit")
			*events = append(*events, StepEvent{Kind: EventMatchFinished, Winner: s.winner, Reason: s.reason})
			return
		case s.redTickets > s.blueTickets:
			s.finish(TeamRed, "time_limit")
			*events = append(*events, StepEvent{Kind: EventMatchFinished, Winner: s.winner, Reason: s.reason})
			return
		default:
			if s.cfg.TieRule == TieRuleOvertime {
				s.overtime = true
				return
			}
			s.finish(TeamNeutral, "time_limit_tie")
			*events = append(*events, StepEvent{Kind: EventMatchFinished, Winner: s.winner, Reason: s.reason})
			return
		}
	}
	if s.overtime {
		if s.blueTickets > s.redTickets {
			s.finish(TeamBlue, "overtime_tickets")
			*events = append(*events, StepEvent{Kind: EventMatchFinished, Winner: s.winner, Reason: s.reason})
		} else if s.redTickets > s.blueTickets {
			s.finish(TeamRed, "overtime_tickets")
			*events = append(*events, StepEvent{Kind: EventMatchFinished, Winner: s.winner, Reason: s.reason})
		}
	}
}

func (s *State) finish(winner Team, reason string) {
	s.status = StatusFinished
	s.winner = winner
	s.reason = reason
	s.overtime = false
}
