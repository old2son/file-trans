import type { Metadata } from 'next';
import TimelinePreview from './TimelinePreview';

export const metadata: Metadata = {
	title: '时间轴预览',
	description: '多片段顺序播放、播放头定位、背景音乐跨片段预览'
};

export default function Page() {
	return <TimelinePreview />;
}
