import rawGolden from '../../../shared/protocol/golden.json';
import {
  AuthorityState,
  ClientInput,
  EntityState,
  Event,
  Handshake,
  HandshakeAck,
  PROTOCOL_VERSION,
  Snapshot,
  decodeAuthorityState,
  decodeErrorMessage,
  decodeEvent,
  decodeHandshake,
  decodeHandshakeAck,
  decodeInput,
  decodeSnapshot,
  decodeVoiceFrame,
  encodeAuthorityState,
  encodeErrorMessage,
  encodeEvent,
  encodeHandshake,
  encodeHandshakeAck,
  encodeInput,
  encodeSnapshot,
  encodeSnapshotAck,
  encodeSnapshotDelta,
  decodeSnapshotAck,
  SnapshotAck,
  encodeVoiceFrame,
  VoiceChannel,
  type VoiceFrame,
  decodeMatchState,
  decodeRespawnRequest,
  encodeMatchState,
  encodeRespawnRequest,
  type MatchState,
  type RespawnRequest,
  decodeDestructionState,
  encodeDestructionState,
  type DestructionState,
  decodeLoadoutRequest,
  decodeLoadoutState,
  encodeLoadoutRequest,
  encodeLoadoutState,
  type LoadoutRequest,
  type LoadoutState,
  decodeSquadState,
  encodeSquadState,
  decodeSquadRequest,
  encodeSquadRequest,
  type SquadState,
  type SquadRequest,
  decodeMedicalState,
  encodeMedicalState,
  decodeMedicalRequest,
  encodeMedicalRequest,
  type MedicalState,
  type MedicalRequest,
  decodeVehiclesState,
  encodeVehiclesState,
  decodeVehicleCommand,
  encodeVehicleCommand,
  type VehiclesState,
  type VehicleCommand,
  decodePlaceablesState,
  encodePlaceablesState,
  decodePlaceablesCommand,
  encodePlaceablesCommand,
  type PlaceablesState,
  type PlaceablesCommand,
  decodeSpecialState,
  encodeSpecialState,
  decodeSpecialCommand,
  encodeSpecialCommand,
  type SpecialState,
  type SpecialCommand,
  decodeToolCommand,
  encodeToolCommand,
  decodeToolState,
  encodeToolState,
  type ToolCommand,
  type ToolState,
  decodeChatSend,
  encodeChatSend,
  decodeChatMessage,
  encodeChatMessage,
  type ChatSend,
  type ChatMessage,
  decodeMarkerRequest,
  encodeMarkerRequest,
  decodeMarkerState,
  encodeMarkerState,
  type MarkerRequest,
  type MarkerState,
  decodeBeaconState,
  encodeBeaconState,
  decodeBeaconRequest,
  encodeBeaconRequest,
  type BeaconState,
  type BeaconRequest,
  decodeReconCommand,
  encodeReconCommand,
  decodeReconState,
  encodeReconState,
  type ReconCommand,
  type ReconState,
} from './index';

interface GoldenVector {
  name: string;
  kind: string;
  value: unknown;
  baseline?: unknown;
  encodedHex: string;
}

interface GoldenFile {
  protocolVersion: number;
  vectors: GoldenVector[];
}

const golden = rawGolden as unknown as GoldenFile;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const TOLERANCE = 0.01;

function expectApprox(got: number, want: number, label: string): void {
  if (Math.abs(got - want) > TOLERANCE) {
    throw new Error(`${label}: got ${got}, want ${want}`);
  }
}

function expectVecApprox(got: { x: number; y: number; z: number }, want: { x: number; y: number; z: number }, label: string): void {
  expectApprox(got.x, want.x, `${label}.x`);
  expectApprox(got.y, want.y, `${label}.y`);
  expectApprox(got.z, want.z, `${label}.z`);
}

function expectEntitiesApprox(got: EntityState[], want: EntityState[]): void {
  expect(got.length).toBe(want.length);
  for (let i = 0; i < want.length; i++) {
    const g = got[i];
    const w = want[i];
    expect({
      id: g.id,
      health: g.health,
      armor: g.armor,
      team: g.team,
      anim: g.anim,
      flags: g.flags,
    }).toEqual({
      id: w.id,
      health: w.health,
      armor: w.armor,
      team: w.team,
      anim: w.anim,
      flags: w.flags,
    });
    expectVecApprox(g.pos, w.pos, `entity[${i}].pos`);
    expectVecApprox(g.vel, w.vel, `entity[${i}].vel`);
    expectApprox(g.yaw, w.yaw, `entity[${i}].yaw`);
    expectApprox(g.pitch, w.pitch, `entity[${i}].pitch`);
  }
}

