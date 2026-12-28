// Package client provides a headless Go client for the game gateway. It
// supports both WebTransport (reliable stream + datagrams) and the WebSocket
// fallback, authenticating with the first Handshake frame exactly like a
// browser client.
package client

import (
	"context"
	"crypto/tls"
	"fmt"
	"time"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

// Options configures a headless client connection.
type Options struct {
	// AccessToken is the EdDSA JWT placed in the Handshake frame.
	AccessToken string
	// ClientVersion is the client release string (e.g. "0.2.0").
	ClientVersion string
	// RoomID optionally requests a specific official room; empty joins any
	// available room (or the queue when full).
	RoomID string
	// Loadout optionally selects a five-class loadout in the Handshake.
	Loadout protocol.LoadoutRequest
	// ProtocolVersion overrides the handshake protocol version; 0 uses the
	// build's current protocol.ProtocolVersion.
	ProtocolVersion uint32
	// TLSConfig is used for WebTransport (HTTP/3 requires TLS). For local
	// self-signed tests set InsecureSkipVerify or RootCAs.
	TLSConfig *tls.Config
	// DisableAutoHeartbeat disables automatic replies to server heartbeat
	// frames (useful for testing idle timeout).
	DisableAutoHeartbeat bool
}

type inbound struct {
	data     []byte
	datagram bool
	err      error
}

type clientTransport interface {
	Name() string
	SendReliable(ctx context.Context, frame []byte) error
	SendDatagram(ctx context.Context, frame []byte) error
	Incoming() <-chan inbound
	Heartbeats() uint64
	BytesSent() uint64
	BytesReceived() uint64
	Start(opts Options)
	Close() error
}

// HandshakeError is returned when the server rejects the handshake (wrong
// protocol version, missing/invalid/expired token, server full, ...).
type HandshakeError struct {
	Ack protocol.HandshakeAck
	Err error
}

func (e *HandshakeError) Error() string {
	if e.Err != nil {
		return fmt.Sprintf("handshake rejected: code=%d protocol=%d: %s (%v)", e.Ack.ErrorCode, e.Ack.ProtocolVersion, e.Ack.Message, e.Err)
	}
	return fmt.Sprintf("handshake rejected: code=%d protocol=%d: %s", e.Ack.ErrorCode, e.Ack.ProtocolVersion, e.Ack.Message)
}

func (e *HandshakeError) Unwrap() error { return e.Err }

// Client is an authenticated game gateway session.
type Client struct {
	tr   clientTransport
	ack  protocol.HandshakeAck
	opts Options
}

func newClient(tr clientTransport, ack protocol.HandshakeAck, opts Options) *Client {
	return &Client{tr: tr, ack: ack, opts: opts}
}

// Ack returns the server's accepted HandshakeAck.
func (c *Client) Ack() protocol.HandshakeAck { return c.ack }

// TransportName returns "webtransport" or "websocket".
func (c *Client) TransportName() string { return c.tr.Name() }

// HeartbeatsReceived returns the number of server heartbeat frames received.
func (c *Client) HeartbeatsReceived() uint64 { return c.tr.Heartbeats() }

// BytesSent returns the number of protocol frame bytes sent by this client.
func (c *Client) BytesSent() uint64 { return c.tr.BytesSent() }

// BytesReceived returns the number of protocol frame bytes received by this client.
func (c *Client) BytesReceived() uint64 { return c.tr.BytesReceived() }

// SendInput sends a ClientInput frame: datagram on WebTransport, binary
// message on WebSocket.
func (c *Client) SendInput(ctx context.Context, in protocol.ClientInput) error {
	return c.tr.SendDatagram(ctx, protocol.EncodeInput(in))
}

// SendSnapshotAck confirms a decoded snapshot baseline (and optionally
// requests a fresh keyframe) on the reliable channel.
func (c *Client) SendSnapshotAck(ctx context.Context, ack protocol.SnapshotAck) error {
	return c.tr.SendReliable(ctx, protocol.EncodeSnapshotAck(ack))
}

// SendRespawnRequest requests a respawn at the chosen spawn point id (T14).
func (c *Client) SendRespawnRequest(ctx context.Context, req protocol.RespawnRequest) error {
	return c.tr.SendReliable(ctx, protocol.EncodeRespawnRequest(req))
}

// SendLoadoutRequest requests a class/loadout selection (T17).
func (c *Client) SendLoadoutRequest(ctx context.Context, req protocol.LoadoutRequest) error {
	return c.tr.SendReliable(ctx, protocol.EncodeLoadoutRequest(req))
}

// SendSquadRequest sends a create/join/auto/leave squad request (T27).
func (c *Client) SendSquadRequest(ctx context.Context, req protocol.SquadRequest) error {
	return c.tr.SendReliable(ctx, protocol.EncodeSquadRequest(req))
}

// SendBeaconRequest sends a T28 squad spawn beacon placement request.
func (c *Client) SendBeaconRequest(ctx context.Context, req protocol.BeaconRequest) error {
	return c.SendReliable(ctx, protocol.EncodeBeaconRequest(req))
}

// SendMedicalRequest sends a T20 medical/downed/revive action request.
func (c *Client) SendMedicalRequest(ctx context.Context, req protocol.MedicalRequest) error {
	return c.tr.SendReliable(ctx, protocol.EncodeMedicalRequest(req))
}

// SendVehicleCommand requests a vehicle enter/exit/seat switch (T30).
func (c *Client) SendVehicleCommand(ctx context.Context, cmd protocol.VehicleCommand) error {
	return c.tr.SendReliable(ctx, protocol.EncodeVehicleCommand(cmd))
}

// SendToolCommand sends an engineer tool command (variant select / repair).
func (c *Client) SendToolCommand(ctx context.Context, cmd protocol.ToolCommand) error {
	return c.tr.SendReliable(ctx, protocol.EncodeToolCommand(cmd))
}

// SendPlaceablesCommand requests a placeable place/detonate/repair action (T24).
func (c *Client) SendPlaceablesCommand(ctx context.Context, cmd protocol.PlaceablesCommand) error {
	return c.tr.SendReliable(ctx, protocol.EncodePlaceablesCommand(cmd))
}

// SendSpecialCommand requests a T25 special equipment action.
func (c *Client) SendSpecialCommand(ctx context.Context, cmd protocol.SpecialCommand) error {
	return c.tr.SendReliable(ctx, protocol.EncodeSpecialCommand(cmd))
}

// SendReconCommand requests a T26 Recon Air Drone action.
func (c *Client) SendReconCommand(ctx context.Context, cmd protocol.ReconCommand) error {
	return c.tr.SendReliable(ctx, protocol.EncodeReconCommand(cmd))
}

// SendChatSend sends a text chat message request (T29).
func (c *Client) SendChatSend(ctx context.Context, req protocol.ChatSend) error {
	return c.tr.SendReliable(ctx, protocol.EncodeChatSend(req))
}

// SendMarkerRequest sends a marker place/delete request (T29).
func (c *Client) SendMarkerRequest(ctx context.Context, req protocol.MarkerRequest) error {
	return c.tr.SendReliable(ctx, protocol.EncodeMarkerRequest(req))
}

// SendVoice sends one VoiceFrame as a WebTransport datagram (or a binary WS
// message on the fallback). The server validates SpeakerID matches the session.
func (c *Client) SendVoice(ctx context.Context, frame protocol.VoiceFrame) error {
	raw, err := protocol.EncodeVoiceFrame(frame)
	if err != nil {
		return err
	}
	return c.tr.SendDatagram(ctx, raw)
}

// SendReliable sends a raw protocol frame on the reliable channel.
func (c *Client) SendReliable(ctx context.Context, frame []byte) error {
	return c.tr.SendReliable(ctx, frame)
}

// SendDatagram sends a raw protocol frame using the transport's datagram
// path (WebTransport datagram or WebSocket binary message).
func (c *Client) SendDatagram(ctx context.Context, frame []byte) error {
	return c.tr.SendDatagram(ctx, frame)
}

// Recv returns the next application frame from the server (reliable or
// datagram). Heartbeat frames are handled transparently and not returned.
func (c *Client) Recv(ctx context.Context) ([]byte, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case in := <-c.tr.Incoming():
		if in.err != nil {
			return nil, in.err
		}
		return in.data, nil
	}
}

