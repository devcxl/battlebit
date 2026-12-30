import { defaultAudioManifest } from './manifest-data';

/**
 * 响度/真峰值目标验证（#168 资产数据 + #169 运行时衔接 + #217 V2 音频资产升级）：
 * 资产由 Go audio-import 以 BS.1770 风格 K-weighting + 400ms/100ms 门限 +
 * 4× 过采样 sinc 真峰值测量并归一（-24 LUFS / ≤ -1 dBTP），manifest 记录实测值；
 * Go `audio-import verify` 会重算并强制校验。本测试在客户端侧防止运行时使用到
 * 未达标/缺失响度数据的槽位，并确认 54 槽位与 CC0 录音来源合同。
 */
describe('audio loudness and true-peak manifest contract', () => {
  it('has 54 slots with recorded -24±2 LUFS and true peak <= -1 dBTP', () => {
    expect(defaultAudioManifest.slots).toHaveLength(54);
    expect(defaultAudioManifest.compliance.rawGameAssetsIncluded).toBe(false);
    const ids = new Set(defaultAudioManifest.slots.map((slot) => slot.id));
    for (const id of ['ui_ticket_warning', 'ui_victory', 'ui_defeat', 'ambience_battlefield']) {
      expect(ids.has(id)).toBe(true);
    }
    let procedural = 0;
    let cc0 = 0;
    for (const slot of defaultAudioManifest.slots) {
      const format = slot.asset.format;
      expect(typeof format.integratedLufs).toBe('number');
      expect(typeof format.truePeakDb).toBe('number');
      expect(format.integratedLufs!).toBeGreaterThanOrEqual(-26);
      expect(format.integratedLufs!).toBeLessThanOrEqual(-22);
      expect(format.truePeakDb!).toBeLessThanOrEqual(-1);
      expect(format.loudnessMethod).toContain('bs1770');
      expect(['procedural', 'cc0']).toContain(slot.asset.source.type);
      expect(slot.asset.source.license).toBe('CC0-1.0');
      if (slot.asset.source.type === 'cc0') {
        cc0 += 1;
        expect(slot.asset.source.author?.trim().length).toBeGreaterThan(0);
        expect(slot.asset.source.sourceUrl).toMatch(/^https?:\/\//);
        expect(slot.asset.processing.length).toBeGreaterThanOrEqual(2);
      } else {
        procedural += 1;
        expect(slot.asset.source.origin).toBe('project-generated');
      }
    }
    // V2 audio (#217): 46 real CC0/CC0-composite recorded slots replace the
    // thin procedural/generic samples across weapons, handling, markers, UI
    // click/confirm, damage, footsteps, impacts, destruction, explosion,
    // vehicles, medical and ambience loops; 8 UI stings keep deterministic DSP.
    expect(cc0).toBe(46);
    expect(procedural).toBe(8);
    const cc0Ids = new Set(
      defaultAudioManifest.slots
        .filter((slot) => slot.asset.source.type === 'cc0')
        .map((slot) => slot.id),
    );
    for (const id of [
      'weapon_fire_rifle',
      'weapon_fire_pistol',
      'weapon_fire_carbine',
      'weapon_fire_pdw',
      'weapon_fire_smg',
      'weapon_fire_lsg',
      'weapon_fire_lmg',
      'weapon_fire_dmr',
      'weapon_fire_sniper',
      'weapon_reload',
      'weapon_dry_fire',
      'weapon_switch',
      'weapon_ads',
      'hit_marker',
      'headshot_marker',
      'kill_confirm',
      'ui_click',
      'ui_confirm',
      'ui_error',
      'damage_taken',
      'player_downed',
      'player_death',
      'player_footstep',
      'player_footstep_alt',
      'player_sprint',
      'player_jump',
      'player_land',
      'bullet_impact_flesh',
      'bullet_impact_world',
      'part_damaged',
      'part_destroyed',
      'structure_collapsed',
      'rubble_debris',
      'explosion',
      'vehicle_engine',
      'vehicle_engine_heli',
      'vehicle_horn',
      'vehicle_weapon',
      'vehicle_collision',
      'grenade_throw',
      'grenade_bounce',
      'medical_bandage_use',
      'medical_revive',
      'medical_kit_place',
      'ambience_wind',
      'ambience_battlefield',
    ]) {
      expect(cc0Ids.has(id)).toBe(true);
    }
    // Remaining UI stings keep deterministic procedural synthesis.
    const proceduralIds = defaultAudioManifest.slots
      .filter((slot) => slot.asset.source.type === 'procedural')
      .map((slot) => slot.id)
      .sort();
    expect(proceduralIds).toEqual(
      [
        'ui_announce',
        'ui_capture',
        'ui_countdown',
        'ui_defeat',
        'ui_match_end',
        'ui_score',
        'ui_ticket_warning',
        'ui_victory',
      ].sort(),
    );
    const battlefield = defaultAudioManifest.slots.find((slot) => slot.id === 'ambience_battlefield');
    expect(battlefield?.loop).toBe(true);
    expect(battlefield?.spatial).toBe(false);
    expect(battlefield?.category).toBe('ambient');
  });
});
