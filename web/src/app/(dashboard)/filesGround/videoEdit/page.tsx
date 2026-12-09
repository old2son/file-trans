import type { Metadata } from 'next';
import TimelineEditor from './TimelineEditor';

export const metadata: Metadata = {
	title: '视频剪辑',
	description: '时间轴剪辑：拖动片段、拖边裁剪、播放头分割、背景音乐与导出',
	keywords: ['FFmpeg', '视频剪辑', '时间轴', '分割', '裁剪', '静音', '文件处理区']
};

export default function Page() {
	return <TimelineEditor />;
}
