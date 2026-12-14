/**
 * Assinaturas padrão das empresas atendidas por esta instalação (HTML de e-mail:
 * tabelas e estilos inline, imagens servidas por https). Usado pela tela de
 * assinatura da caixa e por scripts/assinatura-luwei.mjs.
 */

export type SignatureTemplateId = "luwei" | "consmed" | "grupo-luwei";

export type SignatureFields = {
	nome: string;
	email: string;
	cargo?: string;
	telefone?: string;
};

export type SignatureCompany = {
	/** Nome exibido na assinatura. */
	nome: string;
	/** Vazio enquanto a empresa não tem site: a linha e o link da logo somem. */
	site: string;
	endereco?: string;
	/** Telefones fixos da empresa, exibidos em todas as assinaturas. */
	telefones?: string[];
};

export type SignatureTemplate = {
	id: SignatureTemplateId;
	label: string;
	company: SignatureCompany;
	/** Domínios cujas caixas usam este modelo por padrão. */
	hostnames: string[];
	render: (fields: SignatureFields) => string;
};

const ASSETS = "https://mail.luwei.com.br/brand";
const FONT = "font-family:'Segoe UI',Helvetica,Arial,sans-serif;";

const esc = (value: string) =>
	value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const telHref = (value: string) => value.replace(/[^\d+]/g, "");
