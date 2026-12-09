import { NextResponse } from 'next/server';
import { AssetTooLargeError, MAX_ASSET_BYTES, saveAsset, sanitizeName } from '@/lib/videoEdit';
import { ffmpegVersion } from '@/lib/ffmpeg';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function jsonError(message: string, status: number) {
	return NextResponse.json({ error: message }, { status });
}

export async function POST(req: Request) {
	try {
		await ffmpegVersion();
	} catch (error) {
		return jsonError(error instanceof Error ? error.message : '服务端未安装 ffmpeg', 503);
	}

	const url = new URL(req.url);
	const name = sanitizeName(url.searchParams.get('name'));
	const declared = Number(req.headers.get('content-length') ?? 0);
	if (declared > MAX_ASSET_BYTES) {
		return jsonError('素材超过 4GB 上限', 413);
	}
	if (!req.body) {
		return jsonError('没有收到文件内容', 400);
	}

	try {
		const asset = await saveAsset(req.body, name);
		return NextResponse.json({ asset });
	} catch (error) {
		if (error instanceof AssetTooLargeError) {
			return jsonError(error.message, 413);
		}
		return jsonError(error instanceof Error ? error.message : '上传失败', 500);
	}
}
