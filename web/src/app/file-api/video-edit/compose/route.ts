import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { JOB_ROOT, ensureJobRoot, ffmpegVersion, runFfmpeg } from '@/lib/ffmpeg';
import { ensureAssetRoot, getAsset } from '@/lib/videoEdit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

class ComposeError extends Error {}

type MuteRange = { start: number; end: number };
type ClipSpec = {
	assetId: string;
	inPoint?: number;
	duration?: number;
	start?: number;
	mutes?: MuteRange[];
};
type ComposeBody = {
	clips?: ClipSpec[];
	bgm?: { assetId?: string; volume?: number; loop?: boolean } | null;
};

const even = (value: number, fallback: number) => {
	const rounded = Math.round(value || fallback);
	return rounded % 2 === 0 ? rounded : rounded + 1;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function sanitizeMutes(raw: MuteRange[] | undefined): MuteRange[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.map((item) => ({
			start: Number(item?.start) || 0,
			end: Number(item?.end) || 0
		}))
		.filter((item) => item.end > item.start)
		.slice(0, 20);
}

async function buildPlan(body: ComposeBody) {
	const specs = Array.isArray(body.clips) ? body.clips.slice(0, 50) : [];
	if (specs.length === 0) throw new ComposeError('时间轴上还没有片段');

	const prepared = [];
	for (const spec of specs) {
		const asset = await getAsset(String(spec.assetId ?? ''));
		if (!asset.meta.hasVideo) throw new ComposeError('时间轴里只能是视频片段');
		const sourceDuration = asset.meta.duration || 0;
		const inPoint = clamp(Number(spec.inPoint ?? 0) || 0, 0, Math.max(0, sourceDuration - 0.2));
		const duration = clamp(Number(spec.duration ?? sourceDuration) || sourceDuration, 0.2, sourceDuration - inPoint);
		const start = Math.max(0, Number(spec.start ?? 0) || 0);
		prepared.push({ asset, inPoint, duration, start, mutes: sanitizeMutes(spec.mutes) });
	}
	prepared.sort((a, b) => a.start - b.start);

	const width = even(prepared[0].asset.meta.width, 1280);
	const height = even(prepared[0].asset.meta.height, 720);
	let total = 0;
	prepared.forEach((item) => {
		total = Math.max(total, item.start + item.duration);
	});
	if (total <= 0) throw new ComposeError('时间轴长度无效');

	const inputArgs: string[] = [];
	const chains: string[] = [];
	const segments: string[] = [];
	let cursor = 0;
	let inputIndex = 0;
	let gapIndex = 0;

	prepared.forEach((item) => {
		if (item.start > cursor + 0.05) {
			const gap = item.start - cursor;
			chains.push(`color=c=black:s=${width}x${height}:r=30:d=${gap.toFixed(3)}[gv${gapIndex}]`);
			chains.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${gap.toFixed(3)}[ga${gapIndex}]`);
			segments.push(`[gv${gapIndex}][ga${gapIndex}]`);
			gapIndex += 1;
		}

		inputArgs.push('-ss', item.inPoint.toFixed(3), '-t', item.duration.toFixed(3), '-i', item.asset.file);
		const index = inputIndex;
		inputIndex += 1;

		chains.push(
			`[${index}:v]fps=30,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS[v${index}]`
		);

		let audioFilter = `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS,atrim=duration=${item.duration.toFixed(3)}`;
		const expressions = item.mutes
			.map((mute) => {
				const start = clamp(mute.start - item.inPoint, 0, item.duration);
				const end = clamp(mute.end - item.inPoint, 0, item.duration);
				return end > start ? `between(t,${start.toFixed(3)},${end.toFixed(3)})` : null;
			})
			.filter((value): value is string => Boolean(value));

		if (expressions.length > 0) {
			audioFilter += `,volume=enable='${expressions.join('+')}':volume=0`;
		}
		chains.push(`[${index}:a]${audioFilter}[a${index}]`);
		segments.push(`[v${index}][a${index}]`);

		cursor = Math.max(cursor, item.start + item.duration);
	});

	chains.push(`${segments.join('')}concat=n=${segments.length}:v=1:a=1[vc][ac]`);

	let audioLabel = '[ac]';
	let bgmSize = 0;
	if (body.bgm?.assetId) {
		const bgmAsset = await getAsset(String(body.bgm.assetId));
		if (!bgmAsset.meta.hasAudio) throw new ComposeError('背景音乐没有音频轨道');
		bgmSize = bgmAsset.meta.size;
		const volume = clamp(Number(body.bgm.volume ?? 0.5) || 0.5, 0, 1);
		if (body.bgm.loop !== false) {
			inputArgs.push('-stream_loop', '-1', '-i', bgmAsset.file);
		} else {
			inputArgs.push('-i', bgmAsset.file);
		}
		chains.push(
			`[${inputIndex}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${total.toFixed(3)},volume=${volume}[bgm]`
		);
		chains.push('[ac][bgm]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]');
		audioLabel = '[aout]';
	}

	const args = [
		'-hide_banner',
		'-loglevel',
		'error',
		'-y',
		...inputArgs,
		'-filter_complex',
		chains.join(';'),
		'-map',
		'[vc]',
		'-map',
		audioLabel,
		'-c:v',
		'libx264',
		'-preset',
		'veryfast',
		'-crf',
		'23',
		'-pix_fmt',
		'yuv420p',
		'-c:a',
		'aac',
		'-b:a',
		'128k',
		'-movflags',
		'+faststart'
	];

	return {
		args,
		duration: total,
		name: `timeline-${prepared.length}clips.mp4`,
		originalSize: prepared.reduce((sum, item) => sum + item.asset.meta.size, 0) + bgmSize
	};
}

export async function POST(req: Request) {
	try {
		await ffmpegVersion();
	} catch (error) {
		return NextResponse.json({ error: error instanceof Error ? error.message : '服务端未安装 ffmpeg' }, { status: 503 });
	}

	let body: ComposeBody;
	try {
		body = (await req.json()) as ComposeBody;
	} catch {
		return NextResponse.json({ error: '请求格式不正确' }, { status: 400 });
	}

	let plan: Awaited<ReturnType<typeof buildPlan>>;
	try {
		await ensureJobRoot();
		await ensureAssetRoot();
		plan = await buildPlan(body);
	} catch (error) {
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : '参数错误' },
			{ status: error instanceof ComposeError ? 400 : 500 }
		);
	}

	const id = crypto.randomUUID();
	const jobDir = path.join(JOB_ROOT, id);
	const outputPath = path.join(jobDir, 'output.mp4');
	await fsp.mkdir(jobDir, { recursive: true });

	const args = [...plan.args, '-progress', 'pipe:1', '-nostats', outputPath];
	const encoder = new TextEncoder();
	const abort = new AbortController();

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			let closed = false;
			const send = (message: unknown) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
				} catch {
					closed = true;
				}
			};
			const finish = () => {
				if (closed) return;
				closed = true;
				try {
					controller.close();
				} catch {
					// 客户端已断开
				}
			};

			const onClientGone = () => abort.abort();
			req.signal.addEventListener('abort', onClientGone, { once: true });

			try {
				send({ type: 'meta', id, duration: plan.duration, name: plan.name });

				await runFfmpeg(args, {
					duration: plan.duration,
					signal: abort.signal,
					timeoutMs: Math.min(
						6 * 60 * 60 * 1000,
						Math.max(30 * 60 * 1000, Math.round(plan.duration * 3000) + 10 * 60 * 1000)
					),
					onProgress: (progress) =>
						send({ type: 'progress', percent: progress.percent, speed: progress.speed, outTime: progress.outTime })
				});

				const stat = await fsp.stat(outputPath);
				await fsp.writeFile(
					path.join(jobDir, 'meta.json'),
					JSON.stringify({ name: plan.name, size: stat.size, originalSize: plan.originalSize, createdAt: Date.now() })
				);

				send({ type: 'done', id, name: plan.name, size: stat.size, originalSize: plan.originalSize });
			} catch (error) {
				await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
				send({ type: 'error', message: error instanceof Error ? error.message : '导出失败' });
			} finally {
				req.signal.removeEventListener('abort', onClientGone);
				finish();
			}
		},
		cancel() {
			abort.abort();
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'application/x-ndjson; charset=utf-8',
			'Cache-Control': 'no-store, no-transform',
			'X-Accel-Buffering': 'no'
		}
	});
}
