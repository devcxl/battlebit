/** Shared BattleBit multiplayer wire protocol (TypeScript side). */

export const PROTOCOL_VERSION = 1;

export enum MessageType {
  Handshake = 1,
  HandshakeAck = 2,
  Error = 3,
  Event = 4,
  ClientInput = 5,
  Snapshot = 6,
  AuthorityState = 7,
  SnapshotAck = 8,
  Voice = 9,
  MatchState = 10,
  RespawnRequest = 11,
  DestructionState = 12,
  LoadoutRequest = 13,
  LoadoutState = 14,
  SquadState = 15,
  SquadRequest = 16,
  VehiclesState = 17,
  VehicleCommand = 18,
  ChatSend = 19,
  ChatMessage = 20,
  MarkerRequest = 21,
  MarkerState = 22,
  ToolCommand = 23,
  ToolState = 24,
  MedicalRequest = 25,
  MedicalState = 26,
  PlaceablesState = 27,
  PlaceablesCommand = 28,
  BeaconRequest = 29,
  BeaconState = 30,
  SpecialState = 31,
  SpecialCommand = 32,
  ReconState = 33,
  ReconCommand = 34,
}

export enum ErrorCode {
  OK = 0,
  ProtocolVersionMismatch = 1,
  AuthenticationFailed = 2,
  RateLimited = 3,
  MessageTooLarge = 4,
  IdleTimeout = 5,
  InvalidMessage = 6,
  ServerFull = 7,
  RoomNotFound = 8,
  InvalidLoadout = 9,
  TooManySessions = 10,
}

export class ProtocolError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

export function messageTypeOf(data: Uint8Array): MessageType | 0 {
  return data.length === 0 ? 0 : (data[0] as MessageType);
}
