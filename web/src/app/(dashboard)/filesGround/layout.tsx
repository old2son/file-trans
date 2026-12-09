import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Geist, Geist_Mono } from 'next/font/google';
import '@/styles/home.css';
import RouteWatcher from '@/components/RouteWatcher';
import GlobalModal from '@/components/GlobalModal';
import NavBar from '@/components/NavBar';
import LayoutClient from '@/components/LayoutClient';

const geistSans = Geist({
	variable: '--font-geist-sans',
	subsets: ['latin'],
});

const geistMono = Geist_Mono({
	variable: '--font-geist-mono',
	subsets: ['latin'],
});


export const metadata: Metadata = {
	title: process.env.PUBLIC_TITLE,
	description: '文件上传、下载及管理',
	keywords: ['文件处理', '上传', '下载', '管理', 'Files Ground'],
};

export default function FileGroundRootLayout({
	children,
}: Readonly<{
	children: React.ReactNode;
}>) {
	return (
		<html lang="en">
			<body className={`${geistSans.variable} ${geistMono.variable} antialiased`} style={{ backgroundColor: '#f5f5fa' }}>
				<Suspense fallback={<>加载中...</>}>
					<LayoutClient>
						<NavBar
							menu={
								<>
									{/* <Link href="/filesGround" prefetch={false} className="text-gray-700 hover:text-black">
										首页
									</Link>
									<Link href="/experiment" className="text-gray-700 hover:text-black">
										测试888
									</Link> */}
								</>
							}
							mobileMenu={
								<>
									{/* <Link href="/filesGround" prefetch={false} className="block px-2 py-1 text-gray-700 hover:bg-gray-100 rounded">
										首页
									</Link>
									<Link href="/experiment" className="block px-2 py-1 text-gray-700 hover:bg-gray-100 rounded">
										测试999
									</Link> */}
								</>
							}
						/>
						{/* 处理全局挂载的组件，如 GlobalModal*/}
						<RouteWatcher />
						{children}
						<GlobalModal />
					</LayoutClient>
				</Suspense>
			</body>
		</html>
	);
}
