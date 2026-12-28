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

  it('maps squad membership, leader change and denial events', () => {
    const joined = eventToFeedEntry(
      ev({ kind: EventKind.SquadJoined, actorId: 3, text: 'blue-1', param1: 1, tick: 20 }),
      3,
    );
    expect(joined?.kind).toBe('squad');
    expect(joined?.important).toBe(true);
    expect(joined?.text).toContain('你 加入了小队 blue-1');

    const left = eventToFeedEntry(
      ev({ kind: EventKind.SquadLeft, actorId: 3, text: 'blue-1', param2: 1, tick: 21 }),
      3,
    );
    expect(left?.text).toContain('小队解散');

    const leader = eventToFeedEntry(
      ev({ kind: EventKind.SquadLeaderChanged, actorId: 5, targetId: 1, text: 'blue-1', tick: 22 }),
      1,
    );
    expect(leader?.important).toBe(true);
    expect(leader?.text).toContain('成为小队 blue-1 队长');

    const denied = eventToFeedEntry(
      ev({ kind: EventKind.SquadRequestDenied, actorId: 1, text: 'cross_team', param1: 2, tick: 23 }),
      1,
    );
    expect(denied?.text).toContain('不能加入其他队伍的小队');
    expect(denied?.important).toBe(true);
  });

  it('maps squad beacon placed/damaged/destroyed/removed/denied events', () => {
    const placed = eventToFeedEntry(
      ev({ kind: EventKind.BeaconPlaced, actorId: 1, text: 'blue-1-1', param1: 1, tick: 30 }),
      1,
    );
    expect(placed?.kind).toBe('beacon');
    expect(placed?.important).toBe(true);
    expect(placed?.text).toContain('你 放置了小队重生信标 blue-1-1');
    const damaged = eventToFeedEntry(
      ev({ kind: EventKind.BeaconDamaged, actorId: 2, text: 'blue-1-1', param1: 70, param2: 150, tick: 31 }),
      1,
    );
    expect(damaged?.text).toContain('HP 70/150');
    const destroyed = eventToFeedEntry(
      ev({ kind: EventKind.BeaconDestroyed, actorId: 2, text: 'blue-1-1', param1: 1, tick: 32 }),
      1,
    );
    expect(destroyed?.text).toContain('已被摧毁');
    expect(destroyed?.important).toBe(true);
    const removed = eventToFeedEntry(
      ev({ kind: EventKind.BeaconRemoved, actorId: 1, text: 'blue-1-1', param2: 2, tick: 33 }),
      1,
    );
    expect(removed?.text).toContain('小队解散');
    const expired = eventToFeedEntry(
      ev({ kind: EventKind.BeaconRemoved, actorId: 1, text: 'blue-1-1', param2: 1, tick: 34 }),
      1,
    );
    expect(expired?.text).toContain('已过期');
    const denied = eventToFeedEntry(
      ev({ kind: EventKind.BeaconDenied, actorId: 1, text: 'not_leader', param1: 0, tick: 35 }),
      1,
    );
    expect(denied?.kind).toBe('denied');
    expect(denied?.important).toBe(true);
    expect(denied?.text).toContain('仅小队队长可放置信标');
  });
});
