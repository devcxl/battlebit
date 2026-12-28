package game_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

type voiceCollector struct {
	mu     sync.Mutex
	frames []protocol.VoiceFrame
	stop   chan struct{}
	done   chan struct{}
}

func startVoiceCollector(c *client.Client) *voiceCollector {
	col := &voiceCollector{stop: make(chan struct{}), done: make(chan struct{})}
	go func() {
		defer close(col.done)
		for {
			select {
			case <-col.stop:
				return
			default:
			}
			ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
			frame, err := c.Recv(ctx)
			cancel()
			if err != nil {
				continue
			}
			if protocol.MessageTypeOf(frame) != protocol.MessageVoice {
				continue
			}
			vf, err := protocol.DecodeVoiceFrame(frame)
			if err != nil {
				continue
			}
			col.mu.Lock()
			col.frames = append(col.frames, vf)
			col.mu.Unlock()
		}
	}()
	return col
}

func (c *voiceCollector) close() {
	close(c.stop)
	<-c.done
}

func (c *voiceCollector) countSpeaker(speaker uint16) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, f := range c.frames {
		if f.SpeakerID == speaker {
			n++
		}
	}
	return n
}

func (c *voiceCollector) hasSeq(speaker uint16, seq uint16) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, f := range c.frames {
		if f.SpeakerID == speaker && f.Seq == seq {
			return true
		}
	}
	return false
}

func voiceFrame(speaker uint16, channel protocol.VoiceChannel, seq uint16) protocol.VoiceFrame {
	return protocol.VoiceFrame{
		Channel:   channel,
		FrameType: protocol.VoiceFrameOpus,
		Seq:       seq,
		Timestamp: uint32(seq) * 960,
		SpeakerID: speaker,
		Payload:   []byte{0x11, 0x22, 0x33},
	}
}

func TestGatewayVoiceSpatialRoutingBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			ids := make([]uint32, 3)
			clients := make([]*client.Client, 3)
			for i := range clients {
				c, err := tc.dial(env, env.keys.token(t), nil)
				if err != nil {
					t.Fatalf("dial %d: %v", i, err)
				}
				defer c.Close()
				clients[i] = c
				ev := expectPlayerJoined(t, c)
				ids[i] = ev.ActorID
			}
			sim := env.srv.RoomSimulation()
			waitFor(t, 2*time.Second, func() bool { return sim.PlayerCount() == 3 }, "3 players")
			// slots alternate blue(odd), red(even), blue(odd)
			blueA, red, blueFar := ids[0], ids[1], ids[2]
			if blueA%2 != 1 || red%2 != 0 || blueFar%2 != 1 {
				t.Fatalf("unexpected team ids: %v", ids)
			}
			sim.TeleportPlayer(blueA, mapbake.Vec3{0, 0, 0}, 0, 0)
			sim.TeleportPlayer(red, mapbake.Vec3{10, 0, 0}, 0, 0)
			sim.TeleportPlayer(blueFar, mapbake.Vec3{100, 0, 0}, 0, 0)
			waitFor(t, 2*time.Second, func() bool {
				p, _ := sim.Position(blueA)
				r, _ := sim.Position(red)
				f, _ := sim.Position(blueFar)
				return p[0] == 0 && r[0] == 10 && f[0] == 100
			}, "teleport positions")

			cols := make([]*voiceCollector, 3)
			for i, c := range clients {
				cols[i] = startVoiceCollector(c)
				defer cols[i].close()
			}
			ctx := context.Background()
			send := func(c *client.Client, f protocol.VoiceFrame) {
				t.Helper()
				cctx, cancel := context.WithTimeout(ctx, time.Second)
				defer cancel()
				if err := c.SendVoice(cctx, f); err != nil {
					t.Fatalf("SendVoice: %v", err)
				}
			}

			// Spatial reaches nearby enemy and same-team ally within 25m; far player gets nothing.
			send(clients[0], voiceFrame(uint16(blueA), protocol.VoiceChannelSpatial, 1))
			waitFor(t, 2*time.Second, func() bool {
				return cols[1].hasSeq(uint16(blueA), 1) && cols[2].countSpeaker(uint16(blueA)) == 0
			}, "spatial voice to enemy in range only")
			time.Sleep(100 * time.Millisecond)
			if cols[2].countSpeaker(uint16(blueA)) != 0 {
				t.Fatalf("far player received spatial voice")
			}

			// Downed speaker can still speak.
			sim.SetPlayerVitals(blueA, 0, 0)
			waitFor(t, time.Second, func() bool {
				st, ok := sim.MedicalStateForPlayer(blueA)
				return ok && st.Downed
			}, "speaker downed")
			send(clients[0], voiceFrame(uint16(blueA), protocol.VoiceChannelSpatial, 2))
			waitFor(t, 2*time.Second, func() bool {
				return cols[1].hasSeq(uint16(blueA), 2)
			}, "downed speaker voice forwarded")

			// Forged speakerId is rejected and not forwarded.
			forged := voiceFrame(uint16(blueA), protocol.VoiceChannelSpatial, 3)
			send(clients[1], forged)
			waitFor(t, time.Second, func() bool {
				return env.srv.VoiceMetrics().DroppedForged >= 1
			}, "forged speaker drop")
			time.Sleep(100 * time.Millisecond)
			if cols[1].hasSeq(uint16(blueA), 3) || cols[0].hasSeq(uint16(blueA), 3) {
				t.Fatalf("forged frame was forwarded")
			}

			// Dead speaker is muted (give up after downed).
			cctx, cancel := context.WithTimeout(ctx, time.Second)
			if err := clients[0].SendMedicalRequest(cctx, protocol.MedicalRequest{Action: protocol.MedicalActionGiveUp, TargetID: 0}); err != nil {
				t.Fatalf("give up: %v", err)
			}
			cancel()
			waitFor(t, 2*time.Second, func() bool {
				st, ok := sim.CombatPlayerState(blueA)
				return ok && st.Dead
			}, "speaker dead")
			send(clients[0], voiceFrame(uint16(blueA), protocol.VoiceChannelSpatial, 4))
			waitFor(t, time.Second, func() bool {
				return env.srv.VoiceMetrics().DroppedDead >= 1
			}, "dead speaker drop")
			time.Sleep(100 * time.Millisecond)
			if cols[1].hasSeq(uint16(blueA), 4) {
				t.Fatalf("dead speaker frame forwarded")
			}

			// Connection stays alive after drops; input still works.
			cctx, cancel = context.WithTimeout(ctx, time.Second)
			err := clients[0].SendInput(cctx, protocol.ClientInput{Seq: 1, ClientTick: 1})
			cancel()
			if err != nil {
				t.Fatalf("SendInput after voice drops: %v", err)
			}
		})
	}
}

