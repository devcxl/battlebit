package client

import (
	"context"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"sync"
	"sync/atomic"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/webtransport-go"
)

const reliableHeaderSize = 4

func appendReliableFrame(dst, frame []byte) []byte {
	dst = binary.BigEndian.AppendUint32(dst, uint32(len(frame)))
	return append(dst, frame...)
}

func readReliableFrame(r io.Reader) ([]byte, error) {
	var hdr [reliableHeaderSize]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	n := int(binary.BigEndian.Uint32(hdr[:]))
	if n < 0 || n > 16<<20 {
		return nil, fmt.Errorf("invalid reliable frame length %d", n)
	}
	frame := make([]byte, n)
	if _, err := io.ReadFull(r, frame); err != nil {
		return nil, err
	}
	return frame, nil
}

// DialWebTransport connects to the gateway over WebTransport (HTTP/3 UDP),
// performs the first-frame Handshake on a bidirectional stream and returns an
// authenticated client.
func DialWebTransport(ctx context.Context, url string, opts Options) (*Client, error) {
	tlsConf := opts.TLSConfig
	if tlsConf == nil {
		tlsConf = &tls.Config{}
	}
	wt := &webtransport.Transport{
		TLSClientConfig: tlsConf.Clone(),
		QUICConfig: &quic.Config{
			EnableDatagrams:                  true,
			EnableStreamResetPartialDelivery: true,
		},
	}
	rsp, sess, err := wt.Dial(ctx, url, nil)
	if err != nil {
		_ = wt.Close()
		return nil, fmt.Errorf("dial webtransport: %w", err)
	}
	if rsp != nil && (rsp.StatusCode < 200 || rsp.StatusCode >= 300) {
		_ = sess.CloseWithError(0, "bad response")
		_ = wt.Close()
		return nil, fmt.Errorf("webtransport dial status %d", rsp.StatusCode)
	}

	stream, err := sess.OpenStreamSync(ctx)
	if err != nil {
		_ = sess.CloseWithError(0, "open stream failed")
		_ = wt.Close()
		return nil, fmt.Errorf("open webtransport stream: %w", err)
	}

	deadline := time.Now().Add(5 * time.Second)
	if d, ok := ctx.Deadline(); ok {
		deadline = d
	}
	_ = stream.SetDeadline(deadline)
	frame := appendReliableFrame(nil, handshakeFrame(opts))
	if err := writeAll(stream, frame); err != nil {
		_ = sess.CloseWithError(0, "handshake write failed")
		_ = wt.Close()
		return nil, fmt.Errorf("write handshake: %w", err)
	}
	ackFrame, err := readReliableFrame(stream)
	if err != nil {
		_ = sess.CloseWithError(0, "handshake read failed")
		_ = wt.Close()
		return nil, fmt.Errorf("read handshake ack: %w", err)
	}
	_ = stream.SetDeadline(time.Time{})
	ack, err := decodeAck(ackFrame, nil)
	if err != nil {
		_ = sess.CloseWithError(0, "handshake rejected")
		_ = wt.Close()
		return nil, err
	}

	tr := newWTClientTransport(wt, sess, stream)
	tr.Start(opts)
	return newClient(tr, ack, opts), nil
}

func writeAll(w io.Writer, buf []byte) error {
	for len(buf) > 0 {
		n, err := w.Write(buf)
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
		buf = buf[n:]
	}
	return nil
}

type wtClientTransport struct {
	wt     *webtransport.Transport
	sess   *webtransport.Session
	stream *webtransport.Stream

	incoming chan inbound
	ctx      context.Context
	cancel   context.CancelFunc
	writeMu  sync.Mutex
	wg       sync.WaitGroup
	opts     Options

	heartbeats atomic.Uint64
	bytesSent  atomic.Uint64
	bytesRecv  atomic.Uint64
	closeOnce  sync.Once
}

func newWTClientTransport(wt *webtransport.Transport, sess *webtransport.Session, stream *webtransport.Stream) *wtClientTransport {
	ctx, cancel := context.WithCancel(context.Background())
	return &wtClientTransport{
		wt:       wt,
		sess:     sess,
		stream:   stream,
		incoming: make(chan inbound, 64),
		ctx:      ctx,
		cancel:   cancel,
	}
}

func (t *wtClientTransport) Name() string             { return "webtransport" }
func (t *wtClientTransport) Incoming() <-chan inbound { return t.incoming }
func (t *wtClientTransport) Heartbeats() uint64       { return t.heartbeats.Load() }
func (t *wtClientTransport) BytesSent() uint64        { return t.bytesSent.Load() }
func (t *wtClientTransport) BytesReceived() uint64    { return t.bytesRecv.Load() }

func (t *wtClientTransport) Start(opts Options) {
	t.opts = opts
	t.wg.Add(2)
	go t.reliableLoop()
	go t.datagramLoop()
}

func (t *wtClientTransport) deliver(in inbound) bool {
	select {
	case t.incoming <- in:
		return true
	case <-t.ctx.Done():
		return false
	}
}

func (t *wtClientTransport) handleHeartbeat() {
	t.heartbeats.Add(1)
	if t.opts.DisableAutoHeartbeat {
		return
	}
	ctx, cancel := context.WithTimeout(t.ctx, 2*time.Second)
	defer cancel()
	_ = t.SendDatagram(ctx, nil)
}

func (t *wtClientTransport) reliableLoop() {
	defer t.wg.Done()
	for {
		frame, err := readReliableFrame(t.stream)
		if err != nil {
			if t.ctx.Err() == nil && !errors.Is(err, io.EOF) {
				t.deliver(inbound{err: err})
			}
			return
		}
		t.bytesRecv.Add(uint64(len(frame)))
		if len(frame) == 0 {
			t.handleHeartbeat()
			continue
		}
		if !t.deliver(inbound{data: frame}) {
			return
		}
	}
}

func (t *wtClientTransport) datagramLoop() {
	defer t.wg.Done()
	for {
		data, err := t.sess.ReceiveDatagram(t.ctx)
		if err != nil {
			if t.ctx.Err() == nil {
				t.deliver(inbound{err: err})
			}
			return
		}
		t.bytesRecv.Add(uint64(len(data)))
		if len(data) == 0 {
			t.handleHeartbeat()
			continue
		}
		if !t.deliver(inbound{data: data, datagram: true}) {
			return
		}
	}
}

func (t *wtClientTransport) SendReliable(ctx context.Context, frame []byte) error {
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	if deadline, ok := ctx.Deadline(); ok {
		_ = t.stream.SetWriteDeadline(deadline)
	} else {
		_ = t.stream.SetWriteDeadline(time.Now().Add(5 * time.Second))
	}
	if err := writeAll(t.stream, appendReliableFrame(nil, frame)); err != nil {
		return err
	}
	t.bytesSent.Add(uint64(len(frame) + reliableHeaderSize))
	return nil
}

func (t *wtClientTransport) SendDatagram(ctx context.Context, frame []byte) error {
	if err := t.sess.SendDatagram(frame); err != nil {
		return err
	}
	t.bytesSent.Add(uint64(len(frame)))
	return nil
}

func (t *wtClientTransport) Close() error {
	t.closeOnce.Do(func() {
		t.cancel()
		t.stream.CancelRead(webtransport.StreamErrorCode(0))
		t.stream.CancelWrite(webtransport.StreamErrorCode(0))
		_ = t.sess.CloseWithError(0, "")
		_ = t.wt.Close()
		t.wg.Wait()
	})
	return nil
}
