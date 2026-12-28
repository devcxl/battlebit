package game

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/devcxl/battlebit/server/internal/matches"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

// matchReporterStats exposes reporter counters for logs/tests.
type matchReporterStats struct {
	Enqueued  uint64 `json:"enqueued"`
	Delivered uint64 `json:"delivered"`
	Retries   uint64 `json:"retries"`
	Failed    uint64 `json:"failed"`
}

// matchReporter asynchronously delivers finished match reports to the api
// service with bounded exponential-backoff retries. Submitting never blocks the
// room tick; payloads are copied and keep retrying even after the room is
// reclaimed or closed.
type matchReporter struct {
	url      string
	token    string
	attempts int
	base     time.Duration
	max      time.Duration
	client   *http.Client

	mu     sync.Mutex
	queue  []matches.MatchReport
	closed bool
	signal chan struct{}
	done   chan struct{}

	enqueued  atomic.Uint64
	delivered atomic.Uint64
	retries   atomic.Uint64
	failed    atomic.Uint64
}

func newMatchReporter(url, token string, attempts int, base, max, timeout time.Duration, client *http.Client) *matchReporter {
	if url == "" {
		return nil
	}
	if attempts <= 0 {
		attempts = 6
	}
	if base <= 0 {
		base = 100 * time.Millisecond
	}
	if max <= 0 {
		max = 2 * time.Second
	}
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	if client == nil {
		client = &http.Client{Timeout: timeout}
	}
	r := &matchReporter{
		url:      url,
		token:    servicetoken.Normalize(token),
		attempts: attempts,
		base:     base,
		max:      max,
		client:   client,
		signal:   make(chan struct{}, 1),
		done:     make(chan struct{}),
	}
	go r.loop()
	return r
}

func (r *matchReporter) Submit(report matches.MatchReport) {
	if r == nil {
		return
	}
	// Copy slices so later room state changes cannot mutate queued payloads.
	cp := report
	cp.Participants = append([]matches.ParticipantReport(nil), report.Participants...)
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		log.Printf("matchreport: reporter closed, dropping match %s", report.MatchID)
		return
	}
	r.queue = append(r.queue, cp)
	r.mu.Unlock()
	r.enqueued.Add(1)
	select {
	case r.signal <- struct{}{}:
	default:
	}
}

func (r *matchReporter) loop() {
	defer close(r.done)
	for {
		r.mu.Lock()
		if len(r.queue) == 0 {
			if r.closed {
				r.mu.Unlock()
				return
			}
			r.mu.Unlock()
			select {
			case <-r.signal:
			case <-time.After(1 * time.Second):
			}
			continue
		}
		job := r.queue[0]
		r.queue = r.queue[1:]
		r.mu.Unlock()
		r.deliver(job)
	}
}

func (r *matchReporter) deliver(report matches.MatchReport) {
	body, err := json.Marshal(report)
	if err != nil {
		r.failed.Add(1)
		log.Printf("matchreport: marshal match %s: %v", report.MatchID, err)
		return
	}
	backoff := r.base
	for attempt := 1; attempt <= r.attempts; attempt++ {
		status, retryable, err := r.post(body)
		if err == nil && !retryable {
			r.delivered.Add(1)
			log.Printf("matchreport: delivered match %s attempt=%d status=%d", report.MatchID, attempt, status)
			return
		}
		if attempt == r.attempts {
			r.failed.Add(1)
			log.Printf("matchreport: failed match %s after %d attempts: status=%d err=%v", report.MatchID, attempt, status, err)
			return
		}
		r.retries.Add(1)
		log.Printf("matchreport: retry match %s attempt=%d status=%d err=%v backoff=%s", report.MatchID, attempt, status, err, backoff)
		timer := time.NewTimer(backoff)
		<-timer.C
		backoff *= 2
		if backoff > r.max {
			backoff = r.max
		}
	}
}

func (r *matchReporter) post(body []byte) (status int, retryable bool, err error) {
	ctx, cancel := context.WithTimeout(context.Background(), r.client.Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.url, bytes.NewReader(body))
	if err != nil {
		return 0, false, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(servicetoken.Header, r.token)
	resp, err := r.client.Do(req)
	if err != nil {
		return 0, true, err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return resp.StatusCode, false, nil
	}
	if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
		return resp.StatusCode, true, fmt.Errorf("api status %d", resp.StatusCode)
	}
	return resp.StatusCode, false, fmt.Errorf("api rejected report: status %d", resp.StatusCode)
}

func (r *matchReporter) Stats() matchReporterStats {
	if r == nil {
		return matchReporterStats{}
	}
	return matchReporterStats{
		Enqueued:  r.enqueued.Load(),
		Delivered: r.delivered.Load(),
		Retries:   r.retries.Load(),
		Failed:    r.failed.Load(),
	}
}

// Close stops accepting new reports and waits for queued reports to finish
// (bounded by attempts × timeout/backoff).
func (r *matchReporter) Close() {
	if r == nil {
		return
	}
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		<-r.done
		return
	}
	r.closed = true
	r.mu.Unlock()
	select {
	case r.signal <- struct{}{}:
	default:
	}
	<-r.done
}