const clean = (value?: string) => value?.trim() ?? "";
const siteHref = (site: string) => (/^https?:\/\//i.test(site) ? site : `https://${site}`);
const siteLabel = (site: string) => site.replace(/^https?:\/\//i, "").replace(/\/$/, "");

function contactRow(label: string, content: string, accent: string, muted: string) {
	return `<tr><td style="${FONT}font-size:12px;line-height:18px;color:${muted};padding:0;"><span style="color:${accent};font-weight:600;">${label}</span>&nbsp;&nbsp;${content}</td></tr>`;
}

function link(href: string, text: string, color: string) {
	return `<a href="${esc(href)}" style="color:${color};text-decoration:none;">${esc(text)}</a>`;
}

function stripe(colors: string[], width: number) {
	const cells = colors.map((color) => `<td height="3" style="height:3px;background-color:${color};font-size:0;line-height:0;">&nbsp;</td>`).join("");
	return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${width}" style="border-collapse:collapse;width:${width}px;"><tr>${cells}</tr></table>`;
}

const LUWEI: SignatureCompany = { nome: "Luwei Software House", site: "luwei.com.br" };

function renderLuwei(fields: SignatureFields): string {
	const nome = clean(fields.nome);
	const email = clean(fields.email);
	const cargo = clean(fields.cargo);
	const telefone = clean(fields.telefone);
	const ink = "#3d3546";
	const accent = "#d6125f";
	return [
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">`,
		`<tr>`,
		`<td valign="middle" style="padding:0 16px 0 0;"><a href="${siteHref(LUWEI.site)}" style="text-decoration:none;"><img src="${ASSETS}/luwei-software-house.png" width="104" height="98" alt="Luwei Software House" style="display:block;border:0;width:104px;height:auto;"></a></td>`,
		`<td valign="middle" width="3" style="width:3px;padding:0;background-color:#c81d77;font-size:0;line-height:0;">&nbsp;</td>`,
		`<td valign="middle" style="padding:0 0 0 16px;">`,
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">`,
		`<tr><td style="${FONT}font-size:17px;line-height:22px;font-weight:700;color:#16121b;padding:0;">${esc(nome)}</td></tr>`,
		cargo ? `<tr><td style="${FONT}font-size:13px;line-height:19px;color:${ink};padding:0;">${esc(cargo)}</td></tr>` : "",
		`<tr><td style="${FONT}font-size:13px;line-height:19px;font-weight:600;color:#8b3dff;padding:0 0 8px 0;">Luwei <span style="color:#e0246f;">Software</span> <span style="color:#ff6a3d;">House</span></td></tr>`,
		email ? contactRow("e-mail", link(`mailto:${email}`, email, ink), accent, "#6a6274") : "",
		telefone ? contactRow("tel", link(`tel:${telHref(telefone)}`, telefone, ink), accent, "#6a6274") : "",
		contactRow("site", link(siteHref(LUWEI.site), siteLabel(LUWEI.site), ink), accent, "#6a6274"),
		`</table>`,
		`</td>`,
		`</tr>`,
		`<tr><td colspan="3" style="padding:12px 0 0 0;font-size:0;line-height:0;">${stripe(["#8b3dff", "#c81d77", "#ff2e7e", "#ff6a3d"], 340)}</td></tr>`,
		`<tr><td colspan="3" style="${FONT}font-size:10px;line-height:15px;color:#9a92a4;padding:8px 0 0 0;">Esta mensagem pode conter informações confidenciais. Se você a recebeu por engano, avise o remetente e apague-a.</td></tr>`,
		`</table>`,
	].join("");
}

/**
 * Dados institucionais da Consmed. Endereço e telefones fixos aparecem em todas as
 * assinaturas da empresa; linhas vazias não são exibidas.
 */
export const CONSMED: SignatureCompany = {
	nome: "Consmed Saúde e Segurança do Trabalho",
	site: "consmedaju.com",
	endereco: "",
	telefones: [],
};

function renderConsmed(fields: SignatureFields): string {
	const nome = clean(fields.nome);
	const email = clean(fields.email);
	const cargo = clean(fields.cargo);
	const telefone = clean(fields.telefone);
	const navy = "#0b2a5b";
	const teal = "#0fa394";
	const ink = "#334155";
	const fixos = (CONSMED.telefones ?? []).map((value) => value.trim()).filter(Boolean);
	const endereco = clean(CONSMED.endereco);
	const tagline = [
		`<span style="color:${teal};">SAÚDE</span>`,
		`<span style="color:#3aa83a;">SEGURANÇA</span>`,
		`<span style="color:#f2a900;">COMPLIANCE</span>`,
		`<span style="color:#4b5563;">PESSOAS</span>`,
	].join(`<span style="color:#94a3b8;">&nbsp;•&nbsp;</span>`);
	return [
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">`,
		`<tr><td style="padding:0 0 10px 0;"><a href="${siteHref(CONSMED.site)}" style="text-decoration:none;"><img src="${ASSETS}/consmed-horizontal.png" width="220" height="53" alt="Consmed Governança Corporativa" style="display:block;border:0;width:220px;height:auto;"></a></td></tr>`,
		`<tr><td style="${FONT}font-size:10px;line-height:14px;font-weight:700;letter-spacing:.4px;padding:0 0 12px 0;">${tagline}</td></tr>`,
		`<tr><td style="padding:0;">`,
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;"><tr>`,
		`<td valign="top" width="3" style="width:3px;padding:0;background-color:${teal};font-size:0;line-height:0;">&nbsp;</td>`,
		`<td valign="top" style="padding:0 0 0 12px;">`,
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">`,
		`<tr><td style="${FONT}font-size:16px;line-height:21px;font-weight:800;color:${navy};padding:0;text-transform:uppercase;letter-spacing:.3px;">${esc(nome)}</td></tr>`,
		cargo ? `<tr><td style="${FONT}font-size:13px;line-height:19px;color:#4b5563;padding:0;">${esc(cargo)}</td></tr>` : "",
		`<tr><td style="${FONT}font-size:13px;line-height:19px;font-weight:600;color:${teal};padding:0 0 8px 0;">${esc(CONSMED.nome)}</td></tr>`,
		email ? contactRow("e-mail", link(`mailto:${email}`, email, ink), teal, ink) : "",
		telefone ? contactRow("celular", link(`tel:${telHref(telefone)}`, telefone, ink), teal, ink) : "",
		fixos.length ? contactRow("tel", fixos.map((value) => link(`tel:${telHref(value)}`, value, ink)).join("&nbsp;&nbsp;|&nbsp;&nbsp;"), teal, ink) : "",
		contactRow("site", link(siteHref(CONSMED.site), siteLabel(CONSMED.site), ink), teal, ink),
		endereco ? contactRow("endereço", esc(endereco), teal, ink) : "",
		`</table>`,
		`</td></tr></table>`,
		`</td></tr>`,
		`<tr><td style="padding:12px 0 0 0;font-size:0;line-height:0;">${stripe([navy, teal, "#3aa83a", "#f2a900"], 340)}</td></tr>`,
		`<tr><td style="${FONT}font-size:10px;line-height:15px;color:#94a3b8;padding:8px 0 0 0;">Esta mensagem pode conter informações confidenciais. Se você a recebeu por engano, avise o remetente e apague-a.</td></tr>`,
		`</table>`,
	].join("");
}

/** Holding: a assinatura apresenta o grupo e as empresas que o compõem. */
export const GRUPO_LUWEI: SignatureCompany = { nome: "Grupo Luwei", site: "" };

/** Empresas do grupo, na ordem em que aparecem no rodapé da assinatura. */
export const GRUPO_LUWEI_EMPRESAS = [
	{ nome: "Luwei Software House", site: LUWEI.site, logo: "luwei-mark.png", largura: 57, altura: 30 },
	{ nome: "Consmed Saúde Ocupacional", site: CONSMED.site, logo: "consmed-horizontal.png", largura: 126, altura: 30 },
];

function renderGrupoLuwei(fields: SignatureFields): string {
	const nome = clean(fields.nome);
	const email = clean(fields.email);
	const cargo = clean(fields.cargo);
	const telefone = clean(fields.telefone);
	const ink = "#3d3546";
	const accent = "#d6125f";
	const muted = "#6a6274";
	const site = clean(GRUPO_LUWEI.site);
	const logo = `<img src="${ASSETS}/grupo-luwei.png" width="150" height="85" alt="Grupo Luwei" style="display:block;border:0;width:150px;height:auto;">`;
	const empresas = GRUPO_LUWEI_EMPRESAS.map((empresa, index) => [
		`<td valign="middle" style="padding:0 ${index < GRUPO_LUWEI_EMPRESAS.length - 1 ? 18 : 0}px 0 0;">`,
		`<a href="${siteHref(empresa.site)}" style="text-decoration:none;"><img src="${ASSETS}/${empresa.logo}" width="${empresa.largura}" height="${empresa.altura}" alt="${esc(empresa.nome)}" style="display:block;border:0;width:${empresa.largura}px;height:auto;"></a>`,
		`<div style="${FONT}font-size:10px;line-height:14px;color:${muted};padding:4px 0 0 0;">${link(siteHref(empresa.site), empresa.nome, muted)}</div>`,
		`</td>`,
	].join("")).join("");
	return [
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">`,
		`<tr>`,
		`<td valign="middle" style="padding:0 16px 0 0;">${site ? `<a href="${siteHref(site)}" style="text-decoration:none;">${logo}</a>` : logo}</td>`,
		`<td valign="middle" width="3" style="width:3px;padding:0;background-color:#c81d77;font-size:0;line-height:0;">&nbsp;</td>`,
		`<td valign="middle" style="padding:0 0 0 16px;">`,
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">`,
		`<tr><td style="${FONT}font-size:17px;line-height:22px;font-weight:700;color:#16121b;padding:0;">${esc(nome)}</td></tr>`,
		cargo ? `<tr><td style="${FONT}font-size:13px;line-height:19px;color:${ink};padding:0;">${esc(cargo)}</td></tr>` : "",
		`<tr><td style="${FONT}font-size:13px;line-height:19px;font-weight:600;color:#8b3dff;padding:0 0 8px 0;">Grupo <span style="color:#e0246f;">Luwei</span></td></tr>`,
		email ? contactRow("e-mail", link(`mailto:${email}`, email, ink), accent, muted) : "",
		telefone ? contactRow("tel", link(`tel:${telHref(telefone)}`, telefone, ink), accent, muted) : "",
		site ? contactRow("site", link(siteHref(site), siteLabel(site), ink), accent, muted) : "",
		`</table>`,
		`</td>`,
		`</tr>`,
		`<tr><td colspan="3" style="${FONT}font-size:10px;line-height:14px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:${ink};padding:12px 0 0 0;">Criamos o novo. Valorizamos pessoas. Construímos legados.</td></tr>`,
		`<tr><td colspan="3" style="padding:8px 0 0 0;font-size:0;line-height:0;">${stripe(["#5b1fff", "#8b3dff", "#e0246f", "#ff2e3d", "#ff7a1a"], 400)}</td></tr>`,
		`<tr><td colspan="3" style="${FONT}font-size:9px;line-height:13px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;color:#9a92a4;padding:12px 0 6px 0;">Empresas do grupo</td></tr>`,
		`<tr><td colspan="3" style="padding:0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;"><tr>${empresas}</tr></table></td></tr>`,
		`<tr><td colspan="3" style="${FONT}font-size:10px;line-height:15px;color:#9a92a4;padding:10px 0 0 0;">Esta mensagem pode conter informações confidenciais. Se você a recebeu por engano, avise o remetente e apague-a.</td></tr>`,
		`</table>`,
	].join("");
}

export const SIGNATURE_TEMPLATES: SignatureTemplate[] = [
	// Luwei e os projetos que ela opera (PEFPB, Perícia Paraíba, Zênit).
	{ id: "luwei", label: "Luwei Software House", company: LUWEI, hostnames: ["luwei.com.br", "luweidev.com.br", "pefpb.com.br", "periciaparaiba.com.br", "softzenit.com.br"], render: renderLuwei },
	{ id: "consmed", label: "Consmed Saúde e Segurança do Trabalho", company: CONSMED, hostnames: ["consmedaju.com", "redeconsmed.com.br"], render: renderConsmed },
	{ id: "grupo-luwei", label: "Grupo Luwei", company: GRUPO_LUWEI, hostnames: ["grupoluwei.com.br"], render: renderGrupoLuwei },
];

/** O modelo da empresa dona do domínio, ou nenhum quando o domínio não é de uma empresa atendida. */
export function companySignatureTemplate(hostname: string | null | undefined): SignatureTemplate | null {
	const host = (hostname ?? "").toLowerCase();
	return SIGNATURE_TEMPLATES.find((template) => template.hostnames.some((h) => host === h || host.endsWith(`.${h}`))) ?? null;
}

/** Modelo sugerido para uma caixa: o da empresa dona do domínio, ou o da Luwei. */
export function defaultSignatureTemplate(hostname: string | null | undefined): SignatureTemplate {
	return companySignatureTemplate(hostname) ?? SIGNATURE_TEMPLATES[0]!;
}

/**
 * A assinatura que uma caixa nova recebe sozinha: o modelo da empresa do domínio com o nome
 * da caixa e o endereço. Sem cargo nem telefone, que cada pessoa completa na tela de assinatura.
 * `null` para domínios sem empresa associada.
 */
export function automaticMailboxSignature(hostname: string | null | undefined, mailbox: { localPart: string; displayName?: string | null }): string | null {
	const template = companySignatureTemplate(hostname);
	if (!template) return null;
	const nome = clean(mailbox.displayName ?? "") || mailbox.localPart;
	return template.render({ nome, email: `${mailbox.localPart}@${(hostname ?? "").toLowerCase()}` });
}

export function renderSignature(id: SignatureTemplateId, fields: SignatureFields): string {
	const template = SIGNATURE_TEMPLATES.find((item) => item.id === id) ?? SIGNATURE_TEMPLATES[0]!;
	return template.render(fields);
}

/**
 * A nova assinatura quando a caixa muda de nome: só se a atual ainda é exatamente a gerada
 * para o nome anterior. Uma assinatura editada é da pessoa e fica como está (`undefined`).
 */
export function renamedMailboxSignature(
	hostname: string | null | undefined,
	mailbox: { localPart: string; displayName?: string | null; signature?: string | null },
	newName: string,
): string | undefined {
	const automatic = automaticMailboxSignature(hostname, mailbox);
	if (automatic === null || mailbox.signature !== automatic) return undefined;
	return automaticMailboxSignature(hostname, { localPart: mailbox.localPart, displayName: newName }) ?? undefined;
}
