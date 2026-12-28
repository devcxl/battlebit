package game_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

type roomsResponse struct {
	Rooms []struct {
		ID         string `json:"id"`
		Map        string `json:"map"`
		Mode       string `json:"mode"`
		Players    int    `json:"players"`
		MaxPlayers int    `json:"maxPlayers"`
		Status     string `json:"status"`
		Queue      int    `json:"queue"`
		Bots       int    `json:"bots"`
	} `json:"rooms"`
}

func fetchRooms(t *testing.T, env *testEnv) roomsResponse {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/internal/rooms", nil)
	req.Header.Set(servicetoken.Header, servicetoken.DefaultDevToken)
	rec := httptest.NewRecorder()
	env.srv.Router().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("rooms status = %d body=%s", rec.Code, rec.Body.String())
	}
	var out roomsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode rooms: %v", err)
	}
	return out
}

func waitRoomAssigned(t *testing.T, c *client.Client) string {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		if time.Now().After(deadline) {
			t.Fatal("timeout waiting for RoomAssigned event")
		}
		frame, err := recvFrame(t, c, 500*time.Millisecond)
		if err != nil {
			t.Fatalf("recv room assigned: %v", err)
		}
		if protocol.MessageTypeOf(frame) != protocol.MessageEvent {
			continue
		}
		ev, err := protocol.DecodeEvent(frame)
		if err != nil {
			t.Fatalf("decode event: %v", err)
		}
		if ev.Kind == protocol.EventRoomAssigned {
			return ev.Text
		}
	}
}

func TestOfficialRoomPresets(t *testing.T) {
	debug := game.DefaultRoomPoolConfig()
	if debug.Template.Map != "training-400m" || debug.Template.Mode != "conquest" || debug.Template.MaxPlayers != 32 {
		t.Fatalf("unexpected debug preset: %+v", debug.Template)
	}
	conquest, err := game.RoomPoolConfigForPreset(game.RoomPresetConquest256)
	if err != nil {
		t.Fatalf("conquest preset: %v", err)
	}
	if conquest.Template.Map != "saltline-2km" || conquest.Template.Mode != "conquest-256" ||
		conquest.Template.MaxPlayers != 256 || conquest.Template.FullPolicy != game.FullPolicyNewRoom {
		t.Fatalf("unexpected conquest-256 preset: %+v", conquest.Template)
	}
	if _, err := game.RoomPoolConfigForPreset("missing"); err == nil {
		t.Fatal("expected error for unknown preset")
	}
}

func TestConquest256RoomConfigUsesSaltlineMap(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool = game.DefaultConquest256RoomPoolConfig()
	})

	rooms := fetchRooms(t, env)
	if len(rooms.Rooms) != 1 {
		t.Fatalf("rooms = %+v, want 1 initial room", rooms.Rooms)
	}
	r := rooms.Rooms[0]
	if r.ID != "room-1" || r.Map != "saltline-2km" || r.Mode != "conquest-256" ||
		r.MaxPlayers != 256 || r.Status != "empty" {
		t.Fatalf("unexpected 256 room info: %+v", r)
	}

	sim := env.srv.RoomSimulation()
	if sim == nil {
		t.Fatal("missing room simulation")
	}
	world := sim.World()
	if world.MapID() != "saltline-2km" || world.Size() != 2048 || world.PlayableSize() != 1536 {
		t.Fatalf("world = map %s size %v playable %v", world.MapID(), world.Size(), world.PlayableSize())
	}
	if len(world.ControlPoints()) != 5 || len(world.SpawnZones()) != 2 || len(world.VehicleSpawns()) != 8 {
		t.Fatalf("world metadata incomplete: cps=%d spawns=%d vehicles=%d",
			len(world.ControlPoints()), len(world.SpawnZones()), len(world.VehicleSpawns()))
	}
	id, err := sim.Join()
	if err != nil {
		t.Fatalf("join simulation: %v", err)
	}
	pos, ok := sim.Position(id)
	if !ok {
		t.Fatal("missing simulated player position")
	}
	if pos[0] < -768 || pos[0] > 768 || pos[2] < -768 || pos[2] > 768 {
		t.Fatalf("spawn position %v outside 1536m playable area", pos)
	}
	sim.Leave(id)

	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.Close()
	if c.Ack().RoomID != "room-1" || c.Ack().Queued || c.Ack().MapID != "saltline-2km" {
		t.Fatalf("ack = %+v, want assigned room-1 on saltline-2km", c.Ack())
	}
	expectPlayerJoined(t, c)
	waitFor(t, time.Second, func() bool {
		rs := fetchRooms(t, env)
		return len(rs.Rooms) == 1 && rs.Rooms[0].Players == 1 && rs.Rooms[0].Status == "open"
	}, "256 room accepts a player")
}

