import manifestJson from '../../../shared/audio/manifest.json';
import { audioAssetUrls } from './asset-urls';
import type { AudioManifest } from './types';

export const defaultAudioManifest = manifestJson as unknown as AudioManifest;
export const defaultAudioAssetUrls = audioAssetUrls;
