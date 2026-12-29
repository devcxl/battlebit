import { render, screen } from '@testing-library/react';
import { QualityNotice } from './QualityNotice';

describe('QualityNotice', () => {
  it('renders non-blocking auto degradation notice with HUD tokens', () => {
    render(
      <QualityNotice
        notice={{ id: 1, kind: 'degrade', level: 1, text: '帧率偏低，已自动降档（第 1 级）：关闭泛光/后处理抗锯齿。' }}
      />,
    );
    const el = screen.getByTestId('quality-notice');
    expect(el).toHaveTextContent('已自动降档');
    expect(el).toHaveAttribute('role', 'status');
    expect(el).toHaveAttribute('data-kind', 'degrade');
  });

  it('renders dynamic resolution notice and hides when cleared', () => {
    const { rerender } = render(
      <QualityNotice notice={{ id: 2, kind: 'resolution', resolutionScale: 0.85, text: '帧率偏低，已自动调整渲染分辨率至 85%。' }} />,
    );
    expect(screen.getByTestId('quality-notice')).toHaveTextContent('85%');
    rerender(<QualityNotice notice={null} />);
    expect(screen.queryByTestId('quality-notice')).not.toBeInTheDocument();
  });
});
