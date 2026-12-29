import { defaultAudioManifest } from './manifest-data';

/**
 * 响度/真峰值目标验证（#168 资产数据 + #169 运行时衔接）：
 * 资产由 Go audio-import 以 BS.1770 风格 K-weighting + 400ms/100ms 门限 +
 * 4× 过采样 sinc 真峰值测量并归一（-24 LUFS / ≤ -1 dBTP），manifest 记录实测值；
 * Go `audio-import verify` 会重算并强制校验。本测试在客户端侧防止运行时使用到
 * 未达标/缺失响度数据的槽位，并确认 #168 新增 3 槽位包含在内。
 */
describe('audio loudness and true-peak manifest contract', () => {
  it('has 53 slots with recorded -24±2 LUFS and true peak <= -1 dBTP', () => {
    expect(defaultAudioManifest.slots).toHaveLength(53);
    expect(defaultAudioManifest.compliance.rawGameAssetsIncluded).toBe(false);
    const ids = new Set(defaultAudioManifest.slots.map((slot) => slot.id));
    for (const id of ['ui_ticket_warning', 'ui_victory', 'ui_defeat']) {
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
    // Golden FP/audio (#199): 16 real CC0 sampled slots replace procedural
    // synthesis; UI/marker/other slots keep deterministic procedural DSP.
    expect(cc0).toBe(16);
    expect(procedural).toBe(37);
    const cc0Ids = new Set(
      defaultAudioManifest.slots
        .filter((slot) => slot.asset.source.type === 'cc0')
        .map((slot) => slot.id),
    );
    for (const id of [
      'weapon_fire_rifle',
      'weapon_fire_pistol',
      'weapon_reload',
      'weapon_dry_fire',
      'weapon_switch',
      'bullet_impact_flesh',
      'bullet_impact_world',
      'damage_taken',
      'player_downed',
      'player_death',
      'player_footstep',
      'player_footstep_alt',
      'player_sprint',
      'explosion',
      'part_destroyed',
      'rubble_debris',
    ]) {
      expect(cc0Ids.has(id)).toBe(true);
    }
    // Marker/UI slots remain deterministic procedural synthesis.
    for (const id of ['hit_marker', 'headshot_marker', 'kill_confirm', 'ui_click', 'ui_confirm']) {
      expect(cc0Ids.has(id)).toBe(false);
    }
  });
});