function expectSnapshotApprox(got: Snapshot, want: Snapshot): void {
  expect(got.tick).toBe(want.tick);
  expect(got.removed).toEqual(want.removed);
  expectEntitiesApprox(got.entities, want.entities);
}

describe('shared protocol golden vectors', () => {
  it('matches the shared protocol version', () => {
    expect(golden.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(golden.vectors.length).toBeGreaterThan(0);
  });

  for (const vec of golden.vectors) {
    it(`${vec.name} (${vec.kind})`, () => {
      const wantBytes = hexToBytes(vec.encodedHex);
      switch (vec.kind) {
        case 'handshake': {
          const v = vec.value as Handshake;
          expect(bytesToHex(encodeHandshake(v))).toBe(vec.encodedHex);
          const dec = decodeHandshake(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeHandshake(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'handshake_ack': {
          const v = vec.value as HandshakeAck;
          expect(bytesToHex(encodeHandshakeAck(v))).toBe(vec.encodedHex);
          const dec = decodeHandshakeAck(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeHandshakeAck(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'error': {
          const v = vec.value as { code: number; message: string };
          expect(bytesToHex(encodeErrorMessage(v))).toBe(vec.encodedHex);
          const dec = decodeErrorMessage(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeErrorMessage(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'event': {
          const v = vec.value as Event;
          expect(bytesToHex(encodeEvent(v))).toBe(vec.encodedHex);
          const dec = decodeEvent(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeEvent(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'input': {
          const v = vec.value as ClientInput;
          expect(bytesToHex(encodeInput(v))).toBe(vec.encodedHex);
          const dec = decodeInput(wantBytes);
          expect(dec.seq).toBe(v.seq);
          expect(dec.clientTick).toBe(v.clientTick);
          expect(dec.buttons).toBe(v.buttons);
          expectApprox(dec.moveX, v.moveX, 'moveX');
          expectApprox(dec.moveZ, v.moveZ, 'moveZ');
          expectApprox(dec.yaw, v.yaw, 'yaw');
          expectApprox(dec.pitch, v.pitch, 'pitch');
          expect(bytesToHex(encodeInput(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'authority_state': {
          const v = vec.value as AuthorityState;
          expect(bytesToHex(encodeAuthorityState(v))).toBe(vec.encodedHex);
          const dec = decodeAuthorityState(wantBytes);
          expect(dec.tick).toBe(v.tick);
          expect(dec.playerId).toBe(v.playerId);
          expect(dec.lastProcessedSeq).toBe(v.lastProcessedSeq);
          expect(dec.flags).toBe(v.flags);
          expect(dec.stamina).toBe(v.stamina);
          expectApprox(dec.pos.x, v.pos.x, 'pos.x');
          expectApprox(dec.pos.y, v.pos.y, 'pos.y');
          expectApprox(dec.pos.z, v.pos.z, 'pos.z');
          expectApprox(dec.vel.x, v.vel.x, 'vel.x');
          expectApprox(dec.vel.y, v.vel.y, 'vel.y');
          expectApprox(dec.vel.z, v.vel.z, 'vel.z');
          expectApprox(dec.yaw, v.yaw, 'yaw');
          expectApprox(dec.pitch, v.pitch, 'pitch');
          expect(bytesToHex(encodeAuthorityState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'snapshot_keyframe': {
          const v = vec.value as Snapshot;
          expect(bytesToHex(encodeSnapshot(v))).toBe(vec.encodedHex);
          const dec = decodeSnapshot(wantBytes);
          expectSnapshotApprox(dec, v);
          expect(bytesToHex(encodeSnapshot(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'snapshot_delta': {
          const base = vec.baseline as Snapshot;
          const v = vec.value as Snapshot;
          expect(bytesToHex(encodeSnapshotDelta(base, v))).toBe(vec.encodedHex);
          const dec = decodeSnapshot(wantBytes, base);
          expectSnapshotApprox(dec, v);
          expect(bytesToHex(encodeSnapshotDelta(base, dec))).toBe(vec.encodedHex);
          break;
        }
        case 'snapshot_ack': {
          const v = vec.value as SnapshotAck;
          expect(bytesToHex(encodeSnapshotAck(v))).toBe(vec.encodedHex);
          const dec = decodeSnapshotAck(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeSnapshotAck(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'tool_command': {
          const v = vec.value as ToolCommand;
          expect(bytesToHex(encodeToolCommand(v))).toBe(vec.encodedHex);
          const dec = decodeToolCommand(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeToolCommand(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'tool_state': {
          const v = vec.value as ToolState;
          expect(bytesToHex(encodeToolState(v))).toBe(vec.encodedHex);
          const dec = decodeToolState(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeToolState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'voice_frame': {
          const gv = vec.value as {
            channel: number;
            frameType: number;
            seq: number;
            timestamp: number;
            speakerId: number;
            payloadHex: string;
          };
          const v: VoiceFrame = {
            channel: gv.channel as VoiceChannel,
            frameType: gv.frameType,
            seq: gv.seq,
            timestamp: gv.timestamp,
            speakerId: gv.speakerId,
            payload: hexToBytes(gv.payloadHex),
          };
          expect(bytesToHex(encodeVoiceFrame(v))).toBe(vec.encodedHex);
          const dec = decodeVoiceFrame(wantBytes);
          expect(dec.channel).toBe(v.channel);
          expect(dec.frameType).toBe(v.frameType);
          expect(dec.seq).toBe(v.seq);
          expect(dec.timestamp).toBe(v.timestamp);
          expect(dec.speakerId).toBe(v.speakerId);
          expect(bytesToHex(dec.payload)).toBe(gv.payloadHex);
          expect(bytesToHex(encodeVoiceFrame(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'match_state': {
          const v = vec.value as MatchState;
          expect(bytesToHex(encodeMatchState(v))).toBe(vec.encodedHex);
          const dec = decodeMatchState(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeMatchState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'respawn_request': {
          const v = vec.value as RespawnRequest;
          expect(bytesToHex(encodeRespawnRequest(v))).toBe(vec.encodedHex);
          const dec = decodeRespawnRequest(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeRespawnRequest(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'loadout_request': {
          const v = vec.value as LoadoutRequest;
          expect(bytesToHex(encodeLoadoutRequest(v))).toBe(vec.encodedHex);
          const dec = decodeLoadoutRequest(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeLoadoutRequest(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'loadout_state': {
          const v = vec.value as LoadoutState;
          expect(bytesToHex(encodeLoadoutState(v))).toBe(vec.encodedHex);
          const dec = decodeLoadoutState(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeLoadoutState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'squad_state': {
          const v = vec.value as SquadState;
          expect(bytesToHex(encodeSquadState(v))).toBe(vec.encodedHex);
          const dec = decodeSquadState(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeSquadState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'squad_request': {
          const v = vec.value as SquadRequest;
          expect(bytesToHex(encodeSquadRequest(v))).toBe(vec.encodedHex);
          const dec = decodeSquadRequest(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeSquadRequest(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'medical_request': {
          const v = vec.value as MedicalRequest;
          expect(bytesToHex(encodeMedicalRequest(v))).toBe(vec.encodedHex);
          const dec = decodeMedicalRequest(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeMedicalRequest(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'medical_state': {
          const v = vec.value as MedicalState;
          expect(bytesToHex(encodeMedicalState(v))).toBe(vec.encodedHex);
          const dec = decodeMedicalState(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeMedicalState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'beacon_request': {
          const v = vec.value as BeaconRequest;
          expect(bytesToHex(encodeBeaconRequest(v))).toBe(vec.encodedHex);
          const dec = decodeBeaconRequest(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeBeaconRequest(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'beacon_state': {
          const v = vec.value as BeaconState;
          expect(bytesToHex(encodeBeaconState(v))).toBe(vec.encodedHex);
          const dec = decodeBeaconState(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeBeaconState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'chat_send': {
          const v = vec.value as ChatSend;
          expect(bytesToHex(encodeChatSend(v))).toBe(vec.encodedHex);
          const dec = decodeChatSend(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeChatSend(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'chat_message': {
          const v = vec.value as ChatMessage;
          expect(bytesToHex(encodeChatMessage(v))).toBe(vec.encodedHex);
          const dec = decodeChatMessage(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeChatMessage(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'marker_request': {
          const v = vec.value as MarkerRequest;
          expect(bytesToHex(encodeMarkerRequest(v))).toBe(vec.encodedHex);
          const dec = decodeMarkerRequest(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeMarkerRequest(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'marker_state': {
          const v = vec.value as MarkerState;
          expect(bytesToHex(encodeMarkerState(v))).toBe(vec.encodedHex);
          const dec = decodeMarkerState(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeMarkerState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'destruction_state': {
          const v = vec.value as DestructionState;
          expect(bytesToHex(encodeDestructionState(v))).toBe(vec.encodedHex);
          const dec = decodeDestructionState(wantBytes);
          expect(dec.tick).toBe(v.tick);
          expect(dec.partStates).toEqual(v.partStates);
          expect(dec.partHP).toEqual(v.partHP);
          expect(dec.rubble.length).toBe(v.rubble.length);
          for (let i = 0; i < v.rubble.length; i += 1) {
            const g = dec.rubble[i];
            const w = v.rubble[i];
            expect(g.id).toBe(w.id);
            expect(g.instanceId).toBe(w.instanceId);
            expectApprox(g.minX, w.minX, `rubble[${i}].minX`);
            expectApprox(g.minY, w.minY, `rubble[${i}].minY`);
            expectApprox(g.minZ, w.minZ, `rubble[${i}].minZ`);
            expectApprox(g.maxX, w.maxX, `rubble[${i}].maxX`);
            expectApprox(g.maxY, w.maxY, `rubble[${i}].maxY`);
            expectApprox(g.maxZ, w.maxZ, `rubble[${i}].maxZ`);
          }
          const wantPlaceableRubble =
            (vec.value as { placeableRubble?: typeof v.rubble }).placeableRubble ?? [];
          expect((dec.placeableRubble ?? []).length).toBe(wantPlaceableRubble.length);
          for (let i = 0; i < wantPlaceableRubble.length; i += 1) {
            const g = (dec.placeableRubble ?? [])[i];
            const w = wantPlaceableRubble[i];
            expect(g.id).toBe(w.id);
            expect(g.instanceId).toBe(w.instanceId);
            expectApprox(g.minX, w.minX, `placeableRubble[${i}].minX`);
            expectApprox(g.maxY, w.maxY, `placeableRubble[${i}].maxY`);
          }
          expect(bytesToHex(encodeDestructionState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'placeables_state': {
          const v = vec.value as PlaceablesState;
          expect(bytesToHex(encodePlaceablesState(v))).toBe(vec.encodedHex);
          const dec = decodePlaceablesState(wantBytes);
          expect(dec.tick).toBe(v.tick);
          expect(dec.placeables.length).toBe(v.placeables.length);
          for (let i = 0; i < v.placeables.length; i += 1) {
            const g = dec.placeables[i];
            const w = v.placeables[i];
            expect(g.id).toBe(w.id);
            expect(g.kind).toBe(w.kind);
            expect(g.ownerId).toBe(w.ownerId);
            expect(g.team).toBe(w.team);
            expect(g.health).toBe(w.health);
            expect(g.maxHealth).toBe(w.maxHealth);
            expect(g.state).toBe(w.state);
            expect(g.repairing).toBe(w.repairing);
            expectApprox(g.posX, w.posX, `placeable[${i}].posX`);
            expectApprox(g.posY, w.posY, `placeable[${i}].posY`);
            expectApprox(g.posZ, w.posZ, `placeable[${i}].posZ`);
            expectApprox(g.normalX, w.normalX, `placeable[${i}].normalX`);
            expectApprox(g.normalY, w.normalY, `placeable[${i}].normalY`);
            expectApprox(g.normalZ, w.normalZ, `placeable[${i}].normalZ`);
            expectApprox(g.yaw, w.yaw, `placeable[${i}].yaw`);
          }
          expect(bytesToHex(encodePlaceablesState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'placeables_command': {
          const v = vec.value as PlaceablesCommand;
          expect(bytesToHex(encodePlaceablesCommand(v))).toBe(vec.encodedHex);
          const dec = decodePlaceablesCommand(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodePlaceablesCommand(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'special_command': {
          const v = vec.value as SpecialCommand;
          expect(bytesToHex(encodeSpecialCommand(v))).toBe(vec.encodedHex);
          const dec = decodeSpecialCommand(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeSpecialCommand(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'special_state': {
          const v = vec.value as SpecialState;
          expect(bytesToHex(encodeSpecialState(v))).toBe(vec.encodedHex);
          const dec = decodeSpecialState(wantBytes);
          expect(dec.accepted).toBe(v.accepted);
          expect(dec.classId).toBe(v.classId);
          expect(dec.gadget).toBe(v.gadget);
          expect(dec.shieldActive).toBe(v.shieldActive);
          expectApprox(dec.shieldCooldown, v.shieldCooldown, 'shieldCooldown');
          expectApprox(dec.swingCooldown, v.swingCooldown, 'swingCooldown');
          expect(dec.swingTool).toBe(v.swingTool);
          expect(dec.grappleActive).toBe(v.grappleActive);
          expectApprox(dec.grappleAnchorX, v.grappleAnchorX, 'grappleAnchorX');
          expectApprox(dec.grappleAnchorY, v.grappleAnchorY, 'grappleAnchorY');
          expectApprox(dec.grappleAnchorZ, v.grappleAnchorZ, 'grappleAnchorZ');
          expectApprox(dec.grappleCooldown, v.grappleCooldown, 'grappleCooldown');
          expect(dec.grappleUses).toBe(v.grappleUses);
          expect(dec.grappleMaxUses).toBe(v.grappleMaxUses);
          expect(dec.ammoKitKind).toBe(v.ammoKitKind);
          expect(dec.ammoKitUses).toBe(v.ammoKitUses);
          expect(dec.ammoKitMaxUses).toBe(v.ammoKitMaxUses);
          expectApprox(dec.ammoKitCooldown, v.ammoKitCooldown, 'ammoKitCooldown');
          expect(dec.grenades).toBe(v.grenades);
          expect(dec.maxGrenades).toBe(v.maxGrenades);
          expect(dec.explosives).toBe(v.explosives);
          expect(dec.maxExplosives).toBe(v.maxExplosives);
          expect(dec.ammoReserve).toBe(v.ammoReserve);
          expect(dec.ammoKits.length).toBe(v.ammoKits.length);
          for (let i = 0; i < v.ammoKits.length; i += 1) {
            const g = dec.ammoKits[i];
            const w = v.ammoKits[i];
            expect(g.id).toBe(w.id);
            expect(g.kind).toBe(w.kind);
            expect(g.ownerId).toBe(w.ownerId);
            expect(g.team).toBe(w.team);
            expectApprox(g.posX, w.posX, `ammoKit[${i}].posX`);
            expectApprox(g.radius, w.radius, `ammoKit[${i}].radius`);
            expect(g.charges).toBe(w.charges);
            expect(g.maxCharges).toBe(w.maxCharges);
            expect(g.remainingMs).toBe(w.remainingMs);
          }
          expect(bytesToHex(encodeSpecialState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'recon_command': {
          const v = vec.value as ReconCommand;
          expect(bytesToHex(encodeReconCommand(v))).toBe(vec.encodedHex);
          const dec = decodeReconCommand(wantBytes);
          expect(dec.action).toBe(v.action);
          expectApprox(dec.moveX ?? 0, v.moveX ?? 0, 'recon.moveX');
          expectApprox(dec.moveZ ?? 0, v.moveZ ?? 0, 'recon.moveZ');
          expectApprox(dec.vertical ?? 0, v.vertical ?? 0, 'recon.vertical');
          expectApprox(dec.yaw ?? 0, v.yaw ?? 0, 'recon.yaw');
          expect(bytesToHex(encodeReconCommand(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'recon_state': {
          const v = vec.value as ReconState;
          expect(bytesToHex(encodeReconState(v))).toBe(vec.encodedHex);
          const dec = decodeReconState(wantBytes);
          expect(dec.accepted).toBe(v.accepted);
          expect(dec.reason).toBe(v.reason);
          expect(dec.classId).toBe(v.classId);
          expect(dec.droneActive).toBe(v.droneActive);
          expect(dec.droneId).toBe(v.droneId);
          expectApprox(dec.droneX, v.droneX, 'recon.droneX');
          expectApprox(dec.droneY, v.droneY, 'recon.droneY');
          expectApprox(dec.droneZ, v.droneZ, 'recon.droneZ');
          expectApprox(dec.droneYaw, v.droneYaw, 'recon.droneYaw');
          expect(dec.droneHealth).toBe(v.droneHealth);
          expect(dec.droneMaxHealth).toBe(v.droneMaxHealth);
          expect(dec.droneExpireMs).toBe(v.droneExpireMs);
          expectApprox(dec.droneCooldown, v.droneCooldown, 'recon.droneCooldown');
          expect(dec.droneUses).toBe(v.droneUses);
          expect(dec.droneMaxUses).toBe(v.droneMaxUses);
          expect(dec.droneMaxActive).toBe(v.droneMaxActive);
          expectApprox(dec.droneScanRadius, v.droneScanRadius, 'recon.droneScanRadius');
          expect(dec.droneScanEnabled).toBe(v.droneScanEnabled);
          expect(dec.droneDetonateEnabled).toBe(v.droneDetonateEnabled);
          expect(dec.droneAutoMark).toBe(v.droneAutoMark);
          expect(dec.markerBonus).toBe(v.markerBonus);
          expectApprox(dec.markerTtlMultiplier, v.markerTtlMultiplier, 'recon.markerTtl');
          expectApprox(dec.markerCooldownMultiplier, v.markerCooldownMultiplier, 'recon.markerCooldown');
          expect(dec.markerMaxPerPlayer).toBe(v.markerMaxPerPlayer);
          expectApprox(dec.markerRangeMultiplier, v.markerRangeMultiplier, 'recon.markerRange');
          expect(dec.detected.length).toBe(v.detected.length);
          expect(dec.drones.length).toBe(v.drones.length);
          for (let i = 0; i < v.detected.length; i += 1) {
            const g = dec.detected[i];
            const w = v.detected[i];
            expect(g.playerId).toBe(w.playerId);
            expect(g.team).toBe(w.team);
            expectApprox(g.distance, w.distance, `recon.detected[${i}].distance`);
            expect(g.lastSeenTick).toBe(w.lastSeenTick);
          }
          for (let i = 0; i < v.drones.length; i += 1) {
            const g = dec.drones[i];
            const w = v.drones[i];
            expect(g.id).toBe(w.id);
            expect(g.ownerId).toBe(w.ownerId);
            expect(g.team).toBe(w.team);
            expectApprox(g.posY, w.posY, `recon.drone[${i}].posY`);
            expect(g.health).toBe(w.health);
            expect(g.expireMs).toBe(w.expireMs);
            expect(g.detected.length).toBe(w.detected.length);
          }
          expect(bytesToHex(encodeReconState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'vehicles_state': {
          const v = vec.value as VehiclesState;
          expect(bytesToHex(encodeVehiclesState(v))).toBe(vec.encodedHex);
          const dec = decodeVehiclesState(wantBytes);
          expect(dec.tick).toBe(v.tick);
          expect(dec.vehicles.length).toBe(v.vehicles.length);
          for (let i = 0; i < v.vehicles.length; i += 1) {
            const g = dec.vehicles[i];
            const w = v.vehicles[i];
            expect(g.id).toBe(w.id);
            expect(g.type).toBe(w.type);
            expect(g.team).toBe(w.team);
            expect(g.health).toBe(w.health);
            expect(g.maxHealth).toBe(w.maxHealth);
            expect(g.alive).toBe(w.alive);
            expect(g.seatCount).toBe(w.seatCount);
            expectApprox(g.posX, w.posX, `vehicle[${i}].posX`);
            expectApprox(g.posY, w.posY, `vehicle[${i}].posY`);
            expectApprox(g.posZ, w.posZ, `vehicle[${i}].posZ`);
            expectApprox(g.yaw, w.yaw, `vehicle[${i}].yaw`);
            expectApprox(g.speed, w.speed, `vehicle[${i}].speed`);
            expect(g.seats).toEqual(w.seats);
          }
          expect(bytesToHex(encodeVehiclesState(dec))).toBe(vec.encodedHex);
          break;
        }
        case 'vehicle_command': {
          const v = vec.value as VehicleCommand;
          expect(bytesToHex(encodeVehicleCommand(v))).toBe(vec.encodedHex);
          const dec = decodeVehicleCommand(wantBytes);
          expect(dec).toEqual(v);
          expect(bytesToHex(encodeVehicleCommand(dec))).toBe(vec.encodedHex);
          break;
        }
        default:
          throw new Error(`unknown golden kind ${vec.kind}`);
      }
    });
  }
});
