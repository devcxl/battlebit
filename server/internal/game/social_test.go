package game_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/protocol"
	simroom "github.com/devcxl/battlebit/server/internal/room"
)

type socialCollector struct {
	c      *client.Client
	mu     sync.Mutex
	chats  []protocol.ChatMessage
	states []protocol.MarkerState
	events []protocol.Event
	stop   chan struct{}
	done   chan struct{}
}

func startSocialCollector(c *client.Client) *socialCollector {
	col := &socialCollector{c: c, stop: make(chan struct{}), done: make(chan struct{})}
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
			case protocol.MessageChatMessage:
				msg, err := protocol.DecodeChatMessage(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.chats = append(col.chats, msg)
				col.mu.Unlock()
			case protocol.MessageMarkerState:
				st, err := protocol.DecodeMarkerState(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.states = append(col.states, st)
				col.mu.Unlock()
			case protocol.MessageEvent:
				ev, err := protocol.DecodeEvent(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.events = append(col.events, ev)
				col.mu.Unlock()
			}
		}
	}()
	return col
}

func (c *socialCollector) close() {
	close(c.stop)
	<-c.done
}

func (c *socialCollector) lastState() (protocol.MarkerState, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.states) == 0 {
		return protocol.MarkerState{}, false
	}
	return c.states[len(c.states)-1], true
}

func (c *socialCollector) chatWithText(text string) (protocol.ChatMessage, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, m := range c.chats {
		if m.Text == text {
			return m, true
		}
	}
	return protocol.ChatMessage{}, false
}

func (c *socialCollector) hasChat(pred func(protocol.ChatMessage) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, m := range c.chats {
		if pred(m) {
			return true
		}
	}
	return false
}

func (c *socialCollector) hasEvent(pred func(protocol.Event) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ev := range c.events {
		if pred(ev) {
			return true
		}
	}
	return false
}