func TestGatewayVoiceSquadOnlyMembersAnyDistanceBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			ids := make([]uint32, 3)
			clients := make([]*client.Client, 3)
			for i := range clients {
				c, err := tc.dial(env, env.keys.token(t), nil)
				if err != nil {
					t.Fatalf("dial %d: %v", i, err)
				}
				defer c.Close()
				clients[i] = c
				ev := expectPlayerJoined(t, c)
				ids[i] = ev.ActorID
			}
			sim := env.srv.RoomSimulation()
			waitFor(t, 2*time.Second, func() bool { return sim.PlayerCount() == 3 }, "3 players")
			// Make all three blue so squad actions share a team.
			for _, id := range ids {
				if !sim.SetPlayerTeam(id, uint8(1)) {
					t.Fatalf("SetPlayerTeam(%d)", id)
				}
			}
			ctx := context.Background()
			sendSquad := func(c *client.Client, action uint32, squadID string) {
				t.Helper()
				cctx, cancel := context.WithTimeout(ctx, time.Second)
				defer cancel()
				if err := c.SendSquadRequest(cctx, protocol.SquadRequest{Action: action, SquadID: squadID}); err != nil {
					t.Fatalf("SendSquadRequest: %v", err)
				}
			}
			// A creates a squad, B joins it, C creates another squad.
			sendSquad(clients[0], protocol.SquadActionCreate, "")
			waitFor(t, 2*time.Second, func() bool {
				_, ok := sim.SquadOf(ids[0])
				return ok
			}, "squad created")
			sq, _ := sim.SquadOf(ids[0])
			sendSquad(clients[1], protocol.SquadActionJoin, sq.ID)
			waitFor(t, 2*time.Second, func() bool {
				b, ok := sim.SquadOf(ids[1])
				return ok && b.ID == sq.ID
			}, "B joined squad")
			sendSquad(clients[2], protocol.SquadActionCreate, "")
			waitFor(t, 2*time.Second, func() bool {
				c, ok := sim.SquadOf(ids[2])
				return ok && c.ID != sq.ID
			}, "C has separate squad")

			// Far apart (well beyond 25m) still reaches same-squad B only.
			sim.TeleportPlayer(ids[0], mapbake.Vec3{0, 0, 0}, 0, 0)
			sim.TeleportPlayer(ids[1], mapbake.Vec3{1500, 0, 0}, 0, 0)
			sim.TeleportPlayer(ids[2], mapbake.Vec3{1, 0, 0}, 0, 0)
			cols := make([]*voiceCollector, 3)
			for i, c := range clients {
				cols[i] = startVoiceCollector(c)
				defer cols[i].close()
			}
			send := func(c *client.Client, f protocol.VoiceFrame) {
				t.Helper()
				cctx, cancel := context.WithTimeout(ctx, time.Second)
				defer cancel()
				if err := c.SendVoice(cctx, f); err != nil {
					t.Fatalf("SendVoice: %v", err)
				}
			}
			send(clients[0], voiceFrame(uint16(ids[0]), protocol.VoiceChannelSquad, 10))
			waitFor(t, 2*time.Second, func() bool {
				return cols[1].hasSeq(uint16(ids[0]), 10)
			}, "squad voice to far member")
			time.Sleep(120 * time.Millisecond)
			if cols[2].countSpeaker(uint16(ids[0])) != 0 {
				t.Fatalf("other squad received squad voice")
			}
			// C's squad voice stays within C's own squad (no other member).
			send(clients[2], voiceFrame(uint16(ids[2]), protocol.VoiceChannelSquad, 11))
			time.Sleep(120 * time.Millisecond)
			if cols[0].countSpeaker(uint16(ids[2])) != 0 || cols[1].countSpeaker(uint16(ids[2])) != 0 {
				t.Fatalf("cross-squad isolation failed")
			}
		})
	}
}

