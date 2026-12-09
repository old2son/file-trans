import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { JOB_ROOT, ensureJobRoot, ffmpegVersion, runFfmpeg } from '@/lib/ffmpeg';
import { ensureAssetRoot, getAsset, parseTime, type Asset } from '@/lib/videoEdit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

class EditError extends Error {}

type Plan = {
	args: string[];
	duration: number;
	name: string;
	originalSize: number;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const even = (value: number, fallback: number) => {
	const rounded = Math.round(value || fallback);
	return rounded % 2 === 0 ? rounded : rounded + 1;
};

function jsonError(message: string, status: number) {
	return NextResponse.json({ error: message }, { status });
}

function requireVideo(asset: Asset, message = '请上传视频文件') {
	if (!asset.meta.hasVideo) throw new EditError(message);
}

function outputName(assetName: string, suffix: string) {
	return `${path.parse(assetName).name}-${suffix}.mp4`;
}

async function buildPlan(body: unknown): Promise<Plan> {
	if (!body || typeof body !== 'object') throw new EditError('请求格式不正确');
	const payload = body as Record<string, unknown>;
	const op = payload.op;

	if (op === 'split') {
		const asset = await getAsset(String(payload.assetId ?? ''));
		requireVideo(asset);

		const total = asset.meta.duration || 0;
		if (total <= 0) throw new EditError('读取不到视频时长');

		const start = clamp(parseTime(payload.start, 0), 0, Math.max(0, total - 0.2));
		const end = clamp(parseTime(payload.end, total), start + 0.2, total);
		const duration = end - start;
		if (duration < 0.2) throw new EditError('结束时间必须大于开始时间');

		return {
			args: [
				'-hide_banner', '-loglevel', 'error', '-y',
				'-ss', String(start),
				'-i', asset.file,
				'-t', String(duration),
				'-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
				'-c:a', 'aac', '-b:a', '128k',
				'-movflags', '+faststart'
			],
			duration,
			name: outputName(asset.meta.name, 'clip'),
			originalSize: asset.meta.size
		};
	}

	if (op === 'merge') {
		const ids = Array.isArray(payload.assetIds) ? payload.assetIds.map(String) : [];
		if (ids.length < 2) throw new EditError('请至少选择两个视频进行合并');

		const assets = await Promise.all(ids.map((id) => getAsset(id)));
		assets.forEach((asset) => requireVideo(asset, '合并的素材必须都是视频'));

		const width = even(assets[0].meta.width, 1280);
		const height = even(assets[0].meta.height, 720);
		const chains: string[] = [];
		const labels: string[] = [];
		let duration = 0;

		assets.forEach((asset, index) => {
			duration += asset.meta.duration;
			chains.push(
				`[${index}:v]fps=30,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1[v${index}]`
			);
			if (asset.meta.hasAudio) {
				chains.push(`[${index}:a]aresample=44100[a${index}]`);
			} else {
				const silent = Math.max(0.1, asset.meta.duration).toFixed(3);
				chains.push(`anullsrc=channel_layout=stereo:sample_rate=44100,atrim=duration=${silent}[a${index}]`);
			}
			labels.push(`[v${index}][a${index}]`);
		});

		const filter = `${chains.join(';')};${labels.join('')}concat=n=${assets.length}:v=1:a=1[outv][outa]`;

		return {
			args: [
				'-hide_banner', '-loglevel', 'error', '-y',
				...assets.flatMap((asset) => ['-i', asset.file]),
				'-filter_complex', filter,
				'-map', '[outv]', '-map', '[outa]',
				'-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
				'-c:a', 'aac', '-b:a', '128k',
				'-movflags', '+faststart'
			],
			duration,
			name: 'merged.mp4',
			originalSize: assets.reduce((total, asset) => total + asset.meta.size, 0)
		};
	}

	if (op === 'audio') {
		const video = await getAsset(String(payload.videoId ?? ''));
		const audio = await getAsset(String(payload.audioId ?? ''));
		requireVideo(video);
		if (!audio.meta.hasAudio) throw new EditError('请上传音频文件');

		const keepOriginal = payload.keepOriginal !== false;
		const volume = clamp(Number(payload.volume ?? 1) || 1, 0.1, 2);
		const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', video.file, '-i', audio.file];

		if (keepOriginal && video.meta.hasAudio) {
			args.push(
				'-filter_complex',
				`[1:a]volume=${volume}[a1];[0:a][a1]amix=inputs=2:duration=first:dropout_transition=0[aout]`,
				'-map', '0:v:0', '-map', '[aout]'
			);
		} else {
			args.push('-filter_complex', `[1:a]volume=${volume}[aout]`, '-map', '0:v:0', '-map', '[aout]');
		}

		args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart');

		return {
			args,
			duration: video.meta.duration || audio.meta.duration,
			name: outputName(video.meta.name, keepOriginal && video.meta.hasAudio ? 'audio' : 'audio-replaced'),
			originalSize: video.meta.size + audio.meta.size
		};
	}

	if (op === 'mute') {
		const video = await getAsset(String(payload.videoId ?? ''));
		requireVideo(video);
		if (!video.meta.hasAudio) throw new EditError('这个视频没有音轨，无法静音');

		const rawRanges = Array.isArray(payload.ranges) ? payload.ranges : [];
		const ranges = rawRanges
			.map((item) => item as Record<string, unknown>)
			.map((item) => ({ start: parseTime(item.start, 0), end: parseTime(item.end, 0) }))
			.filter((range) => range.end > range.start)
			.slice(0, 20);

		if (ranges.length === 0) throw new EditError('请至少填写一段静音区间');

		const expression = ranges.map((range) => `between(t,${range.start},${range.end})`).join('+');

		return {
			args: [
				'-hide_banner', '-loglevel', 'error', '-y',
				'-i', video.file,
				'-map', '0:v:0', '-map', '0:a:0',
				'-c:v', 'copy',
				'-af', `volume=enable='${expression}':volume=0`,
				'-c:a', 'aac', '-b:a', '128k',
				'-movflags', '+faststart'
			],
			duration: video.meta.duration,
			name: outputName(video.meta.name, 'muted'),
			originalSize: video.meta.size
		};
	}

	throw new EditError('不支持的剪辑类型');
}

export async function POST(req: Request) {
	try {
		await ffmpegVersion();
	} catch (error) {
		return jsonError(error instanceof Error ? error.message : '服务端未安装 ffmpeg', 503);
	}

	let payload: unknown;
	try {
		payload = await req.json();
	} catch {
		return jsonError('请求格式不正确', 400);
	}

	let plan: Plan;
	try {
		await ensureJobRoot();
		await ensureAssetRoot();
		plan = await buildPlan(payload);
	} catch (error) {
		return jsonError(error instanceof Error ? error.message : '参数错误', error instanceof EditError ? 400 : 500);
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
				send({ type: 'error', message: error instanceof Error ? error.message : '剪辑失败' });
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