// Close closes the client session and releases resources.
func (c *Client) Close() error {
	return c.tr.Close()
}

func handshakeFrame(opts Options) []byte {
	version := opts.ProtocolVersion
	if version == 0 {
		version = protocol.ProtocolVersion
	}
	return protocol.EncodeHandshake(protocol.Handshake{
		Version:       version,
		AccessToken:   opts.AccessToken,
		ClientVersion: opts.ClientVersion,
		RoomID:        opts.RoomID,
		ClassID:       opts.Loadout.ClassID,
		Primary:       opts.Loadout.Primary,
		Secondary:     opts.Loadout.Secondary,
		Gadget:        opts.Loadout.Gadget,
		Armor:         opts.Loadout.Armor,
		Attachments:   opts.Loadout.Attachments,
	})
}

func decodeAck(frame []byte, err error) (protocol.HandshakeAck, error) {
	if err != nil {
		return protocol.HandshakeAck{}, err
	}
	ack, err := protocol.DecodeHandshakeAck(frame)
	if err != nil {
		return protocol.HandshakeAck{}, fmt.Errorf("decode handshake ack: %w", err)
	}
	if !ack.Accepted {
		return ack, &HandshakeError{Ack: ack}
	}
	return ack, nil
}

func timeoutContext(parent context.Context, d time.Duration) (context.Context, context.CancelFunc) {
	if deadline, ok := parent.Deadline(); ok {
		return context.WithDeadline(context.Background(), deadline)
	}
	return context.WithTimeout(context.Background(), d)
}
