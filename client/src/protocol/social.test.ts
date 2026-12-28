import {
  ChatChannel,
  EventKind,
  MarkerAction,
  MarkerScope,
  MarkerType,
  MessageType,
  decodeChatMessage,
  decodeChatSend,
  decodeMarkerRequest,
  decodeMarkerState,
  encodeChatMessage,
  encodeChatSend,
  encodeMarkerRequest,
  encodeMarkerState,
  type ChatMessage,
  type ChatSend,
  type Marker,
  type MarkerRequest,
  type MarkerState,
} from './index';

describe('T29 social protocol', () => {
  it('round-trips ChatSend/ChatMessage and keeps append-only numbering', () => {
    const send: ChatSend = { channel: ChatChannel.Squad, text: 'push A' };
    const sendWire = encodeChatSend(send);
    expect(sendWire[0]).toBe(MessageType.ChatSend);
    expect(decodeChatSend(sendWire)).toEqual(send);

    const msg: ChatMessage = {
      tick: 123,
      channel: ChatChannel.Team,
      senderId: 7,
      text: 'need medic',
      team: 1,
      squadId: 'blue-1',
      timestampMs: 1704067200123,
    };
    const msgWire = encodeChatMessage(msg);
    expect(msgWire[0]).toBe(MessageType.ChatMessage);
    expect(decodeChatMessage(msgWire)).toEqual(msg);

    expect(MessageType.ChatSend).toBe(19);
    expect(MessageType.ChatMessage).toBe(20);
    expect(MessageType.MarkerRequest).toBe(21);
    expect(MessageType.MarkerState).toBe(22);
    expect(EventKind.ChatRejected).toBe(33);
    expect(EventKind.MarkerRejected).toBe(34);
  });

  it('round-trips MarkerRequest place/delete', () => {
    const place: MarkerRequest = {
      action: MarkerAction.Place,
      markerType: MarkerType.Attack,
      scope: MarkerScope.Squad,
      posX: 12.5,
      posY: 1.25,
      posZ: -33.5,
      yaw: 0.75,
      markerId: 0,
    };
    const wire = encodeMarkerRequest(place);
    expect(wire[0]).toBe(MessageType.MarkerRequest);
    expect(decodeMarkerRequest(wire)).toEqual(place);
    const del: MarkerRequest = {
      action: MarkerAction.Delete,
      markerType: 0,
      scope: 0,
      posX: 0,
      posY: 0,
      posZ: 0,
      yaw: 0,
      markerId: 9,
    };
    expect(decodeMarkerRequest(encodeMarkerRequest(del))).toEqual(del);
  });

  it('round-trips MarkerState', () => {
    const marker: Marker = {
      id: 9,
      ownerId: 7,
      team: 1,
      squadId: 'blue-1',
      type: MarkerType.Enemy,
      scope: MarkerScope.Team,
      posX: -4,
      posY: 0.5,
      posZ: 8,
      yaw: -1.5,
      createdTick: 1200,
      expireTick: 2100,
    };
    const state: MarkerState = { tick: 1236, markers: [marker] };
    const wire = encodeMarkerState(state);
    expect(wire[0]).toBe(MessageType.MarkerState);
    expect(decodeMarkerState(wire)).toEqual(state);
  });
});
