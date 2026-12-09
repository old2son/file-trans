import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import { ASSET_ROOT } from '@/lib/videoEdit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MIME: Record<string, string> = {
	'.mp4': 'video/mp4',
	'.m4v': 'video/mp4',
	'.mov': 'video/quicktime',
	'.webm': 'video/webm',
	'.mkv': 'video/x-matroska',
	'.avi': 'video/x-msvideo',
	'.ts': 'video/mp2t',
	'.mts': 'video/mp2t',
	'.mp3': 'audio/mpeg',
	'.m4a': 'audio/mp4',
	'.aac': 'audio/aac',
	'.wav': 'audio/wav',
	'.ogg': 'audio/ogg',
	'.flac': 'audio/flac'
};

async function findAssetFile(id: string): Promise<{ file: string; name: string } | null> {
	const entries = await fsp.readdir(ASSET_ROOT).catch(() => [] as string[]);
	const name = entries.find((entry) => entry.startsWith(`${id}.`) && !entry.endsWith('.json'));
	if (!name) return null;
	return { file: path.join(ASSET_ROOT, name), name };
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
	const { id } = await context.params;
	if (!ID_PATTERN.test(id)) {
		return NextResponse.json({ error: '非法的素材 ID' }, { status: 400 });
	}

	const asset = await findAssetFile(id);
	if (!asset) {
		return NextResponse.json({ error: '素材不存在或已过期' }, { status: 404 });
	}

	const stat = await fsp.stat(asset.file).catch(() => null);
	if (!stat?.isFile()) {
		return NextResponse.json({ error: '素材不存在或已过期' }, { status: 404 });
	}

	const type = MIME[path.extname(asset.name).toLowerCase()] ?? 'application/octet-stream';
	const range = req.headers.get('range');

	if (!range) {
		const body = Readable.toWeb(fs.createReadStream(asset.file)) as unknown as ReadableStream<Uint8Array>;
		return new Response(body, {
			headers: {
				'Content-Type': type,
				'Content-Length': String(stat.size),
				'Accept-Ranges': 'bytes',
				'Cache-Control': 'no-store'
			}
		});
	}

	const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
	if (!match) {
		return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
	}

	let start = match[1] ? Number(match[1]) : 0;
	let end = match[2] ? Number(match[2]) : stat.size - 1;

	// 形如 bytes=-500 的后缀范围
	if (!match[1] && match[2]) {
		const suffix = Number(match[2]);
		start = Math.max(0, stat.size - suffix);
		end = stat.size - 1;
	}

	if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
		return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
	}
	end = Math.min(end, stat.size - 1);

	const body = Readable.toWeb(fs.createReadStream(asset.file, { start, end })) as unknown as ReadableStream<Uint8Array>;
	return new Response(body, {
		status: 206,
		headers: {
			'Content-Type': type,
			'Content-Length': String(end - start + 1),
			'Content-Range': `bytes ${start}-${end}/${stat.size}`,
			'Accept-Ranges': 'bytes',
			'Cache-Control': 'no-store'
		}
	});
}
