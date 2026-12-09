import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { JOB_ROOT } from '@/lib/ffmpeg';
import { ASSET_ROOT, ensureAssetRoot, probeMedia } from '@/lib/videoEdit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type JobMeta = { name?: string };

export async function POST(req: Request) {
	let body: { id?: string };
	try {
		body = (await req.json()) as { id?: string };
	} catch {
		return NextResponse.json({ error: '请求格式不正确' }, { status: 400 });
	}

	const id = String(body.id ?? '');
	if (!ID_PATTERN.test(id)) {
		return NextResponse.json({ error: '非法的任务 ID' }, { status: 400 });
	}

	const jobDir = path.join(JOB_ROOT, id);
	const output = path.join(jobDir, 'output.mp4');
	const stat = await fsp.stat(output).catch(() => null);
	if (!stat?.isFile()) {
		return NextResponse.json({ error: '结果不存在或已过期' }, { status: 404 });
	}

	const meta = await fsp
		.readFile(path.join(jobDir, 'meta.json'), 'utf8')
		.then((raw) => JSON.parse(raw) as JobMeta)
		.catch((): JobMeta => ({}));

	try {
		await ensureAssetRoot();
		const assetId = crypto.randomUUID();
		const file = path.join(ASSET_ROOT, `${assetId}.mp4`);
		await fsp.copyFile(output, file);

		const info = await probeMedia(file);
		const asset = {
			id: assetId,
			name: meta.name || 'edited.mp4',
			size: info.size || stat.size,
			duration: info.duration,
			width: info.width,
			height: info.height,
			hasVideo: info.hasVideo,
			hasAudio: info.hasAudio,
			createdAt: Date.now()
		};

		await fsp.writeFile(path.join(ASSET_ROOT, `${assetId}.json`), JSON.stringify(asset));
		return NextResponse.json({ asset });
	} catch (error) {
		return NextResponse.json({ error: error instanceof Error ? error.message : '载入失败' }, { status: 500 });
	}
}
