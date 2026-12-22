/**
 * Small client-side helpers shared by every tool page.
 *
 * The site uses Astro's <ClientRouter />, so bundled scripts only execute once
 * per session. Tools therefore initialise on `astro:page-load` (fires on the
 * first load and after every client-side navigation) and tear down on
 * `astro:before-swap`.
 */

type Cleanup = void | (() => void);

export function mountTool(id: string, init: (root: HTMLElement) => Cleanup) {
	let cleanup: Cleanup;
	const run = () => {
		const root = document.querySelector<HTMLElement>(`[data-tool="${id}"]`);
		if (!root || root.dataset.mounted) return;
		root.dataset.mounted = "true";
		cleanup = init(root);
	};
	document.addEventListener("astro:page-load", run);
	document.addEventListener("astro:before-swap", () => {
		if (typeof cleanup === "function") cleanup();
		cleanup = undefined;
	});
}

/** querySelector that throws when the element is missing, scoped to a root. */
export function $<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
	const el = root.querySelector<T>(selector);
	if (!el) throw new Error(`Missing element: ${selector}`);
	return el;
}

export function $$<T extends Element = HTMLElement>(root: ParentNode, selector: string): T[] {
	return Array.from(root.querySelectorAll<T>(selector));
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms = 150) {
	let t: ReturnType<typeof setTimeout> | undefined;
	return (...args: A) => {
		clearTimeout(t);
		t = setTimeout(() => fn(...args), ms);
	};
}

export function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

export function toast(message: string) {
	const el = document.getElementById("tool-toast");
	if (!el) return;
	el.textContent = message;
	el.dataset.show = "true";
	clearTimeout((el as any)._t);
	(el as any)._t = setTimeout(() => (el.dataset.show = "false"), 1600);
}

export async function copyText(text: string, label = "Copied to clipboard") {
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		// Fallback for insecure contexts / older browsers.
		const ta = document.createElement("textarea");
		ta.value = text;
		ta.style.position = "fixed";
		ta.style.opacity = "0";
		document.body.appendChild(ta);
		ta.select();
		document.execCommand("copy");
		ta.remove();
	}
	toast(label);
}

export function downloadText(filename: string, text: string, type = "text/plain") {
	const url = URL.createObjectURL(new Blob([text], { type }));
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ------------------------------------------------------------------------ */
/* Shareable state in the URL hash                                           */
/* ------------------------------------------------------------------------ */

const MAX_HASH = 6000;

function bytesToB64url(bytes: Uint8Array): string {
	let bin = "";
	for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlToBytes(s: string): Uint8Array {
	const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
	const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
	return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function pipeThrough(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
	const res = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream));
	return new Uint8Array(await res.arrayBuffer());
}

export async function encodeState(state: unknown): Promise<string> {
	const raw = new TextEncoder().encode(JSON.stringify(state));
	if (typeof CompressionStream !== "undefined") {
		const z = await pipeThrough(raw, new CompressionStream("deflate-raw"));
		return "z" + bytesToB64url(z);
	}
	return "j" + bytesToB64url(raw);
}

export async function decodeState<T>(s: string): Promise<T | null> {
	try {
		let bytes = b64urlToBytes(s.slice(1));
		if (s[0] === "z") bytes = await pipeThrough(bytes, new DecompressionStream("deflate-raw"));
		return JSON.parse(new TextDecoder().decode(bytes)) as T;
	} catch {
		return null;
	}
}

/** Build a share URL without changing the current page's address. */
export async function buildShareUrl(href: string, state: unknown): Promise<string | null> {
	const encoded = await encodeState(state);
	if (encoded.length > MAX_HASH) return null;
	const url = new URL(href);
	url.hash = "s=" + encoded;
	return url.href;
}

/**
 * Restores incoming share links, but only encodes current state on an explicit
 * Copy share link click. Ordinary edits never put input in the address bar.
 * `save` marks the current inputs as shareable, without persisting them.
 */
export function hashState<T>(read: () => T, apply: (s: Partial<T>) => void) {
	const button = document.getElementById("tool-share");
	const href = location.href;
	const match = location.hash.match(/^#s=(.+)$/);
	let changed = false;

	const ready = match
		? decodeState<T>(match[1]).then((s) => {
				if (!s || !button?.isConnected || location.href !== href) return;
				// Don't overwrite edits made while decoding the link.
				if (!changed) apply(s);
				changed = true;
				const url = new URL(href);
				url.hash = "";
				// Preserve Astro's router state and remove the imported payload.
				history.replaceState(history.state, "", url);
			})
		: Promise.resolve();

	const save = () => {
		changed = true;
	};

	button?.addEventListener("click", async () => {
		await ready;
		if (!button.isConnected) return;
		if (!changed) return toast("Change something first, then share");
		const currentHref = location.href;
		try {
			const url = await buildShareUrl(currentHref, read());
			if (!button.isConnected || location.href !== currentHref) return;
			if (!url) return toast("Input is too large to share as a link");
			await copyText(url, "Share link copied (includes your input)");
		} catch {
			if (button.isConnected) toast("Could not create share link");
		}
	});

	return { ready, save };
}
