package game_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

type squadCollector struct {
	c      *client.Client
	mu     sync.Mutex
	events []protocol.Event
	states []protocol.SquadState
	stop   chan struct{}
	done   chan struct{}
}

func startSquadCollector(c *client.Client) *squadCollector {
	col := &squadCollector{c: c, stop: make(chan struct{}), done: make(chan struct{})}
	go func() {
		defer close(col.done)
		for {
			select {
			case <-col.stop:
				return
			default:
			}
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			frame, err := c.Recv(ctx)
			cancel()
			if err != nil {
				continue
			}
			switch protocol.MessageTypeOf(frame) {
			case protocol.MessageEvent:
				ev, err := protocol.DecodeEvent(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.events = append(col.events, ev)
				col.mu.Unlock()
			case protocol.MessageSquadState:
				st, err := protocol.DecodeSquadState(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.states = append(col.states, st)
				col.mu.Unlock()
			}
		}
	}()
	return col
}

func (c *squadCollector) close() {
	close(c.stop)
	<-c.done
}

func (c *squadCollector) lastState() (protocol.SquadState, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.states) == 0 {
		return protocol.SquadState{}, false
	}
	return c.states[len(c.states)-1], true
}

func (c *squadCollector) hasEvent(fn func(protocol.Event) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ev := range c.events {
		if fn(ev) {
			return true
		}
	}
	return false
}

// TestGatewaySquadStateConsistency verifies authoritative squad operations
// and cross-client status consistency over the real WebSocket gateway.
func TestGatewaySquadStateConsistency(t *testing.T) {
	env := newTestEnv(t, nil)
	clients := make([]*client.Client, 3)
	ids := make([]uint32, 3)
	for i := range clients {
		c, err := env.dialWS(env.keys.token(t), nil)
		if err != nil {
			t.Fatalf("dial %d: %v", i, err)
		}
		defer c.Close()
		clients[i] = c
		ev := expectPlayerJoined(t, c)
		ids[i] = ev.ActorID
	}
	sim := env.srv.RoomSimulation()
	waitFor(t, 2*time.Second, func() bool { return sim.PlayerCount() == 3 }, "3 players in simulation")
	// Slots alternate blue(1), red(2), blue(3).
	blueA, red, blueB := ids[0], ids[1], ids[2]
	if blueA%2 != 1 || red%2 != 0 || blueB%2 != 1 {
		t.Fatalf("unexpected slot/team ids: %v", ids)
	}
	cols := make([]*squadCollector, 3)
	for i, c := range clients {
		cols[i] = startSquadCollector(c)
		defer cols[i].close()
	}
	send := func(c *client.Client, req protocol.SquadRequest) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := c.SendSquadRequest(ctx, req); err != nil {
			t.Fatalf("SendSquadRequest: %v", err)
		}
	}

	// Client A creates a squad; it becomes leader.
	send(clients[0], protocol.SquadRequest{Action: protocol.SquadActionCreate})
	waitFor(t, 2*time.Second, func() bool {
		sq, ok := sim.SquadOf(blueA)
		st, got := cols[0].lastState()
		return ok && sq.ID == "blue-1" && got && st.SquadID == "blue-1" && st.LeaderID == blueA
	}, "squad create state")

	// Client B (same blue team) joins blue-1.
	send(clients[2], protocol.SquadRequest{Action: protocol.SquadActionJoin, SquadID: "blue-1"})
	waitFor(t, 2*time.Second, func() bool {
		stA, okA := cols[0].lastState()
		stB, okB := cols[2].lastState()
		if !okA || !okB || stA.SquadID != "blue-1" || stB.SquadID != "blue-1" {
			return false
		}
		if stA.LeaderID != blueA || stB.LeaderID != blueA || len(stA.Members) != 2 || len(stB.Members) != 2 {
			return false
		}
		return stA.Members[0].PlayerID == blueA && stA.Members[1].PlayerID == blueB &&
			stB.Members[0].PlayerID == blueA && stB.Members[1].PlayerID == blueB &&
			stA.Members[0].ClassID == "assault" && stB.Members[1].ClassID == "assault" &&
			cols[0].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventSquadJoined && ev.ActorID == blueB && ev.Text == "blue-1"
			})
	}, "both clients see consistent squad membership")

	// Kill blueB: status change propagates to both clients' SquadState.
	if !sim.SetPlayerVitals(blueB, 0, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	waitFor(t, 2*time.Second, func() bool {
		stA, okA := cols[0].lastState()
		stB, okB := cols[2].lastState()
		if !okA || !okB {
			return false
		}
		deadInA, deadInB := false, false
		for _, m := range stA.Members {
			if m.PlayerID == blueB && !m.Alive && m.Health == 0 {
				deadInA = true
			}
		}
		for _, m := range stB.Members {
			if m.PlayerID == blueB && !m.Alive && m.Health == 0 {
				deadInB = true
			}
		}
		return deadInA && deadInB
	}, "dead member status consistent across clients")

	// Red-team client cannot join blue squad: denied + audited, no state change.
	send(clients[1], protocol.SquadRequest{Action: protocol.SquadActionJoin, SquadID: "blue-1"})
	waitFor(t, 2*time.Second, func() bool {
		st, ok := cols[1].lastState()
		return ok && st.SquadID == "" &&
			sim.SquadRejectCounts()["cross_team"] >= 1 &&
			cols[1].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventSquadRequestDenied && ev.ActorID == red && ev.Text == "cross_team"
			})
	}, "cross-team denial event + audit")

	// Leader leaves: leadership transfers deterministically to blueB.
	send(clients[0], protocol.SquadRequest{Action: protocol.SquadActionLeave})
	waitFor(t, 2*time.Second, func() bool {
		stA, okA := cols[0].lastState()
		stB, okB := cols[2].lastState()
		if !okA || !okB {
			return false
		}
		return stA.SquadID == "" && len(stA.Members) == 0 &&
			stB.SquadID == "blue-1" && stB.LeaderID == blueB && len(stB.Members) == 1 &&
			cols[2].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventSquadLeaderChanged && ev.ActorID == blueB && ev.Text == "blue-1"
			})
	}, "leader transfer + state cleanup")

	// Last member leaves: squad disbanded, no residue in team list/state.
	send(clients[2], protocol.SquadRequest{Action: protocol.SquadActionLeave})
	waitFor(t, 2*time.Second, func() bool {
		stB, ok := cols[2].lastState()
		return ok && stB.SquadID == "" && len(stB.Members) == 0 && len(stB.Squads) == 0 &&
			len(sim.TeamSquads(1)) == 0 && sim.SquadRejectCounts()["not_in_squad"] == 0
	}, "disband cleanup")

	// Leave without a squad is denied and audited.
	send(clients[2], protocol.SquadRequest{Action: protocol.SquadActionLeave})
	waitFor(t, 2*time.Second, func() bool {
		return sim.SquadRejectCounts()["not_in_squad"] >= 1 &&
			cols[2].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventSquadRequestDenied && ev.ActorID == blueB && ev.Text == "not_in_squad"
			})
	}, "leave-not-in-squad denial")
}
