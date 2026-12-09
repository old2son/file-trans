import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { JOB_ROOT, ensureJobRoot, resolveFfprobe } from './ffmpeg';

/** 上传的素材放在任务根目录下的 assets 里，和剪辑产物一起走 TTL 清理 */
export const ASSET_ROOT = path.join(JOB_ROOT, 'assets');
export const MAX_ASSET_BYTES = 4 * 1024 * 1024 * 1024;

export const VIDEO_EXT = ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v', '.wmv', '.flv', '.ts', '.mts'];
export const AUDIO_EXT = ['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.flac'];

export class AssetTooLargeError extends Error {}

export type AssetMeta = {
	id: string;
	name: string;
	size: number;
	duration: number;
	width: number;
	height: number;
	hasVideo: boolean;
	hasAudio: boolean;
	createdAt: number;
};

export type Asset = { meta: AssetMeta; file: string };

type ProbeStream = { codec_type?: string; width?: number; height?: number };
type ProbeResult = { format?: { duration?: string; size?: string }; streams?: ProbeStream[] };

export function sanitizeName(raw: string | null, fallback = 'video.mp4'): string {
	const base = path.basename(raw || fallback);
	const clean = base.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120);
	return clean || fallback;
}

export function probeMedia(file: string): Promise<Omit<AssetMeta, 'id' | 'name' | 'createdAt'>> {
	return new Promise((resolve, reject) => {
		execFile(
			resolveFfprobe(),
			['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
			{ windowsHide: true, timeout: 20000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
			(err, stdout) => {
				if (err) {
					reject(new Error('无法读取素材信息，文件可能损坏或格式不受支持'));
					return;
				}
				try {
					const data = JSON.parse(String(stdout)) as ProbeResult;
					const streams = data.streams ?? [];
					const video = streams.find((stream) => stream.codec_type === 'video');
					resolve({
						duration: Number(data.format?.duration ?? 0) || 0,
						size: Number(data.format?.size ?? 0) || 0,
						width: video?.width ?? 0,
						height: video?.height ?? 0,
						hasVideo: Boolean(video),
						hasAudio: streams.some((stream) => stream.codec_type === 'audio')
					});
				} catch {
					reject(new Error('解析素材信息失败'));
				}
			}
		);
	});
}

export async function ensureAssetRoot(): Promise<void> {
	await fsp.mkdir(ASSET_ROOT, { recursive: true });
}

/** 把上传流落盘并探测，返回素材元信息 */
export async function saveAsset(body: ReadableStream<Uint8Array>, name: string): Promise<AssetMeta> {
	await ensureAssetRoot();

	const id = crypto.randomUUID();
	const ext = path.extname(name).toLowerCase();
	if (![...VIDEO_EXT, ...AUDIO_EXT].includes(ext)) {
		throw new Error(`暂不支持 ${ext || '未知'} 格式`);
	}

	const file = path.join(ASSET_ROOT, `${id}${ext}`);
	let received = 0;
	const limiter = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			received += chunk.length;
			if (received > MAX_ASSET_BYTES) {
				callback(new AssetTooLargeError('素材超过 4GB 上限'));
				return;
			}
			callback(null, chunk);
		}
	});

	try {
		await pipeline(Readable.fromWeb(body as unknown as NodeReadableStream), limiter, fs.createWriteStream(file));
		const info = await probeMedia(file);
		if (!info.hasVideo && !info.hasAudio) {
			throw new Error('文件里既没有视频也没有音频轨道');
		}

		const meta: AssetMeta = {
			id,
			name,
			size: info.size || received,
			duration: info.duration,
			width: info.width,
			height: info.height,
			hasVideo: info.hasVideo,
			hasAudio: info.hasAudio,
			createdAt: Date.now()
		};
		await fsp.writeFile(path.join(ASSET_ROOT, `${id}.json`), JSON.stringify(meta));
		return meta;
	} catch (error) {
		await fsp.rm(file, { force: true }).catch(() => undefined);
		throw error;
	}
}

export async function getAsset(id: string): Promise<Asset> {
	if (!/^[0-9a-f-]{36}$/i.test(id)) {
		throw new Error('素材 ID 不合法');
	}

	const meta = await fsp
		.readFile(path.join(ASSET_ROOT, `${id}.json`), 'utf8')
		.then((raw) => JSON.parse(raw) as AssetMeta)
		.catch(() => null);
	if (!meta) {
		throw new Error('素材不存在或已过期，请重新上传');
	}

	const entries = await fsp.readdir(ASSET_ROOT);
	const fileName = entries.find((entry) => entry.startsWith(`${id}.`) && !entry.endsWith('.json'));
	if (!fileName) {
		throw new Error('素材文件不存在，请重新上传');
	}

	return { meta, file: path.join(ASSET_ROOT, fileName) };
}

/** 支持 90 / 1:30 / 00:01:30 三种写法 */
export function parseTime(value: unknown, fallback = 0): number {
	if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : fallback;
	if (!value) return fallback;
	const parts = String(value)
		.trim()
		.split(':')
		.map((part) => Number(part));
	if (parts.length === 0 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return fallback;
	return parts.reduce((total, part) => total * 60 + part, 0);
}

export async function ensureJobRootAndAssets(): Promise<void> {
	await ensureJobRoot();
	await ensureAssetRoot();
}
