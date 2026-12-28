import { EventKind, type Event } from '../protocol';
import { EventFeed, eventToFeedEntry } from './event-feed';

function ev(partial: Partial<Event>): Event {
  return {
    kind: EventKind.PlayerDied,
    tick: 1,
    actorId: 0,
    targetId: 0,
    text: '',
    param1: 0,
    param2: 0,
    value: 0,
    ...partial,
  };
}

describe('EventFeed', () => {
  it('maps kill/capture/settlement/denial events into readable feed entries', () => {
    const feed = new EventFeed(4);
    feed.apply(ev({ kind: EventKind.PlayerDied, actorId: 1, targetId: 2, param1: 1, param2: 1, tick: 10 }), 1);
    feed.apply(ev({ kind: EventKind.CaptureProgress, actorId: 1, param1: 1, text: 'A', tick: 11 }));
    feed.apply(ev({ kind: EventKind.RespawnDenied, actorId: 1, text: 'cooldown', tick: 12 }));
    feed.apply(
      ev({ kind: EventKind.MatchEnded, actorId: 2, text: 'tickets_depleted', param1: 0, param2: 120, tick: 13 }),
    );
    const entries = feed.getEntries();
    expect(entries).toHaveLength(4);
    expect(entries[0]).toMatchObject({ kind: 'kill', headshot: true, important: true });
    expect(entries[0].text).toContain('你 击杀了 玩家#2');
    expect(entries[1].text).toBe('蓝队占领了据点 A');
    expect(entries[1].important).toBe(true);
    expect(entries[2].text).toContain('重生冷却中');
    expect(entries[3].text).toContain('红队获胜');
    expect(entries[3].text).toContain('票数耗尽');
  });

  it('bounds the ring and only reports local spawn events', () => {
    const feed = new EventFeed(2);
    for (let i = 0; i < 5; i += 1) {
      feed.apply(ev({ kind: EventKind.PlayerDied, actorId: 1, targetId: i + 2, tick: i }));
    }
    expect(feed.getEntries()).toHaveLength(2);
    expect(feed.getEntries()[1].tick).toBe(4);
    expect(eventToFeedEntry(ev({ kind: EventKind.PlayerSpawned, actorId: 2, text: 'base' }), 1)).toBeNull();
    const local = eventToFeedEntry(ev({ kind: EventKind.PlayerSpawned, actorId: 1, text: 'cp:A' }), 1);
    expect(local?.text).toContain('cp:A');
    feed.reset();
    expect(feed.getEntries()).toEqual([]);
  });
});