func TestOfficialRoomListAndJoinSpecificRoom(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool.Template.MaxPlayers = 4
		cfg.RoomPool.Template.Map = "training-400m"
		cfg.RoomPool.Template.Mode = "conquest"
	})

	rooms := fetchRooms(t, env)
	if len(rooms.Rooms) != 1 {
		t.Fatalf("rooms = %+v, want 1 initial room", rooms.Rooms)
	}
	r := rooms.Rooms[0]
	if r.ID != "room-1" || r.Map != "training-400m" || r.Mode != "conquest" || r.MaxPlayers != 4 || r.Status != "empty" || r.Queue != 0 {
		t.Fatalf("unexpected room info: %+v", r)
	}

	// Unknown room id is rejected with RoomNotFound.
	_, err := env.dialWS(env.keys.token(t), func(o *client.Options) {
		o.RoomID = "missing-room"
	})
	if err == nil {
		t.Fatal("expected RoomNotFound rejection")
	}
	hsErr, ok := err.(*client.HandshakeError)
	if !ok || hsErr.Ack.ErrorCode != protocol.ErrorRoomNotFound {
		t.Fatalf("error = %v, want RoomNotFound HandshakeError", err)
	}

	c, err := env.dialWS(env.keys.token(t), func(o *client.Options) {
		o.RoomID = "room-1"
	})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.Close()
	if c.Ack().RoomID != "room-1" || c.Ack().Queued || c.Ack().MapID != "training-400m" {
		t.Fatalf("ack = %+v, want assigned room-1 on training-400m", c.Ack())
	}
	expectPlayerJoined(t, c)
	waitFor(t, time.Second, func() bool {
		rs := fetchRooms(t, env)
		return len(rs.Rooms) == 1 && rs.Rooms[0].Players == 1 && rs.Rooms[0].Status == "open"
	}, "room list reflects joined player")
}

func TestQueuePolicyAndEmptyRoomReclaim(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool.Template.MaxPlayers = 2
		cfg.RoomPool.Template.FullPolicy = game.FullPolicyQueue
		cfg.RoomPool.Template.EmptyReclaimDelay = 350 * time.Millisecond
		cfg.RoomPool.ReclaimCheckInterval = 20 * time.Millisecond
	})

	c1, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial c1: %v", err)
	}
	defer c1.Close()
	expectPlayerJoined(t, c1)
	c2, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial c2: %v", err)
	}
	defer c2.Close()
	expectPlayerJoined(t, c2)

	// Third player is queued.
	c3, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial c3: %v", err)
	}
	defer c3.Close()
	if !c3.Ack().Queued || c3.Ack().QueuePosition != 1 || c3.Ack().RoomID != "" {
		t.Fatalf("c3 ack = %+v, want queued position 1", c3.Ack())
	}
	waitFor(t, time.Second, func() bool {
		rs := fetchRooms(t, env)
		return len(rs.Rooms) == 1 && rs.Rooms[0].Players == 2 && rs.Rooms[0].Status == "full" && rs.Rooms[0].Queue == 1
	}, "full room with queue 1")

	// Closing one member promotes the queued player into the same room.
	if err := c1.Close(); err != nil {
		t.Fatalf("close c1: %v", err)
	}
	assigned := waitRoomAssigned(t, c3)
	if assigned != "room-1" {
		t.Fatalf("assigned room = %q, want room-1", assigned)
	}
	expectPlayerJoined(t, c3)
	waitFor(t, time.Second, func() bool {
		rs := fetchRooms(t, env)
		return len(rs.Rooms) == 1 && rs.Rooms[0].Players == 2 && rs.Rooms[0].Queue == 0
	}, "queue promoted without overfill")

	// Close remaining sessions, then the empty room is reclaimed and removed
	// from the list.
	if err := c2.Close(); err != nil {
		t.Fatalf("close c2: %v", err)
	}
	if err := c3.Close(); err != nil {
		t.Fatalf("close c3: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		return len(fetchRooms(t, env).Rooms) == 0
	}, "empty room reclaimed")

	// A later join lazily creates a new official room.
	c4, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial c4: %v", err)
	}
	defer c4.Close()
	if c4.Ack().RoomID != "room-2" {
		t.Fatalf("c4 ack = %+v, want room-2", c4.Ack())
	}
	expectPlayerJoined(t, c4)
}