func TestGatewayVoiceLimitsAndPayloadBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, func(cfg *game.Config) {
				cfg.Voice.RateBurst = 2
				cfg.Voice.RatePerSecond = 0.001
				cfg.Voice.MaxPayloadBytes = 32
			})
			clients := make([]*client.Client, 2)
			ids := make([]uint32, 2)
			for i := range clients {
				c, err := tc.dial(env, env.keys.token(t), nil)
				if err != nil {
					t.Fatalf("dial %d: %v", i, err)
				}
				defer c.Close()
				clients[i] = c
				ids[i] = expectPlayerJoined(t, c).ActorID
			}
			sim := env.srv.RoomSimulation()
			waitFor(t, 2*time.Second, func() bool { return sim.PlayerCount() == 2 }, "2 players")
			sim.TeleportPlayer(ids[0], mapbake.Vec3{0, 0, 0}, 0, 0)
			sim.TeleportPlayer(ids[1], mapbake.Vec3{5, 0, 0}, 0, 0)
			col := startVoiceCollector(clients[1])
			defer col.close()
			ctx := context.Background()
			// Payload over configured 32B cap is dropped.
			big := voiceFrame(uint16(ids[0]), protocol.VoiceChannelSpatial, 1)
			big.Payload = make([]byte, 40)
			cctx, cancel := context.WithTimeout(ctx, time.Second)
			if err := clients[0].SendVoice(cctx, big); err != nil {
				t.Fatalf("SendVoice big: %v", err)
			}
			cancel()
			waitFor(t, time.Second, func() bool {
				return env.srv.VoiceMetrics().DroppedPayload >= 1
			}, "payload drop")
			// Two allowed frames then rate-limited frames (no disconnect).
			for i := 0; i < 6; i++ {
				sendCtx, cancel := context.WithTimeout(ctx, time.Second)
				if err := clients[0].SendVoice(sendCtx, voiceFrame(uint16(ids[0]), protocol.VoiceChannelSpatial, uint16(10+i))); err != nil {
					t.Fatalf("SendVoice %d: %v", i, err)
				}
				cancel()
			}
			waitFor(t, time.Second, func() bool {
				return env.srv.VoiceMetrics().DroppedRateLimit >= 3
			}, "voice rate limit drops")
			waitFor(t, 2*time.Second, func() bool {
				return col.hasSeq(uint16(ids[0]), 10)
			}, "allowed voice frame forwarded")
			// Sender connection still alive and accepted by server.
			sendCtx, cancel := context.WithTimeout(ctx, time.Second)
			if err := clients[0].SendInput(sendCtx, protocol.ClientInput{Seq: 1, ClientTick: 1}); err != nil {
				t.Fatalf("SendInput after rate limit: %v", err)
			}
			cancel()
			waitFor(t, time.Second, func() bool { return env.srv.SnapshotStats().RoomInputs >= 1 }, "input after voice flood")
		})
	}
}
