import type { VoiceClient, VoiceStatus } from './VoiceClient';
import type { VoiceTransport } from './transport';

let activeClient: VoiceClient | null = null;
let gatewayTransport: VoiceTransport | null = null;
let localPlayerId = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // UI subscriber errors should not break the bridge.
    }
  }
}

export function registerVoiceClient(client: VoiceClient): void {
  activeClient = client;
  if (localPlayerId > 0) client.setSelfSpeakerId(localPlayerId);
  client.setGatewayTransport(gatewayTransport);
  notify();
}

export function unregisterVoiceClient(client: VoiceClient): void {
  if (activeClient === client) {
    activeClient = null;
    notify();
  }
}

/** Called by NetPanel when a real gateway GameSession connects/closes. */
export function setGatewayVoiceTransport(transport: VoiceTransport | null): void {
  gatewayTransport = transport;
  activeClient?.setGatewayTransport(transport);
  notify();
}

/** Called when the local gateway player id becomes known. */
export function setLocalVoicePlayerId(id: number): void {
  localPlayerId = id;
  if (activeClient && id > 0) activeClient.setSelfSpeakerId(id);
  notify();
}

export function getLocalVoicePlayerId(): number {
  return localPlayerId;
}

export function getActiveVoiceClient(): VoiceClient | null {
  return activeClient;
}

export function getActiveVoiceStatus(): VoiceStatus | null {
  return activeClient?.getStatus() ?? null;
}

export function subscribeVoiceBridge(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function togglePlayerMute(playerId: string | number, muted: boolean): void {
  activeClient?.setMutedPlayer(playerId, muted);
  notify();
}
