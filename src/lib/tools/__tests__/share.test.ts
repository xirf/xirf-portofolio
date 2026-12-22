import { describe, expect, test } from "bun:test";
import { buildShareUrl, decodeState, encodeState, hashState } from "../dom";

const base = "https://andka.id/tools/json?example=1";

describe("explicit share links", () => {
	test("preserves the page URL and round-trips the input and settings", async () => {
		const state = { input: '{"example":"demo-only"}', mode: "format", indent: "2", sort: false };
		const link = await buildShareUrl(base, state);
		expect(link).not.toBeNull();
		const url = new URL(link!);
		expect(url.origin + url.pathname + url.search).toBe(base);
		expect(url.hash.startsWith("#s=")).toBe(true);
		expect(await decodeState<typeof state>(url.hash.slice(3))).toEqual(state);
	});

	test("rejects oversized links instead of returning a truncated URL", async () => {
		let seed = 1;
		const text = Array.from({ length: 24000 }, () => {
			seed ^= seed << 13;
			seed ^= seed >>> 17;
			seed ^= seed << 5;
			return String.fromCharCode(33 + (seed >>> 0) % 90);
		}).join("");
		expect(await buildShareUrl(base, { input: text })).toBeNull();
	});

	test("reads a legacy uncompressed share link", async () => {
		const state = { input: "legacy", sort: true };
		const encoded = "j" + btoa(JSON.stringify(state)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		expect(await decodeState<typeof state>(encoded)).toEqual(state);
	});

	test("typing doesn't change the address; clicking copies current state; incoming links clear after restoring", async () => {
		const replacements: string[] = [];
		const copies: string[] = [];
		let input = "";
		let shared: ((value: string) => void) | undefined;
		const button = Object.assign(new EventTarget(), { isConnected: true });
		const initialLocation = new URL(base);
		const globals = {
			location: initialLocation,
			history: {
				state: { router: true },
				replaceState: (state: unknown, _title: string, url: URL) => {
					expect(state).toEqual({ router: true });
					replacements.push(url.href);
					initialLocation.href = url.href;
				},
			},
			document: { getElementById: (id: string) => id === "tool-share" ? button : null },
			navigator: { clipboard: { writeText: async (value: string) => {
				copies.push(value);
				shared?.(value);
			} } },
		};
		const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		try {
			for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
			const state = hashState(() => ({ input }), s => { if (s.input !== undefined) input = s.input; });
			await state.ready;
			input = "first";
			state.save();
			input = "latest";
			state.save();
			expect(initialLocation.href).toBe(base);
			expect(replacements).toEqual([]);
			expect(copies).toEqual([]);

			const copied = new Promise<string>(resolve => shared = resolve);
			button.dispatchEvent(new Event("click"));
			const link = await copied;
			expect(await decodeState<{ input: string }>(new URL(link).hash.slice(3))).toEqual({ input: "latest" });
			expect(initialLocation.href).toBe(base);
			expect(replacements).toEqual([]);

			initialLocation.hash = "s=" + await encodeState({ input: "restored" });
			input = "";
			const legacy = hashState(() => ({ input }), s => { if (s.input !== undefined) input = s.input; });
			await legacy.ready;
			expect(input).toBe("restored");
			expect(initialLocation.href).toBe(base);
			expect(replacements).toEqual([base]);
		} finally {
			for (const [key, descriptor] of descriptors) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	});
});
