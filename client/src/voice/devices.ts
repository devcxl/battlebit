export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

/**
 * Enumerate audio input devices for the microphone selector. Returns an empty
 * list when enumerateDevices is unavailable (tests / restricted browsers).
 */
export async function listAudioInputs(): Promise<AudioInputDevice[]> {
  const md = (globalThis as unknown as { navigator?: Navigator }).navigator?.mediaDevices as
    | (MediaDevices & { enumerateDevices?: () => Promise<MediaDeviceInfo[]> })
    | undefined;
  if (!md?.enumerateDevices) return [];
  try {
    const devices = await md.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, index) => ({
        deviceId: d.deviceId,
        label: d.label || `麦克风 ${index + 1}`,
      }));
  } catch {
    return [];
  }
}
