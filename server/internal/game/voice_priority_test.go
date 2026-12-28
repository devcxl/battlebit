package game

import (
	"context"
	"errors"
	"testing"
)

func TestWSLowPriorityVoiceDropsWhenGameWriteBusy(t *testing.T) {
	tr := &wsTransport{limits: DefaultLimits()}
	tr.writeMu.Lock()
	err := tr.SendVoice(context.Background(), []byte{9, 0, 1})
	tr.writeMu.Unlock()
	if !errors.Is(err, errVoiceCongested) {
		t.Fatalf("SendVoice error = %v, want errVoiceCongested while game write holds the connection", err)
	}
}

func TestSessionVoiceQueueIsBoundedAndNonBlocking(t *testing.T) {
	s := &Session{voiceOut: make(chan []byte, 2)}
	frame := []byte{9, 1, 2, 3}
	if !s.enqueueVoice(frame) {
		t.Fatal("first enqueue should succeed")
	}
	if !s.enqueueVoice(frame) {
		t.Fatal("second enqueue should succeed")
	}
	if s.enqueueVoice(frame) {
		t.Fatal("third enqueue should drop when queue is full")
	}
}
