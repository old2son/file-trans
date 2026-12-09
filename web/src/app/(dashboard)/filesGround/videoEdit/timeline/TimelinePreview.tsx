'use client';

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';

type Clip = { id: string; name: string; url: string; sourceDuration: number; inPoint: number; duration: number };
type UploadedAsset = {
	id: string;
	name: string;
	duration: number;
	hasVideo?: boolean;
	hasAudio?: boolean;
};

function formatTime(seconds: number) {
	const total = Math.max(0, Math.floor(seconds || 0));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const pad = (value: number) => String(value).padStart(2, '0');
	return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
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

async function uploadAsset(file: File, kind: 'video' | 'audio'): Promise<UploadedAsset> {
	const response = await fetch(`/file-api/video-edit/upload?name=${encodeURIComponent(file.name)}`, {
		method: 'POST',
		body: file,
		headers: { 'Content-Type': 'application/octet-stream' }
	});
	const data = (await response.json().catch(() => null)) as { asset?: UploadedAsset; error?: string } | null;
	if (!response.ok || !data?.asset) {
		throw new Error(data?.error ?? `${kind === 'video' ? '视频' : '音频'}上传失败（HTTP ${response.status}）`);
	}
	return data.asset;
}

type TimelineHandle = { seek: (time: number) => void; pause: () => void };

const TimelinePreview = forwardRef<
	TimelineHandle,
	{
		embedded?: boolean;
		compact?: boolean;
		seed?: { id: string; name: string; duration: number };
	}
>(function TimelinePreview({ embedded = false, compact = false, seed }, ref) {
	const [clips, setClips] = useState<Clip[]>([]);
	const [bgm, setBgm] = useState<{ name: string; url: string; id: string } | null>(null);
	const [bgmVolume, setBgmVolume] = useState(0.5);
	const [bgmLoop, setBgmLoop] = useState(true);
	const [playing, setPlaying] = useState(false);
	const [time, setTime] = useState(0);
	const [status, setStatus] = useState('');
	const [error, setError] = useState('');
	const [dragIndex, setDragIndex] = useState<number | null>(null);
	const [exporting, setExporting] = useState(false);
	const [exportPercent, setExportPercent] = useState(0);
	const [exportResult, setExportResult] = useState<{ id: string; name: string; size: number } | null>(null);

	const canvasRef = useRef<HTMLCanvasElement>(null);
	const videoEls = useRef<Record<string, HTMLVideoElement | null>>({});
	const activeIdRef = useRef<string | null>(null);
	const wallRef = useRef(0);
	const timeRef = useRef(0);
	const rafRef = useRef<number | null>(null);
	const bgmRef = useRef<HTMLAudioElement>(null);
	const audioCtxRef = useRef<AudioContext | null>(null);
	const gainRef = useRef<GainNode | null>(null);
	const objectUrls = useRef<string[]>([]);

	const offsets = useMemo(() => {
		let cursor = 0;
		return clips.map((clip) => {
			const start = cursor;
			cursor += clip.duration;
			return { start, end: cursor };
		});
	}, [clips]);

	const total = offsets.length > 0 ? offsets[offsets.length - 1].end : 0;

	useEffect(
		() => () => {
			objectUrls.current.forEach((url) => URL.revokeObjectURL(url));
			if (rafRef.current) cancelAnimationFrame(rafRef.current);
			audioCtxRef.current?.close().catch(() => undefined);
		},
		[]
	);

	// 嵌入编辑器时，用当前加载的视频自动填充时间轴
	useEffect(() => {
		if (!seed) return;
		setClips([
			{
				id: seed.id,
				name: seed.name,
				url: `/file-api/video-edit/asset/${seed.id}`,
				sourceDuration: seed.duration,
				inPoint: 0,
				duration: seed.duration
			}
		]);
		activeIdRef.current = null;
		setTime(0);
		timeRef.current = 0;
	}, [seed?.id]);

	function clipIndexAt(seconds: number) {
		if (clips.length === 0) return -1;
		const index = offsets.findIndex((offset) => seconds >= offset.start && seconds < offset.end);
		return index >= 0 ? index : clips.length - 1;
	}

	function drawFrame(video: HTMLVideoElement | null) {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const context = canvas.getContext('2d');
		if (!context) return;

		context.fillStyle = '#000';
		context.fillRect(0, 0, canvas.width, canvas.height);

		if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;

		const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
		const width = video.videoWidth * scale;
		const height = video.videoHeight * scale;
		context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
	}

	function pauseAll() {
		Object.values(videoEls.current).forEach((video) => video?.pause());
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
			console.warn('Web Audio 初始化失败，退回元素音量', err);
		}
	}

	function syncBgm(seconds: number, autoplay: boolean) {
		const audio = bgmRef.current;
		if (!audio || !bgm) return;

		const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : undefined;
		const target = bgmLoop && duration ? seconds % duration : Math.min(seconds, duration ?? seconds);

		if (Math.abs(audio.currentTime - target) > 0.3) {
			audio.currentTime = target;
		}
		if (autoplay && audio.paused) {
			void audio.play().catch(() => undefined);
		}
		if (!autoplay && !audio.paused) {
			audio.pause();
		}
	}

	function applyTime(seconds: number, autoplay: boolean) {
		const index = clipIndexAt(seconds);
		if (index < 0) return;
		const clip = clips[index];
		const offset = seconds - offsets[index].start;
		const target = clamp(clip.inPoint + offset, clip.inPoint, clip.inPoint + clip.duration - 0.05);
		const video = videoEls.current[clip.id];
		if (!video) return;

		if (activeIdRef.current !== clip.id) {
			const previous = activeIdRef.current ? videoEls.current[activeIdRef.current] : null;
			previous?.pause();
			activeIdRef.current = clip.id;
			video.currentTime = target;
		} else if (Math.abs(video.currentTime - target) > 0.2) {
			video.currentTime = target;
		}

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
			applyTimeRef.current(seconds, true);
			syncBgmRef.current(seconds, true);

			if (seconds >= total) {
				pauseAll();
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

	// 换背景音乐时重建音频图：MediaElementSource 绑定的是具体元素，元素换了必须重建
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
		pauseAll();
		setStatus('已暂停');
	}

	function togglePlay() {
		if (playing) pause();
		else play();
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

		if (playing) {
			wallRef.current = performance.now() - target * 1000;
		}
	}

	useImperativeHandle(ref, () => ({ seek, pause }));

	async function addClips(files: FileList | File[] | null) {
		if (!files) return;
		const list = Array.from(files).filter((file) => file.type.startsWith('video/') || /\.(mp4|mov|mkv|avi|webm|m4v|ts|mts)$/i.test(file.name));
		if (list.length === 0) return;

		setError('');
		setStatus(`正在上传 ${list.length} 个片段…`);
		try {
			for (let index = 0; index < list.length; index += 1) {
				setStatus(`正在上传 ${index + 1}/${list.length}：${list[index].name}`);
				const asset = await uploadAsset(list[index], 'video');
				const url = `/file-api/video-edit/asset/${asset.id}`;
				setClips((previous) => [
					...previous,
					{
						id: asset.id,
						name: asset.name,
						url,
						sourceDuration: asset.duration,
						inPoint: 0,
						duration: asset.duration
					}
				]);
			}
			setStatus('片段已加入时间轴');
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
			const asset = await uploadAsset(file, 'audio');
			const url = `/file-api/video-edit/asset/${asset.id}`;
			setBgm({ name: asset.name, url, id: asset.id });
			setStatus('背景音乐已就绪');
		} catch (err) {
			setError(err instanceof Error ? err.message : '上传失败');
		}
	}

	function removeClip(id: string) {
		if (id === activeIdRef.current) activeIdRef.current = null;
		setClips((previous) => previous.filter((clip) => clip.id !== id));
		if (playing) pause();
		setTime(0);
		timeRef.current = 0;
	}

	function moveClip(from: number, to: number) {
		if (from === to) return;
		if (playing) pause();
		setClips((previous) => {
			const next = [...previous];
			const [item] = next.splice(from, 1);
			next.splice(to, 0, item);
			return next;
		});
		activeIdRef.current = null;
		setTime(0);
		timeRef.current = 0;
	}

	function updateClip(id: string, patch: { inPoint?: number; duration?: number }) {
		if (playing) pause();
		setClips((previous) =>
			previous.map((clip) => {
				if (clip.id !== id) return clip;
				const rawIn = patch.inPoint ?? clip.inPoint;
				const rawDuration = patch.duration ?? clip.duration;
				const inPoint = clamp(Number.isFinite(rawIn) ? rawIn : clip.inPoint, 0, Math.max(0, clip.sourceDuration - 0.2));
				const duration = clamp(
					Number.isFinite(rawDuration) ? rawDuration : clip.duration,
					0.2,
					clip.sourceDuration - inPoint
				);
				return { ...clip, inPoint, duration };
			})
		);
	}

	function beginTrim(event: React.PointerEvent<HTMLElement>, clip: Clip) {
		event.preventDefault();
		event.stopPropagation();
		const track = (event.currentTarget as HTMLElement).closest('[data-timeline]') as HTMLElement | null;
		if (!track) return;
		if (playing) pause();

		const width = track.getBoundingClientRect().width;
		if (width <= 0) return;

		const startX = event.clientX;
		const startTotal = total;
		const startDuration = clip.duration;

		const move = (moveEvent: PointerEvent) => {
			const delta = ((moveEvent.clientX - startX) / width) * startTotal;
			setClips((previous) =>
				previous.map((item) =>
					item.id === clip.id
						? { ...item, duration: clamp(startDuration + delta, 0.2, item.sourceDuration - item.inPoint) }
						: item
				)
			);
		};
		const up = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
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
					clips: clips.map((clip) => ({ assetId: clip.id, inPoint: clip.inPoint, duration: clip.duration })),
					bgm: bgm ? { assetId: bgm.id, volume: bgmVolume, loop: bgmLoop } : null
				})
			});

			if (!response.ok || !response.body) {
				const data = (await response.json().catch(() => null)) as { error?: string } | null;
				throw new Error(data?.error ?? `导出失败（HTTP ${response.status}）`);
			}

			await readNdjson(response.body, (message) => {
				if (message.type === 'progress') {
					setExportPercent(Number(message.percent) || 0);
				} else if (message.type === 'done') {
					setExportPercent(100);
					setExportResult({
						id: String(message.id),
						name: String(message.name),
						size: Number(message.size) || 0
					});
					setStatus('导出完成');
				} else if (message.type === 'error') {
					throw new Error(String(message.message));
				}
			});
		} catch (err) {
			setError(err instanceof Error ? err.message : '导出失败');
			setStatus('');
		} finally {
			setExporting(false);
		}
	}

	const progress = total > 0 ? (time / total) * 100 : 0;

	return (
		<div className={embedded ? 'w-full' : 'mx-auto mt-20 mb-20 w-full max-w-3xl px-5'}>
			{!compact && (
				<div className="flex items-center justify-between">
					<div>
						<h1 className={embedded ? 'text-base font-bold text-black' : 'text-xl font-bold text-black'}>时间轴预览</h1>
						<p className="mt-1 text-xs text-stone-500">
							{embedded
								? '当前视频已自动加入时间轴，可继续添加片段；播放与导出使用这里的顺序和入点'
								: '多片段顺序播放 · 播放头定位 · 背景音乐跨片段'}
						</p>
					</div>
					{!embedded && (
						<a href="/filesGround/videoEdit" className="text-xs text-blue-600 hover:underline">
							返回剪辑
						</a>
					)}
				</div>
			)}

			<div className={embedded ? 'mt-4 rounded-xl border border-[#ececf2] bg-[#fafafd] p-4' : 'mt-5 rounded-xl bg-white p-4 shadow-sm'}>
				<canvas ref={canvasRef} width={1280} height={720} className="w-full rounded-lg bg-black" />

				<div className="mt-3 flex items-center gap-3">
					<button
						type="button"
						onClick={togglePlay}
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

				<div
					data-timeline
					className={`relative mt-3 h-16 w-full overflow-hidden rounded-lg bg-[#e6e6ee] ${compact ? 'hidden' : ''}`}
					onPointerDown={(event) => {
						if (total <= 0) return;
						const rect = event.currentTarget.getBoundingClientRect();
						seek(((event.clientX - rect.left) / rect.width) * total);
					}}
				>
					{clips.map((clip, index) => (
						<div
							key={clip.id}
							draggable
							onDragStart={() => setDragIndex(index)}
							onDragOver={(event) => event.preventDefault()}
							onDrop={() => {
								if (dragIndex !== null) moveClip(dragIndex, index);
								setDragIndex(null);
							}}
							className={`absolute inset-y-0 cursor-grab border-r border-white text-[10px] text-blue-900 ${
								index % 2 === 0 ? 'bg-blue-400/40' : 'bg-blue-300/40'
							}`}
							style={{
								left: `${(offsets[index].start / Math.max(total, 0.001)) * 100}%`,
								width: `${(clip.duration / Math.max(total, 0.001)) * 100}%`
							}}
							title={`${clip.name} · 入点 ${formatTime(clip.inPoint)} · 时长 ${formatTime(clip.duration)}`}
						>
							<span className="pointer-events-none absolute left-1 top-1 truncate pr-1">{clip.name}</span>
							<button
								type="button"
								aria-label="拖动裁剪片段"
								onPointerDown={(event) => beginTrim(event, clip)}
								onDragStart={(event) => event.preventDefault()}
								className="absolute right-0 top-0 h-full w-1.5 cursor-ew-resize bg-blue-700/50 hover:bg-blue-700"
							/>
						</div>
					))}
					<div
						className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-red-500"
						style={{ left: `${progress}%` }}
					/>
				</div>

				<div className={`mt-3 flex flex-wrap items-center gap-2 ${compact ? 'hidden' : ''}`}>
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

					<label className="cursor-pointer rounded border border-[#d6d6df] px-3 py-1.5 text-xs text-stone-600 hover:bg-stone-50">
						{bgm ? `背景音乐：${bgm.name}` : '+ 添加背景音乐'}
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

					<label className="flex items-center gap-2 text-xs text-stone-600">
						音量
						<input
							type="range"
							min="0"
							max="1"
							step="0.05"
							value={bgmVolume}
							onChange={(event) => setBgmVolume(Number(event.target.value))}
							className="w-24"
						/>
					</label>

					<label className="flex items-center gap-1 text-xs text-stone-600">
						<input type="checkbox" checked={bgmLoop} onChange={(event) => setBgmLoop(event.target.checked)} />
						循环
					</label>
				</div>

				<div className={`mt-3 flex flex-wrap items-center gap-3 ${compact ? 'hidden' : ''}`}>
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
					<span className="text-[11px] text-stone-400">导出使用当前片段顺序、入点与时长</span>
				</div>

				{!compact && clips.length > 0 && (
					<ul className="mt-3 divide-y divide-[#ececf2] rounded-lg border border-[#ececf2] text-sm">
						{clips.map((clip, index) => (
							<li key={clip.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
								<span className="w-5 text-xs text-stone-400">{index + 1}</span>
								<span className="min-w-0 flex-1 truncate">{clip.name}</span>
								<label className="flex items-center gap-1 text-[11px] text-stone-500">
									入点
									<input
										type="number"
										min={0}
										step={0.1}
										value={Number(clip.inPoint.toFixed(2))}
										onChange={(event) => updateClip(clip.id, { inPoint: Number(event.target.value) })}
										className="w-16 rounded border border-[#d6d6df] px-1 py-0.5"
									/>
								</label>
								<label className="flex items-center gap-1 text-[11px] text-stone-500">
									时长
									<input
										type="number"
										min={0.2}
										step={0.1}
										value={Number(clip.duration.toFixed(2))}
										onChange={(event) => updateClip(clip.id, { duration: Number(event.target.value) })}
										className="w-16 rounded border border-[#d6d6df] px-1 py-0.5"
									/>
								</label>
								<button type="button" onClick={() => removeClip(clip.id)} className="text-xs text-red-500">
									移除
								</button>
							</li>
						))}
					</ul>
				)}

				{error && <p className="mt-3 rounded bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
			</div>

			{/* 隐藏的视频元素：每个片段一个，负责解码与音频 */}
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
						onLoadedData={(event) => {
							const video = event.currentTarget;
							if (clip.inPoint > 0) video.currentTime = clip.inPoint;
							if (activeIdRef.current === null || activeIdRef.current === clip.id) {
								activeIdRef.current = clip.id;
								drawFrame(video);
							}
						}}
						onSeeked={(event) => {
							if (activeIdRef.current === clip.id) drawFrame(event.currentTarget);
						}}
					/>
				))}
			</div>

			{bgm && <audio ref={bgmRef} src={bgm.url} loop={bgmLoop} className="hidden" />}
		</div>
	);
});

export default TimelinePreview;
