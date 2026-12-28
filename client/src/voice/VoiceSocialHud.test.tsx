import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VoiceChannel } from '../protocol';
import { VoiceSocialHud } from './VoiceSocialHud';
import { registerVoiceClient, unregisterVoiceClient } from './gateway-bridge';
import type { VoiceStatus } from './VoiceClient';
import type { GameSessionDebug } from '../net/game-client';

function makeStatus(muted: string[] = []): VoiceStatus {
  return {
    lifecycle: 'ready',
    voiceSupported: true,
    codecReason: null,
    message: null,
    micPermission: 'granted',
    micSettings: null,
    captureMode: 'audioworklet',
    rnnoiseEnabled: true,
    rnnoiseActive: true,
    rnnoiseFailed: false,
    noiseSuppressionMode: 'rnnoise',
    transmitting: false,
    activeChannel: null,
    transportKind: 'ws-fallback',
    framesSent: 0,
    framesReceived: 1,
    framesDecoded: 0,
    framesPlayed: 0,
    mutedDropped: 0,
    selfSpeakerId: 1,
    activeSpeakers: [
      { speakerId: 7, channel: VoiceChannel.Spatial, lastFrameAt: 0, expiresInMs: 900 },
    ],
    knownSpeakerIds: [7, 9],
    speakers: [],
    settings: {
      enabled: true,
      rnnoiseEnabled: true,
      bitrate: 28000,
      inputDeviceId: '',
      inputGain: 1,
      agc: true,
      pttSpatialKey: 'KeyV',
      pttSquadKey: 'KeyB',
      masterVolume: 1,
      spatialVolume: 1,
      squadVolume: 1,
      mutedPlayers: muted,
    },
  };
}

function makeFakeClient() {
  let status = makeStatus();
  const listeners = new Set<(s: VoiceStatus) => void>();
  return {
    client: {
      getStatus: () => status,
      subscribe: (cb: (s: VoiceStatus) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      setSelfSpeakerId: () => undefined,
      setGatewayTransport: () => undefined,
      setMutedPlayer: (id: string | number, muted: boolean) => {
        const set = new Set(status.settings.mutedPlayers);
        if (muted) set.add(String(id));
        else set.delete(String(id));
        status = { ...status, settings: { ...status.settings, mutedPlayers: Array.from(set) } };
        for (const cb of listeners) cb(status);
      },
      isPlayerMuted: (id: string | number) => status.settings.mutedPlayers.includes(String(id)),
    },
    setStatus: (next: VoiceStatus) => {
      status = next;
      for (const cb of listeners) cb(status);
    },
  };
}

const debug = {
  playerId: 1,
  squad: {
    squadId: 'blue-1',
    team: 1,
    leaderId: 1,
    members: [
      { playerId: 1, team: 1, leader: true, alive: true, downed: false, health: 100, posX: 0, posY: 0, posZ: 0, yaw: 0, classId: 'assault' },
      { playerId: 7, team: 1, leader: false, alive: true, downed: false, health: 100, posX: 1, posY: 0, posZ: 0, yaw: 0, classId: 'medic' },
    ],
    squads: [],
  },
} as unknown as GameSessionDebug;

describe('VoiceSocialHud', () => {
  it('shows speaking indicator with channel and toggles per-player mute', async () => {
    const { client } = makeFakeClient();
    registerVoiceClient(client as never);
    render(<VoiceSocialHud debug={debug} />);
    await waitFor(() =>
      expect(screen.getByTestId('hud-voice-speaking-7')).toHaveTextContent('空间'),
    );
    expect(screen.getByTestId('hud-voice-player-7')).toHaveAttribute('data-speaking', 'true');
    fireEvent.click(screen.getByTestId('hud-voice-mute-7'));
    await waitFor(() =>
      expect(screen.getByTestId('hud-voice-player-7')).toHaveAttribute('data-muted', 'true'),
    );
    expect(screen.getByTestId('hud-voice-mute-7')).toHaveTextContent('取消静音');
    unregisterVoiceClient(client as never);
  });
});
