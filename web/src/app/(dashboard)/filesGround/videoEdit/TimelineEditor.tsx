'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

type MuteRange = { start: number; end: number };
type Clip = {
	id: string;
	assetId: string;
	name: string;
	url: string;
	sourceDuration: number;
	inPoint: number;
	duration: number;
	start: number;
	mutes: MuteRange[];
};
type Asset = {
	id: string;
	name: string;
	duration: number;
	width?: number;
	height?: number;
	hasVideo?: boolean;
};

const PX_PER_SECOND = 80;
const TRACK_PAD = 12;
const THUMB_STEP = 1;

/** 片段越窄，手柄越细，避免两个手柄互相遮挡 */
function trimHandleWidth(clipWidth: number) {
	if (clipWidth < 28) return 4;
	if (clipWidth < 70) return 7;
	return 10;
}

function formatTime(seconds: number) {
	const total = Math.max(0, Math.floor(seconds || 0));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const pad = (value: number) => String(value).padStart(2, '0');
	return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

async function uploadAsset(file: File): Promise<Asset> {
	const response = await fetch(`/file-api/video-edit/upload?name=${encodeURIComponent(file.name)}`, {
		method: 'POST',
		body: file,
		headers: { 'Content-Type': 'application/octet-stream' }
	});
	const data = (await response.json().catch(() => null)) as { asset?: Asset; error?: string } | null;
	if (!response.ok || !data?.asset) throw new Error(data?.error ?? `上传失败（HTTP ${response.status}）`);
	return data.asset;
}

async function readNdjson(body: ReadableStream<Uint8Array>, onMessage: (message: Record<string, unknown>) => void) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	const flush = () => {
		let index = buffer.indexOf('\n');
		while (index >= 0) {
			const line = buffer.slice(0, index).trim();
			buffer = buffer.slice(index + 1);
			if (line) onMessage(JSON.parse(line) as Record<string, unknown>);
			index = buffer.indexOf('\n');
		}
	};
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		flush();
	}
	buffer += decoder.decode();
	flush();
	const tail = buffer.trim();
	if (tail) onMessage(JSON.parse(tail) as Record<string, unknown>);
}

