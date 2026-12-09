'use client';

import { useEffect, useRef, useState } from 'react';
import TimelinePreview from './timeline/TimelinePreview';

type Tool = 'split' | 'merge' | 'audio' | 'mute';

type Asset = {
	id: string;
	name: string;
	size: number;
	duration: number;
	width: number;
	height: number;
	hasVideo: boolean;
	hasAudio: boolean;
};

type Result = { id: string; name: string; size: number; originalSize: number };

type StreamMessage =
	| { type: 'meta'; id: string; duration: number; name: string }
	| { type: 'progress'; percent: number; speed: string; outTime: number }
	| { type: 'done'; id: string; name: string; size: number; originalSize: number }
	| { type: 'error'; message: string };

const TOOLS: { value: Tool; label: string }[] = [
	{ value: 'split', label: '分割 / 裁剪' },
	{ value: 'merge', label: '合并片段' },
	{ value: 'audio', label: '添加音频' },
	{ value: 'mute', label: '片段静音' }
];

function formatBytes(bytes: number) {
	if (!bytes) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB'];
	const power = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
	return `${(bytes / 1024 ** power).toFixed(power === 0 ? 0 : 1)} ${units[power]}`;
}

function formatDuration(seconds: number) {
	if (!seconds || !Number.isFinite(seconds)) return '--:--';
	const total = Math.max(0, Math.round(seconds));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const pad = (value: number) => String(value).padStart(2, '0');
	return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function formatClock(seconds: number) {
	const safe = Math.max(0, seconds || 0);
	const m = Math.floor(safe / 60);
	const s = Math.floor(safe % 60);
	return `${m}:${String(s).padStart(2, '0')}`;
}

function parseClock(value: string, fallback: number): number {
	const trimmed = value.trim();
	if (!trimmed) return fallback;
	const parts = trimmed.split(':').map((part) => Number(part));
	if (parts.some((part) => !Number.isFinite(part) || part < 0)) return fallback;
	if (parts.length === 1) return parts[0];
	if (parts.length === 2) return parts[0] * 60 + parts[1];
	if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
	return fallback;
}

function clamp(value: number, min: number, max: number) {
	return Math.min(max, Math.max(min, value));
}

async function readNdjson(body: ReadableStream<Uint8Array>, onMessage: (message: StreamMessage) => void) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';

	const flush = () => {
		let index = buffer.indexOf('\n');
		while (index >= 0) {
			const line = buffer.slice(0, index).trim();
			buffer = buffer.slice(index + 1);
			if (line) onMessage(JSON.parse(line) as StreamMessage);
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
	if (tail) onMessage(JSON.parse(tail) as StreamMessage);
}

function timeFromPointer(track: HTMLElement, clientX: number, duration: number) {
	const rect = track.getBoundingClientRect();
	if (rect.width <= 0) return 0;
	const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
	return Number((ratio * duration).toFixed(3));
}

function Timeline({
	tool,
	duration,
	current,
	onSeek,
	onCreateRange,
	disabled,
	children
}: {
	tool: Tool;
	duration: number;
	current: number;
	onSeek: (time: number) => void;
	onCreateRange?: (start: number, end: number) => void;
	disabled?: boolean;
	children?: React.ReactNode;
}) {
	const trackRef = useRef<HTMLDivElement>(null);
	const dragStartRef = useRef<number | null>(null);
	const [drag, setDrag] = useState<{ start: number; end: number } | null>(null);

	const handleDown = (event: React.PointerEvent<HTMLDivElement>) => {
		if (disabled || duration <= 0 || !trackRef.current) return;
		const time = timeFromPointer(trackRef.current, event.clientX, duration);
		if (!onCreateRange || tool !== 'mute') {
			onSeek(time);
			return;
		}
		dragStartRef.current = time;
		setDrag({ start: time, end: time });
		event.currentTarget.setPointerCapture(event.pointerId);
	};

	const handleMove = (event: React.PointerEvent<HTMLDivElement>) => {
		if (dragStartRef.current === null || !trackRef.current) return;
		const time = timeFromPointer(trackRef.current, event.clientX, duration);
		setDrag({ start: Math.min(dragStartRef.current, time), end: Math.max(dragStartRef.current, time) });
	};

	const handleUp = () => {
		if (drag && onCreateRange && drag.end - drag.start >= 0.15) {
			onCreateRange(Number(drag.start.toFixed(2)), Number(drag.end.toFixed(2)));
		}
		dragStartRef.current = null;
		setDrag(null);
	};

	const ticks = duration > 0 ? Array.from({ length: 5 }, (_, index) => (duration * index) / 4) : [];
	const percent = (value: number) => `${clamp((value / duration) * 100, 0, 100)}%`;

	return (
		<div className={`mt-3 select-none ${disabled ? 'opacity-50' : ''}`}>
			<div
				ref={trackRef}
				data-track
				className={`relative h-14 w-full touch-none overflow-hidden rounded-lg bg-[#e6e6ee] ${
					tool === 'mute' ? 'cursor-crosshair' : 'cursor-pointer'
				}`}
				onPointerDown={handleDown}
				onPointerMove={handleMove}
				onPointerUp={handleUp}
				onPointerCancel={handleUp}
			>
				{ticks.map((tick, index) => (
					<div key={index} className="absolute inset-y-0 border-l border-white/80" style={{ left: percent(tick) }} />
				))}

				{children}

				{drag && (
					<div
						className="absolute inset-y-0 bg-blue-500/25"
						style={{ left: percent(drag.start), width: percent(drag.end - drag.start) }}
					/>
				)}

				{duration > 0 && (
					<div
						className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-blue-600"
						style={{ left: percent(current) }}
					/>
				)}
			</div>

			<div className="mt-1 flex justify-between text-[10px] text-stone-400">
				{ticks.map((tick, index) => (
					<span key={index}>{formatDuration(tick)}</span>
				))}
			</div>
		</div>
	);
}

export default function VideoEditWorkspace() {
	const [tool, setTool] = useState<Tool>('split');
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState('');
	const [percent, setPercent] = useState(0);
	const [speed, setSpeed] = useState('');
	const [error, setError] = useState('');
	const [result, setResult] = useState<Result | null>(null);

	const [source, setSource] = useState<Asset | null>(null);
	const [previewUrl, setPreviewUrl] = useState<string | null>(null);
	const [currentTime, setCurrentTime] = useState(0);
	const videoRef = useRef<HTMLVideoElement>(null);
	const timelineRef = useRef<{ seek: (time: number) => void; pause: () => void } | null>(null);
	const previewRef = useRef<string | null>(null);
	const audioPreviewRef = useRef<string | null>(null);
	const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);

	const [splitStart, setSplitStart] = useState(0);
	const [splitEnd, setSplitEnd] = useState(0);
	const [startText, setStartText] = useState('0:00');
	const [endText, setEndText] = useState('0:00');

	const [mergeAssets, setMergeAssets] = useState<Asset[]>([]);
	const [draggingIndex, setDraggingIndex] = useState<number | null>(null);

	const [audioAsset, setAudioAsset] = useState<Asset | null>(null);
	const [keepOriginal, setKeepOriginal] = useState(true);
	const [volume, setVolume] = useState(1);

	const [muteRanges, setMuteRanges] = useState<{ start: number; end: number }[]>([]);
	const [manualStart, setManualStart] = useState('');
	const [manualEnd, setManualEnd] = useState('');
	const [dragOver, setDragOver] = useState<'load' | 'merge' | null>(null);

	useEffect(
		() => () => {
			if (previewRef.current) URL.revokeObjectURL(previewRef.current);
			if (audioPreviewRef.current) URL.revokeObjectURL(audioPreviewRef.current);
		},
		[]
	);

	function setVideoPreview(file: File | null) {
		if (previewRef.current) URL.revokeObjectURL(previewRef.current);
		previewRef.current = file ? URL.createObjectURL(file) : null;
		setPreviewUrl(previewRef.current);
		setCurrentTime(0);
	}

	function setAudioPreview(file: File | null) {
		if (audioPreviewRef.current) URL.revokeObjectURL(audioPreviewRef.current);
		audioPreviewRef.current = file ? URL.createObjectURL(file) : null;
		setAudioPreviewUrl(audioPreviewRef.current);
	}

	async function uploadFile(file: File): Promise<Asset> {
		const response = await fetch(`/file-api/video-edit/upload?name=${encodeURIComponent(file.name)}`, {
			method: 'POST',
			body: file,
			headers: { 'Content-Type': 'application/octet-stream' }
		});
		const data = (await response.json().catch(() => null)) as { asset?: Asset; error?: string } | null;
		if (!response.ok || !data?.asset) {
			throw new Error(data?.error ?? `上传失败（HTTP ${response.status}）`);
		}
		return data.asset;
	}

	function resetResult() {
		setResult(null);
		setError('');
		setPercent(0);
		setSpeed('');
	}

	async function loadVideo(file: File | undefined) {
		if (!file) return;
		resetResult();
		setVideoPreview(file);
		setBusy(true);
		setStatus(`正在上传 ${file.name}…`);
		try {
			const asset = await uploadFile(file);
			setSource(asset);
			setSplitStart(0);
			setSplitEnd(asset.duration);
			setStartText('0:00');
			setEndText(formatClock(asset.duration));
			setMuteRanges([]);
			setMergeAssets([asset]);
			setTool('split');
			setStatus('素材已就绪，点工具栏选择操作');
		} catch (err) {
			setError(err instanceof Error ? err.message : '上传失败');
			setStatus('');
		} finally {
			setBusy(false);
		}
	}

	async function addMergeFiles(files: File[] | null) {
		if (!files || files.length === 0) return;
		resetResult();
		setBusy(true);
		const added: Asset[] = [];
		try {
			for (let index = 0; index < files.length; index += 1) {
				setStatus(`正在上传片段 ${index + 1}/${files.length}：${files[index].name}`);
				added.push(await uploadFile(files[index]));
			}
			setMergeAssets((previous) => [...previous, ...added]);
			setStatus('片段已加入合并列表');
		} catch (err) {
			setError(err instanceof Error ? err.message : '上传失败');
			if (added.length > 0) setMergeAssets((previous) => [...previous, ...added]);
		} finally {
			setBusy(false);
		}
	}

	async function adoptResult(id: string): Promise<Asset> {
		const response = await fetch('/file-api/video-edit/adopt', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ id })
		});
		const data = (await response.json().catch(() => null)) as { asset?: Asset; error?: string } | null;
		if (!response.ok || !data?.asset) {
			throw new Error(data?.error ?? `载入结果失败（HTTP ${response.status}）`);
		}

		const asset = data.asset;
		if (previewRef.current) {
			URL.revokeObjectURL(previewRef.current);
			previewRef.current = null;
		}
		setSource(asset);
		setPreviewUrl(`/file-api/video-edit/asset/${asset.id}`);
		setCurrentTime(0);
		setSplitStart(0);
		setSplitEnd(asset.duration);
		setStartText('0:00');
		setEndText(formatClock(asset.duration));
		setMuteRanges([]);
		setMergeAssets([asset]);
		setTool('split');
		return asset;
	}

	async function runEdit(payload: Record<string, unknown>, options?: { adoptOnDone?: boolean }) {
		resetResult();
		setBusy(true);
		setStatus('正在剪辑…');
		const collected: { value: Result | null } = { value: null };

		try {
			const response = await fetch('/file-api/video-edit', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload)
			});

			if (!response.ok || !response.body) {
				const data = (await response.json().catch(() => null)) as { error?: string } | null;
				throw new Error(data?.error ?? `请求失败（HTTP ${response.status}）`);
			}

			await readNdjson(response.body, (message) => {
				if (message.type === 'progress') {
					setPercent(message.percent);
					setSpeed(message.speed);
				} else if (message.type === 'done') {
					collected.value = { id: message.id, name: message.name, size: message.size, originalSize: message.originalSize };
					setPercent(100);
					setResult(collected.value);
					setStatus('剪辑完成');
				} else if (message.type === 'error') {
					throw new Error(message.message);
				}
			});

			if (collected.value && options?.adoptOnDone) {
				setStatus('正在把结果载入编辑器…');
				try {
					await adoptResult(collected.value.id);
					setStatus('已生成新片段，可继续编辑');
				} catch (adoptError) {
					setError(adoptError instanceof Error ? adoptError.message : '结果载入失败，请直接下载');
				}
			}

			return collected.value;
		} catch (err) {
			setError(err instanceof Error ? err.message : '剪辑失败');
			setStatus('');
			return null;
		} finally {
			setBusy(false);
		}
	}

	function seekTo(time: number) {
		setCurrentTime(time);
		timelineRef.current?.seek(time);
	}

	function applySplitStart(value: number) {
		const next = clamp(value, 0, Math.max(0, (source?.duration ?? 0) - 0.1));
		const bounded = Math.min(next, splitEnd - 0.1);
		setSplitStart(bounded);
		setStartText(formatClock(bounded));
	}

	function applySplitEnd(value: number) {
		const max = source?.duration ?? 0;
		const next = clamp(value, splitStart + 0.1, max);
		setSplitEnd(next);
		setEndText(formatClock(next));
	}

	function beginSplitHandle(event: React.PointerEvent<HTMLElement>, which: 'start' | 'end') {
		event.preventDefault();
		event.stopPropagation();
		const track = (event.currentTarget as HTMLElement).closest('[data-track]') as HTMLElement | null;
		if (!track) return;
		const duration = source?.duration ?? 0;
		const move = (moveEvent: PointerEvent) => {
			const time = timeFromPointer(track, moveEvent.clientX, duration);
			if (which === 'start') applySplitStart(time);
			else applySplitEnd(time);
		};
		const up = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
	}

	function addManualRange() {
		const start = parseClock(manualStart, NaN);
		const end = parseClock(manualEnd, NaN);
		if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
			setError('请填写有效的静音区间，例如 0:05 到 0:10');
			return;
		}
		setError('');
		setMuteRanges((previous) => [...previous, { start, end }]);
		setManualStart('');
		setManualEnd('');
	}

	function moveMergeAsset(from: number, to: number) {
		if (from === to) return;
		setMergeAssets((previous) => {
			const next = [...previous];
			const [item] = next.splice(from, 1);
			next.splice(to, 0, item);
			return next;
		});
	}

	const duration = source?.duration ?? 0;
	const mergeTotal = mergeAssets.reduce((total, asset) => total + asset.duration, 0);

	const canRun =
		!busy &&
		Boolean(source) &&
		((tool === 'split' && splitEnd - splitStart > 0.1) ||
			(tool === 'merge' && mergeAssets.length >= 2) ||
			(tool === 'audio' && Boolean(audioAsset)) ||
			(tool === 'mute' && muteRanges.length > 0));

	return (
		<div className="mx-auto mt-20 mb-20 w-full max-w-2xl px-5">
			<h1 className="text-center text-2xl font-bold text-black">视频剪辑</h1>
			<p className="text-center text-stone-700">先加载视频，再点工具栏里的操作；下方时间轴可直接预览与导出</p>

			<div className="mt-6 rounded-xl bg-white p-5 shadow-sm">
				{!source ? (
					<label
						onDragOver={(event) => {
							event.preventDefault();
							setDragOver('load');
						}}
						onDragLeave={() => setDragOver(null)}
						onDrop={(event) => {
							event.preventDefault();
							setDragOver(null);
							const file = event.dataTransfer.files?.[0];
							if (file) void loadVideo(file);
						}}
						className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-12 text-center ${
							dragOver === 'load' ? 'border-blue-500 bg-blue-50' : 'border-[#d6d6df] hover:border-blue-400'
						}`}
					>
						<span className="text-base text-stone-600">点击加载视频，或把视频拖到这里</span>
						<span className="text-xs text-stone-400">支持 mp4 / mov / mkv / avi / webm，加载后选择操作</span>
						<input
							type="file"
							accept="video/*,.mkv,.ts,.mts"
							className="hidden"
							disabled={busy}
							onChange={(event) => {
								const file = event.target.files?.[0];
								event.target.value = '';
								void loadVideo(file);
							}}
						/>
					</label>
				) : (
					<>
						<div className="flex items-center justify-between gap-3">
							<div className="min-w-0">
								<p className="truncate text-sm font-medium text-[#33333b]">{source.name}</p>
								<p className="text-xs text-stone-400">
									{formatDuration(source.duration)} · {formatBytes(source.size)}
									{source.width ? ` · ${source.width}×${source.height}` : ''}
								</p>
							</div>
							<label className="shrink-0 cursor-pointer rounded border border-[#d6d6df] px-3 py-1.5 text-xs text-stone-600 hover:bg-stone-50">
								更换视频
								<input
									type="file"
									accept="video/*,.mkv,.ts,.mts"
									className="hidden"
									disabled={busy}
									onChange={(event) => {
										const file = event.target.files?.[0];
										event.target.value = '';
										void loadVideo(file);
									}}
								/>
							</label>
						</div>

						<div className="mt-3">
							<TimelinePreview
								ref={timelineRef}
								compact
								seed={{ id: source.id, name: source.name, duration: source.duration }}
							/>
						</div>

						<div className="mt-4 grid grid-cols-4 gap-2">
							{TOOLS.map((item) => (
								<button
									key={item.value}
									type="button"
									disabled={busy}
									onClick={() => {
										setTool(item.value);
										setError('');
									}}
									className={`rounded-lg border px-1 py-2 text-xs transition-colors disabled:opacity-50 ${
										tool === item.value
											? 'border-blue-500 bg-blue-50 font-medium text-blue-600'
											: 'border-[#d6d6df] text-stone-600 hover:border-blue-300'
									}`}
								>
									{item.label}
								</button>
							))}
						</div>

						<Timeline
							tool={tool}
							duration={duration}
							current={currentTime}
							onSeek={seekTo}
							onCreateRange={(start, end) => setMuteRanges((previous) => [...previous, { start, end }])}
							disabled={busy}
						>
							{tool === 'split' && (
								<div
									className="absolute inset-y-0 border-x-2 border-blue-500 bg-blue-500/20"
									style={{
										left: `${(splitStart / Math.max(duration, 0.001)) * 100}%`,
										width: `${((splitEnd - splitStart) / Math.max(duration, 0.001)) * 100}%`
									}}
								>
									<button
										type="button"
										aria-label="调整开始时间"
										onPointerDown={(event) => beginSplitHandle(event, 'start')}
										className="absolute -left-1.5 top-1/2 h-8 w-3 -translate-y-1/2 cursor-ew-resize rounded bg-blue-600"
									/>
									<button
										type="button"
										aria-label="调整结束时间"
										onPointerDown={(event) => beginSplitHandle(event, 'end')}
										className="absolute -right-1.5 top-1/2 h-8 w-3 -translate-y-1/2 cursor-ew-resize rounded bg-blue-600"
									/>
								</div>
							)}

							{tool === 'mute' &&
								muteRanges.map((range, index) => (
									<div
										key={`${range.start}-${range.end}-${index}`}
										className="absolute inset-y-0 border-x border-red-500 bg-red-500/30"
										style={{
											left: `${(range.start / Math.max(duration, 0.001)) * 100}%`,
											width: `${((range.end - range.start) / Math.max(duration, 0.001)) * 100}%`
										}}
									>
										<button
											type="button"
											onPointerDown={(event) => event.stopPropagation()}
											onClick={() => setMuteRanges((previous) => previous.filter((_, i) => i !== index))}
											className="absolute right-0.5 top-0.5 rounded bg-red-600 px-1 text-[10px] leading-4 text-white"
										>
											×
										</button>
									</div>
								))}
						</Timeline>

						{tool === 'split' && (
							<div className="mt-4 space-y-3">
								<div className="grid grid-cols-2 gap-3">
									<label className="text-sm text-stone-600">
										开始时间
										<input
											value={startText}
											onChange={(event) => setStartText(event.target.value)}
											onBlur={() => applySplitStart(parseClock(startText, splitStart))}
											className="mt-1 w-full rounded border border-[#d6d6df] px-3 py-2 text-sm"
										/>
									</label>
									<label className="text-sm text-stone-600">
										结束时间
										<input
											value={endText}
											onChange={(event) => setEndText(event.target.value)}
											onBlur={() => applySplitEnd(parseClock(endText, splitEnd))}
											className="mt-1 w-full rounded border border-[#d6d6df] px-3 py-2 text-sm"
										/>
									</label>
								</div>
								<button
									type="button"
									disabled={!canRun}
									onClick={() =>
										void runEdit(
											{ op: 'split', assetId: source?.id, start: splitStart, end: splitEnd },
											{ adoptOnDone: true }
										)
									}
									className="w-full rounded bg-blue-500 px-4 py-2 text-white hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
								>
									截取所选片段
								</button>
							</div>
						)}

						{tool === 'merge' && (
							<div className="mt-4 space-y-3">
								<div className="flex h-12 overflow-hidden rounded-lg bg-[#e6e6ee]">
									{mergeAssets.map((asset, index) => (
										<div
											key={asset.id}
											draggable={!busy}
											onDragStart={() => setDraggingIndex(index)}
											onDragOver={(event) => event.preventDefault()}
											onDrop={() => {
												if (draggingIndex !== null) moveMergeAsset(draggingIndex, index);
												setDraggingIndex(null);
											}}
											className="flex h-full shrink-0 cursor-grab items-center justify-center border-r border-white bg-blue-400/40 text-[10px] text-blue-900"
											style={{ width: `${(asset.duration / Math.max(mergeTotal, 0.001)) * 100}%` }}
											title={asset.name}
										>
											{index + 1}
										</div>
									))}
								</div>
								<p className="text-[11px] text-stone-400">拖动色块调整顺序；当前视频默认为第 1 段</p>

								<ul className="divide-y divide-[#ececf2] rounded-lg border border-[#ececf2]">
									{mergeAssets.map((asset, index) => (
										<li key={asset.id} className="flex items-center gap-2 px-3 py-2 text-sm">
											<span className="w-5 text-xs text-stone-400">{index + 1}</span>
											<span className="min-w-0 flex-1 truncate text-[#33333b]">{asset.name}</span>
											<span className="shrink-0 text-xs text-stone-400">{formatDuration(asset.duration)}</span>
											<button
												type="button"
												onClick={() => setMergeAssets((previous) => previous.filter((item) => item.id !== asset.id))}
												disabled={busy || asset.id === source?.id}
												className="shrink-0 px-1 text-xs text-red-500 disabled:opacity-30"
											>
												删除
											</button>
										</li>
									))}
								</ul>

								<label
									onDragOver={(event) => {
										event.preventDefault();
										setDragOver('merge');
									}}
									onDragLeave={() => setDragOver(null)}
									onDrop={(event) => {
										event.preventDefault();
										setDragOver(null);
										void addMergeFiles(Array.from(event.dataTransfer.files ?? []));
									}}
									className={`flex cursor-pointer items-center justify-center rounded-lg border-2 border-dashed px-4 py-4 text-center text-xs ${
										dragOver === 'merge'
											? 'border-blue-500 bg-blue-50 text-blue-600'
											: 'border-[#d6d6df] text-stone-600 hover:border-blue-400'
									}`}
								>
									+ 添加要合并的片段（点击选择或直接拖文件进来）
									<input
										type="file"
										multiple
										accept="video/*,.mkv,.ts,.mts"
										className="hidden"
										disabled={busy}
										onChange={(event) => {
											// 先转成数组再清空 input：FileList 是活引用，清空后会变空
											const files = Array.from(event.target.files ?? []);
											event.target.value = '';
											void addMergeFiles(files);
										}}
									/>
								</label>

								<button
									type="button"
									disabled={!canRun}
									onClick={() => void runEdit({ op: 'merge', assetIds: mergeAssets.map((asset) => asset.id) })}
									className="w-full rounded bg-blue-500 px-4 py-2 text-white hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
								>
									合并为一条视频
								</button>
							</div>
						)}

						{tool === 'audio' && (
							<div className="mt-4 space-y-3">
								<label className="flex cursor-pointer items-center justify-center rounded-lg border-2 border-dashed border-[#d6d6df] px-4 py-5 text-center text-sm text-stone-600 hover:border-blue-400">
									{audioAsset ? `音频：${audioAsset.name}` : '点击选择音频'}
									<input
										type="file"
										accept="audio/*,.mp3,.m4a,.aac,.wav,.ogg,.flac"
										className="hidden"
										disabled={busy}
										onChange={async (event) => {
											const file = event.target.files?.[0];
											event.target.value = '';
											if (!file) return;
											resetResult();
											setAudioPreview(file);
											setBusy(true);
											setStatus(`正在上传 ${file.name}…`);
											try {
												const asset = await uploadFile(file);
												setAudioAsset(asset);
												setStatus('音频已就绪');
											} catch (err) {
												setError(err instanceof Error ? err.message : '上传失败');
											} finally {
												setBusy(false);
											}
										}}
									/>
								</label>

								{audioPreviewUrl && <audio src={audioPreviewUrl} controls className="w-full" />}

								<label className="flex items-center gap-2 text-sm text-stone-600">
									<input
										type="checkbox"
										checked={keepOriginal}
										onChange={(event) => setKeepOriginal(event.target.checked)}
										className="h-4 w-4"
									/>
									保留原声（关闭则用新音频替换）
								</label>

								<label className="block text-sm text-stone-600">
									新音频音量：{volume.toFixed(1)} 倍
									<input
										type="range"
										min="0.1"
										max="2"
										step="0.1"
										value={volume}
										onChange={(event) => setVolume(Number(event.target.value))}
										className="mt-1 w-full"
									/>
								</label>

								<button
									type="button"
									disabled={!canRun}
									onClick={() =>
										void runEdit({
											op: 'audio',
											videoId: source?.id,
											audioId: audioAsset?.id,
											keepOriginal,
											volume
										})
									}
									className="w-full rounded bg-blue-500 px-4 py-2 text-white hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
								>
									添加音频并导出
								</button>
							</div>
						)}

						{tool === 'mute' && (
							<div className="mt-4 space-y-3">
								<p className="text-[11px] text-stone-400">在时间轴上按住拖动即可框选静音区间，点区间右上角 × 删除</p>

								<div className="flex items-end gap-2">
									<input
										value={manualStart}
										onChange={(event) => setManualStart(event.target.value)}
										placeholder="开始 0:05"
										className="min-w-0 flex-1 rounded border border-[#d6d6df] px-3 py-2 text-sm"
									/>
									<span className="pb-2 text-stone-400">-</span>
									<input
										value={manualEnd}
										onChange={(event) => setManualEnd(event.target.value)}
										placeholder="结束 0:10"
										className="min-w-0 flex-1 rounded border border-[#d6d6df] px-3 py-2 text-sm"
									/>
									<button
										type="button"
										onClick={addManualRange}
										disabled={busy}
										className="shrink-0 rounded border border-blue-200 px-3 py-2 text-xs text-blue-600 hover:bg-blue-50 disabled:opacity-50"
									>
										添加
									</button>
								</div>

								{muteRanges.length > 0 && (
									<ul className="divide-y divide-[#ececf2] rounded-lg border border-[#ececf2] text-sm">
										{muteRanges.map((range, index) => (
											<li
												key={`${range.start}-${range.end}-list-${index}`}
												className="flex items-center justify-between px-3 py-2"
											>
												<span className="text-stone-600">
													{formatClock(range.start)} - {formatClock(range.end)}
												</span>
												<button
													type="button"
													onClick={() => setMuteRanges((previous) => previous.filter((_, i) => i !== index))}
													className="text-xs text-red-500"
												>
													删除
												</button>
											</li>
										))}
									</ul>
								)}

								<button
									type="button"
									disabled={!canRun}
									onClick={() => void runEdit({ op: 'mute', videoId: source?.id, ranges: muteRanges })}
									className="w-full rounded bg-blue-500 px-4 py-2 text-white hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
								>
									静音所选片段
								</button>
							</div>
						)}
					</>
				)}

				{busy && (
					<div className="mt-5">
						<div className="h-2.5 overflow-hidden rounded-full bg-gray-200">
							<div
								className="h-2.5 rounded-full bg-linear-to-r from-green-500 to-blue-500 transition-[width] duration-300"
								style={{ width: percent > 0 ? `${percent}%` : '35%' }}
							/>
						</div>
						<div className="mt-2 flex justify-between text-xs text-stone-500">
							<span>{status}</span>
							<span>{percent > 0 ? `${percent.toFixed(1)}%${speed ? ` · ${speed}` : ''}` : ''}</span>
						</div>
					</div>
				)}

				{result && (
					<div className="mt-4 rounded-lg bg-green-50 px-3 py-3 text-sm text-green-800">
						<p>
							{formatBytes(result.originalSize)} → {formatBytes(result.size)}
						</p>
						<a
							href={`/file-api/video-edit/${result.id}`}
							download={result.name}
							className="mt-2 inline-block rounded bg-green-600 px-4 py-2 text-white hover:bg-green-700"
						>
							下载剪辑结果
						</a>
						<button
							type="button"
							onClick={() => {
								void adoptResult(result.id).catch((err) =>
									setError(err instanceof Error ? err.message : '载入失败')
								);
							}}
							className="ml-2 mt-2 inline-block rounded border border-green-600 px-4 py-2 text-green-700 hover:bg-green-100"
						>
							继续编辑此结果
						</button>
					</div>
				)}

				{error && <p className="mt-4 rounded bg-red-50 px-3 py-2 text-sm break-all text-red-600">{error}</p>}

				<p className="mt-4 text-center text-xs text-stone-400">
					需要服务器安装 FFmpeg；剪辑结果在服务器保留 1 小时，请及时下载
				</p>
			</div>
		</div>
	);
}
