export interface QualityNoticeView {
  id: number;
  kind: 'degrade' | 'resolution';
  text: string;
  level?: number;
  resolutionScale?: number;
}

/**
 * 自动降档/动态分辨率提示：复用 HUD 安全区与设计 tokens，不拦截指针/键鼠输入，
 * 不打断当前操作，也不修改用户显式选择的画质档位。
 */
export function QualityNotice({ notice }: { notice: QualityNoticeView | null }) {
  if (!notice) return null;
  return (
    <div
      className="quality-notice"
      data-testid="quality-notice"
      data-kind={notice.kind}
      role="status"
      aria-live="polite"
    >
      {notice.text}
    </div>
  );
}
