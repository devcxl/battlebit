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
    for (const slot of defaultAudioManifest.slots) {
      const format = slot.asset.format;
      expect(typeof format.integratedLufs).toBe('number');
      expect(typeof format.truePeakDb).toBe('number');
      expect(format.integratedLufs!).toBeGreaterThanOrEqual(-26);
      expect(format.integratedLufs!).toBeLessThanOrEqual(-22);
      expect(format.truePeakDb!).toBeLessThanOrEqual(-1);
      expect(format.loudnessMethod).toContain('bs1770');
      expect(slot.asset.source.type).toBe('procedural');
      expect(slot.asset.source.license).toBe('CC0-1.0');
    }
  });
});
