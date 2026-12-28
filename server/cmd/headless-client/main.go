package main

import (
	"context"
	"crypto/tls"
	"flag"
	"fmt"
	"log"
	"os"
	"time"

	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func main() {
	transport := flag.String("transport", "ws", "transport: ws or wt")
	urlFlag := flag.String("url", "", "gateway URL (default ws://localhost:8081/ws or https://localhost:4433/webtransport)")
	token := flag.String("token", os.Getenv("BATTLEBIT_ACCESS_TOKEN"), "EdDSA access token (or BATTLEBIT_ACCESS_TOKEN)")
	clientVersion := flag.String("client-version", "headless-0.1.0", "client version string")
	insecure := flag.Bool("insecure", false, "skip TLS verification (WebTransport self-signed dev certs)")
	inputs := flag.Int("inputs", 3, "number of test ClientInput frames to send")
	flag.Parse()

	if *token == "" {
		log.Fatal("-token or BATTLEBIT_ACCESS_TOKEN is required")
	}
	target := *urlFlag
	if target == "" {
		switch *transport {
		case "ws":
			target = "ws://localhost:8081/ws"
		case "wt":
			target = "https://localhost:4433/webtransport"
		default:
			log.Fatalf("unknown transport %q (use ws or wt)", *transport)
		}
	}

	opts := client.Options{
		AccessToken:   *token,
		ClientVersion: *clientVersion,
	}
	if *transport == "wt" {
		opts.TLSConfig = &tls.Config{InsecureSkipVerify: *insecure}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	var c *client.Client
	var err error
	switch *transport {
	case "ws":
		c, err = client.DialWebSocket(ctx, target, opts)
	case "wt":
		c, err = client.DialWebTransport(ctx, target, opts)
	}
	if err != nil {
		log.Fatalf("connect: %v", err)
	}
	defer c.Close()
	fmt.Printf("handshake accepted=%v transport=%s protocol=%d\n", c.Ack().Accepted, c.TransportName(), c.Ack().ProtocolVersion)

	joined := false
	for i := 0; i < *inputs; i++ {
		sendCtx, sendCancel := context.WithTimeout(context.Background(), 2*time.Second)
		err := c.SendInput(sendCtx, protocol.ClientInput{Seq: uint32(i + 1), ClientTick: uint32(i + 1), MoveZ: -1})
		sendCancel()
		if err != nil {
			log.Fatalf("send input %d: %v", i+1, err)
		}
		time.Sleep(20 * time.Millisecond)
	}

	recvCtx, recvCancel := context.WithTimeout(context.Background(), 2*time.Second)
	for !joined {
		frame, err := c.Recv(recvCtx)
		if err != nil {
			recvCancel()
			log.Fatalf("recv event: %v", err)
		}
		if protocol.MessageTypeOf(frame) != protocol.MessageEvent {
			continue
		}
		ev, err := protocol.DecodeEvent(frame)
		if err != nil {
			recvCancel()
			log.Fatalf("decode event: %v", err)
		}
		fmt.Printf("event kind=%d actor=%d\n", ev.Kind, ev.ActorID)
		if ev.Kind == protocol.EventPlayerJoined {
			joined = true
		}
	}
	recvCancel()
	fmt.Println("session ready")
}
