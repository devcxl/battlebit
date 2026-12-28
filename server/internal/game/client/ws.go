package client

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

// DialWebSocket connects to the gateway's WebSocket fallback, performs the
// first-frame Handshake and returns an authenticated client.
func DialWebSocket(ctx context.Context, url string, opts Options) (*Client, error) {
	var dialOpts *websocket.DialOptions
	if opts.TLSConfig != nil {
		dialOpts = &websocket.DialOptions{HTTPClient: &http.Client{Transport: &http.Transport{TLSClientConfig: opts.TLSConfig}}}
	}
	conn, _, err := websocket.Dial(ctx, url, dialOpts)
	if err != nil {
		return nil, fmt.Errorf("dial websocket: %w", err)
	}

	hsCtx, cancel := timeoutContext(ctx, 5*time.Second)
	var ackFrame []byte
	err = conn.Write(hsCtx, websocket.MessageBinary, handshakeFrame(opts))
	if err == nil {
		var typ websocket.MessageType
		typ, ackFrame, err = conn.Read(hsCtx)
		if err == nil && typ != websocket.MessageBinary {
			err = errors.New("handshake ack was not binary")
		}
	}
	cancel()
	if err != nil {
		_ = conn.Close(websocket.StatusPolicyViolation, "handshake failed")
		return nil, fmt.Errorf("websocket handshake: %w", err)
	}
	ack, err := decodeAck(ackFrame, nil)
	if err != nil {
		_ = conn.Close(websocket.StatusPolicyViolation, "handshake rejected")
		return nil, err
	}
	tr := newWSClientTransport(conn)
	tr.Start(opts)
	return newClient(tr, ack, opts), nil
}

type wsClientTransport struct {
	conn     *websocket.Conn
	incoming chan inbound
	ctx      context.Context
	cancel   context.CancelFunc
	writeMu  sync.Mutex
	wg       sync.WaitGroup

	heartbeats atomic.Uint64
	bytesSent  atomic.Uint64
	bytesRecv  atomic.Uint64
	opts       Options

	closeOnce sync.Once
}

func newWSClientTransport(conn *websocket.Conn) *wsClientTransport {
	ctx, cancel := context.WithCancel(context.Background())
	return &wsClientTransport{
		conn:     conn,
		incoming: make(chan inbound, 64),
		ctx:      ctx,
		cancel:   cancel,
	}
}

func (t *wsClientTransport) Name() string { return "websocket" }

func (t *wsClientTransport) Start(opts Options) {
	t.opts = opts
	t.wg.Add(1)
	go t.readLoop()
}

func (t *wsClientTransport) Incoming() <-chan inbound { return t.incoming }
func (t *wsClientTransport) Heartbeats() uint64       { return t.heartbeats.Load() }
func (t *wsClientTransport) BytesSent() uint64        { return t.bytesSent.Load() }
func (t *wsClientTransport) BytesReceived() uint64    { return t.bytesRecv.Load() }

func (t *wsClientTransport) deliver(in inbound) bool {
	select {
	case t.incoming <- in:
		return true
	case <-t.ctx.Done():
		return false
	}
}

func (t *wsClientTransport) readLoop() {
	defer t.wg.Done()
	for {
		typ, data, err := t.conn.Read(t.ctx)
		if err != nil {
			if t.ctx.Err() == nil {
				t.deliver(inbound{err: err})
			}
			return
		}
		if typ != websocket.MessageBinary {
			t.deliver(inbound{err: errors.New("unexpected text frame from server")})
			return
		}
		t.bytesRecv.Add(uint64(len(data)))
		if len(data) == 0 {
			t.heartbeats.Add(1)
			if !t.opts.DisableAutoHeartbeat {
				ctx, cancel := context.WithTimeout(t.ctx, 2*time.Second)
				_ = t.SendDatagram(ctx, nil)
				cancel()
			}
			continue
		}
		if !t.deliver(inbound{data: data}) {
			return
		}
	}
}

func (t *wsClientTransport) SendReliable(ctx context.Context, frame []byte) error {
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	if err := t.conn.Write(ctx, websocket.MessageBinary, frame); err != nil {
		return err
	}
	t.bytesSent.Add(uint64(len(frame)))
	return nil
}

func (t *wsClientTransport) SendDatagram(ctx context.Context, frame []byte) error {
	return t.SendReliable(ctx, frame)
}

func (t *wsClientTransport) Close() error {
	t.closeOnce.Do(func() {
		t.cancel()
		_ = t.conn.Close(websocket.StatusNormalClosure, "client closed")
		t.wg.Wait()
	})
	return nil
}
