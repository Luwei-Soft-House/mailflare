import test from "node:test";
import assert from "node:assert/strict";
import { defaultSignatureTemplate, renderSignature } from "../src/lib/branding/signature-templates.ts";

test("the Luwei model escapes user input and links the address", () => {
	const html = renderSignature("luwei", { nome: "Ana <b>&</b>", email: "ana@luweidev.com.br", cargo: "CEO" });
	assert.match(html, /Ana &lt;b&gt;&amp;&lt;\/b&gt;/);
	assert.doesNotMatch(html, /<b>&<\/b>/);
	assert.match(html, /href="mailto:ana@luweidev\.com\.br"/);
	assert.match(html, /luwei-software-house\.png/);
	assert.match(html, />CEO</);
});

test("empty optional fields leave no row behind", () => {
	const html = renderSignature("luwei", { nome: "Ana", email: "ana@luweidev.com.br" });
	assert.doesNotMatch(html, />tel</);
	const consmed = renderSignature("consmed", { nome: "Ana", email: "ana@consmedaju.com" });
	assert.doesNotMatch(consmed, /endereço/);
	assert.doesNotMatch(consmed, />celular</);
});

test("phone links keep only digits and the plus sign", () => {
	const html = renderSignature("consmed", { nome: "Ana", email: "ana@consmedaju.com", telefone: "+55 (79) 99999-0000" });
	assert.match(html, /href="tel:\+5579999990000"/);
	assert.match(html, /Consmed Saúde e Segurança do Trabalho/);
	assert.match(html, /consmed-horizontal\.png/);
});

test("the mailbox domain picks the company model", () => {
	assert.equal(defaultSignatureTemplate("consmedaju.com").id, "consmed");
	assert.equal(defaultSignatureTemplate("luweidev.com.br").id, "luwei");
	assert.equal(defaultSignatureTemplate(null).id, "luwei");
});

test("each company domain gets its model; other domains get none", async () => {
	const { automaticMailboxSignature, companySignatureTemplate } = await import("../src/lib/branding/signature-templates.ts");
	for (const host of ["luwei.com.br", "luweidev.com.br", "pefpb.com.br", "periciaparaiba.com.br", "softzenit.com.br"]) assert.equal(companySignatureTemplate(host)?.id, "luwei", host);
	for (const host of ["consmedaju.com", "redeconsmed.com.br", "Mail.RedeConsmed.com.br"]) assert.equal(companySignatureTemplate(host)?.id, "consmed", host);
	for (const host of ["nrplay.com.br", "unionapp.com.br", "notluwei.com.br", null]) assert.equal(companySignatureTemplate(host), null, String(host));
	assert.equal(automaticMailboxSignature("nrplay.com.br", { localPart: "ana" }), null);
	const luwei = automaticMailboxSignature("pefpb.com.br", { localPart: "suporte", displayName: "Suporte PEFPB" });
	assert.equal(luwei, renderSignature("luwei", { nome: "Suporte PEFPB", email: "suporte@pefpb.com.br" }));
	const consmed = automaticMailboxSignature("redeconsmed.com.br", { localPart: "ana", displayName: "  " });
	assert.equal(consmed, renderSignature("consmed", { nome: "ana", email: "ana@redeconsmed.com.br" }), "no name: the address' user part");
});

test("a rename refreshes only an untouched automatic signature", async () => {
	const { automaticMailboxSignature, renamedMailboxSignature } = await import("../src/lib/branding/signature-templates.ts");
	const box = { localPart: "erio", displayName: "erio" };
	const generated = automaticMailboxSignature("luweidev.com.br", box);
	assert.equal(renamedMailboxSignature("luweidev.com.br", { ...box, signature: generated }, "Érico Silva"), automaticMailboxSignature("luweidev.com.br", { localPart: "erio", displayName: "Érico Silva" }));
	assert.equal(renamedMailboxSignature("luweidev.com.br", { ...box, signature: generated.replace("erio</td>", "erio — Comercial</td>") }, "Érico Silva"), undefined, "edited");
	assert.equal(renamedMailboxSignature("luweidev.com.br", { ...box, signature: null }, "Érico Silva"), undefined, "none");
	assert.equal(renamedMailboxSignature("nrplay.com.br", { ...box, signature: "x" }, "Érico Silva"), undefined, "no company");
});

test("the Grupo Luwei model presents the group and its companies", async () => {
	const { automaticMailboxSignature, companySignatureTemplate } = await import("../src/lib/branding/signature-templates.ts");
	assert.equal(companySignatureTemplate("grupoluwei.com.br")?.id, "grupo-luwei");
	assert.equal(companySignatureTemplate("luwei.com.br")?.id, "luwei", "the group domain does not capture luwei.com.br");
	const html = renderSignature("grupo-luwei", { nome: "Ana <i>", email: "ana@grupoluwei.com.br", telefone: "+55 (79) 99999-0000" });
	assert.match(html, /grupo-luwei\.png/);
	assert.match(html, /Ana &lt;i&gt;/);
	assert.match(html, /href="mailto:ana@grupoluwei\.com\.br"/);
	assert.match(html, /href="tel:\+5579999990000"/);
	assert.match(html, /Luwei Software House/);
	assert.match(html, /Consmed Saúde Ocupacional/);
	assert.match(html, /href="https:\/\/luwei\.com\.br"/);
	assert.match(html, /href="https:\/\/consmedaju\.com"/);
	assert.doesNotMatch(html, />site</, "no group site yet: no dead link");
	assert.doesNotMatch(renderSignature("grupo-luwei", { nome: "Ana", email: "ana@grupoluwei.com.br" }), />tel</);
	assert.equal(automaticMailboxSignature("grupoluwei.com.br", { localPart: "ana", displayName: "Ana Lima" }), renderSignature("grupo-luwei", { nome: "Ana Lima", email: "ana@grupoluwei.com.br" }));
});
