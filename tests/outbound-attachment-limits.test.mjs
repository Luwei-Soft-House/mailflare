import assert from "node:assert/strict";
import test, { after } from "node:test";
import { loadFixture } from "./helpers/fixtures.mjs";

const fixture = await loadFixture({
	name: "outbound-attachment-limits",
	entryPoint: "src/lib/email/cloud-attachment-utils.ts",
	mocks: {
		"@/lib/email/shared-attachments": "export async function getOrCreateSharedAttachmentUrl(env, id){return 'https://mail.example/s/'+id}",
	},
});
after(() => fixture.dispose());
const { prepareOutboundAttachments } = await fixture.import();
const limits = await import("../src/lib/email/attachment-limits-utils.ts");

const MB = 1_000_000;
const file = (name, size, extra = {}) => ({ storageId: `att_${name}`, filename: name, type: "application/pdf", content: new ArrayBuffer(size), disposition: "attachment", ...extra });
const message = { subject: "Relatório", html: "<p>Oi</p>", text: "Oi", headers: {} };

test("a Google-linked mailbox attaches files up to 25 MB, like Gmail", async () => {
	const gmail = limits.directAttachmentLimits("gmail");
	const result = await prepareOutboundAttachments({}, [file("relatorio.pdf", 3.4 * MB), file("anexo.pdf", 20 * MB)], message, gmail);
	assert.deepEqual(result.attachments.map((item) => item.filename), ["relatorio.pdf", "anexo.pdf"]);
	assert.equal(result.html, message.html, "no download links added");
});

test("Gmail turns whatever passes 25 MB into a download link", async () => {
	const result = await prepareOutboundAttachments({}, [file("a.pdf", 20 * MB), file("b.pdf", 10 * MB)], message, limits.directAttachmentLimits("gmail"));
	assert.deepEqual(result.attachments.map((item) => item.filename), ["a.pdf"]);
	assert.match(result.html, /https:\/\/mail\.example\/s\/att_b\.pdf/);
	assert.match(result.text, /b\.pdf \(10,0 MB\): https:\/\/mail\.example\/s\/att_b\.pdf/);
	assert.match(result.html, /válidos por 30 dias/);
});

test("Cloudflare keeps its 5 MiB message: files over 3 MB become links", async () => {
	const result = await prepareOutboundAttachments({}, [file("small.pdf", 1 * MB), file("big.pdf", 3.4 * MB)], message, limits.directAttachmentLimits("cloudflare"));
	assert.deepEqual(result.attachments.map((item) => item.filename), ["small.pdf"]);
	assert.match(result.html, /att_big\.pdf/);
});

test("Resend and SES attach the whole 25 MB budget directly", async () => {
	for (const provider of ["resend", "ses"]) {
		const result = await prepareOutboundAttachments({}, [file("a.pdf", 12 * MB), file("b.pdf", 13 * MB)], message, limits.directAttachmentLimits(provider));
		assert.equal(result.attachments.length, 2, provider);
	}
});

test("inline images stay in the body even when large", async () => {
	const result = await prepareOutboundAttachments({}, [file("logo.png", 3.2 * MB, { disposition: "inline", contentId: "logo" })], message, limits.directAttachmentLimits("cloudflare"));
	assert.equal(result.attachments.length, 1);
});

test("the composer only warns where files can become links", () => {
	assert.equal(limits.directFileThresholdBytes(limits.directAttachmentLimits("cloudflare")), 3 * MB);
	assert.equal(limits.directFileThresholdBytes(limits.directAttachmentLimits("gmail")), 25 * MB);
	assert.ok(limits.directFileThresholdBytes(limits.directAttachmentLimits("resend")) >= 25 * MB);
	assert.ok(limits.directFileThresholdBytes(limits.directAttachmentLimits("ses")) >= 25 * MB);
});

test("large bodies count encoded, so a near-limit Gmail message turns an attachment into a link", async () => {
	const body = "x".repeat(1_000_000);
	const result = await prepareOutboundAttachments({}, [file("a.pdf", 24.9 * MB)], { ...message, html: body, text: body }, limits.directAttachmentLimits("gmail"));
	// 2 MB of body is ~2.7 MB encoded; with the 24.9 MB file (~33.9 MB encoded) it passes 35 MiB.
	assert.equal(result.attachments.length, 0);
	assert.match(result.html, /att_a\.pdf/);
	assert.ok(limits.base64MimeBytes(57) === 76 + 2, "a full line carries its CRLF");
});

test("files still in storage are sized without being loaded: 40 MB becomes a link, 3 MB stays attached", async () => {
	const deferred = (name, size) => ({ storageId: `att_${name}`, filename: name, type: "application/pdf", content: new ArrayBuffer(0), size, r2Key: `attachments/m/${name}`, deferred: true, disposition: "attachment" });
	const result = await prepareOutboundAttachments({}, [deferred("small.pdf", 3 * MB), deferred("video.mp4", 40 * MB)], message, limits.directAttachmentLimits("gmail"));
	assert.deepEqual(result.attachments.map((item) => item.filename), ["small.pdf"]);
	assert.equal(result.attachments[0].deferred, true, "the sender loads it later");
	assert.match(result.html, /att_video\.mp4/);
	assert.equal(limits.attachmentSize(deferred("x", 7)), 7);
	assert.equal(limits.attachmentSize(file("y", 9)), 9);
});
