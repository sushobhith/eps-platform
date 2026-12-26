import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { EpsClient, signSecretKey } from "./client.js";

// from docs/sdk-golden-vector.md
const GOLDEN = "u30ak/iOGwKCaspqCeiYng8fd98QDx7kF3DBBOadQHk=";

describe("signSecretKey", () => {
	it("reproduces the golden vector", () => {
		expect(signSecretKey("TEST_ACCESS_KEY_DO_NOT_USE", "1700000000000")).toBe(
			GOLDEN,
		);
	});
});

describe("EpsClient.call", () => {
	it("sends signed headers and the right method/url", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		await client.call("dmt-get-sender", {
			customer_id: "9123456789",
			initiator_id: "9962981729",
			user_code: "20810200",
		});
		const [url, init] = fetchMock.mock.calls[0];
		expect(String(url)).toContain("/customer/payment/dmt-fino/sender");
		const headers = init!.headers as Record<string, string>;
		expect(headers["developer_key"]).toBe("dev123");
		expect(headers["secret-key"]).toBe(GOLDEN);
		expect(headers["secret-key-timestamp"]).toBe("1700000000000");
	});

	it("generates independent write references while preserving caller retry IDs", async () => {
		const ids: string[] = [];
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			fetch: async (_, init) => {
				ids.push(JSON.parse(String(init?.body)).client_ref_id);
				return Response.json({ status: 0 });
			},
		});
		const params = Object.freeze({
			customer_id: "9123456789",
			initiator_id: "9962981729",
			user_code: "20810200",
			name: "Example",
			dob: "1990-05-15",
			residence_address: '["Example"]',
		});
		for (const extra of [
			{},
			{ client_ref_id: null },
			{ client_ref_id: "retry-1" },
		]) {
			await client.call(
				"dmt-onboard-sender",
				Object.freeze({ ...params, ...extra }),
			);
		}
		expect(ids[0]).toMatch(/^[0-9a-f]{20}$/);
		expect(ids[1]).toMatch(/^[0-9a-f]{20}$/);
		expect(ids[0]).not.toBe(ids[1]);
		expect(ids[2]).toBe("retry-1");
	});

	it("preserves explicit GET references and generates independent IDs at a fixed clock", async () => {
		const ids: string[] = [];
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			initiatorId: "9962981729",
			userCode: "20810200",
			now: () => 1700000000000,
			fetch: async (url, init) => {
				if (init?.method === "GET") {
					expect(
						new URL(String(url)).searchParams.getAll("client_ref_id"),
					).toEqual(["query-1"]);
					expect(init.body).toBeUndefined();
				} else {
					ids.push(JSON.parse(String(init?.body)).client_ref_id);
				}
				return Response.json({ status: 0 });
			},
		});
		await client.call("dmt-get-sender", {
			customer_id: "9123456789",
			client_ref_id: "query-1",
		});
		const params = Object.freeze({
			customer_id: "9123456789",
			name: "Example",
			dob: "1990-05-15",
			residence_address: '["Example"]',
			client_ref_id: undefined,
		});
		await Promise.all(
			Array.from({ length: 64 }, () =>
				client.call("dmt-onboard-sender", params),
			),
		);
		expect(new Set(ids).size).toBe(64);
		for (const id of ids) expect(id).toMatch(/^[0-9a-f]{20}$/);
		expect(params.client_ref_id).toBeUndefined();
	});

	it("puts non-path params in the query string for GET (no body)", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		await client.call("dmt-get-sender", {
			customer_id: "9123456789",
			initiator_id: "9962981729",
			user_code: "20810200",
		});
		const [url, init] = fetchMock.mock.calls[0];
		// path token filled, query params appended, no body sent
		expect(String(url)).toContain(
			"/customer/payment/dmt-fino/sender/9123456789",
		);
		expect(String(url)).toContain("initiator_id=9962981729");
		expect(String(url)).toContain("user_code=20810200");
		expect(String(url)).not.toContain("{customer_id}");
		expect(String(url)).not.toContain("client_ref_id");
		expect(init!.body).toBeUndefined();
	});

	it("throws when a required param is missing or null", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		// dmt-get-sender requires initiator_id and customer_id (user_code is optional).
		await expect(
			client.call("dmt-get-sender", { user_code: "20810200" }),
		).rejects.toThrow(/missing required params.*initiator_id.*customer_id/i);
		await expect(
			client.call("dmt-get-sender", {
				initiator_id: "9962981729",
				customer_id: null,
			}),
		).rejects.toThrow(/missing required params.*customer_id/i);
		// nothing is signed or sent when validation fails
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("injects client-level initiatorId/userCode into every call", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			initiatorId: "9962981729",
			userCode: "20810200",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		// No initiator_id / user_code passed per call — the client supplies them.
		await client.call("dmt-get-sender", { customer_id: "9123456789" });
		const [url] = fetchMock.mock.calls[0];
		expect(String(url)).toContain("initiator_id=9962981729");
		expect(String(url)).toContain("user_code=20810200");
	});

	it("lets a per-call param override the client-level default", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			initiatorId: "9962981729",
			userCode: "20810200",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		await client.call("dmt-get-sender", {
			customer_id: "9123456789",
			initiator_id: "1111111111",
		});
		const [url] = fetchMock.mock.calls[0];
		expect(String(url)).toContain("initiator_id=1111111111");
		expect(String(url)).not.toContain("initiator_id=9962981729");
		expect(String(url)).toContain("user_code=20810200"); // default still used
	});

	it("treats an explicit null per-call value as clearing the default", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			initiatorId: "9962981729",
			userCode: "20810200",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		// Explicit null overrides the default → required-param validation fails.
		await expect(
			client.call("dmt-get-sender", {
				customer_id: "9123456789",
				initiator_id: null,
			}),
		).rejects.toThrow(/missing required params.*initiator_id/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("accepts a numeric string for a number-typed param (lenient)", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		// bbps-get-operators: category is an optional `number` param.
		await client.call("bbps-get-operators", {
			initiator_id: "9962981729",
			user_code: "20810200",
			category: "5",
		});
		const [url] = fetchMock.mock.calls[0];
		expect(String(url)).toContain("category=5");
	});

	it("throws on a type mismatch and signs/sends nothing", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		await expect(
			client.call("bbps-get-operators", {
				initiator_id: "9962981729",
				user_code: "20810200",
				category: "abc",
			}),
		).rejects.toThrow(/invalid param types.*category \(expected number\)/i);
		await expect(
			client.call("bbps-get-operators", {
				initiator_id: "9962981729",
				user_code: "20810200",
				category: {},
			}),
		).rejects.toThrow(/invalid param types.*category/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("sends FormData (no content-type header) for a file-upload endpoint", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		const address = {
			line: "Shop 5",
			city: "Patna",
			state: "Bihar",
			pincode: "800001",
		};
		// aadhar_front exercises the path-string branch (read from disk) using
		// this test file itself as a real, readable file.
		const selfPath = fileURLToPath(import.meta.url);
		const upload = {
			initiator_id: "9962981729",
			user_code: "20810200",
			modelname: "Morpho 1300E3",
			devicenumber: "SN1234567890",
			office_address: address,
			address_as_per_proof: address,
			pan_card: new Blob(["pan"], { type: "image/jpeg" }),
			aadhar_front: selfPath,
			aadhar_back: new Blob(["back"]),
		};
		await client.call("aeps-activate-fingpay", upload);
		await client.call("aeps-activate-fingpay", {
			...upload,
			client_ref_id: "retry-upload",
		});
		const retry = fetchMock.mock.calls[1][1]!.body as FormData;
		expect(retry.getAll("client_ref_id")).toEqual(["retry-upload"]);
		const [url, init] = fetchMock.mock.calls[0];
		expect(String(url)).toContain(
			"/admin/network/agent/20810200/aeps-fingpay/activate",
		);
		const headers = init!.headers as Record<string, string>;
		expect(headers["content-type"]).toBeUndefined();
		expect(headers["secret-key"]).toBe(GOLDEN); // still signed
		const body = init!.body as FormData;
		expect(body).toBeInstanceOf(FormData);
		expect(body.get("client_ref_id")).toMatch(/^[0-9a-f]{20}$/);
		expect(body.get("modelname")).toBe("Morpho 1300E3");
		// Object fields become JSON-string form fields.
		expect(body.get("office_address")).toBe(JSON.stringify(address));
		// Blob without a name falls back to the param name; a path string keeps
		// its basename.
		expect((body.get("pan_card") as File).name).toBe("pan_card");
		expect((body.get("aadhar_front") as File).name).toBe("client.test.ts");
		expect(body.get("aadhar_back") as File).toBeInstanceOf(Blob);
	});

	it("rejects a non-file value for a file param and sends nothing", async () => {
		const fetchMock = vi.fn(
			async (_url: RequestInfo | URL, _init?: RequestInit) =>
				new Response(JSON.stringify({ status: 0 }), { status: 200 }),
		);
		const client = new EpsClient({
			developerKey: "dev123",
			accessKey: "TEST_ACCESS_KEY_DO_NOT_USE",
			environment: "sandbox",
			fetch: fetchMock as unknown as typeof fetch,
			now: () => 1700000000000,
		});
		await expect(
			client.call("aeps-activate-fingpay", {
				initiator_id: "9962981729",
				user_code: "20810200",
				modelname: "Morpho 1300E3",
				devicenumber: "SN1234567890",
				office_address: {},
				address_as_per_proof: {},
				pan_card: 123,
				aadhar_front: new Blob(["a"]),
				aadhar_back: new Blob(["b"]),
			}),
		).rejects.toThrow(/invalid param types.*pan_card \(expected file\)/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("throws when constructed in a browser-like environment", () => {
		(globalThis as { window?: unknown }).window = {};
		expect(
			() =>
				new EpsClient({
					developerKey: "d",
					accessKey: "a",
					environment: "sandbox",
				}),
		).toThrow(/backend-only/i);
		delete (globalThis as { window?: unknown }).window;
	});
});
