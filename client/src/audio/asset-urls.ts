import ambienceWind from '../../../shared/audio/ambience_wind.wav?url';
import damageTaken from '../../../shared/audio/damage_taken.wav?url';
import explosion from '../../../shared/audio/explosion.wav?url';
import hitMarker from '../../../shared/audio/hit_marker.wav?url';
import playerFootstep from '../../../shared/audio/player_footstep.wav?url';
import playerJump from '../../../shared/audio/player_jump.wav?url';
import uiClick from '../../../shared/audio/ui_click.wav?url';
import uiConfirm from '../../../shared/audio/ui_confirm.wav?url';
import uiError from '../../../shared/audio/ui_error.wav?url';
import vehicleEngine from '../../../shared/audio/vehicle_engine.wav?url';
import weaponDryFire from '../../../shared/audio/weapon_dry_fire.wav?url';
import weaponFirePistol from '../../../shared/audio/weapon_fire_pistol.wav?url';
import weaponFireRifle from '../../../shared/audio/weapon_fire_rifle.wav?url';
import weaponReload from '../../../shared/audio/weapon_reload.wav?url';

export const audioAssetUrls: Record<string, string> = {
  ui_click: uiClick,
  ui_confirm: uiConfirm,
  ui_error: uiError,
  weapon_fire_rifle: weaponFireRifle,
  weapon_fire_pistol: weaponFirePistol,
  weapon_reload: weaponReload,
  weapon_dry_fire: weaponDryFire,
  player_footstep: playerFootstep,
  player_jump: playerJump,
  hit_marker: hitMarker,
  damage_taken: damageTaken,
  explosion,
  vehicle_engine: vehicleEngine,
  ambience_wind: ambienceWind,
};