export default function TimelineEditor() {
	const [clips, setClips] = useState<Clip[]>([]);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [bgm, setBgm] = useState<{ id: string; name: string; url: string } | null>(null);
	const [bgmVolume, setBgmVolume] = useState(0.5);
	const [bgmLoop, setBgmLoop] = useState(true);
	const [playing, setPlaying] = useState(false);
	const [time, setTime] = useState(0);
	const [status, setStatus] = useState('');
	const [error, setError] = useState('');
	const [exporting, setExporting] = useState(false);
	const [exportPercent, setExportPercent] = useState(0);
	const [exportResult, setExportResult] = useState<{ id: string; name: string; size: number } | null>(null);
	const [muteIn, setMuteIn] = useState('');
	const [muteOut, setMuteOut] = useState('');
	const [dragTotal, setDragTotal] = useState<number | null>(null);
	const [posters, setPosters] = useState<Record<string, string>>({});
	const [thumbs, setThumbs] = useState<Record<string, { t: number; url: string }[]>>({});
	const generatingThumbs = useRef<Set<string>>(new Set());
	const [wholeMoving, setWholeMoving] = useState(false);
	const [rippling, setRippling] = useState(false);
	const clipsRef = useRef<Clip[]>([]);
	clipsRef.current = clips;
	const [viewportWidth, setViewportWidth] = useState(0);

	const canvasRef = useRef<HTMLCanvasElement>(null);
	const trackRef = useRef<HTMLDivElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const videoEls = useRef<Record<string, HTMLVideoElement | null>>({});
	const activeIdRef = useRef<string | null>(null);
	const wallRef = useRef(0);
	const timeRef = useRef(0);
	const rafRef = useRef<number | null>(null);
	const bgmRef = useRef<HTMLAudioElement>(null);
	const audioCtxRef = useRef<AudioContext | null>(null);
	const gainRef = useRef<GainNode | null>(null);
	const dragRef = useRef<{
		clipId: string;
		mode: 'move' | 'left' | 'right';
		startX: number;
		origStart: number;
		origIn: number;
		origDuration: number;
		width: number;
		total: number;
	} | null>(null);

	const total = useMemo(() => {
		let end = 0;
		clips.forEach((clip) => {
			end = Math.max(end, clip.start + clip.duration);
		});
		return end;
	}, [clips]);

	const selected = clips.find((clip) => clip.id === selectedId) ?? null;

	const sortedClips = useMemo(() => [...clips].sort((a, b) => a.start - b.start), [clips]);

	useEffect(
		() => () => {
			if (rafRef.current) cancelAnimationFrame(rafRef.current);
			audioCtxRef.current?.close().catch(() => undefined);
		},
		[]
	);

	function clipAt(seconds: number) {
		return clips.find((clip) => seconds >= clip.start && seconds < clip.start + clip.duration) ?? null;
	}

	function drawFrame(video: HTMLVideoElement | null) {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const context = canvas.getContext('2d');
		if (!context) return;
		context.fillStyle = '#000';
		context.fillRect(0, 0, canvas.width, canvas.height);
		if (!video || video.readyState < 2 || !video.videoWidth) return;
		const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
		const width = video.videoWidth * scale;
		const height = video.videoHeight * scale;
		context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
	}

	function pauseVideoElements() {
		Object.values(videoEls.current).forEach((video) => video?.pause());
	}

	function pauseVideos() {
		pauseVideoElements();
		bgmRef.current?.pause();
	}

	function ensureAudioGraph() {
		if (audioCtxRef.current || !bgmRef.current) return;
		try {
			const Ctx: typeof AudioContext =
				window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
			const context = new Ctx();
			const source = context.createMediaElementSource(bgmRef.current);
			const gain = context.createGain();
			gain.gain.value = bgmVolume;
			source.connect(gain).connect(context.destination);
			audioCtxRef.current = context;
			gainRef.current = gain;
		} catch (err) {
			console.warn('Web Audio 初始化失败', err);
		}
	}

	function syncBgm(seconds: number, autoplay: boolean) {
		const audio = bgmRef.current;
		if (!audio || !bgm) return;
		const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : undefined;
		const target = bgmLoop && duration ? seconds % duration : Math.min(seconds, duration ?? seconds);
		if (Math.abs(audio.currentTime - target) > 0.3) audio.currentTime = target;
		if (autoplay && audio.paused) void audio.play().catch(() => undefined);
		if (!autoplay && !audio.paused) audio.pause();
	}

	function applyTime(seconds: number, autoplay: boolean) {
		const clip = clipAt(seconds);
		if (!clip) {
			// 空隙：只停视频，背景音乐继续
			pauseVideoElements();
			drawFrame(null);
			if (bgmRef.current && playing) void bgmRef.current.play().catch(() => undefined);
			return;
		}

		const sourceTime = clip.inPoint + (seconds - clip.start);
		const video = videoEls.current[clip.id];
		if (!video) return;

		if (activeIdRef.current !== clip.id) {
			const previous = activeIdRef.current ? videoEls.current[activeIdRef.current] : null;
			previous?.pause();
			activeIdRef.current = clip.id;
			video.currentTime = sourceTime;
		} else if (Math.abs(video.currentTime - sourceTime) > 0.2) {
			video.currentTime = sourceTime;
		}

		video.muted = clip.mutes.some((mute) => sourceTime >= mute.start && sourceTime <= mute.end);

		if (autoplay) {
			if (video.paused) void video.play().catch(() => undefined);
		} else if (!video.paused) {
			video.pause();
		}

		drawFrame(video);
	}

	const applyTimeRef = useRef(applyTime);
	const syncBgmRef = useRef(syncBgm);
	applyTimeRef.current = applyTime;
	syncBgmRef.current = syncBgm;

	useEffect(() => {
		if (!playing) {
			if (rafRef.current) cancelAnimationFrame(rafRef.current);
			return;
		}
		const step = () => {
			const seconds = Math.min(total, (performance.now() - wallRef.current) / 1000);
			timeRef.current = seconds;
			setTime(seconds);
			const scroller = scrollRef.current;
			if (scroller) scroller.scrollLeft = seconds * PX_PER_SECOND;
			applyTimeRef.current(seconds, true);
			syncBgmRef.current(seconds, true);
			if (seconds >= total) {
				pauseVideos();
				setPlaying(false);
				setStatus('播放结束');
				return;
			}
			rafRef.current = requestAnimationFrame(step);
		};
		rafRef.current = requestAnimationFrame(step);
		return () => {
			if (rafRef.current) cancelAnimationFrame(rafRef.current);
		};
	}, [playing, total]);

	useEffect(() => {
		if (gainRef.current) gainRef.current.gain.value = bgmVolume;
		else if (bgmRef.current) bgmRef.current.volume = bgmVolume;
	}, [bgmVolume]);

	useEffect(() => {
		const element = scrollRef.current;
		if (!element) return;
		const update = () => setViewportWidth(element.clientWidth);
		update();
		const observer = new ResizeObserver(update);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	useEffect(() => {
		audioCtxRef.current?.close().catch(() => undefined);
		audioCtxRef.current = null;
		gainRef.current = null;
	}, [bgm?.id]);

	function play() {
		if (clips.length === 0) return;
		const from = timeRef.current >= total - 0.05 ? 0 : timeRef.current;
		timeRef.current = from;
		wallRef.current = performance.now() - from * 1000;
		ensureAudioGraph();
		void audioCtxRef.current?.resume().catch(() => undefined);
		setPlaying(true);
		setStatus('播放中');
		applyTimeRef.current(from, true);
		syncBgmRef.current(from, true);
	}

	function pause() {
		setPlaying(false);
		pauseVideos();
		setStatus('已暂停');
	}

	function seek(next: number) {
		const target = clamp(next, 0, total);
		timeRef.current = target;
		setTime(target);
		applyTimeRef.current(target, false);
		const audio = bgmRef.current;
		if (audio && bgm) {
			const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : undefined;
			audio.currentTime = bgmLoop && duration ? target % duration : Math.min(target, duration ?? target);
			if (playing) void audio.play().catch(() => undefined);
		}
		if (playing) wallRef.current = performance.now() - target * 1000;
	}

	function updateClip(id: string, updater: (clip: Clip) => Clip) {
		setClips((previous) => previous.map((clip) => (clip.id === id ? updater(clip) : clip)));
	}

	function startClipDrag(event: React.PointerEvent<HTMLElement>, clip: Clip, mode: 'move' | 'left' | 'right') {
		event.preventDefault();
		event.stopPropagation();
		if (playing) pause();
		setSelectedId(clip.id);
		setStatus(mode === 'move' ? '拖动片段…' : mode === 'left' ? '裁剪片段头部…' : '裁剪片段尾部…');

		const track = trackRef.current;
		if (!track) return;
		const width = track.getBoundingClientRect().width;
		if (width <= 0) return;

		const frozenTotal = Math.max(total, 0.1);
		setDragTotal(frozenTotal);
		dragRef.current = {
			clipId: clip.id,
			mode,
			startX: event.clientX,
			origStart: clip.start,
			origIn: clip.inPoint,
			origDuration: clip.duration,
			width,
			total: frozenTotal
		};

		const move = (moveEvent: PointerEvent) => {
			const drag = dragRef.current;
			if (!drag) return;
			const delta = (moveEvent.clientX - drag.startX) / PX_PER_SECOND;
			const snapThreshold = 10 / PX_PER_SECOND;

			setClips((previous) =>
				previous.map((item) => {
					if (item.id !== drag.clipId) return item;
					const others = previous.filter((other) => other.id !== item.id).sort((a, b) => a.start - b.start);

					if (drag.mode === 'move') {
						const proposed = Math.max(0, drag.origStart + delta);
						const before = [...others].reverse().find((other) => other.start <= proposed);
						const after = others.find((other) => other.start >= proposed);
						const minStart = before ? before.start + before.duration : 0;
						const maxStart = after ? after.start - item.duration : Number.POSITIVE_INFINITY;
						if (maxStart < minStart - 0.01) return item;
						let start = clamp(proposed, minStart, Math.max(minStart, maxStart));
						// 吸附：贴着前一个片段结尾，或紧邻后一个片段开头
						if (Math.abs(start - minStart) <= snapThreshold) start = minStart;
						if (Number.isFinite(maxStart) && Math.abs(start - maxStart) <= snapThreshold) start = maxStart;
						return { ...item, start };
					}

					const next = others.find((other) => other.start > item.start);
					const maxEnd = next ? next.start : Number.POSITIVE_INFINITY;

					if (drag.mode === 'left') {
						const maxDuration = Math.max(0.2, Math.min(item.sourceDuration, maxEnd - item.start));
						const nextIn = clamp(
							drag.origIn + delta,
							0,
							drag.origIn + Math.max(0.2, drag.origDuration) - 0.2
						);
						const shift = nextIn - drag.origIn;
						let duration = clamp(drag.origDuration - shift, 0.2, Math.max(0.2, maxDuration));
						if (next && Math.abs(item.start + duration - next.start) <= snapThreshold) {
							duration = Math.max(0.2, next.start - Math.max(0, drag.origStart + shift));
						}
						return { ...item, inPoint: nextIn, start: Math.max(0, drag.origStart + shift), duration };
					}

					let duration = clamp(
						drag.origDuration + delta,
						0.2,
						Math.max(0.2, Math.min(item.sourceDuration - item.inPoint, maxEnd - item.start))
					);
					if (next && Math.abs(item.start + duration - next.start) <= snapThreshold) {
						duration = Math.max(0.2, next.start - item.start);
					}
					return { ...item, duration };
				})
			);
		};

		const up = () => {
			// 兜底：如果本次拖动产生了重叠，回退到拖动前的位置/入点/时长
			let blocked = false;
			const drag = dragRef.current;
			const current = drag ? clipsRef.current.find((clip) => clip.id === drag.clipId) : undefined;
			if (current && drag) {
				const overlaps = clipsRef.current.some(
					(other) =>
						other.id !== current.id &&
						current.start < other.start + other.duration - 0.01 &&
						other.start < current.start + current.duration - 0.01
				);
				if (overlaps) {
					blocked = true;
					setClips((previous) =>
						previous.map((clip) =>
							clip.id === current.id
								? { ...clip, start: drag.origStart, inPoint: drag.origIn, duration: drag.origDuration }
								: clip
						)
					);
				}
			}
			// ripple：左侧修剪后把当前片段及后续片段整体左移，闭合前面的空隙（带过渡动画）
			if (current && drag && drag.mode === 'left') {
				setRippling(true);
				window.setTimeout(() => {
					setClips((previous) => {
						const active = previous.find((clip) => clip.id === current.id);
						if (!active) return previous;
						const prevEnd = previous.reduce(
							(max, clip) =>
								clip.id !== active.id && clip.start + clip.duration <= active.start + 0.01
									? Math.max(max, clip.start + clip.duration)
									: max,
							0
						);
						const gap = active.start - prevEnd;
						if (gap <= 0.01) return previous;
						return previous.map((clip) =>
							clip.id === active.id || clip.start >= active.start - 0.01
								? { ...clip, start: Math.max(0, clip.start - gap) }
								: clip
						);
					});
					window.setTimeout(() => setRippling(false), 260);
				}, 0);
			}
			dragRef.current = null;
			setDragTotal(null);
			setStatus(blocked ? '已阻止片段重叠' : '');
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
		};

		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
	}

	function beginPlayheadDrag(event: React.PointerEvent<HTMLElement>) {
		event.preventDefault();
		event.stopPropagation();
		if (playing) pause();
		const track = trackRef.current;
		if (!track) return;

		const rect = track.getBoundingClientRect();
		const apply = (clientX: number) => {
			seek(clamp((clientX - rect.left - TRACK_PAD) / PX_PER_SECOND, 0, total));
		};
		// 按下即定位，单击也能移动播放头
		apply(event.clientX);

		const move = (moveEvent: PointerEvent) => apply(moveEvent.clientX);
		const up = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
	}

	function handleScroll() {
		const scroller = scrollRef.current;
		if (!scroller) return;
		const next = clamp(scroller.scrollLeft / PX_PER_SECOND, 0, total);
		if (Math.abs(next - timeRef.current) < 0.05) return;
		if (playing) pause();
		timeRef.current = next;
		setTime(next);
		applyTimeRef.current(next, false);
	}

	function beginWholeMove(event: React.PointerEvent<HTMLElement>) {
		if (playing) pause();
		const snapshot = clips.map((clip) => ({ id: clip.id, start: clip.start }));
		const minStart = Math.min(...snapshot.map((item) => item.start));
		const startX = event.clientX;
		setWholeMoving(true);
		setStatus('整体移动所有片段…');

		const move = (moveEvent: PointerEvent) => {
			const raw = (moveEvent.clientX - startX) / PX_PER_SECOND;
			const delta = Math.max(raw, -minStart);
			setClips((previous) =>
				previous.map((clip) => {
					const origin = snapshot.find((item) => item.id === clip.id);
					return origin ? { ...clip, start: origin.start + delta } : clip;
				})
			);
		};
		const up = () => {
			setWholeMoving(false);
			setStatus('');
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
	}

	function beginPan(event: React.PointerEvent<HTMLElement>) {
		event.preventDefault();
		event.stopPropagation();
		if (event.shiftKey && clips.length > 0) {
			beginWholeMove(event);
			return;
		}
		const scroller = scrollRef.current;
		if (!scroller) return;
		if (playing) pause();

		const startX = event.clientX;
		const startScroll = scroller.scrollLeft;
		const move = (moveEvent: PointerEvent) => {
			scroller.scrollLeft = startScroll - (moveEvent.clientX - startX);
		};
		const up = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
	}

	function capturePoster(clipId: string, video: HTMLVideoElement) {
		if (!video.videoWidth || posters[clipId]) return;
		const canvas = document.createElement('canvas');
		canvas.width = 160;
		canvas.height = 90;
		const context = canvas.getContext('2d');
		if (!context) return;
		try {
			context.drawImage(video, 0, 0, canvas.width, canvas.height);
			const url = canvas.toDataURL('image/jpeg', 0.6);
			setPosters((previous) => (previous[clipId] ? previous : { ...previous, [clipId]: url }));
		} catch {
			// 跨域或画面未就绪时忽略
		}
	}

	async function generateThumbs(assetId: string, url: string, duration: number) {
		if (thumbs[assetId] || generatingThumbs.current.has(assetId)) return;
		// 最多同时生成两个素材的缩略图，避免大量 seek 卡顿
		while (generatingThumbs.current.size >= 2) {
			await new Promise((resolve) => window.setTimeout(resolve, 200));
		}
		if (generatingThumbs.current.has(assetId)) return;
		generatingThumbs.current.add(assetId);
		const video = document.createElement('video');
		video.src = url;
		video.muted = true;
		video.preload = 'auto';
		try {
			await new Promise<void>((resolve, reject) => {
				video.addEventListener('loadeddata', () => resolve(), { once: true });
				video.addEventListener('error', () => reject(new Error('load')), { once: true });
			});
			const canvas = document.createElement('canvas');
			canvas.width = 160;
			canvas.height = 90;
			const context = canvas.getContext('2d');
			if (!context) return;
			const frames: { t: number; url: string }[] = [];
			const step = THUMB_STEP;
			for (let t = 0; t < duration; t += step) {
				await new Promise<void>((resolve) => {
					video.addEventListener('seeked', () => resolve(), { once: true });
					video.currentTime = Math.min(t, Math.max(0, duration - 0.05));
					window.setTimeout(resolve, 400);
				});
				try {
					context.drawImage(video, 0, 0, canvas.width, canvas.height);
					frames.push({ t, url: canvas.toDataURL('image/jpeg', 0.5) });
					// 分批刷新，长视频生成过程中也能逐步看到缩略图
					if (frames.length % 25 === 0) {
						setThumbs((previous) => ({ ...previous, [assetId]: [...frames] }));
					}
				} catch {
					// 忽略单帧失败
				}
			}
			setThumbs((previous) => ({ ...previous, [assetId]: frames }));
		} catch {
			// 加载失败时保持无缩略图
		} finally {
			generatingThumbs.current.delete(assetId);
			video.src = '';
		}
	}

	function splitAtPlayhead() {
		const t = timeRef.current;
		const clip = clipAt(t);
		if (!clip) {
			setError('播放头不在任何片段上');
			return;
		}
		const local = t - clip.start;
		if (local < 0.1 || local > clip.duration - 0.1) {
			setError('播放头太靠近片段边缘，无法分割');
			return;
		}
		setError('');
		const second: Clip = {
			...clip,
			id: `${clip.id}-b-${Date.now()}`,
			start: clip.start + local,
			inPoint: clip.inPoint + local,
			duration: clip.duration - local,
			mutes: clip.mutes.map((mute) => ({ ...mute }))
		};
		const first: Clip = { ...clip, duration: local };
		setClips((previous) => previous.map((item) => (item.id === clip.id ? first : item)).concat(second));
		setSelectedId(second.id);
	}

	function removeClip(id: string) {
		if (playing) pause();
		const remaining = clips.filter((clip) => clip.id !== id);
		setClips(remaining);
		if (selectedId === id) setSelectedId(null);
		setTime(0);
		timeRef.current = 0;
		activeIdRef.current = null;
	}

	async function addClips(files: FileList | File[] | null) {
		if (!files) return;
		const list = Array.from(files).filter(
			(file) => file.type.startsWith('video/') || /\.(mp4|mov|mkv|avi|webm|m4v|ts|mts)$/i.test(file.name)
		);
		if (list.length === 0) return;
		setError('');
		setStatus(`正在上传 ${list.length} 个片段…`);
		try {
			const batchStart = total;
			let cursor = batchStart;
			for (let index = 0; index < list.length; index += 1) {
				setStatus(`正在上传 ${index + 1}/${list.length}：${list[index].name}`);
				const asset = await uploadAsset(list[index]);
				const clip: Clip = {
					id: `${asset.id}-${Date.now()}-${index}`,
					assetId: asset.id,
					name: asset.name,
					url: `/file-api/video-edit/asset/${asset.id}`,
					sourceDuration: asset.duration,
					inPoint: 0,
					duration: asset.duration,
					start: cursor,
					mutes: []
				};
				cursor += asset.duration;
				setClips((previous) => [...previous, clip]);
				setSelectedId(clip.id);
				void generateThumbs(asset.id, clip.url, asset.duration);
			}
			setStatus('片段已加入时间轴');
			requestAnimationFrame(() => {
				const scroller = scrollRef.current;
				if (scroller) scroller.scrollLeft = batchStart * PX_PER_SECOND;
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : '上传失败');
			setStatus('');
		}
	}

	async function pickBgm(file: File | undefined) {
		if (!file) return;
		setError('');
		setStatus(`正在上传背景音乐 ${file.name}…`);
		try {
			const asset = await uploadAsset(file);
			setBgm({ id: asset.id, name: asset.name, url: `/file-api/video-edit/asset/${asset.id}` });
			setStatus('背景音乐已就绪');
		} catch (err) {
			setError(err instanceof Error ? err.message : '上传失败');
		}
	}

	function addMute() {
		if (!selected) return;
		const start = Number(muteIn);
		const end = Number(muteOut);
		if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
			setError('请填写有效的静音区间（源视频时间，单位秒）');
			return;
		}
		updateClip(selected.id, (clip) => ({ ...clip, mutes: [...clip.mutes, { start, end }] }));
		setMuteIn('');
		setMuteOut('');
	}

	async function exportTimeline() {
		if (clips.length === 0) return;
		pause();
		setExporting(true);
		setExportPercent(0);
		setExportResult(null);
		setError('');
		setStatus('正在导出时间轴…');
		try {
			const response = await fetch('/file-api/video-edit/compose', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					clips: clips.map((clip) => ({
						assetId: clip.assetId,
						inPoint: clip.inPoint,
						duration: clip.duration,
						start: clip.start,
						mutes: clip.mutes
					})),
					bgm: bgm ? { assetId: bgm.id, volume: bgmVolume, loop: bgmLoop } : null
				})
			});
			if (!response.ok || !response.body) {
				const data = (await response.json().catch(() => null)) as { error?: string } | null;
				throw new Error(data?.error ?? `导出失败（HTTP ${response.status}）`);
			}
			await readNdjson(response.body, (message) => {
				if (message.type === 'progress') setExportPercent(Number(message.percent) || 0);
				else if (message.type === 'done') {
					setExportPercent(100);
					setExportResult({ id: String(message.id), name: String(message.name), size: Number(message.size) || 0 });
					setStatus('导出完成');
				} else if (message.type === 'error') throw new Error(String(message.message));
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : '导出失败');
			setStatus('');
		} finally {
			setExporting(false);
		}
	}

	const contentWidth = Math.max(total * PX_PER_SECOND, 1);

	return (
		<div className="mx-auto mt-20 mb-20 w-full max-w-3xl px-5">
			<div className="flex items-center justify-between">
				<div>
					<h1 className="text-xl font-bold text-black">视频剪辑</h1>
					<p className="mt-1 text-xs text-stone-500">
						播放头固定居中，拖动时间轴浏览，Shift + 拖动空白处整体移动所有片段 · 编辑器 v9
					</p>
				</div>
				<a href="/filesGround" className="text-xs text-blue-600 hover:underline">
					返回首页
				</a>
			</div>

			<div className="mt-5 rounded-xl bg-white p-4 shadow-sm">
				<canvas ref={canvasRef} width={1280} height={720} className="w-full rounded-lg bg-black" />

				<div className="mt-3 flex items-center gap-3">
					<button
						type="button"
						onClick={() => (playing ? pause() : play())}
						disabled={clips.length === 0}
						className="rounded bg-blue-500 px-4 py-2 text-sm text-white hover:bg-blue-600 disabled:opacity-40"
					>
						{playing ? '暂停' : '播放'}
					</button>
					<span className="font-mono text-xs text-stone-600">
						{formatTime(time)} / {formatTime(total)}
					</span>
					<span className="ml-auto text-xs text-stone-400">{status}</span>
				</div>

				<div className="relative mt-2">
					<div ref={scrollRef} onScroll={handleScroll} className="timeline-scroll w-full overflow-x-auto">
					<div
						ref={trackRef}
						data-track
						style={{ width: viewportWidth + total * PX_PER_SECOND }}
						className={`relative h-20 touch-none rounded-lg ${wholeMoving ? 'ring-2 ring-blue-400' : ''}`}
						onPointerDown={beginPan}
					>
						{clips.map((clip) => (
							<div
								key={clip.id}
								data-clip
								className={`absolute inset-y-1 overflow-hidden rounded border ${
									rippling ? 'transition-[left] duration-200 ease-out' : ''
								} ${
									selectedId === clip.id ? 'border-blue-400 bg-blue-500/60' : 'border-white/20 bg-blue-500/35'
								}`}
								style={{
									left: viewportWidth / 2 + clip.start * PX_PER_SECOND,
									width: clip.duration * PX_PER_SECOND
								}}
								onPointerDown={(event) => startClipDrag(event, clip, 'move')}
								title={`${clip.name} · 起点 ${formatTime(clip.start)} · 时长 ${formatTime(clip.duration)}`}
							>
								{(thumbs[clip.assetId] ?? []).map((frame) => (
									<img
										key={frame.t}
										src={frame.url}
										alt=""
										className="pointer-events-none absolute top-0 h-full"
										style={{
											left: (frame.t - clip.inPoint) * PX_PER_SECOND,
											width: THUMB_STEP * PX_PER_SECOND,
											objectFit: 'cover'
										}}
									/>
								))}
								<div className="pointer-events-none absolute inset-0 bg-black/30" />
								<span className="pointer-events-none absolute left-1 top-1 truncate pr-3 text-[10px] text-white drop-shadow">
									{clip.name}
								</span>
								<span className="pointer-events-none absolute bottom-1 left-1 text-[10px] text-white/80 drop-shadow">
									{formatTime(clip.duration)}
								</span>
							</div>
						))}
						{clips.map((clip) => {
							const handleWidth = trimHandleWidth(clip.duration * PX_PER_SECOND);
							const leftEdge = viewportWidth / 2 + clip.start * PX_PER_SECOND;
							const rightEdge = viewportWidth / 2 + (clip.start + clip.duration) * PX_PER_SECOND;
							return (
								<div key={`${clip.id}-handles`}>
									<div
										className={`absolute inset-y-1 z-30 ${rippling ? 'transition-[left] duration-200 ease-out' : ''} flex cursor-ew-resize select-none items-center justify-center rounded border border-white/50 active:ring-2 active:ring-white/80 ${
											selectedId === clip.id
												? 'bg-blue-400/95 hover:bg-blue-300'
												: 'bg-white/75 hover:bg-white'
										}`}
										style={{ left: leftEdge - handleWidth, width: handleWidth }}
										onPointerDown={(event) => startClipDrag(event, clip, 'left')}
										title="拖动裁剪片段头部"
									>
										<span className="h-1/2 w-0.5 rounded-full bg-stone-600/70" />
									</div>
									<div
										className={`absolute inset-y-1 z-30 ${rippling ? 'transition-[left] duration-200 ease-out' : ''} flex cursor-ew-resize select-none items-center justify-center rounded border border-white/50 active:ring-2 active:ring-white/80 ${
											selectedId === clip.id
												? 'bg-blue-400/95 hover:bg-blue-300'
												: 'bg-white/75 hover:bg-white'
										}`}
										style={{ left: rightEdge, width: handleWidth }}
										onPointerDown={(event) => startClipDrag(event, clip, 'right')}
										title="拖动裁剪片段尾部"
									>
										<span className="h-1/2 w-0.5 rounded-full bg-stone-600/70" />
									</div>
								</div>
							);
						})}
					</div>
				</div>
					<div
						className="mt-1 flex h-10 w-full cursor-grab touch-none select-none items-center justify-center rounded-lg bg-stone-100 text-[10px] text-stone-400"
						onPointerDown={beginPan}
						title="拖动浏览时间轴；Shift + 拖动整体移动"
					>
						<span className="pointer-events-none">拖动空白处浏览 · Shift + 拖动整体移动</span>
					</div>
					<div className="pointer-events-none absolute inset-y-0 left-1/2 z-50 w-4 -translate-x-1/2">
						<div className="flex h-full w-full flex-col items-center">
							<div className="h-0 w-0 border-l-[7px] border-r-[7px] border-t-[9px] border-l-transparent border-r-transparent border-t-red-500" />
							<div className="w-[2px] flex-1 bg-red-500 shadow-[0_0_4px_rgba(239,68,68,0.75)]" />
						</div>
					</div>
				</div>

				<div className="mt-3 flex flex-wrap items-center gap-2">
					<label className="cursor-pointer rounded border border-[#d6d6df] px-3 py-1.5 text-xs text-stone-600 hover:bg-stone-50">
						+ 添加视频片段
						<input
							type="file"
							multiple
							accept="video/*,.mkv,.ts,.mts"
							className="hidden"
							onChange={(event) => {
								const files = Array.from(event.target.files ?? []);
								event.target.value = '';
								void addClips(files);
							}}
						/>
					</label>

					<button
						type="button"
						onClick={splitAtPlayhead}
						disabled={clips.length === 0}
						className="rounded border border-[#d6d6df] px-3 py-1.5 text-xs text-stone-600 hover:bg-stone-50 disabled:opacity-40"
					>
						在播放头分割
					</button>

					<button
						type="button"
						onClick={() => selectedId && removeClip(selectedId)}
						disabled={!selectedId}
						className="rounded border border-red-200 px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-40"
					>
						删除所选片段
					</button>

					<label className="cursor-pointer rounded border border-[#d6d6df] px-3 py-1.5 text-xs text-stone-600 hover:bg-stone-50">
						{bgm ? `背景音乐：${bgm.name}` : '+ 背景音乐'}
						<input
							type="file"
							accept="audio/*,.mp3,.m4a,.aac,.wav,.ogg,.flac"
							className="hidden"
							onChange={(event) => {
								const file = event.target.files?.[0];
								event.target.value = '';
								void pickBgm(file);
							}}
						/>
					</label>

					<label className="flex items-center gap-1 text-xs text-stone-600">
						音量
						<input
							type="range"
							min="0"
							max="1"
							step="0.05"
							value={bgmVolume}
							onChange={(event) => setBgmVolume(Number(event.target.value))}
							className="w-20"
						/>
					</label>

					<label className="flex items-center gap-1 text-xs text-stone-600">
						<input type="checkbox" checked={bgmLoop} onChange={(event) => setBgmLoop(event.target.checked)} />
						循环
					</label>
				</div>

				<div className="mt-3 flex flex-wrap items-center gap-3">
					<button
						type="button"
						onClick={() => void exportTimeline()}
						disabled={exporting || clips.length === 0}
						className="rounded bg-green-600 px-4 py-2 text-xs text-white hover:bg-green-700 disabled:opacity-40"
					>
						{exporting ? `导出中 ${exportPercent.toFixed(1)}%` : '导出时间轴'}
					</button>
					{exportResult && (
						<a
							href={`/file-api/video-edit/${exportResult.id}`}
							download={exportResult.name}
							className="text-xs text-green-700 underline"
						>
							下载导出结果
						</a>
					)}
				</div>

				{selected && (
					<div className="mt-4 rounded-lg border border-[#ececf2] p-3">
						<p className="text-xs font-medium text-stone-700">选中片段：{selected.name}</p>
						<div className="mt-2 grid grid-cols-2 gap-3 text-xs text-stone-600 sm:grid-cols-4">
							<label>
								起点
								<input
									type="number"
									min={0}
									step={0.1}
									value={Number(selected.start.toFixed(2))}
									onChange={(event) =>
										updateClip(selected.id, (clip) => ({ ...clip, start: Math.max(0, Number(event.target.value) || 0) }))
									}
									className="mt-1 w-full rounded border border-[#d6d6df] px-2 py-1"
								/>
							</label>
							<label>
								入点
								<input
									type="number"
									min={0}
									step={0.1}
									value={Number(selected.inPoint.toFixed(2))}
									onChange={(event) =>
										updateClip(selected.id, (clip) => {
											const inPoint = clamp(Number(event.target.value) || 0, 0, clip.sourceDuration - 0.2);
											return { ...clip, inPoint, duration: Math.min(clip.duration, clip.sourceDuration - inPoint) };
										})
									}
									className="mt-1 w-full rounded border border-[#d6d6df] px-2 py-1"
								/>
							</label>
							<label>
								时长
								<input
									type="number"
									min={0.2}
									step={0.1}
									value={Number(selected.duration.toFixed(2))}
									onChange={(event) =>
										updateClip(selected.id, (clip) => ({
											...clip,
											duration: clamp(Number(event.target.value) || 0.2, 0.2, clip.sourceDuration - clip.inPoint)
										}))
									}
									className="mt-1 w-full rounded border border-[#d6d6df] px-2 py-1"
								/>
							</label>
						</div>

						<div className="mt-3 text-xs text-stone-600">
							<p className="mb-1">静音区间（源视频时间，秒）</p>
							<div className="flex items-end gap-2">
								<input
									value={muteIn}
									onChange={(event) => setMuteIn(event.target.value)}
									placeholder="开始 0"
									className="w-24 rounded border border-[#d6d6df] px-2 py-1"
								/>
								<input
									value={muteOut}
									onChange={(event) => setMuteOut(event.target.value)}
									placeholder="结束 5"
									className="w-24 rounded border border-[#d6d6df] px-2 py-1"
								/>
								<button type="button" onClick={addMute} className="rounded border border-blue-200 px-2 py-1 text-blue-600">
									添加
								</button>
							</div>
							{selected.mutes.length > 0 && (
								<ul className="mt-2 space-y-1">
									{selected.mutes.map((mute, index) => (
										<li key={`${mute.start}-${mute.end}-${index}`} className="flex items-center gap-2">
											<span>
												{formatTime(mute.start)} - {formatTime(mute.end)}
											</span>
											<button
												type="button"
												onClick={() =>
													updateClip(selected.id, (clip) => ({
														...clip,
														mutes: clip.mutes.filter((_, i) => i !== index)
													}))
												}
												className="text-red-500"
											>
												删除
											</button>
										</li>
									))}
								</ul>
							)}
						</div>
					</div>
				)}

				{clips.length > 0 && (
					<ul className="mt-3 divide-y divide-[#ececf2] rounded-lg border border-[#ececf2] text-sm">
						{clips.map((clip) => (
							<li key={clip.id} className="flex items-center gap-2 px-3 py-2">
								<span className="min-w-0 flex-1 truncate">{clip.name}</span>
								<span className="text-xs text-stone-400">
									起点 {formatTime(clip.start)} · 时长 {formatTime(clip.duration)}
								</span>
								<button type="button" onClick={() => setSelectedId(clip.id)} className="text-xs text-blue-600">
									选中
								</button>
							</li>
						))}
					</ul>
				)}

				{error && <p className="mt-3 rounded bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
			</div>

			<div className="hidden">
				{clips.map((clip) => (
					<video
						key={clip.id}
						ref={(element) => {
							videoEls.current[clip.id] = element;
						}}
						src={clip.url}
						preload="auto"
						playsInline
						onSeeked={(event) => capturePoster(clip.id, event.currentTarget)}
						onLoadedData={(event) => {
							const video = event.currentTarget;
							if (clip.inPoint > 0) {
								video.currentTime = clip.inPoint;
							} else {
								// 入点为 0 时不会触发 seeked，加载完直接抓一帧
								capturePoster(clip.id, video);
							}
							if (activeIdRef.current === null) {
								activeIdRef.current = clip.id;
								drawFrame(video);
							}
						}}
					/>
				))}
			</div>

			{bgm && <audio ref={bgmRef} src={bgm.url} loop={bgmLoop} className="hidden" />}
		</div>
	);
}