func TestGatewaySocialChatAndMarkers(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomChat = simroom.ChatConfig{MaxLength: 200, RateBurst: 3, RatePerSecond: 1}
		cfg.RoomMarker = simroom.MarkerConfig{TTLSeconds: 15, CooldownTicks: 1, MaxPerPlayer: 4, MaxActive: 32, MaxRange: 600}
	})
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
	blueA, red, blueB := ids[0], ids[1], ids[2]
	// Slots alternate blue(1), red(2), blue(3).
	if blueA%2 != 1 || red%2 != 0 || blueB%2 != 1 {
		t.Fatalf("unexpected slot/team ids: %v", ids)
	}
	cols := make([]*socialCollector, 3)
	for i, c := range clients {
		cols[i] = startSocialCollector(c)
		defer cols[i].close()
	}
	ctx := context.Background()
	sendChat := func(c *client.Client, channel uint32, text string) {
		t.Helper()
		cctx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		if err := c.SendChatSend(cctx, protocol.ChatSend{Channel: channel, Text: text}); err != nil {
			t.Fatalf("SendChatSend: %v", err)
		}
	}
	sendSquad := func(c *client.Client, req protocol.SquadRequest) {
		t.Helper()
		cctx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		if err := c.SendSquadRequest(cctx, req); err != nil {
			t.Fatalf("SendSquadRequest: %v", err)
		}
	}
	sendMarker := func(c *client.Client, req protocol.MarkerRequest) {
		t.Helper()
		cctx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		if err := c.SendMarkerRequest(cctx, req); err != nil {
			t.Fatalf("SendMarkerRequest: %v", err)
		}
	}

	// All channel: every client sees authoritative message.
	sendChat(clients[0], protocol.ChatChannelAll, "all-hi")
	waitFor(t, 2*time.Second, func() bool {
		for _, col := range cols {
			if _, ok := col.chatWithText("all-hi"); !ok {
				return false
			}
		}
		msg, _ := cols[1].chatWithText("all-hi")
		return msg.SenderID == blueA && msg.Team == 1 && msg.Channel == protocol.ChatChannelAll && msg.TimestampMs > 0
	}, "All chat to all clients")

	// Team channel: only blue clients receive; red does not.
	sendChat(clients[0], protocol.ChatChannelTeam, "team-hi")
	waitFor(t, 2*time.Second, func() bool {
		_, okA := cols[0].chatWithText("team-hi")
		_, okB := cols[2].chatWithText("team-hi")
		return okA && okB
	}, "Team chat to blue clients")
	// Squad channel before joining squad is rejected + audited; no delivery.
	sendChat(clients[0], protocol.ChatChannelSquad, "squad-denied")
	waitFor(t, 2*time.Second, func() bool {
		return sim.ChatRejectCounts()["not_in_squad"] >= 1 &&
			cols[0].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventChatRejected && ev.ActorID == blueA && ev.Text == "not_in_squad"
			})
	}, "squad chat rejection event + audit")

	// Create squad and join blueB; Squad chat reaches both members, not red.
	sendSquad(clients[0], protocol.SquadRequest{Action: protocol.SquadActionCreate})
	waitFor(t, 2*time.Second, func() bool {
		st, ok := cols[0].lastState()
		_ = st
		sq, okSq := sim.SquadOf(blueA)
		return okSq && sq.ID == "blue-1" && ok
	}, "squad created")
	sendSquad(clients[2], protocol.SquadRequest{Action: protocol.SquadActionJoin, SquadID: "blue-1"})
	waitFor(t, 2*time.Second, func() bool {
		sq, ok := sim.SquadOf(blueB)
		return ok && sq.ID == "blue-1" && len(sq.Members) == 2
	}, "blueB joined squad")
	sendChat(clients[0], protocol.ChatChannelSquad, "squad-hi")
	waitFor(t, 2*time.Second, func() bool {
		_, okA := cols[0].chatWithText("squad-hi")
		_, okB := cols[2].chatWithText("squad-hi")
		msg, _ := cols[2].chatWithText("squad-hi")
		return okA && okB && msg.Channel == protocol.ChatChannelSquad && msg.SquadID == "blue-1"
	}, "Squad chat to squad members")

	// Long/control/empty messages rejected with targeted events; audit recorded.
	long := ""
	for i := 0; i < 201; i++ {
		long += "x"
	}
	sendChat(clients[0], protocol.ChatChannelAll, long)
	sendChat(clients[0], protocol.ChatChannelAll, "   ")
	sendChat(clients[0], protocol.ChatChannelAll, "bad\x00text")
	waitFor(t, 2*time.Second, func() bool {
		return sim.ChatRejectCounts()["too_long"] >= 1 &&
			sim.ChatRejectCounts()["empty"] >= 1 &&
			sim.ChatRejectCounts()["control_chars"] >= 1 &&
			cols[0].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventChatRejected && ev.Text == "too_long"
			})
	}, "chat validation rejections")

	// Ensure red never received team/squad/rejected content and blueB never saw red-only.
	waitFor(t, 2*time.Second, func() bool {
		return !cols[1].hasChat(func(m protocol.ChatMessage) bool {
			return m.Channel != protocol.ChatChannelAll
		})
	}, "red does not receive team/squad chat")

	// Rate limit flood: burst 3 for All already consumed by all-hi + three rejects
	// (rejects don't consume). Send rapid messages until rate_limited appears;
	// connection stays alive and main channel/chat continues to work.
	for i := 0; i < 8; i++ {
		sendChat(clients[1], protocol.ChatChannelAll, "red-flood")
	}
	waitFor(t, 2*time.Second, func() bool {
		return sim.ChatRejectCounts()["rate_limited"] >= 1 &&
			cols[1].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventChatRejected && ev.ActorID == red && ev.Text == "rate_limited"
			})
	}, "chat rate limited")
	// Red remains connected and can still deliver after refill or on another channel.
	sendChat(clients[1], protocol.ChatChannelTeam, "red-team-ok")
	waitFor(t, 2*time.Second, func() bool {
		_, ok := cols[1].chatWithText("red-team-ok")
		return ok
	}, "connection survives flood and other channels still work")

	// Markers: blueA places team marker at own position; blue team sees it, red
	// sees no marker; squad-scope marker visible only to blue squad members.
	posA, ok := sim.Position(blueA)
	if !ok {
		t.Fatal("blueA position unavailable")
	}
	placeTeam := protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeEnemy, Scope: protocol.MarkerScopeTeam,
		PosX: posA[0] + 2, PosY: posA[1], PosZ: posA[2] - 2, Yaw: 0.25,
	}
	sendMarker(clients[0], placeTeam)
	waitFor(t, 2*time.Second, func() bool {
		stA, okA := cols[0].lastState()
		stB, okB := cols[2].lastState()
		if !okA || !okB || len(stA.Markers) != 1 || len(stB.Markers) != 1 {
			return false
		}
		m := stB.Markers[0]
		return m.OwnerID == blueA && m.Team == 1 && m.Type == protocol.MarkerTypeEnemy && m.Scope == protocol.MarkerScopeTeam
	}, "team marker synced to blue clients")
	waitFor(t, 2*time.Second, func() bool {
		stR, ok := cols[1].lastState()
		return ok && len(stR.Markers) == 0
	}, "red does not see blue marker")

	// Non-leader blueB places a squad marker; both squad members see 2 markers.
	posB, _ := sim.Position(blueB)
	sendMarker(clients[2], protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeAttack, Scope: protocol.MarkerScopeSquad,
		PosX: posB[0] + 1, PosY: posB[1], PosZ: posB[2] + 1, Yaw: -0.5,
	})
	waitFor(t, 2*time.Second, func() bool {
		stA, okA := cols[0].lastState()
		stB, okB := cols[2].lastState()
		if !okA || !okB || len(stA.Markers) != 2 || len(stB.Markers) != 2 {
			return false
		}
		return stA.Markers[1].OwnerID == blueB && stA.Markers[1].Scope == protocol.MarkerScopeSquad && stA.Markers[1].SquadID == "blue-1"
	}, "squad marker synced to squad members")

	// Invalid marker (out of bounds) is rejected + audited and does not disconnect.
	sendMarker(clients[0], protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeDefend, Scope: protocol.MarkerScopeTeam,
		PosX: 99999, PosY: 0, PosZ: 0,
	})
	waitFor(t, 2*time.Second, func() bool {
		return sim.MarkerRejectCounts()["invalid_position"] >= 1 &&
			cols[0].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventMarkerRejected && ev.ActorID == blueA && ev.Text == "invalid_position"
			})
	}, "marker rejection event + audit")

	// Game main channel remains healthy under social traffic: tick advances.
	tickBefore := sim.Tick()
	waitFor(t, 2*time.Second, func() bool { return sim.Tick() > tickBefore }, "room tick advances after social traffic")
}
