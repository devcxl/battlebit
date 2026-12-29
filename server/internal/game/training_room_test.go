package game_test

import (
	"errors"
	"testing"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

// TestTrainingRoomIsLazyAndSeparateFromOfficialPool verifies the optional
// training-400m room requested by clients through room id "training":
// it is created on demand, reports the training map in the handshake, fills
// with practice bots, is listed for the lobby, and never receives quick-join
// players from the official conquest-256 pool.
func TestTrainingRoomIsLazyAndSeparateFromOfficialPool(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool = game.DefaultConquest256RoomPoolConfig()
	})

	// Only the official saltline-2km room exists before anyone asks for training.
	before := fetchRooms(t, env)
	if len(before.Rooms) != 1 || before.Rooms[0].ID != "room-1" || before.Rooms[0].Map != "saltline-2km" {
		t.Fatalf("initial rooms = %+v, want only official room-1", before.Rooms)
	}

	official, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial official: %v", err)
	}
	defer official.Close()
	expectPlayerJoined(t, official)
	if official.Ack().RoomID != "room-1" || official.Ack().MapID != "saltline-2km" {
		t.Fatalf("official ack = %+v, want room-1/saltline-2km", official.Ack())
	}

	training, err := env.dialWS(env.keys.token(t), func(o *client.Options) {
		o.RoomID = game.TrainingRoomID
	})
	if err != nil {
		t.Fatalf("dial training: %v", err)
	}
	defer training.Close()
	expectPlayerJoined(t, training)
	if training.Ack().RoomID != game.TrainingRoomID || training.Ack().Queued ||
		training.Ack().MapID != "training-400m" {
		t.Fatalf("training ack = %+v, want training/training-400m", training.Ack())
	}

	// Lobby/ops room list now includes the training room alongside official room-1,
	// with training map metadata and practice bots (2 per team, human yields one).
	waitFor(t, 2e9, func() bool {
		rs := fetchRooms(t, env)
		if len(rs.Rooms) != 2 {
			return false
		}
		for _, r := range rs.Rooms {
			if r.ID == game.TrainingRoomID {
				return r.Map == "training-400m" && r.Mode == "conquest" && r.MaxPlayers == 8 &&
					r.Players == 1 && r.Bots == 3
			}
		}
		return false
	}, "training room listed with bots")

	// Quick-join still goes to official room-1, never into the training room.
	quick, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial quick join: %v", err)
	}
	defer quick.Close()
	expectPlayerJoined(t, quick)
	if quick.Ack().RoomID != "room-1" || quick.Ack().MapID != "saltline-2km" {
		t.Fatalf("quick join ack = %+v, want official room-1", quick.Ack())
	}
}

// TestTrainingRoomCanBeDisabled ensures the training room stays optional.
func TestTrainingRoomCanBeDisabled(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool = game.DefaultConquest256RoomPoolConfig()
		cfg.RoomPool.Training = game.RoomTemplate{}
	})
	_, err := env.dialWS(env.keys.token(t), func(o *client.Options) {
		o.RoomID = game.TrainingRoomID
	})
	if err == nil {
		t.Fatal("expected RoomNotFound when training room is disabled")
	}
	var hs *client.HandshakeError
	if !errors.As(err, &hs) || hs.Ack.ErrorCode != protocol.ErrorRoomNotFound {
		t.Fatalf("error = %v, want RoomNotFound HandshakeError", err)
	}
	if rs := fetchRooms(t, env); len(rs.Rooms) != 1 {
		t.Fatalf("rooms = %+v, want only official room-1", rs.Rooms)
	}
}
