package game

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"sync"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

// GenerateSelfSignedTLSCert creates a short-lived ECDSA P-256 self-signed
// certificate suitable for local development and tests (and for the browser
// serverCertificateHashes mechanism, which requires P-256 and <=14 days).
func GenerateSelfSignedTLSCert() (tls.Certificate, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, fmt.Errorf("generate cert key: %w", err)
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	if err != nil {
		return tls.Certificate{}, fmt.Errorf("generate serial: %w", err)
	}
	now := time.Now().UTC()
	tmpl := x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "localhost"},
		NotBefore:             now.Add(-time.Hour),
		NotAfter:              now.Add(7 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		DNSNames:              []string{"localhost"},
		IPAddresses:           []net.IP{net.IPv4(127, 0, 0, 1), net.ParseIP("::1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, fmt.Errorf("create certificate: %w", err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, nil
}

// wtTransport adapts a WebTransport session's handshake bidirectional stream
// (reliable, length-prefixed) and datagrams to the session transport
// interface.
type wtTransport struct {
	sess   *webtransport.Session
	stream *webtransport.Stream
	limits Limits

	incoming chan inbound
	ctx      context.Context
	cancel   context.CancelFunc
	writeMu  sync.Mutex
	wg       sync.WaitGroup
	readDone chan struct{}
	started  bool

	closeOnce sync.Once
}

func newWTTransport(sess *webtransport.Session, stream *webtransport.Stream, limits Limits) *wtTransport {
	ctx, cancel := context.WithCancel(context.Background())
	return &wtTransport{
		sess:     sess,
		stream:   stream,
		limits:   limits,
		incoming: make(chan inbound, 64),
		ctx:      ctx,
		cancel:   cancel,
		readDone: make(chan struct{}),
	}
}

func (t *wtTransport) Name() string             { return "webtransport" }
func (t *wtTransport) SupportsDatagrams() bool  { return true }
func (t *wtTransport) Incoming() <-chan inbound { return t.incoming }

func (t *wtTransport) Start() {
	t.started = true
	t.wg.Add(2)
	go t.reliableLoop()
	go t.datagramLoop()
}

func (t *wtTransport) deliver(in inbound) bool {
	select {
	case t.incoming <- in:
		return true
	case <-t.ctx.Done():
		return false
	}
}

func (t *wtTransport) reliableLoop() {
	defer t.wg.Done()
	defer close(t.readDone)
	for {
		frame, err := readReliableFrame(t.stream, t.limits.MaxReliableMessage)
		if err != nil {
			if t.ctx.Err() == nil {
				if errors.Is(err, errMessageTooLarge) {
					t.deliver(inbound{err: err})
				} else if !errors.Is(err, io.EOF) {
					t.deliver(inbound{err: err})
				}
			}
			return
		}
		if !t.deliver(inbound{data: frame}) {
			return
		}
	}
}

func (t *wtTransport) datagramLoop() {
	defer t.wg.Done()
	for {
		data, err := t.sess.ReceiveDatagram(t.ctx)
		if err != nil {
			if t.ctx.Err() == nil {
				t.deliver(inbound{err: err})
			}
			return
		}
		if len(data) > t.limits.MaxDatagramMessage {
			t.deliver(inbound{err: fmt.Errorf("%w: datagram length %d exceeds max %d", errMessageTooLarge, len(data), t.limits.MaxDatagramMessage)})
			return
		}
		if !t.deliver(inbound{data: data, datagram: true}) {
			return
		}
	}
}

func (t *wtTransport) SendReliable(ctx context.Context, frame []byte) error {
	if len(frame) > t.limits.MaxReliableMessage {
		return fmt.Errorf("%w: frame length %d exceeds max %d", errMessageTooLarge, len(frame), t.limits.MaxReliableMessage)
	}
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	if deadline, ok := ctx.Deadline(); ok {
		_ = t.stream.SetWriteDeadline(deadline)
	} else {
		_ = t.stream.SetWriteDeadline(time.Now().Add(5 * time.Second))
	}
	buf := appendReliableFrame(make([]byte, 0, reliableHeaderSize+len(frame)), frame)
	for len(buf) > 0 {
		n, err := t.stream.Write(buf)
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

func (t *wtTransport) SendDatagram(ctx context.Context, frame []byte) error {
	if len(frame) > t.limits.MaxDatagramMessage {
		return fmt.Errorf("%w: datagram length %d exceeds max %d", errMessageTooLarge, len(frame), t.limits.MaxDatagramMessage)
	}
	return t.sess.SendDatagram(frame)
}

// SendVoice forwards a voice frame as a best-effort WebTransport datagram.
func (t *wtTransport) SendVoice(ctx context.Context, frame []byte) error {
	return t.SendDatagram(ctx, frame)
}

// CloseGraceful half-closes the reliable stream and waits briefly so buffered
// frames (handshake rejection or Error messages) reach the peer before the
// session is torn down.
func (t *wtTransport) CloseGraceful(timeout time.Duration) error {
	t.writeMu.Lock()
	_ = t.stream.Close()
	t.writeMu.Unlock()
	if t.started {
		select {
		case <-t.readDone:
		case <-time.After(timeout):
		}
	} else {
		time.Sleep(timeout)
	}
	return t.Close()
}

func (t *wtTransport) Close() error {
	t.closeOnce.Do(func() {
		t.cancel()
		t.stream.CancelRead(webtransport.StreamErrorCode(0))
		t.stream.CancelWrite(webtransport.StreamErrorCode(0))
		_ = t.sess.CloseWithError(0, "")
		t.wg.Wait()
	})
	return nil
}

func (s *Server) handleWebTransport(w http.ResponseWriter, r *http.Request, wt *webtransport.Server) {
	sess, err := wt.Upgrade(w, r)
	if err != nil {
		http.Error(w, "webtransport upgrade failed", http.StatusBadRequest)
		return
	}

	acceptCtx, cancel := context.WithTimeout(context.Background(), s.cfg.HandshakeTimeout)
	stream, err := sess.AcceptStream(acceptCtx)
	cancel()
	if err != nil {
		_ = sess.CloseWithError(0, "handshake stream timeout")
		return
	}

	_ = stream.SetReadDeadline(time.Now().Add(s.cfg.HandshakeTimeout))
	first, err := readReliableFrame(stream, s.cfg.Limits.MaxReliableMessage)
	if err != nil {
		tr := newWTTransport(sess, stream, s.cfg.Limits)
		if errors.Is(err, errMessageTooLarge) {
			ctx, cancel := context.WithTimeout(context.Background(), s.cfg.WriteTimeout)
			_ = tr.SendReliable(ctx, protocol.EncodeErrorMessage(protocol.ErrorMessage{Code: protocol.ErrorMessageTooLarge, Message: "handshake frame too large"}))
			cancel()
		}
		_ = tr.Close()
		return
	}
	_ = stream.SetReadDeadline(time.Time{})

	tr := newWTTransport(sess, stream, s.cfg.Limits)
	sessEntity, ok := s.acceptHandshake(tr, first)
	if !ok {
		_ = tr.CloseGraceful(100 * time.Millisecond)
		return
	}
	s.runSession(sessEntity)
}
