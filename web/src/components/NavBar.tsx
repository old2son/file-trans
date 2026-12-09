'use client';

import Link from 'next/link';
import { useState } from 'react';

export default function NavBar({
	logo,
	menu,
	mobileMenu
}: {
	logo?: React.ReactNode;
	menu?: React.ReactNode;
	mobileMenu?: React.ReactNode;
}) {
	const [open, setOpen] = useState(false);

	return (
		<nav className="fixed top-0 z-5 px-4 py-2 w-full shadow bg-white">
			<div className="mx-auto flex items-center justify-between">
				{logo || (
					<div className="text-xl font-bold">
						<Link href="/">LOGO</Link>
					</div>
				)}

				<div className="hidden md:flex space-x-6">
					{menu || (
						<>
							{/* <Link href="/" className="text-gray-700 hover:text-black">
								首页
							</Link>
							<Link href="/tools" className="text-gray-700 hover:text-black">
								工具5555r
							</Link>
							<Link href="/about" className="text-gray-700 hover:text-black">
								关于
							</Link> */}
						</>
					)}
				</div>

				<button
					className="md:hidden cursor-pointer text-gray-700 focus:outline-none"
					onClick={() => setOpen(!open)}
				>
					<svg
						className="w-5 h-5 block"
						fill="none"
						stroke="currentColor"
						strokeWidth={2}
						viewBox="0 0 24 24"
					>
						<path d="M4 6h16M4 12h16M4 18h16" />
					</svg>
				</button>
			</div>

			{open && (
				<div className="md:hidden mt-2 space-y-2">
					{mobileMenu || (
						<>
							{/* <Link
								href="/"
								onClick={() => setOpen(false)}
								className="block px-2 py-1 text-gray-700 hover:bg-gray-100 rounded"
							>
								首页
							</Link>
							<Link
								href="/tools"
								onClick={() => setOpen(false)}
								className="block px-2 py-1 text-gray-700 hover:bg-gray-100 rounded"
							>
								工具111
							</Link>
							<Link
								href="/about"
								onClick={() => setOpen(false)}
								className="block px-2 py-1 text-gray-700 hover:bg-gray-100 rounded"
							>
								关于
							</Link> */}
						</>
					)}
				</div>
			)}
		</nav>
	);
}