func TestNewRoomPolicyExpandsThenQueues(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool.Template.MaxPlayers = 2
		cfg.RoomPool.Template.FullPolicy = game.FullPolicyNewRoom
		cfg.RoomPool.Template.MaxRooms = 2
		cfg.RoomPool.Template.EmptyReclaimDelay = 350 * time.Millisecond
		cfg.RoomPool.ReclaimCheckInterval = 20 * time.Millisecond
	})

	var clients []*client.Client
	dial := func() *client.Client {
		c, err := env.dialWS(env.keys.token(t), nil)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		clients = append(clients, c)
		return c
	}
	t.Cleanup(func() {
		for _, c := range clients {
			_ = c.Close()
		}
	})

	c1 := dial()
	expectPlayerJoined(t, c1)
	c2 := dial()
	expectPlayerJoined(t, c2)
	if c1.Ack().RoomID != "room-1" || c2.Ack().RoomID != "room-1" {
		t.Fatalf("first two acks = %+v, %+v; want room-1", c1.Ack(), c2.Ack())
	}
	// Room-1 is full; third opens room-2.
	c3 := dial()
	expectPlayerJoined(t, c3)
	if c3.Ack().Queued || c3.Ack().RoomID != "room-2" {
		t.Fatalf("c3 ack = %+v, want room-2", c3.Ack())
	}
	c4 := dial()
	expectPlayerJoined(t, c4)
	if c4.Ack().RoomID != "room-2" {
		t.Fatalf("c4 ack = %+v, want room-2", c4.Ack())
	}
	// Both rooms full and MaxRooms=2 reached -> queue.
	c5 := dial()
	if !c5.Ack().Queued || c5.Ack().QueuePosition != 1 {
		t.Fatalf("c5 ack = %+v, want queued", c5.Ack())
	}
	waitFor(t, time.Second, func() bool {
		rs := fetchRooms(t, env)
		if len(rs.Rooms) != 2 {
			return false
		}
		for _, r := range rs.Rooms {
			if r.Players != 2 || r.Status != "full" {
				return false
			}
		}
		return rs.Rooms[0].Queue == 1
	}, "two full rooms with queued player")

	for _, c := range clients {
		_ = c.Close()
	}
	waitFor(t, 2*time.Second, func() bool {
		return len(fetchRooms(t, env).Rooms) == 0
	}, "both empty rooms reclaimed")
}

func TestConcurrentJoinsRespectCapacityAndQueue(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.MaxSessions = 64
		cfg.RoomPool.Template.MaxPlayers = 32
		cfg.RoomPool.Template.FullPolicy = game.FullPolicyQueue
		cfg.RoomPool.Template.EmptyReclaimDelay = 350 * time.Millisecond
		cfg.RoomPool.ReclaimCheckInterval = 20 * time.Millisecond
	})

	const total = 40
	clients := make([]*client.Client, total)
	errs := make([]error, total)
	var wg sync.WaitGroup
	for i := 0; i < total; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			opts := client.Options{AccessToken: env.keys.token(t), ClientVersion: "concurrent-test"}
			c, err := client.DialWebSocket(ctx, env.wsURL, opts)
			if err != nil {
				errs[idx] = err
				return
			}
			clients[idx] = c
		}(i)
	}
	wg.Wait()

	assigned, queued := 0, 0
	for i, err := range errs {
		if err != nil {
			t.Fatalf("client %d dial: %v", i, err)
		}
		if clients[i] == nil {
			t.Fatalf("client %d nil", i)
		}
		ack := clients[i].Ack()
		if ack.Queued {
			queued++
		} else if ack.RoomID == "room-1" {
			assigned++
		} else {
			t.Fatalf("client %d unexpected ack %+v", i, ack)
		}
	}
	if assigned != 32 || queued != 8 {
		t.Fatalf("assigned=%d queued=%d, want 32/8", assigned, queued)
	}
	rooms := fetchRooms(t, env)
	if len(rooms.Rooms) != 1 || rooms.Rooms[0].Players != 32 || rooms.Rooms[0].MaxPlayers != 32 ||
		rooms.Rooms[0].Status != "full" || rooms.Rooms[0].Queue != 8 {
		t.Fatalf("unexpected rooms after concurrent join: %+v", rooms.Rooms)
	}

	// Close 8 assigned clients; queued clients must be promoted and the room
	// must never exceed maxPlayers.
	closed := 0
	for _, c := range clients {
		if c.Ack().Queued {
			continue
		}
		_ = c.Close()
		closed++
		if closed == 8 {
			break
		}
	}
	waitFor(t, 3*time.Second, func() bool {
		rs := fetchRooms(t, env)
		return len(rs.Rooms) == 1 && rs.Rooms[0].Players == 32 && rs.Rooms[0].Queue == 0
	}, "queued clients promoted after releases")
	for _, r := range fetchRooms(t, env).Rooms {
		if r.Players > r.MaxPlayers {
			t.Fatalf("room over capacity: %+v", r)
		}
	}

	for _, c := range clients {
		_ = c.Close()
	}
	waitFor(t, 3*time.Second, func() bool {
		st := env.srv.SnapshotStats()
		return st.ActiveSessions == 0 && st.RoomPlayers == 0
	}, "all sessions cleaned up")
	waitFor(t, 2*time.Second, func() bool {
		return len(fetchRooms(t, env).Rooms) == 0
	}, "room reclaimed after concurrent test")
	if got := fmt.Sprintf("%d", env.srv.SnapshotStats().TotalAccepted); got == "0" {
		t.Fatal("no sessions accepted")
	}
}
